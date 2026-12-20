// KilnApi's control side: component setup, the 1 s update() loop that runs
// the ScheduleRunner, climate mode changes and get_state(). The JSON itself
// is built in json_contract.cpp.
// The HTTP handlers are in kiln_api_http.cpp.

#include "kiln_api.h"
#include "esphome.h"
#include "json_contract.h"

namespace esphome {
namespace kiln_api {

void KilnApi::setup() {
  this->time_->add_on_time_sync_callback([this]() {
    ESP_LOGI(TAG, "Clock synchronized via NTP");
  });

  if (!library_.load())
    ESP_LOGE(TAG, "Schedule library unavailable");
  base_->add_handler(this);
}

void KilnApi::dump_config() {
  ESP_LOGCONFIG(TAG, "Listening on path '/kiln'");
  storage_.log_stats();
}

void KilnApi::set_kiln_mode(climate::ClimateMode mode) {
  auto call = kiln_->make_call();
  call.set_mode(mode);
  call.perform();
}

void KilnApi::reset_progress() {
  this->runner_.reset();
  this->schedule_name = "";
  this->started_at_ = 0;
  this->pending_mode_change_ = false;
  this->pending_mode_countdown_ = 0;
  this->kiln_->target_temperature = 0;
  this->state_etag_++;
}

void KilnApi::fault_shutdown(const char *reason) {
  if (this->runner_.running()) {
    ESP_LOGW(TAG, "Fault: %s. Cancelled schedule %s, shutdown kiln", reason, this->schedule_name.c_str());
    this->reset_progress();
  } else if (this->pending_mode_change_) {
    // a just-posted schedule's HEAT must not land after the shutdown
    this->pending_mode_change_ = false;
    this->pending_mode_countdown_ = 0;
    this->state_etag_++;
  }
  if (this->kiln_->mode != climate::CLIMATE_MODE_OFF) {
    ESP_LOGW(TAG, "Fault: %s. Heater off", reason);
    this->set_kiln_mode(climate::CLIMATE_MODE_OFF);
  }
}

std::string KilnApi::get_state() {
  return json::build_json([this](JsonObject root) {
    write_state(root, {
                          .running = this->runner_.running(),
                          .step = this->runner_.current_step(),
                          .started_at = this->started_at_,
                          .start_temperature = this->runner_.start_temperature(),
                          .temperature = this->kiln_->current_temperature,
                          .target_temperature = this->kiln_->target_temperature,
                          .schedule_name = this->schedule_name,
                          .steps = this->runner_.steps(),
                      });
  });
}

// controlloop, called every second
void KilnApi::update() {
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
  const float current = kiln_->current_temperature;
  float target = kiln_->target_temperature;
  const ScheduleRunner::Event event = this->runner_.tick(current, target);

  // shutdown kiln when last step done
  if (event == ScheduleRunner::Event::FINISHED) {
    ESP_LOGI(TAG, "Shutdown kiln: current_step=%d schedule_size=%d", step, (int) this->runner_.steps().size());
    this->reset_progress();
    this->set_kiln_mode(climate::CLIMATE_MODE_OFF);
    return;
  }

  // invalidate ETag (temperature changes each second)
  this->state_etag_++;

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
}

}  // namespace kiln_api
}  // namespace esphome
