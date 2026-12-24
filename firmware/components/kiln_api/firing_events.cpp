#include "firing_events.h"

#include <algorithm>
#include <cmath>

namespace esphome::kiln_api {

const char *firing_event_name(FiringEvent event) {
  switch (event) {
    case FiringEvent::STARTED:
      return "started";
    case FiringEvent::RESUMED:
      return "resumed";
    case FiringEvent::HOLD_STARTED:
      return "hold_started";
    case FiringEvent::COMPLETED:
      return "completed";
    case FiringEvent::CANCELLED:
      return "cancelled";
    case FiringEvent::FAULT:
      return "fault";
    case FiringEvent::READY_TO_OPEN:
      return "ready_to_open";
  }
  return "";
}

void FiringEvents::add_(FiringEvent event) {
  auto &events = recorded_.events;
  if (recorded_.size == CAPACITY) {
    std::move(events.begin() + 1, events.end(), events.begin());
    recorded_.size--;
  }
  events[recorded_.size++] = event;
}

void FiringEvents::started() {
  awaiting_ready_ = false;
  add_(FiringEvent::STARTED);
}

void FiringEvents::resumed() {
  awaiting_ready_ = false;
  add_(FiringEvent::RESUMED);
}

void FiringEvents::hold_started() { add_(FiringEvent::HOLD_STARTED); }

void FiringEvents::ended(FiringOutcome outcome) {
  awaiting_ready_ = true;
  was_hot_ = false;
  add_(outcome == FiringOutcome::COMPLETED   ? FiringEvent::COMPLETED
       : outcome == FiringOutcome::CANCELLED ? FiringEvent::CANCELLED
                                             : FiringEvent::FAULT);
}

void FiringEvents::heater_fault() { add_(FiringEvent::FAULT); }

void FiringEvents::check_ready(bool idle, bool recent, float reading, float threshold) {
  if (!awaiting_ready_ || !idle || std::isnan(reading))
    return;
  if (reading > threshold) {
    was_hot_ = true;
  } else if (was_hot_) {
    awaiting_ready_ = false;
    if (recent)
      add_(FiringEvent::READY_TO_OPEN);
  }
}

FiringEvents::Batch FiringEvents::take() {
  const Batch batch = recorded_;
  recorded_.size = 0;
  return batch;
}

}  // namespace esphome::kiln_api
