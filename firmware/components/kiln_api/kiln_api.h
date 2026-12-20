#pragma once

#include <mutex>
// KILN_API_MEASURE_STATE comes from here: every file that includes this one
// must see the same members
#include "esphome/core/defines.h"
#include "esphome/core/component.h"
#include "esphome/core/automation.h"
#include "esphome/components/json/json_util.h"
#include "esphome/components/web_server_base/web_server_base.h"
#include "esphome/components/pid/pid_climate.h"
#include "esphome/components/time/real_time_clock.h"
#include "firing_recovery.h"
#include "firing_store.h"
#include "record_nvs.h"
#include "schedule_library.h"
#include "temperature_reading.h"

namespace esphome {
namespace kiln_api {

// log tag, shared by kiln_api.cpp and kiln_api_http.cpp
static const char *const TAG = "kiln_api_0.2.2";

class RequestHandler;

// https://github.com/esphome/esphome/blob/release/esphome/components/web_server_base/web_server_base.h
class KilnApi : public PollingComponent, public AsyncWebHandler {
 public:
  KilnApi(web_server_base::WebServerBase *base, pid::PIDClimate *kiln, time::RealTimeClock *time,
          sensor::Sensor *temperature_sensor)
      : PollingComponent(1000), base_(base), kiln_(kiln), time_(time), temperature_sensor_(temperature_sensor) {}

  void setup() override;
  void update() override;
  void dump_config() override;
  // Straight after the PID climate (DATA), so setup() can switch off the mode
  // it restores before any loop runs, and before WiFi holds up setup.
  float get_setup_priority() const override { return setup_priority::DATA - 1.0f; }

  void set_ready_temperature(int value) { ready_temperature_ = value; }

  void set_recovery_limits(uint32_t max_outage, float max_temperature_drop, float max_temperature_rise,
                           uint8_t max_resumes) {
    recovery_limits_ = {max_outage, max_temperature_drop, max_temperature_rise, max_resumes};
  }

  void set_request_handler(RequestHandler *handler) { handler_ = handler; };
  bool canHandle(AsyncWebServerRequest *request) const override;
  void handleRequest(AsyncWebServerRequest *request) override;
  void handleBody(AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) override;
  bool isRequestHandlerTrivial() const override;

  // handle /schedule request
  void handle_schedule_request(AsyncWebServerRequest *request);

  // handle /schedule/cancel request
  void handle_cancel_request(AsyncWebServerRequest *request);

  // handle /recovery/resume request
  void handle_resume_request(AsyncWebServerRequest *request);

  // handle /state request (replaces SSE - clients poll this)
  void handle_state_request(AsyncWebServerRequest *request);

  // safety stop from the main loop (e.g. a YAML failsafe lambda): end any
  // running schedule and switch the heater off now, not through pending_mode_
  void fault_shutdown(const char *reason);

 protected:
  // Hold across runner and store transitions, including shutdown through
  // end persistence. Always acquire before the store lock. Never send HTTP
  // responses while holding it.
  std::mutex control_mutex_;

  // Called with control_mutex_ held. Send the buffer itself, as
  // handle_state_request() does: converting it to std::string copies it.
  json::SerializationBuffer<> get_state();

  // reset kiln to ready state
  void reset_progress();
  FiringEnd finish_progress_(FiringOutcome outcome);
  std::optional<FiringSummary> summary_;
  int ready_temperature_ = 50;
  TemperatureReading reading_;

  // set PID climate mode
  void set_kiln_mode(climate::ClimateMode mode);

  // route a request to the matching /kiln endpoint handler
  void dispatch_request_(AsyncWebServerRequest *request);
  // unix seconds, or 0 while the clock isn't synced
  uint32_t now_();
  // save the running firing's progress (see "Firing recovery" in README.md)
  void checkpoint_();
  // record that firing `id` stopped, after the heater has been told to stop
  static constexpr int CHECKPOINT_INTERVAL = 60;
  void end_firing_(const FiringEnd &end);
  // whether the request's buffered body is complete and belongs to it
  bool body_complete_(AsyncWebServerRequest *request) const;

  web_server_base::WebServerBase *base_;
  pid::PIDClimate *kiln_;
  time::RealTimeClock *time_;
  sensor::Sensor *temperature_sensor_;
  RequestHandler *handler_;

  RecordNvs storage_{"kiln_library", true, TOMBSTONE_BYTES};
  ScheduleLibrary library_{storage_};
  // Firing records are a fixed set of keys, overwritten in place, so they
  // never grow into the space reserved for other NVS users.
  RecordNvs firing_storage_{"kiln_firing", false};
  FiringStore firing_store_{firing_storage_};
  RecoveryLimits recovery_limits_;
  ResetReason reset_reason_ = ResetReason::UNKNOWN;
  // the running firing's id from firing_store_, 0 when idle. Set even when
  // the firing couldn't be recorded (see FiringStore::recorded()).
  uint32_t firing_id_ = 0;
  // times the running firing has been resumed
  uint8_t resumes_ = 0;
  // highest reading while firing
  float peak_temperature_ = 0;
  // update() ticks until the next periodic checkpoint
  int checkpoint_countdown_ = 0;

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
  // pending mode change to be applied on the main loop task
  bool pending_mode_change_ = false;
  climate::ClimateMode pending_mode_ = climate::CLIMATE_MODE_OFF;
  // countdown in update() cycles before applying pending mode change — gives HTTP response time to flush
  int pending_mode_countdown_ = 0;

#ifdef KILN_API_MEASURE_STATE
  // Device measurement of GET /kiln/state (#104), compiled in only with
  // `measure_state_requests: true`. Times are in microseconds.
  struct StateRequestStats {
    uint32_t requests = 0;
    int64_t build_total = 0;
    int64_t build_max = 0;
    int64_t send_total = 0;
    int64_t send_max = 0;
    size_t body_max = 0;
    // lowest free heap seen while a state body was allocated
    size_t free_min = SIZE_MAX;
    int64_t window_start = 0;
  };
  std::mutex state_stats_mutex_;
  StateRequestStats state_stats_;
  // add one request, and log and reset the window once it spans 60 s
  void record_state_request_(int64_t build_us, int64_t send_us, size_t body_size, size_t free_heap);
#endif
};

class RequestHandler : public Trigger<AsyncWebServerRequest &, AsyncResponseStream &> {
 public:
  explicit RequestHandler(KilnApi *parent);
};

}  // namespace kiln_api
}  // namespace esphome
