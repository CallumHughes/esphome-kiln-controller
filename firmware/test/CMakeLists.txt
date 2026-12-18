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

set(COMPONENT_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../components/kiln_api)

add_executable(kiln_api_tests
  main.cpp
  unit/schedule_runner_test.cpp
  simulation/firing_simulation_test.cpp
  regression/equivalence_test.cpp
  ${COMPONENT_DIR}/schedule_runner.cpp
)
# tests include "support/..." from here, and component headers by name
target_include_directories(kiln_api_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR} ${COMPONENT_DIR})
target_link_libraries(kiln_api_tests PRIVATE doctest::doctest)
if(MSVC)
  target_compile_options(kiln_api_tests PRIVATE /W4 /WX)
else()
  target_compile_options(kiln_api_tests PRIVATE -Wall -Wextra -Werror)
endif()

enable_testing()
add_test(NAME kiln_api_tests COMMAND kiln_api_tests)
