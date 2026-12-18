#include "json_contract.h"

#include <cmath>
#include <limits>
#include <utility>

namespace esphome {
namespace kiln_api {

const char *const SENSOR_NOT_READY_REASON = "temperature sensor not ready";
const char *const INVALID_BODY_REASON = "invalid or missing JSON body";
const char *const MISSING_KEY_REASON = "missing name or schedule key in JSON";
const char *const NAME_REASON = "name must be a string";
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

namespace {

// Out of range for every schedule value, so validate_step() gives a value
// that isn't a whole number the same reason as one out of range.
constexpr int NOT_A_WHOLE_NUMBER = std::numeric_limits<int>::min();
static_assert(MIN_RAMP > NOT_A_WHOLE_NUMBER && MIN_TARGET > NOT_A_WHOLE_NUMBER && MIN_HOLD > NOT_A_WHOLE_NUMBER,
              "NOT_A_WHOLE_NUMBER must fail every limit");

// A schedule value as an int, or NOT_A_WHOLE_NUMBER if it isn't a JSON number
// with no fractional part that fits an int. as<int>() would truncate 1.5 to 1
// and read "5" or null as 0, which is a valid hold.
int schedule_value(JsonVariantConst value) {
  if (!value.is<double>())  // true for every JSON number, integer or not; false for bool
    return NOT_A_WHOLE_NUMBER;
  double number = value.as<double>();
  if (std::trunc(number) != number || number < std::numeric_limits<int>::min() ||
      number > std::numeric_limits<int>::max())
    return NOT_A_WHOLE_NUMBER;
  return static_cast<int>(number);
}

}  // namespace

std::optional<std::string> parse_schedule_request(JsonObject body, ScheduleRequest &out) {
  JsonVariantConst name = body["name"];
  if (!name.is<JsonVariantConst>()) {
    return MISSING_KEY_REASON;
  }
  // present but null, a number, an array...: never starts a firing
  if (!name.is<const char *>()) {
    return NAME_REASON;
  }
  if (!body["schedule"].is<JsonVariant>()) {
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
    int ramp_val = schedule_value(arr[0]);
    int target_val = schedule_value(arr[1]);
    int hold_val = schedule_value(arr[2]);
    if (auto reason = ScheduleRunner::validate_step(ramp_val, target_val, hold_val)) {
      return reason;
    }
    steps.push_back({ramp_val, target_val, hold_val});
  }
  out.name = name.as<std::string>();
  out.steps = std::move(steps);
  return std::nullopt;
}

}  // namespace kiln_api
}  // namespace esphome
