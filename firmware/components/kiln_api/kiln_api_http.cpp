// KilnApi's HTTP side: routing /kiln/* requests, buffering request bodies,
// and the schedule, cancel and state endpoints.

#include "kiln_api.h"
#include "esphome.h"
#include "json_contract.h"
#include <cmath>

namespace esphome {
namespace kiln_api {

// largest schedule request body accepted, in bytes (exclusive)
static const size_t MAX_BODY_SIZE = 4096;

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
  // No 304 short-circuit, even when If-None-Match matches. web_server_idf maps
  // only a fixed set of status codes and sends 500 for anything else: 200/404/409
  // on 2026.5, plus 204/400/401/422 from 2026.7. 304 is unmapped in every release
  // to date, including dev, so a conditional GET would answer 500 and the client
  // would read it as a dead API. The ETag header stays so the short-circuit can
  // be restored if 304 is ever mapped.
  char etag[16];
  snprintf(etag, sizeof(etag), "\"%u\"", this->state_etag_);
  std::string state_json = this->get_state();
  AsyncWebServerResponse *response = request->beginResponse(200, "application/json", state_json);
  response->addHeader("ETag", etag);
  request->send(response);
}

void KilnApi::handle_cancel_request(AsyncWebServerRequest *request) {
  if (request->method() == HTTP_OPTIONS) {
    AsyncWebServerResponse *response = request->beginResponse(200, "text/plain");
    response->addHeader("Access-Control-Allow-Methods", "OPTIONS, POST");
    response->addHeader("Access-Control-Allow-Headers", "*");
    response->addHeader("Access-Control-Max-Age", "86400");
    request->send(response);
  } else if (request->method() == HTTP_POST) {
    ESP_LOGI(TAG, "Cancelled schedule %s, shutdown kiln", this->schedule_name.c_str());
    this->reset_progress();
    this->pending_mode_ = climate::CLIMATE_MODE_OFF;
    this->pending_mode_change_ = true;
    AsyncWebServerResponse *response = request->beginResponse(200, "application/json", OK_RESPONSE);
    request->send(response);
  } else {
    request->send(405, "text/plain", "Method Not Allowed");
  }
}

void KilnApi::handle_schedule_request(AsyncWebServerRequest *request) {
  if (request->method() == HTTP_OPTIONS) {
    // basic CORS response. 200 rather than 204 for back-compat: 204 is only
    // representable from ESPHome 2026.7 onwards (see handle_state_request).
    AsyncWebServerResponse *response = request->beginResponse(200, "text/plain");
    response->addHeader("Access-Control-Allow-Methods", "OPTIONS, POST");
    response->addHeader("Access-Control-Allow-Headers", "*");
    response->addHeader("Access-Control-Max-Age", "86400");
    request->send(response);

  } else if (request->method() == HTTP_POST) {
    // reject if temperature sensor is not reporting valid data
    if (std::isnan(kiln_->current_temperature)) {
      AsyncWebServerResponse *err =
          request->beginResponse(500, "application/json", error_response(SENSOR_NOT_READY_REASON));
      request->send(err);
      return;
    }

    // web_server_idf delivers application/json bodies through handleBody() before
    // calling handleRequest(), so the body is already buffered in body_. It only
    // belongs to this request if it is complete and matches this request's
    // Content-Length: an earlier request that dropped mid-body never reaches
    // handleRequest(), so its partial body can still be sitting in body_.
    bool body_complete = !this->body_.empty() && this->body_.size() == this->body_total_ &&
                         request->contentLength() == this->body_total_;
    if (this->body_too_large_ || !body_complete) {
      AsyncWebServerResponse *err =
          request->beginResponse(500, "application/json", error_response(INVALID_BODY_REASON));
      request->send(err);
      return;
    }
    ESP_LOGD(TAG, "Received body: %s", this->body_.c_str());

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
      AsyncWebServerResponse *err = request->beginResponse(500, "application/json", error_response(*parse_error));
      request->send(err);
      return;
    }

    // request is valid: replace any current progress with the new schedule
    this->reset_progress();
    // set the target temperature to the current temperature for the update loop to start at the right temp
    kiln_->target_temperature = kiln_->current_temperature;
    // the first step ramps from the current temperature (rounded to nearest degree)
    this->runner_.start(std::move(parsed.steps), kiln_->target_temperature);
    this->schedule_name = std::move(parsed.name);

    ESP_LOGI(TAG, "Starting schedule %s, heating kiln", this->schedule_name.c_str());
    auto now = this->time_->now();
    this->started_at_ = now.is_valid() ? now.timestamp : 0;
    this->pending_mode_ = climate::CLIMATE_MODE_HEAT;
    this->pending_mode_countdown_ = 2;
    this->pending_mode_change_ = true;
    AsyncWebServerResponse *response = request->beginResponse(200, "application/json", OK_RESPONSE);
    request->send(response);
  } else {  // unsupported method
    request->send(405, "text/plain", "Method Not Allowed");
  }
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
  if (path == "/schedule") {
    this->handle_schedule_request(request);
    return;
  }
  if (path == "/schedule/cancel") {
    this->handle_cancel_request(request);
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
