#include "firing_recovery.h"

#include <cmath>

namespace esphome::kiln_api {

const char *const CHECKPOINT_DAMAGED = "checkpoint_damaged";
const char *const SENSOR_NOT_READY = "sensor_not_ready";
const char *const TIME_UNAVAILABLE = "time_unavailable";
const char *const OUTAGE_TOO_LONG = "outage_too_long";
const char *const TEMPERATURE_DROPPED = "temperature_dropped";
const char *const TEMPERATURE_ROSE = "temperature_rose";
const char *const REPEATED_RESETS = "repeated_resets";

const char *reset_reason_name(ResetReason reason) {
  switch (reason) {
    case ResetReason::POWER_ON:
      return "power_on";
    case ResetReason::BROWNOUT:
      return "brownout";
    case ResetReason::PANIC:
      return "panic";
    case ResetReason::WATCHDOG:
      return "watchdog";
    case ResetReason::SOFTWARE:
      return "software";
    case ResetReason::EXTERNAL:
      return "external";
    default:
      return "unknown";
  }
}

RecoveryCheck check_recovery(const InterruptedFiring &firing, uint32_t now, float temperature,
                             const RecoveryLimits &limits) {
  RecoveryCheck check;
  const auto &progress = firing.progress;
  if (!progress)
    check.reasons.push_back(CHECKPOINT_DAMAGED);
  if (std::isnan(temperature))
    check.reasons.push_back(SENSOR_NOT_READY);
  if (!progress)
    return check;
  // A clock behind the checkpoint is as unknown as no clock at all.
  if (now && progress->saved_at && now >= progress->saved_at)
    check.offline_seconds = now - progress->saved_at;
  if (!check.offline_seconds)
    check.reasons.push_back(TIME_UNAVAILABLE);
  else if (*check.offline_seconds > limits.max_outage)
    check.reasons.push_back(OUTAGE_TOO_LONG);
  if (!std::isnan(temperature)) {
    if (progress->temperature - temperature > limits.max_temperature_drop)
      check.reasons.push_back(TEMPERATURE_DROPPED);
    if (temperature - progress->temperature > limits.max_temperature_rise)
      check.reasons.push_back(TEMPERATURE_ROSE);
  }
  if (progress->resumes >= limits.max_resumes)
    check.reasons.push_back(REPEATED_RESETS);
  return check;
}

}  // namespace esphome::kiln_api
