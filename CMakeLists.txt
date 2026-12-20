cmake_minimum_required(VERSION 3.16)
project(newt VERSION 1.0.2 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT DEFINED NEWT_VERSION)
    set(NEWT_VERSION "dev")
endif()

set(NEWT_RUNTIME_DIR "${CMAKE_CURRENT_SOURCE_DIR}/vendor/newt-runtime")
set(LEGACY_GECKO_DIR "${CMAKE_CURRENT_SOURCE_DIR}/vendor/gecko")

if(EXISTS "${NEWT_RUNTIME_DIR}/bin/firefox")
    set(RUNTIME_BIN_DIR "${NEWT_RUNTIME_DIR}/bin")
elseif(EXISTS "${LEGACY_GECKO_DIR}/bin/firefox")
    set(RUNTIME_BIN_DIR "${LEGACY_GECKO_DIR}/bin")
else()
    message(FATAL_ERROR "Newt runtime not found! Run ./scripts/fetch-gecko.sh first.")
endif()

find_package(Threads REQUIRED)

add_executable(newt
    src/main.cpp
)

target_compile_definitions(newt PRIVATE NEWT_VERSION="${NEWT_VERSION}")
target_link_libraries(newt PRIVATE Threads::Threads)
