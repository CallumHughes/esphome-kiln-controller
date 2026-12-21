#pragma once

// The measured temperature of a firing and the cooling after it, for
// GET /kiln/firing. Plain C++17 with no ESPHome includes, so the host tests
// can build it. apps/simulator/src/firing-recorder.ts is the same without the
// byte format: keep the two in step. See "Firing trace" in firmware/README.md.
//
// It only watches: nothing here may affect the control loop. begin(), offer(),
// resume(), end() and discard() change RAM only, in fixed buffers. All flash
// work after boot is in service(), at most one write or erase per call.

#include <array>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <utility>

#include "firing_store.h"
#include "record_codec.h"

namespace esphome::kiln_api {

// Keep the limits in step with FIRING_RECORD_LIMITS in packages/contract.
constexpr size_t TRACE_FIRING_SAMPLES = 1800;
constexpr uint32_t TRACE_FIRING_INTERVAL = 60;  // doubles each time it fills
constexpr size_t TRACE_COOLING_SAMPLES = 720;   // 24 h
constexpr uint32_t TRACE_COOLING_INTERVAL = 120;
// most samples in one page, firing and cooling together, and the least in one
// with more to come
constexpr size_t TRACE_PAGE_SAMPLES = 480;
constexpr size_t TRACE_PAGE_MIN_SAMPLES = 60;

// Storage keys: 240 for the firing (about 5 days), then 121 for the cooling:
// 24 h in sixes, after a first chunk of one sample.
constexpr size_t TRACE_FIRING_SLOTS = 240;
constexpr size_t TRACE_COOLING_SLOTS = 121;
constexpr size_t TRACE_SLOTS = TRACE_FIRING_SLOTS + TRACE_COOLING_SLOTS;
constexpr size_t TRACE_FIRING_CHUNK = 15;
constexpr size_t TRACE_COOLING_CHUNK = 6;

// Samples are tenths of a degree. This one means no reading, or power off.
constexpr int16_t NO_READING = INT16_MIN;
int16_t to_tenths(float temperature);

enum class TraceSection : uint8_t { FIRING = 0, COOLING = 1 };

// Which firing a trace is of. An id alone isn't enough: one can be given out
// again if the firing's records are lost.
struct TracedFiring {
  uint32_t id = 0;
  // unix seconds, 0 when the clock wasn't synced
  uint32_t started_at = 0;
  // the CRC of the firing's snapshot record (FiringSnapshot::checksum)
  uint32_t snapshot = 0;
};
inline bool operator==(const TracedFiring &a, const TracedFiring &b) {
  return a.id == b.id && a.started_at == b.started_at && a.snapshot == b.snapshot;
}
inline TracedFiring traced(const FiringSnapshot &snapshot) {
  return {snapshot.id, snapshot.started_at, snapshot.checksum};
}

// A run of samples, written to flash once and never changed.
struct TraceChunk {
  uint32_t id = 0;
  // TracedFiring::snapshot
  uint32_t snapshot = 0;
  // times the firing had been resumed: which run of it wrote this
  uint8_t resumes = 0;
  TraceSection section = TraceSection::FIRING;
  uint32_t interval = TRACE_FIRING_INTERVAL;
  // index of samples[0] in its section, at `interval`
  uint16_t offset = 0;
  // seconds from the firing's start to its end, nullopt if it hadn't ended
  std::optional<uint32_t> cooling_offset;
  uint8_t count = 0;
  std::array<int16_t, TRACE_FIRING_CHUNK> samples{};
};

// Encodes into `bytes`, which keeps its capacity.
void encode_trace_chunk(const TraceChunk &chunk, RecordBytes &bytes);
bool decode_trace_chunk(const RecordBytes &bytes, TraceChunk &chunk);

// The firing load() rebuilds.
struct StoredFiring : TracedFiring {
  // unix seconds, 0 if it ended without a synced clock. nullopt for an
  // interrupted firing.
  std::optional<uint32_t> ended_at;
  // FiringSummary::resumes. Only used once it has ended.
  std::optional<uint8_t> resumes;
};

// The firing resume() carries on.
struct ResumedFiring : TracedFiring {
  // including this one
  uint8_t resumes = 0;
  // its last checkpoint's time, in unix seconds
  uint32_t saved_at = 0;
};

// Samples in the recorder's own buffers.
struct TraceSamples {
  const int16_t *data = nullptr;
  size_t size = 0;
};

// A page of what GET /kiln/firing serves. It points into the recorder, so it's only
// valid until the recorder is next called.
struct FiringTrace {
  uint32_t interval = TRACE_FIRING_INTERVAL;
  TraceSamples samples;
  // nullopt until the firing ends; the rest is only meaningful after that
  std::optional<uint32_t> cooling_started_after;
  uint32_t cooling_interval = TRACE_COOLING_INTERVAL;
  TraceSamples cooling;
  // whether samples remain after these
  bool more = false;

  // Both count through the firing's samples and then the cooling's.
  // Leave out the first `count`.
  void drop(size_t count);
  // Keep only the first `count`, and set `more` if that leaves any out.
  void limit(size_t count);
};

// Not locked: KilnApi calls it with control_mutex_ held.
class FiringRecorder {
 public:
  using Warn = std::function<void(const char *)>;
  explicit FiringRecorder(RecordStorage &storage, Warn warn = nullptr);
  // its sections point into its own buffers
  FiringRecorder(const FiringRecorder &) = delete;
  FiringRecorder &operator=(const FiringRecorder &) = delete;

  // °C at which the cooling counts as over
  void set_ready_temperature(int value) { ready_tenths_ = value * 10; }

  // At boot, with the heater off: read every slot, and rebuild the interrupted
  // or last firing if there is one. False when a slot can't be read or holds a
  // format this firmware doesn't know: then traces stay in RAM and nothing is
  // written or erased until the next boot.
  bool load(const std::optional<StoredFiring> &firing);

  // `uptime` is in seconds and only compared with itself. `reading` is NaN
  // without a fresh one.

  // A firing starts. `persist` is whether its record was saved: an unsaved
  // firing's id can be used again after a reset, so its trace stays in RAM.
  void begin(const TracedFiring &firing, int64_t uptime, float reading, bool persist);
  // `firing` awaits review, which the store can find out after boot if its
  // records couldn't be read then. Unless it's the one load() rebuilt, forget
  // the trace held and start an empty one for it.
  void offer(const TracedFiring &firing);
  // An interrupted firing carries on, offered or not. Every sample due while
  // the power was off is null. `now` is unix seconds.
  void resume(const ResumedFiring &firing, int64_t uptime, uint32_t now);
  // The firing completed, was cancelled or hit a fault: record the cooling.
  // The firing is left with floor(elapsed / interval) + 1 samples: one due
  // right now takes this reading, and any missed before it are null.
  void end(int64_t uptime, float reading);
  // The interrupted firing was discarded. Its chunks stay until the next
  // firing sweeps them. Does nothing if another firing's trace is held.
  void discard(const TracedFiring &firing);

  // Once a second, after the control work. `now` is unix seconds, 0 while the
  // clock isn't synced. Returns whether it wrote or erased a record.
  bool service(int64_t uptime, uint32_t now, float reading);

  // A page of a firing's trace, less the first `since` samples. Empty for a
  // firing it doesn't hold.
  FiringTrace trace(const TracedFiring &firing, size_t since = 0) const;

 protected:
  struct Section {
    TraceSection name;
    int16_t *samples;
    size_t capacity;
    uint32_t base_interval;
    // its storage keys, and the most samples in one of them
    size_t first_slot;
    size_t slots;
    size_t chunk;

    size_t size = 0;
    uint32_t interval = 0;
    size_t next_slot = 0;
    // samples before this index are in flash, or never will be
    size_t written = 0;

    void clear();
    void thin();
    int64_t last_sample_at() const { return size ? int64_t(size - 1) * interval : 0; }
  };

  enum class Phase : uint8_t {
    // nothing recorded
    EMPTY,
    FIRING,
    // loaded after a reset, until resumed or discarded
    INTERRUPTED,
    COOLING,
    // loaded after a reset, until the clock says how long the kiln has cooled
    AWAITING_CLOCK,
    FINISHED,
  };

  void reset_(const TracedFiring &firing, Phase phase, bool persist);
  void load_chunk_(size_t slot, const TraceChunk &chunk);
  Section &section_(TraceSection name) { return name == TraceSection::FIRING ? firing_ : cooling_; }
  bool cooled_(int16_t tenths) const { return tenths != NO_READING && tenths <= ready_tenths_; }
  void continue_cooling_(int64_t uptime, uint32_t now);
  void sample_(Section &section, int64_t elapsed, int16_t tenths);
  void pad_(Section &section, int64_t elapsed);
  void pad_gap_(Section &section, int64_t elapsed);
  void push_(Section &section, int16_t tenths);
  bool use_flash_();
  bool write_chunk_(Section &section, bool done);
  bool erase_stale_();

  RecordStorage &storage_;
  Warn warn_;
  int32_t ready_tenths_ = 500;

  std::array<int16_t, TRACE_FIRING_SAMPLES> firing_samples_;
  std::array<int16_t, TRACE_COOLING_SAMPLES> cooling_samples_;
  Section firing_;
  Section cooling_;

  TracedFiring traced_;
  // times it has been resumed, written in its chunks
  uint8_t resumes_ = 0;
  Phase phase_ = Phase::EMPTY;
  std::optional<uint32_t> cooling_offset_;
  // uptime at which the section being sampled began. Negative when that was
  // before this boot.
  int64_t section_start_ = 0;
  uint32_t ended_at_ = 0;

  // load() read every slot, so this firmware may write to them
  bool storage_ready_ = false;
  // slots that may hold a record, so sweeping empty ones costs nothing
  std::bitset<TRACE_SLOTS> occupied_;
  // whether this firing's chunks go to flash
  bool persist_ = false;
  // slots below this may hold a chunk left by an earlier firing
  size_t sweep_ = 0;
  bool warned_full_ = false;
  // reused for every record, so service() doesn't allocate
  RecordBytes bytes_;
};

}  // namespace esphome::kiln_api
