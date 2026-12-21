// FiringRecorder's behaviour, as far as the simulator shares it.
// apps/simulator/test/firing-recorder.test.ts has the same cases under the
// same names, and its parity.test.ts checks that. Flash faults, the byte
// format and the firmware's own hooks are in firing_recorder_flash_test.cpp.

#include <doctest/doctest.h>

#include "support/recorder_rig.h"

using namespace test;

TEST_CASE("sampling") {
  RecorderRig rig;

  SUBCASE("samples the firing every 60 s from its start") {
    rig.read = [](int64_t uptime) { return float(uptime - 1000); };
    rig.begin();
    CHECK(rig.samples() == Values{0});
    rig.run(60);
    CHECK(rig.samples() == Values{0});
    rig.run(1);
    CHECK(rig.samples() == Values{0, 60});
    rig.run(120);
    CHECK(rig.samples() == Values{0, 60, 120, 180});
    CHECK(rig.trace().interval == 60);
    CHECK_FALSE(rig.trace().cooling_started_after);
  }

  SUBCASE("rounds to tenths as a 32-bit float") {
    CHECK(to_tenths(28.330833f) == 283);
    CHECK(to_tenths(21) == 210);
    // 0.05 × 10 is exactly 0.5 as a float: halves round away from zero
    CHECK(to_tenths(0.05f) == 1);
    CHECK(to_tenths(-0.05f) == -1);
    // 0.35 as a float times 10 is 3.4999999 in doubles, but 3.5 in floats
    CHECK(to_tenths(0.35f) == 4);
    CHECK(to_tenths(-0.01f) == 0);
    CHECK(to_tenths(9999) == 32767);
    CHECK(to_tenths(-9999) == -32767);
    // past what a long holds
    CHECK(to_tenths(3e38f) == 32767);
    CHECK(to_tenths(-1e30f) == -32767);
  }

  SUBCASE("records no reading as null") {
    rig.read = [](int64_t uptime) { return uptime == 1060 ? NAN : uptime == 1120 ? INFINITY : 21.04f; };
    rig.begin();
    rig.run(181);
    CHECK(rig.samples() == Values{21, NIL, NIL, 21});
  }

  SUBCASE("records samples missed by a late tick as null") {
    rig.begin();
    rig.run(1);
    rig.uptime += 200;
    rig.run(1);
    CHECK(rig.samples() == Values{500, NIL, NIL, 500});
  }

  SUBCASE("keeps the even samples at twice the interval when full") {
    rig.read = [](int64_t uptime) { return float(uptime - 1000) / 60; };
    rig.begin();
    const int max = TRACE_FIRING_SAMPLES;
    rig.run((max - 1) * MINUTE + 1);
    CHECK(rig.trace().interval == 60);
    CHECK(rig.samples() == count(max));
    // the next is due 60 s later, and lands on the new interval
    rig.run(MINUTE);
    CHECK(rig.trace().interval == 120);
    CHECK(rig.samples() == count(max / 2 + 1, 0, 2));
    rig.run(2 * MINUTE);
    CHECK(rig.samples().back() == max + 2);
  }
}

TEST_CASE("since") {
  RecorderRig rig;

  SUBCASE("leaves out that many samples through the firing and then the cooling") {
    rig.read = [](int64_t uptime) { return 100 + float(uptime - 1000) / 60; };
    rig.begin();
    rig.run(150);
    rig.end();
    rig.run(241);
    auto check = [&](size_t since, const Values &firing, const Values &cooling) {
      CAPTURE(since);
      const FiringTrace trace = rig.recorder->trace(1, since);
      CHECK(values(trace.samples) == firing);
      CHECK(values(trace.cooling) == cooling);
      CHECK(trace.cooling_started_after == 150u);
    };
    check(0, {100, 101, 102}, {102.5, 104.5, 106.5});
    check(2, {102}, {102.5, 104.5, 106.5});
    check(3, {}, {102.5, 104.5, 106.5});
    check(4, {}, {104.5, 106.5});
    check(6, {}, {});
    check(1000, {}, {});
    check(UINT32_MAX, {}, {});
  }

  SUBCASE("serves nothing for a firing it doesn't hold") {
    rig.begin(2);
    for (uint32_t id : {1, 0}) {
      const FiringTrace trace = rig.trace(id);
      CHECK(trace.interval == 60);
      CHECK(trace.samples.size == 0);
      CHECK_FALSE(trace.cooling_started_after);
    }
  }
}

TEST_CASE("cooling") {
  RecorderRig rig;

  SUBCASE("samples every 120 s from the firing's end") {
    rig.begin();
    rig.run(90);
    rig.end();
    rig.run(241);
    CHECK(rig.samples() == Values{500, 500});
    CHECK(rig.trace().cooling_started_after == 90u);
    CHECK(rig.trace().cooling_interval == 120);
    CHECK(rig.cooling() == Values{500, 500, 500});
  }

  SUBCASE("stops after the first sample at or below ready_temperature") {
    rig.begin();
    rig.run(10);
    rig.read = [](int64_t uptime) { return uptime < 1250 ? 50.1f : 50.0f; };
    rig.end();
    rig.run(HOUR);
    CHECK(rig.cooling() == Values{50.1, 50.1, 50});
  }

  SUBCASE("takes one sample when the kiln is already cool") {
    rig.read = [](int64_t) { return 20.0f; };
    rig.begin();
    rig.end();
    rig.run(HOUR);
    CHECK(rig.trace().cooling_started_after == 0u);
    CHECK(rig.cooling() == Values{20});
  }

  SUBCASE("doesn't stop on a missing reading") {
    rig.begin();
    rig.read = [](int64_t) { return NAN; };
    rig.end();
    rig.run(241);
    CHECK(rig.cooling() == nulls(3));
  }

  SUBCASE("stops after 24 hours") {
    rig.begin();
    rig.end();
    rig.run(DAY + HOUR);
    CHECK(rig.cooling().size() == TRACE_COOLING_SAMPLES);
  }
}

TEST_CASE("a new start") {
  RecorderRig rig;

  SUBCASE("clears the old trace and stops its cooling") {
    rig.begin();
    rig.run(10);
    rig.end();
    rig.run(HOUR);
    rig.read = [](int64_t) { return 80.0f; };
    rig.begin(2);
    rig.run(61);
    CHECK(rig.samples(2) == Values{80, 80});
    CHECK_FALSE(rig.trace(2).cooling_started_after);
    CHECK(rig.samples(1).empty());
  }

  SUBCASE("erases the old chunks from the highest slot down and never serves them") {
    rig.begin();
    rig.run(2 * HOUR);
    rig.end();
    rig.run(HOUR);
    std::vector<size_t> keys;
    for (const auto &record : rig.flash.records)
      keys.push_back(record.first);
    CHECK(keys == std::vector<size_t>{0, 1, 2, 3, 4, 5, 6, 7, 240, 241, 242, 243, 244});
    rig.begin(2);
    // cut before the sweep is done: the old chunks left are not firing 2's
    rig.run(3);
    CHECK(rig.flash.erased == std::vector<size_t>{244, 243, 242});
    rig.power_cut(60, interrupted(2, rig.now));
    CHECK(rig.samples(2).empty());
    // and the sweep carries on after the reset
    rig.run(20);
    CHECK(rig.flash.records.empty());
  }

  SUBCASE("skips slots the new firing has reused while erasing") {
    rig.begin();
    rig.run(80 * HOUR);
    const size_t old = rig.flash.records.size();
    rig.begin(2);
    // stopped within the sweep, so slot 0 is written before it gets there
    rig.run(5);
    rig.end();
    rig.run(400);
    CHECK(rig.flash.erased.size() == old - 1);
    CHECK(std::count(rig.flash.erased.begin(), rig.flash.erased.end(), 0u) == 0);
    const auto left = rig.chunks();
    REQUIRE(left.size() == 1);
    CHECK(left[0].id == 2);
  }
}

TEST_CASE("flash") {
  RecorderRig rig;

  SUBCASE("writes nothing from begin, resume, end or discard") {
    rig.begin();
    rig.run(20 * MINUTE);
    const size_t before = rig.operations();
    rig.end();
    rig.power_cut(60, interrupted(1, NOW));
    rig.recorder->resume(rig.uptime, rig.now, NOW, rig.now - 60);
    rig.power_cut(60, interrupted(1, NOW));
    rig.recorder->discard();
    rig.begin(2);
    CHECK(rig.operations() == before);
  }

  SUBCASE("does at most one operation per service call") {
    rig.begin();
    CHECK(rig.run_counting(31 * HOUR) == 1);
    rig.end();
    CHECK(rig.run_counting(2 * HOUR) == 1);
    rig.begin(2);
    CHECK(rig.run_counting(HOUR) == 1);
  }

  SUBCASE("writes nothing for a firing whose record wasn't saved") {
    rig.begin(1, false);
    rig.run(HOUR);
    rig.end();
    rig.run(HOUR);
    CHECK(rig.operations() == 0);
    CHECK(rig.samples().size() == 60);
    CHECK(rig.cooling().size() == 30);
  }

  SUBCASE("keeps recording in RAM once the slots run out, and says so once") {
    rig.begin();
    rig.run(5 * DAY);
    CHECK(rig.warnings.empty());
    CHECK(rig.flash.records.size() == 240);
    rig.run(2 * DAY);
    CHECK(rig.warnings.size() == 1);
    CHECK(rig.flash.records.size() == 240);
    const Values samples = rig.samples();
    CHECK(samples.size() == 7 * DAY / rig.trace().interval);
    CHECK(std::count(samples.begin(), samples.end(), NIL) == 0);
  }
}

TEST_CASE("a power cut while firing") {
  RecorderRig rig;

  SUBCASE("loses only the samples not yet written") {
    rig.read = [](int64_t uptime) { return float(uptime); };
    rig.begin();
    rig.run(40 * MINUTE);
    Values before = rig.samples();
    REQUIRE(before.size() == 40);
    before.resize(30);
    rig.power_cut(60, interrupted(1, NOW));
    CHECK(rig.samples() == before);
    CHECK(rig.trace().interval == 60);
    CHECK_FALSE(rig.trace().cooling_started_after);
    // nothing is sampled until it's resumed
    rig.run(HOUR);
    CHECK(rig.samples().size() == 30);
  }

  SUBCASE("fills the gap with nulls and carries on when resumed") {
    rig.begin();
    // 21 samples, 15 of them written
    rig.run(20 * MINUTE + 1);
    rig.power_cut(299, interrupted(1, NOW));
    rig.run(30);
    // 25 min 30 s after the start
    rig.recorder->resume(rig.uptime, rig.now, NOW, NOW + 20 * MINUTE);
    CHECK(rig.samples() == join({count(15, 500, 0), nulls(11)}));
    rig.run(30);
    CHECK(rig.samples().size() == 26);
    rig.run(1);
    CHECK(rig.samples() == join({count(15, 500, 0), nulls(11), {500}}));
    rig.run(14 * MINUTE);
    // the nulls aren't written, and a second cut still reads them as null
    const auto written = rig.chunks();
    REQUIRE(written.size() == 2);
    CHECK(written[0].offset == 0);
    CHECK(written[1].offset == 26);
    const Values before = rig.samples();
    rig.power_cut(60, interrupted(1, NOW));
    CHECK(rig.samples() == before);
  }

  SUBCASE("resumes from the last sample plus the outage when the start wasn't timed") {
    rig.begin();
    rig.run(20 * MINUTE);
    const uint32_t saved_at = rig.now;
    rig.power_cut(300, interrupted(1, 0));
    rig.recorder->resume(rig.uptime, rig.now, 0, saved_at);
    rig.run(1);
    // the last written sample is at 14 min, so this one is at 19 min
    CHECK(rig.samples() == join({count(15, 500, 0), nulls(4), {500}}));
  }

  SUBCASE("never goes back over recorded samples when the clock was set back") {
    rig.begin();
    rig.run(20 * MINUTE);
    rig.power_cut(0, interrupted(1, NOW));
    uint32_t now = NOW + 60, saved_at = NOW + 30;
    rig.recorder->resume(rig.uptime, now, NOW, saved_at);
    rig.run(MINUTE);
    CHECK(rig.samples().size() == 15);
    rig.run(1);
    CHECK(rig.samples().size() == 16);
  }

  SUBCASE("rebuilds a thinned trace at the coarsest interval") {
    rig.read = [](int64_t uptime) { return float(uptime - 1000) / 60; };
    rig.begin();
    rig.run(31 * HOUR);
    Values before = rig.samples();
    CHECK(rig.trace().interval == 120);
    rig.power_cut(60, interrupted(1, NOW));
    CHECK(rig.trace().interval == 120);
    REQUIRE(rig.samples().size() == 930);
    before.resize(930);
    CHECK(rig.samples() == before);
  }

  SUBCASE("writes the part chunk of a full trace before thinning it") {
    rig.read = [](int64_t uptime) { return float(uptime % 1000) / 10; };
    rig.begin();
    rig.run(20 * MINUTE);
    rig.power_cut(5 * MINUTE + 30, interrupted(1, NOW));
    // chunks now start at sample 26, so the last before thinning is short
    rig.recorder->resume(rig.uptime, rig.now, NOW, rig.now);
    rig.run(1799 * MINUTE + 31 - (25 * MINUTE + 30));
    const Values before = rig.samples();
    REQUIRE(before.size() == 1800);
    rig.power_cut(0, interrupted(1, NOW));
    CHECK(rig.samples() == before);
  }

  SUBCASE("thins while filling a gap past a full trace") {
    rig.begin();
    rig.run(1799 * MINUTE + 1);
    rig.power_cut(10 * MINUTE, interrupted(1, NOW));
    CHECK(rig.samples().size() == 1800);
    rig.recorder->resume(rig.uptime, rig.now, NOW, rig.now);
    CHECK(rig.trace().interval == 120);
    CHECK(rig.samples() == join({count(900, 500, 0), nulls(5)}));
  }

  SUBCASE("reads a missing chunk as null") {
    rig.begin();
    rig.run(45 * MINUTE);
    rig.flash.records.erase(1);
    rig.power_cut(60, interrupted(1, NOW));
    CHECK(rig.samples() == join({count(15, 500, 0), nulls(15), count(15, 500, 0)}));
  }

  SUBCASE("is forgotten when the firing is discarded") {
    rig.begin();
    rig.run(20 * MINUTE);
    rig.power_cut(60, interrupted(1, NOW));
    rig.recorder->discard();
    rig.run(HOUR);
    CHECK(rig.samples().empty());
    CHECK_FALSE(rig.trace().cooling_started_after);
  }
}

TEST_CASE("a power cut while cooling") {
  RecorderRig rig;
  // 10 min of firing, then 13 min of cooling: 7 cooling samples, 6 written
  uint32_t ended_at = 0;
  auto cool = [&] {
    rig.begin();
    rig.run(10 * MINUTE);
    rig.end();
    ended_at = rig.now;
    rig.run(13 * MINUTE);
  };

  SUBCASE("keeps the whole firing and carries on cooling once the clock syncs") {
    cool();
    rig.synced = false;
    rig.power_cut(5 * MINUTE, ended(1, NOW, ended_at));
    rig.run(30);
    CHECK(rig.samples() == count(10, 500, 0));
    CHECK(rig.trace().cooling_started_after == 600u);
    CHECK(rig.cooling() == count(6, 500, 0));
    rig.synced = true;
    // 18 min 30 s after the end
    rig.run(1);
    CHECK(rig.cooling() == join({count(6, 500, 0), nulls(4)}));
    rig.run(90);
    CHECK(rig.cooling() == join({count(6, 500, 0), nulls(4), {500}}));
  }

  SUBCASE("stays as recorded when the end wasn't timed") {
    rig.synced = false;
    cool();
    rig.synced = true;
    rig.power_cut(MINUTE, ended(1, 0, 0));
    rig.run(HOUR);
    CHECK(rig.trace().cooling_started_after == 600u);
    CHECK(rig.cooling() == count(6, 500, 0));
  }

  SUBCASE("doesn't carry on once the kiln had cooled") {
    rig.begin();
    rig.run(10);
    rig.read = [](int64_t) { return 40.0f; };
    rig.end();
    ended_at = rig.now;
    rig.run(2);
    rig.power_cut(MINUTE, ended(1, NOW, ended_at));
    rig.run(HOUR);
    CHECK(rig.cooling() == Values{40});
  }

  SUBCASE("doesn't carry on after 24 hours") {
    cool();
    rig.power_cut(DAY, ended(1, NOW, ended_at));
    rig.run(HOUR);
    CHECK(rig.cooling().size() == 6);
  }

  SUBCASE("works out when the firing ended if no chunk says") {
    rig.begin();
    rig.run(20 * MINUTE);
    rig.end();
    // cut before the last part chunk is written
    rig.power_cut(0, ended(1, NOW, rig.now));
    CHECK(rig.samples() == join({count(15, 500, 0), nulls(5)}));
    CHECK(rig.trace().cooling_started_after == 1200u);
    CHECK(rig.cooling().empty());
    rig.run(1);
    CHECK(rig.cooling() == Values{500});
    rig.power_cut(0, ended(1, 0, 0));
    CHECK_FALSE(rig.trace().cooling_started_after);
  }
}

TEST_CASE("records a whole firing and its cooling without a synced clock") {
  RecorderRig rig;
  rig.synced = false;
  rig.begin();
  rig.run(5 * MINUTE);
  rig.end();
  rig.run(5 * MINUTE);
  CHECK(rig.trace().interval == 60);
  CHECK(rig.samples() == count(5, 500, 0));
  CHECK(rig.trace().cooling_started_after == 300u);
  CHECK(rig.cooling() == Values{500, 500, 500});
}
