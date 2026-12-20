#pragma once

// Framing shared by every record kiln_api keeps in flash: the schedule
// library's and the firing checkpoint's. Plain C++17, no ESPHome includes.
//
// Every record, of every format present and future, starts with its format
// byte and ends with a CRC-32 of everything before it. That framing tells a
// record written by newer firmware, which must never be overwritten, from a
// damaged copy, which may be.

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

namespace esphome::kiln_api {

using RecordBytes = std::vector<uint8_t>;

// Where records live: NVS on the device, a map in the host tests.
class RecordStorage {
 public:
  enum class Read { MISSING, FOUND, ERROR };
  virtual Read read(size_t key, RecordBytes &bytes) = 0;
  virtual bool write(size_t key, const RecordBytes &bytes) = 0;
  // Remove a record. NVS erases without needing free space, so this works
  // when a write can't.
  virtual bool erase(size_t key) = 0;
  virtual ~RecordStorage() = default;
};

namespace record {

inline uint32_t checksum(const uint8_t *data, size_t size) {
  uint32_t crc = UINT32_MAX;
  for (size_t i = 0; i < size; ++i) {
    crc ^= data[i];
    for (int bit = 0; bit < 8; ++bit)
      crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320U : 0U);
  }
  return ~crc;
}

inline uint32_t checksum(const RecordBytes &bytes) { return checksum(bytes.data(), bytes.size()); }

// Little endian. Only the encoded bytes go to flash, never compiler padding.
inline void append(RecordBytes &bytes, uint32_t value, unsigned width) {
  for (unsigned i = 0; i < width; ++i)
    bytes.push_back(static_cast<uint8_t>(value >> (8 * i)));
}

inline uint32_t number(const RecordBytes &bytes, size_t offset, unsigned width) {
  uint32_t value = 0;
  for (unsigned i = 0; i < width; ++i)
    value |= uint32_t(bytes[offset + i]) << (8 * i);
  return value;
}

inline void append_float(RecordBytes &bytes, float value) {
  uint32_t bits;
  static_assert(sizeof(bits) == sizeof(value), "32-bit float");
  std::memcpy(&bits, &value, sizeof(bits));
  append(bytes, bits, 4);
}

inline float number_float(const RecordBytes &bytes, size_t offset) {
  uint32_t bits = number(bytes, offset, 4);
  float value;
  std::memcpy(&value, &bits, sizeof(value));
  return value;
}

// Appends the CRC of everything so far.
inline void seal(RecordBytes &bytes) { append(bytes, checksum(bytes), 4); }

// True when the last four bytes are the CRC of the rest.
inline bool framed(const RecordBytes &bytes) {
  if (bytes.size() < 5)
    return false;
  return number(bytes, bytes.size() - 4, 4) == checksum(bytes.data(), bytes.size() - 4);
}

}  // namespace record
}  // namespace esphome::kiln_api
