#pragma once

// What the `event` platform (event.py) reports to Home Assistant. Plain C++17
// with no ESPHome includes. This only records events: KilnApi::update() sends
// them, on the main loop and without control_mutex_. It never affects control.
// Nothing is kept for later: ESPHome drops an event nobody is listening for.

#include <array>
#include <cstddef>
#include <cstdint>

#include "firing_store.h"

namespace esphome::kiln_api {

enum class FiringEvent : uint8_t {
  STARTED,
  RESUMED,
  HOLD_STARTED,
  COMPLETED,
  CANCELLED,
  FAULT,
  READY_TO_OPEN,
};
// Keep the names in step with EVENT_TYPES in event.py.
constexpr size_t FIRING_EVENT_COUNT = 7;
const char *firing_event_name(FiringEvent event);

class FiringEvents {
 public:
  static constexpr size_t CAPACITY = 8;
  struct Batch {
    std::array<FiringEvent, CAPACITY> events{};
    size_t size = 0;
    const FiringEvent *begin() const { return events.data(); }
    const FiringEvent *end() const { return events.data() + size; }
  };

  void started();
  void resumed();
  void hold_started();
  // call once the heater has been told to stop
  void ended(FiringOutcome outcome);
  // a fault switched off a heater that was on with no firing
  void heater_fault();
  // booted with the last firing's summary: the kiln may still be cooling
  void restored() { awaiting_ready_ = true; }

  // Call every second. `idle`: heater off, with no firing running or awaiting
  // review. `recent`: the last firing ended within 24 hours, as for the UI's
  // "Ready to open". `reading` is NaN without a recent one. Reports ready to
  // open once, as the kiln cools past the threshold, so a kiln that never got
  // hot, or a reboot once it's cool, reports nothing.
  void check_ready(bool idle, bool recent, float reading, float threshold);

  // The events since the last call, oldest first.
  Batch take();

 protected:
  void add_(FiringEvent event);

  // Events since the last take(), a second ago at most: HTTP handlers record
  // them on their own task. The oldest makes way if it's full.
  Batch recorded_;
  bool awaiting_ready_ = false;
  bool was_hot_ = false;
};

}  // namespace esphome::kiln_api
