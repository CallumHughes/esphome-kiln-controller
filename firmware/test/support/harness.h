#pragma once

// Test helpers: a stand-in for the parts of KilnApi that wrap ScheduleRunner,
// and a first-order thermal model of the kiln.

#include <algorithm>
#include <vector>

#include "schedule_runner.h"

namespace test {

using esphome::kiln_api::ScheduleRunner;
using esphome::kiln_api::ScheduleStep;
using Event = ScheduleRunner::Event;

// What KilnApi::handle_schedule_request() and update() do around the runner,
// with the climate reduced to two floats. Keep it in step with kiln_api.cpp
// and kiln_api_http.cpp.
struct Kiln {
  ScheduleRunner runner;
  float current_temperature = 20.0f;
  float target_temperature = 0.0f;
  // set where update() turns the kiln off
  bool shut_down = false;

  void reset_progress() {
    runner.reset();
    target_temperature = 0;
  }

  void start(std::vector<ScheduleStep> steps) {
    reset_progress();
    target_temperature = current_temperature;
    runner.start(std::move(steps), target_temperature);
  }

  // KilnApi::handle_resume_request() once the firing may resume: carry on
  // from what checkpoint_() saved, ramping from where the kiln is now
  void resume(std::vector<ScheduleStep> steps, int start_temperature, int step, int hold_left) {
    reset_progress();
    target_temperature = current_temperature;
    runner.resume(std::move(steps), start_temperature, step, hold_left);
  }

  // the hold seconds KilnApi::checkpoint_() saves: what's left of a hold
  // under way, or of a resumed one still climbing back to its target
  int hold_to_save() const {
    int hold = runner.remaining_hold() < 0 ? runner.resumed_hold() : runner.remaining_hold();
    return hold > 0 ? hold : 0;
  }

  Event update() {
    if (!runner.running()) {
      return Event::NONE;
    }
    float target = target_temperature;
    Event event = runner.tick(current_temperature, target);
    if (event == Event::FINISHED) {
      reset_progress();
      shut_down = true;
      return event;
    }
    if (target != target_temperature) {
      target_temperature = target;
    }
    return event;
  }
};

// A kiln with a 15 s slow-PWM heater, simplified to a bang-bang element:
// full power below the target, off at or above it. Heat flows in from the
// element and out to the room, each with a first-order time constant.
struct ThermalModel {
  float ambient = 20.0f;
  // temperature the element would drive the kiln to, given time
  float element_limit = 1600.0f;
  // seconds for the kiln to cover ~63% of the gap to where it's heading
  float tau = 3600.0f;

  float step(float temperature, float target, float dt = 1.0f) const {
    float heading = temperature < target ? element_limit : ambient;
    return temperature + (heading - temperature) * dt / tau;
  }
};

}  // namespace test
