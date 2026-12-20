#pragma once

#include <cmath>
#include <cstdint>

namespace esphome::kiln_api {

// The PID can retain a finite value indefinitely after a failed sensor read.
// Only a sensor publication (including an unchanged value) refreshes it.
struct TemperatureReading {
  static constexpr int64_t TIMEOUT_US = 5 * 1000000;
  float temperature = NAN;
  int64_t published_at_us = 0;

  float value_at(int64_t now_us) const {
    return now_us - published_at_us < TIMEOUT_US && std::isfinite(temperature) ? temperature : NAN;
  }
};

}  // namespace esphome::kiln_api
