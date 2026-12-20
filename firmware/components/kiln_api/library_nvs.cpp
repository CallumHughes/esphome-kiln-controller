#include "library_nvs.h"
#include <esp_timer.h>
#include <nvs.h>
#include "esphome/core/log.h"

namespace esphome::kiln_api {
namespace {
constexpr const char *TAG = "kiln_api.library";
constexpr const char *LIBRARY_NAMESPACE = "kiln_library";
// NVS entries are 32 bytes. Allow for namespace, index and chunk headers
// in addition to the 16 KiB left for other users of the shared partition.
constexpr size_t RESERVED_ENTRIES = 16384 / 32;
constexpr size_t HEADER_ENTRIES = 4;
size_t entries(size_t bytes) { return (bytes + 31) / 32; }
}  // namespace

LibraryStorage::Read LibraryNvs::read(size_t key, RecordBytes &bytes) {
  nvs_handle_t handle;
  auto status = nvs_open(LIBRARY_NAMESPACE, NVS_READONLY, &handle);
  if (status == ESP_ERR_NVS_NOT_FOUND)
    return Read::MISSING;
  if (status != ESP_OK)
    return Read::ERROR;
  size_t length = RECORD_MAX_BYTES;
  bytes.resize(length);
  status = nvs_get_blob(handle, std::to_string(key).c_str(), bytes.data(), &length);
  nvs_close(handle);
  if (status == ESP_ERR_NVS_NOT_FOUND)
    return Read::MISSING;
  if (status != ESP_OK)
    return Read::ERROR;
  bytes.resize(length);
  return Read::FOUND;
}

bool LibraryNvs::write(size_t key, const RecordBytes &bytes) {
  nvs_handle_t handle;
  if (nvs_open(LIBRARY_NAMESPACE, NVS_READWRITE, &handle) != ESP_OK)
    return false;
  const std::string name = std::to_string(key);
  // The reserve guards other NVS users against the library growing. An
  // overwrite only grows by the difference, and a deletion marker (at most
  // 40 of them, a few entries each) may always be written so a crowded
  // partition never blocks updates and deletes of existing schedules.
  size_t growth = HEADER_ENTRIES + entries(bytes.size());
  size_t existing = 0;
  if (nvs_get_blob(handle, name.c_str(), nullptr, &existing) == ESP_OK) {
    const size_t before = entries(existing), after = entries(bytes.size());
    growth = after > before ? after - before : 0;
  }
  nvs_stats_t stats{};
  if (growth && bytes.size() > TOMBSTONE_BYTES &&
      (nvs_get_stats(nullptr, &stats) != ESP_OK || stats.available_entries < RESERVED_ENTRIES + growth)) {
    nvs_close(handle);
    ESP_LOGW(TAG, "Not writing record %s: needs %u entries plus %u reserved, %u available", name.c_str(),
             (unsigned) growth, (unsigned) RESERVED_ENTRIES, (unsigned) stats.available_entries);
    return false;
  }
  const int64_t start = esp_timer_get_time();
  bool ok = nvs_set_blob(handle, name.c_str(), bytes.data(), bytes.size()) == ESP_OK &&
            nvs_commit(handle) == ESP_OK;
  const int64_t elapsed = esp_timer_get_time() - start;
  nvs_close(handle);
  if (ok) {
    ESP_LOGD(TAG, "Wrote record %s (%u bytes) in %.1f ms", name.c_str(), (unsigned) bytes.size(), elapsed / 1000.0);
  } else {
    ESP_LOGW(TAG, "Writing record %s failed after %.1f ms", name.c_str(), elapsed / 1000.0);
  }
  log_stats();
  return ok;
}

void LibraryNvs::log_stats() const {
  nvs_stats_t stats{};
  if (nvs_get_stats(nullptr, &stats) != ESP_OK) {
    ESP_LOGW(TAG, "NVS stats unavailable");
    return;
  }
  size_t library = 0;
  nvs_handle_t handle;
  if (nvs_open(LIBRARY_NAMESPACE, NVS_READONLY, &handle) == ESP_OK) {
    if (nvs_get_used_entry_count(handle, &library) != ESP_OK)
      library = 0;
    nvs_close(handle);
  }
  ESP_LOGD(TAG, "NVS: %u of %u entries used (%u by the library), %u free, %u available", (unsigned) stats.used_entries,
           (unsigned) stats.total_entries, (unsigned) library, (unsigned) stats.free_entries,
           (unsigned) stats.available_entries);
}
}  // namespace esphome::kiln_api
