#include "record_nvs.h"
#include <esp_err.h>
#include <esp_timer.h>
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

bool RecordNvs::may_warn_() {
  constexpr int64_t INTERVAL_US = 60 * 1000 * 1000;
  const int64_t now = esp_timer_get_time();
  if (warned_ && now - warned_at_us_ < INTERVAL_US) {
    ++left_out_;
    return false;
  }
  if (left_out_)
    ESP_LOGW(TAG, "%u more %s failures weren't logged", left_out_, namespace_);
  warned_ = true;
  warned_at_us_ = now;
  left_out_ = 0;
  return true;
}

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
  auto status = nvs_open(namespace_, NVS_READWRITE, &handle);
  if (status != ESP_OK) {
    if (may_warn_())
      ESP_LOGW(TAG, "Opening %s to write failed: %s", namespace_, esp_err_to_name(status));
    return false;
  }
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
      if (may_warn_())
        ESP_LOGW(TAG, "Not writing %s/%s: needs %u entries plus %u reserved, %u available", namespace_, name.c_str(),
                 (unsigned) growth, (unsigned) RESERVED_ENTRIES, (unsigned) stats.available_entries);
      return false;
    }
  }
  status = nvs_set_blob(handle, name.c_str(), bytes.data(), bytes.size());
  if (status == ESP_OK)
    status = nvs_commit(handle);
  nvs_close(handle);
  if (status != ESP_OK && may_warn_())
    ESP_LOGW(TAG, "Writing %s/%s failed: %s", namespace_, name.c_str(), esp_err_to_name(status));
  return status == ESP_OK;
}

bool RecordNvs::erase(size_t key) {
  nvs_handle_t handle;
  auto status = nvs_open(namespace_, NVS_READWRITE, &handle);
  if (status == ESP_OK) {
    status = nvs_erase_key(handle, std::to_string(key).c_str());
    if (status == ESP_OK || status == ESP_ERR_NVS_NOT_FOUND)
      status = nvs_commit(handle);
    nvs_close(handle);
  }
  if (status != ESP_OK && may_warn_())
    ESP_LOGW(TAG, "Erasing %s/%u failed: %s", namespace_, (unsigned) key, esp_err_to_name(status));
  return status == ESP_OK;
}
}  // namespace esphome::kiln_api
