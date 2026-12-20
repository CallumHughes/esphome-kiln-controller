#include "record_nvs.h"
#include <nvs.h>
#include <string>
#include "esphome/core/log.h"

namespace esphome::kiln_api {
namespace {
constexpr const char *TAG = "kiln_api.nvs";
// NVS entries are 32 bytes. Allow for namespace, index and chunk headers
// in addition to the 16 KiB left for other users of the shared partition.
constexpr size_t RESERVED_ENTRIES = 16384 / 32;
constexpr size_t HEADER_ENTRIES = 4;
size_t entries(size_t bytes) { return (bytes + 31) / 32; }
}  // namespace

RecordStorage::Read RecordNvs::read(size_t key, RecordBytes &bytes) {
  nvs_handle_t handle;
  auto status = nvs_open(namespace_, NVS_READONLY, &handle);
  if (status == ESP_ERR_NVS_NOT_FOUND)
    return Read::MISSING;
  if (status != ESP_OK)
    return Read::ERROR;
  const std::string name = std::to_string(key);
  size_t length = 0;
  status = nvs_get_blob(handle, name.c_str(), nullptr, &length);
  if (status == ESP_OK) {
    bytes.resize(length);
    status = nvs_get_blob(handle, name.c_str(), bytes.data(), &length);
  }
  nvs_close(handle);
  if (status == ESP_ERR_NVS_NOT_FOUND)
    return Read::MISSING;
  if (status != ESP_OK)
    return Read::ERROR;
  bytes.resize(length);
  return Read::FOUND;
}

bool RecordNvs::write(size_t key, const RecordBytes &bytes) {
  nvs_handle_t handle;
  if (nvs_open(namespace_, NVS_READWRITE, &handle) != ESP_OK)
    return false;
  const std::string name = std::to_string(key);
  if (reserve_) {
    // An overwrite only grows by the difference, and a small deletion marker
    // may always be written.
    size_t growth = HEADER_ENTRIES + entries(bytes.size());
    size_t existing = 0;
    if (nvs_get_blob(handle, name.c_str(), nullptr, &existing) == ESP_OK) {
      const size_t before = entries(existing), after = entries(bytes.size());
      growth = after > before ? after - before : 0;
    }
    nvs_stats_t stats{};
    if (growth && bytes.size() > small_bytes_ &&
        (nvs_get_stats(nullptr, &stats) != ESP_OK || stats.available_entries < RESERVED_ENTRIES + growth)) {
      nvs_close(handle);
      ESP_LOGW(TAG, "Not writing %s/%s: needs %u entries plus %u reserved, %u available", namespace_, name.c_str(),
               (unsigned) growth, (unsigned) RESERVED_ENTRIES, (unsigned) stats.available_entries);
      return false;
    }
  }
  bool ok = nvs_set_blob(handle, name.c_str(), bytes.data(), bytes.size()) == ESP_OK &&
            nvs_commit(handle) == ESP_OK;
  nvs_close(handle);
  if (!ok)
    ESP_LOGW(TAG, "Writing %s/%s failed", namespace_, name.c_str());
  return ok;
}

bool RecordNvs::erase(size_t key) {
  nvs_handle_t handle;
  if (nvs_open(namespace_, NVS_READWRITE, &handle) != ESP_OK)
    return false;
  auto status = nvs_erase_key(handle, std::to_string(key).c_str());
  bool ok = (status == ESP_OK || status == ESP_ERR_NVS_NOT_FOUND) && nvs_commit(handle) == ESP_OK;
  nvs_close(handle);
  return ok;
}
}  // namespace esphome::kiln_api
