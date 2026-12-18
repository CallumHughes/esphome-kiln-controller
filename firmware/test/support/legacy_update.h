#pragma once

// The schedule half of KilnApi::update() and its request validation as they
// were before ScheduleRunner (kiln_api.cpp at 5ded3f2), copied with the
// ESPHome types swapped for a plain struct and logging removed. The
// equivalence tests drive this and ScheduleRunner side by side.
//
// It is the reference for the refactor, not a spec: when the firing behaviour
// changes on purpose, delete this file and the equivalence tests with it.

#include <array>
#include <cmath>
#include <string>
#include <vector>

namespace legacy {

struct Kiln {
  float current_temperature = 20.0f;
  float target_temperature = 0.0f;
};

struct LegacyKilnApi {
  Kiln kiln;
  Kiln *kiln_ = &kiln;
  int schedule_start_temperature = 0;
  std::vector<std::array<int, 3>> schedule;
  int current_step = 0;
  int remaining_hold = -1;
  // set where update() called reset_progress() and set_kiln_mode(OFF)
  bool shut_down = false;

  void reset_progress() {
    this->schedule.clear();
    this->current_step = 0;
    this->remaining_hold = -1;
    this->kiln_->target_temperature = 0;
  }

  // the success path of handle_schedule_request()
  void start(std::vector<std::array<int, 3>> steps) {
    this->reset_progress();
    kiln_->target_temperature = kiln_->current_temperature;
    this->schedule_start_temperature = static_cast<int>(lroundf(kiln_->target_temperature));
    this->schedule = std::move(steps);
  }

  // update(), minus the pending-mode countdown at its top
  void update() {
    if (this->schedule.empty()) {
      return;
    }
    if (this->current_step >= (int) this->schedule.size()) {
      this->reset_progress();
      this->shut_down = true;
      return;
    }
    int ramp = this->schedule[current_step][0];
    int target = this->schedule[current_step][1];
    int hold = this->schedule[current_step][2];
    float ramp_calculated = (float) ramp / (float) 3600;
    float ramp_start =
        (current_step == 0) ? (float) this->schedule_start_temperature : (float) this->schedule[current_step - 1][1];
    bool heating_step = target >= ramp_start;
    if (!heating_step) {
      ramp_calculated = -ramp_calculated;
    }
    float new_target = kiln_->target_temperature + ramp_calculated;
    if ((heating_step && new_target >= target) || (!heating_step && new_target <= target)) {
      new_target = target;
    }
    if (this->remaining_hold < 0 &&
        ((heating_step && kiln_->current_temperature >= target && target == new_target) ||
         (!heating_step && kiln_->current_temperature <= target && target == new_target))) {
      if (hold > 0) {
        this->remaining_hold = hold * 60;
      } else {
        current_step++;
        return;
      }
    }
    if (this->remaining_hold == 1) {
      this->remaining_hold = -1;
      this->current_step++;
      return;
    } else if (this->remaining_hold > 1) {
      this->remaining_hold--;
      return;
    }
    if (new_target != kiln_->target_temperature) {
      kiln_->target_temperature = new_target;
    }
  }
};

// the per-request checks from handle_schedule_request(), over already-parsed
// steps; returns "" when the steps are accepted
inline std::string validate(const std::vector<std::array<int, 3>> &steps) {
  if (steps.size() == 0) {
    return "schedule must not be empty";
  }
  for (const auto &s : steps) {
    int ramp_val = s[0];
    int target_val = s[1];
    int hold_val = s[2];
    if (ramp_val <= 0 || ramp_val > 9999) {
      return "ramp must be between 1 and 9999 (deg/h)";
    }
    if (target_val <= 0 || target_val > 1400) {
      return "target temperature must be between 1 and 1400";
    }
    if (hold_val < 0 || hold_val > 43200) {
      return "hold must be between 0 and 43200 minutes";
    }
  }
  return "";
}

}  // namespace legacy
