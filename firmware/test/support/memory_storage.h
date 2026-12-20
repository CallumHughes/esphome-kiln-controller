#pragma once

#include "schedule_library.h"
#include <map>

namespace esphome::kiln_api {
struct MemoryStorage : LibraryStorage {
  std::map<size_t, RecordBytes> records;
  enum class Fault { NONE, FULL, INTERRUPT, CORRUPT, READ_ERROR } fault = Fault::NONE;
  unsigned writes = 0;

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
    if (fault == Fault::FULL)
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
};
}  // namespace esphome::kiln_api
