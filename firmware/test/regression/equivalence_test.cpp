// ScheduleRunner against the pre-refactor update() logic (support/legacy_update.h):
// random schedules, a noisy thermal model, and the whole state compared on
// every tick. Delete this file with support/legacy_update.h when the firing behaviour
// changes on purpose.

#include <doctest/doctest.h>

#include <random>
#include <vector>

#include "support/harness.h"
#include "support/legacy_update.h"

using namespace test;

TEST_CASE("ScheduleRunner matches the old update() tick for tick") {
  std::mt19937 rng(20261218);
  auto uniform = [&](int lo, int hi) { return std::uniform_int_distribution<int>(lo, hi)(rng); };
  std::normal_distribution<float> noise(0.0f, 0.3f);
  ThermalModel model;

  for (int run = 0; run < 300; run++) {
    CAPTURE(run);
    std::vector<ScheduleStep> schedule(uniform(1, 4));
    for (auto &step : schedule) {
      // biased towards fast ramps and short holds so each run stays short;
      // some ramps land exactly on 1 °C per tick
      int ramp = uniform(0, 3) == 0 ? 3600 : uniform(300, 9999);
      step = {ramp, uniform(30, 1200), uniform(0, 3) == 0 ? uniform(1, 3) : 0};
    }
    float start = float(uniform(150, 9000)) / 10.0f;

    Kiln kiln;
    legacy::LegacyKilnApi old;
    kiln.current_temperature = start;
    old.kiln.current_temperature = start;
    kiln.start(schedule);
    old.start(schedule);
    REQUIRE(kiln.runner.start_temperature() == old.schedule_start_temperature);
    REQUIRE(kiln.target_temperature == old.kiln.target_temperature);

    int t = 0;
    for (; t < 200000 && !old.shut_down; t++) {
      kiln.update();
      old.update();
      REQUIRE(kiln.target_temperature == old.kiln.target_temperature);
      REQUIRE(kiln.runner.current_step() == old.current_step);
      REQUIRE(kiln.runner.remaining_hold() == old.remaining_hold);
      REQUIRE(kiln.runner.running() == !old.schedule.empty());
      REQUIRE(kiln.shut_down == old.shut_down);

      float next = model.step(old.kiln.current_temperature, old.kiln.target_temperature) + noise(rng);
      kiln.current_temperature = next;
      old.kiln.current_temperature = next;
    }
    CHECK(old.shut_down);
  }
}

TEST_CASE("validate matches the old request checks") {
  std::mt19937 rng(42);
  auto uniform = [&](int lo, int hi) { return std::uniform_int_distribution<int>(lo, hi)(rng); };
  // values clustered round each limit
  const int ramps[] = {-1, 0, 1, 2, 9998, 9999, 10000};
  const int targets[] = {-1, 0, 1, 2, 1399, 1400, 1401};
  const int holds[] = {-1, 0, 1, 43199, 43200, 43201};

  for (int i = 0; i < 20000; i++) {
    std::vector<ScheduleStep> steps(uniform(0, 4));
    for (auto &s : steps) {
      s = {ramps[uniform(0, 6)], targets[uniform(0, 6)], holds[uniform(0, 5)]};
    }
    CAPTURE(i);
    CHECK(ScheduleRunner::validate(steps).value_or("") == legacy::validate(steps));
  }
}
