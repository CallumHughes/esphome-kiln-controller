// Whole firings: the thermal model drives the runner one second at a time,
// and the target path is checked against the schedule.

#include <doctest/doctest.h>

#include <algorithm>
#include <cmath>
#include <vector>

#include "support/controller.h"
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

// ---- power cuts: Controller (support/controller.h) runs KilnApi's
// checkpoints, review and resume around the same kiln ----

namespace {

// 600 °C/h to 300 with a 10 minute hold, then a controlled cool to 200
const std::vector<ScheduleStep> RECOVERY_SCHEDULE = {{600, 300, 10}, {300, 200, 0}};
constexpr int MAX_TICKS = 24 * 3600;

// tick until `done` or the firing finishes; the ticks it took
template<typename Done> int run_until(Controller &c, const ThermalModel &model, Done done) {
  for (int t = 1; t <= MAX_TICKS; t++) {
    if (c.tick(model) == Event::FINISHED || done())
      return t;
  }
  FAIL("ran out of ticks");
  return MAX_TICKS;
}

int run_to_end(Controller &c, const ThermalModel &model) {
  return run_until(c, model, [&] { return c.kiln.shut_down; });
}

// cut the power, then resume as the operator would after checking the review
void cut_and_resume(Controller &c, const ThermalModel &model, int seconds) {
  c.power_cut(seconds, model);
  REQUIRE_FALSE(c.heating);
  auto review = c.review();
  REQUIRE(review);
  CHECK(review->eligible());
  REQUIRE(c.resume(c.interrupted_id()) == nullptr);
  CHECK(c.heat_delay > 0);
  CHECK_FALSE(c.review());
}

}  // namespace

TEST_CASE("a power cut during a heating ramp resumes and completes") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 150.0f; });
  const float before = c.kiln.current_temperature;
  cut_and_resume(c, model, 120);
  CHECK(c.kiln.runner.current_step() == 0);
  // the ramp carries on from where the kiln cooled to
  CHECK(c.kiln.target_temperature < before);

  int hold_ticks = 0;
  for (int t = 0; t < MAX_TICKS && !c.kiln.shut_down; t++) {
    c.tick(model);
    hold_ticks += c.kiln.runner.remaining_hold() >= 0 ? 1 : 0;
  }
  CHECK(c.kiln.shut_down);
  // the hold hadn't begun, so it runs in full (less its last tick, as in fire())
  CHECK(hold_ticks == 10 * 60 - 1);
  CHECK(c.store->last_end()->outcome == FiringOutcome::COMPLETED);
}

TEST_CASE("a power cut during a hold resumes with what was left of the hold") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.runner.remaining_hold() == 10 * 60 - 300; });
  const int left = c.kiln.runner.remaining_hold();
  c.power_cut(300, model);
  auto firing = c.store->interrupted();
  REQUIRE(firing);
  REQUIRE(firing->progress);
  CHECK(firing->progress->phase == FiringPhase::HOLD);
  // at most one checkpoint interval of the hold is lost, never gained
  const int saved = firing->progress->hold_remaining;
  CHECK(saved >= left);
  CHECK(saved <= left + Controller::CHECKPOINT_INTERVAL);
  // the kiln cooled while the power was off
  CHECK(c.kiln.current_temperature < 295.0f);

  REQUIRE(c.resume(firing->snapshot.id) == nullptr);
  // climbs back to the hold's target first, then holds for what was saved
  int climbing = 0, holding = 0, hold_started_at = -1;
  float temperature_at_hold = NAN;
  for (int t = 0; t < MAX_TICKS && c.kiln.runner.current_step() == 0; t++) {
    const float before = c.kiln.current_temperature;
    if (c.tick(model) == Event::HOLD_STARTED) {
      hold_started_at = t;
      temperature_at_hold = before;
    }
    if (hold_started_at < 0)
      climbing++;
    else
      holding++;
  }
  CHECK(temperature_at_hold >= 300.0f);
  CHECK(climbing > 60);
  CHECK(holding == saved);
  CHECK(run_to_end(c, model) > 0);
  CHECK(c.store->last_end()->outcome == FiringOutcome::COMPLETED);
}

TEST_CASE("a power cut during a cooling ramp resumes and completes") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.runner.current_step() == 1 && c.kiln.target_temperature <= 260.0f; });
  cut_and_resume(c, model, 600);
  CHECK(c.kiln.runner.current_step() == 1);
  CHECK(c.kiln.target_temperature == c.kiln.current_temperature);
  CHECK(run_to_end(c, model) > 0);
  CHECK(c.store->last_end()->outcome == FiringOutcome::COMPLETED);
}

TEST_CASE("an outage longer than max_outage can't be resumed") {
  Controller c;
  ThermalModel model;
  c.limits.max_temperature_drop = 1400;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.runner.remaining_hold() > 0; });
  c.power_cut(int(c.limits.max_outage) + 120, model);
  auto review = c.review();
  REQUIRE(review);
  CHECK(review->reasons == std::vector<const char *>{OUTAGE_TOO_LONG});
  CHECK(std::string(c.resume(c.interrupted_id())) == "recovery not available");
  CHECK_FALSE(c.heating);
  // discard it, and a new firing can start
  c.cancel();
  CHECK_FALSE(c.review());
  CHECK(c.store->last_end()->outcome == FiringOutcome::DISCARDED);
  CHECK(c.start(RECOVERY_SCHEDULE));
}

TEST_CASE("a second reset after resuming can't be resumed") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 100.0f; });
  cut_and_resume(c, model, 30);
  run_until(c, model, [&] { return c.kiln.target_temperature >= 150.0f; });
  c.power_cut(30, model);
  auto review = c.review();
  REQUIRE(review);
  CHECK(review->reasons == std::vector<const char *>{REPEATED_RESETS});
  CHECK(std::string(c.resume(c.interrupted_id())) == "recovery not available");
}

TEST_CASE("the firing peak includes resume and the mode countdown") {
  Controller c;
  c.kiln.current_temperature = 500;
  REQUIRE(c.start({{600, 700, 0}}));
  c.boot();
  c.kiln.current_temperature = 510;
  REQUIRE(c.resume(c.interrupted_id()) == nullptr);
  float expected = 510;
  SUBCASE("cooling immediately after resume") { c.kiln.current_temperature = 508; }
  SUBCASE("a higher reading during the countdown") { c.kiln.current_temperature = expected = 515; }
  c.update();
  CHECK_FALSE(c.heating);
  c.kiln.current_temperature = INFINITY;
  c.update();
  c.kiln.current_temperature = 505;
  REQUIRE(c.cancel());
  REQUIRE(c.summary);
  CHECK(c.summary->end.peak_temperature == expected);
}

TEST_CASE("a firing that ended leaves nothing to recover") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 100.0f; });
  FiringOutcome outcome = FiringOutcome::COMPLETED;

  SUBCASE("completed") { CHECK(run_to_end(c, model) > 0); }
  SUBCASE("cancelled") {
    c.cancel();
    outcome = FiringOutcome::CANCELLED;
  }
  SUBCASE("fault shutdown") {
    c.fault();
    outcome = FiringOutcome::FAULT;
  }

  CHECK_FALSE(c.heating);
  c.power_cut(10, model);
  CHECK_FALSE(c.review());
  CHECK(c.store->last_end()->outcome == outcome);
  CHECK(c.store->last_end()->peak_temperature >= 100.0f);
  CHECK(std::string(c.resume(1)) == "no interrupted firing");
}

TEST_CASE("without a synced clock a firing can't be resumed") {
  Controller c;
  ThermalModel model;
  c.clock_synced = false;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 100.0f; });
  c.power_cut(30, model);
  REQUIRE(c.review());
  CHECK(c.review()->reasons == std::vector<const char *>{TIME_UNAVAILABLE});
  // syncing now doesn't help: the checkpoint has no time to compare with
  c.clock_synced = true;
  CHECK(c.review()->reasons == std::vector<const char *>{TIME_UNAVAILABLE});
}

TEST_CASE("the heater stays off while a firing awaits review") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 100.0f; });
  c.power_cut(30, model);
  const float after_boot = c.kiln.current_temperature;
  // something else (Home Assistant) asks for heat; the control loop reverts it
  c.heating = true;
  for (int t = 0; t < 600; t++)
    c.tick(model);
  CHECK_FALSE(c.heating);
  CHECK(c.kiln.current_temperature < after_boot);
  CHECK_FALSE(c.kiln.runner.running());
}

TEST_CASE("a firing ends as a fault when the sensor goes silent") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 100.0f; });
  REQUIRE(c.heating);
  c.sensor_silent = true;
  for (int t = 0; t < Controller::READING_TIMEOUT; t++) {
    c.tick(model);
    REQUIRE(c.kiln.runner.running());
    REQUIRE(c.heating);
  }
  c.tick(model);
  CHECK_FALSE(c.kiln.runner.running());
  CHECK_FALSE(c.heating);
  CHECK(c.store->last_end()->outcome == FiringOutcome::FAULT);
  // the reading coming back doesn't start it again
  c.sensor_silent = false;
  for (int t = 0; t < 60; t++)
    c.tick(model);
  CHECK_FALSE(c.heating);
  c.power_cut(10, model);
  CHECK_FALSE(c.review());
}

TEST_CASE("a short gap in the readings doesn't end a firing") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 100.0f; });
  for (int gap = 0; gap < 3; gap++) {
    c.sensor_silent = true;
    for (int t = 0; t < Controller::READING_TIMEOUT - 1; t++)
      c.tick(model);
    c.sensor_silent = false;
    c.tick(model);
  }
  CHECK(c.kiln.runner.running());
  CHECK(c.heating);
}

TEST_CASE("heat asked for without a firing stops when the sensor is silent") {
  Controller c;
  ThermalModel model;
  c.heating = true;
  c.sensor_silent = true;
  for (int t = 0; t <= Controller::READING_TIMEOUT; t++)
    c.tick(model);
  CHECK_FALSE(c.heating);
}

TEST_CASE("nothing starts or resumes on an old reading") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 100.0f; });
  c.power_cut(10, model);
  c.sensor_silent = true;
  for (int t = 0; t < Controller::READING_TIMEOUT; t++)
    c.tick(model);
  CHECK(c.review()->reasons == std::vector<const char *>{SENSOR_NOT_READY});
  CHECK(std::string(c.resume(c.interrupted_id())) == "recovery not available");
  c.cancel();
  CHECK_FALSE(c.start({{100, 100, 0}}));
  c.sensor_silent = false;
  c.tick(model);
  CHECK(c.start({{100, 100, 0}}));
}

TEST_CASE("a new firing is refused until the interrupted one is resumed or discarded") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  run_until(c, model, [&] { return c.kiln.target_temperature >= 100.0f; });
  c.power_cut(30, model);
  CHECK_FALSE(c.start({{100, 100, 0}}));
  CHECK_FALSE(c.kiln.runner.running());
  // a stale id is refused too
  CHECK(std::string(c.resume(c.interrupted_id() + 1)) == "interrupted firing has changed");
  c.cancel();
  CHECK(c.start({{100, 100, 0}}));
}

TEST_CASE("a resumed firing keeps its id") {
  Controller c;
  ThermalModel model;
  CHECK(c.state_id() == 0);
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  const uint32_t id = c.state_id();
  REQUIRE(id > 0);
  run_until(c, model, [&] { return c.kiln.runner.remaining_hold() >= 0; });
  c.power_cut(60, model);
  CHECK(c.state_id() == 0);
  CHECK(c.interrupted_id() == id);
  REQUIRE(c.resume(id) == nullptr);
  CHECK(c.state_id() == id);
  // the resume itself is saved under the same id
  c.power_cut(10, model);
  CHECK(c.interrupted_id() == id);
  CHECK(c.store->interrupted()->progress->resumes == 1);
  REQUIRE(c.cancel());
  CHECK(c.state_id() == 0);
  CHECK(c.store->last_end()->id == id);
  // the next firing gets a new id
  REQUIRE(c.start(RECOVERY_SCHEDULE));
  CHECK(c.state_id() == id + 1);
}
