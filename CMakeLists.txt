cmake_minimum_required(VERSION 3.16)
project(newt VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(GECKO_DIR "${CMAKE_CURRENT_SOURCE_DIR}/vendor/gecko")
set(GECKO_BIN_DIR "${GECKO_DIR}/bin")

if(NOT EXISTS "${GECKO_BIN_DIR}/firefox")
    message(FATAL_ERROR "Gecko runtime not found! Run ./scripts/fetch-gecko.sh first.")
endif()

find_package(Threads REQUIRED)

add_executable(newt
    src/main.cpp
)

target_link_libraries(newt PRIVATE Threads::Threads)
