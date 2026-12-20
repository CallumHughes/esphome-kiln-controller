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

  // Round down so the advisory never outlives the publication.
  uint32_t remaining_ms(int64_t now_us) const {
    const int64_t age = now_us - published_at_us;
    if (!std::isfinite(temperature) || age < 0 || age >= TIMEOUT_US)
      return 0;
    return (TIMEOUT_US - age) / 1000;
  }
};

}  // namespace esphome::kiln_api
