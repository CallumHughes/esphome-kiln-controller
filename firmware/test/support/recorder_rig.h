#pragma once

// A clock around FiringRecorder: service() once a second, then time moves on.
// The Rig of apps/simulator/test/firing-recorder.test.ts.

#include <algorithm>
#include <cmath>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include <doctest/doctest.h>

#include "firing_recorder.h"
#include "support/memory_storage.h"

namespace test {

using namespace esphome::kiln_api;

constexpr uint32_t NOW = 1797600000;
constexpr int READY = 50;
constexpr int MINUTE = 60;
constexpr int HOUR = 3600;
constexpr int DAY = 24 * HOUR;

// null in a trace, as a value vectors can compare
constexpr double NIL = -99999;
using Values = std::vector<double>;

inline Values values(const TraceSamples &samples) {
  Values out;
  for (size_t i = 0; i < samples.size; ++i)
    out.push_back(samples.data[i] == NO_READING ? NIL : samples.data[i] / 10.0);
  return out;
}

inline Values nulls(size_t length) { return Values(length, NIL); }

inline Values count(size_t length, double from = 0, double step = 1) {
  Values out;
  for (size_t i = 0; i < length; ++i)
    out.push_back(from + double(i) * step);
  return out;
}

inline Values join(std::initializer_list<Values> parts) {
  Values out;
  for (const auto &part : parts)
    out.insert(out.end(), part.begin(), part.end());
  return out;
}

// a whole trace, every page of it joined
struct WholeTrace {
  uint32_t interval;
  Values samples;
  std::optional<uint32_t> cooling_started_after;
  uint32_t cooling_interval;
  Values cooling;
};

struct RecorderRig {
  MemoryStorage flash;
  std::vector<std::string> warnings;
  std::unique_ptr<FiringRecorder> recorder;
  // what the last load() returned
  bool loaded = false;
  int64_t uptime = 1000;
  uint32_t now = NOW;
  uint32_t started_at = 0;
  // what the firing's record holds, and the resume count in its checkpoints
  uint32_t snapshot = 1;
  std::optional<uint8_t> resumes = 0;
  bool synced = true;
  // the reading at `uptime`
  std::function<float(int64_t)> read = [](int64_t) { return 500.0f; };

  RecorderRig() { boot(std::nullopt); }

  void boot(const std::optional<StoredFiring> &firing) {
    recorder = std::make_unique<FiringRecorder>(flash, [this](const char *message) { warnings.push_back(message); });
    recorder->set_ready_temperature(READY);
    std::optional<StoredFiring> stored = firing;
    if (stored) {
      started_at = stored->started_at;
      stored->snapshot = snapshot;
      stored->resumes = resumes;
    }
    loaded = recorder->load(stored);
  }

  size_t operations() const { return flash.writes + flash.erased.size(); }
  float reading() const { return read(uptime); }
  void begin(uint32_t id = 1, bool persist = true) {
    started_at = synced ? now : 0;
    resumes = 0;
    recorder->begin({id, started_at, snapshot}, uptime, reading(), persist);
  }
  void end() { recorder->end(uptime, reading()); }
  void resume(uint32_t start, uint32_t saved_at, std::optional<uint32_t> at = std::nullopt) {
    started_at = start;
    resumes = resumes.value_or(0) + 1;
    recorder->resume({{1, start, snapshot}, *resumes, saved_at}, uptime, at.value_or(now));
  }
  void discard() { recorder->discard({1, started_at, snapshot}); }
  void run(int seconds) {
    for (int i = 0; i < seconds; ++i) {
      recorder->service(uptime, synced ? now : 0, reading());
      ++uptime;
      ++now;
    }
  }
  // the most flash operations in one call, checked against what it returned
  size_t run_counting(int seconds) {
    size_t most = 0;
    for (int i = 0; i < seconds; ++i) {
      const size_t before = operations();
      const bool used = recorder->service(uptime, synced ? now : 0, reading());
      REQUIRE(used == (operations() > before));
      most = std::max(most, operations() - before);
      ++uptime;
      ++now;
    }
    return most;
  }
  // RAM is lost and uptime starts again
  void power_cut(int seconds, const std::optional<StoredFiring> &firing) {
    now += seconds;
    uptime = 0;
    boot(firing);
  }

  // every page, joined as a client would
  WholeTrace trace(uint32_t id = 1) const {
    FiringTrace page = recorder->trace({id, started_at, snapshot});
    WholeTrace whole{page.interval, values(page.samples), page.cooling_started_after, page.cooling_interval,
                     values(page.cooling)};
    while (page.more) {
      page = recorder->trace({id, started_at, snapshot}, whole.samples.size() + whole.cooling.size());
      REQUIRE(page.samples.size + page.cooling.size > 0);
      whole.samples = join({whole.samples, values(page.samples)});
      whole.cooling = join({whole.cooling, values(page.cooling)});
    }
    return whole;
  }
  Values samples(uint32_t id = 1) const { return trace(id).samples; }
  Values cooling(uint32_t id = 1) const { return trace(id).cooling; }

  std::vector<TraceChunk> chunks() const {
    std::vector<TraceChunk> out;
    for (const auto &record : flash.records) {
      TraceChunk chunk;
      REQUIRE(decode_trace_chunk(record.second, chunk));
      out.push_back(chunk);
    }
    return out;
  }
};

inline StoredFiring interrupted(uint32_t id, uint32_t started_at) {
  return {{id, started_at, 0}, std::nullopt, std::nullopt};
}
inline StoredFiring ended(uint32_t id, uint32_t started_at, uint32_t ended_at) {
  return {{id, started_at, 0}, ended_at, std::nullopt};
}

}  // namespace test
