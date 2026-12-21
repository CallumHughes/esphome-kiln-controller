// FiringRecorder's behaviour, as far as the simulator shares it.
// apps/simulator/test/firing-recorder.test.ts has the same cases under the
// same names, and its parity.test.ts checks that. Flash faults, the byte
// format and the firmware's own hooks are in firing_recorder_flash_test.cpp.

#include <doctest/doctest.h>

#include "support/recorder_rig.h"

using namespace test;

namespace {

void check_empty(const FiringTrace &trace) {
  CHECK(trace.interval == 60);
  CHECK(trace.samples.size == 0);
  CHECK_FALSE(trace.cooling_started_after);
  CHECK_FALSE(trace.more);
}

}  // namespace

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
      const FiringTrace trace = rig.recorder->trace({1, NOW, rig.snapshot}, since);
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
    for (uint32_t id : {1, 0})
      check_empty(rig.recorder->trace({id, NOW, rig.snapshot}));
  }

  SUBCASE("serves nothing for the same id with a different start") {
    rig.begin();
    CHECK(values(rig.recorder->trace({1, NOW, rig.snapshot}).samples) == Values{500});
    check_empty(rig.recorder->trace({1, NOW + 1, rig.snapshot}));
    check_empty(rig.recorder->trace({1, 0, rig.snapshot}));
    rig.run(20 * MINUTE);
    rig.power_cut(60, interrupted(1, NOW));
    CHECK(rig.recorder->trace({1, NOW, rig.snapshot}).samples.size == 15);
    check_empty(rig.recorder->trace({1, NOW + 1, rig.snapshot}));
  }
}

TEST_CASE("paging") {
  RecorderRig rig;
  constexpr int PAGE = TRACE_PAGE_SAMPLES;
  auto minutes = [](int64_t uptime) { return 100 + float(uptime - 1000) / 60; };
  auto check = [&](size_t since, const Values &firing, const Values &cooling, bool more) {
    CAPTURE(since);
    const FiringTrace page = rig.recorder->trace({1, NOW, rig.snapshot}, since);
    CHECK(values(page.samples) == firing);
    CHECK(values(page.cooling) == cooling);
    CHECK(page.more == more);
  };

  SUBCASE("caps a page at 480 samples and says when more remain") {
    rig.read = minutes;
    rig.begin();
    rig.run((PAGE - 1) * MINUTE + 1);
    // exactly a page: nothing remains
    check(0, count(PAGE, 100), {}, false);
    rig.run(MINUTE);
    check(0, count(PAGE, 100), {}, true);
    check(1, count(PAGE, 101), {}, false);
    check(PAGE, {100 + PAGE}, {}, false);
  }

  SUBCASE("has no more past the end") {
    rig.begin();
    rig.run(600 * MINUTE);
    for (size_t since : {size_t(600), size_t(601), size_t(UINT32_MAX)})
      check(since, {}, {}, false);
  }

  SUBCASE("leaves the cooling empty until the firing's samples are done") {
    rig.begin();
    rig.run((PAGE - 1) * MINUTE + 1);
    rig.end();
    // the firing fills the page exactly, and the cooling's first remains
    check(0, count(PAGE, 500, 0), {}, true);
    CHECK(rig.recorder->trace({1, NOW, rig.snapshot}).cooling_started_after == uint32_t((PAGE - 1) * MINUTE + 1));
    check(PAGE, {}, {500}, false);
  }

  SUBCASE("ends the firing and begins the cooling in one page") {
    rig.read = minutes;
    rig.begin();
    rig.run(500 * MINUTE - 30);
    rig.end();
    rig.run(20 * HOUR);
    check(PAGE, count(20, 100 + PAGE), count(PAGE - 20, 599.5, 2), true);
    check(2 * PAGE, {}, count(600 + 500 - 2 * PAGE, 599.5 + 2 * 460, 2), false);
  }

  SUBCASE("reads the longest record in six pages") {
    rig.begin();
    rig.run(1799 * MINUTE + 1);
    rig.end();
    rig.run(DAY);
    check(0, count(480, 500, 0), {}, true);
    check(PAGE, count(480, 500, 0), {}, true);
    check(2 * PAGE, count(480, 500, 0), {}, true);
    check(3 * PAGE, count(360, 500, 0), count(120, 500, 0), true);
    check(4 * PAGE, {}, count(480, 500, 0), true);
    check(5 * PAGE, {}, count(120, 500, 0), false);
  }
}

TEST_CASE("the end of a firing") {
  RecorderRig rig;

  SUBCASE("takes the end's reading for a sample due exactly then") {
    rig.read = [](int64_t uptime) { return float(uptime); };
    rig.begin();
    rig.run(120);
    CHECK(rig.samples() == Values{1000, 1060});
    rig.end();
    CHECK(rig.samples() == Values{1000, 1060, 1120});
    CHECK(rig.cooling() == Values{1120});
  }

  SUBCASE("doesn't take that sample twice") {
    rig.begin();
    rig.run(120);
    // the tick at the end sampled before the end came
    rig.recorder->service(rig.uptime, rig.now, 400);
    rig.end();
    CHECK(rig.samples() == Values{500, 500, 400});
  }

  SUBCASE("leaves samples missed before the end null") {
    rig.begin();
    rig.run(1);
    rig.uptime = 1000 + 150;
    rig.end();
    CHECK(rig.samples() == Values{500, NIL, NIL});

    RecorderRig exact;
    exact.begin();
    exact.run(1);
    exact.uptime = 1000 + 180;
    exact.end();
    CHECK(exact.samples() == Values{500, NIL, NIL, 500});
  }

  SUBCASE("thins a full trace for a sample due exactly then") {
    rig.begin();
    rig.run(1800 * MINUTE);
    REQUIRE(rig.samples().size() == 1800);
    rig.end();
    CHECK(rig.trace().interval == 120);
    CHECK(rig.samples() == count(901, 500, 0));
  }

  SUBCASE("keeps the same number of samples after a reset") {
    for (int seconds : {1199, 1200, 1201, 1259}) {
      CAPTURE(seconds);
      RecorderRig r;
      r.begin();
      r.run(seconds);
      // the last samples are null, so they're never written
      r.read = [](int64_t) { return NAN; };
      r.end();
      const uint32_t ended_at = r.now;
      const size_t before = r.samples().size();
      CHECK(before == size_t(seconds / MINUTE + 1));
      r.run(1);
      r.power_cut(0, ended(1, NOW, ended_at));
      CHECK(r.samples().size() == before);
      // and with the part chunk lost too
      r.flash.records.erase(1);
      r.power_cut(0, ended(1, NOW, ended_at));
      CHECK(r.samples().size() == before);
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

TEST_CASE("a late tick at the end of the cooling") {
  RecorderRig rig;

  SUBCASE("still takes the last sample, and no more") {
    rig.begin();
    rig.end();
    rig.run(HOUR);
    rig.read = [](int64_t) { return 90.0f; };
    rig.uptime += 2 * DAY;
    rig.run(HOUR);
    CHECK(rig.cooling() == join({count(30, 500, 0), nulls(TRACE_COOLING_SAMPLES - 31), {90}}));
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
    CHECK(keys == std::vector<size_t>{0, 1, 2, 3, 4, 5, 6, 7, 8, 240, 241, 242, 243, 244});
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
    REQUIRE(left.size() == 2);
    // and the cooling's first sample
    CHECK(left[0].id == 2);
    CHECK(left[1].id == 2);
  }

  SUBCASE("ignores another firing's chunks under the same id") {
    rig.read = [](int64_t) { return 700.0f; };
    rig.begin();
    rig.run(HOUR);
    rig.end();
    rig.run(HOUR);
    // its records were lost, so the next firing is given its id
    rig.snapshot = 2;
    rig.read = [](int64_t) { return 25.0f; };
    rig.begin();
    rig.run(1);
    const uint32_t started = rig.started_at;
    rig.power_cut(MINUTE, interrupted(1, started));
    CHECK(rig.samples().empty());
    rig.resume(started, rig.now);
    rig.run(20 * MINUTE);
    rig.end();
    const uint32_t ended_at = rig.now;
    rig.run(1);
    rig.power_cut(0, ended(1, started, ended_at));
    const Values samples = rig.samples();
    CHECK(std::count(samples.begin(), samples.end(), 700) == 0);
    CHECK(std::count(samples.begin(), samples.end(), 25) > 0);
    CHECK(rig.cooling().empty());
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
    rig.resume(NOW, rig.now - 60);
    rig.power_cut(60, interrupted(1, NOW));
    rig.discard();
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
    CHECK(rig.samples().size() == 61);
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
    rig.resume(NOW, NOW + 20 * MINUTE);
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
    rig.resume(0, saved_at);
    rig.run(1);
    // the last written sample is at 14 min, so this one is at 19 min
    CHECK(rig.samples() == join({count(15, 500, 0), nulls(4), {500}}));
  }

  SUBCASE("never goes back over recorded samples when the clock was set back") {
    rig.begin();
    rig.run(20 * MINUTE);
    rig.power_cut(0, interrupted(1, NOW));
    uint32_t now = NOW + 60, saved_at = NOW + 30;
    rig.resume(NOW, saved_at, now);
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
    rig.resume(NOW, rig.now);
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
    rig.resume(NOW, rig.now);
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
    rig.discard();
    rig.run(HOUR);
    CHECK(rig.samples().empty());
    CHECK_FALSE(rig.trace().cooling_started_after);
  }
}

TEST_CASE("a power cut while cooling") {
  RecorderRig rig;
  // 10 min of firing, then 15 min of cooling: 8 cooling samples, 7 written
  uint32_t ended_at = 0;
  auto cool = [&] {
    rig.begin();
    rig.run(10 * MINUTE);
    rig.end();
    ended_at = rig.now;
    rig.run(15 * MINUTE);
  };

  SUBCASE("keeps the whole firing and carries on cooling once the clock syncs") {
    cool();
    rig.synced = false;
    rig.power_cut(5 * MINUTE, ended(1, NOW, ended_at));
    rig.run(30);
    CHECK(rig.samples() == count(11, 500, 0));
    CHECK(rig.trace().cooling_started_after == 600u);
    CHECK(rig.cooling() == count(7, 500, 0));
    rig.synced = true;
    // 20 min 30 s after the end
    rig.run(1);
    CHECK(rig.cooling() == join({count(7, 500, 0), nulls(4)}));
    rig.run(90);
    CHECK(rig.cooling() == join({count(7, 500, 0), nulls(4), {500}}));
  }

  SUBCASE("stays as recorded when the end wasn't timed") {
    rig.synced = false;
    cool();
    rig.synced = true;
    rig.power_cut(MINUTE, ended(1, 0, 0));
    rig.run(HOUR);
    CHECK(rig.trace().cooling_started_after == 600u);
    CHECK(rig.cooling() == count(7, 500, 0));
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
    CHECK(rig.cooling().size() == 7);
  }

  SUBCASE("never goes back over the cooling's samples when the clock was set back") {
    cool();
    // the last written sample is at 12 min, and the clock says 1 min
    rig.power_cut(0, ended(1, NOW, ended_at));
    rig.now = ended_at + MINUTE;
    rig.run(2 * MINUTE);
    CHECK(rig.cooling() == count(7, 500, 0));
    rig.run(1);
    CHECK(rig.cooling() == count(8, 500, 0));
  }

  SUBCASE("leaves a full 24 hours as it was") {
    rig.begin();
    rig.end();
    ended_at = rig.now;
    rig.run(DAY - 30);
    const Values full = count(TRACE_COOLING_SAMPLES, 500, 0);
    rig.power_cut(0, ended(1, NOW, ended_at));
    CHECK(rig.cooling() == full);
    rig.read = [](int64_t) { return 80.0f; };
    rig.run(HOUR);
    CHECK(rig.cooling() == full);
  }

  SUBCASE("works out when the firing ended if no chunk says") {
    rig.begin();
    rig.run(20 * MINUTE);
    rig.end();
    // cut before the last part chunk is written
    ended_at = rig.now;
    rig.power_cut(0, ended(1, 0, 0));
    CHECK_FALSE(rig.trace().cooling_started_after);
    rig.power_cut(0, ended(1, NOW, ended_at));
    CHECK(rig.samples() == join({count(15, 500, 0), nulls(6)}));
    CHECK(rig.trace().cooling_started_after == 1200u);
    CHECK(rig.cooling().empty());
    rig.run(1);
    CHECK(rig.cooling() == Values{500});
  }

  SUBCASE("knows when the firing ended from the cooling's first sample") {
    for (float last : {500.0f, NAN}) {
      CAPTURE(last);
      // the clock syncs during the firing, too late to time its start
      RecorderRig r;
      r.synced = false;
      r.begin();
      r.run(5 * MINUTE);
      r.synced = true;
      // every firing sample is already written, so no part chunk holds the end
      r.run(9 * MINUTE + 50);
      REQUIRE(r.flash.records.size() == 1);
      r.read = [last](int64_t) { return last; };
      r.end();
      const uint32_t end = r.now;
      r.run(1);
      CHECK(r.flash.records.size() == 2);
      r.read = [](int64_t) { return 450.0f; };
      r.run(5 * MINUTE);
      r.power_cut(MINUTE, ended(1, 0, end));
      const Values first = {std::isnan(last) ? NIL : 500};
      CHECK(r.trace().cooling_started_after == 890u);
      CHECK(r.cooling() == first);
      r.run(20 * MINUTE);
      CHECK(r.cooling() == join({first, nulls(3), count(10, 450, 0)}));
    }
  }

  SUBCASE("has room in flash for 24 hours of cooling") {
    rig.begin();
    rig.end();
    rig.run(DAY);
    CHECK(rig.warnings.empty());
    size_t used = 0;
    for (const auto &record : rig.flash.records)
      used += record.first >= TRACE_FIRING_SLOTS;
    CHECK(used == TRACE_COOLING_SLOTS);
  }
}

// The end at 10 min couldn't be saved, so after a reset the firing is offered
// again, resumed and ends again at 40 min, while cooling chunks of the first
// end are still in flash.
TEST_CASE("cooling left from an earlier end of the same firing") {
  RecorderRig rig;
  rig.read = [](int64_t) { return 900.0f; };
  rig.begin();
  rig.run(10 * MINUTE + 30);
  rig.end();
  rig.run(20 * MINUTE);
  REQUIRE(rig.flash.records.count(240) == 1);
  REQUIRE(rig.flash.records.rbegin()->first == 241);
  const RecordBytes first = rig.flash.records.at(240), second = rig.flash.records.at(241);
  rig.power_cut(0, interrupted(1, NOW));

  // resumes at 30 min 30 s, ends and cools for `cooling` seconds
  uint32_t ended_at = 0;
  auto end_again = [&](int cooling) {
    rig.resume(NOW, rig.now);
    rig.run(9 * MINUTE + 30);
    rig.read = [](int64_t) { return 700.0f; };
    rig.end();
    ended_at = rig.now;
    rig.run(cooling);
  };
  auto chunk_at = [&](size_t slot) {
    TraceChunk chunk;
    REQUIRE(decode_trace_chunk(rig.flash.records.at(slot), chunk));
    return chunk;
  };
  // the second end's part firing chunk, the only one that knows that end
  auto lose_part_chunk = [&] {
    auto after = rig.flash.records.lower_bound(TRACE_FIRING_SLOTS);
    REQUIRE(after != rig.flash.records.begin());
    rig.flash.records.erase(std::prev(after));
  };

  SUBCASE("isn't served while the firing awaits review") {
    CHECK_FALSE(rig.trace().cooling_started_after);
    CHECK(rig.cooling().empty());
  }

  SUBCASE("is ignored after the new cooling, and its slot used next") {
    end_again(13 * MINUTE);
    // it outlived the sweep, in the slot after the new chunks
    TraceChunk stale;
    REQUIRE(decode_trace_chunk(second, stale));
    stale.offset = 7;
    encode_trace_chunk(stale, rig.flash.records[242]);
    rig.power_cut(0, ended(1, NOW, ended_at));
    CHECK(rig.trace().cooling_started_after == uint32_t(40 * MINUTE));
    CHECK(rig.cooling() == count(7, 700, 0));
    rig.run(15 * MINUTE);
    CHECK(chunk_at(242).cooling_offset == uint32_t(40 * MINUTE));
    CHECK(chunk_at(242).offset == 7);
    CHECK(rig.cooling() == count(14, 700, 0));
  }

  SUBCASE("is ignored when the power goes before the new cooling's first chunk") {
    // long enough to write the part firing chunk, which knows the new end
    end_again(1);
    // the sweep's erases failed
    rig.flash.records[240] = first;
    rig.flash.records[241] = second;
    rig.power_cut(0, ended(1, NOW, ended_at));
    CHECK(rig.trace().cooling_started_after == uint32_t(40 * MINUTE));
    CHECK(rig.cooling().empty());
    CHECK(rig.samples().size() == 41);
    // the new cooling carries on, and uses its slot
    rig.run(12 * MINUTE);
    CHECK(rig.cooling() == join({nulls(1), count(6, 700, 0)}));
    CHECK(chunk_at(240).cooling_offset == uint32_t(40 * MINUTE));
  }

  SUBCASE("gives way to new cooling in a later slot") {
    end_again(13 * MINUTE);
    // the new cooling's first write failed, as did the sweep's erases
    rig.flash.records[240] = first;
    // and no firing chunk knows the new end
    lose_part_chunk();
    rig.power_cut(0, ended(1, NOW, ended_at));
    CHECK(rig.trace().cooling_started_after == uint32_t(40 * MINUTE));
    CHECK(rig.cooling() == join({nulls(1), count(6, 700, 0)}));
  }

  SUBCASE("gives way to a later end that only a cooling chunk knows") {
    end_again(11 * MINUTE);
    lose_part_chunk();
    rig.power_cut(0, ended(1, NOW, ended_at));
    CHECK(rig.trace().cooling_started_after == uint32_t(40 * MINUTE));
    CHECK(rig.samples().size() == 41);
  }
}

// A stop that couldn't be saved leaves its time in flash. After a reset the
// firing is offered again, resumed, and ends again.
TEST_CASE("a second end of the same firing") {
  RecorderRig rig;
  // fires for `first` seconds, stops and cools for a little, then resumes
  auto stop_then_resume = [&](int first, uint32_t resume_at, bool synced = true) {
    rig.synced = synced;
    rig.begin();
    rig.run(first);
    rig.end();
    rig.run(20);
    const uint32_t started_at = rig.started_at;
    rig.power_cut(0, interrupted(1, started_at));
    // this can also set the clock back
    rig.now = NOW + resume_at;
    rig.synced = true;
    rig.resume(started_at, NOW + first);
  };
  auto reboot = [&](uint32_t ended_at) { rig.power_cut(0, ended(1, rig.started_at, ended_at)); };

  SUBCASE("is timed by the clock if none of its chunks were written") {
    stop_then_resume(600, 701);
    rig.run(9);
    rig.end();
    CHECK(rig.trace().cooling_started_after == 710u);
    CHECK(rig.samples().size() == 12);
    reboot(rig.now);
    CHECK(rig.trace().cooling_started_after == 710u);
    CHECK(rig.cooling().empty());
    CHECK(rig.samples().size() == 12);
  }

  SUBCASE("keeps the samples from before the first") {
    stop_then_resume(1200, 1300);
    rig.run(7861 - 1300);
    rig.end();
    Values before = rig.samples();
    CHECK(before.size() == 132);
    reboot(rig.now);
    CHECK(rig.trace().cooling_started_after == 7861u);
    Values after = rig.samples();
    REQUIRE(after.size() == 132);
    // 1200 is only in the first stop's part chunk
    before.resize(21);
    after.resize(21);
    CHECK(after == before);
    CHECK(after[20] == 500);
  }

  SUBCASE("can be earlier than the first if the clock was set back") {
    stop_then_resume(659, 551);
    rig.read = [](int64_t) { return 560.0f; };
    rig.run(9);
    rig.end();
    const uint32_t ended_at = rig.now;
    CHECK(rig.trace().cooling_started_after == 609u);
    rig.run(2);
    reboot(ended_at);
    CHECK(rig.trace().cooling_started_after == 609u);
    CHECK(rig.cooling() == Values{560});
    CHECK(rig.samples().size() == 11);
  }

  SUBCASE("is never before the last sample") {
    stop_then_resume(659, 551);
    rig.run(9);
    rig.end();
    // none of its chunks were written, and the clock says 560 s
    reboot(rig.now);
    CHECK(rig.trace().cooling_started_after == 600u);
    CHECK(rig.cooling().empty());
    CHECK(rig.samples().size() == 11);
  }

  SUBCASE("has no cooling if nothing says when it was") {
    stop_then_resume(600, 701, false);
    rig.run(9);
    rig.end();
    reboot(rig.now);
    CHECK_FALSE(rig.trace().cooling_started_after);
    CHECK(rig.samples() == count(11, 500, 0));
  }

  SUBCASE("keeps its cooling through more than one reset") {
    // untimed, so only a chunk knows when it ended
    stop_then_resume(600, 701, false);
    rig.run(9);
    rig.end();
    const uint32_t ended_at = rig.now;
    rig.run(13 * MINUTE);
    reboot(ended_at);
    rig.run(12 * MINUTE);
    reboot(ended_at);
    CHECK(rig.trace().cooling_started_after == 710u);
    CHECK(rig.cooling() == count(13, 500, 0));
  }

  SUBCASE("believes no chunk when the resume count is lost") {
    for (bool synced : {true, false}) {
      CAPTURE(synced);
      rig.flash = {};
      stop_then_resume(600, 701, synced);
      rig.run(9);
      rig.end();
      const uint32_t ended_at = rig.now;
      rig.run(20 * MINUTE);
      rig.resumes.reset();
      reboot(ended_at);
      CHECK(rig.trace().cooling_started_after == (synced ? std::optional<uint32_t>(710) : std::nullopt));
      CHECK(rig.cooling().empty());
      Values samples = rig.samples();
      samples.resize(11);
      CHECK(samples == count(11, 500, 0));
      // what's recorded now stays in RAM
      const size_t before = rig.operations();
      rig.run(HOUR);
      CHECK(rig.operations() == before);
      rig.now = NOW;
      rig.boot(std::nullopt);
    }
  }
}

// Two firings started without a clock, the second in RAM only because the
// records couldn't be read. The first is then found and offered.
TEST_CASE("another firing with the same id") {
  RecorderRig rig;
  const TracedFiring first = {1, 0, 1};
  auto second_firing = [&] {
    rig.synced = false;
    rig.snapshot = 2;
    rig.read = [](int64_t) { return 300.0f; };
    rig.begin(1, false);
    rig.run(70);
    rig.end();
    rig.run(20);
  };

  SUBCASE("isn't served as this one") {
    second_firing();
    CHECK(rig.samples() == Values{300, 300});
    check_empty(rig.recorder->trace(first));
  }

  SUBCASE("gives way to an empty trace when this one is resumed") {
    second_firing();
    rig.snapshot = 1;
    rig.synced = true;
    rig.read = [](int64_t) { return 280.0f; };
    rig.resume(0, rig.now - 90);
    // 90 s since its last checkpoint
    CHECK(rig.samples() == nulls(2));
    CHECK_FALSE(rig.trace().cooling_started_after);
    rig.run(20 * MINUTE);
    Values before = rig.samples();
    CHECK(before == join({nulls(2), count(20, 280, 0)}));
    // it's saved too
    rig.power_cut(0, interrupted(1, 0));
    before.resize(17);
    CHECK(rig.samples() == before);
  }

  SUBCASE("gives way even if it was awaiting review itself") {
    rig.begin();
    rig.run(20 * MINUTE);
    rig.power_cut(0, interrupted(1, NOW));
    rig.snapshot = 2;
    rig.resume(NOW, rig.now);
    CHECK(rig.samples() == nulls(20));
  }

  SUBCASE("isn't forgotten when this one is discarded") {
    rig.begin();
    rig.run(20 * MINUTE);
    rig.power_cut(0, interrupted(1, NOW));
    rig.recorder->discard({1, NOW, 2});
    CHECK(rig.samples().size() == 15);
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
  CHECK(rig.samples() == count(6, 500, 0));
  CHECK(rig.trace().cooling_started_after == 300u);
  CHECK(rig.cooling() == Values{500, 500, 500});
}
