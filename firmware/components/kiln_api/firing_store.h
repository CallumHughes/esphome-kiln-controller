#pragma once

// The running firing's checkpoint in flash, so a firing cut short by a reset
// or power cut can be offered for resuming. Plain C++17 with no ESPHome
// includes, so the host tests can build it. See "Firing recovery" in
// firmware/README.md for the record layout, write cadence and failure modes.

#include <cmath>
#include <cstdint>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "record_codec.h"
#include "schedule_runner.h"

namespace esphome::kiln_api {

// What was fired: copied when the firing starts, so editing or deleting a
// library entry never changes it.
struct FiringSnapshot {
  uint32_t id = 0;
  // unix seconds, 0 when the clock wasn't synced
  uint32_t started_at = 0;
  int start_temperature = 0;
  std::string name;
  std::vector<ScheduleStep> steps;
  // The CRC its record ends with, set by decode_snapshot(), or by KilnApi from
  // FiringStore::snapshot_checksum(). It isn't a field of the record, and isn't
  // compared.
  uint32_t checksum = 0;
  bool operator==(const FiringSnapshot &other) const;
};

enum class FiringPhase : uint8_t { RAMP = 0, HOLD = 1 };

inline float firing_peak(float peak, float current) {
  return std::isfinite(current) && current > peak ? current : peak;
}

// How far the firing had got.
struct FiringProgress {
  uint32_t id = 0;
  // orders the two copies; set by FiringStore::checkpoint()
  uint32_t sequence = 0;
  int step = 0;
  // HOLD once the step's hold has begun, including while a resumed firing
  // climbs back to the hold's target
  FiringPhase phase = FiringPhase::RAMP;
  // seconds of hold still to run, 0 while ramping
  int hold_remaining = 0;
  float target_temperature = 0;
  float temperature = 0;
  float peak_temperature = 0;
  // unix seconds, 0 when the clock wasn't synced
  uint32_t saved_at = 0;
  // times this firing has been resumed
  uint8_t resumes = 0;
  bool operator==(const FiringProgress &other) const;
};

enum class FiringOutcome : uint8_t { COMPLETED = 1, CANCELLED = 2, FAULT = 3, DISCARDED = 4 };

// The last firing that stopped. Kept for a last-firing summary (#69).
struct FiringEnd {
  uint32_t id = 0;
  FiringOutcome outcome = FiringOutcome::COMPLETED;
  // unix seconds, 0 when the clock wasn't synced
  uint32_t ended_at = 0;
  float peak_temperature = 0;
};

struct FiringSummary {
  FiringSnapshot snapshot;
  FiringEnd end;
  // Available only on the boot that saw the firing stop.
  std::optional<uint32_t> stopped_uptime;
  // Times it had been resumed when it ended, from its last checkpoint. Read
  // by load() only; nullopt if no checkpoint of it survived. It tells one
  // run of a firing from the next: resume() saves the new count in both
  // copies before any heat, and check_recovery() refuses before it can wrap.
  std::optional<uint8_t> resumes;

  bool recent(uint32_t now, uint32_t uptime) const {
    constexpr uint32_t DAY = 24 * 60 * 60;
    if (stopped_uptime)
      return uptime - *stopped_uptime < DAY;
    return end.ended_at && now >= end.ended_at && now - end.ended_at < DAY;
  }
};

// A firing that was running when the controller last stopped.
struct InterruptedFiring {
  FiringSnapshot snapshot;
  // nullopt when no valid checkpoint of this firing survived
  std::optional<FiringProgress> progress;
};

// What GET /kiln/firing describes while nothing runs: the interrupted firing
// awaiting review, which has no end yet, else the last one. A failed stop can
// leave one of each with the same id, so never take one's end for the other.
struct StoppedFiring {
  // null when there's neither
  const FiringSnapshot *snapshot = nullptr;
  const FiringEnd *end = nullptr;
};
inline StoppedFiring stopped_firing(const InterruptedFiring *interrupted, const FiringSummary *last) {
  if (interrupted)
    return {&interrupted->snapshot, nullptr};
  if (last)
    return {&last->snapshot, &last->end};
  return {};
}

// Record keys. The snapshot alternates by firing id, the progress by
// sequence, so an interrupted write always leaves the other copy.
constexpr size_t FIRING_SNAPSHOT_KEY = 0;  // and 1
constexpr size_t FIRING_PROGRESS_KEY = 2;  // and 3
constexpr size_t FIRING_END_KEY = 4;

RecordBytes encode_snapshot(const FiringSnapshot &snapshot);
bool decode_snapshot(const RecordBytes &bytes, FiringSnapshot &snapshot);
RecordBytes encode_progress(const FiringProgress &progress);
bool decode_progress(const RecordBytes &bytes, FiringProgress &progress);
RecordBytes encode_end(const FiringEnd &end);
bool decode_end(const RecordBytes &bytes, FiringEnd &end);

// Safe to call from the control loop and the HTTP task.
class FiringStore {
 public:
  explicit FiringStore(RecordStorage &storage) : storage_(storage) {}

  // Read the records at boot. False when storage can't be read or holds a
  // format this firmware doesn't know: then nothing is offered or written.
  bool load(std::optional<FiringSummary> *summary = nullptr);
  bool ready() const;

  // The firing to offer for resuming, if any.
  std::optional<InterruptedFiring> interrupted() const;
  // Call `read` with the firing to offer, or nullptr, under the store lock,
  // without copying it. `read` must not call back into the store.
  template<typename F> decltype(auto) read_interrupted(F &&read) const {
    std::lock_guard<std::mutex> lock(mutex_);
    return read(interrupted_ ? &*interrupted_ : static_cast<const InterruptedFiring *>(nullptr));
  }
  bool has_interrupted() const;
  bool has_pending_end() const;
  // The last firing that stopped, if its record survived.
  std::optional<FiringEnd> last_end() const;

  // Record a new firing and return its id, never 0. If the snapshot couldn't
  // be saved, or the store isn't ready, the firing still gets an id and runs,
  // but recorded() is false for it and it can't be recovered. Ids are unique
  // within a boot, and across boots only while the store works: a disabled
  // store numbers from 1 again on each boot.
  uint32_t begin(FiringSnapshot snapshot);
  // The CRC of the snapshot last given to begin(), saved or not. It tells apart
  // firings given the same id.
  uint32_t snapshot_checksum() const;
  // Whether firing `id` has its snapshot saved: begun or resumed, and not ended.
  bool recorded(uint32_t id) const;
  // Save the progress of firing `progress.id`. Does nothing unless recorded().
  bool checkpoint(FiringProgress progress);
  // Verify both copies of the incremented resume count before releasing the firing.
  bool resume(uint32_t id, uint32_t now, float temperature);
  // Cancel a running firing, retry a failed stop or discard an interruption.
  bool cancel(uint32_t running_id, uint32_t now, float peak_temperature);
  // Firing `id` (running or interrupted) has stopped: write its end, so no
  // later boot offers it. If that write fails, erase its progress instead.
  // False if neither operation could be verified. Retry with the same id.
  // True at once for a firing that was never recorded: nothing to invalidate.
  bool end(uint32_t id, FiringOutcome outcome, uint32_t ended_at, float peak_temperature);

 protected:
  bool load_(std::optional<FiringSummary> *summary = nullptr);
  bool checkpoint_(FiringProgress progress);
  bool end_(FiringEnd end);
  // not running as recorded, under review or awaiting its end: nothing of
  // firing `id` is on flash to invalidate
  bool unrecorded_(uint32_t id) const;
  bool write_checked_(size_t key, const RecordBytes &bytes);

  RecordStorage &storage_;
  mutable std::mutex mutex_;
  bool ready_ = false;
  bool cancel_pending_read_ = false;
  uint32_t next_id_ = 1;
  uint32_t next_sequence_ = 1;
  // the running firing whose snapshot is saved, or 0
  uint32_t recorded_ = 0;
  uint32_t snapshot_checksum_ = 0;
  // the progress copy (0 or 1) holding the latest checkpoint
  unsigned progress_copy_ = 1;
  std::optional<InterruptedFiring> interrupted_;
  std::optional<FiringEnd> last_end_;
  std::optional<FiringEnd> pending_end_;
};

}  // namespace esphome::kiln_api
