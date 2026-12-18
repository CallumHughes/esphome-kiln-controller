// Whole firings: the thermal model drives the runner one second at a time,
// and the target path is checked against the schedule.

#include <doctest/doctest.h>

#include <algorithm>
#include <cmath>
#include <vector>

#include "support/harness.h"

using namespace test;

namespace {

struct StepRecord {
  int started_at = -1;
  int hold_started_at = -1;
  int ended_at = -1;
  // kiln temperature on the tick the step's target was reached
  float temperature_at_target = NAN;
};

struct Firing {
  std::vector<StepRecord> steps;
  int finished_at = -1;
  // most the kiln lagged behind the target while ramping
  float max_ramp_lag = 0.0f;
  // ticks spent holding, each checked to be at the step target
  int hold_ticks = 0;
};

Firing fire(const std::vector<ScheduleStep> &schedule, float start_temperature, const ThermalModel &model,
            int max_ticks) {
  Kiln kiln;
  kiln.current_temperature = start_temperature;
  kiln.start(schedule);

  Firing firing;
  firing.steps.resize(schedule.size());
  firing.steps[0].started_at = 0;

  for (int t = 1; t <= max_ticks; t++) {
    int step = kiln.runner.current_step();
    float before = kiln.target_temperature;
    Event event = kiln.update();

    if (event == Event::FINISHED) {
      REQUIRE(step == (int) schedule.size());
      REQUIRE(kiln.shut_down);
      firing.finished_at = t;
      return firing;
    }
    REQUIRE(step < (int) schedule.size());

    const ScheduleStep &s = schedule[step];
    float ramp_from = step == 0 ? float(kiln.runner.start_temperature()) : float(schedule[step - 1][1]);
    float target = float(s[1]);
    bool heating = target >= ramp_from;
    float after = kiln.target_temperature;

    // never steps by more than the ramp allows, never goes the wrong way,
    // and never passes the step target
    CHECK(std::fabs(after - before) <= s[0] / 3600.0f + 1e-3f);
    if (heating) {
      CHECK(after >= before);
      CHECK(after <= target);
    } else {
      CHECK(after <= before);
      CHECK(after >= target);
    }

    // from the tick a step reaches its target (hold or not) to the end of its
    // hold, the controller's target is exactly the step target
    if (kiln.runner.remaining_hold() >= 0 || event == Event::STEP_ADVANCED) {
      CHECK(after == target);
    }
    if (kiln.runner.remaining_hold() >= 0) {
      firing.hold_ticks++;
    }

    if (event == Event::HOLD_STARTED || (event == Event::STEP_ADVANCED && firing.steps[step].hold_started_at < 0)) {
      firing.steps[step].temperature_at_target = kiln.current_temperature;
    }
    if (event == Event::HOLD_STARTED) {
      firing.steps[step].hold_started_at = t;
    }
    if (event == Event::STEP_ADVANCED) {
      firing.steps[step].ended_at = t;
      if (step + 1 < (int) schedule.size()) {
        firing.steps[step + 1].started_at = t;
      }
    }
    if (kiln.runner.remaining_hold() < 0 && after != target) {
      firing.max_ramp_lag = std::max(firing.max_ramp_lag, std::fabs(after - kiln.current_temperature));
    }

    kiln.current_temperature = model.step(kiln.current_temperature, kiln.target_temperature);
  }
  return firing;
}

}  // namespace

TEST_CASE("a glaze firing follows its schedule through the thermal model") {
  // slow to 600, faster to 1000 with a 10 minute hold, controlled cool to 700
  const std::vector<ScheduleStep> schedule = {{100, 600, 0}, {150, 1000, 10}, {300, 700, 0}};
  ThermalModel model;
  Firing firing = fire(schedule, 20.0f, model, 24 * 3600);

  REQUIRE(firing.finished_at > 0);
  for (size_t i = 0; i < schedule.size(); i++) {
    CAPTURE(i);
    const StepRecord &step = firing.steps[i];
    REQUIRE(step.ended_at > step.started_at);

    // The step can't end before its ramp has had time to run. Adding a small
    // per-second ramp to a float near 1000 °C rounds a little each time, so
    // allow the ramp to run up to 0.2% fast (a 2.7 h ramp lands ~4 s early).
    float ramp_from = i == 0 ? 20.0f : float(schedule[i - 1][1]);
    int ramp_seconds = int(std::fabs(schedule[i][1] - ramp_from) * 3600.0f / schedule[i][0]);
    int hold_seconds = schedule[i][2] * 60;
    CHECK(step.ended_at - step.started_at >= int(ramp_seconds * 0.998f) + hold_seconds - 1);
    // and with a kiln that keeps up, it doesn't take much longer
    CHECK(step.ended_at - step.started_at <= ramp_seconds + hold_seconds + 120);

    // the kiln had reached the target, from the right side
    bool heating = schedule[i][1] >= ramp_from;
    if (heating) {
      CHECK(step.temperature_at_target >= schedule[i][1]);
    } else {
      CHECK(step.temperature_at_target <= schedule[i][1]);
    }

    if (hold_seconds > 0) {
      CHECK(step.ended_at - step.hold_started_at + 1 == hold_seconds);
    } else {
      CHECK(step.hold_started_at == -1);
    }
  }
  // the bang-bang model keeps within a degree of these ramps
  CHECK(firing.max_ramp_lag < 1.0f);
  // shuts off the tick after the last step
  CHECK(firing.finished_at == firing.steps.back().ended_at + 1);
}

TEST_CASE("a ramp faster than the kiln can heat waits for the kiln") {
  // 9999 °C/h is far beyond the model's ~1500 °C/h at room temperature
  const std::vector<ScheduleStep> schedule = {{9999, 800, 0}};
  ThermalModel model;
  Firing firing = fire(schedule, 20.0f, model, 24 * 3600);

  REQUIRE(firing.finished_at > 0);
  int ramp_seconds = int(780 * 3600.0f / 9999);
  // the target got there long before the kiln did
  CHECK(firing.steps[0].ended_at > ramp_seconds * 3);
  CHECK(firing.steps[0].temperature_at_target >= 800.0f);
}

TEST_CASE("holds after ramps the kiln keeps up with soak at the step target") {
  // Per-tick ramps that don't land on the targets exactly (600 °C/h is
  // 0.1667 °C a tick), slow enough that the kiln reaches the target on the
  // tick the ramp does: the case where the old code held a tick's ramp short.
  // A ramp faster than the kiln has its target clamped long before.
  const std::vector<ScheduleStep> schedule = {{600, 300, 5}, {700, 500, 3}, {300, 450, 2}};
  ThermalModel model;
  Firing firing = fire(schedule, 20.0f, model, 24 * 3600);

  REQUIRE(firing.finished_at > 0);
  // fire() checks the target on each of these ticks; the last tick of each
  // hold has already moved remaining_hold back to -1
  CHECK(firing.hold_ticks == (5 + 3 + 2) * 60 - 3);
}

TEST_CASE("starting a firing in a hot kiln cools to the first target") {
  const std::vector<ScheduleStep> schedule = {{200, 400, 5}};
  ThermalModel model;
  Firing firing = fire(schedule, 650.0f, model, 24 * 3600);

  REQUIRE(firing.finished_at > 0);
  CHECK(firing.steps[0].temperature_at_target <= 400.0f);
  CHECK(firing.steps[0].ended_at >= int(250 * 3600.0f / 200) + 5 * 60 - 1);
}
