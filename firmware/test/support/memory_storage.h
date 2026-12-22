#pragma once

// RecordStorage in memory, with the faults flash can have.

#include "record_codec.h"
#include <map>
#include <vector>

namespace esphome::kiln_api {
struct MemoryStorage : RecordStorage {
  std::map<size_t, RecordBytes> records;
  // INTERRUPT: power lost mid-write, leaving half the record.
  // CORRUPT: the write lands with a flipped bit and reports success.
  enum class Fault { NONE, FULL, INTERRUPT, CORRUPT, READ_ERROR } fault = Fault::NONE;
  unsigned writes = 0;
  // keys erased, in order
  std::vector<size_t> erased;
  size_t fail_read_key = SIZE_MAX;
  size_t fail_write_key = SIZE_MAX;
  size_t fail_erase_key = SIZE_MAX;

  Read read(size_t key, RecordBytes &bytes) override {
    if (fault == Fault::READ_ERROR || key == fail_read_key)
      return Read::ERROR;
    if (!records.count(key))
      return Read::MISSING;
    bytes = records.at(key);
    return Read::FOUND;
  }

  bool write(size_t key, const RecordBytes &bytes) override {
    ++writes;
    if (fault == Fault::FULL || key == fail_write_key)
      return false;
    records[key] = bytes;
    if (fault == Fault::INTERRUPT) {
      records[key].resize(bytes.size() / 2);
      return false;
    }
    if (fault == Fault::CORRUPT)
      records[key].back() ^= 1;
    return true;
  }

  bool erase(size_t key) override {
    erased.push_back(key);
    if (fault == Fault::READ_ERROR || key == fail_erase_key)
      return false;
    records.erase(key);
    return true;
  }
};
}  // namespace esphome::kiln_api
