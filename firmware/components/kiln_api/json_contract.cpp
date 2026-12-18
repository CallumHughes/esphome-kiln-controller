#include "json_contract.h"

#include <utility>

namespace esphome {
namespace kiln_api {

const char *const SENSOR_NOT_READY_REASON = "temperature sensor not ready";
const char *const INVALID_BODY_REASON = "invalid or missing JSON body";
const char *const MISSING_KEY_REASON = "missing name or schedule key in JSON";
const char *const STEP_LENGTH_REASON = "each step must have exactly 3 values [ramp, target, hold]";

const char *const OK_RESPONSE = "{\"status\": \"ok\"}";

// The reasons are fixed strings with nothing to escape.
std::string error_response(const std::string &reason) {
  return "{\"status\": \"error\", \"reason\": \"" + reason + "\"}";
}

void write_state(JsonObject root, const KilnStateView &state) {
  root["step"] = state.step;
  root["running"] = state.running;
  root["started_at"] = state.started_at;
  root["start_temperature"] = state.start_temperature;
  root["temperature"] = state.temperature;
  root["target_temperature"] = state.target_temperature;
  root["schedule"]["name"] = state.schedule_name;
  root["schedule"]["steps"] = state.steps;
}

std::optional<std::string> parse_schedule_request(JsonObject body, ScheduleRequest &out) {
  if (!body["name"].is<JsonVariant>() || !body["schedule"].is<JsonVariant>()) {
    return MISSING_KEY_REASON;
  }
  // a `schedule` that isn't an array reads as an empty one
  JsonArrayConst parsed = body["schedule"].as<JsonArrayConst>();
  if (parsed.size() == 0) {
    return ScheduleRunner::EMPTY_SCHEDULE_REASON;
  }
  std::vector<ScheduleStep> steps;
  for (JsonVariantConst step : parsed) {
    JsonArrayConst arr = step.as<JsonArrayConst>();
    if (arr.size() != 3) {
      return STEP_LENGTH_REASON;
    }
    int ramp_val = arr[0].as<int>();
    int target_val = arr[1].as<int>();
    int hold_val = arr[2].as<int>();
    if (auto reason = ScheduleRunner::validate_step(ramp_val, target_val, hold_val)) {
      return reason;
    }
    steps.push_back({ramp_val, target_val, hold_val});
  }
  out.name = body["name"].as<std::string>();
  out.steps = std::move(steps);
  return std::nullopt;
}

}  // namespace kiln_api
}  // namespace esphome
