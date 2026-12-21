// check_recovery(): when an interrupted firing may be resumed.

#include <doctest/doctest.h>

#include <cmath>
#include <string>
#include <vector>

#include "firing_recovery.h"

using namespace esphome::kiln_api;

namespace {

constexpr uint32_t SAVED_AT = 1797630000;

InterruptedFiring firing() {
  FiringProgress progress;
  progress.id = 1;
  progress.sequence = 1;
  progress.step = 1;
  progress.phase = FiringPhase::HOLD;
  progress.hold_remaining = 600;
  progress.target_temperature = 1000;
  progress.temperature = 1000;
  progress.peak_temperature = 1001;
  progress.saved_at = SAVED_AT;
  return {{1, 1797600000, 21, "bisque", {{80, 600, 0}, {150, 1000, 15}}}, progress};
}

std::vector<std::string> reasons(const RecoveryCheck &check) { return {check.reasons.begin(), check.reasons.end()}; }

using Reasons = std::vector<std::string>;

}  // namespace

TEST_CASE("a short outage with the kiln still hot may resume") {
  RecoveryCheck check = check_recovery(firing(), SAVED_AT + 120, 990.0f, {});
  CHECK(check.eligible());
  CHECK(check.offline_seconds == 120u);
}

TEST_CASE("each reason to refuse, alone") {
  InterruptedFiring interrupted = firing();
  RecoveryLimits limits;
  uint32_t now = SAVED_AT + 60;
  float temperature = 1000.0f;
  Reasons expected;

  SUBCASE("no valid checkpoint") {
    interrupted.progress.reset();
    expected = {CHECKPOINT_DAMAGED};
  }
  SUBCASE("no reading") {
    temperature = NAN;
    expected = {SENSOR_NOT_READY};
  }
  SUBCASE("the clock isn't synced") {
    now = 0;
    expected = {TIME_UNAVAILABLE};
  }
  SUBCASE("the checkpoint was saved without a synced clock") {
    interrupted.progress->saved_at = 0;
    expected = {TIME_UNAVAILABLE};
  }
  SUBCASE("the clock is behind the checkpoint") {
    now = SAVED_AT - 1;
    expected = {TIME_UNAVAILABLE};
  }
  SUBCASE("the outage was too long") {
    now = SAVED_AT + limits.max_outage + 1;
    expected = {OUTAGE_TOO_LONG};
  }
  SUBCASE("the kiln cooled too far") {
    temperature = 1000.0f - limits.max_temperature_drop - 1;
    expected = {TEMPERATURE_DROPPED};
  }
  SUBCASE("the kiln warmed with the heater off") {
    temperature = 1000.0f + limits.max_temperature_rise + 1;
    expected = {TEMPERATURE_ROSE};
  }
  SUBCASE("the firing was already resumed") {
    interrupted.progress->resumes = 1;
    expected = {REPEATED_RESETS};
  }

  RecoveryCheck check = check_recovery(interrupted, now, temperature, limits);
  CHECK(reasons(check) == expected);
  CHECK_FALSE(check.eligible());
}

TEST_CASE("every reason that applies is reported, in a fixed order") {
  InterruptedFiring interrupted = firing();
  interrupted.progress->resumes = 3;
  RecoveryCheck check = check_recovery(interrupted, SAVED_AT + 7200, 500.0f, {});
  CHECK(reasons(check) == Reasons{OUTAGE_TOO_LONG, TEMPERATURE_DROPPED, REPEATED_RESETS});
  CHECK(check.offline_seconds == 7200u);

  // without a checkpoint, nothing else can be judged
  interrupted.progress.reset();
  check = check_recovery(interrupted, 0, NAN, {});
  CHECK(reasons(check) == Reasons{CHECKPOINT_DAMAGED, SENSOR_NOT_READY});
  CHECK_FALSE(check.offline_seconds);
}

TEST_CASE("a clock that syncs after boot makes a firing eligible") {
  CHECK(reasons(check_recovery(firing(), 0, 1000.0f, {})) == Reasons{TIME_UNAVAILABLE});
  CHECK(check_recovery(firing(), SAVED_AT + 30, 1000.0f, {}).eligible());
}

TEST_CASE("the limits are inclusive") {
  RecoveryLimits limits{600, 50, 10, 2};
  InterruptedFiring interrupted = firing();
  interrupted.progress->resumes = 1;
  CHECK(check_recovery(interrupted, SAVED_AT + 600, 950.0f, limits).eligible());
  CHECK(check_recovery(interrupted, SAVED_AT, 1010.0f, limits).eligible());
  CHECK(reasons(check_recovery(interrupted, SAVED_AT + 601, 949.5f, limits)) ==
        Reasons{OUTAGE_TOO_LONG, TEMPERATURE_DROPPED});
  CHECK(reasons(check_recovery(interrupted, SAVED_AT, 1010.5f, limits)) == Reasons{TEMPERATURE_ROSE});
  interrupted.progress->resumes = 2;
  CHECK(reasons(check_recovery(interrupted, SAVED_AT, 1000.0f, limits)) == Reasons{REPEATED_RESETS});
}

TEST_CASE("the resume count can't wrap") {
  auto interrupted = firing();
  RecoveryLimits limits;
  limits.max_resumes = UINT8_MAX;
  interrupted.progress->resumes = UINT8_MAX;
  CHECK(reasons(check_recovery(interrupted, SAVED_AT, 1000.0f, limits)) == Reasons{REPEATED_RESETS});
}

TEST_CASE("max_resumes 0 never allows a resume") {
  RecoveryLimits limits;
  limits.max_resumes = 0;
  CHECK(reasons(check_recovery(firing(), SAVED_AT, 1000.0f, limits)) == Reasons{REPEATED_RESETS});
}

TEST_CASE("reset reasons have names") {
  CHECK(std::string(reset_reason_name(ResetReason::POWER_ON)) == "power_on");
  CHECK(std::string(reset_reason_name(ResetReason::BROWNOUT)) == "brownout");
  CHECK(std::string(reset_reason_name(ResetReason::PANIC)) == "panic");
  CHECK(std::string(reset_reason_name(ResetReason::WATCHDOG)) == "watchdog");
  CHECK(std::string(reset_reason_name(ResetReason::SOFTWARE)) == "software");
  CHECK(std::string(reset_reason_name(ResetReason::EXTERNAL)) == "external");
  CHECK(std::string(reset_reason_name(ResetReason::UNKNOWN)) == "unknown");
}
