// KilnApi's control side: component setup, the 1 s update() loop that runs
// the ScheduleRunner, climate mode changes and get_state(). The JSON itself
// is built in json_contract.cpp.
// The HTTP handlers are in kiln_api_http.cpp.

#include "kiln_api.h"
#include "esphome.h"
#include "json_contract.h"
#include <esp_system.h>
#include <esp_timer.h>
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

  temperature_sensor_->add_on_state_callback([this](float value) {
    std::lock_guard<std::mutex> lock(control_mutex_);
    reading_ = {value, esp_timer_get_time()};
  });

  this->time_->add_on_time_sync_callback([this]() {
    ESP_LOGI(TAG, "Clock synchronized via NTP");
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
  base_->add_handler(this);
}

void KilnApi::dump_config() {
  ESP_LOGCONFIG(TAG, "Listening on path '/kiln'");
}

void KilnApi::set_kiln_mode(climate::ClimateMode mode) {
  auto call = kiln_->make_call();
  call.set_mode(mode);
  call.perform();
}

void KilnApi::reset_progress() {
  this->firing_id_ = 0;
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
         runner_.take_steps()},
        end, uptime_seconds()};
  }
  reset_progress();
  return end;
}

void KilnApi::fault_shutdown(const char *reason) {
  std::lock_guard<std::mutex> lock(control_mutex_);
  FiringEnd ended;
  if (this->runner_.running()) {
    ESP_LOGW(TAG, "Fault: %s. Cancelled schedule %s, shutdown kiln", reason, this->schedule_name.c_str());
    ended = finish_progress_(FiringOutcome::FAULT);
  } else if (this->pending_mode_change_) {
    // a just-posted schedule's HEAT must not land after the shutdown
    this->pending_mode_change_ = false;
    this->pending_mode_countdown_ = 0;
  }
  if (this->kiln_->mode != climate::CLIMATE_MODE_OFF) {
    ESP_LOGW(TAG, "Fault: %s. Heater off", reason);
    this->set_kiln_mode(climate::CLIMATE_MODE_OFF);
  }
  this->end_firing_(ended);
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
      check = check_recovery(*firing, this->now_(), this->kiln_->current_temperature, this->recovery_limits_);
      recovery.emplace(RecoveryView{*firing, *check, this->reset_reason_});
    }
    // Apply the publication timeout only to the idle display and opening advisory.
    const uint32_t remaining_ms = reading_.remaining_ms(esp_timer_get_time());
    const float temperature = runner_.running() || firing ? kiln_->current_temperature
                                                         : (remaining_ms ? reading_.temperature : NAN);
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

// controlloop, called every second
void KilnApi::update() {
  std::lock_guard<std::mutex> lock(control_mutex_);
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
    ESP_LOGI(TAG, "Applying pending mode change: mode=%d", (int)this->pending_mode_);
    this->pending_mode_change_ = false;
    this->set_kiln_mode(this->pending_mode_);
    return;
  }
  if (!this->runner_.running()) {
    return;
  }

  const int step = this->runner_.current_step();
  float target = kiln_->target_temperature;
  const ScheduleRunner::Event event = this->runner_.tick(current, target);

  // shutdown kiln when last step done
  if (event == ScheduleRunner::Event::FINISHED) {
    ESP_LOGI(TAG, "Shutdown kiln: current_step=%d schedule_size=%d", step, (int) this->runner_.steps().size());
    const auto ended = finish_progress_(FiringOutcome::COMPLETED);
    this->set_kiln_mode(climate::CLIMATE_MODE_OFF);
    this->end_firing_(ended);
    return;
  }

  switch (event) {
    case ScheduleRunner::Event::HOLD_STARTED: {
      // the tick that starts a hold also counts its first second
      int hold = this->runner_.remaining_hold() + 1;
      ESP_LOGI(TAG, "Target reached: step=%d current_temp=%.2f", step, current);
      ESP_LOGI(TAG, "Hold started, duration: %ih %im %is", hold / 3600, (hold % 3600) / 60, hold % 60);
      break;
    }
    case ScheduleRunner::Event::STEP_ADVANCED:
      if (this->runner_.current_step() >= (int) this->runner_.steps().size()) {
        ESP_LOGI(TAG, "Step %d done, schedule complete", step);
      } else {
        ESP_LOGI(TAG, "Step %d done, moving to step %d", step, this->runner_.current_step());
      }
      break;
    default:
      if (this->runner_.remaining_hold() > 0) {
        int hold = this->runner_.remaining_hold();
        ESP_LOGD(TAG, "Hold time remaining: %ih %im %is", hold / 3600, (hold % 3600) / 60, hold % 60);
      }
      break;
  }

  if (target != kiln_->target_temperature) {
    ESP_LOGD(TAG, "Ramp: step=%d new_target=%.2f current=%.2f", step, target, current);
    kiln_->target_temperature = target;
  }

  if (event != ScheduleRunner::Event::NONE || --this->checkpoint_countdown_ <= 0)
    this->checkpoint_();
}

}  // namespace kiln_api
}  // namespace esphome
