#include "json_contract.h"

#include <charconv>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>
#include <utility>

namespace esphome {
namespace kiln_api {

const char *const SENSOR_NOT_READY_REASON = "temperature sensor not ready";
const char *const SCHEDULE_RUNNING_REASON = "schedule already running";
const char *const END_FAILED_REASON = "could not persist firing stop, retry cancel";
const char *const INVALID_BODY_REASON = "invalid or missing JSON body";
const char *const MISSING_KEY_REASON = "missing name or schedule key in JSON";
const char *const NAME_REASON = "name must be a string";
const char *const STEP_LENGTH_REASON = "each step must have exactly 3 values [ramp, target, hold]";

const char *const RECOVERY_PENDING_REASON = "interrupted firing awaiting review";
const char *const RECOVERY_ID_REASON = "id must be the interrupted firing's id";
const char *const RECOVERY_NONE_REASON = "no interrupted firing";
const char *const RECOVERY_CHANGED_REASON = "interrupted firing has changed";
const char *const RECOVERY_UNAVAILABLE_REASON = "recovery not available";

const char *const FIRING_NONE_REASON = "no firing recorded";
const char *const FIRING_SINCE_REASON = "since must be a whole number";

const char *const OK_RESPONSE = "{\"status\": \"ok\"}";

// The reasons are fixed strings with nothing to escape.
std::string error_response(const std::string &reason) {
  return "{\"status\": \"error\", \"reason\": \"" + reason + "\"}";
}

// Match packages/contract's stepsHash: mix each whole integer once, in wire order.
static uint32_t steps_hash(const std::vector<ScheduleStep> &steps) {
  if (steps.empty())
    return 0;
  uint32_t hash = 2166136261u;
  for (const ScheduleStep &step : steps)
    for (int value : step)
      hash = (hash ^ static_cast<uint32_t>(value)) * 16777619u;
  return hash;
}

// `outcome` in /kiln/state and /kiln/firing. A discarded firing has no summary.
static const char *outcome_name(FiringOutcome outcome) {
  switch (outcome) {
    case FiringOutcome::COMPLETED:
      return "completed";
    case FiringOutcome::CANCELLED:
      return "cancelled";
    default:
      return "fault";
  }
}

static void write_opening(JsonObject root, const KilnStateView &state) {
  root["last_firing"] = nullptr;
  root["opening"] = nullptr;
  if (state.running || state.recovery)
    return;

  if (state.last_firing) {
    const auto &snapshot = state.last_firing->snapshot;
    const auto &end = state.last_firing->end;
    JsonObject last = root["last_firing"].to<JsonObject>();
    last["id"] = snapshot.id;
    last["schedule"]["name"] = snapshot.name;
    last["schedule"]["steps_hash"] = steps_hash(snapshot.steps);
    last["started_at"] = snapshot.started_at;
    last["start_temperature"] = snapshot.start_temperature;
    last["ended_at"] = end.ended_at;
    last["peak_temperature"] = end.peak_temperature;
    last["outcome"] = outcome_name(end.outcome);
  }

  const char *phase = "unknown";
  const bool valid = state.heater_off && state.reading_remaining_ms > 0 && std::isfinite(state.temperature);
  if (valid) {
    if (state.temperature > state.ready_temperature)
      phase = "cooling";
    else
      phase = state.last_firing ? "ready" : "idle";
  }
  root["opening"]["phase"] = phase;
  root["opening"]["ready_temperature"] = state.ready_temperature;
  root["opening"]["valid_for_ms"] = valid ? state.reading_remaining_ms : 0;
}

void write_state(JsonObject root, const KilnStateView &state) {
  root["id"] = state.id;
  root["step"] = state.step;
  root["running"] = state.running;
  root["started_at"] = state.started_at;
  root["start_temperature"] = state.start_temperature;
  if (!state.running && !state.recovery && std::isfinite(state.temperature)) {
    // ArduinoJson can round the next float above the threshold down to it.
    // Keep enough significant digits to round-trip the reading used by write_opening().
    char number[24];
    std::snprintf(number, sizeof(number), "%.*g", std::numeric_limits<float>::max_digits10, state.temperature);
    root["temperature"] = ArduinoJson::serialized(number);
  } else {
    root["temperature"] = state.temperature;
  }
  root["target_temperature"] = state.target_temperature;
  root["schedule"]["name"] = state.schedule_name;
  root["schedule"]["steps_hash"] = steps_hash(state.steps);
  write_opening(root, state);
  if (!state.recovery) {
    root["recovery"] = nullptr;
    return;
  }
  const InterruptedFiring &firing = state.recovery->firing;
  const RecoveryCheck &check = state.recovery->check;
  JsonObject recovery = root["recovery"].to<JsonObject>();
  recovery["id"] = firing.snapshot.id;
  recovery["schedule"]["name"] = firing.snapshot.name;
  recovery["schedule"]["steps"] = firing.snapshot.steps;
  recovery["started_at"] = firing.snapshot.started_at;
  recovery["start_temperature"] = firing.snapshot.start_temperature;
  if (firing.progress) {
    const FiringProgress &progress = *firing.progress;
    JsonObject checkpoint = recovery["checkpoint"].to<JsonObject>();
    checkpoint["step"] = progress.step;
    checkpoint["phase"] = progress.phase == FiringPhase::HOLD ? "hold" : "ramp";
    checkpoint["hold_remaining"] = progress.hold_remaining;
    checkpoint["target_temperature"] = progress.target_temperature;
    checkpoint["temperature"] = progress.temperature;
    checkpoint["saved_at"] = progress.saved_at;
  } else {
    recovery["checkpoint"] = nullptr;
  }
  if (check.offline_seconds)
    recovery["offline_seconds"] = *check.offline_seconds;
  else
    recovery["offline_seconds"] = nullptr;
  recovery["reset_reason"] = reset_reason_name(state.recovery->reset_reason);
  recovery["eligible"] = check.eligible();
  JsonArray reasons = recovery["reasons"].to<JsonArray>();
  for (const char *reason : check.reasons)
    reasons.add(reason);
}

namespace {

// JSON text into a fixed buffer. Written by hand rather than with ArduinoJson:
// a document of 480 samples would allocate several times the body.
class JsonText {
 public:
  JsonText(char *out, size_t capacity) : out_(out), left_(capacity) {}
  // only measures
  JsonText() : JsonText(nullptr, SIZE_MAX) {}

  void raw(std::string_view text) {
    if (text.size() > left_)
      full_ = true;
    if (full_)
      return;
    if (out_) {
      std::memcpy(out_, text.data(), text.size());
      out_ += text.size();
    }
    left_ -= text.size();
    size_ += text.size();
  }

  void number(int64_t value) {
    char digits[20];
    const auto end = std::to_chars(digits, digits + sizeof(digits), value).ptr;
    raw({digits, size_t(end - digits)});
  }

  void string(std::string_view text) {
    // the short escapes ArduinoJson and JSON.stringify() use
    static constexpr std::string_view PLAIN = "\"\\\b\f\n\r\t", SHORT = "\"\\bfnrt";
    raw("\"");
    for (const char c : text) {
      const size_t at = PLAIN.find(c);
      if (at != std::string_view::npos) {
        const char escaped[] = {'\\', SHORT[at]};
        raw({escaped, 2});
      } else if (static_cast<uint8_t>(c) < 0x20) {
        static constexpr char HEX[] = "0123456789abcdef";
        const char escaped[] = {'\\', 'u', '0', '0', HEX[c >> 4], HEX[c & 15]};
        raw({escaped, 6});
      } else {
        raw({&c, 1});
      }
    }
    raw("\"");
  }

  // °C to one decimal, whole numbers without it, null for no reading
  void temperature(int tenths) {
    if (tenths == NO_READING) {
      raw("null");
      return;
    }
    const int size = tenths < 0 ? -tenths : tenths;
    if (tenths < 0)
      raw("-");
    number(size / 10);
    if (size % 10) {
      const char decimal[] = {'.', char('0' + size % 10)};
      raw({decimal, 2});
    }
  }

  void samples(const TraceSamples &samples) {
    raw("[");
    for (size_t i = 0; i < samples.size; ++i) {
      if (i)
        raw(",");
      temperature(samples.data[i]);
    }
    raw("]");
  }

  // 0 if it didn't fit
  size_t size() const { return full_ ? 0 : size_; }

 protected:
  char *out_;
  size_t left_;
  size_t size_ = 0;
  bool full_ = false;
};

void write_schedule(JsonText &json, const FiringRecordView &record) {
  json.raw("{\"name\":");
  json.string(record.schedule_name);
  json.raw(",\"steps\":[");
  bool first = true;
  for (const ScheduleStep &step : record.steps) {
    json.raw(first ? "[" : ",[");
    first = false;
    json.number(step[0]);
    json.raw(",");
    json.number(step[1]);
    json.raw(",");
    json.number(step[2]);
    json.raw("]");
  }
  json.raw("]}");
}

// How the firing ended. The contract has the three null only together.
void write_end(JsonText &json, const FiringRecordView &record) {
  if (!record.end) {
    json.raw(",\"outcome\":null,\"ended_at\":null,\"peak_temperature\":null");
    return;
  }
  const FiringEnd &end = *record.end;
  json.raw(",\"outcome\":\"");
  json.raw(outcome_name(end.outcome));
  json.raw("\",\"ended_at\":");
  json.number(end.ended_at);
  json.raw(",\"peak_temperature\":");
  // The controller never saves a peak that isn't finite, but a flash record
  // isn't checked for one. The firing did reach its start temperature.
  json.temperature(
      to_tenths(std::isfinite(end.peak_temperature) ? end.peak_temperature : float(record.start_temperature)));
}

// "-3276.7,"
constexpr size_t LONGEST_SAMPLE = 8;

}  // namespace

size_t firing_record_bound(const FiringRecordView &record) {
  JsonText schedule;
  write_schedule(schedule, record);
  // The rest comes to 353 at most: 195 of keys and punctuation, 11 of outcome
  // ("completed" or "cancelled"), 7 of peak (-3276.7) and seven whole numbers
  // of up to 20. apps/simulator/src/app.ts copies the 360.
  return 360 + schedule.size() + LONGEST_SAMPLE * (record.trace.samples.size + record.trace.cooling.size);
}

bool fit_firing_page(FiringRecordView &record) {
  const size_t samples = record.trace.samples.size + record.trace.cooling.size;
  const size_t rest = firing_record_bound(record) - LONGEST_SAMPLE * samples;
  if (rest + LONGEST_SAMPLE * TRACE_PAGE_MIN_SAMPLES > FIRING_BODY_BUDGET)
    return false;
  record.trace.limit((FIRING_BODY_BUDGET - rest) / LONGEST_SAMPLE);
  return true;
}

size_t write_firing_record(const FiringRecordView &record, char *out, size_t capacity) {
  JsonText json(out, capacity);
  json.raw("{\"id\":");
  json.number(record.id);
  json.raw(",\"schedule\":");
  write_schedule(json, record);
  json.raw(",\"started_at\":");
  json.number(record.started_at);
  json.raw(",\"start_temperature\":");
  json.number(record.start_temperature);
  write_end(json, record);
  json.raw(",\"interval_s\":");
  json.number(record.trace.interval);
  json.raw(",\"samples\":");
  json.samples(record.trace.samples);
  json.raw(",\"cooling\":");
  if (record.trace.cooling_started_after) {
    json.raw("{\"started_after_s\":");
    json.number(*record.trace.cooling_started_after);
    json.raw(",\"interval_s\":");
    json.number(record.trace.cooling_interval);
    json.raw(",\"samples\":");
    json.samples(record.trace.cooling);
    json.raw("}");
  } else {
    json.raw("null");
  }
  json.raw(record.trace.more ? ",\"more\":true}" : ",\"more\":false}");
  return json.size();
}

std::optional<uint32_t> parse_since(std::string_view text) {
  if (text.empty())
    return std::nullopt;
  uint32_t value = 0;
  for (const char c : text) {
    if (c < '0' || c > '9')
      return std::nullopt;
    const uint32_t digit = c - '0';
    value = value > (UINT32_MAX - digit) / 10 ? UINT32_MAX : value * 10 + digit;
  }
  return value;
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

std::optional<std::string> parse_resume_request(JsonObject body, uint32_t &id) {
  JsonVariantConst value = body["id"];
  if (!value.is<double>())
    return RECOVERY_ID_REASON;
  double number = value.as<double>();
  if (std::trunc(number) != number || number < 1 || number > UINT32_MAX)
    return RECOVERY_ID_REASON;
  id = static_cast<uint32_t>(number);
  return std::nullopt;
}

namespace {
LibraryResponse library_error(LibraryResult result) {
  switch (result) {
    case LibraryResult::MISSING:
      return {404, error_response("schedule not found")};
    case LibraryResult::STALE:
      return {409, error_response("schedule revision has changed")};
    case LibraryResult::DUPLICATE:
      return {409, error_response("schedule name already exists")};
    case LibraryResult::FULL:
      return {409, error_response("schedule library is full")};
    default:
      return {409, error_response("schedule storage unavailable")};
  }
}

void write_entry(JsonObject obj, size_t slot, const SavedSchedule &entry, bool summary) {
  obj["id"] = entry.id(slot);
  obj["revision"] = entry.revision;
  obj["name"] = entry.name;
  if (summary)
    obj["step_count"] = entry.steps.size();
  else
    obj["schedule"] = entry.steps;
}

std::optional<std::string> parse_entry(JsonObject obj, bool create, bool remove, SavedSchedule &entry) {
  if (!create) {
    JsonVariantConst revision = obj["revision"];
    double value = revision.as<double>();
    if (!revision.is<double>() || value < 1 || value > UINT32_MAX || std::trunc(value) != value)
      return "a positive revision is required";
    entry.revision = static_cast<uint32_t>(value);
  }
  if (remove)
    return std::nullopt;
  if (obj["name"].is<const char *>()) {
    auto name = obj["name"].as<JsonString>();
    entry.name.assign(name.c_str(), name.size());
    if (!normalize_library_name(entry.name))
      return "schedule name must contain 1 to 64 UTF-8 bytes after trimming";
  }
  ScheduleRequest parsed;
  if (auto reason = parse_schedule_request(obj, parsed))
    return reason;
  if (parsed.steps.size() > LIBRARY_STEPS)
    return "schedule must have at most 40 steps";
  entry.steps = std::move(parsed.steps);
  return std::nullopt;
}
}  // namespace

LibraryResponse library_request(ScheduleLibrary &library, std::string_view id, bool remove,
                                const std::string *body, bool busy) {
  if (body && busy)
    return {409, error_response("schedule library is read-only while firing")};
  if (!library.ready())
    return library_error(LibraryResult::STORAGE);
  size_t slot = LIBRARY_CAPACITY;
  if (body) {
    JsonDocument input;
    if (body->empty() || body->size() >= 4096 || deserializeJson(input, *body))
      return {400, error_response(INVALID_BODY_REASON)};
    SavedSchedule entry;
    if (auto reason = parse_entry(input.as<JsonObject>(), id.empty(), remove, entry))
      return {422, error_response(*reason)};
    auto result = library.save(id, std::move(entry), slot);
    if (result != LibraryResult::OK)
      return library_error(result);
    if (remove)
      return {200, OK_RESPONSE};
  } else if (!id.empty()) {
    slot = library.find(id);
  }
  JsonDocument output;
  if (!body && id.empty()) {
    JsonArray list = output["schedules"].to<JsonArray>();
    for (size_t i = 0; i < LIBRARY_CAPACITY; ++i)
      if (library.entries()[i].active())
        write_entry(list.add<JsonObject>(), i, library.entries()[i], true);
  } else {
    if (slot == LIBRARY_CAPACITY)
      return library_error(LibraryResult::MISSING);
    write_entry(output.to<JsonObject>(), slot, library.entries()[slot], false);
  }
  if (output.overflowed())
    return library_error(LibraryResult::STORAGE);
  // one allocation, rather than one each time the string grows
  std::string json;
  json.reserve(measureJson(output));
  serializeJson(output, json);
  return {200, std::move(json)};
}

}  // namespace kiln_api
}  // namespace esphome
