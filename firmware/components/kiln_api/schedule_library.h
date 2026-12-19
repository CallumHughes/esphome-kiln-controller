#pragma once

#include "schedule_runner.h"
#include <cstdint>
#include <string_view>

namespace esphome::kiln_api {

constexpr size_t LIBRARY_CAPACITY = 20;
constexpr size_t LIBRARY_STEPS = 40;
constexpr size_t LIBRARY_NAME_BYTES = 64;
// A deletion marker: header and CRC with no name or steps. Every active
// record is larger.
constexpr size_t TOMBSTONE_BYTES = 15;
constexpr size_t RECORD_MAX_BYTES = TOMBSTONE_BYTES + LIBRARY_NAME_BYTES + 6 * LIBRARY_STEPS;

struct SavedSchedule {
  // The slot and incarnation form the public ID. A tombstone retains both
  // counters so reusing a deleted slot never reuses its identity.
  uint32_t incarnation = 0;
  uint32_t revision = 0;
  std::string name;
  std::vector<ScheduleStep> steps;
  bool active() const { return !steps.empty(); }
  std::string id(size_t slot) const;
};

using RecordBytes = std::vector<uint8_t>;
class LibraryStorage {
 public:
  enum class Read { MISSING, FOUND, ERROR };
  virtual Read read(size_t key, RecordBytes &bytes) = 0;
  virtual bool write(size_t key, const RecordBytes &bytes) = 0;
  virtual ~LibraryStorage() = default;
};

enum class LibraryResult { OK, MISSING, STALE, DUPLICATE, FULL, STORAGE };

// All requests run serially on web_server_idf's single HTTP task. The
// control loop never reads or mutates this cache.
class ScheduleLibrary {
 public:
  explicit ScheduleLibrary(LibraryStorage &storage) : storage_(storage) {}
  bool load();
  bool ready() const { return ready_; }
  const auto &entries() const { return entries_; }
  size_t find(std::string_view id) const;
  // Empty id creates, empty steps on an existing id deletes. The caller
  // validates the request before handing over the candidate.
  LibraryResult save(std::string_view id, SavedSchedule candidate, size_t &slot);

 protected:
  LibraryStorage &storage_;
  std::array<SavedSchedule, LIBRARY_CAPACITY> entries_{};
  std::array<unsigned, LIBRARY_CAPACITY> copies_{};
  bool ready_ = false;
};

bool normalize_library_name(std::string &name);

}  // namespace esphome::kiln_api
