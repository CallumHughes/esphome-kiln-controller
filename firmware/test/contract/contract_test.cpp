// json_contract.cpp against packages/contract: its fixtures and the
// generated JSON Schema. A field renamed, retyped, added or dropped on only one
// side, or a reason string changed on only one side, fails here.

#include <doctest/doctest.h>

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "json_contract.h"
#include "temperature_reading.h"
#include "support/controller.h"
#include "support/harness.h"
#include "support/memory_storage.h"

namespace {

using namespace esphome::kiln_api;
namespace fs = std::filesystem;

const fs::path CONTRACT_DIR = KILN_CONTRACT_DIR;

std::string read_file(const fs::path &path) {
  std::ifstream in(path, std::ios::binary);
  REQUIRE_MESSAGE(in.good(), "can't read " << path.string());
  std::stringstream text;
  text << in.rdbuf();
  return text.str();
}

JsonDocument parse(const std::string &text, const std::string &what) {
  JsonDocument doc;
  // the JSON Schema nests deeper than ArduinoJson's default limit of 10
  DeserializationError error = deserializeJson(doc, text, DeserializationOption::NestingLimit(32));
  REQUIRE_MESSAGE(!error, what << ": " << error.c_str());
  return doc;
}

JsonDocument load(const fs::path &path) { return parse(read_file(path), path.string()); }

// The .json files in fixtures/<dir>, sorted. Never empty, so a wrong path
// can't pass by checking nothing.
std::vector<fs::path> fixtures(const std::string &dir) {
  std::vector<fs::path> paths;
  for (const auto &entry : fs::directory_iterator(CONTRACT_DIR / "fixtures" / dir)) {
    if (entry.path().extension() == ".json")
      paths.push_back(entry.path());
  }
  std::sort(paths.begin(), paths.end());
  REQUIRE_MESSAGE(!paths.empty(), "no fixtures in " << (CONTRACT_DIR / "fixtures" / dir).string());
  return paths;
}

// ---- comparing JSON values, types included ----

enum class Kind { NUL, BOOLEAN, INTEGER, NUMBER, STRING, ARRAY, OBJECT, OTHER };

Kind kind_of(JsonVariantConst v) {
  if (v.isNull())
    return Kind::NUL;
  if (v.is<bool>())
    return Kind::BOOLEAN;
  if (v.is<long long>())
    return Kind::INTEGER;
  if (v.is<double>())
    return Kind::NUMBER;
  if (v.is<const char *>())
    return Kind::STRING;
  if (v.is<JsonArrayConst>())
    return Kind::ARRAY;
  if (v.is<JsonObjectConst>())
    return Kind::OBJECT;
  return Kind::OTHER;
}

const char *kind_name(Kind kind) {
  switch (kind) {
    case Kind::NUL:
      return "null";
    case Kind::BOOLEAN:
      return "boolean";
    case Kind::INTEGER:
      return "integer";
    case Kind::NUMBER:
      return "number";
    case Kind::STRING:
      return "string";
    case Kind::ARRAY:
      return "array";
    case Kind::OBJECT:
      return "object";
    default:
      return "?";
  }
}

std::string to_json(JsonVariantConst v) {
  std::string text;
  serializeJson(v, text);
  return text;
}

// Where `actual` differs from `expected`, or "" if they're the same JSON: the
// same keys, the same kinds (an integer is not a number with a fraction) and
// the same values.
std::string json_diff(JsonVariantConst actual, JsonVariantConst expected, const std::string &path = "$") {
  Kind kind = kind_of(actual);
  if (kind != kind_of(expected)) {
    return path + ": " + kind_name(kind) + " " + to_json(actual) + ", expected " + kind_name(kind_of(expected)) + " " +
           to_json(expected);
  }
  switch (kind) {
    case Kind::OBJECT: {
      JsonObjectConst a = actual, e = expected;
      for (JsonPairConst pair : a) {
        if (!e[pair.key()].is<JsonVariantConst>())
          return path + "." + pair.key().c_str() + ": not in the contract";
      }
      for (JsonPairConst pair : e) {
        if (!a[pair.key()].is<JsonVariantConst>())
          return path + "." + pair.key().c_str() + ": missing";
        std::string diff = json_diff(a[pair.key()], pair.value(), path + "." + pair.key().c_str());
        if (!diff.empty())
          return diff;
      }
      return "";
    }
    case Kind::ARRAY: {
      JsonArrayConst a = actual, e = expected;
      if (a.size() != e.size())
        return path + ": " + std::to_string(a.size()) + " items, expected " + std::to_string(e.size());
      for (size_t i = 0; i < a.size(); i++) {
        std::string diff = json_diff(a[i], e[i], path + "[" + std::to_string(i) + "]");
        if (!diff.empty())
          return diff;
      }
      return "";
    }
    case Kind::INTEGER:
      return actual.as<long long>() == expected.as<long long>() ? "" : path + ": " + to_json(actual) + ", expected " + to_json(expected);
    case Kind::NUMBER:
      return actual.as<double>() == expected.as<double>() ? "" : path + ": " + to_json(actual) + ", expected " + to_json(expected);
    case Kind::BOOLEAN:
    case Kind::STRING:
      return to_json(actual) == to_json(expected) ? "" : path + ": " + to_json(actual) + ", expected " + to_json(expected);
    default:
      return "";
  }
}

// ---- a draft-07 JSON Schema check, for the keywords the contract's schemas use ----

bool has_type(JsonVariantConst value, const std::string &type) {
  Kind kind = kind_of(value);
  if (type == "integer")
    return kind == Kind::INTEGER || (kind == Kind::NUMBER && std::trunc(value.as<double>()) == value.as<double>());
  if (type == "number")
    return kind == Kind::INTEGER || kind == Kind::NUMBER;
  return type == kind_name(kind);
}

// Adds to `errors` every way `value` breaks `schema`. A keyword this doesn't
// know is an error too: a schema change has to come with a check for it here.
void check_schema(JsonVariantConst schema, JsonVariantConst value, const std::string &path,
                  std::vector<std::string> &errors) {
  for (JsonPairConst keyword : schema.as<JsonObjectConst>()) {
    std::string key = keyword.key().c_str();
    JsonVariantConst arg = keyword.value();
    if (key == "title" || key == "$schema") {
      continue;
    } else if (key == "type") {
      bool ok = false;
      if (arg.is<JsonArrayConst>()) {
        for (JsonVariantConst type : arg.as<JsonArrayConst>())
          ok = ok || has_type(value, type.as<std::string>());
      } else {
        ok = has_type(value, arg.as<std::string>());
      }
      if (!ok)
        errors.push_back(path + ": " + to_json(value) + " is not of type " + to_json(arg));
    } else if (key == "anyOf") {
      bool ok = false;
      for (JsonVariantConst option : arg.as<JsonArrayConst>()) {
        std::vector<std::string> option_errors;
        check_schema(option, value, path, option_errors);
        ok = ok || option_errors.empty();
      }
      if (!ok)
        errors.push_back(path + ": " + to_json(value) + " matches none of anyOf");
    } else if (key == "enum") {
      bool ok = false;
      for (JsonVariantConst option : arg.as<JsonArrayConst>())
        ok = ok || to_json(option) == to_json(value);
      if (!ok)
        errors.push_back(path + ": " + to_json(value) + " is not one of " + to_json(arg));
    } else if (key == "minLength") {
      REQUIRE(arg.as<int>() == 1);
      if (value.is<const char *>() && value.as<std::string>().empty())
        errors.push_back(path + ": empty string");
    } else if (key == "minimum" || key == "maximum") {
      if (has_type(value, "number") && (key == "minimum" ? value.as<double>() < arg.as<double>()
                                                         : value.as<double>() > arg.as<double>()))
        errors.push_back(path + ": " + to_json(value) + " breaks " + key + " " + to_json(arg));
    } else if (key == "required") {
      if (value.is<JsonObjectConst>()) {
        for (JsonVariantConst name : arg.as<JsonArrayConst>()) {
          if (!value[name.as<std::string>()].is<JsonVariantConst>())
            errors.push_back(path + ": missing required " + name.as<std::string>());
        }
      }
    } else if (key == "properties") {
      if (value.is<JsonObjectConst>()) {
        for (JsonPairConst property : arg.as<JsonObjectConst>()) {
          JsonVariantConst member = value[property.key()];
          if (member.is<JsonVariantConst>())
            check_schema(property.value(), member, path + "." + property.key().c_str(), errors);
        }
      }
    } else if (key == "additionalProperties") {
      REQUIRE_MESSAGE(arg.is<bool>(), "additionalProperties as a schema is not supported");
      if (!arg.as<bool>() && value.is<JsonObjectConst>()) {
        JsonObjectConst properties = schema["properties"];
        for (JsonPairConst member : value.as<JsonObjectConst>()) {
          if (!properties[member.key()].is<JsonVariantConst>())
            errors.push_back(path + "." + member.key().c_str() + ": not allowed by the schema");
        }
      }
    } else if (key == "items") {
      if (value.is<JsonArrayConst>()) {
        JsonArrayConst items = value;
        for (size_t i = 0; i < items.size(); i++) {
          // an array of schemas is a tuple: one per position, the rest unchecked here
          JsonVariantConst item_schema = arg.is<JsonArrayConst>() ? arg[i] : arg;
          if (!item_schema.isNull())
            check_schema(item_schema, items[i], path + "[" + std::to_string(i) + "]", errors);
        }
      }
    } else if (key == "additionalItems") {
      REQUIRE_MESSAGE(arg.is<bool>(), "additionalItems as a schema is not supported");
      JsonArrayConst tuple = schema["items"];
      if (!arg.as<bool>() && tuple && value.is<JsonArrayConst>() && value.size() > tuple.size())
        errors.push_back(path + ": more items than the schema allows");
    } else if (key == "minItems" || key == "maxItems") {
      if (value.is<JsonArrayConst>() &&
          (key == "minItems" ? value.size() < arg.as<size_t>() : value.size() > arg.as<size_t>()))
        errors.push_back(path + ": " + std::to_string(value.size()) + " items breaks " + key + " " + to_json(arg));
    } else {
      FAIL("json-schema uses \"" << key << "\" at " << path
                                  << ", which firmware/test/contract/contract_test.cpp doesn't check yet");
    }
  }
}

std::vector<std::string> schema_errors(const char *name, JsonVariantConst value) {
  static std::map<std::string, JsonDocument> schemas;
  auto found = schemas.find(name);
  if (found == schemas.end())
    found = schemas.emplace(name, load(CONTRACT_DIR / "json-schema" / (std::string(name) + ".json"))).first;
  std::vector<std::string> errors;
  check_schema(found->second.as<JsonVariantConst>(), value, "$", errors);
  return errors;
}

std::string join(const std::vector<std::string> &lines) {
  std::string text;
  for (const auto &line : lines)
    text += "\n  " + line;
  return text;
}

// ---- the firmware side ----

// What the device would send for `state`: write_state(), serialized and read
// back, so NaN arrives as the null a client sees.
JsonDocument state_json(const KilnStateView &state) {
  JsonDocument doc;
  write_state(doc.to<JsonObject>(), state);
  std::string wire;
  serializeJson(doc, wire);
  return parse(wire, "write_state() output");
}

std::vector<ScheduleStep> steps_of(JsonArrayConst array) {
  std::vector<ScheduleStep> steps;
  for (JsonArrayConst step : array)
    steps.push_back({step[0].as<int>(), step[1].as<int>(), step[2].as<int>()});
  return steps;
}

// The steps of a schedule request whose steps are all [int, int, int], which
// is what ScheduleRunner::validate() can be handed; false for any other.
bool plain_steps(JsonVariantConst request, std::vector<ScheduleStep> &steps) {
  JsonArrayConst schedule = request["schedule"];
  if (!request.is<JsonObjectConst>() || !request["name"].is<const char *>() || !schedule)
    return false;
  for (JsonVariantConst step : schedule) {
    if (!step.is<JsonArrayConst>() || step.size() != 3)
      return false;
    for (JsonVariantConst value : step.as<JsonArrayConst>()) {
      if (!value.is<int>())
        return false;
    }
  }
  steps = steps_of(schedule);
  return true;
}

// The recovery a state fixture reports, as the firmware holds it.
struct FixtureRecovery {
  InterruptedFiring firing;
  RecoveryCheck check;
  ResetReason reset_reason = ResetReason::UNKNOWN;
};

const char *const ALL_RECOVERY_REASONS[] = {CHECKPOINT_DAMAGED, TIME_UNAVAILABLE, OUTAGE_TOO_LONG,  SENSOR_NOT_READY,
                                            TEMPERATURE_DROPPED, TEMPERATURE_ROSE, REPEATED_RESETS};

std::optional<FixtureRecovery> recovery_of(JsonObjectConst f) {
  JsonObjectConst r = f["recovery"];
  if (!r)
    return std::nullopt;
  FixtureRecovery out;
  FiringSnapshot &snapshot = out.firing.snapshot;
  snapshot.id = r["id"].as<uint32_t>();
  snapshot.name = r["schedule"]["name"].as<std::string>();
  snapshot.steps = steps_of(r["schedule"]["steps"]);
  snapshot.started_at = r["started_at"].as<uint32_t>();
  snapshot.start_temperature = r["start_temperature"].as<int>();
  JsonObjectConst c = r["checkpoint"];
  if (c) {
    FiringProgress progress;
    progress.id = snapshot.id;
    progress.step = c["step"].as<int>();
    progress.phase = c["phase"].as<std::string>() == "hold" ? FiringPhase::HOLD : FiringPhase::RAMP;
    progress.hold_remaining = c["hold_remaining"].as<int>();
    progress.target_temperature = c["target_temperature"].as<float>();
    progress.temperature = c["temperature"].as<float>();
    progress.saved_at = c["saved_at"].as<uint32_t>();
    out.firing.progress = progress;
  }
  if (!r["offline_seconds"].isNull())
    out.check.offline_seconds = r["offline_seconds"].as<uint32_t>();
  for (JsonVariantConst reason : r["reasons"].as<JsonArrayConst>()) {
    const char *known = nullptr;
    for (const char *candidate : ALL_RECOVERY_REASONS)
      if (reason.as<std::string>() == candidate)
        known = candidate;
    REQUIRE_MESSAGE(known, "no firmware reason " << to_json(reason));
    out.check.reasons.push_back(known);
  }
  bool found = false;
  for (int i = 0; i <= int(ResetReason::EXTERNAL); i++) {
    if (r["reset_reason"].as<std::string>() == reset_reason_name(ResetReason(i))) {
      out.reset_reason = ResetReason(i);
      found = true;
    }
  }
  REQUIRE_MESSAGE(found, "no firmware reset reason " << to_json(r["reset_reason"]));
  return out;
}

}  // namespace

TEST_CASE("the schema check catches what it should") {
  // guards the hand-written check_schema() above: each of these must fail
  JsonDocument idle = load(CONTRACT_DIR / "fixtures" / "state" / "idle.json");
  REQUIRE(schema_errors("KilnState", idle.as<JsonVariantConst>()).empty());

  auto broken = [&](auto change) {
    JsonDocument doc = idle;
    change(doc);
    return !schema_errors("KilnState", doc.as<JsonVariantConst>()).empty();
  };
  CHECK(broken([](JsonDocument &d) { d["running"] = 1; }));
  CHECK(broken([](JsonDocument &d) { d["id"] = -1; }));
  CHECK(broken([](JsonDocument &d) { d["id"] = 1.5; }));
  CHECK(broken([](JsonDocument &d) { d.remove("id"); }));
  CHECK(broken([](JsonDocument &d) { d["step"] = 1.5; }));
  CHECK(broken([](JsonDocument &d) { d["step"] = -1; }));
  CHECK(broken([](JsonDocument &d) { d["started_at"] = "0"; }));
  CHECK(broken([](JsonDocument &d) { d["target_temperature"] = nullptr; }));
  CHECK(broken([](JsonDocument &d) { d["extra"] = 0; }));
  CHECK(broken([](JsonDocument &d) { d.remove("temperature"); }));
  CHECK(broken([](JsonDocument &d) { d["schedule"]["steps_hash"] = -1; }));
  CHECK(broken([](JsonDocument &d) { d["schedule"]["steps_hash"] = 4294967296.0; }));
  CHECK(broken([](JsonDocument &d) { d["schedule"]["steps_hash"] = 1.5; }));
  CHECK(broken([](JsonDocument &d) { d["schedule"].remove("steps_hash"); }));
  CHECK(broken([](JsonDocument &d) { d["schedule"]["steps"].to<JsonArray>(); }));
  CHECK(broken([](JsonDocument &d) { d["schedule"].remove("name"); }));
  CHECK(broken([](JsonDocument &d) { d["schedule"]["extra"] = 0; }));
  CHECK(broken([](JsonDocument &d) { d.remove("recovery"); }));
  CHECK(broken([](JsonDocument &d) { d["recovery"] = 0; }));

  JsonDocument recovery = load(CONTRACT_DIR / "fixtures" / "state" / "recovery-eligible-hold.json");
  REQUIRE(schema_errors("KilnState", recovery.as<JsonVariantConst>()).empty());
  auto broken_recovery = [&](auto change) {
    JsonDocument doc = recovery;
    change(doc["recovery"]);
    return !schema_errors("KilnState", doc.as<JsonVariantConst>()).empty();
  };
  CHECK(broken_recovery([](JsonVariant r) { r["reasons"].add("unknown"); }));
  CHECK(broken_recovery([](JsonVariant r) { r["reset_reason"] = "power cut"; }));
  CHECK(broken_recovery([](JsonVariant r) { r["checkpoint"]["phase"] = "soak"; }));
  CHECK(broken_recovery([](JsonVariant r) { r["checkpoint"] = 0; }));
  CHECK(broken_recovery([](JsonVariant r) { r["offline_seconds"] = -1; }));
  CHECK(broken_recovery([](JsonVariant r) { r["id"] = 0; }));
  CHECK(broken_recovery([](JsonVariant r) { r["schedule"]["steps"][0].remove(2); }));
  CHECK(broken_recovery([](JsonVariant r) { r["schedule"]["steps"][0][1] = 1401; }));
  CHECK(broken_recovery([](JsonVariant r) { r["schedule"]["steps"][0].add(0); }));
  CHECK_FALSE(broken_recovery([](JsonVariant r) { r["checkpoint"] = nullptr; }));
}

namespace {

FiringOutcome outcome_of(JsonVariantConst name) {
  if (name == "completed")
    return FiringOutcome::COMPLETED;
  if (name == "cancelled")
    return FiringOutcome::CANCELLED;
  REQUIRE(name == "fault");
  return FiringOutcome::FAULT;
}

}  // namespace

TEST_CASE("write_state writes every state fixture back as it is") {
  // Supply the actual schedules independently of the hashes in the state fixtures.
  const auto bisque = load(CONTRACT_DIR / "fixtures" / "schedule-request" / "bisque.json");
  const auto running_steps = steps_of(bisque["schedule"]);
  const std::vector<ScheduleStep> idle_steps;
  const std::vector<ScheduleStep> last_steps = {{600, 100, 1}};
  std::set<std::string> outcomes;
  for (const fs::path &path : fixtures("state")) {
    CAPTURE(path.filename().string());
    JsonDocument fixture = load(path);
    JsonObjectConst f = fixture.as<JsonObjectConst>();
    std::string name = f["schedule"]["name"].as<std::string>();
    std::optional<FixtureRecovery> recovery = recovery_of(f);
    std::optional<RecoveryView> recovery_view;
    if (recovery)
      recovery_view.emplace(RecoveryView{recovery->firing, recovery->check, recovery->reset_reason});
    std::optional<FiringSummary> last;
    JsonObjectConst l = f["last_firing"];
    if (l) {
      last.emplace();
      last->snapshot = {l["id"].as<uint32_t>(), l["started_at"].as<uint32_t>(), l["start_temperature"].as<int>(),
                        l["schedule"]["name"].as<std::string>(), last_steps};
      last->end = {last->snapshot.id, outcome_of(l["outcome"]), l["ended_at"].as<uint32_t>(),
                   l["peak_temperature"].as<float>()};
      outcomes.insert(l["outcome"].as<std::string>());
    }
    KilnStateView view{
        f["id"].as<uint32_t>(),
        f["running"].as<bool>(),
        f["step"].as<int>(),
        static_cast<time_t>(f["started_at"].as<long long>()),
        f["start_temperature"].as<int>(),
        f["temperature"].isNull() ? NAN : f["temperature"].as<float>(),
        f["target_temperature"].as<float>(),
        name,
        f["running"].as<bool>() ? running_steps : idle_steps,
        recovery_view ? &*recovery_view : nullptr,
        last ? &*last : nullptr,
        f["opening"]["ready_temperature"] | 50,
        true,
        f["opening"]["valid_for_ms"].as<uint32_t>(),
    };
    JsonDocument out = state_json(view);
    CHECK_MESSAGE(json_diff(out.as<JsonVariantConst>(), fixture.as<JsonVariantConst>()) == "",
                  "firmware sends " << to_json(out.as<JsonVariantConst>()));
    std::vector<std::string> errors = schema_errors("KilnState", out.as<JsonVariantConst>());
    CHECK_MESSAGE(errors.empty(), "KilnState.json:" << join(errors));
  }
  CHECK(outcomes == std::set<std::string>{"cancelled", "completed", "fault"});
}

TEST_CASE("opening needs the heater off and a valid reading, even with a recent firing") {
  test::Controller c;
  REQUIRE(c.start({{100, 600, 1}}, "test"));
  c.kiln.current_temperature = 120;
  REQUIRE(c.cancel());
  REQUIRE(c.summary);
  const std::string idle;
  const std::vector<ScheduleStep> none;
  auto check = [&](float temperature, bool off, const char *expected, uint32_t remaining_ms = 30000) {
    const auto *recent = c.summary->recent(c.clock(), c.uptime) ? &*c.summary : nullptr;
    auto out = state_json({0, false, 0, 0, 0, temperature, 0, idle, none, nullptr, recent, 45, off, remaining_ms});
    CHECK(out["opening"]["valid_for_ms"] == (off && std::isfinite(temperature) ? remaining_ms : 0));
    REQUIRE(schema_errors("KilnState", out.as<JsonVariantConst>()).empty());
    CHECK(out["opening"]["phase"] == expected);
    CHECK(out["last_firing"].isNull() == (recent == nullptr));
  };
  check(46, true, "cooling");
  TemperatureReading reading;
  CHECK(reading.remaining_ms(0) == 0);
  reading.receive_raw(45, 1000000);
  reading.publish(45, 1000000);
  CHECK(reading.remaining_ms(30998999) == 1);
  check(reading.temperature, true, "ready", reading.remaining_ms(30998999));
  CHECK(reading.remaining_ms(30999999) == 0);
  check(reading.temperature, true, "unknown", reading.remaining_ms(31000000));
  reading.receive_raw(45, 32000000);
  reading.publish(45, 32000000);
  CHECK(reading.remaining_ms(32000000) == 30000);
  check(reading.temperature, true, "ready", reading.remaining_ms(32000000));
  check(44, false, "unknown");
  check(NAN, true, "unknown");
  // A NaN withdraws the advisory at once, but only 30 s without a finite
  // value counts as a lost sensor. Repeated NaNs don't put that off.
  reading = {};
  reading.receive_raw(45, 1000000);
  reading.publish(45, 1000000);
  reading.receive_raw(NAN, 2000000);
  reading.publish(NAN, 2000000);
  CHECK(reading.remaining_ms(2000000) == 0);
  CHECK_FALSE(reading.lost(2000000));
  reading.receive_raw(NAN, 30000000);
  reading.publish(NAN, 30000000);
  CHECK_FALSE(reading.lost(30999999));
  CHECK(reading.lost(31000000));
  reading.receive_raw(45, 31000000);
  reading.publish(45, 31000000);
  CHECK_FALSE(reading.lost(31000000));
  // a heartbeat filter repeating the last value doesn't stand in for the sensor
  reading.publish(45, 60000000);
  CHECK(reading.remaining_ms(60000000) == 1000);
  CHECK(reading.lost(61000000));
  CHECK(reading.remaining_ms(61000000) == 0);
  // nor do raw readings a filter drops, as the PID never sees them
  reading.receive_raw(2000, 61000000);
  reading.publish(45, 61000000);
  reading.receive_raw(2000, 91000000);
  CHECK(reading.lost(91000000));
  // When the sensor comes back, a value repeated from before the loss isn't
  // used: it has to be published again.
  reading = {};
  reading.receive_raw(900, 1000000);
  reading.publish(900, 1000000);
  reading.publish(900, 95000000);
  reading.receive_raw(600, 100000000);
  CHECK(reading.remaining_ms(100000000) == 0);
  CHECK(reading.lost(100000000));
  reading.publish(600, 100000000);
  CHECK(reading.temperature == 600);
  CHECK(reading.remaining_ms(100000000) == 30000);
  CHECK_FALSE(reading.lost(100000000));
  // After a boot, a filter that turns NaN into a number isn't a reading.
  reading = {};
  CHECK(reading.lost(0));
  reading.receive_raw(NAN, 1000000);
  reading.publish(20, 1000000);
  CHECK(reading.remaining_ms(1000000) == 0);
  CHECK(reading.lost(1000000));
  c.uptime = 86400;
  check(51, true, "cooling");
  check(45, true, "idle");
}

TEST_CASE("the first float above the opening threshold stays above it on the wire") {
  const std::string idle;
  const std::vector<ScheduleStep> none;
  for (int threshold : {0, 50, 1400}) {
    CAPTURE(threshold);
    const float above = std::nextafter(static_cast<float>(threshold), INFINITY);
    auto out = state_json({0, false, 0, 0, 0, above, 0, idle, none, nullptr, nullptr, threshold, true, 30000});
    CHECK(out["opening"]["phase"] == "cooling");
    CHECK(out["temperature"].as<double>() > threshold);
  }
}

TEST_CASE("a 40-step state sends an unsigned hash and saves over 700 bytes") {
  const std::string name = "long";
  const std::vector<ScheduleStep> steps(40, {9999, 1400, 43199});
  auto out = state_json({1, true, 0, 0, 20, 20, 20, name, steps, nullptr});
  CHECK(out["schedule"]["steps_hash"].as<uint32_t>() == 3105752613u);
  CHECK_FALSE(out["schedule"]["steps"].is<JsonArray>());
  const size_t compact = measureJson(out);
  out["schedule"].remove("steps_hash");
  out["schedule"]["steps"] = steps;
  CHECK(measureJson(out) > compact + 700);
}

TEST_CASE("every state of a firing matches the KilnState schema") {
  // KilnApi's state through a short firing, from idle with no sensor reading
  // to the tick between the last step and the reset
  test::Kiln kiln;
  test::ThermalModel model;
  std::string name;
  time_t started_at = 0;
  const uint32_t id = 3;
  auto check = [&](const char *when) {
    CAPTURE(when);
    KilnStateView view{kiln.runner.running() ? id : 0, kiln.runner.running(),    kiln.runner.current_step(), started_at,
                       kiln.runner.start_temperature(), kiln.current_temperature, kiln.target_temperature,
                       name,                     kiln.runner.steps(), nullptr};
    JsonDocument out = state_json(view);
    JsonVariantConst state = out.as<JsonVariantConst>();
    std::vector<std::string> errors = schema_errors("KilnState", state);
    REQUIRE_MESSAGE(errors.empty(), to_json(state) << "\nKilnState.json:" << join(errors));
    CHECK(state["running"].as<bool>() == !view.steps.empty());
    CHECK(state["schedule"]["steps_hash"].as<uint32_t>() == (view.running ? 1995044391u : 0u));
    CHECK(state["running"].as<bool>() == (state["id"].as<uint32_t>() > 0));
    CHECK(state["step"].as<size_t>() <= view.steps.size());
  };

  kiln.current_temperature = NAN;
  check("idle, sensor not ready");
  CHECK(state_json({0, false, 0, 0, 0, NAN, 0, name, kiln.runner.steps(), nullptr})["temperature"].isNull());

  kiln.current_temperature = 20.4f;
  name = "test";
  started_at = 1797600000;
  kiln.start({{9999, 25, 1}, {9999, 22, 0}});
  check("started");
  bool saw_hold = false, saw_last_tick = false;
  for (int tick = 0; tick < 100000 && !kiln.shut_down; tick++) {
    kiln.current_temperature = model.step(kiln.current_temperature, kiln.target_temperature);
    test::Event event = kiln.update();
    if (kiln.shut_down) {
      name = "";
      started_at = 0;
      check("after the reset");
      break;
    }
    saw_hold = saw_hold || event == test::Event::HOLD_STARTED;
    saw_last_tick = saw_last_tick || kiln.runner.current_step() == (int) kiln.runner.steps().size();
    check("firing");
  }
  CHECK(kiln.shut_down);
  CHECK(saw_hold);
  CHECK(saw_last_tick);
}

TEST_CASE("a firing awaiting review matches the KilnState schema") {
  test::Controller c;
  test::ThermalModel model;
  REQUIRE(c.start({{600, 300, 10}, {300, 200, 0}}, "review"));
  auto check = [&](const char *when, ResetReason reset_reason) {
    CAPTURE(when);
    auto firing = c.store->interrupted();
    REQUIRE(firing);
    RecoveryCheck review = *c.review();
    RecoveryView recovery{*firing, review, reset_reason};
    const std::vector<ScheduleStep> none;
    const std::string idle;
    JsonDocument out = state_json({0, false, 0, 0, 0, c.kiln.current_temperature, 0, idle, none, &recovery});
    JsonVariantConst state = out.as<JsonVariantConst>();
    std::vector<std::string> errors = schema_errors("KilnState", state);
    REQUIRE_MESSAGE(errors.empty(), to_json(state) << "\nKilnState.json:" << join(errors));
    // the refinements the JSON Schema can't express
    JsonVariantConst r = state["recovery"];
    CHECK(r["eligible"].as<bool>() == (r["reasons"].size() == 0));
    bool damaged = false;
    for (JsonVariantConst reason : r["reasons"].as<JsonArrayConst>())
      damaged = damaged || reason.as<std::string>() == "checkpoint_damaged";
    CHECK(r["checkpoint"].isNull() == damaged);
    if (!r["checkpoint"].isNull())
      CHECK(r["checkpoint"]["step"].as<size_t>() < r["schedule"]["steps"].size());
  };

  for (int t = 0; t < 600; t++)
    c.tick(model);
  c.power_cut(60, model);
  check("ramping, eligible", ResetReason::POWER_ON);
  REQUIRE(c.resume(c.interrupted_id()) == nullptr);
  while (c.kiln.runner.remaining_hold() < 0)
    c.tick(model);
  c.power_cut(60, model);
  check("holding, resumed once", ResetReason::BROWNOUT);
  c.clock_synced = false;
  c.kiln.current_temperature = NAN;
  check("no clock or reading", ResetReason::WATCHDOG);
  c.storage.records.erase(FIRING_PROGRESS_KEY);
  c.storage.records.erase(FIRING_PROGRESS_KEY + 1);
  c.boot();
  check("no checkpoint", ResetReason::PANIC);
}

TEST_CASE("every valid request fixture is accepted") {
  for (const fs::path &path : fixtures("schedule-request")) {
    CAPTURE(path.filename().string());
    JsonDocument doc = load(path);
    ScheduleRequest request;
    std::optional<std::string> error = parse_schedule_request(doc.as<JsonObject>(), request);
    CHECK(error.value_or("accepted") == "accepted");
    CHECK(request.name == doc["name"].as<std::string>());
    CHECK(request.steps == steps_of(doc["schedule"]));
    CHECK(ScheduleRunner::validate(request.steps).value_or("accepted") == "accepted");
  }
}

TEST_CASE("every invalid request fixture is rejected with its reason") {
  for (const fs::path &path : fixtures("schedule-error")) {
    CAPTURE(path.filename().string());
    JsonDocument fixture = load(path);
    std::string reason = fixture["response"]["reason"].as<std::string>();
    // the request alone, as the device parses it
    JsonDocument body = parse(to_json(fixture["request"]), "request");

    ScheduleRequest request{"untouched", {}};
    std::optional<std::string> error = parse_schedule_request(body.as<JsonObject>(), request);
    CHECK(error.value_or("accepted") == reason);
    CHECK(request.name == "untouched");
    CHECK(request.steps.empty());

    // and the response body the device sends
    JsonDocument response = parse(error_response(error.value_or("")), "error_response()");
    CHECK(json_diff(response.as<JsonVariantConst>(), fixture["response"]) == "");

    // ScheduleRunner::validate() alone gives the same reason, where it can be asked
    std::vector<ScheduleStep> steps;
    if (plain_steps(body.as<JsonVariantConst>(), steps))
      CHECK(ScheduleRunner::validate(steps).value_or("accepted") == reason);
  }
}

TEST_CASE("every reason the firmware sends has a contract fixture") {
  std::set<std::string> covered;
  for (const fs::path &path : fixtures("schedule-error"))
    covered.insert(load(path)["response"]["reason"].as<std::string>());
  for (const fs::path &path : fixtures("response")) {
    JsonDocument response = load(path);
    if (response["reason"].is<const char *>())
      covered.insert(response["reason"].as<std::string>());
  }
  const std::string reasons[] = {
      SENSOR_NOT_READY_REASON,
      SCHEDULE_RUNNING_REASON,
      END_FAILED_REASON,
      INVALID_BODY_REASON,
      MISSING_KEY_REASON,
      NAME_REASON,
      ScheduleRunner::EMPTY_SCHEDULE_REASON,
      STEP_LENGTH_REASON,
      ScheduleRunner::validate_step(MIN_RAMP - 1, MIN_TARGET, MIN_HOLD).value_or("accepted"),
      ScheduleRunner::validate_step(MIN_RAMP, MIN_TARGET - 1, MIN_HOLD).value_or("accepted"),
      ScheduleRunner::validate_step(MIN_RAMP, MIN_TARGET, MIN_HOLD - 1).value_or("accepted"),
      RECOVERY_PENDING_REASON,
      RECOVERY_NONE_REASON,
      RECOVERY_CHANGED_REASON,
      RECOVERY_UNAVAILABLE_REASON,
      FIRING_NONE_REASON,
      FIRING_SINCE_REASON,
  };
  for (const std::string &reason : reasons) {
    CAPTURE(reason);
    CHECK(covered.count(reason) == 1);
  }
}

TEST_CASE("the response bodies match the response fixtures") {
  const fs::path dir = CONTRACT_DIR / "fixtures" / "response";
  const std::pair<const char *, std::string> bodies[] = {
      {"ok.json", OK_RESPONSE},
      {"end-failed.json", error_response(END_FAILED_REASON)},
      {"sensor-not-ready.json", error_response(SENSOR_NOT_READY_REASON)},
      {"schedule-running.json", error_response(SCHEDULE_RUNNING_REASON)},
      {"invalid-body.json", error_response(INVALID_BODY_REASON)},
      {"recovery-pending.json", error_response(RECOVERY_PENDING_REASON)},
      {"recovery-none.json", error_response(RECOVERY_NONE_REASON)},
      {"recovery-changed.json", error_response(RECOVERY_CHANGED_REASON)},
      {"recovery-unavailable.json", error_response(RECOVERY_UNAVAILABLE_REASON)},
      {"firing-none.json", error_response(FIRING_NONE_REASON)},
      {"firing-since.json", error_response(FIRING_SINCE_REASON)},
  };
  std::vector<fs::path> expected;
  for (const auto &entry : bodies) {
    const char *file = entry.first;
    const std::string &body = entry.second;
    CAPTURE(file);
    expected.push_back(dir / file);
    JsonDocument sent = parse(body, file);
    CHECK(json_diff(sent.as<JsonVariantConst>(), load(dir / file).as<JsonVariantConst>()) == "");
  }
  std::sort(expected.begin(), expected.end());
  // a new response fixture needs a firmware body to check against
  CHECK(fixtures("response") == expected);
}

namespace {

// A FiringRecord fixture as the recorder would hold it.
struct FixtureTrace {
  std::string name;
  std::vector<ScheduleStep> steps;
  std::vector<int16_t> samples, cooling;
  // empty while the firing runs
  std::optional<FiringEnd> end;
  JsonDocument doc;

  static std::vector<int16_t> tenths(JsonArrayConst values) {
    std::vector<int16_t> out;
    for (JsonVariantConst value : values)
      out.push_back(value.isNull() ? NO_READING : to_tenths(value.as<float>()));
    return out;
  }

  explicit FixtureTrace(const fs::path &path) : doc(load(path)) {
    name = doc["schedule"]["name"].as<std::string>();
    steps = steps_of(doc["schedule"]["steps"]);
    samples = tenths(doc["samples"]);
    cooling = tenths(doc["cooling"]["samples"]);
    if (!doc["outcome"].isNull())
      end = FiringEnd{doc["id"].as<uint32_t>(), outcome_of(doc["outcome"]), doc["ended_at"].as<uint32_t>(),
                      doc["peak_temperature"].as<float>()};
  }

  FiringRecordView view() const {
    FiringTrace trace;
    trace.interval = doc["interval_s"].as<uint32_t>();
    trace.more = doc["more"].as<bool>();
    trace.samples = {samples.data(), samples.size()};
    if (!doc["cooling"].isNull()) {
      trace.cooling_started_after = doc["cooling"]["started_after_s"].as<uint32_t>();
      trace.cooling_interval = doc["cooling"]["interval_s"].as<uint32_t>();
      trace.cooling = {cooling.data(), cooling.size()};
    }
    return {doc["id"].as<uint32_t>(),        name, steps, doc["started_at"].as<int64_t>(),
            doc["start_temperature"].as<int>(), end ? &*end : nullptr, trace};
  }
};

// the body the device sends
std::string firing_body(const FiringRecordView &record) {
  std::string body(firing_record_bound(record), '?');
  const size_t size = write_firing_record(record, body.data(), body.size());
  REQUIRE(size > 0);
  body.resize(size);
  return body;
}

}  // namespace

TEST_CASE("write_firing_record writes every firing fixture back as it is") {
  for (const fs::path &path : fixtures("firing")) {
    CAPTURE(path.filename().string());
    FixtureTrace fixture(path);
    const std::string body = firing_body(fixture.view());
    // byte for byte, so the key order and the numbers' form too
    CHECK(body == to_json(fixture.doc.as<JsonVariantConst>()));
    JsonDocument sent = parse(body, "write_firing_record() output");
    std::vector<std::string> errors = schema_errors("FiringRecord", sent.as<JsonVariantConst>());
    CHECK_MESSAGE(errors.empty(), "FiringRecord.json:" << join(errors));
  }
}

TEST_CASE("since leaves out what the firing fixtures' tails do") {
  const fs::path dir = CONTRACT_DIR / "fixtures" / "firing";
  FixtureTrace whole(dir / "cooling.json");
  for (uint32_t since : {8, 12}) {
    CAPTURE(since);
    FiringRecordView view = whole.view();
    view.trace.drop(since);
    FixtureTrace tail(dir / ("cooling-since-" + std::to_string(since) + ".json"));
    CHECK(firing_body(view) == to_json(tail.doc.as<JsonVariantConst>()));
  }
}

TEST_CASE("a full page ends where the firing fixture's does") {
  FixtureTrace fixture(CONTRACT_DIR / "fixtures" / "firing" / "more.json");
  const std::string expected = to_json(fixture.doc.as<JsonVariantConst>());
  REQUIRE(fixture.samples.size() == TRACE_PAGE_SAMPLES);
  // the rest of that firing, and its cooling
  for (int i = 0; i < 20; ++i)
    fixture.samples.push_back(to_tenths(500));
  fixture.cooling = {5000, 4900};
  FiringRecordView view = fixture.view();
  view.trace.more = false;
  view.trace.limit(TRACE_PAGE_SAMPLES);
  CHECK(fit_firing_page(view));
  CHECK(firing_body(view) == expected);
}

namespace {

// a full record of the longest samples there are
struct LongestTrace {
  const std::vector<int16_t> samples = std::vector<int16_t>(TRACE_FIRING_SAMPLES, -32767);
  const std::vector<int16_t> cooling = std::vector<int16_t>(TRACE_COOLING_SAMPLES, -32767);

  FiringTrace page(size_t since) const {
    FiringTrace trace;
    trace.interval = 60u << 25;
    trace.samples = {samples.data(), samples.size()};
    trace.cooling_started_after = UINT32_MAX;
    trace.cooling = {cooling.data(), cooling.size()};
    trace.drop(since);
    trace.limit(TRACE_PAGE_SAMPLES);
    return trace;
  }
};

// the longest a firing's end can be
const FiringEnd LONGEST_END{UINT32_MAX, FiringOutcome::COMPLETED, UINT32_MAX, -1e9f};

// Read every page as a client would, checking `more` and each body's size.
// Returns the samples in the first page, or 0 if it's refused.
size_t read_pages(const std::string &name, const std::vector<ScheduleStep> &steps) {
  const LongestTrace longest;
  const size_t total = longest.samples.size() + longest.cooling.size();
  size_t since = 0, first = 0, pages = 0;
  bool more = true;
  while (more) {
    FiringRecordView record{UINT32_MAX, name, steps, UINT32_MAX, 1400, &LONGEST_END, longest.page(since)};
    if (!fit_firing_page(record)) {
      REQUIRE(since == 0);
      return 0;
    }
    const size_t samples = record.trace.samples.size + record.trace.cooling.size;
    REQUIRE(samples > 0);
    REQUIRE(samples <= TRACE_PAGE_SAMPLES);
    REQUIRE(firing_record_bound(record) <= FIRING_BODY_BUDGET);
    const std::string body = firing_body(record);
    REQUIRE(body.size() <= FIRING_BODY_BUDGET);
    if (!since) {
      first = samples;
      JsonDocument sent = parse(body, "page");
      CHECK(schema_errors("FiringRecord", sent.as<JsonVariantConst>()).empty());
      CHECK(sent["samples"][0].as<double>() == doctest::Approx(-3276.7));
    }
    since += samples;
    more = record.trace.more;
    REQUIRE(more == (since < total));
    REQUIRE((body.substr(body.size() - 12) == "\"more\":true}") == more);
    REQUIRE((!more || samples >= TRACE_PAGE_MIN_SAMPLES));
    ++pages;
  }
  CHECK(since == total);
  CHECK(pages <= 42);
  // and past the end there's nothing, and no more
  FiringRecordView end{1, name, steps, 0, 20, &LONGEST_END, longest.page(total)};
  CHECK(fit_firing_page(end));
  CHECK(end.trace.samples.size + end.trace.cooling.size == 0);
  CHECK_FALSE(end.trace.more);
  return first;
}

}  // namespace

TEST_CASE("a page fits the budget, and every page leads to the next") {
  const ScheduleStep longest_step = {MAX_RAMP, MAX_TARGET, MAX_HOLD};
  SUBCASE("a library schedule gets a full page") {
    const std::vector<ScheduleStep> steps(LIBRARY_STEPS, longest_step);
    CHECK(read_pages(std::string(64, 'n'), steps) == TRACE_PAGE_SAMPLES);
    // even with every character of the name escaped
    CHECK(read_pages(std::string(64, '\x01'), steps) == TRACE_PAGE_SAMPLES);
  }
  SUBCASE("a long name leaves room for fewer") {
    // the most a request body under 4096 bytes can carry with one step
    const size_t first = read_pages(std::string(4050, 'n'), {longest_step});
    CHECK(first > 100);
    CHECK(first < TRACE_PAGE_SAMPLES);
    CHECK(read_pages(std::string(3400, 'a'), {{500, 600, 720}}) > 200);
    // as many line breaks as fit such a request, each sent as two characters
    CHECK(read_pages(std::string(2025, '\n'), {longest_step}) > 100);
  }
  SUBCASE("many steps leave room for fewer") {
    // 4095 / 18 of the longest, or 4095 / 8 of the shortest
    CHECK(read_pages("", std::vector<ScheduleStep>(226, longest_step)) > 100);
    CHECK(read_pages("", std::vector<ScheduleStep>(508, {1, 1, 0})) > 100);
  }
  SUBCASE("a schedule that leaves room for under 60 samples is refused") {
    // line breaks sent raw, which the parser accepts, double when escaped
    CHECK(read_pages(std::string(4050, '\n'), {longest_step}) == 0);
    CHECK(read_pages(std::string(1000, '\x01'), {longest_step}) == 0);
    // 23 a page, from a request of 3,860 bytes: each step is sent as 1e3,1e3,1e4
    CHECK(read_pages("", std::vector<ScheduleStep>(274, {1000, 1000, 10000})) == 0);
    // the longest name that fits gets 60 samples a page, one more is refused
    const LongestTrace longest;
    const std::vector<ScheduleStep> steps = {longest_step};
    std::string name(4000, 'n');
    size_t last = 0;
    while (true) {
      FiringRecordView record{UINT32_MAX, name, steps, UINT32_MAX, 1400, &LONGEST_END, longest.page(0)};
      if (!fit_firing_page(record))
        break;
      last = record.trace.samples.size;
      name += 'n';
    }
    CHECK(last == TRACE_PAGE_MIN_SAMPLES);
    CHECK(read_pages(name, steps) == 0);
    // even with nothing left to send, so a client finds out at once
    FiringRecordView none{UINT32_MAX, name, steps, UINT32_MAX, 1400, &LONGEST_END, {}};
    CHECK_FALSE(fit_firing_page(none));
    name.pop_back();
    CHECK(read_pages(name, steps) == TRACE_PAGE_MIN_SAMPLES);
    CHECK(fit_firing_page(none));
  }
}

TEST_CASE("negative samples keep their sign") {
  const std::string name = "cold";
  const std::vector<ScheduleStep> steps = {{100, 600, 0}};
  const std::vector<int16_t> samples = {-1, -10, -105, 0, 5, NO_READING};
  FiringTrace trace;
  trace.samples = {samples.data(), samples.size()};
  CHECK(firing_body({1, name, steps, 0, -10, nullptr, trace}).find("\"samples\":[-0.1,-1,-10.5,0,0.5,null]") !=
        std::string::npos);
}

TEST_CASE("the firing record's bound holds at every value's longest") {
  const std::string name(4096, '\x01');
  const std::vector<ScheduleStep> steps(600, {MAX_RAMP, MAX_TARGET, MAX_HOLD});
  const std::vector<int16_t> samples(TRACE_FIRING_SAMPLES, -32767), cooling(TRACE_COOLING_SAMPLES, -32767);
  FiringTrace trace;
  trace.interval = UINT32_MAX;
  trace.samples = {samples.data(), samples.size()};
  trace.cooling_started_after = UINT32_MAX;
  trace.cooling_interval = UINT32_MAX;
  trace.cooling = {cooling.data(), cooling.size()};
  const FiringRecordView record{UINT32_MAX, name, steps, INT64_MIN, INT32_MIN, &LONGEST_END, trace};
  const std::string body = firing_body(record);
  JsonDocument sent = parse(body, "longest record");
  CHECK(sent["schedule"]["name"].as<std::string>() == name);
  CHECK(sent["outcome"] == "completed");
  CHECK(sent["ended_at"].as<uint32_t>() == UINT32_MAX);
  CHECK(sent["peak_temperature"].as<double>() == doctest::Approx(-3276.7));

  // a buffer that's too small is refused, never overrun
  for (size_t capacity : {size_t(0), size_t(1), size_t(100), body.size() - 1}) {
    CAPTURE(capacity);
    std::string out(capacity + 1, '?');
    CHECK(write_firing_record(record, out.data(), capacity) == 0);
    CHECK(out.back() == '?');
  }
  std::string exact(body.size(), '?');
  CHECK(write_firing_record(record, exact.data(), exact.size()) == body.size());
  // an empty record still fits its bound
  const std::string no_name;
  const std::vector<ScheduleStep> no_steps;
  CHECK(firing_body({UINT32_MAX, no_name, no_steps, INT64_MIN, INT32_MIN, &LONGEST_END, {}}).size() > 0);
}

TEST_CASE("a firing's name is escaped in its record") {
  const std::string name = std::string("a\"b\\c\n\x1f/") + '\0' + "caf\xc3\xa9";
  const std::vector<ScheduleStep> steps = {{100, 600, 0}};
  const std::string body = firing_body({1, name, steps, 0, 20, nullptr, {}});
  CHECK(body.find("a\\\"b\\\\c\\n\\u001f/\\u0000caf\xc3\xa9") != std::string::npos);
  CHECK(parse(body, "escaped name")["schedule"]["name"].as<std::string>() == name);
}

namespace {

// Whether outcome, ended_at and peak_temperature are what `end` says, or all
// null without one, and the record is valid.
void check_end(const std::string &body, const FiringEnd *end, const char *outcome = nullptr) {
  CAPTURE(body);
  JsonDocument sent = parse(body, "record");
  std::vector<std::string> errors = schema_errors("FiringRecord", sent.as<JsonVariantConst>());
  CHECK_MESSAGE(errors.empty(), "FiringRecord.json:" << join(errors));
  if (!end) {
    CHECK(sent["outcome"].isNull());
    CHECK(sent["ended_at"].isNull());
    CHECK(sent["peak_temperature"].isNull());
    CHECK(sent["cooling"].isNull());
    return;
  }
  CHECK(sent["outcome"] == outcome);
  CHECK(sent["ended_at"].as<uint32_t>() == end->ended_at);
  CHECK(sent["peak_temperature"].as<double>() == doctest::Approx(to_tenths(end->peak_temperature) / 10.0));
}

// what GET /kiln/firing sends
std::string served_body(const test::Controller &c) {
  const auto [snapshot, end] = c.served_firing();
  return firing_body({snapshot.id, snapshot.name, snapshot.steps, snapshot.started_at, snapshot.start_temperature,
                      end ? &*end : nullptr, c.served()});
}

}  // namespace

TEST_CASE("an ended firing with no trace still has its summary") {
  const std::string name = "lost";
  const std::vector<ScheduleStep> steps = {{100, 600, 0}};
  const std::pair<FiringOutcome, const char *> outcomes[] = {
      {FiringOutcome::COMPLETED, "completed"},
      {FiringOutcome::CANCELLED, "cancelled"},
      {FiringOutcome::FAULT, "fault"},
  };
  for (const auto &entry : outcomes) {
    const FiringOutcome outcome = entry.first;
    const char *text = entry.second;
    CAPTURE(text);
    // 0: the clock wasn't synced
    for (uint32_t ended_at : {0u, 1797600545u}) {
      const FiringEnd end{1, outcome, ended_at, 100.44f};
      const std::string body = firing_body({1, name, steps, 0, 20, &end, {}});
      check_end(body, &end, text);
      CHECK(body.find("\"peak_temperature\":100.4,\"interval_s\":60,\"samples\":[],\"cooling\":null") !=
            std::string::npos);
    }
  }
}

TEST_CASE("the peak is written like a sample, and is never null once the firing has ended") {
  const std::string name = "peak";
  const std::vector<ScheduleStep> steps = {{100, 600, 0}};
  const std::pair<float, const char *> peaks[] = {
      {21.0f, "21"}, {20.96f, "21"}, {100.4f, "100.4"}, {-0.5f, "-0.5"}, {0.0f, "0"},
      // not a temperature, so the start temperature stands in
      {NAN, "19"}, {INFINITY, "19"}, {-INFINITY, "19"},
  };
  for (const auto &entry : peaks) {
    const float peak = entry.first;
    const char *text = entry.second;
    CAPTURE(text);
    const FiringEnd end{1, FiringOutcome::FAULT, 1797600545, peak};
    const std::string body = firing_body({1, name, steps, 0, 19, &end, {}});
    CHECK(body.find(std::string("\"peak_temperature\":") + text + ",") != std::string::npos);
    CHECK(schema_errors("FiringRecord", parse(body, "peak").as<JsonVariantConst>()).empty());
  }
}

TEST_CASE("the record of a whole firing matches the FiringRecord schema") {
  test::Controller c;
  test::ThermalModel model;
  auto served = [&]() { return served_body(c); };
  REQUIRE(c.start({{600, 200, 5}}, "test"));
  check_end(served(), nullptr);
  for (int t = 0; t < 600; t++)
    c.tick(model);
  check_end(served(), nullptr);

  c.power_cut(60, model);
  REQUIRE(c.store->interrupted());
  check_end(served(), nullptr);
  REQUIRE(c.resume(c.interrupted_id()) == nullptr);
  check_end(served(), nullptr);

  while (!c.kiln.shut_down) {
    REQUIRE(c.uptime < 7200);
    if (c.uptime == 900)
      c.kiln.current_temperature = NAN;
    if (c.uptime == 901)
      c.kiln.current_temperature = 160;
    c.tick(model);
  }
  REQUIRE(c.summary);
  const FiringEnd end = c.summary->end;
  CHECK(end.peak_temperature > 190);
  auto check_ended = [&](const char *when) {
    CAPTURE(when);
    const std::string body = served();
    check_end(body, &end, "completed");
    CHECK_FALSE(parse(body, when)["cooling"].isNull());
  };
  check_ended("just ended");
  for (int t = 0; t < 4 * 3600; t++)
    c.tick(model);
  check_ended("cooled");
  CHECK(c.served().cooling.size > 10);
  c.boot();
  REQUIRE(c.summary);
  check_ended("after a reboot");

  // the trace's flash is lost, but not the firing's records
  c.trace_storage = {};
  c.boot();
  REQUIRE(c.summary);
  CHECK(std::none_of(c.served().samples.data, c.served().samples.data + c.served().samples.size,
                     [](int16_t tenths) { return tenths != NO_READING; }));
  check_end(served(), &end, "completed");
}

// A's records can't be read at boot, so B runs with the same id. Stopping B
// finds A, whose discard fails, so A awaits review while B has a summary.
TEST_CASE("a firing found by a failed stop is never sent with another's end") {
  test::Controller c;
  test::ThermalModel model;
  REQUIRE(c.start({{600, 200, 5}}, "A"));
  const uint32_t id = c.firing_id;
  for (int t = 0; t < 100; t++)
    c.tick(model);
  c.storage.fault = MemoryStorage::Fault::READ_ERROR;
  c.boot(false);
  REQUIRE(c.start({{500, 900, 720}}, "B"));
  REQUIRE(c.firing_id == id);
  for (int t = 0; t < 70; t++)
    c.tick(model);
  c.storage.fault = MemoryStorage::Fault::NONE;
  c.storage.fail_write_key = FIRING_END_KEY;
  c.storage.fail_erase_key = FIRING_PROGRESS_KEY;
  CHECK_FALSE(c.cancel());
  REQUIRE(c.interrupted_id() == id);
  REQUIRE(c.summary);
  REQUIRE(c.summary->snapshot.name == "B");
  const FiringEnd end = c.summary->end;

  std::string body = served_body(c);
  CHECK(parse(body, "A")["schedule"]["name"] == "A");
  check_end(body, nullptr);

  // the retry discards A, and B's summary shows again
  c.storage.fail_write_key = c.storage.fail_erase_key = SIZE_MAX;
  c.tick(model);
  REQUIRE(c.cancel());
  REQUIRE(c.interrupted_id() == 0);
  body = served_body(c);
  CHECK(parse(body, "B")["schedule"]["name"] == "B");
  check_end(body, &end, "cancelled");
}

TEST_CASE("since is read as decimal digits only") {
  CHECK(parse_since("0") == 0u);
  CHECK(parse_since("007") == 7u);
  CHECK(parse_since("2520") == 2520u);
  CHECK(parse_since("4294967294") == UINT32_MAX - 1);
  // past every sample, never wrapped back to a small number
  CHECK(parse_since("4294967295") == UINT32_MAX);
  CHECK(parse_since("4294967296") == UINT32_MAX);
  CHECK(parse_since("99999999999999999999999") == UINT32_MAX);
  for (const char *text : {"", "+5", " 5", "5 ", "-1", "1.0", "1e3", "0x1", "abc"}) {
    CAPTURE(text);
    CHECK_FALSE(parse_since(text));
  }
}

TEST_CASE("resume requests are read as the contract reads them") {
  JsonDocument cases = load(CONTRACT_DIR / "fixtures/resume/requests.json");
  REQUIRE(cases.size() > 0);
  for (JsonObjectConst c : cases.as<JsonArrayConst>()) {
    CAPTURE(to_json(c["request"]));
    JsonDocument body = parse(to_json(c["request"]), "request");
    uint32_t id = 0;
    std::optional<std::string> error = parse_resume_request(body.as<JsonObject>(), id);
    if (c["reason"].is<const char *>()) {
      CHECK(error.value_or("accepted") == c["reason"].as<std::string>());
    } else {
      CHECK(error.value_or("accepted") == "accepted");
      CHECK(id == c["id"].as<uint32_t>());
    }
  }
}

TEST_CASE("every recovery reason and reset reason is in the contract") {
  JsonDocument schema = load(CONTRACT_DIR / "json-schema" / "KilnState.json");
  JsonObjectConst recovery = schema["properties"]["recovery"]["anyOf"][0]["properties"];
  std::set<std::string> reasons, resets;
  for (JsonVariantConst reason : recovery["reasons"]["items"]["enum"].as<JsonArrayConst>())
    reasons.insert(reason.as<std::string>());
  for (JsonVariantConst reason : recovery["reset_reason"]["enum"].as<JsonArrayConst>())
    resets.insert(reason.as<std::string>());
  std::set<std::string> firmware_reasons(std::begin(ALL_RECOVERY_REASONS), std::end(ALL_RECOVERY_REASONS));
  CHECK(firmware_reasons == reasons);
  std::set<std::string> firmware_resets;
  for (int i = 0; i <= int(ResetReason::EXTERNAL); i++)
    firmware_resets.insert(reset_reason_name(ResetReason(i)));
  CHECK(firmware_resets == resets);
}

TEST_CASE("library operations survive reboot and match the shared HTTP fixtures") {
  MemoryStorage storage;
  JsonDocument cases = load(CONTRACT_DIR / "fixtures/library/operations.json");
  for (JsonObjectConst operation : cases.as<JsonArrayConst>()) {
    ScheduleLibrary library(storage);
    REQUIRE(library.load());
    std::string path = operation["path"].as<std::string>();
    CAPTURE(path);
    auto end = path.find('/', 1);
    std::string id = path.empty() ? "" : path.substr(1, end - 1);
    const bool post = !operation["request"].isNull();
    std::string body = to_json(operation["request"]);
    auto response = library_request(library, id, end != std::string::npos, post ? &body : nullptr, false);
    CAPTURE(response.body);
    CHECK(response.status == operation["status"].as<int>());
    auto doc = parse(response.body, path);
    CHECK(json_diff(doc.as<JsonVariantConst>(), operation["response"]) == "");
    if (doc["id"].is<const char *>() || doc["schedules"].is<JsonArrayConst>()) {
      const char *schema = doc["id"].is<const char *>() ? "SavedSchedule" : "ScheduleLibrary";
      CHECK(schema_errors(schema, doc.as<JsonVariantConst>()).empty());
    }
  }
}
