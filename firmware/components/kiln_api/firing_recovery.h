#pragma once

// Whether an interrupted firing may be resumed. Plain C++17 with no ESPHome
// includes. Recovery is always the operator's call: this only decides when
// to refuse it. Keep the reason codes in step with RECOVERY_REASONS in
// packages/contract.

#include <cstdint>
#include <optional>
#include <vector>

#include "firing_store.h"

namespace esphome::kiln_api {

// Why the controller last started, from esp_reset_reason(). Keep the names
// in step with RESET_REASONS in packages/contract.
enum class ResetReason : uint8_t { UNKNOWN, POWER_ON, BROWNOUT, PANIC, WATCHDOG, SOFTWARE, EXTERNAL };
const char *reset_reason_name(ResetReason reason);

// Set from the kiln_api YAML's `recovery:` block (__init__.py has the
// defaults, repeated here for the host tests).
struct RecoveryLimits {
  // most seconds between the last checkpoint and now
  uint32_t max_outage = 3600;
  // most the kiln may have cooled below the checkpoint's reading, °C
  float max_temperature_drop = 150;
  // most it may have warmed above it, °C. With the heater off it shouldn't
  // warm at all, so more suggests a stuck relay.
  float max_temperature_rise = 25;
  // a firing resumed this often is refused again, so a reset loop can't
  // keep restarting it
  uint8_t max_resumes = 1;
};

extern const char *const CHECKPOINT_DAMAGED;
extern const char *const SENSOR_NOT_READY;
extern const char *const TIME_UNAVAILABLE;
extern const char *const OUTAGE_TOO_LONG;
extern const char *const TEMPERATURE_DROPPED;
extern const char *const TEMPERATURE_ROSE;
extern const char *const REPEATED_RESETS;

struct RecoveryCheck {
  // seconds since the last checkpoint, nullopt without a synced clock
  std::optional<uint32_t> offline_seconds;
  // every reason recovery is refused, in a fixed order; empty if allowed
  std::vector<const char *> reasons;
  bool eligible() const { return reasons.empty(); }
};

// `now` is unix seconds, 0 while the clock isn't synced. `temperature` is NaN
// without a reading.
RecoveryCheck check_recovery(const InterruptedFiring &firing, uint32_t now, float temperature,
                             const RecoveryLimits &limits);

}  // namespace esphome::kiln_api
