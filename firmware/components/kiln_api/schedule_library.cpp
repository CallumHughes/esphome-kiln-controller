#include "schedule_library.h"

#include <algorithm>
#include <tuple>
#include <utility>

namespace esphome::kiln_api {
namespace {

// ECMAScript trim whitespace, matching the shared contract.
bool whitespace(uint32_t c) {
  return (c >= 9 && c <= 13) || c == 32 || c == 0xa0 || c == 0x1680 ||
         (c >= 0x2000 && c <= 0x200a) || c == 0x2028 || c == 0x2029 ||
         c == 0x202f || c == 0x205f || c == 0x3000 || c == 0xfeff;
}

uint32_t checksum(const RecordBytes &bytes) {
  uint32_t crc = UINT32_MAX;
  for (uint8_t byte : bytes) {
    crc ^= byte;
    for (int bit = 0; bit < 8; ++bit)
      crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320U : 0U);
  }
  return ~crc;
}

// Little endian. Only the encoded bytes go to flash, never compiler padding.
void append(RecordBytes &bytes, uint32_t value, unsigned width) {
  for (unsigned i = 0; i < width; ++i)
    bytes.push_back(static_cast<uint8_t>(value >> (8 * i)));
}

uint32_t number(const RecordBytes &bytes, size_t offset, unsigned width) {
  uint32_t value = 0;
  for (unsigned i = 0; i < width; ++i)
    value |= uint32_t(bytes[offset + i]) << (8 * i);
  return value;
}

constexpr uint8_t FORMAT = 1;

// Every format, present and future, starts with its format byte and ends with
// this CRC over the rest. That framing tells a newer record, which must never
// be overwritten, from a damaged copy, which its sibling replaces.
bool framed(const RecordBytes &bytes) {
  if (bytes.size() < 5)
    return false;
  const RecordBytes body(bytes.begin(), bytes.end() - 4);
  return number(bytes, bytes.size() - 4, 4) == checksum(body);
}

RecordBytes encode(const SavedSchedule &entry) {
  RecordBytes bytes;
  bytes.reserve(RECORD_MAX_BYTES);
  bytes.push_back(FORMAT);
  append(bytes, entry.incarnation, 4);
  append(bytes, entry.revision, 4);
  bytes.push_back(entry.name.size());
  bytes.push_back(entry.steps.size());
  bytes.insert(bytes.end(), entry.name.begin(), entry.name.end());
  for (const auto &step : entry.steps)
    for (int value : step)
      append(bytes, value, 2);
  append(bytes, checksum(bytes), 4);
  return bytes;
}

bool decode(RecordBytes &bytes, SavedSchedule &entry) {
  if (bytes.size() < TOMBSTONE_BYTES || bytes.size() > RECORD_MAX_BYTES)
    return false;
  const uint32_t crc = number(bytes, bytes.size() - 4, 4);
  bytes.resize(bytes.size() - 4);
  if (crc != checksum(bytes))
    return false;
  entry.incarnation = number(bytes, 1, 4);
  entry.revision = number(bytes, 5, 4);
  const size_t length = bytes[9], count = bytes[10];
  if (!entry.incarnation || !entry.revision || count > LIBRARY_STEPS ||
      bytes.size() != 11 + length + count * 6)
    return false;
  if (!count)
    return length == 0;
  entry.name.assign(bytes.begin() + 11, bytes.begin() + 11 + length);
  if (!normalize_library_name(entry.name) || entry.name.size() != length)
    return false;
  for (size_t i = 11 + length; i < bytes.size(); i += 6) {
    entry.steps.push_back({int(number(bytes, i, 2)), int(number(bytes, i + 2, 2)), int(number(bytes, i + 4, 2))});
  }
  return !ScheduleRunner::validate(entry.steps);
}
}  // namespace

bool normalize_library_name(std::string &name) {
  size_t first = name.size(), last = 0;
  for (size_t i = 0; i < name.size();) {
    const size_t start = i;
    uint32_t c = static_cast<uint8_t>(name[i++]);
    if (c >= 0x80) {
      if (c < 0xc2 || c > 0xf4)
        return false;
      const unsigned extra = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
      c &= 0x7f >> (extra + 1);
      for (unsigned j = 0; j < extra; ++j) {
        if (i == name.size() || (name[i] & 0xc0) != 0x80)
          return false;
        c = (c << 6) | (name[i++] & 0x3f);
      }
      if ((extra == 2 && c < 0x800) || (extra == 3 && c < 0x10000) ||
          (c >= 0xd800 && c <= 0xdfff) || c > 0x10ffff)
        return false;
    }
    if (!c)
      return false;
    if (!whitespace(c)) {
      first = std::min(first, start);
      last = i;
    }
  }
  if (!last || last - first > LIBRARY_NAME_BYTES)
    return false;
  name = name.substr(first, last - first);
  return true;
}

std::string SavedSchedule::id(size_t slot) const {
  return std::to_string(slot) + "-" + std::to_string(incarnation);
}

bool ScheduleLibrary::load() {
  ready_ = false;
  for (size_t i = 0; i < entries_.size(); ++i) {
    auto &best = entries_[i];
    best = {};
    bool found = false;
    for (unsigned copy = 0; copy < 2; ++copy) {
      RecordBytes bytes;
      auto result = storage_.read(2 * i + copy, bytes);
      if (result == LibraryStorage::Read::MISSING)
        continue;
      if (result == LibraryStorage::Read::ERROR)
        return false;
      if (framed(bytes) && bytes.front() != FORMAT)
        return false;  // Never overwrite a newer format on downgrade.
      // A damaged copy is skipped. The slot fails only if no copy decodes,
      // and the next save overwrites the damaged one.
      found = true;
      SavedSchedule candidate;
      if (decode(bytes, candidate) && std::tie(candidate.incarnation, candidate.revision) >
                                     std::tie(best.incarnation, best.revision)) {
        best = std::move(candidate);
        copies_[i] = copy;
      }
    }
    if (found && !best.revision)
      return false;
  }
  ready_ = true;
  return true;
}

size_t ScheduleLibrary::find(std::string_view id) const {
  for (size_t i = 0; i < entries_.size(); ++i)
    if (entries_[i].active() && entries_[i].id(i) == id)
      return i;
  return entries_.size();
}

LibraryResult ScheduleLibrary::save(std::string_view id, SavedSchedule candidate, size_t &slot) {
  if (!ready_)
    return LibraryResult::STORAGE;
  slot = find(id);
  if (!id.empty()) {
    if (slot == entries_.size())
      return LibraryResult::MISSING;
    if (entries_[slot].revision != candidate.revision)
      return LibraryResult::STALE;
  }
  for (size_t i = 0; i < entries_.size(); ++i) {
    if (candidate.active() && i != slot && entries_[i].name == candidate.name)
      return LibraryResult::DUPLICATE;
    if (slot == entries_.size() && !entries_[i].active())
      slot = i;
  }
  if (slot == entries_.size())
    return LibraryResult::FULL;
  const auto &old = entries_[slot];
  if (old.active() && candidate.name == old.name && candidate.steps == old.steps)
    return LibraryResult::OK;
  candidate.incarnation = old.incarnation + (id.empty() ? 1 : 0);
  candidate.revision = id.empty() ? 1 : old.revision + 1;
  if (!candidate.incarnation || !candidate.revision)
    return LibraryResult::STORAGE;

  const unsigned copy = 1 - copies_[slot];
  const size_t key = 2 * slot + copy;
  const auto bytes = encode(candidate);
  RecordBytes check;
  if (!storage_.write(key, bytes) || storage_.read(key, check) != LibraryStorage::Read::FOUND || check != bytes) {
    // A commit error can leave the new record durable. Reconcile before
    // accepting another revision instead of trusting the old RAM copy.
    load();
    return LibraryResult::STORAGE;
  }
  entries_[slot] = std::move(candidate);
  copies_[slot] = copy;
  return LibraryResult::OK;
}

}  // namespace esphome::kiln_api
