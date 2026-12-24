#pragma once

#include <cstdlib>
#include <memory>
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
#ifdef USE_EVENT
#include "esphome/components/event/event.h"
#endif
#include "firing_events.h"
#include "firing_recorder.h"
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

  void set_ready_temperature(int value) {
    ready_temperature_ = value;
    recorder_.set_ready_temperature(value);
  }

  void set_recovery_limits(uint32_t max_outage, float max_temperature_drop, float max_temperature_rise,
                           uint8_t max_resumes) {
    recovery_limits_ = {max_outage, max_temperature_drop, max_temperature_rise, max_resumes};
  }

#ifdef USE_EVENT
  void set_firing_event(event::Event *event) { firing_event_ = event; }
#endif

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

  // handle /firing request
  void handle_firing_request(AsyncWebServerRequest *request);

  // safety stop from the main loop (e.g. a YAML failsafe lambda): end any
  // running schedule and switch the heater off now, not through pending_mode_
  void fault_shutdown(const char *reason);

 protected:
  // fault_shutdown() with control_mutex_ already held
  void fault_shutdown_(const char *reason);

  // Hold across runner and store transitions, including shutdown through
  // end persistence. Always acquire before the store lock. Never send HTTP
  // responses while holding it.
  std::mutex control_mutex_;

  // The control work of update(), with control_mutex_ held. It returns early
  // in most states; update() runs the recorder after it whichever way it went.
  void control_();

#ifdef USE_EVENT
  // Trigger the recorded events. Main loop only, and without control_mutex_:
  // an on_event automation may call fault_shutdown().
  void send_events_(const FiringEvents::Batch &batch);
  event::Event *firing_event_{nullptr};
#endif
  // Record with control_mutex_ held, from any task. update() sends them.
  FiringEvents events_;

  // seconds since boot
  static int64_t uptime_();
  // the sensor's reading, or NaN without a recent one. Needs control_mutex_.
  float fresh_reading_() const;

  // The firing GET /kiln/firing serves, less its first `since` samples, as
  // a page of JSON in one malloc()ed block. `body` is null unless OK.
  // TOO_BIG: the schedule leaves too little room (see fit_firing_page()).
  enum class FiringBody { OK, NONE, TOO_BIG, OUT_OF_MEMORY };
  struct Free {
    void operator()(void *block) const { std::free(block); }
  };
  using Body = std::unique_ptr<char, Free>;
  FiringBody build_firing_body_(uint32_t since, Body &body, size_t &size);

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
  // the interrupted firing's trace, if there is one awaiting review
  std::optional<TracedFiring> interrupted_trace_() const;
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
  // The measured trace (#105). `reserve` keeps it from taking the space the
  // firing records and other NVS users need. Use it only with control_mutex_
  // held: update() and the HTTP task both do.
  RecordNvs trace_storage_{"kiln_trace", true};
  FiringRecorder recorder_{trace_storage_, [](const char *message) { ESP_LOGW(TAG, "%s", message); }};
  RecoveryLimits recovery_limits_;
  ResetReason reset_reason_ = ResetReason::UNKNOWN;
  // the running firing's id from firing_store_, 0 when idle. Set even when
  // the firing couldn't be recorded (see FiringStore::recorded()).
  uint32_t firing_id_ = 0;
  // the running firing's FiringSnapshot::checksum
  uint32_t firing_checksum_ = 0;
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

  // The trace's flash work (#105), logged and reset once a minute if there
  // was any. Used only by update().
  struct TraceFlashStats {
    uint32_t operations = 0;
    int64_t total = 0;
    int64_t max = 0;
    int64_t window_start = 0;
  };
  TraceFlashStats trace_stats_;
  // slowest since boot
  int64_t trace_flash_max_ = 0;
  int64_t trace_load_us_ = 0;
  // add one service() call, and log the window once it spans 60 s
  void record_trace_service_(int64_t service_us, bool used_flash);
#endif
};

class RequestHandler : public Trigger<AsyncWebServerRequest &, AsyncResponseStream &> {
 public:
  explicit RequestHandler(KilnApi *parent);
};

}  // namespace kiln_api
}  // namespace esphome
