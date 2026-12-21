#include "firing_recorder.h"

#include <algorithm>
#include <cmath>

namespace esphome::kiln_api {
namespace {
using record::append;
using record::number;

// A CRC-valid record with any other format byte was written by newer
// firmware: load() then leaves flash alone.
constexpr uint8_t FORMAT = 1;
// format, id, snapshot, resumes, section, interval, offset, cooling offset
constexpr size_t HEADER_BYTES = 21;
constexpr size_t CRC_BYTES = 4;
constexpr size_t MAX_CHUNK_BYTES = HEADER_BYTES + 2 * TRACE_FIRING_CHUNK + CRC_BYTES;
// the cooling offset of a chunk written before the firing ended. Not 0: a
// firing can be cancelled in its first second.
constexpr uint32_t NOT_ENDED = UINT32_MAX;

constexpr int64_t LAST_COOLING_SAMPLE_AT = int64_t(TRACE_COOLING_SAMPLES - 1) * TRACE_COOLING_INTERVAL;

// 60 × 2^n for the firing; the cooling's never changes
bool valid_interval(TraceSection section, uint32_t interval) {
  if (section == TraceSection::COOLING)
    return interval == TRACE_COOLING_INTERVAL;
  if (interval % TRACE_FIRING_INTERVAL)
    return false;
  const uint32_t factor = interval / TRACE_FIRING_INTERVAL;
  return factor && !(factor & (factor - 1));
}
}  // namespace

int16_t to_tenths(float temperature) {
  if (!std::isfinite(temperature))
    return NO_READING;
  // clamped first: lround() is undefined for a float a long can't hold
  return static_cast<int16_t>(std::lround(std::clamp(temperature * 10.0f, -32767.0f, 32767.0f)));
}

void encode_trace_chunk(const TraceChunk &chunk, RecordBytes &bytes) {
  bytes.clear();
  bytes.push_back(FORMAT);
  append(bytes, chunk.id, 4);
  append(bytes, chunk.snapshot, 4);
  bytes.push_back(chunk.resumes);
  bytes.push_back(static_cast<uint8_t>(chunk.section));
  append(bytes, chunk.interval, 4);
  append(bytes, chunk.offset, 2);
  append(bytes, chunk.cooling_offset.value_or(NOT_ENDED), 4);
  for (size_t i = 0; i < chunk.count; ++i)
    append(bytes, static_cast<uint16_t>(chunk.samples[i]), 2);
  record::seal(bytes);
}

bool decode_trace_chunk(const RecordBytes &bytes, TraceChunk &chunk) {
  if (bytes.size() < HEADER_BYTES + 2 + CRC_BYTES || bytes.size() > MAX_CHUNK_BYTES || (bytes.size() - HEADER_BYTES) % 2 ||
      !record::framed(bytes) || bytes[0] != FORMAT || bytes[10] > uint8_t(TraceSection::COOLING))
    return false;
  TraceChunk decoded;
  decoded.id = number(bytes, 1, 4);
  decoded.snapshot = number(bytes, 5, 4);
  decoded.resumes = bytes[9];
  decoded.section = static_cast<TraceSection>(bytes[10]);
  decoded.interval = number(bytes, 11, 4);
  decoded.offset = static_cast<uint16_t>(number(bytes, 15, 2));
  const uint32_t ended = number(bytes, 17, 4);
  if (ended != NOT_ENDED)
    decoded.cooling_offset = ended;
  decoded.count = static_cast<uint8_t>((bytes.size() - HEADER_BYTES - CRC_BYTES) / 2);
  const bool firing = decoded.section == TraceSection::FIRING;
  // cooling is only written once the firing has ended
  if (!firing && !decoded.cooling_offset)
    return false;
  if (!decoded.id || !valid_interval(decoded.section, decoded.interval) ||
      decoded.count > (firing ? TRACE_FIRING_CHUNK : TRACE_COOLING_CHUNK) ||
      size_t(decoded.offset) + decoded.count > (firing ? TRACE_FIRING_SAMPLES : TRACE_COOLING_SAMPLES))
    return false;
  for (size_t i = 0; i < decoded.count; ++i)
    decoded.samples[i] = static_cast<int16_t>(number(bytes, HEADER_BYTES + 2 * i, 2));
  chunk = decoded;
  return true;
}

void FiringTrace::drop(size_t count) {
  for (TraceSamples *part : {&samples, &cooling}) {
    const size_t dropped = std::min(count, part->size);
    part->data += dropped;
    part->size -= dropped;
    count -= dropped;
  }
}

void FiringTrace::limit(size_t count) {
  for (TraceSamples *part : {&samples, &cooling}) {
    if (part->size > count) {
      part->size = count;
      more = true;
    }
    count -= part->size;
  }
}

void FiringRecorder::Section::clear() {
  size = 0;
  interval = base_interval;
  next_slot = 0;
  written = 0;
}

// Keep the even samples at twice the interval. A full section is flushed long
// before the next sample is due, so all of it is in flash by now.
void FiringRecorder::Section::thin() {
  size = (size + 1) / 2;
  for (size_t i = 1; i < size; ++i)
    samples[i] = samples[2 * i];
  interval *= 2;
  written = size;
}

FiringRecorder::FiringRecorder(RecordStorage &storage, Warn warn)
    : storage_(storage),
      warn_(std::move(warn)),
      firing_{TraceSection::FIRING, firing_samples_.data(), TRACE_FIRING_SAMPLES, TRACE_FIRING_INTERVAL,
              0, TRACE_FIRING_SLOTS, TRACE_FIRING_CHUNK},
      cooling_{TraceSection::COOLING, cooling_samples_.data(), TRACE_COOLING_SAMPLES, TRACE_COOLING_INTERVAL,
               TRACE_FIRING_SLOTS, TRACE_COOLING_SLOTS, TRACE_COOLING_CHUNK} {
  bytes_.reserve(MAX_CHUNK_BYTES);
  reset_({}, Phase::EMPTY, false);
}

void FiringRecorder::reset_(const TracedFiring &firing, Phase phase, bool persist) {
  traced_ = firing;
  resumes_ = 0;
  phase_ = phase;
  firing_.clear();
  cooling_.clear();
  cooling_offset_.reset();
  section_start_ = 0;
  ended_at_ = 0;
  persist_ = persist && storage_ready_;
  sweep_ = persist_ ? TRACE_SLOTS : 0;
  warned_full_ = false;
}

bool FiringRecorder::load(const std::optional<StoredFiring> &firing) {
  storage_ready_ = false;
  occupied_.reset();
  const bool ended = firing && firing->ended_at;
  reset_(firing ? TracedFiring(*firing) : TracedFiring{},
         !firing ? Phase::EMPTY : ended ? Phase::FINISHED : Phase::INTERRUPTED, false);

  bool failed = false;
  for (size_t slot = 0; slot < TRACE_SLOTS; ++slot) {
    const auto result = storage_.read(slot, bytes_);
    if (result == RecordStorage::Read::MISSING)
      continue;
    if (result == RecordStorage::Read::ERROR) {
      failed = true;
      continue;
    }
    occupied_.set(slot);
    // a damaged chunk's samples read as null, as a missing one's do
    if (!record::framed(bytes_))
      continue;
    if (bytes_[0] != FORMAT) {
      failed = true;
      continue;
    }
    TraceChunk chunk;
    if (!firing || !decode_trace_chunk(bytes_, chunk) || chunk.id != firing->id || chunk.snapshot != firing->snapshot)
      continue;
    // A firing whose end couldn't be saved can be resumed and end again. Only
    // the run that really ended it knows when that was, and what came after.
    // Firing samples are good whichever run took them.
    const bool last_run = ended && chunk.resumes == firing->resumes;
    if (chunk.section == TraceSection::COOLING && !last_run)
      continue;
    if (!last_run)
      chunk.cooling_offset.reset();
    load_chunk_(slot, chunk);
  }
  storage_ready_ = !failed;
  if (!firing)
    return storage_ready_;

  // without the count, nothing written now could be trusted later either
  persist_ = storage_ready_ && (!ended || firing->resumes);
  sweep_ = persist_ ? TRACE_SLOTS : 0;
  resumes_ = firing->resumes.value_or(0);
  firing_.written = firing_.size;
  cooling_.written = cooling_.size;
  if (!ended)
    return storage_ready_;
  const uint32_t ended_at = *firing->ended_at;
  // The clock may have been set back, but the firing can't have ended before
  // its last sample.
  if (!cooling_offset_ && firing->started_at && ended_at >= firing->started_at)
    cooling_offset_ = std::max<uint32_t>(ended_at - firing->started_at, firing_.last_sample_at());
  if (!cooling_offset_)
    return storage_ready_;
  // As many samples as end() left, whatever was lost off the end, so the
  // indexes `since` counts by don't move. + 1 as one due at the end counts.
  pad_gap_(firing_, int64_t(*cooling_offset_) + 1);
  const bool finished = cooling_.size >= cooling_.capacity ||
                        std::any_of(cooling_.samples, cooling_.samples + cooling_.size,
                                    [this](int16_t tenths) { return cooled_(tenths); });
  if (ended_at && !finished) {
    ended_at_ = ended_at;
    phase_ = Phase::AWAITING_CLOCK;
  }
  return storage_ready_;
}

// Slots are in the order written, so intervals only get coarser.
void FiringRecorder::load_chunk_(size_t slot, const TraceChunk &chunk) {
  Section &section = section_(chunk.section);
  // not where this firmware writes it, so it can't be trusted either
  if (slot < section.first_slot || slot >= section.first_slot + section.slots || chunk.interval < section.interval)
    return;
  // one run ends once, so every chunk that has this agrees
  if (chunk.cooling_offset)
    cooling_offset_ = chunk.cooling_offset;
  while (section.interval < chunk.interval)
    section.thin();
  while (section.size < chunk.offset)
    section.samples[section.size++] = NO_READING;
  std::copy_n(chunk.samples.begin(), chunk.count, section.samples + chunk.offset);
  section.size = std::max<size_t>(section.size, chunk.offset + chunk.count);
  section.next_slot = slot - section.first_slot + 1;
}

void FiringRecorder::begin(const TracedFiring &firing, int64_t uptime, float reading, bool persist) {
  reset_(firing, Phase::FIRING, persist);
  section_start_ = uptime;
  push_(firing_, to_tenths(reading));
}

void FiringRecorder::offer(const TracedFiring &firing) {
  if (phase_ == Phase::INTERRUPTED && traced_ == firing)
    return;
  // its chunks, if any, are left alone until it's resumed
  reset_(firing, Phase::INTERRUPTED, false);
}

void FiringRecorder::resume(const ResumedFiring &firing, int64_t uptime, uint32_t now) {
  offer(firing);
  if (!persist_ && storage_ready_) {
    persist_ = true;
    sweep_ = TRACE_SLOTS;
  }
  resumes_ = firing.resumes;
  // signed: the clock may have been set back
  const int64_t last = firing_.last_sample_at();
  const int64_t elapsed =
      std::max(last, firing.started_at ? int64_t(now) - firing.started_at : last + int64_t(now) - firing.saved_at);
  pad_gap_(firing_, elapsed);
  section_start_ = uptime - elapsed;
  phase_ = Phase::FIRING;
}

void FiringRecorder::end(int64_t uptime, float reading) {
  if (phase_ != Phase::FIRING)
    return;
  const int64_t elapsed = uptime - section_start_;
  cooling_offset_ = static_cast<uint32_t>(elapsed);
  pad_(firing_, elapsed);
  if (int64_t(firing_.size) * firing_.interval == elapsed)
    push_(firing_, to_tenths(reading));
  section_start_ = uptime;
  phase_ = Phase::COOLING;
  push_(cooling_, to_tenths(reading));
}

void FiringRecorder::discard(const TracedFiring &firing) {
  if (phase_ == Phase::INTERRUPTED && traced_ == firing)
    reset_({}, Phase::EMPTY, false);
}

bool FiringRecorder::service(int64_t uptime, uint32_t now, float reading) {
  if (phase_ == Phase::AWAITING_CLOCK && now >= ended_at_)
    continue_cooling_(uptime, now);
  const int64_t elapsed = uptime - section_start_;
  if (phase_ == Phase::FIRING)
    sample_(firing_, elapsed, to_tenths(reading));
  else if (phase_ == Phase::COOLING)
    sample_(cooling_, std::min(elapsed, LAST_COOLING_SAMPLE_AT), to_tenths(reading));
  return use_flash_();
}

FiringTrace FiringRecorder::trace(const TracedFiring &firing, size_t since) const {
  FiringTrace trace;
  if (!firing.id || !(firing == traced_))
    return trace;
  trace.interval = firing_.interval;
  trace.samples = {firing_.samples, firing_.size};
  if (cooling_offset_) {
    trace.cooling_started_after = cooling_offset_;
    trace.cooling = {cooling_.samples, cooling_.size};
  }
  trace.drop(since);
  trace.limit(TRACE_PAGE_SAMPLES);
  return trace;
}

void FiringRecorder::continue_cooling_(int64_t uptime, uint32_t now) {
  const int64_t elapsed = std::max(cooling_.last_sample_at(), int64_t(now) - ended_at_);
  if (elapsed >= int64_t(TRACE_COOLING_SAMPLES) * TRACE_COOLING_INTERVAL) {
    phase_ = Phase::FINISHED;
    return;
  }
  pad_gap_(cooling_, elapsed);
  section_start_ = uptime - elapsed;
  phase_ = Phase::COOLING;
}

// Take the sample due by `elapsed`, if any. Earlier ones missed are null.
void FiringRecorder::sample_(Section &section, int64_t elapsed, int16_t tenths) {
  if (elapsed < int64_t(section.size) * section.interval)
    return;
  while (int64_t(section.size + 1) * section.interval <= elapsed)
    push_(section, NO_READING);
  push_(section, tenths);
}

// Null for every sample due before `elapsed`. However long that is, thinning
// keeps this to about 900 pushes per doubling.
void FiringRecorder::pad_(Section &section, int64_t elapsed) {
  while (int64_t(section.size) * section.interval < elapsed)
    push_(section, NO_READING);
}

// The same across a power cut, with nothing left to write.
void FiringRecorder::pad_gap_(Section &section, int64_t elapsed) {
  pad_(section, elapsed);
  section.written = section.size;
}

void FiringRecorder::push_(Section &section, int16_t tenths) {
  if (section.size >= section.capacity) {
    // the cooling ends when it's full, so this is always the firing
    if (section.name == TraceSection::COOLING)
      return;
    section.thin();
  }
  section.samples[section.size++] = tenths;
  if (section.name == TraceSection::COOLING && phase_ == Phase::COOLING &&
      (section.size >= section.capacity || cooled_(tenths)))
    phase_ = Phase::FINISHED;
}

// At most one write or erase.
bool FiringRecorder::use_flash_() {
  if (!persist_)
    return false;
  return write_chunk_(firing_, phase_ != Phase::FIRING || firing_.size >= firing_.capacity) ||
         write_chunk_(cooling_, phase_ == Phase::FINISHED) || erase_stale_();
}

// Write the next full chunk, or what's left once the section is `done`.
bool FiringRecorder::write_chunk_(Section &section, bool done) {
  while (section.written < section.size) {
    const size_t offset = section.written;
    // The cooling's first sample is written at once, even if it's null: its
    // chunk may be the only one that holds when the firing ended.
    const bool first_cooling = section.name == TraceSection::COOLING && offset == 0;
    const size_t whole = first_cooling ? 1 : section.chunk;
    const size_t count = std::min(whole, section.size - offset);
    if (count < whole && !done)
      return false;
    // written once, whatever comes of it: there are no retries
    section.written += count;
    const int16_t *samples = section.samples + offset;
    // a missing chunk reads as null anyway
    if (!first_cooling && std::all_of(samples, samples + count, [](int16_t tenths) { return tenths == NO_READING; }))
      continue;
    if (section.next_slot >= section.slots) {
      if (!warned_full_ && warn_)
        warn_("Firing trace storage is full: the rest is kept in RAM");
      warned_full_ = true;
      continue;
    }
    TraceChunk chunk;
    chunk.id = traced_.id;
    chunk.snapshot = traced_.snapshot;
    chunk.resumes = resumes_;
    chunk.section = section.name;
    chunk.interval = section.interval;
    chunk.offset = static_cast<uint16_t>(offset);
    chunk.cooling_offset = cooling_offset_;
    chunk.count = static_cast<uint8_t>(count);
    std::copy_n(samples, count, chunk.samples.begin());
    encode_trace_chunk(chunk, bytes_);
    const size_t slot = section.first_slot + section.next_slot++;
    // even a failed write may have left something there to sweep later
    occupied_.set(slot);
    // Not read back: that would be a second operation, and a bad chunk only
    // reads as null. The storage logs a failure.
    storage_.write(slot, bytes_);
    return true;
  }
  return false;
}

// Erase the highest slot left by an earlier firing, skipping empty slots and
// those this firing has used.
bool FiringRecorder::erase_stale_() {
  while (sweep_ > 0) {
    const size_t slot = --sweep_;
    const Section &section = slot < cooling_.first_slot ? firing_ : cooling_;
    if (slot < section.first_slot + section.next_slot || !occupied_.test(slot))
      continue;
    // a failed one is left for the next firing's sweep
    if (storage_.erase(slot))
      occupied_.reset(slot);
    return true;
  }
  return false;
}

}  // namespace esphome::kiln_api
