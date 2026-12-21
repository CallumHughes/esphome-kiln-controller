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

struct RecorderRig {
  MemoryStorage flash;
  std::vector<std::string> warnings;
  std::unique_ptr<FiringRecorder> recorder;
  // what the last load() returned
  bool loaded = false;
  int64_t uptime = 1000;
  uint32_t now = NOW;
  bool synced = true;
  // the reading at `uptime`
  std::function<float(int64_t)> read = [](int64_t) { return 500.0f; };

  RecorderRig() { boot(std::nullopt); }

  void boot(const std::optional<StoredFiring> &firing) {
    recorder = std::make_unique<FiringRecorder>(flash, [this](const char *message) { warnings.push_back(message); });
    recorder->set_ready_temperature(READY);
    loaded = recorder->load(firing);
  }

  size_t operations() const { return flash.writes + flash.erased.size(); }
  float reading() const { return read(uptime); }
  void begin(uint32_t id = 1, bool persist = true) { recorder->begin(id, uptime, reading(), persist); }
  void end() { recorder->end(uptime, reading()); }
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

  FiringTrace trace(uint32_t id = 1) const { return recorder->trace(id); }
  Values samples(uint32_t id = 1) const { return values(trace(id).samples); }
  Values cooling(uint32_t id = 1) const { return values(trace(id).cooling); }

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

inline StoredFiring interrupted(uint32_t id, uint32_t started_at) { return {id, started_at, std::nullopt}; }
inline StoredFiring ended(uint32_t id, uint32_t started_at, uint32_t ended_at) { return {id, started_at, ended_at}; }

}  // namespace test
