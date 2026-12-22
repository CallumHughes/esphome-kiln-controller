#pragma once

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
  int64_t published_at_us = 0;
  // When the last finite value was published, 0 if there hasn't been one.
  int64_t valid_at_us = 0;

  void publish(float value, int64_t now_us) {
    temperature = value;
    published_at_us = now_us;
    if (std::isfinite(value))
      valid_at_us = now_us;
  }

  // No usable value for the whole timeout: heating must stop. Some sensors
  // publish NaN for a single failed read, which alone doesn't count.
  bool lost(int64_t now_us) const { return now_us - valid_at_us >= TIMEOUT_US; }

  // Round down so the advisory never outlives the publication.
  uint32_t remaining_ms(int64_t now_us) const {
    const int64_t age = now_us - published_at_us;
    if (!std::isfinite(temperature) || age < 0 || age >= TIMEOUT_US)
      return 0;
    return (TIMEOUT_US - age) / 1000;
  }
};

}  // namespace esphome::kiln_api
