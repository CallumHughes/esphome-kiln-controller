#pragma once

#include "schedule_library.h"

namespace esphome::kiln_api {
class LibraryNvs : public LibraryStorage {
 public:
  Read read(size_t key, RecordBytes &bytes) override;
  bool write(size_t key, const RecordBytes &bytes) override;
};
}  // namespace esphome::kiln_api
