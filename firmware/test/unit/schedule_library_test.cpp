#include <doctest/doctest.h>
#include "support/library_storage.h"
#include "json_contract.h"

using namespace esphome::kiln_api;

TEST_CASE("failed writes retain the previous schedule and independent slots") {
  MemoryStorage storage;
  ScheduleLibrary library(storage);
  REQUIRE(library.load());
  size_t slot;
  SavedSchedule first{0, 0, "first", {{20, 100, 3}}};
  SavedSchedule other{0, 0, "other", {{20, 200, 2}}};
  REQUIRE(library.save("", first, slot) == LibraryResult::OK);
  REQUIRE(library.save("", other, slot) == LibraryResult::OK);
  first.revision = 1;
  REQUIRE(library.save("0-1", first, slot) == LibraryResult::OK);
  CHECK(storage.writes == 2);
  SUBCASE("out of space") { storage.fault = MemoryStorage::Fault::FULL; }
  SUBCASE("interrupted save") { storage.fault = MemoryStorage::Fault::INTERRUPT; }
  SUBCASE("bad readback") { storage.fault = MemoryStorage::Fault::CORRUPT; }
  first.name = "new";
  CHECK(library.save("0-1", first, slot) == LibraryResult::STORAGE);
  ScheduleLibrary reboot(storage);
  REQUIRE(reboot.load());
  CHECK(reboot.entries()[0].name == "first");
  CHECK(reboot.entries()[0].revision == 1);
  CHECK(reboot.entries()[1].name == "other");
  storage.fault = MemoryStorage::Fault::NONE;
  REQUIRE(reboot.save("0-1", first, slot) == LibraryResult::OK);
  CHECK(reboot.entries()[0].revision == 2);
}

namespace {
// Rewrites a stored record's format byte and recomputes its CRC, as a newer
// firmware would have framed it.
void reformat(RecordBytes &bytes, uint8_t format) {
  bytes.resize(bytes.size() - 4);
  bytes.front() = format;
  uint32_t crc = UINT32_MAX;
  for (uint8_t byte : bytes) {
    crc ^= byte;
    for (int bit = 0; bit < 8; ++bit)
      crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320U : 0U);
  }
  crc = ~crc;
  for (int i = 0; i < 4; ++i)
    bytes.push_back(static_cast<uint8_t>(crc >> (8 * i)));
}

// Slot 0 with copy 1 at revision 1 and copy 0 at revision 2.
MemoryStorage two_copies() {
  MemoryStorage storage;
  ScheduleLibrary library(storage);
  REQUIRE(library.load());
  size_t slot;
  SavedSchedule entry{0, 0, "bisque", {{80, 600, 0}}};
  REQUIRE(library.save("", entry, slot) == LibraryResult::OK);
  entry.revision = 1;
  entry.name = "glaze";
  REQUIRE(library.save("0-1", entry, slot) == LibraryResult::OK);
  REQUIRE(storage.records.size() == 2);
  return storage;
}
}  // namespace

TEST_CASE("a damaged copy, even in its format byte, falls back to its sibling") {
  MemoryStorage storage = two_copies();
  std::string name;
  uint32_t revision = 0;
  SUBCASE("newer copy, format byte") {
    storage.records[0].front() = 0;
    name = "bisque", revision = 1;
  }
  SUBCASE("newer copy, format byte claims a future format") {
    storage.records[0].front() = 2;
    name = "bisque", revision = 1;
  }
  SUBCASE("older copy, format byte") {
    storage.records[1].front() = 0;
    name = "glaze", revision = 2;
  }
  SUBCASE("newer copy, truncated") {
    storage.records[0].resize(3);
    name = "bisque", revision = 1;
  }
  ScheduleLibrary library(storage);
  REQUIRE(library.load());
  CHECK(library.entries()[0].name == name);
  CHECK(library.entries()[0].revision == revision);
  // The next save overwrites the damaged copy and keeps the valid one.
  size_t slot;
  SavedSchedule edit{0, revision, "stoneware", {{100, 1200, 10}}};
  REQUIRE(library.save("0-1", edit, slot) == LibraryResult::OK);
  ScheduleLibrary reboot(storage);
  REQUIRE(reboot.load());
  CHECK(reboot.entries()[0].name == "stoneware");
  CHECK(reboot.entries()[0].revision == revision + 1);
}

TEST_CASE("a valid record in a future format disables the library even beside a current copy") {
  MemoryStorage storage = two_copies();
  SUBCASE("newer copy") { reformat(storage.records[0], 2); }
  SUBCASE("older copy") { reformat(storage.records[1], 2); }
  const auto before = storage.records;
  ScheduleLibrary library(storage);
  CHECK_FALSE(library.load());
  std::string body = R"({"revision":2,"name":"new","schedule":[[1,2,3]]})";
  CHECK(library_request(library, "0-1", false, &body, false).status == 409);
  CHECK(storage.records == before);
}

TEST_CASE("unknown formats, unreadable storage and unrecoverable records fail closed") {
  MemoryStorage storage;
  SUBCASE("future format") {
    storage.records[1] = {2, 0, 0, 0, 0};
    reformat(storage.records[1], 2);
  }
  SUBCASE("unframed record") { storage.records[1] = {2}; }
  SUBCASE("broken record") { storage.records[1] = {1}; }
  SUBCASE("both copies damaged") {
    storage = two_copies();
    storage.records[0].front() = 0;
    storage.records[1].back() ^= 1;
    storage.writes = 0;
  }
  SUBCASE("read failure") { storage.fault = MemoryStorage::Fault::READ_ERROR; }
  ScheduleLibrary library(storage);
  CHECK_FALSE(library.load());
  std::string body = R"({"name":"new","schedule":[[1,2,3]]})";
  CHECK(library_request(library, "", false, &body, false).status == 409);
  CHECK(storage.writes == 0);
}

TEST_CASE("twenty maximum sized schedules fit and remain editable") {
  MemoryStorage storage;
  ScheduleLibrary library(storage);
  REQUIRE(library.load());
  size_t slot;
  SavedSchedule entry{0, 0, "", std::vector<ScheduleStep>(40, {9999, 1400, 43200})};
  for (int i = 0; i < 20; ++i) {
    entry.name.assign(64, 'A' + i);
    REQUIRE(library.save("", entry, slot) == LibraryResult::OK);
    CHECK(storage.records.at(2 * i + 1).size() == RECORD_MAX_BYTES);
  }
  REQUIRE(library.load());
  CHECK(library.entries()[19].steps == entry.steps);
  entry.name = "bisque";
  CHECK(library.save("", entry, slot) == LibraryResult::FULL);
  entry.revision = 1;
  CHECK(library.save("0-1", entry, slot) == LibraryResult::OK);
  CHECK(library.entries()[0].name == "bisque");
  CHECK(library_request(library, "", false, nullptr, true).status == 200);
  std::string body = R"({"revision":2})";
  CHECK(library_request(library, "0-1", true, &body, true).status == 409);
  CHECK(storage.writes == 21);
}

TEST_CASE("a failed deletion or reuse leaves the last committed slot intact") {
  MemoryStorage storage;
  ScheduleLibrary library(storage);
  REQUIRE(library.load());
  size_t slot;
  SavedSchedule entry{0, 0, "bisque", {{80, 600, 0}}};
  SavedSchedule deletion{0, 1, "", {}};
  REQUIRE(library.save("", entry, slot) == LibraryResult::OK);
  storage.fault = MemoryStorage::Fault::INTERRUPT;
  CHECK(library.save("0-1", deletion, slot) == LibraryResult::STORAGE);
  REQUIRE(library.load());
  CHECK(library.find("0-1") == 0);
  storage.fault = MemoryStorage::Fault::NONE;
  REQUIRE(library.save("0-1", deletion, slot) == LibraryResult::OK);
  storage.fault = MemoryStorage::Fault::INTERRUPT;
  CHECK(library.save("", entry, slot) == LibraryResult::STORAGE);
  REQUIRE(library.load());
  CHECK(library.find("0-1") == LIBRARY_CAPACITY);
  storage.fault = MemoryStorage::Fault::NONE;
  REQUIRE(library.save("", entry, slot) == LibraryResult::OK);
  REQUIRE(library.load());
  CHECK(library.find("0-2") == 0);
  CHECK(library.save("0-1", deletion, slot) == LibraryResult::MISSING);
}
