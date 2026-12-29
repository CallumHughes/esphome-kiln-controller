// KilnApi's control side: component setup, the 1 s update() loop that runs
// the ScheduleRunner, climate mode changes and get_state(). The JSON itself
// is built in json_contract.cpp.
// The HTTP handlers are in kiln_api_http.cpp.

#include "kiln_api.h"
#include "esphome.h"
#include "json_contract.h"
#include <esp_heap_caps.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <sdkconfig.h>
#include <algorithm>
#include <cmath>

namespace esphome {
namespace kiln_api {

namespace {
uint32_t uptime_seconds() { return esp_timer_get_time() / 1000000; }

ResetReason read_reset_reason() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:
      return ResetReason::POWER_ON;
    case ESP_RST_BROWNOUT:
    case ESP_RST_PWR_GLITCH:
      return ResetReason::BROWNOUT;
    case ESP_RST_PANIC:
    case ESP_RST_CPU_LOCKUP:
      return ResetReason::PANIC;
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:
      return ResetReason::WATCHDOG;
    case ESP_RST_SW:
      return ResetReason::SOFTWARE;
    case ESP_RST_EXT:
      return ResetReason::EXTERNAL;
    default:
      return ResetReason::UNKNOWN;
  }
}
}  // namespace

void KilnApi::setup() {
  // ESPHome's PID climate has just restored the mode and setpoint saved
  // before the reset, or with nothing saved, chosen HEAT. Either could heat
  // with no schedule to advance or stop it. Nothing heats until a firing is
  // started or resumed.
  this->kiln_->target_temperature = 0;
  this->set_kiln_mode(climate::CLIMATE_MODE_OFF);

  temperature_sensor_->add_on_raw_state_callback([this](float value) {
    std::lock_guard<std::mutex> lock(control_mutex_);
    reading_.receive_raw(value, esp_timer_get_time());
  });
  temperature_sensor_->add_on_state_callback([this](float value) {
    std::lock_guard<std::mutex> lock(control_mutex_);
    reading_.publish(value, esp_timer_get_time());
  });

  if (!library_.load())
    ESP_LOGE(TAG, "Schedule library unavailable");

  this->reset_reason_ = read_reset_reason();
  if (!this->firing_store_.load(&summary_)) {
    ESP_LOGE(TAG, "Firing records unavailable: firings will run, but can't be recovered after a reset");
  } else if (auto firing = this->firing_store_.interrupted()) {
    ESP_LOGW(TAG, "Firing %s was interrupted (reset reason: %s). Heater off until it's resumed or discarded",
             firing->snapshot.name.c_str(), reset_reason_name(this->reset_reason_));
  }

  // The heater is already off, so a slow read here only delays booting.
  std::optional<StoredFiring> stored;
  if (auto firing = this->firing_store_.interrupted()) {
    stored = StoredFiring{traced(firing->snapshot), std::nullopt, std::nullopt};
  } else if (summary_) {
    stored = StoredFiring{traced(summary_->snapshot), summary_->end.ended_at, summary_->resumes};
    events_.restored();
  }
#ifdef KILN_API_MEASURE_STATE
  const int64_t load_started = esp_timer_get_time();
#endif
  if (!recorder_.load(stored))
    ESP_LOGE(TAG, "Firing trace storage unavailable: traces are kept in RAM only");
#ifdef KILN_API_MEASURE_STATE
  trace_load_us_ = esp_timer_get_time() - load_started;
#endif
  base_->add_handler(this);
}

void KilnApi::dump_config() {
  ESP_LOGCONFIG(TAG, "Listening on path '/kiln'");
#ifdef KILN_API_MEASURE_STATE
  // here, as setup() runs before any network log client can connect
  ESP_LOGCONFIG(TAG, "Trace: loaded in %.1f ms at boot", trace_load_us_ / 1e3f);
#endif
}

void KilnApi::set_kiln_mode(climate::ClimateMode mode) {
  auto call = kiln_->make_call();
  call.set_mode(mode);
  call.perform();
}

void KilnApi::reset_progress() {
  this->firing_id_ = 0;
  this->firing_checksum_ = 0;
  this->resumes_ = 0;
  this->runner_.reset();
  this->schedule_name = "";
  this->started_at_ = 0;
  this->pending_mode_change_ = false;
  this->pending_mode_countdown_ = 0;
  this->kiln_->target_temperature = 0;
}

FiringEnd KilnApi::finish_progress_(FiringOutcome outcome) {
  FiringEnd end{firing_id_, outcome, now_(), peak_temperature_};
  if (end.id) {
    const float current = kiln_->current_temperature;
    end.peak_temperature = firing_peak(end.peak_temperature, current);
    summary_ = FiringSummary{
        {end.id, static_cast<uint32_t>(started_at_), runner_.start_temperature(), std::move(schedule_name),
         runner_.take_steps(), firing_checksum_},
        end, uptime_seconds()};
  }
  reset_progress();
  return end;
}

void KilnApi::fault_shutdown(const char *reason) {
  std::lock_guard<std::mutex> lock(control_mutex_);
  this->fault_shutdown_(reason);
}

void KilnApi::fault_shutdown_(const char *reason) {
  FiringEnd ended;
  const bool was_running = this->runner_.running();
  if (was_running) {
    ESP_LOGW(TAG, "Fault: %s. Cancelled schedule %s, heater off", reason, this->schedule_name.c_str());
    ended = finish_progress_(FiringOutcome::FAULT);
  } else if (this->pending_mode_change_) {
    // a just-posted schedule's HEAT must not land after the shutdown
    this->pending_mode_change_ = false;
    this->pending_mode_countdown_ = 0;
  }
  const bool was_on = this->kiln_->mode != climate::CLIMATE_MODE_OFF;
  if (was_on) {
    if (!was_running)
      ESP_LOGW(TAG, "Fault: %s. Heater off", reason);
    this->set_kiln_mode(climate::CLIMATE_MODE_OFF);
  }
  if (was_running)
    events_.ended(FiringOutcome::FAULT);
  else if (was_on)
    events_.heater_fault();
  this->end_firing_(ended);
}

std::optional<TracedFiring> KilnApi::interrupted_trace_() const {
  return firing_store_.read_interrupted([](const InterruptedFiring *firing) {
    return firing ? std::optional<TracedFiring>(traced(firing->snapshot)) : std::nullopt;
  });
}

int64_t KilnApi::uptime_() { return esp_timer_get_time() / 1000000; }

float KilnApi::fresh_reading_() const {
  return reading_.remaining_ms(esp_timer_get_time()) ? reading_.temperature : NAN;
}

uint32_t KilnApi::now_() {
  auto now = this->time_->now();
  return now.is_valid() && now.timestamp > 0 ? static_cast<uint32_t>(now.timestamp) : 0;
}

void KilnApi::checkpoint_() {
  const float temperature = this->kiln_->current_temperature;
  const int step = this->runner_.current_step();
  // Nothing to save past the last step, which finishes on the next tick, or
  // without a reading: the failsafe is about to end the firing.
  if (!this->firing_store_.recorded(this->firing_id_) || std::isnan(temperature) || step >= (int) this->runner_.steps().size())
    return;
  this->checkpoint_countdown_ = CHECKPOINT_INTERVAL;
  FiringProgress progress;
  progress.id = this->firing_id_;
  progress.step = step;
  int hold = this->runner_.remaining_hold();
  if (hold < 0)
    hold = this->runner_.resumed_hold();
  progress.phase = hold > 0 ? FiringPhase::HOLD : FiringPhase::RAMP;
  progress.hold_remaining = hold > 0 ? hold : 0;
  progress.target_temperature = this->kiln_->target_temperature;
  progress.temperature = temperature;
  progress.peak_temperature = this->peak_temperature_;
  progress.saved_at = this->now_();
  progress.resumes = this->resumes_;
  if (!this->firing_store_.checkpoint(progress))
    ESP_LOGW(TAG, "Couldn't save firing progress");
}

void KilnApi::end_firing_(const FiringEnd &end) {
  if (end.id)
    recorder_.end(uptime_(), fresh_reading_());
  if (end.id && !firing_store_.end(end.id, end.outcome, end.ended_at, end.peak_temperature))
    ESP_LOGE(TAG, "Couldn't invalidate firing %u. Retry cancel", (unsigned) end.id);
}

json::SerializationBuffer<> KilnApi::get_state() {
  // Read the interrupted firing in place: a copy would allocate its name and
  // steps on every poll while it awaits review.
  return this->firing_store_.read_interrupted([&](const InterruptedFiring *firing) {
    std::optional<RecoveryCheck> check;
    std::optional<RecoveryView> recovery;
    if (firing) {
      check = check_recovery(*firing, this->now_(), this->fresh_reading_(), this->recovery_limits_);
      recovery.emplace(RecoveryView{*firing, *check, this->reset_reason_});
    }
    // A running firing shows the PID's reading: update() ends it once that's too old.
    const uint32_t remaining_ms = reading_.remaining_ms(esp_timer_get_time());
    const float temperature = runner_.running() ? kiln_->current_temperature : fresh_reading_();
    const bool recent = summary_ && summary_->recent(now_(), uptime_seconds());
    return json::build_json([&](JsonObject root) {
      write_state(root, {
                            .id = this->runner_.running() ? this->firing_id_ : 0,
                            .running = this->runner_.running(),
                            .step = this->runner_.current_step(),
                            .started_at = this->started_at_,
                            .start_temperature = this->runner_.start_temperature(),
                            .temperature = temperature,
                            .target_temperature = this->kiln_->target_temperature,
                            .schedule_name = this->schedule_name,
                            .steps = this->runner_.steps(),
                            .recovery = recovery ? &*recovery : nullptr,
                            .last_firing = recent ? &*summary_ : nullptr,
                            .ready_temperature = ready_temperature_,
                            .heater_off = kiln_->mode == climate::CLIMATE_MODE_OFF,
                            .reading_remaining_ms = remaining_ms,
                        });
    });
  });
}

KilnApi::FiringBody KilnApi::build_firing_body_(uint32_t since, Body &body, size_t &size) {
  // Refuse rather than leave other tasks short: a failed `new` anywhere
  // restarts the device, which would stop a firing.
  static constexpr size_t HEAP_TO_LEAVE = 32 * 1024;
  static_assert(SOCKET_SEND_BUFFER <= CONFIG_LWIP_TCP_SND_BUF_DEFAULT,
                "a /kiln/firing page no longer fits the socket's send buffer: lower SOCKET_SEND_BUFFER");
  auto build = [&](const TracedFiring &firing, const std::string &name, const std::vector<ScheduleStep> &steps,
                   int start_temperature, const FiringEnd *end) {
    FiringRecordView record{firing.id,         name, steps, firing.started_at, start_temperature, end,
                            recorder_.trace(firing, since)};
    if (!fit_firing_page(record))
      return FiringBody::TOO_BIG;
    const size_t bound = firing_record_bound(record);
    if (heap_caps_get_free_size(MALLOC_CAP_8BIT) < bound + HEAP_TO_LEAVE)
      return FiringBody::OUT_OF_MEMORY;
    // malloc(): without exceptions, even new (std::nothrow) may abort
    body.reset(static_cast<char *>(std::malloc(bound)));
    if (!body)
      return FiringBody::OUT_OF_MEMORY;
    size = write_firing_record(record, body.get(), bound);
    return size ? FiringBody::OK : FiringBody::OUT_OF_MEMORY;
  };
  if (runner_.running())
    return build({firing_id_, static_cast<uint32_t>(started_at_), firing_checksum_}, schedule_name, runner_.steps(),
                 runner_.start_temperature(), nullptr);
  // read in place, as get_state() does
  return firing_store_.read_interrupted([&](const InterruptedFiring *firing) {
    const bool recent = summary_ && summary_->recent(now_(), uptime_seconds());
    const auto [snapshot, end] = stopped_firing(firing, recent ? &*summary_ : nullptr);
    if (!snapshot)
      return FiringBody::NONE;
    return build(traced(*snapshot), snapshot->name, snapshot->steps, snapshot->start_temperature, end);
  });
}

// Called every second: the control loop, then the recorder, which can't
// change what the loop did, then the events, once the mutex is free.
void KilnApi::update() {
  std::unique_lock<std::mutex> lock(control_mutex_);
  // A sensor that stops responding may publish nothing at all, not even NaN.
  // The PID then keeps its last reading and output, so the heater would stay on.
  if ((this->runner_.running() || this->kiln_->mode != climate::CLIMATE_MODE_OFF) &&
      reading_.lost(esp_timer_get_time()))
    this->fault_shutdown_("no temperature reading for 30 s");
  this->control_();
  events_.check_ready(!runner_.running() && !firing_store_.has_interrupted() && kiln_->mode == climate::CLIMATE_MODE_OFF,
                      summary_ && summary_->recent(now_(), uptime_seconds()), fresh_reading_(), ready_temperature_);
#ifdef KILN_API_MEASURE_STATE
  const int64_t started = esp_timer_get_time();
  const bool used_flash = recorder_.service(uptime_(), now_(), fresh_reading_());
  this->record_trace_service_(esp_timer_get_time() - started, used_flash);
#else
  recorder_.service(uptime_(), now_(), fresh_reading_());
#endif
#ifdef USE_EVENT
  const auto batch = events_.take();
  lock.unlock();
  this->send_events_(batch);
#endif
}

#ifdef USE_EVENT
void KilnApi::send_events_(const FiringEvents::Batch &batch) {
  if (firing_event_ == nullptr)
    return;
  for (const FiringEvent event : batch)
    firing_event_->trigger(firing_event_name(event));
}
#endif

#ifdef KILN_API_MEASURE_STATE
void KilnApi::record_trace_service_(int64_t service_us, bool used_flash) {
  static constexpr int64_t WINDOW_US = 60 * 1000 * 1000;
  auto &s = this->trace_stats_;
  const int64_t now = esp_timer_get_time();
  if (used_flash) {
    if (s.operations == 0)
      s.window_start = now;
    s.operations++;
    s.total += service_us;
    s.max = std::max(s.max, service_us);
    trace_flash_max_ = std::max(trace_flash_max_, service_us);
  }
  if (s.operations == 0 || now - s.window_start < WINDOW_US)
    return;
  ESP_LOGD(TAG, "Trace: %u flash operations, avg %.2f max %.2f ms, slowest since boot %.2f ms",
           (unsigned) s.operations, s.total / 1e3f / s.operations, s.max / 1e3f, trace_flash_max_ / 1e3f);
  s = TraceFlashStats{};
}
#endif

void KilnApi::control_() {
  // The heater stays off while an interrupted firing awaits review, even if
  // Home Assistant asks for HEAT.
  if (this->firing_store_.has_pending_end() || this->firing_store_.has_interrupted()) {
    if (this->kiln_->mode != climate::CLIMATE_MODE_OFF) {
      ESP_LOGW(TAG, "Heater kept off: firing end or recovery pending");
      this->set_kiln_mode(climate::CLIMATE_MODE_OFF);
    }
    return;
  }
  const float current = kiln_->current_temperature;
  if (runner_.running())
    peak_temperature_ = firing_peak(peak_temperature_, current);
  if (this->pending_mode_change_) {
    if (this->pending_mode_countdown_ > 0) {
      this->pending_mode_countdown_--;
      return;
    }
    this->pending_mode_change_ = false;
    // The PID adds up its error while OFF too, against a setpoint of 0, so its
    // integral sits at its lower limit and would hold back the heat at first.
    // A started or resumed firing begins without it.
    if (this->pending_mode_ == climate::CLIMATE_MODE_HEAT)
      this->kiln_->reset_integral_term();
    this->set_kiln_mode(this->pending_mode_);
    return;
  }
  if (!this->runner_.running()) {
    return;
  }

  const int step = this->runner_.current_step();
  const int steps = this->runner_.steps().size();
  float target = kiln_->target_temperature;
  const ScheduleRunner::Event event = this->runner_.tick(current, target);

  // shutdown kiln when last step done
  if (event == ScheduleRunner::Event::FINISHED) {
    ESP_LOGI(TAG, "Schedule %s finished at %.1f °C, heater off", this->schedule_name.c_str(), current);
    const auto ended = finish_progress_(FiringOutcome::COMPLETED);
    this->set_kiln_mode(climate::CLIMATE_MODE_OFF);
    events_.ended(FiringOutcome::COMPLETED);
    this->end_firing_(ended);
    return;
  }

  if (event == ScheduleRunner::Event::HOLD_STARTED) {
    events_.hold_started();
    // the tick that starts a hold also counts its first second
    const int hold = this->runner_.remaining_hold() + 1;
    ESP_LOGI(TAG, "Step %d/%d reached %.1f °C, holding for %dh %dm %ds", step + 1, steps, current, hold / 3600,
             (hold % 3600) / 60, hold % 60);
  } else if (event == ScheduleRunner::Event::STEP_ADVANCED && this->runner_.current_step() < steps) {
    // the last step is left to FINISHED, on the next tick
    ESP_LOGI(TAG, "Step %d/%d done at %.1f °C", step + 1, steps, current);
  }

  if (target != kiln_->target_temperature)
    kiln_->target_temperature = target;

  if (event != ScheduleRunner::Event::NONE || --this->checkpoint_countdown_ <= 0)
    this->checkpoint_();
}

}  // namespace kiln_api
}  // namespace esphome
