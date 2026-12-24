# Host tests for the plain C++ parts of the kiln_api component.
# Run with `pnpm --filter firmware test`.
cmake_minimum_required(VERSION 3.20)
project(kiln_api_tests LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(FetchContent)
FetchContent_Declare(
  doctest
  URL https://github.com/doctest/doctest/archive/refs/tags/v2.5.3.tar.gz
  URL_HASH SHA256=174ebc4e769928959614789c5b4e9c3d0a0f81a62bb608756b127bfebfb21331
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
# only the header is needed: skip doctest's own tests and install rules
set(DOCTEST_NO_INSTALL ON CACHE BOOL "" FORCE)
set(DOCTEST_WITH_TESTS OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(doctest)

# The ArduinoJson release ESPHome's json component pins (esphome/components/json/__init__.py
# for the ESPHome version in firmware/package.json), for json_contract.cpp.
FetchContent_Declare(
  ArduinoJson
  URL https://github.com/bblanchon/ArduinoJson/archive/refs/tags/v7.4.3.tar.gz
  URL_HASH SHA256=a2a8a277fc3cd0404499199bf1468682ea3688f354be0eaf6af8648366911257
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(ArduinoJson)

set(COMPONENT_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../components/kiln_api)

add_executable(kiln_api_tests
  main.cpp
  unit/schedule_runner_test.cpp
  unit/schedule_library_test.cpp
  unit/firing_store_test.cpp
  unit/firing_recovery_test.cpp
  unit/firing_events_test.cpp
  unit/firing_recorder_test.cpp
  unit/firing_recorder_flash_test.cpp
  simulation/firing_simulation_test.cpp
  contract/contract_test.cpp
  ${COMPONENT_DIR}/schedule_runner.cpp
  ${COMPONENT_DIR}/json_contract.cpp
  ${COMPONENT_DIR}/schedule_library.cpp
  ${COMPONENT_DIR}/firing_store.cpp
  ${COMPONENT_DIR}/firing_recovery.cpp
  ${COMPONENT_DIR}/firing_recorder.cpp
  ${COMPONENT_DIR}/firing_events.cpp
)
# tests include "support/..." from here, and component headers by name
target_include_directories(kiln_api_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR} ${COMPONENT_DIR})
target_link_libraries(kiln_api_tests PRIVATE doctest::doctest ArduinoJson)
target_compile_definitions(kiln_api_tests PRIVATE
  # event.py, whose event types the events test checks
  KILN_COMPONENT_DIR="${COMPONENT_DIR}"
  # the options esphome/components/json/json_util.h sets before including ArduinoJson
  ARDUINOJSON_ENABLE_STD_STRING=1
  ARDUINOJSON_USE_LONG_LONG=1
  # fixtures and JSON Schema the contract test reads
  KILN_CONTRACT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../../packages/contract"
)
if(MSVC)
  target_compile_options(kiln_api_tests PRIVATE /W4 /WX)
else()
  target_compile_options(kiln_api_tests PRIVATE -Wall -Wextra -Werror)
endif()

enable_testing()
add_test(NAME kiln_api_tests COMMAND kiln_api_tests)
