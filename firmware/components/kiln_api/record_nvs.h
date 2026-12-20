#pragma once

#include "record_codec.h"

namespace esphome::kiln_api {

// Records in one NVS namespace, keyed by their number as a string.
class RecordNvs : public RecordStorage {
 public:
  // `reserve` keeps a write that grows the namespace from leaving less than
  // 16 KiB of NVS for its other users. Deletion markers below `small_bytes`
  // are exempt, so a crowded partition never blocks deleting.
  RecordNvs(const char *name_space, bool reserve, size_t small_bytes = 0)
      : namespace_(name_space), reserve_(reserve), small_bytes_(small_bytes) {}
  Read read(size_t key, RecordBytes &bytes) override;
  bool write(size_t key, const RecordBytes &bytes) override;
  bool erase(size_t key) override;

 protected:
  const char *namespace_;
  bool reserve_;
  size_t small_bytes_;
};
}  // namespace esphome::kiln_api
