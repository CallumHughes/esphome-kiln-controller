// FiringEvents: what Home Assistant is told about a firing, and when.

#include <doctest/doctest.h>

#include <cmath>
#include <fstream>
#include <regex>
#include <sstream>
#include <string>
#include <vector>

#include "firing_events.h"
#include "support/controller.h"

using namespace esphome::kiln_api;
using test::Controller;
using test::ThermalModel;

namespace {

using Names = std::vector<std::string>;

Names names(const FiringEvents::Batch &batch) {
  Names result;
  for (const FiringEvent event : batch)
    result.push_back(firing_event_name(event));
  return result;
}

// heats and cools fast, to keep whole firings short
const ThermalModel MODEL{20.0f, 1600.0f, 600.0f};
const std::vector<ScheduleStep> SCHEDULE = {{9999, 200, 1}, {9999, 300, 0}};

void run(Controller &controller, int seconds) {
  for (int i = 0; i < seconds; i++)
    controller.tick(MODEL);
}

}  // namespace

TEST_CASE("event names match event.py") {
  std::ifstream file(std::string(KILN_COMPONENT_DIR) + "/event.py");
  std::stringstream source;
  source << file.rdbuf();
  std::string text = source.str();
  const size_t start = text.find("EVENT_TYPES = [");
  REQUIRE(start != std::string::npos);
  text = text.substr(start, text.find(']', start) - start);
  Names listed;
  const std::regex quoted("\"([a-z_]+)\"");
  for (std::sregex_iterator it(text.begin(), text.end(), quoted), end; it != end; ++it)
    listed.push_back((*it)[1]);
  Names expected;
  for (size_t i = 0; i < FIRING_EVENT_COUNT; i++)
    expected.push_back(firing_event_name(static_cast<FiringEvent>(i)));
  CHECK(listed == expected);
}

TEST_CASE("a whole firing sends each event once, in order") {
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 4 * 3600);
  CHECK(controller.sent == Names{"started", "hold_started", "completed", "ready_to_open"});
}

TEST_CASE("cancelling a hot firing sends cancelled, then ready to open") {
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 60);
  CHECK(controller.cancel());
  CHECK(controller.cancel());
  run(controller, 3600);
  CHECK(controller.sent == Names{"started", "cancelled", "ready_to_open"});
}

TEST_CASE("a stop that can't be saved still sends cancelled once") {
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 60);
  controller.storage.fault = test::MemoryStorage::Fault::FULL;
  controller.storage.fail_erase_key = FIRING_PROGRESS_KEY;
  CHECK_FALSE(controller.cancel());
  CHECK_FALSE(controller.cancel());
  REQUIRE(controller.store->has_pending_end());
  // the heater is off all the same, so the kiln still cools and is announced
  run(controller, 4 * 3600);
  CHECK(controller.sent == Names{"started", "cancelled", "ready_to_open"});
}

TEST_CASE("cancelling a cold kiln, or with nothing running, never says ready to open") {
  Controller controller;
  CHECK(controller.cancel());
  run(controller, 1);
  CHECK(controller.sent.empty());
  REQUIRE(controller.start(SCHEDULE));
  controller.cancel();
  run(controller, 3600);
  CHECK(controller.sent == Names{"started", "cancelled"});
}

TEST_CASE("losing the reading sends one fault") {
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 60);
  controller.sensor_silent = true;
  run(controller, 600);
  CHECK(controller.sent == Names{"started", "fault"});
}

TEST_CASE("a fault that switches off HEAT with no firing sends fault, but not ready to open") {
  Controller controller;
  controller.heating = true;
  controller.kiln.target_temperature = 200;
  run(controller, 60);
  controller.sensor_silent = true;
  run(controller, 60);
  controller.sensor_silent = false;
  run(controller, 4 * 3600);
  CHECK(controller.sent == Names{"fault"});
}

TEST_CASE("a power cut sends nothing until the firing is resumed") {
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  // into the first hold, which saved a checkpoint close to this temperature
  while (controller.kiln.runner.remaining_hold() < 0)
    run(controller, 1);
  controller.sent.clear();
  controller.power_cut(10, MODEL);
  run(controller, 5);
  CHECK(controller.sent.empty());
  SUBCASE("resumed") {
    REQUIRE(controller.resume(controller.interrupted_id()) == nullptr);
    run(controller, 1);
    CHECK(controller.sent == Names{"resumed"});
  }
  SUBCASE("discarded: nothing, even once it has cooled") {
    CHECK(controller.cancel());
    run(controller, 4 * 3600);
    CHECK(controller.sent.empty());
  }
}

TEST_CASE("too many events within a second drop the oldest") {
  FiringEvents events;
  events.ended(FiringOutcome::COMPLETED);
  for (size_t i = 0; i < FiringEvents::CAPACITY - 1; i++)
    events.ended(FiringOutcome::CANCELLED);
  events.ended(FiringOutcome::FAULT);
  const Names sent = names(events.take());
  CHECK(sent.size() == FiringEvents::CAPACITY);
  CHECK(sent.front() == "cancelled");
  CHECK(sent.back() == "fault");
}

TEST_CASE("ready to open is sent once, at the threshold") {
  FiringEvents events;
  events.ended(FiringOutcome::COMPLETED);
  events.take();
  events.check_ready(true, true, 50.1f, 50);
  // none of these count
  events.check_ready(true, true, NAN, 50);
  events.check_ready(false, true, 40, 50);
  CHECK(names(events.take()).empty());
  events.check_ready(true, true, 50, 50);
  CHECK(names(events.take()) == Names{"ready_to_open"});
  events.check_ready(true, true, 50.1f, 50);
  events.check_ready(true, true, 49.9f, 50);
  CHECK(names(events.take()).empty());
}

TEST_CASE("starting again before the kiln is cool puts off ready to open") {
  FiringEvents events;
  events.ended(FiringOutcome::CANCELLED);
  events.check_ready(true, true, 300, 50);
  events.started();
  events.take();
  events.check_ready(true, true, 40, 50);
  CHECK(names(events.take()).empty());
  // the next firing has to be seen hot itself
  events.ended(FiringOutcome::CANCELLED);
  events.take();
  events.check_ready(true, true, 40, 50);
  CHECK(names(events.take()).empty());
}

TEST_CASE("ready to open after a reboot") {
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 60);
  CHECK(controller.cancel());
  run(controller, 1);
  controller.sent.clear();
  SUBCASE("while cooling: still sent") {
    controller.power_cut(10, MODEL);
    run(controller, 4 * 3600);
    CHECK(controller.sent == Names{"ready_to_open"});
  }
  SUBCASE("once cool: not sent again") {
    run(controller, 4 * 3600);
    controller.power_cut(10, MODEL);
    run(controller, 3600);
    CHECK(controller.sent == Names{"ready_to_open"});
  }
}

TEST_CASE("ready to open only applies within 24 hours of the firing ending") {
  const ThermalModel hot{200.0f, 1600.0f, 600.0f};
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 60);
  CHECK(controller.cancel());
  int hours = 0;
  Names expected{"started", "cancelled"};
  SUBCASE("cool after 23 hours") {
    hours = 22;
    expected.push_back("ready_to_open");
  }
  SUBCASE("cool after 25 hours") { hours = 24; }
  for (int i = 0; i < hours * 3600; i++)
    controller.tick(hot);
  run(controller, 4 * 3600);
  CHECK(controller.sent == expected);
}

TEST_CASE("after a reboot, ready to open needs the clock to place the last firing") {
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 60);
  CHECK(controller.cancel());
  run(controller, 1);
  controller.sent.clear();
  controller.clock_synced = false;
  controller.power_cut(10, MODEL);
  Names expected;
  SUBCASE("synced while it's still hot") {
    run(controller, 5);
    controller.clock_synced = true;
    expected = {"ready_to_open"};
  }
  SUBCASE("synced once it's cool: too late") {
    run(controller, 4 * 3600);
    controller.clock_synced = true;
  }
  run(controller, 4 * 3600);
  CHECK(controller.sent == expected);
}

TEST_CASE("ready to open isn't sent while a firing found by a failed stop awaits review") {
  using Fault = test::MemoryStorage::Fault;
  Controller controller;
  REQUIRE(controller.start(SCHEDULE, "A"));
  run(controller, 70);
  // A can't be read at boot, so B can start
  controller.storage.fault = Fault::READ_ERROR;
  controller.boot(false);
  REQUIRE(controller.start(SCHEDULE, "B"));
  run(controller, 60);
  controller.sent.clear();
  controller.storage.fault = Fault::NONE;
  controller.storage.fail_write_key = FIRING_END_KEY;
  controller.storage.fail_erase_key = FIRING_PROGRESS_KEY;
  CHECK_FALSE(controller.cancel());
  REQUIRE(controller.interrupted_id() != 0);
  // cools while under review
  run(controller, 4 * 3600);
  CHECK(controller.sent == Names{"cancelled"});
}

TEST_CASE("stopping and starting again within a second sends both, in order") {
  Controller controller;
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 60);
  CHECK(controller.cancel());
  REQUIRE(controller.start(SCHEDULE));
  run(controller, 1);
  CHECK(controller.sent == Names{"started", "cancelled", "started"});
}
