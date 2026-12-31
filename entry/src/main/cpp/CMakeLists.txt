cmake_minimum_required(VERSION 3.24)
project(mangamt LANGUAGES C CXX)

if(CMAKE_SYSTEM_NAME STREQUAL "OHOS")
    # Keep __FILE__ and diagnostics in both the bridge and fetched dependencies
    # independent of the build machine, including out-of-tree builds.
    add_compile_options("-ffile-prefix-map=${CMAKE_CURRENT_BINARY_DIR}=build"
                        "-ffile-prefix-map=${CMAKE_CURRENT_SOURCE_DIR}=src")
endif()

# Only the CPU inference library is needed. No servers, network tools or model
# downloads are built into the reader. An archive can be pre-seeded for offline builds.
include(FetchContent)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_METAL OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_BLAS OFF CACHE BOOL "" FORCE)
set(GGML_ACCELERATE OFF CACHE BOOL "" FORCE)
set(GGML_LLAMAFILE OFF CACHE BOOL "" FORCE)
set(LLAMA_OPENSSL OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_IS_DEV OFF CACHE BOOL "" FORCE)
set(LLAMA_ALL_WARNINGS OFF CACHE BOOL "" FORCE)
set(ARCHIVE "${CMAKE_CURRENT_SOURCE_DIR}/../../../../tools/build/manga/llama.tar.gz")
if(NOT EXISTS "${ARCHIVE}")
    set(ARCHIVE "https://codeload.github.com/ggml-org/llama.cpp/tar.gz/refs/tags/v1.2.0")
endif()
FetchContent_Declare(llama_cpp URL "${ARCHIVE}"
    URL_HASH SHA256=37b7738ab4410424bc0534720c39b9cfd0157f2ee99f971b2428f512c386f895)
FetchContent_MakeAvailable(llama_cpp)

if(CMAKE_SYSTEM_NAME STREQUAL "OHOS")
    # This file uses __linux__ only to select pthread_setaffinity_np, absent
    # from OHOS musl. Use ggml's portable scheduler for this source alone.
    set_source_files_properties("${llama_cpp_SOURCE_DIR}/ggml/src/ggml-cpu/ggml-cpu.c"
        TARGET_DIRECTORY ggml-cpu PROPERTIES COMPILE_OPTIONS "-U__linux__")
    add_library(mangamt SHARED manga_mt.cpp bridge.cpp)
    target_link_libraries(mangamt PRIVATE llama libace_napi.z.so)
else()
    add_executable(mangamt manga_mt.cpp ../../../../tests/manga-inference.cpp)
    target_include_directories(mangamt PRIVATE .)
    target_link_libraries(mangamt PRIVATE llama)
endif()
target_compile_features(mangamt PRIVATE cxx_std_17)
