#pragma once

// Firing schedule state machine. Plain C++17 with no ESPHome includes, so the
// host tests in firmware/test/ can build it on its own. KilnApi owns one and
// keeps the climate calls, logging and the pending-mode countdown.

#include <array>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace esphome {
namespace kiln_api {

// one schedule step: {ramp in °C per hour, target in °C, hold in minutes}
using ScheduleStep = std::array<int, 3>;

// Request limits. Keep them, and the reason strings in schedule_runner.cpp,
// in step with packages/contract.
constexpr int MIN_RAMP = 1;
constexpr int MAX_RAMP = 9999;
constexpr int MIN_TARGET = 1;
constexpr int MAX_TARGET = 1400;
constexpr int MIN_HOLD = 0;
constexpr int MAX_HOLD = 43200;

class ScheduleRunner {
 public:
  enum class Event {
    // nothing changed apart from (possibly) the target temperature
    NONE,
    // current_step() moved on, either straight after reaching a zero-hold
    // target or after a hold ran out. It can now equal steps().size(): the
    // next tick then returns FINISHED.
    STEP_ADVANCED,
    // the step's target was reached and its hold has begun
    HOLD_STARTED,
    // every step is done: turn the kiln off and reset()
    FINISHED,
  };

  // Reason the steps are rejected, or nullopt if they're accepted.
  static std::optional<std::string> validate(const std::vector<ScheduleStep> &steps);
  // Reason one step is rejected. Exposed so the JSON parser can check each
  // step as it reads it, and so report the first bad value in request order.
  static std::optional<std::string> validate_step(int ramp, int target, int hold);
  static const char *const EMPTY_SCHEDULE_REASON;

  // Load validated steps. The first step ramps from current_temp, rounded to
  // the nearest degree. The caller must also set the controller's target
  // temperature to current_temp before the first tick.
  void start(std::vector<ScheduleStep> steps, float current_temp);

  // Carry on a firing that a reset interrupted, at `step`. Every step,
  // including a hold, ramps on from where the kiln is now, at its own rate:
  // the caller sets the controller's target temperature to current_temp
  // first, as for start(). A `hold_left` above 0 means the step's hold had
  // begun with that many seconds still to run: once the step's target is
  // reached again, the hold lasts that long instead of the whole hold. Time
  // spent offline never counts as time at temperature. The caller checks
  // that `step` is in range and `hold_left` within the step's hold.
  void resume(std::vector<ScheduleStep> steps, int start_temperature, int step, int hold_left);

  // Forget the schedule. start_temperature() keeps its value, as it always has
  // in the /kiln/state JSON.
  void reset();

  // Advance one second. target_temp is the controller's current target; it is
  // updated in place while ramping and left alone otherwise.
  Event tick(float current_temp, float &target_temp);

  bool running() const { return !steps_.empty(); }
  const std::vector<ScheduleStep> &steps() const { return steps_; }
  int current_step() const { return current_step_; }
  // seconds of hold left, or -1 when not holding
  int remaining_hold() const { return remaining_hold_; }
  // Move the finished schedule into its summary without allocating at shutdown.
  std::vector<ScheduleStep> take_steps() { return std::move(steps_); }
  int start_temperature() const { return start_temperature_; }
  // seconds of hold a resumed step will run once back at its target, or -1
  int resumed_hold() const { return resumed_hold_; }

 protected:
  std::vector<ScheduleStep> steps_;
  int current_step_ = 0;
  int remaining_hold_ = -1;
  int start_temperature_ = 0;
  int resumed_hold_ = -1;
  std::optional<bool> return_heating_;
};

}  // namespace kiln_api
}  // namespace esphome
