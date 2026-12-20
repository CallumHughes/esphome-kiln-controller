#include "schedule_runner.h"

#include <cmath>
#include <utility>

namespace esphome {
namespace kiln_api {

const char *const ScheduleRunner::EMPTY_SCHEDULE_REASON = "schedule must not be empty";

std::optional<std::string> ScheduleRunner::validate_step(int ramp, int target, int hold) {
  if (ramp < MIN_RAMP || ramp > MAX_RAMP) {
    return "ramp must be between 1 and 9999 (deg/h)";
  }
  if (target < MIN_TARGET || target > MAX_TARGET) {
    return "target temperature must be between 1 and 1400";
  }
  if (hold < MIN_HOLD || hold > MAX_HOLD) {
    return "hold must be between 0 and 43200 minutes";
  }
  return std::nullopt;
}

std::optional<std::string> ScheduleRunner::validate(const std::vector<ScheduleStep> &steps) {
  if (steps.empty()) {
    return EMPTY_SCHEDULE_REASON;
  }
  for (const ScheduleStep &step : steps) {
    if (auto reason = validate_step(step[0], step[1], step[2])) {
      return reason;
    }
  }
  return std::nullopt;
}

void ScheduleRunner::start(std::vector<ScheduleStep> steps, float current_temp) {
  this->reset();
  this->start_temperature_ = static_cast<int>(lroundf(current_temp));
  this->steps_ = std::move(steps);
}

void ScheduleRunner::resume(std::vector<ScheduleStep> steps, int start_temperature, int step, int hold_left) {
  this->reset();
  this->start_temperature_ = start_temperature;
  this->steps_ = std::move(steps);
  this->current_step_ = step;
  this->resumed_hold_ = hold_left > 0 ? hold_left : -1;
}

void ScheduleRunner::reset() {
  this->steps_.clear();
  this->current_step_ = 0;
  this->remaining_hold_ = -1;
  this->return_heating_.reset();
  this->resumed_hold_ = -1;
}

// Note what it does, as the tests pin it:
// - The tick that reaches a target (starting a hold or, with no hold, moving
//   on) writes the step target, so a hold runs at exactly the step target and
//   the next step ramps on from it. Hold ticks leave the target alone.
// - A hold of N minutes lasts exactly N * 60 ticks, counting the tick it starts.
ScheduleRunner::Event ScheduleRunner::tick(float current_temp, float &target_temp) {
  if (this->steps_.empty()) {
    return Event::NONE;
  }

  // all steps done
  if (this->current_step_ >= (int) this->steps_.size()) {
    return Event::FINISHED;
  }

  int ramp = this->steps_[current_step_][0];
  int target = this->steps_[current_step_][1];
  int hold = this->steps_[current_step_][2];
  // divide 3600 to make ramp per second 1s
  float ramp_calculated = (float) ramp / (float) 3600;
  // derive ramp start from schedule data (step 0 uses start temp, others use previous step target)
  float ramp_start =
      (current_step_ == 0) ? (float) this->start_temperature_ : (float) this->steps_[current_step_ - 1][1];
  bool heating_step = target >= ramp_start;
  if (this->resumed_hold_ > 0) {
    // The initial setpoint is the reading at resume. Keep that direction
    // even once the setpoint reaches the target ahead of the kiln.
    if (!this->return_heating_.has_value())
      this->return_heating_ = target >= target_temp;
    heating_step = *this->return_heating_;
  }

  // if cooling cycle, negate ramp_calculated
  if (!heating_step) {
    ramp_calculated = -ramp_calculated;
  }

  // calculate new target temperature
  float new_target = target_temp + ramp_calculated;
  // when overshoot, just set target
  if ((heating_step && new_target >= target) || (!heating_step && new_target <= target)) {
    new_target = target;
  }

  Event event = Event::NONE;

  // check if target from step reached
  if (this->remaining_hold_ < 0 &&
      (
          // heating step, target must equal new_target to make sure the time is long enough
          // otherwise might exit early when target target temperature is reached prematurely
          (heating_step && current_temp >= target && target == new_target) ||
          // cooling step
          (!heating_step && current_temp <= target && target == new_target))) {
    // new_target is clamped to the step target here. Write it before returning,
    // or a fast ramp would hold (or carry on) up to one tick's ramp short.
    target_temp = new_target;
    if (hold > 0) {
      // set seconds to hold (hold is validated <= 43200 minutes, so hold * 60 <= 2592000, safe for int),
      // or what was left of it when a resumed firing was interrupted
      this->remaining_hold_ = this->resumed_hold_ > 0 ? this->resumed_hold_ : hold * 60;
      this->resumed_hold_ = -1;
      event = Event::HOLD_STARTED;
    } else {
      // move to next step, no hold
      this->current_step_++;
      return Event::STEP_ADVANCED;
    }
  }

  // prepare when hold is at last iteration, next iteration will use new schedule
  if (this->remaining_hold_ == 1) {
    this->remaining_hold_ = -1;
    this->current_step_++;
    return Event::STEP_ADVANCED;
  } else if (this->remaining_hold_ > 1) {
    // just keep the hold going
    this->remaining_hold_--;
    return event;
  }

  if (new_target != target_temp) {
    target_temp = new_target;
  }
  return event;
}

}  // namespace kiln_api
}  // namespace esphome
