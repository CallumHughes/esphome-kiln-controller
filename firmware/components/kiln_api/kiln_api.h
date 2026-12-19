#pragma once

#include "esphome/core/component.h"
#include "esphome/core/automation.h"
#include "esphome/components/web_server_base/web_server_base.h"
#include "esphome/components/pid/pid_climate.h"
#include "esphome/components/time/real_time_clock.h"
#include "library_nvs.h"

namespace esphome {
namespace kiln_api {

// log tag, shared by kiln_api.cpp and kiln_api_http.cpp
static const char *const TAG = "kiln_api_0.2.2";

class RequestHandler;

// https://github.com/esphome/esphome/blob/release/esphome/components/web_server_base/web_server_base.h
class KilnApi : public PollingComponent, public AsyncWebHandler {
 public:
  KilnApi(web_server_base::WebServerBase *base, pid::PIDClimate *kiln, time::RealTimeClock *time) : PollingComponent(1000), base_(base), kiln_(kiln), time_(time) {}

  void setup() override;
  void update() override;
  void dump_config() override;

  void set_request_handler(RequestHandler *handler) { handler_ = handler; };
  bool canHandle(AsyncWebServerRequest *request) const override;
  void handleRequest(AsyncWebServerRequest *request) override;
  void handleBody(AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) override;
  bool isRequestHandlerTrivial() const override;

  // handle /schedule request
  void handle_schedule_request(AsyncWebServerRequest *request);

  // handle /schedule/cancel request
  void handle_cancel_request(AsyncWebServerRequest *request);

  // handle /state request (replaces SSE - clients poll this)
  void handle_state_request(AsyncWebServerRequest *request);

  // return json to sent as event
  std::string get_state();

  // reset kiln to ready state
  void reset_progress();

  // safety stop from the main loop (e.g. a YAML failsafe lambda): end any
  // running schedule and switch the heater off now, not through pending_mode_
  void fault_shutdown(const char *reason);

  // set PID climate mode
  void set_kiln_mode(climate::ClimateMode mode);

 protected:
  // route a request to the matching /kiln endpoint handler
  void dispatch_request_(AsyncWebServerRequest *request);

  web_server_base::WebServerBase *base_;
  pid::PIDClimate *kiln_;
  time::RealTimeClock *time_;
  RequestHandler *handler_;

  LibraryNvs storage_;
  ScheduleLibrary library_{storage_};

  // request body, delivered through handleBody() before handleRequest()
  std::string body_;
  bool body_too_large_ = false;
  // length the body declared when it started; body_ is only usable once it
  // holds exactly this many bytes and the request reports the same length
  size_t body_total_ = 0;

  // unix epoch timestamp of schedule start (0 = not running or NTP not synced)
  time_t started_at_ = 0;
  // schedule name
  std::string schedule_name = "";
  // the schedule's steps, current step, hold and start temperature
  ScheduleRunner runner_;
  // monotonic counter incremented on every state change, used for ETag generation
  uint32_t state_etag_ = 0;
  // pending mode change to be applied on the main loop task
  bool pending_mode_change_ = false;
  climate::ClimateMode pending_mode_ = climate::CLIMATE_MODE_OFF;
  // countdown in update() cycles before applying pending mode change — gives HTTP response time to flush
  int pending_mode_countdown_ = 0;
};

class RequestHandler : public Trigger<AsyncWebServerRequest &, AsyncResponseStream &> {
 public:
  explicit RequestHandler(KilnApi *parent);
};

}  // namespace kiln_api
}  // namespace esphome
