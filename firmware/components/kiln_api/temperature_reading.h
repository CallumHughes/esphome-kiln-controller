#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace esphome::kiln_api {

// The PID can retain a finite value indefinitely after a failed sensor read.
// Only a sensor publication (including an unchanged value) refreshes it.
struct TemperatureReading {
  // Several poll intervals long, so normal polling never sees a valid reading
  // lapse between polls, yet short enough that a silent sensor soon reads as
  // unknown. Keep in step with `valid_for_ms` in packages/contract.
  static constexpr int64_t TIMEOUT_US = 30 * 1000000;
  float temperature = NAN;
  // Each time starts as expired, so nothing counts as recent after a boot.
  int64_t published_at_us = -TIMEOUT_US;
  // When the last finite value was published.
  int64_t valid_at_us = -TIMEOUT_US;
  // When the sensor itself last sent a finite value, before its filters.
  int64_t raw_at_us = -TIMEOUT_US;

  // The sensor's own reading. A `heartbeat` filter goes on publishing the last
  // value after the sensor stops, so publications alone don't show it's alive.
  void receive_raw(float value, int64_t now_us) {
    if (!std::isfinite(value))
      return;
    // Back after a loss: the filtered value may still be from before it, so
    // wait for the next one. Without such a filter it follows at once.
    if (now_us - raw_at_us >= TIMEOUT_US) {
      temperature = NAN;
      valid_at_us = -TIMEOUT_US;
    }
    raw_at_us = now_us;
  }

  // The filtered reading, which the PID uses.
  void publish(float value, int64_t now_us) {
    temperature = value;
    published_at_us = now_us;
    if (std::isfinite(value))
      valid_at_us = now_us;
  }

  // No usable value for the whole timeout, before or after the filters:
  // heating must stop. Some sensors publish NaN for a single failed read,
  // which alone doesn't count.
  bool lost(int64_t now_us) const { return now_us - std::min(valid_at_us, raw_at_us) >= TIMEOUT_US; }

  // Round down so the advisory never outlives the reading.
  uint32_t remaining_ms(int64_t now_us) const {
    const int64_t age = now_us - std::min(published_at_us, raw_at_us);
    if (!std::isfinite(temperature) || age < 0 || age >= TIMEOUT_US)
      return 0;
    return (TIMEOUT_US - age) / 1000;
  }
};

}  // namespace esphome::kiln_api
