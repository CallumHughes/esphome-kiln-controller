#pragma once

// RecordStorage in memory, with the faults flash can have.

#include "record_codec.h"
#include <map>

namespace esphome::kiln_api {
struct MemoryStorage : RecordStorage {
  std::map<size_t, RecordBytes> records;
  // INTERRUPT: power lost mid-write, leaving half the record.
  // CORRUPT: the write lands with a flipped bit and reports success.
  enum class Fault { NONE, FULL, INTERRUPT, CORRUPT, READ_ERROR } fault = Fault::NONE;
  unsigned writes = 0;
  size_t fail_write_key = SIZE_MAX;
  size_t fail_erase_key = SIZE_MAX;

  Read read(size_t key, RecordBytes &bytes) override {
    if (fault == Fault::READ_ERROR)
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
    if (fault == Fault::READ_ERROR || key == fail_erase_key)
      return false;
    records.erase(key);
    return true;
  }
};
}  // namespace esphome::kiln_api
