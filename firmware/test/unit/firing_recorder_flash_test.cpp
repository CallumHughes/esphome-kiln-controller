// What the simulator can't share with FiringRecorder: flash faults, the byte
// format, and the hooks KilnApi calls (through support/controller.h). Whatever
// the trace's flash does, the firing must run the same.

#include <doctest/doctest.h>

#include <functional>

#include "support/controller.h"
#include "support/recorder_rig.h"

using namespace test;
using Fault = MemoryStorage::Fault;

namespace {

TraceChunk chunk_of(uint32_t id, size_t count = TRACE_FIRING_CHUNK) {
  TraceChunk chunk;
  chunk.id = id;
  // the rig's
  chunk.snapshot = 1;
  chunk.interval = 240;
  chunk.offset = 300;
  chunk.count = uint8_t(count);
  for (size_t i = 0; i < count; ++i)
    chunk.samples[i] = int16_t(i * 100);
  return chunk;
}

RecordBytes encoded(const TraceChunk &chunk) {
  RecordBytes bytes;
  encode_trace_chunk(chunk, bytes);
  return bytes;
}

// `bytes` with one byte changed and the CRC made right again
RecordBytes changed(RecordBytes bytes, size_t at, uint8_t value) {
  bytes[at] = value;
  bytes.resize(bytes.size() - 4);
  record::seal(bytes);
  return bytes;
}

}  // namespace

TEST_CASE("a chunk round-trips through its bytes") {
  TraceChunk chunk = chunk_of(0x01020304);
  chunk.snapshot = 0x05060708;
  chunk.resumes = 9;
  chunk.samples[0] = NO_READING;
  chunk.samples[1] = -32767;
  chunk.samples[2] = 32767;
  const RecordBytes bytes = encoded(chunk);
  // 55 bytes: two 32-byte NVS entries, plus the blob's two of headers
  CHECK(bytes.size() == 55);
  const RecordBytes header = {1, 4,  3, 2,   1,   8,   7,   6, 5,   9, 0,   240, 0, 0,
                              0, 44, 1, 255, 255, 255, 255, 0, 128, 1, 128, 255, 127};
  CHECK(RecordBytes(bytes.begin(), bytes.begin() + header.size()) == header);
  TraceChunk decoded;
  REQUIRE(decode_trace_chunk(bytes, decoded));
  CHECK(decoded.id == chunk.id);
  CHECK(decoded.snapshot == chunk.snapshot);
  CHECK(decoded.resumes == 9);
  CHECK(decoded.section == TraceSection::FIRING);
  CHECK(decoded.interval == 240);
  CHECK(decoded.offset == 300);
  CHECK_FALSE(decoded.cooling_offset);
  CHECK(decoded.count == 15);
  CHECK(decoded.samples == chunk.samples);

  // a firing can end at 0 s
  chunk = chunk_of(1, 1);
  chunk.section = TraceSection::COOLING;
  chunk.interval = 120;
  chunk.cooling_offset = 0;
  REQUIRE(decode_trace_chunk(encoded(chunk), decoded));
  CHECK(decoded.section == TraceSection::COOLING);
  CHECK(decoded.cooling_offset == 0u);
  CHECK(decoded.count == 1);
}

TEST_CASE("a chunk that doesn't make sense is refused") {
  const RecordBytes good = encoded(chunk_of(1));
  TraceChunk out;
  REQUIRE(decode_trace_chunk(good, out));
  for (size_t length = 0; length < good.size(); ++length)
    CHECK_FALSE(decode_trace_chunk(RecordBytes(good.begin(), good.begin() + length), out));
  for (size_t i = 0; i < good.size(); ++i) {
    RecordBytes bad = good;
    bad[i] ^= 0x10;
    CHECK_FALSE(decode_trace_chunk(bad, out));
  }
  // with a good CRC
  CHECK_FALSE(decode_trace_chunk(changed(good, 1, 0), out));      // id 0
  CHECK_FALSE(decode_trace_chunk(changed(good, 10, 2), out));      // unknown section
  CHECK_FALSE(decode_trace_chunk(changed(good, 10, 1), out));      // too long for the cooling
  CHECK_FALSE(decode_trace_chunk(changed(good, 11, 0), out));     // interval 0
  CHECK_FALSE(decode_trace_chunk(changed(good, 11, 180), out));   // not 60 × 2^n
  CHECK_FALSE(decode_trace_chunk(changed(good, 16, 0xff), out));  // past the last sample
  CHECK_FALSE(decode_trace_chunk(encoded(chunk_of(1, 0)), out));  // no samples
  TraceChunk cooling = chunk_of(1, 6);
  cooling.section = TraceSection::COOLING;
  cooling.interval = 120;
  CHECK_FALSE(decode_trace_chunk(encoded(cooling), out));  // cooling before the end
  cooling.cooling_offset = 60;
  CHECK(decode_trace_chunk(encoded(cooling), out));
}

TEST_CASE("a write cut off partway reads as null") {
  RecorderRig rig;
  rig.begin();
  rig.run(20 * MINUTE);
  // the power goes during the second chunk
  rig.flash.fault = Fault::INTERRUPT;
  rig.run(10 * MINUTE);
  REQUIRE(rig.flash.records.at(1).size() == 27);
  rig.flash.fault = Fault::NONE;
  rig.power_cut(60, interrupted(1, NOW));
  CHECK(rig.loaded);
  CHECK(rig.samples() == count(15, 500, 0));
  // and it can still be resumed and written to
  rig.resume(NOW, rig.now);
  rig.run(20 * MINUTE);
  const Values before = rig.samples();
  rig.power_cut(0, interrupted(1, NOW));
  const Values after = rig.samples();
  REQUIRE(after.size() > 40);
  CHECK(after == Values(before.begin(), before.begin() + after.size()));
}

TEST_CASE("a cooling chunk cut off partway leaves the rest") {
  RecorderRig rig;
  rig.begin();
  rig.run(5 * MINUTE);
  rig.end();
  const uint32_t ended_at = rig.now;
  rig.run(20 * MINUTE);
  rig.flash.fault = Fault::INTERRUPT;
  rig.run(5 * MINUTE);
  rig.flash.fault = Fault::NONE;
  rig.power_cut(0, ended(1, NOW, ended_at));
  CHECK(rig.samples() == count(6, 500, 0));
  CHECK(rig.cooling() == count(7, 500, 0));
  rig.run(2 * MINUTE);
  CHECK(rig.cooling() == join({count(7, 500, 0), nulls(6), {500}}));
}

TEST_CASE("a chunk with a flipped bit reads as null") {
  RecorderRig rig;
  rig.begin();
  rig.run(16 * MINUTE);
  rig.flash.fault = Fault::CORRUPT;
  rig.run(15 * MINUTE);
  rig.flash.fault = Fault::NONE;
  rig.run(15 * MINUTE);
  rig.power_cut(60, interrupted(1, NOW));
  CHECK(rig.loaded);
  CHECK(rig.samples() == join({count(15, 500, 0), nulls(15), count(15, 500, 0)}));
}

TEST_CASE("a failed write is dropped without a retry") {
  RecorderRig rig;
  rig.begin();
  rig.flash.fail_write_key = 0;
  CHECK(rig.run_counting(16 * MINUTE) == 1);
  CHECK(rig.flash.writes == 1);
  CHECK(rig.samples() == count(16, 500, 0));
  rig.run(15 * MINUTE);
  CHECK(rig.flash.writes == 2);
  rig.power_cut(60, interrupted(1, NOW));
  CHECK(rig.samples() == join({nulls(15), count(15, 500, 0)}));
}

TEST_CASE("full storage keeps the trace in RAM and the earlier one goes") {
  RecorderRig rig;
  rig.begin();
  rig.run(HOUR);
  rig.flash.fault = Fault::FULL;
  rig.begin(2);
  CHECK(rig.run_counting(2 * HOUR) == 1);
  rig.end();
  CHECK(rig.run_counting(2 * HOUR) == 1);
  CHECK(rig.samples(2).size() == 121);
  CHECK(rig.cooling(2).size() == 60);
  // Erasing needs no space, so the sweep still runs. It skips the slots
  // firing 2 tried to use: their old chunks are ignored by id.
  CHECK(rig.flash.records.size() <= 4);
  rig.power_cut(0, ended(2, NOW + HOUR, rig.now));
  CHECK(rig.loaded);
  const Values samples = rig.samples(2);
  CHECK(std::count(samples.begin(), samples.end(), NIL) == long(samples.size()));
}

TEST_CASE("a failed erase is left for the next firing") {
  RecorderRig rig;
  rig.begin();
  rig.run(HOUR);
  rig.flash.fail_erase_key = 2;
  rig.begin(2);
  CHECK(rig.run_counting(HOUR / 2) == 1);
  CHECK(rig.flash.erased.size() == 4);
  rig.flash.fail_erase_key = SIZE_MAX;
  rig.begin(3);
  rig.run(MINUTE);
  CHECK(rig.flash.records.empty());
}

TEST_CASE("sweeping empty slots costs nothing") {
  RecorderRig rig;
  rig.begin();
  rig.run(14 * MINUTE);
  CHECK(rig.operations() == 0);
  // nor does loading, which only reads
  rig.power_cut(60, std::nullopt);
  CHECK(rig.operations() == 0);
}

TEST_CASE("old chunks are swept even when no firing was loaded") {
  // the last firing was discarded, or is over 24 h old
  RecorderRig rig;
  rig.begin();
  rig.run(HOUR);
  rig.power_cut(60, std::nullopt);
  CHECK(rig.samples().empty());
  rig.run(HOUR);
  CHECK(rig.flash.erased.empty());
  rig.begin(2);
  rig.run(MINUTE);
  CHECK(rig.flash.records.empty());
}

TEST_CASE("flash is left alone when a slot can't be read or is from newer firmware") {
  RecorderRig rig;
  rig.begin();
  rig.run(45 * MINUTE + 1);
  REQUIRE(rig.flash.records.size() == 3);
  SUBCASE("a read error on one slot") { rig.flash.fail_read_key = 1; }
  SUBCASE("a read error on an empty slot") { rig.flash.fail_read_key = 300; }
  SUBCASE("a read error on every slot") { rig.flash.fault = Fault::READ_ERROR; }
  SUBCASE("a newer format") { rig.flash.records[1] = changed(rig.flash.records[1], 0, 2); }
  SUBCASE("a newer format in a slot of its own") {
    rig.flash.records[360] = changed(encoded(chunk_of(9)), 0, 2);
  }
  const auto records = rig.flash.records;
  const size_t before = rig.operations();

  rig.power_cut(60, interrupted(1, NOW));
  CHECK_FALSE(rig.loaded);
  // the firing is still recorded, in RAM
  rig.resume(NOW, rig.now);
  rig.run(HOUR);
  CHECK(rig.samples().back() == 500);
  rig.end();
  rig.run(HOUR);
  CHECK(rig.cooling().size() == 30);
  rig.begin(2);
  rig.run(HOUR);
  CHECK(rig.samples(2).size() == 60);
  CHECK(rig.operations() == before);
  CHECK(rig.flash.records == records);
}

TEST_CASE("a chunk where this firmware wouldn't write it is ignored") {
  RecorderRig rig;
  rig.begin();
  rig.run(31 * HOUR);
  const Values before = rig.samples();
  REQUIRE(rig.trace().interval == 120);
  size_t last = rig.flash.records.rbegin()->first;
  TraceChunk chunk = chunk_of(1);
  SUBCASE("a finer interval after a coarser one") {
    chunk.interval = 60;
    chunk.offset = 0;
    rig.flash.records[last + 1] = encoded(chunk);
  }
  SUBCASE("a firing chunk in a cooling slot") {
    chunk.interval = 120;
    chunk.offset = 0;
    rig.flash.records[250] = encoded(chunk);
  }
  SUBCASE("a cooling chunk in a firing slot") {
    chunk = chunk_of(1, 6);
    chunk.section = TraceSection::COOLING;
    chunk.interval = 120;
    chunk.offset = 0;
    chunk.cooling_offset = 5;
    rig.flash.records[last + 1] = encoded(chunk);
    // as an ended firing, or cooling chunks are ignored anyway
    rig.power_cut(0, ended(1, NOW, 0));
    CHECK_FALSE(rig.trace().cooling_started_after);
    CHECK(rig.cooling().empty());
  }
  rig.power_cut(0, interrupted(1, NOW));
  const Values after = rig.samples();
  REQUIRE(after.size() >= 900);
  CHECK(after == Values(before.begin(), before.begin() + after.size()));
}

TEST_CASE("nothing is written before the slots have been read") {
  MemoryStorage storage;
  FiringRecorder recorder(storage);
  recorder.begin({1, NOW, 1}, 0, 500, true);
  for (int64_t uptime = 0; uptime < HOUR; ++uptime)
    recorder.service(uptime, NOW, 500);
  CHECK(recorder.trace({1, NOW, 1}).samples.size == 60);
  CHECK(storage.writes == 0);
}

TEST_CASE("a jump in the clock can't run the trace past its buffers") {
  RecorderRig rig;
  rig.begin();
  rig.run(20 * MINUTE);
  rig.power_cut(0, interrupted(1, 1));
  // as if the firing had started in 1970
  rig.resume(1, UINT32_MAX - 60, UINT32_MAX);
  CHECK(rig.samples().size() <= TRACE_FIRING_SAMPLES);
  CHECK(rig.samples().size() > TRACE_FIRING_SAMPLES / 2);
  CHECK(int64_t(rig.trace().interval) * TRACE_FIRING_SAMPLES >= UINT32_MAX);
  rig.run(HOUR);
  rig.end();
  rig.run(HOUR);
  CHECK(rig.cooling().size() == 30);
  // a load of such a firing is bounded too
  rig.power_cut(0, ended(1, 1, UINT32_MAX));
  CHECK(rig.samples().size() <= TRACE_FIRING_SAMPLES);
}

// ---- through KilnApi's hooks ----

namespace {

const std::vector<ScheduleStep> SCHEDULE = {{600, 300, 10}, {300, 200, 0}};

// Everything about a firing that the recorder must not change.
struct Run {
  std::vector<float> targets;
  std::vector<int> events;
  std::vector<bool> heating;
  uint32_t ended_at = 0;
  std::map<size_t, RecordBytes> records;
  size_t trace_operations = 0;
};

// a whole firing with a power cut and resume, then an hour of cooling
Run run_firing(const std::function<void(MemoryStorage &)> &set_fault) {
  Controller c;
  ThermalModel model;
  // an earlier firing's chunks, to sweep
  for (uint32_t slot : {0, 1, 2, 3, 240, 241}) {
    TraceChunk old = chunk_of(77, 6);
    old.offset = 0;
    c.trace_storage.records[slot] = encoded(old);
  }
  set_fault(c.trace_storage);
  c.boot();
  REQUIRE(c.start(SCHEDULE));
  Run run;
  auto tick = [&] {
    const size_t before = c.trace_storage.writes + c.trace_storage.erased.size();
    run.events.push_back(int(c.tick(model)));
    const size_t used = c.trace_storage.writes + c.trace_storage.erased.size() - before;
    CHECK(used <= 1);
    run.trace_operations += used;
    run.targets.push_back(c.kiln.target_temperature);
    run.heating.push_back(c.heating);
  };
  for (int t = 0; t < 1500; ++t)
    tick();
  c.power_cut(120, model);
  tick();
  REQUIRE(c.resume(c.interrupted_id()) == nullptr);
  for (int t = 0; t < DAY && !c.kiln.shut_down; ++t)
    tick();
  REQUIRE(c.kiln.shut_down);
  run.ended_at = c.summary->end.ended_at;
  for (int t = 0; t < HOUR; ++t)
    tick();
  run.records = c.storage.records;
  return run;
}

}  // namespace

TEST_CASE("the same firing with working and failing trace storage gives identical targets, events and end time") {
  const Run working = run_firing([](MemoryStorage &) {});
  CHECK(working.trace_operations > 10);
  std::function<void(MemoryStorage &)> fault;
  SUBCASE("full") {
    fault = [](MemoryStorage &s) { s.fault = Fault::FULL; };
  }
  SUBCASE("interrupted writes") {
    fault = [](MemoryStorage &s) { s.fault = Fault::INTERRUPT; };
  }
  SUBCASE("corrupted writes") {
    fault = [](MemoryStorage &s) { s.fault = Fault::CORRUPT; };
  }
  SUBCASE("read errors") {
    fault = [](MemoryStorage &s) { s.fault = Fault::READ_ERROR; };
  }
  SUBCASE("a newer format") {
    fault = [](MemoryStorage &s) { s.records[5] = changed(encoded(chunk_of(9)), 0, 2); };
  }
  const Run failing = run_firing(fault);
  CHECK(failing.targets == working.targets);
  CHECK(failing.events == working.events);
  CHECK(failing.heating == working.heating);
  CHECK(failing.ended_at == working.ended_at);
  // the firing's own checkpoints too
  CHECK(failing.records == working.records);
}

TEST_CASE("start, resume, stop and fault don't touch the trace's flash") {
  Controller c;
  ThermalModel model;
  auto operations = [&] { return c.trace_storage.writes + c.trace_storage.erased.size(); };
  REQUIRE(c.start(SCHEDULE));
  CHECK(operations() == 0);
  for (int t = 0; t < 1200; ++t)
    c.tick(model);
  const size_t written = operations();
  CHECK(written == 1);
  c.power_cut(60, model);
  REQUIRE(c.resume(c.interrupted_id()) == nullptr);
  SUBCASE("cancel") { CHECK(c.cancel()); }
  SUBCASE("fault") { c.fault(); }
  CHECK(operations() == written);
  // the tick after writes what was left
  REQUIRE(c.summary);
  const uint32_t id = c.summary->snapshot.id;
  CHECK(c.trace(id).cooling_started_after == 1260u);
  for (int t = 0; t < 600; ++t)
    c.tick(model);
  CHECK(c.trace(id).cooling.size == 5);
  // and a reboot serves the same firing, its cooling carried on
  c.power_cut(60, model);
  CHECK(c.trace(id).cooling_started_after == 1260u);
  CHECK(c.trace(id).samples.size == 22);
}

TEST_CASE("the trace is only discarded once the firing is") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(SCHEDULE));
  for (int t = 0; t < 1200; ++t)
    c.tick(model);
  c.power_cut(60, model);
  const uint32_t id = c.interrupted_id();
  REQUIRE(c.trace(id).samples.size == 15);
  // the end can't be written, nor the progress erased
  c.storage.fail_write_key = FIRING_END_KEY;
  c.storage.fail_erase_key = FIRING_PROGRESS_KEY;
  CHECK_FALSE(c.cancel());
  CHECK(c.interrupted_id() == id);
  CHECK(c.trace(id).samples.size == 15);
  // so it can still be resumed with its trace
  c.storage.fail_write_key = c.storage.fail_erase_key = SIZE_MAX;
  SUBCASE("then resumed") {
    REQUIRE(c.resume(id) == nullptr);
    CHECK(c.trace(id).samples.size == 21);
  }
  SUBCASE("then discarded") {
    CHECK(c.cancel());
    CHECK(c.trace(id).samples.size == 0);
  }
}

// A's records can't be read at boot, so B runs in RAM with the same id. Stopping
// again finds A, whose discard then fails: A is offered.
TEST_CASE("a firing found by a failed stop never gets another's trace") {
  Controller c;
  ThermalModel model;
  c.clock_synced = false;
  c.kiln.current_temperature = 300;
  REQUIRE(c.start(SCHEDULE, "A"));
  const uint32_t id = c.firing_id;
  for (int t = 0; t < 100; ++t) {
    // synced too late to time the start, but in time for a checkpoint
    c.clock_synced = t > 1;
    c.tick(model);
  }
  // an older trace, which mustn't be swept before A is resumed
  c.trace_storage.records[5] = encoded(chunk_of(77));
  c.storage.fault = Fault::READ_ERROR;
  c.boot(false);
  c.clock_synced = false;
  REQUIRE(c.start({{500, 900, 720}}, "B"));
  REQUIRE(c.firing_id == id);
  for (int t = 0; t < 70; ++t)
    c.tick(model);
  c.storage.fault = Fault::NONE;
  c.storage.fail_write_key = FIRING_END_KEY;
  c.storage.fail_erase_key = FIRING_PROGRESS_KEY;
  CHECK(c.served().samples.size == 2);
  CHECK_FALSE(c.cancel());
  REQUIRE(c.interrupted_id() == id);
  CHECK(c.store->interrupted()->snapshot.name == "A");

  // GET serves A, so none of B's samples
  CHECK(c.served().samples.size == 0);
  CHECK_FALSE(c.served().cooling_started_after);
  c.clock_synced = true;
  for (int t = 0; t < 10; ++t)
    c.tick(model);
  CHECK(c.served().samples.size == 0);
  CHECK(c.trace_storage.writes + c.trace_storage.erased.size() == 0);
  c.storage.fail_write_key = c.storage.fail_erase_key = SIZE_MAX;

  SUBCASE("resumed, it records its own") {
    REQUIRE(c.resume(id) == nullptr);
    CHECK_FALSE(c.served().cooling_started_after);
    const size_t gap = c.served().samples.size;
    CHECK(gap > 0);
    CHECK(values(c.served().samples) == nulls(gap));
    for (int t = 0; t < 1800; ++t)
      c.tick(model);
    CHECK(c.served().samples.size == gap + 30);
    CHECK(c.trace_storage.writes > 0);
    c.power_cut(60, model);
    REQUIRE(c.interrupted_id() == id);
    CHECK(c.served().samples.size > gap);
  }
  SUBCASE("discarded, it's gone") {
    CHECK(c.cancel());
    CHECK(c.interrupted_id() == 0);
  }
}

TEST_CASE("a stop saved after a resume keeps its own cooling") {
  Controller c;
  ThermalModel model;
  REQUIRE(c.start(SCHEDULE));
  for (int t = 0; t < 600; ++t)
    c.tick(model);
  // the first stop can't be saved, so the firing is offered again
  c.storage.fail_write_key = FIRING_END_KEY;
  c.storage.fail_erase_key = FIRING_PROGRESS_KEY;
  CHECK_FALSE(c.cancel());
  for (int t = 0; t < 40; ++t)
    c.tick(model);
  c.storage.fail_write_key = c.storage.fail_erase_key = SIZE_MAX;
  c.power_cut(61, model);
  const uint32_t id = c.interrupted_id();
  REQUIRE(c.resume(id) == nullptr);
  for (int t = 0; t < 9; ++t)
    c.tick(model);
  CHECK(c.cancel());
  CHECK(c.served().cooling_started_after == 710u);
  // the count is read back from the checkpoints
  SUBCASE("cut before any chunk") {}
  SUBCASE("cut after the first") {
    c.tick(model);
    c.tick(model);
  }
  SUBCASE("cut with one checkpoint damaged") {
    c.storage.records.at(FIRING_PROGRESS_KEY).back() ^= 1;
    c.tick(model);
    c.tick(model);
  }
  c.power_cut(0, model);
  REQUIRE(c.summary);
  CHECK(c.summary->resumes == 1);
  CHECK(c.served().cooling_started_after == 710u);
  CHECK(c.served().samples.size == 12);
}

TEST_CASE("a firing given a lost firing's id doesn't load its trace") {
  Controller c;
  ThermalModel model;
  c.kiln.current_temperature = 700;
  REQUIRE(c.start(SCHEDULE, "A"));
  const uint32_t id = c.firing_id;
  for (int t = 0; t < 1800; ++t)
    c.tick(model);
  // its end can't be written, its checkpoints are erased, then its snapshot is
  // damaged: nothing says the id was used
  c.storage.fail_write_key = FIRING_END_KEY;
  CHECK(c.cancel());
  c.tick(model);
  c.storage.fail_write_key = SIZE_MAX;
  c.storage.records.at(FIRING_SNAPSHOT_KEY + (id & 1)).back() ^= 1;
  c.power_cut(60, model);
  REQUIRE_FALSE(c.trace_storage.records.empty());

  bool timed = true;
  SUBCASE("timed") {}
  SUBCASE("untimed, with another schedule") { timed = false; }
  c.clock_synced = timed;
  REQUIRE(c.start({{500, 900, 720}}, "B"));
  REQUIRE(c.firing_id == id);
  c.tick(model);
  c.power_cut(60, model);
  REQUIRE(c.interrupted_id() == id);
  CHECK(c.trace(id).samples.size == 0);
}

TEST_CASE("a firing whose record couldn't be saved is traced in RAM only") {
  Controller c;
  ThermalModel model;
  c.storage.fault = Fault::FULL;
  REQUIRE(c.start(SCHEDULE));
  const uint32_t id = c.firing_id;
  for (int t = 0; t < HOUR; ++t)
    c.tick(model);
  CHECK(c.trace(id).samples.size == 60);
  CHECK(c.trace_storage.writes == 0);
  c.cancel();
  for (int t = 0; t < HOUR; ++t)
    c.tick(model);
  CHECK(c.trace(id).cooling.size == 30);
  CHECK(c.trace_storage.writes == 0);
}
