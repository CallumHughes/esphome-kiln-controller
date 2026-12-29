#pragma once

// The /kiln/* JSON as packages/contract defines it: the /kiln/state body, the
// POST /kiln/schedule request parsing and the {status} response bodies.
// Needs ArduinoJson but no other part of ESPHome, so firmware/test/contract
// can build it and check it against the contract's fixtures and JSON Schema.

#include <ctime>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "firing_recorder.h"
#include "firing_recovery.h"
#include "json_converters.h"
#include "schedule_library.h"

namespace esphome {
namespace kiln_api {

// `reason` strings sent with {status: "error"}. Keep them, and the ones in
// schedule_runner.cpp, in step with ERROR_REASONS in packages/contract.
extern const char *const SENSOR_NOT_READY_REASON;
extern const char *const SCHEDULE_RUNNING_REASON;
extern const char *const END_FAILED_REASON;
extern const char *const INVALID_BODY_REASON;
extern const char *const MISSING_KEY_REASON;
extern const char *const NAME_REASON;
extern const char *const STEP_LENGTH_REASON;
// POST /kiln/schedule while an interrupted firing awaits review
extern const char *const RECOVERY_PENDING_REASON;
// POST /kiln/recovery/resume
extern const char *const RECOVERY_ID_REASON;
extern const char *const RECOVERY_NONE_REASON;
extern const char *const RECOVERY_CHANGED_REASON;
extern const char *const RECOVERY_UNAVAILABLE_REASON;
// GET /kiln/firing
extern const char *const FIRING_NONE_REASON;
extern const char *const FIRING_SINCE_REASON;

// Body of a 200 from POST /kiln/schedule and POST /kiln/schedule/cancel.
extern const char *const OK_RESPONSE;
// Body of a rejected POST /kiln/schedule.
std::string error_response(const std::string &reason);

// An interrupted firing as /kiln/state reports it: the KilnState schema's
// `recovery`.
struct RecoveryView {
  const InterruptedFiring &firing;
  const RecoveryCheck &check;
  ResetReason reset_reason;
};

// Inputs to GET /kiln/state. write_state() hashes the running firing's steps,
// keeps the recovery schedule in full and sends only the last firing's id, end
// time and outcome.
struct KilnStateView {
  // the firing's id while running, 0 when idle. A resumed firing keeps the
  // id its recovery had.
  uint32_t id;
  bool running;
  int step;
  time_t started_at;
  int start_temperature;
  // NaN until the sensor has a reading; written as null
  float temperature;
  float target_temperature;
  const std::string &schedule_name;
  const std::vector<ScheduleStep> &steps;
  // null when there's no interrupted firing to review
  const RecoveryView *recovery;
  const FiringSummary *last_firing = nullptr;
  int ready_temperature = 50;
  bool heater_off = true;
  uint32_t reading_remaining_ms = 0;
};

void write_state(JsonObject root, const KilnStateView &state);

// What GET /kiln/firing reports. Field for field, the FiringRecord schema.
struct FiringRecordView {
  uint32_t id;
  const std::string &schedule_name;
  const std::vector<ScheduleStep> &steps;
  // unix seconds, 0 when the clock wasn't synced
  int64_t started_at;
  int start_temperature;
  // how it ended: null while it runs or awaits review
  const FiringEnd *end;
  FiringTrace trace;
};

// ESP-IDF's HTTP server runs every request on one task, and a reply bigger
// than the socket's send buffer blocks it while a client has stalled. That
// would delay POST /kiln/schedule/cancel, so a page is kept to what the buffer
// holds, headers included.
constexpr size_t SOCKET_SEND_BUFFER = 5760;  // CONFIG_LWIP_TCP_SND_BUF_DEFAULT
// Status line 17, Content-Type 32, Content-Length 22, Accept-Ranges 21,
// Access-Control-Allow-Origin 32, Cache-Control 25 and the blank line 2 are
// 151 bytes, line ends included. The rest is for a header ESPHome might add.
constexpr size_t RESPONSE_HEADER_ALLOWANCE = 256;
constexpr size_t FIRING_BODY_BUDGET = SOCKET_SEND_BUFFER - RESPONSE_HEADER_ALLOWANCE;

// Drop samples off the end of the page until firing_record_bound() is within
// FIRING_BODY_BUDGET, setting `more`. False when the schedule leaves no room
// for TRACE_PAGE_MIN_SAMPLES, however many remain: the page must then be
// refused, not sent. So a whole record takes at most 2,520 / 60 = 42 pages.
bool fit_firing_page(FiringRecordView &record);

// The most bytes write_firing_record() can write, so the body can be
// allocated once. The schedule is measured, as its longest form is far from
// its usual one; the rest is counted at its longest.
size_t firing_record_bound(const FiringRecordView &record);
// Write the body to `out` and return its length, or 0 if it didn't fit in
// `capacity`. Doesn't allocate, and isn't null-terminated.
size_t write_firing_record(const FiringRecordView &record, char *out, size_t capacity);

// Read `since` from GET /kiln/firing: decimal digits only, or nullopt. A
// number too big to hold reads as the biggest, which is past every sample.
std::optional<uint32_t> parse_since(std::string_view text);

// A POST /kiln/schedule body that passed validation.
struct ScheduleRequest {
  std::string name;
  std::vector<ScheduleStep> steps;
};

// Read and validate a POST /kiln/schedule body. Returns the reason it's
// rejected, or nullopt with `out` filled in. Checks run in the order the
// contract's ScheduleRequest reports them: `name` (missing, then not a string),
// `schedule` (missing, then empty), then each step and value in request order,
// so the first bad value is the one reported. A schedule value must be a whole
// number in range: a fraction, string, bool or null gets that value's range
// reason rather than being truncated or read as 0. `body` is null when the JSON isn't an
// object, as json::parse_json() passes it.
std::optional<std::string> parse_schedule_request(JsonObject body, ScheduleRequest &out);

// Read a POST /kiln/recovery/resume body, {"id": <firing id>}. Returns the
// reason it's rejected, or nullopt with `id` set.
std::optional<std::string> parse_resume_request(JsonObject body, uint32_t &id);

struct LibraryResponse {
  int status;
  std::string body;
};

LibraryResponse library_request(ScheduleLibrary &library, std::string_view id, bool remove,
                                const std::string *body, bool busy);

}  // namespace kiln_api
}  // namespace esphome
