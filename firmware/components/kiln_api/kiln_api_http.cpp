// KilnApi's HTTP side: routing /kiln/* requests, buffering request bodies,
// and the schedule, cancel, resume, state and firing endpoints.

#include "kiln_api.h"
#include "esphome.h"
#include "json_contract.h"
#include <cmath>
#ifdef KILN_API_MEASURE_STATE
#include <algorithm>
#include <esp_heap_caps.h>
#include <esp_timer.h>
#endif

namespace esphome {
namespace kiln_api {

// largest schedule request body accepted, in bytes (exclusive)
static const size_t MAX_BODY_SIZE = 4096;

// Send a JSON body without copying it. beginResponse() with a std::string
// copies the body into the response; with a pointer and size it keeps only
// the pointer. AsyncWebServerRequest::send() writes the body with
// httpd_resp_send() before it returns, so `body` only has to outlive send().
// Checked against web_server_idf in ESPHome 2026.12.1: recheck send() and the
// pointer overload of beginResponse() on every ESPHome bump.
static void send_json(AsyncWebServerRequest *request, int code, const char *body, size_t size,
                      bool no_store = false) {
  auto *response =
      request->beginResponse(code, "application/json", reinterpret_cast<const uint8_t *>(body), size);
  if (no_store)
    response->addHeader("Cache-Control", "no-store");
  request->send(response);
}

bool KilnApi::canHandle(AsyncWebServerRequest *request) const {
  char url_buf[513] = {};
  request->url_to(url_buf);
  std::string_view url(url_buf);
  if (url.starts_with("/kiln/")) {
    return true;
  }
  return false;
}

void KilnApi::handle_state_request(AsyncWebServerRequest *request) {
  if (request->method() != HTTP_GET) {
    request->send(405, "text/plain", "Method Not Allowed");
    return;
  }
  // No ETag and no 304. web_server_idf sends 500 for any status code it
  // doesn't map, and 304 is unmapped. A version counter also couldn't validate
  // the reading: an idle kiln's temperature, opening guidance, recovery and
  // last firing all change without a state change.
#ifdef KILN_API_MEASURE_STATE
  // build: waiting for the lock plus get_state(). send: send_json(), which
  // returns once httpd_resp_send() has written the body to the socket.
  const int64_t started = esp_timer_get_time();
#endif
  std::unique_lock<std::mutex> lock(control_mutex_);
  const auto state = this->get_state();
  lock.unlock();
#ifdef KILN_API_MEASURE_STATE
  const int64_t built = esp_timer_get_time();
  const size_t free_heap = heap_caps_get_free_size(MALLOC_CAP_8BIT);
#endif
  send_json(request, 200, state.data(), state.size());
#ifdef KILN_API_MEASURE_STATE
  this->record_state_request_(built - started, esp_timer_get_time() - built, state.size(), free_heap);
#endif
}

void KilnApi::handle_firing_request(AsyncWebServerRequest *request) {
  if (request->method() != HTTP_GET) {
    request->send(405, "text/plain", "Method Not Allowed");
    return;
  }
  auto refuse = [request](int status, const char *reason) {
    const std::string body = error_response(reason);
    send_json(request, status, body.data(), body.size(), true);
  };
  uint32_t since = 0;
  if (request->hasArg("since")) {
    const auto parsed = parse_since(request->arg("since"));
    if (!parsed) {
      refuse(422, FIRING_SINCE_REASON);
      return;
    }
    since = *parsed;
  }
#ifdef KILN_API_MEASURE_STATE
  // build and send as in handle_state_request()
  const int64_t started = esp_timer_get_time();
#endif
  Body body;
  size_t size = 0;
  std::unique_lock<std::mutex> lock(control_mutex_);
  const FiringBody result = this->build_firing_body_(since, body, size);
  lock.unlock();
  if (result == FiringBody::NONE) {
    refuse(404, FIRING_NONE_REASON);
    return;
  }
  if (result != FiringBody::OK) {
    // sent without allocating
    request->send(500, "text/plain", result == FiringBody::TOO_BIG ? "Schedule too long" : "Out of memory");
    return;
  }
#ifdef KILN_API_MEASURE_STATE
  const int64_t built = esp_timer_get_time();
  const size_t free_heap = heap_caps_get_free_size(MALLOC_CAP_8BIT);
  const size_t largest_block = heap_caps_get_largest_free_block(MALLOC_CAP_8BIT);
  const int64_t send_started = esp_timer_get_time();
#endif
  send_json(request, 200, body.get(), size, true);
#ifdef KILN_API_MEASURE_STATE
  ESP_LOGD(TAG, "Firing: since %u, body %u B, build %.2f ms, send %.2f ms, free heap %u B, largest block %u B",
           (unsigned) since, (unsigned) size, (built - started) / 1e3f,
           (esp_timer_get_time() - send_started) / 1e3f, (unsigned) free_heap, (unsigned) largest_block);
#endif
}

#ifdef KILN_API_MEASURE_STATE
void KilnApi::record_state_request_(int64_t build_us, int64_t send_us, size_t body_size, size_t free_heap) {
  static constexpr int64_t WINDOW_US = 60 * 1000 * 1000;
  std::lock_guard<std::mutex> guard(state_stats_mutex_);
  auto &s = this->state_stats_;
  const int64_t now = esp_timer_get_time();
  if (s.requests == 0)
    s.window_start = now - build_us - send_us;
  s.requests++;
  s.build_total += build_us;
  s.build_max = std::max(s.build_max, build_us);
  s.send_total += send_us;
  s.send_max = std::max(s.send_max, send_us);
  s.body_max = std::max(s.body_max, body_size);
  s.free_min = std::min(s.free_min, free_heap);
  if (now - s.window_start < WINDOW_US)
    return;
  ESP_LOGD(TAG,
           "State: %u requests in %.1f s, body max %u B, build avg %.2f max %.2f ms, send avg %.2f max %.2f ms, "
           "free heap min %u B in window, %u B now, %u B lowest since boot, largest block %u B",
           (unsigned) s.requests, (now - s.window_start) / 1e6f, (unsigned) s.body_max,
           s.build_total / 1e3f / s.requests, s.build_max / 1e3f, s.send_total / 1e3f / s.requests,
           s.send_max / 1e3f, (unsigned) s.free_min, (unsigned) heap_caps_get_free_size(MALLOC_CAP_8BIT),
           (unsigned) heap_caps_get_minimum_free_size(MALLOC_CAP_8BIT),
           (unsigned) heap_caps_get_largest_free_block(MALLOC_CAP_8BIT));
  s = StateRequestStats{};
}
#endif

void KilnApi::handle_cancel_request(AsyncWebServerRequest *request) {
  if (request->method() == HTTP_OPTIONS) {
    AsyncWebServerResponse *response = request->beginResponse(204, "text/plain");
    response->addHeader("Access-Control-Allow-Methods", "OPTIONS, POST");
    response->addHeader("Access-Control-Allow-Headers", "*");
    response->addHeader("Access-Control-Max-Age", "86400");
    request->send(response);
  } else if (request->method() == HTTP_POST) {
    std::unique_lock<std::mutex> lock(control_mutex_);
    if (this->runner_.running())
      ESP_LOGI(TAG, "Cancelled schedule %s, turning heater off", this->schedule_name.c_str());
    else
      ESP_LOGI(TAG, "Cancel requested with no firing running, turning heater off");
    const auto ended = finish_progress_(FiringOutcome::CANCELLED);
    this->pending_mode_ = climate::CLIMATE_MODE_OFF;
    this->pending_mode_change_ = true;
    if (ended.id) {
      events_.ended(FiringOutcome::CANCELLED);
      recorder_.end(uptime_(), fresh_reading_());
    }
    const auto reviewed = this->interrupted_trace_();
    // Stop even if flash fails, but acknowledge only a durable stop.
    const bool stopped = this->firing_store_.cancel(ended.id, ended.ended_at, ended.peak_temperature);
    // An interrupted firing is only gone once that's saved. Until then it's
    // still offered, and cancel() may only now have found it.
    if (!stopped) {
      if (const auto offered = this->interrupted_trace_())
        recorder_.offer(*offered);
    } else if (reviewed) {
      ESP_LOGI(TAG, "Discarded interrupted firing %u", (unsigned) reviewed->id);
      recorder_.discard(*reviewed);
    }
    lock.unlock();
    if (!stopped) {
      ESP_LOGE(TAG, "Couldn't persist firing stop. Retry cancel");
      request->send(request->beginResponse(500, "application/json", error_response(END_FAILED_REASON)));
      return;
    }
    AsyncWebServerResponse *response = request->beginResponse(200, "application/json", OK_RESPONSE);
    request->send(response);
  } else {
    request->send(405, "text/plain", "Method Not Allowed");
  }
}

void KilnApi::handle_schedule_request(AsyncWebServerRequest *request) {
  if (request->method() == HTTP_OPTIONS) {
    // basic CORS response
    AsyncWebServerResponse *response = request->beginResponse(204, "text/plain");
    response->addHeader("Access-Control-Allow-Methods", "OPTIONS, POST");
    response->addHeader("Access-Control-Allow-Headers", "*");
    response->addHeader("Access-Control-Max-Age", "86400");
    request->send(response);

  } else if (request->method() == HTTP_POST) {
    // reject if temperature sensor is not reporting valid data: the PID keeps
    // its last reading when the sensor goes silent, so that alone isn't enough
    const bool sensor_ready = [this] {
      std::lock_guard<std::mutex> lock(control_mutex_);
      return !std::isnan(this->fresh_reading_());
    }();
    if (!sensor_ready) {
      AsyncWebServerResponse *err =
          request->beginResponse(409, "application/json", error_response(SENSOR_NOT_READY_REASON));
      request->send(err);
      return;
    }

    if (!this->body_complete_(request)) {
      AsyncWebServerResponse *err =
          request->beginResponse(400, "application/json", error_response(INVALID_BODY_REASON));
      request->send(err);
      return;
    }

    // parse and validate into locals first, so a rejected request leaves any
    // running schedule untouched. Body that isn't JSON at all gets the
    // missing-key reason, as it always has.
    ScheduleRequest parsed;
    std::optional<std::string> parse_error = MISSING_KEY_REASON;
    json::parse_json(this->body_, [&](JsonObject x) -> bool {
      parse_error = parse_schedule_request(x, parsed);
      return true;
    });
    if (parse_error) {
      AsyncWebServerResponse *err = request->beginResponse(422, "application/json", error_response(*parse_error));
      request->send(err);
      return;
    }

    // never replace a running firing: the client must cancel it first (#29).
    // Checked after validation, so an invalid schedule still gets its reason.
    std::unique_lock<std::mutex> lock(control_mutex_);
    if (this->runner_.running()) {
      lock.unlock();
      AsyncWebServerResponse *err =
          request->beginResponse(409, "application/json", error_response(SCHEDULE_RUNNING_REASON));
      request->send(err);
      return;
    }

    if (this->firing_store_.has_pending_end()) {
      lock.unlock();
      request->send(request->beginResponse(500, "application/json", error_response(END_FAILED_REASON)));
      return;
    }

    // an interrupted firing must be resumed or discarded first
    if (this->firing_store_.has_interrupted()) {
      lock.unlock();
      AsyncWebServerResponse *err =
          request->beginResponse(409, "application/json", error_response(RECOVERY_PENDING_REASON));
      request->send(err);
      return;
    }

    // The reading may have gone since the check above. Use this one throughout.
    const float current = this->fresh_reading_();
    if (std::isnan(current)) {
      lock.unlock();
      request->send(request->beginResponse(409, "application/json", error_response(SENSOR_NOT_READY_REASON)));
      return;
    }

    // request is valid and the kiln is idle: start the new schedule
    summary_.reset();
    this->reset_progress();
    // set the target temperature to the current temperature for the update loop to start at the right temp
    kiln_->target_temperature = current;
    // the first step ramps from the current temperature (rounded to nearest degree)
    this->runner_.start(std::move(parsed.steps), current);
    this->schedule_name = std::move(parsed.name);

    ESP_LOGI(TAG, "Starting schedule %s: %u steps, from %.1f °C", this->schedule_name.c_str(),
             (unsigned) this->runner_.steps().size(), current);
    this->started_at_ = this->now_();
    this->peak_temperature_ = current;
    this->firing_id_ = this->firing_store_.begin({0, static_cast<uint32_t>(this->started_at_),
                                                  this->runner_.start_temperature(), this->schedule_name,
                                                  this->runner_.steps()});
    // Latched here: recorded() is false again once the firing ends.
    const bool recorded = this->firing_store_.recorded(this->firing_id_);
    this->firing_checksum_ = this->firing_store_.snapshot_checksum();
    recorder_.begin({this->firing_id_, static_cast<uint32_t>(this->started_at_), this->firing_checksum_},
                    uptime_(), fresh_reading_(), recorded);
    if (recorded)
      this->checkpoint_();
    else
      ESP_LOGW(TAG, "Couldn't save the firing: it can't be recovered after a reset");
    this->pending_mode_ = climate::CLIMATE_MODE_HEAT;
    this->pending_mode_countdown_ = 2;
    this->pending_mode_change_ = true;
    events_.started();
    lock.unlock();
    AsyncWebServerResponse *response = request->beginResponse(200, "application/json", OK_RESPONSE);
    request->send(response);
  } else {  // unsupported method
    request->send(405, "text/plain", "Method Not Allowed");
  }
}

void KilnApi::handle_resume_request(AsyncWebServerRequest *request) {
  if (request->method() == HTTP_OPTIONS) {
    AsyncWebServerResponse *response = request->beginResponse(204, "text/plain");
    response->addHeader("Access-Control-Allow-Methods", "OPTIONS, POST");
    response->addHeader("Access-Control-Allow-Headers", "*");
    response->addHeader("Access-Control-Max-Age", "86400");
    request->send(response);
    return;
  }
  if (request->method() != HTTP_POST) {
    request->send(405, "text/plain", "Method Not Allowed");
    return;
  }
  auto refuse = [request](int status, const char *reason) {
    request->send(request->beginResponse(status, "application/json", error_response(reason)));
  };
  if (!this->body_complete_(request)) {
    refuse(400, INVALID_BODY_REASON);
    return;
  }
  uint32_t id = 0;
  std::optional<std::string> parse_error = RECOVERY_ID_REASON;
  json::parse_json(this->body_, [&](JsonObject x) -> bool {
    parse_error = parse_resume_request(x, id);
    return true;
  });
  if (parse_error) {
    refuse(422, RECOVERY_ID_REASON);
    return;
  }
  std::unique_lock<std::mutex> lock(control_mutex_);
  auto firing = this->firing_store_.interrupted();
  if (!firing) {
    lock.unlock();
    refuse(409, RECOVERY_NONE_REASON);
    return;
  }
  if (firing->snapshot.id != id) {
    lock.unlock();
    refuse(409, RECOVERY_CHANGED_REASON);
    return;
  }
  const float current = this->fresh_reading_();
  const uint32_t now = this->now_();
  if (!check_recovery(*firing, now, current, this->recovery_limits_).eligible() ||
      !this->firing_store_.resume(id, now, current)) {
    lock.unlock();
    refuse(409, RECOVERY_UNAVAILABLE_REASON);
    return;
  }

  // Carry on from where the kiln is now: see ScheduleRunner::resume().
  const FiringProgress &progress = *firing->progress;
  this->reset_progress();
  kiln_->target_temperature = current;
  this->runner_.resume(firing->snapshot.steps, firing->snapshot.start_temperature, progress.step,
                       progress.phase == FiringPhase::HOLD ? progress.hold_remaining : -1);
  this->schedule_name = firing->snapshot.name;
  this->started_at_ = firing->snapshot.started_at;
  this->firing_id_ = id;
  this->firing_checksum_ = firing->snapshot.checksum;
  this->resumes_ = progress.resumes + 1;
  this->peak_temperature_ = firing_peak(progress.peak_temperature, current);
  recorder_.resume({traced(firing->snapshot), this->resumes_, progress.saved_at}, uptime_(), now);
  ESP_LOGI(TAG, "Resuming schedule %s at step %d/%u, from %.1f °C", this->schedule_name.c_str(), progress.step + 1,
           (unsigned) this->runner_.steps().size(), current);
  this->checkpoint_countdown_ = CHECKPOINT_INTERVAL;
  this->pending_mode_ = climate::CLIMATE_MODE_HEAT;
  this->pending_mode_countdown_ = 2;
  this->pending_mode_change_ = true;
  events_.resumed();
  lock.unlock();
  request->send(request->beginResponse(200, "application/json", OK_RESPONSE));
}

// web_server_idf delivers application/json bodies through handleBody() before
// calling handleRequest(), so the body is already buffered in body_. It only
// belongs to this request if it is complete and matches this request's
// Content-Length: an earlier request that dropped mid-body never reaches
// handleRequest(), so its partial body can still be sitting in body_.
bool KilnApi::body_complete_(AsyncWebServerRequest *request) const {
  return !this->body_too_large_ && !this->body_.empty() && this->body_.size() == this->body_total_ &&
         request->contentLength() == this->body_total_;
}

void KilnApi::handleBody(AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
  if (index == 0) {
    this->body_.clear();
    this->body_total_ = total;
    this->body_too_large_ = total >= MAX_BODY_SIZE;
    if (!this->body_too_large_)
      this->body_.reserve(total);
  }
  if (!this->body_too_large_)
    this->body_.append(reinterpret_cast<const char *>(data), len);
}

void KilnApi::handleRequest(AsyncWebServerRequest *request) {
  this->dispatch_request_(request);
  // a buffered body belongs to this request only
  this->body_.clear();
  this->body_too_large_ = false;
  this->body_total_ = 0;
}

void KilnApi::dispatch_request_(AsyncWebServerRequest *request) {
  char url_buf[513] = {};
  request->url_to(url_buf);
  std::string_view url(url_buf);
  std::string_view path = url.substr(5);  // strip /kiln
  if (path == "/schedules" || path.starts_with("/schedules/")) {
    constexpr std::string_view prefix = "/schedules/";
    constexpr std::string_view suffix = "/delete";
    std::string_view id = path == "/schedules" ? std::string_view{} : path.substr(prefix.size());
    const bool remove = id.ends_with(suffix);
    if (remove)
      id.remove_suffix(suffix.size());
    if ((id.empty() && path != "/schedules") || id.find('/') != std::string_view::npos) {
      request->send(404, "text/plain", "Not Found");
      return;
    }
    if (request->method() == HTTP_OPTIONS) {
      auto *response = request->beginResponse(204, "text/plain");
      response->addHeader("Access-Control-Allow-Methods", "OPTIONS, POST");
      response->addHeader("Access-Control-Allow-Headers", "*");
      response->addHeader("Access-Control-Max-Age", "86400");
      request->send(response);
      return;
    }
    const bool post = request->method() == HTTP_POST;
    if (!post && (remove || request->method() != HTTP_GET)) {
      request->send(405, "text/plain", "Method Not Allowed");
      return;
    }
    if (post && (body_too_large_ || body_.size() != body_total_ || request->contentLength() != body_total_))
      body_.clear();
    // Any mode but OFF leaves the heater enabled, even while the PID output
    // is idle at the setpoint, so refuse flash writes. The simulator matches.
    std::unique_lock<std::mutex> lock(control_mutex_);
    const bool busy = post && (runner_.running() || pending_mode_change_ ||
                               kiln_->mode != climate::CLIMATE_MODE_OFF);
    lock.unlock();
    const auto result = library_request(library_, id, remove, post ? &body_ : nullptr, busy);
    send_json(request, result.status, result.body.data(), result.body.size(), true);
    return;
  }
  if (path == "/schedule") {
    this->handle_schedule_request(request);
    return;
  }
  if (path == "/schedule/cancel") {
    this->handle_cancel_request(request);
    return;
  }
  if (path == "/recovery/resume") {
    this->handle_resume_request(request);
    return;
  }
  if (path == "/firing") {
    this->handle_firing_request(request);
    return;
  }
  if (path == "/state") {
    this->handle_state_request(request);
    return;
  }
  request->send(404, "text/plain", "Not Found");
}

bool KilnApi::isRequestHandlerTrivial() const { return false; }

RequestHandler::RequestHandler(KilnApi *parent) {
  parent->set_request_handler(this);
}

}  // namespace kiln_api
}  // namespace esphome
