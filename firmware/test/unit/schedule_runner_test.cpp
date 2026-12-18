// Unit tests for ScheduleRunner: one behaviour per case, with temperatures
// set by hand. ramp 3600 °C/h is 1 °C per tick, which keeps the float maths exact.

#include <doctest/doctest.h>

#include "support/harness.h"

using namespace test;

namespace {

// tick n times at a fixed kiln temperature, checking nothing happens
void tick_quietly(Kiln &kiln, int n) {
  for (int i = 0; i < n; i++) {
    REQUIRE(kiln.update() == Event::NONE);
  }
}

}  // namespace

TEST_CASE("an idle runner does nothing") {
  Kiln kiln;
  kiln.target_temperature = 55.0f;
  CHECK_FALSE(kiln.runner.running());
  CHECK(kiln.update() == Event::NONE);
  float target = 55.0f;
  CHECK(kiln.runner.tick(20.0f, target) == Event::NONE);
  CHECK(target == 55.0f);
}

TEST_CASE("start rounds the start temperature and begins at step 0") {
  Kiln kiln;
  kiln.current_temperature = 20.5f;
  kiln.start({{3600, 100, 0}});
  CHECK(kiln.runner.running());
  CHECK(kiln.runner.start_temperature() == 21);
  CHECK(kiln.runner.current_step() == 0);
  CHECK(kiln.runner.remaining_hold() == -1);
  // the ramp starts from the unrounded temperature
  CHECK(kiln.target_temperature == 20.5f);

  kiln.current_temperature = 20.4f;
  kiln.start({{3600, 100, 0}});
  CHECK(kiln.runner.start_temperature() == 20);
}

TEST_CASE("heating ramp") {
  Kiln kiln;
  kiln.current_temperature = 20.0f;
  kiln.start({{3600, 30, 0}});

  SUBCASE("target climbs by ramp/3600 per tick up to the step target") {
    for (int expected = 21; expected <= 30; expected++) {
      REQUIRE(kiln.update() == Event::NONE);
      CHECK(kiln.target_temperature == float(expected));
    }
    // the kiln hasn't caught up yet: wait at the target
    tick_quietly(kiln, 100);
    CHECK(kiln.target_temperature == 30.0f);
    CHECK(kiln.runner.current_step() == 0);

    kiln.current_temperature = 30.0f;
    CHECK(kiln.update() == Event::STEP_ADVANCED);
    CHECK(kiln.runner.current_step() == 1);
  }

  SUBCASE("a kiln already past the target doesn't cut the ramp short") {
    kiln.current_temperature = 500.0f;
    for (int expected = 21; expected <= 29; expected++) {
      REQUIRE(kiln.update() == Event::NONE);
      CHECK(kiln.target_temperature == float(expected));
    }
    // the ramp reaches the target on this tick, so the step is done
    CHECK(kiln.update() == Event::STEP_ADVANCED);
    // and that tick writes the step target
    CHECK(kiln.target_temperature == 30.0f);
  }
}

TEST_CASE("cooling ramp") {
  Kiln kiln;
  kiln.current_temperature = 500.0f;
  kiln.start({{3600, 600, 0}, {3600, 590, 0}});
  // step 0 heats, then step 1 cools from step 0's target
  for (int i = 0; i < 100; i++) {
    kiln.update();
  }
  kiln.current_temperature = 600.0f;
  REQUIRE(kiln.update() == Event::STEP_ADVANCED);
  REQUIRE(kiln.target_temperature == 600.0f);

  for (int expected = 599; expected >= 590; expected--) {
    REQUIRE(kiln.update() == Event::NONE);
    CHECK(kiln.target_temperature == float(expected));
  }
  // still too hot to finish the step
  tick_quietly(kiln, 50);
  CHECK(kiln.target_temperature == 590.0f);
  kiln.current_temperature = 590.0f;
  CHECK(kiln.update() == Event::STEP_ADVANCED);
}

TEST_CASE("first step ramp direction follows the start temperature") {
  Kiln kiln;

  SUBCASE("starting below the first target heats") {
    kiln.current_temperature = 100.0f;
    kiln.start({{3600, 200, 0}});
    kiln.update();
    CHECK(kiln.target_temperature == 101.0f);
  }

  SUBCASE("starting above the first target cools") {
    kiln.current_temperature = 300.0f;
    kiln.start({{3600, 200, 0}});
    kiln.update();
    CHECK(kiln.target_temperature == 299.0f);
    // reaching the target from above ends the step
    for (int i = 0; i < 99; i++) {
      kiln.update();
    }
    CHECK(kiln.target_temperature == 200.0f);
    kiln.current_temperature = 200.0f;
    CHECK(kiln.update() == Event::STEP_ADVANCED);
  }

  SUBCASE("starting at the first target counts as heating and finishes at once") {
    kiln.current_temperature = 200.0f;
    kiln.start({{3600, 200, 0}});
    CHECK(kiln.update() == Event::STEP_ADVANCED);
  }

  SUBCASE("the rounded start temperature decides, not the raw one") {
    // 199.6 rounds to 200, which is >= the target, so this is a heating step
    // even though the kiln is below it; the target is clamped straight to 200
    kiln.current_temperature = 199.6f;
    kiln.start({{3600, 200, 0}});
    CHECK(kiln.update() == Event::NONE);
    CHECK(kiln.target_temperature == 200.0f);
  }
}

TEST_CASE("overshoot clamps the target to the step target") {
  Kiln kiln;

  SUBCASE("heating") {
    kiln.current_temperature = 20.0f;
    kiln.start({{9999, 30, 0}});
    float previous = kiln.target_temperature;
    for (int i = 0; i < 10; i++) {
      kiln.update();
      CHECK(kiln.target_temperature <= 30.0f);
      CHECK(kiln.target_temperature >= previous);
      previous = kiln.target_temperature;
    }
    CHECK(kiln.target_temperature == 30.0f);
  }

  SUBCASE("cooling") {
    kiln.current_temperature = 40.0f;
    kiln.start({{9999, 30, 0}});
    float previous = kiln.target_temperature;
    for (int i = 0; i < 10; i++) {
      kiln.update();
      CHECK(kiln.target_temperature >= 30.0f);
      CHECK(kiln.target_temperature <= previous);
      previous = kiln.target_temperature;
    }
    CHECK(kiln.target_temperature == 30.0f);
  }
}

TEST_CASE("hold counts down, then the next step starts") {
  Kiln kiln;
  kiln.current_temperature = 20.0f;
  kiln.start({{3600, 25, 2}, {3600, 27, 0}});
  tick_quietly(kiln, 5);
  REQUIRE(kiln.target_temperature == 25.0f);

  kiln.current_temperature = 25.0f;
  CHECK(kiln.update() == Event::HOLD_STARTED);
  // the starting tick counts as the first second of the hold
  CHECK(kiln.runner.remaining_hold() == 2 * 60 - 1);

  // the kiln cooling off mid-hold doesn't stop the clock
  kiln.current_temperature = 10.0f;
  for (int i = 0; i < 2 * 60 - 2; i++) {
    REQUIRE(kiln.update() == Event::NONE);
    CHECK(kiln.target_temperature == 25.0f);
  }
  CHECK(kiln.runner.remaining_hold() == 1);
  // 120th tick of the hold
  CHECK(kiln.update() == Event::STEP_ADVANCED);
  CHECK(kiln.runner.current_step() == 1);
  CHECK(kiln.runner.remaining_hold() == -1);

  // step 1 ramps on from step 0's target
  kiln.update();
  CHECK(kiln.target_temperature == 26.0f);
}

TEST_CASE("a hold runs at the step target, even after a fast ramp") {
  // 9999 °C/h is ~2.78 °C per tick: the ramp is at 28.33 when the next tick
  // clamps to 30 and starts the hold. That tick writes 30, and the whole hold
  // runs there (issue #19: it used to stay at 28.33).
  Kiln kiln;
  kiln.current_temperature = 20.0f;
  kiln.start({{9999, 30, 1}});
  kiln.current_temperature = 30.0f;
  for (int i = 0; i < 3; i++) {
    REQUIRE(kiln.update() == Event::NONE);
  }
  CHECK(kiln.target_temperature == doctest::Approx(20.0f + 3 * 9999.0f / 3600.0f));
  CHECK(kiln.update() == Event::HOLD_STARTED);
  CHECK(kiln.target_temperature == 30.0f);
  for (int i = 0; i < 60 - 2; i++) {
    REQUIRE(kiln.update() == Event::NONE);
    REQUIRE(kiln.target_temperature == 30.0f);
  }
  CHECK(kiln.update() == Event::STEP_ADVANCED);
  CHECK(kiln.target_temperature == 30.0f);
}

TEST_CASE("a zero-hold step snaps to its target before the next step ramps on") {
  Kiln kiln;
  kiln.current_temperature = 20.0f;
  kiln.start({{9999, 30, 0}, {3600, 40, 0}});
  kiln.current_temperature = 30.0f;
  for (int i = 0; i < 3; i++) {
    REQUIRE(kiln.update() == Event::NONE);
  }
  REQUIRE(kiln.target_temperature < 30.0f);
  CHECK(kiln.update() == Event::STEP_ADVANCED);
  CHECK(kiln.target_temperature == 30.0f);
  // step 1 ramps on from step 0's target, not from the last ramp value
  CHECK(kiln.update() == Event::NONE);
  CHECK(kiln.target_temperature == 31.0f);
}

TEST_CASE("zero-hold steps advance straight away") {
  Kiln kiln;
  kiln.current_temperature = 20.0f;
  kiln.start({{3600, 22, 0}, {3600, 24, 0}, {3600, 26, 0}});
  // let the kiln track the target exactly
  int advances = 0;
  for (int i = 0; i < 20 && kiln.runner.current_step() < 3; i++) {
    Event event = kiln.update();
    if (event == Event::STEP_ADVANCED) {
      advances++;
    }
    REQUIRE(event != Event::HOLD_STARTED);
    kiln.current_temperature = kiln.target_temperature;
  }
  CHECK(advances == 3);
  CHECK(kiln.runner.current_step() == 3);
  CHECK(kiln.runner.remaining_hold() == -1);
}

TEST_CASE("finishing the last step") {
  Kiln kiln;
  kiln.current_temperature = 20.0f;

  SUBCASE("after a hold") {
    kiln.start({{3600, 21, 1}});
    kiln.current_temperature = 21.0f;
    REQUIRE(kiln.update() == Event::HOLD_STARTED);
    tick_quietly(kiln, 58);
    REQUIRE(kiln.update() == Event::STEP_ADVANCED);
  }

  SUBCASE("without a hold") {
    kiln.start({{3600, 21, 0}});
    kiln.current_temperature = 21.0f;
    REQUIRE(kiln.update() == Event::STEP_ADVANCED);
  }

  // still running for one more tick: /kiln/state shows step == steps.length
  CHECK(kiln.runner.running());
  CHECK(kiln.runner.current_step() == 1);
  CHECK_FALSE(kiln.shut_down);

  CHECK(kiln.update() == Event::FINISHED);
  CHECK(kiln.shut_down);
  CHECK_FALSE(kiln.runner.running());
  CHECK(kiln.runner.current_step() == 0);
  CHECK(kiln.target_temperature == 0.0f);
  // kept, as /kiln/state has always reported it after a firing
  CHECK(kiln.runner.start_temperature() == 20);

  CHECK(kiln.update() == Event::NONE);
}

TEST_CASE("the runner keeps returning FINISHED until reset") {
  ScheduleRunner runner;
  runner.start({{3600, 21, 0}}, 20.0f);
  float target = 20.0f;
  REQUIRE(runner.tick(21.0f, target) == Event::STEP_ADVANCED);
  // the reaching tick wrote the step target; FINISHED leaves it alone
  REQUIRE(target == 21.0f);
  CHECK(runner.tick(21.0f, target) == Event::FINISHED);
  CHECK(runner.tick(21.0f, target) == Event::FINISHED);
  CHECK(target == 21.0f);
  runner.reset();
  CHECK(runner.tick(21.0f, target) == Event::NONE);
}

TEST_CASE("start replaces a running schedule") {
  Kiln kiln;
  kiln.current_temperature = 20.0f;
  kiln.start({{3600, 21, 5}, {3600, 30, 0}});
  kiln.current_temperature = 21.0f;
  REQUIRE(kiln.update() == Event::HOLD_STARTED);
  kiln.start({{3600, 50, 0}});
  CHECK(kiln.runner.current_step() == 0);
  CHECK(kiln.runner.remaining_hold() == -1);
  CHECK(kiln.runner.steps().size() == 1);
  CHECK(kiln.target_temperature == 21.0f);
}

TEST_CASE("validation limits") {
  auto reason = [](std::vector<ScheduleStep> steps) { return ScheduleRunner::validate(steps).value_or(""); };
  const std::string ramp = "ramp must be between 1 and 9999 (deg/h)";
  const std::string target = "target temperature must be between 1 and 1400";
  const std::string hold = "hold must be between 0 and 43200 minutes";

  CHECK(reason({}) == "schedule must not be empty");

  CHECK(reason({{0, 100, 0}}) == ramp);
  CHECK(reason({{-1, 100, 0}}) == ramp);
  CHECK(reason({{1, 100, 0}}) == "");
  CHECK(reason({{9999, 100, 0}}) == "");
  CHECK(reason({{10000, 100, 0}}) == ramp);

  CHECK(reason({{100, 0, 0}}) == target);
  CHECK(reason({{100, -5, 0}}) == target);
  CHECK(reason({{100, 1, 0}}) == "");
  CHECK(reason({{100, 1400, 0}}) == "");
  CHECK(reason({{100, 1401, 0}}) == target);

  CHECK(reason({{100, 100, -1}}) == hold);
  CHECK(reason({{100, 100, 0}}) == "");
  CHECK(reason({{100, 100, 43200}}) == "");
  CHECK(reason({{100, 100, 43201}}) == hold);

  SUBCASE("the first bad value wins: ramp, then target, then hold, step by step") {
    CHECK(reason({{0, 0, -1}}) == ramp);
    CHECK(reason({{100, 0, -1}}) == target);
    CHECK(reason({{100, 100, 0}, {100, 0, 0}, {0, 100, 0}}) == target);
  }

  SUBCASE("validate_step agrees") {
    CHECK(ScheduleRunner::validate_step(0, 100, 0) == ramp);
    CHECK_FALSE(ScheduleRunner::validate_step(1, 1, 0).has_value());
  }
}
