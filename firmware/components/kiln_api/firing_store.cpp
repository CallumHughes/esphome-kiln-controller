#include "firing_store.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace esphome::kiln_api {
namespace {
using record::append;
using record::append_float;
using record::framed;
using record::number;
using record::number_float;

// One format byte per record kind. A CRC-valid record with any other format
// byte was written by newer firmware: load() then disables the store.
constexpr uint8_t FORMAT = 1;
constexpr size_t SNAPSHOT_HEADER = 15;
constexpr size_t PROGRESS_BYTES = 37;
constexpr size_t END_BYTES = 18;
constexpr int MAX_HOLD_SECONDS = MAX_HOLD * 60;

bool finite(float value) { return std::isfinite(value); }
}  // namespace

bool FiringSnapshot::operator==(const FiringSnapshot &other) const {
  return id == other.id && started_at == other.started_at && start_temperature == other.start_temperature &&
         name == other.name && steps == other.steps;
}

bool FiringProgress::operator==(const FiringProgress &other) const {
  return id == other.id && sequence == other.sequence && step == other.step && phase == other.phase &&
         hold_remaining == other.hold_remaining && target_temperature == other.target_temperature &&
         temperature == other.temperature && peak_temperature == other.peak_temperature &&
         saved_at == other.saved_at && resumes == other.resumes;
}

RecordBytes encode_snapshot(const FiringSnapshot &snapshot) {
  RecordBytes bytes;
  bytes.reserve(SNAPSHOT_HEADER + snapshot.name.size() + 6 * snapshot.steps.size() + 4);
  bytes.push_back(FORMAT);
  append(bytes, snapshot.id, 4);
  append(bytes, snapshot.started_at, 4);
  append(bytes, static_cast<uint16_t>(static_cast<int16_t>(snapshot.start_temperature)), 2);
  append(bytes, snapshot.name.size(), 2);
  append(bytes, snapshot.steps.size(), 2);
  bytes.insert(bytes.end(), snapshot.name.begin(), snapshot.name.end());
  for (const auto &step : snapshot.steps)
    for (int value : step)
      append(bytes, value, 2);
  record::seal(bytes);
  return bytes;
}

bool decode_snapshot(const RecordBytes &bytes, FiringSnapshot &snapshot) {
  if (bytes.size() < SNAPSHOT_HEADER + 4 || !framed(bytes) || bytes[0] != FORMAT)
    return false;
  const size_t length = number(bytes, 11, 2), count = number(bytes, 13, 2);
  if (bytes.size() != SNAPSHOT_HEADER + length + 6 * count + 4)
    return false;
  FiringSnapshot decoded;
  decoded.id = number(bytes, 1, 4);
  decoded.started_at = number(bytes, 5, 4);
  decoded.start_temperature = static_cast<int16_t>(number(bytes, 9, 2));
  decoded.name.assign(bytes.begin() + SNAPSHOT_HEADER, bytes.begin() + SNAPSHOT_HEADER + length);
  for (size_t i = SNAPSHOT_HEADER + length; i < bytes.size() - 4; i += 6)
    decoded.steps.push_back({int(number(bytes, i, 2)), int(number(bytes, i + 2, 2)), int(number(bytes, i + 4, 2))});
  if (!decoded.id || ScheduleRunner::validate(decoded.steps))
    return false;
  decoded.checksum = number(bytes, bytes.size() - 4, 4);
  snapshot = std::move(decoded);
  return true;
}

RecordBytes encode_progress(const FiringProgress &progress) {
  RecordBytes bytes;
  bytes.reserve(PROGRESS_BYTES);
  bytes.push_back(FORMAT);
  append(bytes, progress.id, 4);
  append(bytes, progress.sequence, 4);
  append(bytes, progress.step, 2);
  bytes.push_back(static_cast<uint8_t>(progress.phase));
  append(bytes, progress.hold_remaining, 4);
  append_float(bytes, progress.target_temperature);
  append_float(bytes, progress.temperature);
  append_float(bytes, progress.peak_temperature);
  append(bytes, progress.saved_at, 4);
  bytes.push_back(progress.resumes);
  record::seal(bytes);
  return bytes;
}

bool decode_progress(const RecordBytes &bytes, FiringProgress &progress) {
  if (bytes.size() != PROGRESS_BYTES || !framed(bytes) || bytes[0] != FORMAT)
    return false;
  FiringProgress decoded;
  decoded.id = number(bytes, 1, 4);
  decoded.sequence = number(bytes, 5, 4);
  decoded.step = int(number(bytes, 9, 2));
  const uint8_t phase = bytes[11];
  const uint32_t hold = number(bytes, 12, 4);
  decoded.target_temperature = number_float(bytes, 16);
  decoded.temperature = number_float(bytes, 20);
  decoded.peak_temperature = number_float(bytes, 24);
  decoded.saved_at = number(bytes, 28, 4);
  decoded.resumes = bytes[32];
  if (!decoded.id || !decoded.sequence || phase > 1 || hold > uint32_t(MAX_HOLD_SECONDS))
    return false;
  decoded.phase = static_cast<FiringPhase>(phase);
  decoded.hold_remaining = int(hold);
  // a hold has time left; a ramp has none
  if ((decoded.phase == FiringPhase::HOLD) != (decoded.hold_remaining > 0))
    return false;
  if (!finite(decoded.target_temperature) || !finite(decoded.temperature) || !finite(decoded.peak_temperature))
    return false;
  progress = decoded;
  return true;
}

RecordBytes encode_end(const FiringEnd &end) {
  RecordBytes bytes;
  bytes.reserve(END_BYTES);
  bytes.push_back(FORMAT);
  append(bytes, end.id, 4);
  bytes.push_back(static_cast<uint8_t>(end.outcome));
  append(bytes, end.ended_at, 4);
  append_float(bytes, end.peak_temperature);
  record::seal(bytes);
  return bytes;
}

bool decode_end(const RecordBytes &bytes, FiringEnd &end) {
  if (bytes.size() != END_BYTES || !framed(bytes) || bytes[0] != FORMAT)
    return false;
  const uint8_t outcome = bytes[5];
  if (outcome < uint8_t(FiringOutcome::COMPLETED) || outcome > uint8_t(FiringOutcome::DISCARDED))
    return false;
  end.id = number(bytes, 1, 4);
  end.outcome = static_cast<FiringOutcome>(outcome);
  end.ended_at = number(bytes, 6, 4);
  end.peak_temperature = number_float(bytes, 10);
  return end.id != 0;
}

bool FiringStore::load(std::optional<FiringSummary> *summary) {
  std::lock_guard<std::mutex> lock(mutex_);
  next_id_ = 1;
  return load_(summary);
}

bool FiringStore::load_(std::optional<FiringSummary> *summary) {
  if (summary)
    summary->reset();
  ready_ = false;
  cancel_pending_read_ = false;
  interrupted_.reset();
  last_end_.reset();
  pending_end_.reset();
  next_sequence_ = 1;
  recorded_ = 0;
  progress_copy_ = 1;

  // FOUND, MISSING, or false from load() for a read error or a newer format
  bool failed = false;
  auto read = [&](size_t key, RecordBytes &bytes) {
    auto result = storage_.read(key, bytes);
    if (result == RecordStorage::Read::ERROR || (result == RecordStorage::Read::FOUND && framed(bytes) &&
                                                 bytes[0] != FORMAT))
      failed = true;
    return result == RecordStorage::Read::FOUND;
  };

  uint32_t newest = 0;
  RecordBytes bytes;
  bool end_damaged = false;
  if (read(FIRING_END_KEY, bytes)) {
    FiringEnd end;
    if (decode_end(bytes, end)) {
      last_end_ = end;
      newest = end.id;
    } else {
      end_damaged = true;
    }
  }

  std::optional<FiringSnapshot> snapshot;
  for (size_t copy = 0; copy < 2; ++copy) {
    FiringSnapshot candidate;
    if (read(FIRING_SNAPSHOT_KEY + copy, bytes) && decode_snapshot(bytes, candidate)) {
      newest = std::max(newest, candidate.id);
      if (!snapshot || candidate.id > snapshot->id)
        snapshot = std::move(candidate);
    }
  }

  std::optional<FiringProgress> progress[2];
  for (unsigned copy = 0; copy < 2; ++copy) {
    FiringProgress candidate;
    if (read(FIRING_PROGRESS_KEY + copy, bytes) && decode_progress(bytes, candidate)) {
      newest = std::max(newest, candidate.id);
      next_sequence_ = std::max(next_sequence_, candidate.sequence + 1);
      progress[copy] = candidate;
    }
  }
  if (failed)
    return false;
  // the next checkpoint overwrites the older (or damaged) copy
  progress_copy_ = progress[1] && (!progress[0] || progress[1]->sequence > progress[0]->sequence) ? 1 : 0;
  next_id_ = std::max(next_id_, newest + 1);

  // A damaged end record could belong to the newest snapshot, so offer
  // nothing rather than risk restarting a firing that was stopped.
  const uint32_t ended = last_end_ ? last_end_->id : 0;
  if (snapshot && !end_damaged && snapshot->id > ended) {
    InterruptedFiring firing{*snapshot, std::nullopt};
    for (const auto &copy : progress) {
      if (!copy || copy->id != snapshot->id || (firing.progress && firing.progress->sequence > copy->sequence))
        continue;
      // a checkpoint that doesn't fit its own schedule is as good as damaged
      if (copy->step < 0 || copy->step >= int(snapshot->steps.size()))
        continue;
      if (copy->phase == FiringPhase::HOLD && copy->hold_remaining > snapshot->steps[copy->step][2] * 60)
        continue;
      firing.progress = copy;
    }
    interrupted_ = std::move(firing);
  } else if (summary && snapshot && last_end_ && snapshot->id == ended && ended == newest &&
             last_end_->outcome != FiringOutcome::DISCARDED) {
    std::optional<uint8_t> resumes;
    uint32_t sequence = 0;
    for (const auto &copy : progress) {
      if (copy && copy->id == ended && copy->sequence > sequence) {
        sequence = copy->sequence;
        resumes = copy->resumes;
      }
    }
    *summary = FiringSummary{std::move(*snapshot), *last_end_, std::nullopt, resumes};
  }
  ready_ = true;
  return true;
}

bool FiringStore::ready() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return ready_;
}

std::optional<InterruptedFiring> FiringStore::interrupted() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return interrupted_;
}

bool FiringStore::has_interrupted() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return interrupted_.has_value();
}

bool FiringStore::has_pending_end() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return cancel_pending_read_ || pending_end_.has_value();
}

std::optional<FiringEnd> FiringStore::last_end() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return last_end_;
}

bool FiringStore::write_checked_(size_t key, const RecordBytes &bytes) {
  RecordBytes check;
  return storage_.write(key, bytes) && storage_.read(key, check) == RecordStorage::Read::FOUND && check == bytes;
}

uint32_t FiringStore::begin(FiringSnapshot snapshot) {
  std::lock_guard<std::mutex> lock(mutex_);
  snapshot.id = next_id_++;
  recorded_ = 0;
  const RecordBytes bytes = encode_snapshot(snapshot);
  snapshot_checksum_ = number(bytes, bytes.size() - 4, 4);
  if (!ready_ || pending_end_)
    return snapshot.id;
  interrupted_.reset();
  if (write_checked_(FIRING_SNAPSHOT_KEY + (snapshot.id & 1), bytes))
    recorded_ = snapshot.id;
  return snapshot.id;
}

uint32_t FiringStore::snapshot_checksum() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return snapshot_checksum_;
}

bool FiringStore::recorded(uint32_t id) const {
  std::lock_guard<std::mutex> lock(mutex_);
  return id && id == recorded_;
}

bool FiringStore::unrecorded_(uint32_t id) const {
  return id != recorded_ && !(interrupted_ && interrupted_->snapshot.id == id) &&
         !(pending_end_ && pending_end_->id == id);
}

bool FiringStore::checkpoint(FiringProgress progress) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (!progress.id || progress.id != recorded_)
    return false;
  return checkpoint_(progress);
}

bool FiringStore::checkpoint_(FiringProgress progress) {
  if (!ready_ || !progress.id)
    return false;
  progress.sequence = next_sequence_++;
  const unsigned copy = 1 - progress_copy_;
  if (!write_checked_(FIRING_PROGRESS_KEY + copy, encode_progress(progress)))
    return false;
  progress_copy_ = copy;
  return true;
}

bool FiringStore::resume(uint32_t id, uint32_t now, float temperature) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (!interrupted_ || interrupted_->snapshot.id != id || !interrupted_->progress)
    return false;
  FiringProgress progress = *interrupted_->progress;
  progress.saved_at = now;
  progress.target_temperature = temperature;
  progress.temperature = temperature;
  progress.peak_temperature = firing_peak(progress.peak_temperature, temperature);
  ++progress.resumes;
  // Either copy can become the fallback after a reset. Replace and verify
  // both before allowing heat so neither can refund a successful resume.
  if (!checkpoint_(progress) || !checkpoint_(progress))
    return false;
  interrupted_.reset();
  recorded_ = id;
  return true;
}

bool FiringStore::cancel(uint32_t running_id, uint32_t now, float peak_temperature) {
  std::lock_guard<std::mutex> lock(mutex_);
  // A failed boot read can hide a recoverable firing. Re-read before
  // acknowledging even an idle cancel, preserving ids issued this boot.
  if (!ready_ && !load_()) {
    cancel_pending_read_ = true;
    return false;
  }
  if (pending_end_)
    return end_(*pending_end_);
  if (interrupted_) {
    const float peak = interrupted_->progress ? interrupted_->progress->peak_temperature : 0;
    return end_({interrupted_->snapshot.id, FiringOutcome::DISCARDED, now, peak});
  }
  // a firing that was never recorded left nothing to invalidate
  return !running_id || unrecorded_(running_id) ||
         end_({running_id, FiringOutcome::CANCELLED, now, peak_temperature});
}

bool FiringStore::end(uint32_t id, FiringOutcome outcome, uint32_t ended_at, float peak_temperature) {
  std::lock_guard<std::mutex> lock(mutex_);
  // a firing that was never recorded left nothing to invalidate
  if (id && unrecorded_(id))
    return true;
  return end_({id, outcome, ended_at, peak_temperature});
}

bool FiringStore::end_(FiringEnd end) {
  if (recorded_ == end.id)
    recorded_ = 0;
  if (!ready_ || !end.id)
    return false;
  if (!finite(end.peak_temperature))
    end.peak_temperature = 0;
  if (write_checked_(FIRING_END_KEY, encode_end(end))) {
    last_end_ = end;
  } else {
    // Either copy could make the firing resumable. Attempt both even if
    // the first erase fails, and verify absence before acknowledging.
    bool cleared = true;
    for (unsigned copy = 0; copy < 2; ++copy) {
      const size_t key = FIRING_PROGRESS_KEY + copy;
      RecordBytes check;
      if (!storage_.erase(key) || storage_.read(key, check) != RecordStorage::Read::MISSING)
        cleared = false;
    }
    if (!cleared) {
      // A stopped runner has already forgotten its id. Keep it for retries.
      // A failed discard still has the interrupted firing to retry against.
      if (!interrupted_)
        pending_end_ = end;
      return false;
    }
  }
  pending_end_.reset();
  if (interrupted_ && interrupted_->snapshot.id == end.id)
    interrupted_.reset();
  return true;
}

}  // namespace esphome::kiln_api
