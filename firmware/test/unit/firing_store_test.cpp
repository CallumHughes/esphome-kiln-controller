// FiringStore: the firing checkpoint in flash, through every fault the
// MemoryStorage can fake. Each FiringStore built on the same storage is a
// reboot.

#include <doctest/doctest.h>

#include <cmath>

#include "firing_store.h"
#include "schedule_library.h"
#include "support/controller.h"

using namespace esphome::kiln_api;

namespace {

FiringSnapshot bisque() { return {0, 1797600000, 21, "bisque", {{80, 600, 0}, {150, 1000, 15}, {150, 700, 30}}}; }

FiringProgress progress_of(uint32_t id, int step = 1, FiringPhase phase = FiringPhase::HOLD, int hold = 600) {
  FiringProgress progress;
  progress.id = id;
  progress.step = step;
  progress.phase = phase;
  progress.hold_remaining = phase == FiringPhase::HOLD ? hold : 0;
  progress.target_temperature = 1000;
  progress.temperature = 998.5f;
  progress.peak_temperature = 1001.25f;
  progress.saved_at = 1797630000;
  return progress;
}

void boot(FiringStore &store) { REQUIRE(store.load()); }

// what a reboot on `storage` offers for review
std::optional<InterruptedFiring> offered(MemoryStorage &storage) {
  FiringStore store(storage);
  REQUIRE(store.load());
  return store.interrupted();
}

std::optional<FiringEnd> ended(MemoryStorage &storage) {
  FiringStore store(storage);
  REQUIRE(store.load());
  return store.last_end();
}

}  // namespace

TEST_CASE("an empty store offers nothing and numbers firings from 1") {
  MemoryStorage storage;
  FiringStore store(storage);
    boot(store);
  CHECK(store.ready());
  CHECK_FALSE(store.has_interrupted());
  CHECK_FALSE(store.last_end());
  CHECK(store.begin(bisque()) == 1);
  CHECK(store.recorded(1));
  CHECK(store.begin(bisque()) == 2);
  CHECK(store.recorded(2));
  CHECK_FALSE(store.recorded(1));
}

TEST_CASE("only the recorded firing takes checkpoints, until it ends") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    id = store.begin(bisque());
    CHECK_FALSE(store.checkpoint(progress_of(id + 1)));
    REQUIRE(store.checkpoint(progress_of(id)));
  }
  FiringStore store(storage);
  boot(store);
  // after a reset, only a resume records it again
  CHECK_FALSE(store.recorded(id));
  CHECK_FALSE(store.checkpoint(progress_of(id)));
  REQUIRE(store.resume(id, 1797630300, 990));
  CHECK(store.recorded(id));
  CHECK(store.checkpoint(progress_of(id)));
  REQUIRE(store.end(id, FiringOutcome::COMPLETED, 0, 0));
  CHECK_FALSE(store.recorded(id));
  CHECK_FALSE(store.checkpoint(progress_of(id)));
}

TEST_CASE("a firing cut off mid-way is offered after a reboot, as it was saved") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    id = store.begin(bisque());
    REQUIRE(id == 1);
    REQUIRE(store.checkpoint(progress_of(id, 0, FiringPhase::RAMP)));
    REQUIRE(store.checkpoint(progress_of(id)));
  }
  FiringStore store(storage);
    boot(store);
  auto firing = store.interrupted();
  REQUIRE(firing);
  FiringSnapshot expected = bisque();
  expected.id = id;
  CHECK(firing->snapshot == expected);
  REQUIRE(firing->progress);
  FiringProgress saved = progress_of(id);
  saved.sequence = 2;
  CHECK(*firing->progress == saved);
  // and the next firing gets a new id
  CHECK(store.begin(bisque()) == id + 1);
  CHECK_FALSE(store.has_interrupted());
}

TEST_CASE("the snapshot is a copy that library changes can't reach") {
  MemoryStorage storage;
  ScheduleLibrary library(storage);
  REQUIRE(library.load());
  size_t slot;
  SavedSchedule entry;
  entry.name = "bisque";
  entry.steps = bisque().steps;
  REQUIRE(library.save("", entry, slot) == LibraryResult::OK);

  MemoryStorage firing_storage;
  FiringStore store(firing_storage);
    boot(store);
  const uint32_t id = store.begin({0, 0, 20, entry.name, entry.steps});
  REQUIRE(store.checkpoint(progress_of(id)));

  // edit, then delete the library entry the firing came from
  SavedSchedule edited = library.entries()[slot];
  edited.steps = {{100, 100, 0}};
  REQUIRE(library.save(edited.id(slot), edited, slot) == LibraryResult::OK);
  SavedSchedule removed;
  removed.revision = library.entries()[slot].revision;
  REQUIRE(library.save(library.entries()[slot].id(slot), removed, slot) == LibraryResult::OK);

  auto firing = offered(firing_storage);
  REQUIRE(firing);
  CHECK(firing->snapshot.name == "bisque");
  CHECK(firing->snapshot.steps == bisque().steps);
}

TEST_CASE("an ended firing is never offered") {
  MemoryStorage storage;
  const FiringOutcome outcomes[] = {FiringOutcome::COMPLETED, FiringOutcome::CANCELLED, FiringOutcome::FAULT};
  for (FiringOutcome outcome : outcomes) {
    CAPTURE(int(outcome));
    FiringStore store(storage);
    boot(store);
    const uint32_t id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
    REQUIRE(store.end(id, outcome, 1797640000, 1010.5f));

    FiringStore after(storage);
    boot(after);
    CHECK_FALSE(after.has_interrupted());
    auto end = after.last_end();
    REQUIRE(end);
    CHECK(end->id == id);
    CHECK(end->outcome == outcome);
    CHECK(end->ended_at == 1797640000);
    CHECK(end->peak_temperature == 1010.5f);
  }
}

TEST_CASE("the interrupted firing can be read in place") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    CHECK(store.read_interrupted([](const InterruptedFiring *firing) { return firing == nullptr; }));
    id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
  }
  FiringStore store(storage);
  boot(store);
  const auto copy = store.interrupted();
  REQUIRE(copy);
  store.read_interrupted([&](const InterruptedFiring *firing) {
    REQUIRE(firing);
    CHECK(firing->snapshot == copy->snapshot);
    CHECK(firing->progress == copy->progress);
  });
  REQUIRE(store.end(id, FiringOutcome::DISCARDED, 0, 0));
  CHECK(store.read_interrupted([](const InterruptedFiring *firing) { return firing == nullptr; }));
}

TEST_CASE("discarding an interrupted firing") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
  }
  FiringStore store(storage);
    boot(store);
  REQUIRE(store.has_interrupted());
  CHECK(store.end(id, FiringOutcome::DISCARDED, 0, 1001.25f));
  CHECK_FALSE(store.has_interrupted());
  CHECK_FALSE(offered(storage));
  CHECK(ended(storage)->outcome == FiringOutcome::DISCARDED);
}

TEST_CASE("resuming keeps the firing's id and stops offering it") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
  }
  FiringStore store(storage);
    boot(store);
  CHECK_FALSE(store.resume(id + 1, 1797630100, 980));
  CHECK(store.has_interrupted());
  CHECK(store.resume(id, 1797630100, 980));
  CHECK_FALSE(store.has_interrupted());
  // cut off again: offered again, with the resume counted
  auto firing = offered(storage);
  REQUIRE(firing);
  CHECK(firing->snapshot.id == id);
  REQUIRE(firing->progress);
  CHECK(firing->progress->resumes == 1);
  CHECK(firing->progress->saved_at == 1797630100);
  CHECK(firing->progress->target_temperature == 980);
  CHECK(firing->progress->temperature == 980);
  CHECK(firing->progress->hold_remaining == 600);
}

TEST_CASE("either surviving progress copy enforces the resume limit") {
  test::Controller controller;
  REQUIRE(controller.start({{3600, 800, 10}}));
  const auto id = controller.firing_id;
  controller.boot();
  CHECK(controller.kiln.runner.start_temperature() == 0);
  controller.kiln.current_temperature = 30;
  REQUIRE(controller.resume(id) == nullptr);
  SUBCASE("first copy damaged") { controller.storage.records.at(FIRING_PROGRESS_KEY).back() ^= 1; }
  SUBCASE("second copy damaged") { controller.storage.records.at(FIRING_PROGRESS_KEY + 1).back() ^= 1; }
  controller.boot();
  const auto firing = controller.store->interrupted();
  REQUIRE(firing);
  REQUIRE(firing->progress);
  CHECK(firing->progress->peak_temperature == 30);
  const auto review = controller.review();
  REQUIRE(review);
  REQUIRE(review->reasons.size() == 1);
  CHECK(review->reasons.front() == REPEATED_RESETS);
  CHECK(controller.resume(id) != nullptr);
  CHECK_FALSE(controller.heating);
}

TEST_CASE("the resume count can still be read once a firing has ended") {
  MemoryStorage storage;
  FiringStore store(storage);
  boot(store);
  const auto id = store.begin(bisque());
  REQUIRE(store.checkpoint(progress_of(id)));
  std::optional<uint8_t> expected = 0;
  SUBCASE("never resumed") {}
  SUBCASE("resumed") {
    REQUIRE(store.checkpoint(progress_of(id)));
    boot(store);
    REQUIRE(store.resume(id, 1797630100, 980));
    expected = 1;
    SUBCASE("both copies") {}
    SUBCASE("only the first copy") { storage.records.at(FIRING_PROGRESS_KEY + 1).back() ^= 1; }
    SUBCASE("only the second copy") { storage.records.at(FIRING_PROGRESS_KEY).back() ^= 1; }
    SUBCASE("neither copy") {
      storage.records.at(FIRING_PROGRESS_KEY).back() ^= 1;
      storage.records.at(FIRING_PROGRESS_KEY + 1).back() ^= 1;
      expected = std::nullopt;
    }
  }
  REQUIRE(store.end(id, FiringOutcome::CANCELLED, 1797630200, 980));
  std::optional<FiringSummary> summary;
  FiringStore rebooted(storage);
  REQUIRE(rebooted.load(&summary));
  REQUIRE(summary);
  CHECK(summary->resumes == expected);
}

TEST_CASE("the resume count is never read from another firing's checkpoint") {
  MemoryStorage storage;
  FiringStore store(storage);
  boot(store);
  REQUIRE(store.checkpoint(progress_of(store.begin(bisque()))));
  // the next one stops before it has a checkpoint
  REQUIRE(store.end(store.begin(bisque()), FiringOutcome::CANCELLED, 1797630200, 980));
  std::optional<FiringSummary> summary;
  FiringStore rebooted(storage);
  REQUIRE(rebooted.load(&summary));
  REQUIRE(summary);
  CHECK_FALSE(summary->resumes);
}

TEST_CASE("every firing gets its snapshot's checksum, saved or not") {
  MemoryStorage storage;
  FiringStore store(storage);
  SUBCASE("saved") { boot(store); }
  SUBCASE("not saved") {
    boot(store);
    storage.fault = MemoryStorage::Fault::FULL;
  }
  SUBCASE("records not read") {}
  auto snapshot = bisque();
  store.begin(snapshot);
  snapshot.id = store.begin(snapshot);
  FiringSnapshot decoded;
  REQUIRE(decode_snapshot(encode_snapshot(snapshot), decoded));
  CHECK(store.snapshot_checksum() == decoded.checksum);
}

TEST_CASE("resume requires a verified checkpoint before heating") {
  test::Controller controller;
  REQUIRE(controller.start({{3600, 800, 10}}));
  const auto id = controller.firing_id;
  controller.boot();
  SUBCASE("no space") { controller.storage.fault = MemoryStorage::Fault::FULL; }
  SUBCASE("readback mismatch") { controller.storage.fault = MemoryStorage::Fault::CORRUPT; }
  const char *reason = controller.resume(id);
  REQUIRE(reason != nullptr);
  CHECK(std::string(reason) == "recovery not available");
  CHECK_FALSE(controller.heating);
  CHECK_FALSE(controller.kiln.runner.running());
  CHECK(controller.interrupted_id() == id);
  controller.storage.fault = MemoryStorage::Fault::NONE;
  controller.boot();
  REQUIRE(controller.resume(id) == nullptr);
  controller.boot();
  REQUIRE(controller.review());
  CHECK_FALSE(controller.review()->eligible());
}

TEST_CASE("resume stays off if only the first progress copy was updated") {
  test::Controller c;
  REQUIRE(c.start({{3600, 800, 10}}));
  const auto id = c.firing_id;
  c.boot();
  // Resume writes the unused key first, then replaces the initial checkpoint.
  c.storage.fail_write_key = c.storage.records.count(FIRING_PROGRESS_KEY) ? FIRING_PROGRESS_KEY : FIRING_PROGRESS_KEY + 1;
  CHECK(c.resume(id) != nullptr);
  CHECK_FALSE(c.heating);
  CHECK_FALSE(c.kiln.runner.running());
  CHECK(c.interrupted_id() == id);
  c.storage.fail_write_key = SIZE_MAX;
  REQUIRE(c.resume(id) == nullptr);
  c.boot();
  REQUIRE(c.review());
  CHECK_FALSE(c.review()->eligible());
}

TEST_CASE("failed completion and fault stops block starts until cancel persists the original outcome") {
  test::Controller c;
  REQUIRE(c.start({{3600, 20, 0}}));
  const auto id = c.firing_id;
  c.checkpoint();
  c.storage.fault = MemoryStorage::Fault::FULL;
  c.storage.fail_erase_key = FIRING_PROGRESS_KEY;
  auto outcome = FiringOutcome::COMPLETED;
  SUBCASE("completion") {
    while (c.heat_delay > 0)
      REQUIRE(c.update() == test::Event::NONE);
    REQUIRE(c.update() == test::Event::STEP_ADVANCED);
    REQUIRE(c.update() == test::Event::FINISHED);
  }
  SUBCASE("fault shutdown") {
    outcome = FiringOutcome::FAULT;
    c.fault();
  }
  CHECK_FALSE(c.heating);
  CHECK(c.store->has_pending_end());
  CHECK_FALSE(c.start({{3600, 800, 10}}));
  CHECK_FALSE(c.cancel());
  c.storage.fault = MemoryStorage::Fault::NONE;
  REQUIRE(c.cancel());
  c.boot();
  REQUIRE(c.store->last_end());
  CHECK(c.store->last_end()->id == id);
  CHECK(c.store->last_end()->outcome == outcome);
  CHECK_FALSE(c.review());
}

TEST_CASE("failed stop stays retryable when either progress copy survives") {
  test::Controller controller;
  REQUIRE(controller.start({{3600, 800, 10}}));
  controller.checkpoint();
  SUBCASE("cancel a running firing") { controller.storage.fail_erase_key = FIRING_PROGRESS_KEY; }
  SUBCASE("discard an interrupted firing") {
    controller.boot();
    controller.storage.fail_erase_key = FIRING_PROGRESS_KEY + 1;
  }
  controller.storage.fault = MemoryStorage::Fault::FULL;
  CHECK_FALSE(controller.cancel());
  CHECK_FALSE(controller.heating);
  CHECK_FALSE(controller.kiln.runner.running());
  CHECK_FALSE(controller.start({{3600, 800, 10}}));
  CHECK_FALSE(controller.cancel());
  controller.storage.fault = MemoryStorage::Fault::NONE;
  auto surviving = offered(controller.storage);
  REQUIRE(surviving);
  REQUIRE(surviving->progress);
  CHECK(controller.cancel());
  controller.boot();
  CHECK_FALSE(controller.review());
}

TEST_CASE("a reset during a checkpoint write leaves the one before") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id, 0, FiringPhase::RAMP)));
    REQUIRE(store.checkpoint(progress_of(id, 1, FiringPhase::HOLD, 700)));
    storage.fault = MemoryStorage::Fault::INTERRUPT;
    CHECK_FALSE(store.checkpoint(progress_of(id, 1, FiringPhase::HOLD, 600)));
    storage.fault = MemoryStorage::Fault::NONE;
  }
  auto firing = offered(storage);
  REQUIRE(firing);
  REQUIRE(firing->progress);
  CHECK(firing->progress->hold_remaining == 700);

  SUBCASE("and the next checkpoint overwrites the damaged copy, not the good one") {
    FiringStore store(storage);
    boot(store);
    REQUIRE(store.resume(id, 1797630100, 980));
    storage.fault = MemoryStorage::Fault::INTERRUPT;
    CHECK_FALSE(store.checkpoint(progress_of(id, 1, FiringPhase::HOLD, 500)));
    storage.fault = MemoryStorage::Fault::NONE;
    CHECK(offered(storage)->progress->hold_remaining == 700);
  }
}

TEST_CASE("a corrupt checkpoint falls back to the other copy") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id, 1, FiringPhase::HOLD, 700)));
    storage.fault = MemoryStorage::Fault::CORRUPT;
    // the read-back catches it
    CHECK_FALSE(store.checkpoint(progress_of(id, 1, FiringPhase::HOLD, 600)));
    storage.fault = MemoryStorage::Fault::NONE;
  }
  CHECK(offered(storage)->progress->hold_remaining == 700);
}

TEST_CASE("with no valid checkpoint the firing is shown, without progress") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
  }

  SUBCASE("both copies damaged") {
    for (size_t key : {FIRING_PROGRESS_KEY, FIRING_PROGRESS_KEY + 1}) {
      if (storage.records.count(key))
        storage.records[key][3] ^= 0x10;
    }
  }
  SUBCASE("reset between the snapshot and the first checkpoint") {
    storage.records.erase(FIRING_PROGRESS_KEY);
    storage.records.erase(FIRING_PROGRESS_KEY + 1);
  }
  SUBCASE("only a checkpoint of an earlier firing") {
    MemoryStorage earlier;
    {
      FiringStore store(earlier);
    boot(store);
      const uint32_t first = store.begin(bisque());
      REQUIRE(store.checkpoint(progress_of(first)));
      REQUIRE(store.end(first, FiringOutcome::COMPLETED, 0, 0));
      REQUIRE(store.begin(bisque()) == first + 1);
    }
    storage = earlier;
  }
  SUBCASE("a checkpoint past the end of its schedule") {
    FiringStore store(storage);
    boot(store);
    REQUIRE(store.resume(id, 1797630100, 980));
    storage.records.erase(FIRING_PROGRESS_KEY);
    storage.records.erase(FIRING_PROGRESS_KEY + 1);
    REQUIRE(store.checkpoint(progress_of(id, 3, FiringPhase::RAMP)));
  }
  SUBCASE("a hold longer than its step's") {
    FiringStore store(storage);
    boot(store);
    REQUIRE(store.resume(id, 1797630100, 980));
    storage.records.erase(FIRING_PROGRESS_KEY);
    storage.records.erase(FIRING_PROGRESS_KEY + 1);
    REQUIRE(store.checkpoint(progress_of(id, 1, FiringPhase::HOLD, 15 * 60 + 1)));
  }

  auto firing = offered(storage);
  REQUIRE(firing);
  CHECK_FALSE(firing->progress);
}

TEST_CASE("a damaged snapshot offers nothing") {
  MemoryStorage storage;
  {
    FiringStore store(storage);
    boot(store);
    const uint32_t id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
  }
  storage.records[FIRING_SNAPSHOT_KEY + 1][20] ^= 1;
  CHECK_FALSE(offered(storage));
}

TEST_CASE("a snapshot that couldn't be saved leaves the firing unrecoverable") {
  MemoryStorage storage;
  {
    FiringStore store(storage);
    boot(store);
    const uint32_t first = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(first)));
    REQUIRE(store.end(first, FiringOutcome::COMPLETED, 0, 0));
  }

  SUBCASE("storage full") { storage.fault = MemoryStorage::Fault::FULL; }
  SUBCASE("reset mid-write") { storage.fault = MemoryStorage::Fault::INTERRUPT; }

  {
    FiringStore store(storage);
    boot(store);
    // the firing still gets an id, but isn't recorded
    const uint32_t id = store.begin(bisque());
    CHECK(id == 2);
    CHECK_FALSE(store.recorded(id));
    // KilnApi skips checkpoints for an unrecorded firing; the store refuses them too
    CHECK_FALSE(store.checkpoint(progress_of(id)));
    // and ending it has nothing to invalidate
    const unsigned writes = storage.writes;
    CHECK(store.end(id, FiringOutcome::CANCELLED, 0, 0));
    CHECK(storage.writes == writes);
  }
  storage.fault = MemoryStorage::Fault::NONE;
  FiringStore store(storage);
    boot(store);
  CHECK_FALSE(store.has_interrupted());
  // nothing of the lost firing survived, so its id is free again
  CHECK(store.begin(bisque()) == 2);
}

TEST_CASE("a failed checkpoint doesn't stop the firing being recorded") {
  MemoryStorage storage;
  FiringStore store(storage);
    boot(store);
  const uint32_t id = store.begin(bisque());
  REQUIRE(store.checkpoint(progress_of(id, 0, FiringPhase::RAMP)));
  storage.fault = MemoryStorage::Fault::FULL;
  CHECK_FALSE(store.checkpoint(progress_of(id)));
  storage.fault = MemoryStorage::Fault::NONE;
  CHECK(store.checkpoint(progress_of(id)));
  CHECK(offered(storage)->progress->phase == FiringPhase::HOLD);
}

TEST_CASE("ending a firing when its end can't be written") {
  MemoryStorage storage;
  uint32_t id;
  {
    FiringStore store(storage);
    boot(store);
    id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
  }

  SUBCASE("storage full: verified erasure leaves no resumable progress") {
    FiringStore store(storage);
    boot(store);
    storage.fault = MemoryStorage::Fault::FULL;
    CHECK(store.end(id, FiringOutcome::DISCARDED, 0, 0));
    // forgotten in RAM even so, so a new firing can start
    CHECK_FALSE(store.has_interrupted());
    storage.fault = MemoryStorage::Fault::NONE;
    auto firing = offered(storage);
    // shown without progress: never resumable
    REQUIRE(firing);
    CHECK_FALSE(firing->progress);
  }

  SUBCASE("reset mid-write: a damaged end record offers nothing") {
    FiringStore store(storage);
    boot(store);
    REQUIRE(store.resume(id, 1797630100, 980));
    storage.fault = MemoryStorage::Fault::INTERRUPT;
    CHECK(store.end(id, FiringOutcome::CANCELLED, 0, 0));
    storage.fault = MemoryStorage::Fault::NONE;
    // put the progress back, as if the reset came before the erase
    storage.records[FIRING_PROGRESS_KEY] = encode_progress(progress_of(id));
    CHECK_FALSE(offered(storage));
  }
}

TEST_CASE("a reset before the end is written can only show the firing for review") {
  // KilnApi turns the heater off before it writes the end. A reset between
  // the two leaves the checkpoint, which is offered for review: the heater
  // stays off until the operator resumes it.
  MemoryStorage storage;
  {
    FiringStore store(storage);
    boot(store);
    const uint32_t id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
    // the end is never written: the reset happened first
  }
  FiringStore store(storage);
    boot(store);
  CHECK(store.has_interrupted());
  CHECK_FALSE(store.last_end());
}

TEST_CASE("records from newer firmware, or unreadable storage, disable the store") {
  MemoryStorage storage;
  {
    FiringStore store(storage);
    boot(store);
    const uint32_t id = store.begin(bisque());
    REQUIRE(store.checkpoint(progress_of(id)));
  }

  SUBCASE("a CRC-valid record in an unknown format") {
    // the copy the checkpoint didn't use, as newer firmware might write it
    const size_t used = storage.records.count(FIRING_PROGRESS_KEY) ? FIRING_PROGRESS_KEY : FIRING_PROGRESS_KEY + 1;
    RecordBytes newer = storage.records.at(used);
    newer.resize(newer.size() - 4);
    newer[0] = 2;
    record::seal(newer);
    storage.records[used == FIRING_PROGRESS_KEY ? FIRING_PROGRESS_KEY + 1 : FIRING_PROGRESS_KEY] = newer;
  }
  SUBCASE("a read error") { storage.fault = MemoryStorage::Fault::READ_ERROR; }

  FiringStore store(storage);
  CHECK_FALSE(store.load());
  CHECK_FALSE(store.ready());
  CHECK_FALSE(store.has_interrupted());
  const auto before = storage.records;
  const unsigned writes = storage.writes;
  // firings are still numbered, from 1 on every boot, but never recorded
  const uint32_t id = store.begin(bisque());
  CHECK(id == 1);
  CHECK_FALSE(store.recorded(id));
  CHECK_FALSE(store.checkpoint(progress_of(id)));
  CHECK(store.end(id, FiringOutcome::CANCELLED, 0, 0));
  CHECK_FALSE(store.cancel(store.begin(bisque()), 0, 0));
  CHECK(store.has_pending_end());
  CHECK(storage.writes == writes);
  CHECK(storage.records == before);
}

TEST_CASE("cancel retries an unreadable boot before acknowledging a stop") {
  test::Controller c;
  REQUIRE(c.start({{3600, 800, 10}}));
  c.storage.fault = MemoryStorage::Fault::READ_ERROR;
  FiringStore reboot(c.storage);
  REQUIRE_FALSE(reboot.load());
  CHECK_FALSE(reboot.cancel(0, c.clock(), 0));
  CHECK(reboot.has_pending_end());
  c.storage.fault = MemoryStorage::Fault::NONE;
  REQUIRE(offered(c.storage));
  CHECK(reboot.cancel(0, c.clock(), 0));
  CHECK_FALSE(reboot.has_pending_end());
  CHECK_FALSE(offered(c.storage));
}

TEST_CASE("records round-trip and reject what doesn't fit") {
  FiringSnapshot snapshot = bisque();
  snapshot.id = 7;
  snapshot.start_temperature = -5;
  FiringSnapshot decoded;
  REQUIRE(decode_snapshot(encode_snapshot(snapshot), decoded));
  CHECK(decoded == snapshot);

  FiringProgress progress = progress_of(7);
  progress.sequence = 3;
  FiringProgress read;
  REQUIRE(decode_progress(encode_progress(progress), read));
  CHECK(read == progress);

  FiringEnd end{7, FiringOutcome::FAULT, 5, 6.5f};
  FiringEnd read_end;
  REQUIRE(decode_end(encode_end(end), read_end));
  CHECK(read_end.outcome == FiringOutcome::FAULT);

  SUBCASE("a hold with no time left, or a ramp with some") {
    progress.hold_remaining = 0;
    CHECK_FALSE(decode_progress(encode_progress(progress), read));
    progress.phase = FiringPhase::RAMP;
    progress.hold_remaining = 5;
    CHECK_FALSE(decode_progress(encode_progress(progress), read));
  }
  SUBCASE("a reading that isn't a number") {
    progress.temperature = NAN;
    CHECK_FALSE(decode_progress(encode_progress(progress), read));
  }
  SUBCASE("a snapshot with a step out of range, or none") {
    snapshot.steps = {{80, 1401, 0}};
    CHECK_FALSE(decode_snapshot(encode_snapshot(snapshot), decoded));
    snapshot.steps.clear();
    CHECK_FALSE(decode_snapshot(encode_snapshot(snapshot), decoded));
  }
  SUBCASE("id 0") {
    snapshot.id = 0;
    CHECK_FALSE(decode_snapshot(encode_snapshot(snapshot), decoded));
    progress.id = 0;
    CHECK_FALSE(decode_progress(encode_progress(progress), read));
  }
  SUBCASE("an unknown outcome") {
    RecordBytes bytes = encode_end(end);
    bytes.resize(bytes.size() - 4);
    bytes[5] = 9;
    record::seal(bytes);
    CHECK_FALSE(decode_end(bytes, read_end));
  }
}

// ---- KilnApi around a store that can't save: support/controller.h. The
// simulator's store never fails, so these have no TS port. ----

namespace {

const std::vector<ScheduleStep> SCHEDULE = {{600, 300, 10}, {300, 200, 0}};

void ramp_to(test::Controller &c, const test::ThermalModel &model, float target) {
  for (int t = 0; t < 24 * 3600 && c.kiln.target_temperature < target; t++)
    c.tick(model);
  REQUIRE(c.kiln.target_temperature >= target);
}

}  // namespace

TEST_CASE("a firing that couldn't be saved still has an id, but no checkpoints") {
  test::Controller c;
  test::ThermalModel model;
  REQUIRE(c.start(SCHEDULE));
  const uint32_t first = c.state_id();
  REQUIRE(c.cancel());
  c.storage.fault = MemoryStorage::Fault::FULL;
  REQUIRE(c.start(SCHEDULE));
  const uint32_t id = c.state_id();
  CHECK(id == first + 1);
  CHECK_FALSE(c.store->recorded(id));
  // storage works again, but the firing has no snapshot to checkpoint against
  c.storage.fault = MemoryStorage::Fault::NONE;
  const unsigned writes = c.storage.writes;
  ramp_to(c, model, 150.0f);
  CHECK(c.state_id() == id);

  SUBCASE("a power cut offers nothing") {
    CHECK(c.storage.writes == writes);
    c.power_cut(60, model);
    CHECK_FALSE(c.review());
  }
  SUBCASE("stopping it writes nothing and leaves nothing pending") {
    CHECK(c.cancel());
    CHECK(c.storage.writes == writes);
    CHECK_FALSE(c.store->has_pending_end());
    CHECK(c.store->last_end()->id == first);
    // within a boot the next firing's id is still new
    REQUIRE(c.start(SCHEDULE));
    CHECK(c.state_id() == id + 1);
  }
}

TEST_CASE("with the firing records disabled, firings still have ids") {
  test::Controller c;
  test::ThermalModel model;
  c.storage.fault = MemoryStorage::Fault::READ_ERROR;
  c.store = std::make_unique<FiringStore>(c.storage);
  REQUIRE_FALSE(c.store->load());
  c.storage.fault = MemoryStorage::Fault::NONE;
  const unsigned writes = c.storage.writes;
  REQUIRE(c.start(SCHEDULE));
  CHECK(c.state_id() == 1);
  ramp_to(c, model, 150.0f);
  // Cancel can now verify the store is empty. Keep ids unique this boot.
  CHECK(c.cancel());
  CHECK(c.storage.writes == writes);
  REQUIRE(c.start(SCHEDULE));
  CHECK(c.state_id() == 2);
  CHECK(c.store->recorded(2));
  c.fault();
  CHECK_FALSE(c.store->has_pending_end());
}

TEST_CASE("the latest matching end and snapshot restore a summary for less than a day") {
  test::Controller c;
  REQUIRE(c.start(bisque().steps, "Bisque"));
  const auto start = c.now;
  c.now += 3600;
  c.kiln.current_temperature = 515.5f;
  REQUIRE(c.cancel());
  REQUIRE(c.summary);
  auto snapshot = c.summary->snapshot;
  CHECK(snapshot.name == "Bisque");
  CHECK(snapshot.steps == bisque().steps);
  CHECK(snapshot.started_at == start);
  CHECK(snapshot.start_temperature == 20);
  c.boot();
  REQUIRE(c.summary);
  CHECK(c.summary->snapshot == snapshot);
  CHECK(c.summary->end.outcome == FiringOutcome::CANCELLED);
  CHECK(c.summary->end.peak_temperature == 515.5f);
  CHECK(c.summary->end.ended_at == c.now);
  CHECK_FALSE(c.summary->recent(0, 0));
  CHECK_FALSE(c.summary->recent(c.now - 1, 0));
  CHECK(c.summary->recent(c.now + 86399, 0));
  CHECK_FALSE(c.summary->recent(c.now + 86400, 0));
  CHECK_FALSE(c.heating);
  REQUIRE(c.start(bisque().steps));
  CHECK_FALSE(c.summary);
  c.boot();
  CHECK_FALSE(c.summary);
  REQUIRE(c.review());
  REQUIRE(c.cancel());
  c.boot();
  CHECK_FALSE(c.summary);
}

TEST_CASE("unsynced shutdown uses elapsed time until reboot") {
  test::Controller c;
  c.clock_synced = false;
  REQUIRE(c.start(bisque().steps));
  c.uptime = 300;
  c.fault();
  REQUIRE(c.summary);
  CHECK(c.summary->end.outcome == FiringOutcome::FAULT);
  CHECK(c.summary->end.ended_at == 0);
  CHECK(c.summary->recent(0, 300 + 86399));
  CHECK_FALSE(c.summary->recent(0, 300 + 86400));
  c.boot();
  REQUIRE(c.summary);
  CHECK_FALSE(c.summary->recent(c.now, 0));
}

TEST_CASE("restoring a summary never writes or pairs an end with the wrong schedule") {
  test::Controller c;
  REQUIRE(c.start(bisque().steps, "Previous"));
  REQUIRE(c.cancel());
  REQUIRE(c.start({{100, 20, 0}}, "Latest"));
  for (int tick = 0; tick < 5 && c.kiln.runner.running(); ++tick)
    c.update();
  REQUIRE_FALSE(c.heating);
  REQUIRE(c.summary);
  REQUIRE(c.summary->end.outcome == FiringOutcome::COMPLETED);
  const auto writes = c.storage.writes;
  SUBCASE("matching records") {
    c.boot();
    REQUIRE(c.summary);
    CHECK(c.summary->snapshot.name == "Latest");
  }
  SUBCASE("damaged newest snapshot") {
    c.storage.records.at(FIRING_SNAPSHOT_KEY + (c.summary->end.id & 1)).back() ^= 1;
    c.boot();
    CHECK_FALSE(c.summary);
  }
  SUBCASE("damaged end record") {
    c.storage.records.at(FIRING_END_KEY).back() ^= 1;
    c.boot();
    CHECK_FALSE(c.summary);
  }
  CHECK(c.storage.writes == writes);
}
