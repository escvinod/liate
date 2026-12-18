cmake_minimum_required(VERSION 3.28)
project(liate_cpp VERSION 0.6.0 LANGUAGES CXX)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(LIATE_ENABLE_RUNTIME "Build native HTTP/MCP/SQLite runtime helpers" ON)

set(LIATE_ROOT "${CMAKE_CURRENT_SOURCE_DIR}")
set(LIATE_RUST_INCLUDE "${LIATE_ROOT}/rust/ffi/include")
set(LIATE_RUST_RELEASE_DIR "${LIATE_ROOT}/target/release")
set(LIATE_RUST_DEBUG_DIR "${LIATE_ROOT}/target/debug")

find_library(LIATE_RUST_CORE_LIB
  NAMES libliate_rust_core.a liate_rust_core.a liate_rust_core
  PATHS "${LIATE_RUST_RELEASE_DIR}" "${LIATE_RUST_DEBUG_DIR}"
  NO_DEFAULT_PATH
  REQUIRED
)

get_filename_component(LIATE_RUST_CORE_EXT "${LIATE_RUST_CORE_LIB}" EXT)
if(LIATE_RUST_CORE_EXT STREQUAL ".a")
  set(LIATE_STATIC_RUST ON)
else()
  set(LIATE_STATIC_RUST OFF)
endif()

get_filename_component(LIATE_CXX_BIN_DIR "${CMAKE_CXX_COMPILER}" DIRECTORY)
get_filename_component(LIATE_CXX_PREFIX_DIR "${LIATE_CXX_BIN_DIR}" DIRECTORY)

if(WIN32 AND EXISTS "${LIATE_CXX_PREFIX_DIR}/include/sqlite3.h")
  list(APPEND CMAKE_PREFIX_PATH "${LIATE_CXX_PREFIX_DIR}")
elseif(WIN32 AND EXISTS "C:/msys64/ucrt64/include/sqlite3.h")
  list(APPEND CMAKE_PREFIX_PATH "C:/msys64/ucrt64")
endif()
find_package(SQLite3 REQUIRED)
if(MINGW)
  find_library(LIATE_SQLITE_STATIC NAMES libsqlite3.a PATHS "${LIATE_CXX_PREFIX_DIR}/lib" "C:/msys64/ucrt64/lib")
  find_library(LIATE_WINPTHREAD_STATIC NAMES libwinpthread.a PATHS "${LIATE_CXX_PREFIX_DIR}/lib" "C:/msys64/ucrt64/lib")
endif()
if(MINGW AND LIATE_SQLITE_STATIC)
  set(LIATE_SQLITE_TARGET "${LIATE_SQLITE_STATIC}")
  set(LIATE_STATIC_SQLITE ON)
else()
  set(LIATE_SQLITE_TARGET SQLite::SQLite3)
  set(LIATE_STATIC_SQLITE OFF)
endif()

add_library(liate_core STATIC
  src/core/json.cpp
  src/core/rust_bridge.cpp
  src/core/agent.cpp
  src/core/c_api.cpp
  src/environment/dotenv.cpp
  src/environment/sandbox.cpp
  src/environment/liate_fs.cpp
  src/environment/logs.cpp
  src/environment/tracer.cpp
  src/llm/providers.cpp
  src/llm/sse_parser.cpp
  src/llm/http_client.cpp
  src/llm/router.cpp
  src/integration/memory.cpp
  src/integration/knowledge.cpp
  src/integration/connectors.cpp
  src/tools/builtin.cpp
  src/tools/mcp_client.cpp
  src/tools/registry.cpp
  src/agent/checkpoint.cpp
  src/agent/react_loop.cpp
  src/agent/codeact.cpp
  src/agent/vm.cpp
  src/agent/loop.cpp
  src/agent/orchestrator.cpp
  src/agent/multi_agent.cpp
  src/runtime/cron.cpp
  src/runtime/server.cpp
)

target_include_directories(liate_core
  PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/include"
    "${LIATE_RUST_INCLUDE}"
    ${SQLite3_INCLUDE_DIRS}
)

if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(liate_core PRIVATE -ffunction-sections -fdata-sections)
endif()

target_link_libraries(liate_core PUBLIC "${LIATE_RUST_CORE_LIB}" "${LIATE_SQLITE_TARGET}")

add_library(liate_shared SHARED src/core/c_api.cpp)
set_target_properties(liate_shared PROPERTIES OUTPUT_NAME "liate")
if(WIN32)
  set_target_properties(liate_shared PROPERTIES PREFIX "")
endif()
target_compile_definitions(liate_shared PRIVATE LIATE_EXPORTS)
target_link_libraries(liate_shared PRIVATE liate_core)
if(MINGW)
  if(LIATE_WINPTHREAD_STATIC)
    target_link_options(liate_shared PRIVATE -static-libgcc -static-libstdc++ -Wl,-Bstatic,--whole-archive "${LIATE_WINPTHREAD_STATIC}" -Wl,--no-whole-archive,-Bdynamic -s -Wl,--gc-sections)
  else()
    target_link_options(liate_shared PRIVATE -static-libgcc -static-libstdc++ -s -Wl,--gc-sections)
  endif()
elseif(UNIX AND NOT APPLE)
  set_target_properties(liate_shared PROPERTIES BUILD_RPATH "$ORIGIN" INSTALL_RPATH "$ORIGIN")
  target_link_options(liate_shared PRIVATE -s -Wl,--gc-sections)
elseif(APPLE)
  set_target_properties(liate_shared PROPERTIES BUILD_RPATH "@loader_path" INSTALL_RPATH "@loader_path")
  target_link_options(liate_shared PRIVATE -Wl,-dead_strip)
endif()

if(WIN32)
  # Only copy sidecar DLLs if Rust or SQLite was linked dynamically
  if(NOT LIATE_STATIC_RUST)
    if(EXISTS "${LIATE_RUST_RELEASE_DIR}/liate_rust_core.dll")
      set(LIATE_RUST_DLL "${LIATE_RUST_RELEASE_DIR}/liate_rust_core.dll")
    elseif(EXISTS "${LIATE_RUST_DEBUG_DIR}/liate_rust_core.dll")
      set(LIATE_RUST_DLL "${LIATE_RUST_DEBUG_DIR}/liate_rust_core.dll")
    endif()
  endif()
  if(NOT LIATE_STATIC_SQLITE AND EXISTS "C:/msys64/ucrt64/bin/libsqlite3-0.dll")
    set(LIATE_SQLITE_DLL "C:/msys64/ucrt64/bin/libsqlite3-0.dll")
  endif()
  if(NOT MINGW AND EXISTS "C:/msys64/ucrt64/bin/libwinpthread-1.dll")
    set(LIATE_PTHREAD_DLL "C:/msys64/ucrt64/bin/libwinpthread-1.dll")
  endif()
  target_link_libraries(liate_core PUBLIC ws2_32 bcrypt crypt32 secur32 ncrypt userenv ntdll dbghelp synchronization iphlpapi)
elseif(APPLE)
  if(EXISTS "${LIATE_RUST_RELEASE_DIR}/libliate_rust_core.dylib")
    set(LIATE_RUST_DLL "${LIATE_RUST_RELEASE_DIR}/libliate_rust_core.dylib")
  elseif(EXISTS "${LIATE_RUST_DEBUG_DIR}/libliate_rust_core.dylib")
    set(LIATE_RUST_DLL "${LIATE_RUST_DEBUG_DIR}/libliate_rust_core.dylib")
  endif()
else()
  if(EXISTS "${LIATE_RUST_RELEASE_DIR}/libliate_rust_core.so")
    set(LIATE_RUST_DLL "${LIATE_RUST_RELEASE_DIR}/libliate_rust_core.so")
  elseif(EXISTS "${LIATE_RUST_DEBUG_DIR}/libliate_rust_core.so")
    set(LIATE_RUST_DLL "${LIATE_RUST_DEBUG_DIR}/libliate_rust_core.so")
  endif()
  target_link_libraries(liate_core PUBLIC dl pthread)
endif()

enable_testing()

add_executable(liate_cpp_tests tests/test_core.cpp)
target_link_libraries(liate_cpp_tests PRIVATE liate_core)

add_executable(liate_cpp_env_tests tests/test_env.cpp)
target_link_libraries(liate_cpp_env_tests PRIVATE liate_core)

add_executable(liate_cpp_llm_tests tests/test_llm.cpp)
target_link_libraries(liate_cpp_llm_tests PRIVATE liate_core)

add_executable(liate_cpp_integration_tests tests/test_integration.cpp)
target_link_libraries(liate_cpp_integration_tests PRIVATE liate_core)

add_executable(liate_cpp_tools_tests tests/test_tools.cpp)
target_link_libraries(liate_cpp_tools_tests PRIVATE liate_core)

add_executable(liate_cpp_agent_tests tests/test_agent.cpp)
target_link_libraries(liate_cpp_agent_tests PRIVATE liate_core)

add_executable(liate_cpp_runtime_tests tests/test_runtime.cpp)
target_link_libraries(liate_cpp_runtime_tests PRIVATE liate_core)

add_executable(liate_cpp liate.cpp)
target_link_libraries(liate_cpp PRIVATE liate_core)

add_executable(liate_example_starter examples/starter_agent.cpp)
target_link_libraries(liate_example_starter PRIVATE liate_core)

add_executable(liate_agent_cpp agent.cpp)
target_link_libraries(liate_agent_cpp PRIVATE liate_core)

add_executable(liate_cpp_bench benchmark/benchmark_cpp.cpp)
target_link_libraries(liate_cpp_bench PRIVATE liate_core)
foreach(target_name liate_cpp liate_example_starter liate_agent_cpp liate_cpp_bench liate_cpp_tests liate_cpp_env_tests liate_cpp_llm_tests liate_cpp_integration_tests liate_cpp_tools_tests liate_cpp_agent_tests liate_cpp_runtime_tests)
  if(MINGW)
    target_link_options(${target_name} PRIVATE -static -s -Wl,--gc-sections)
  elseif(UNIX AND NOT APPLE)
    set_target_properties(${target_name} PROPERTIES BUILD_RPATH "$ORIGIN" INSTALL_RPATH "$ORIGIN")
    target_link_options(${target_name} PRIVATE -s -Wl,--gc-sections)
  elseif(APPLE)
    set_target_properties(${target_name} PROPERTIES BUILD_RPATH "@loader_path" INSTALL_RPATH "@loader_path")
    target_link_options(${target_name} PRIVATE -Wl,-dead_strip)
  endif()
  if(DEFINED LIATE_RUST_DLL)
    add_custom_command(TARGET ${target_name} POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "${LIATE_RUST_DLL}"
        "$<TARGET_FILE_DIR:${target_name}>"
    )
  endif()
  if(WIN32 AND DEFINED LIATE_SQLITE_DLL)
    add_custom_command(TARGET ${target_name} POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "${LIATE_SQLITE_DLL}"
        "$<TARGET_FILE_DIR:${target_name}>"
    )
  endif()
  if(WIN32 AND DEFINED LIATE_PTHREAD_DLL)
    add_custom_command(TARGET ${target_name} POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "${LIATE_PTHREAD_DLL}"
        "$<TARGET_FILE_DIR:${target_name}>"
    )
  endif()
endforeach()

add_test(NAME liate_cpp_core_tests COMMAND liate_cpp_tests)
add_test(NAME liate_cpp_env_tests COMMAND liate_cpp_env_tests)
add_test(NAME liate_cpp_llm_tests COMMAND liate_cpp_llm_tests)
add_test(NAME liate_cpp_integration_tests COMMAND liate_cpp_integration_tests)
add_test(NAME liate_cpp_tools_tests COMMAND liate_cpp_tools_tests)
add_test(NAME liate_cpp_agent_tests COMMAND liate_cpp_agent_tests)
add_test(NAME liate_cpp_runtime_tests COMMAND liate_cpp_runtime_tests)
