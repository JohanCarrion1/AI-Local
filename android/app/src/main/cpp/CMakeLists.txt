cmake_minimum_required(VERSION 3.22)
project(ailocal LANGUAGES C CXX)
# The installable development APK must run the same optimized CPU kernels as a
# release. AGP's Debug default (-O0) makes multi-billion-parameter inference crawl.
if(ANDROID)
    add_compile_options(-O3)
    add_link_options("-Wl,-z,max-page-size=16384")
endif()
include(FetchContent)
set(AUREN_LIBRARY_OUTPUT "${CMAKE_LIBRARY_OUTPUT_DIRECTORY}")
set(BUILD_SHARED_LIBS ON CACHE BOOL "" FORCE)
set(GGML_BACKEND_DL ON CACHE BOOL "" FORCE)
if(ANDROID_ABI STREQUAL "arm64-v8a")
    # Official runtime-dispatched Android NEON, dot-product, FP16 and i8mm
    # variants. Never force a modern ISA on an older phone.
    set(GGML_CPU_ALL_VARIANTS ON CACHE BOOL "" FORCE)
endif()
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_CPU_KLEIDIAI OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_MTMD ON CACHE BOOL "" FORCE)
set(LLAMA_SUBPROCESS OFF CACHE BOOL "" FORCE)
FetchContent_Declare(llama URL https://github.com/ggml-org/llama.cpp/archive/9581154a2250cc9e6948e4c2a2fc4b4e19d1a57e.tar.gz)
FetchContent_MakeAvailable(llama)
# Upstream places plugin libraries under bin/. Put every shared dependency and
# CPU module in AGP's native output directory so the APK contains the full engine.
function(auren_native_outputs directory)
    get_property(targets DIRECTORY "${directory}" PROPERTY BUILDSYSTEM_TARGETS)
    foreach(target IN LISTS targets)
        get_target_property(kind "${target}" TYPE)
        if(kind STREQUAL "SHARED_LIBRARY" OR kind STREQUAL "MODULE_LIBRARY")
            set_target_properties("${target}" PROPERTIES LIBRARY_OUTPUT_DIRECTORY "${AUREN_LIBRARY_OUTPUT}")
        endif()
    endforeach()
    get_property(children DIRECTORY "${directory}" PROPERTY SUBDIRECTORIES)
    foreach(child IN LISTS children)
        auren_native_outputs("${child}")
    endforeach()
endfunction()
if(AUREN_LIBRARY_OUTPUT)
    auren_native_outputs("${CMAKE_CURRENT_SOURCE_DIR}")
endif()
add_library(ailocal SHARED engine.cpp)
target_compile_features(ailocal PRIVATE cxx_std_17)
target_link_libraries(ailocal PRIVATE llama mtmd android log)
target_link_options(ailocal PRIVATE "-Wl,-z,max-page-size=16384")

# ---- Local image generation (stable-diffusion.cpp) ----
# Built as an isolated sub-project with a private, hidden-symbol copy of ggml, so it can live in
# the same app as llama.cpp's ggml without symbol clashes.
include(ExternalProject)
set(AUREN_SD_ARGS
    -DCMAKE_TOOLCHAIN_FILE=${CMAKE_TOOLCHAIN_FILE}
    -DANDROID_ABI=${ANDROID_ABI}
    -DANDROID_PLATFORM=${ANDROID_PLATFORM}
    -DANDROID_STL=c++_shared
    -DCMAKE_BUILD_TYPE=Release
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON
    "-DCMAKE_C_FLAGS=-fvisibility=hidden -O3"
    "-DCMAKE_CXX_FLAGS=-fvisibility=hidden -O3"
    -DSD_BUILD_EXAMPLES=OFF
    -DSD_BUILD_SHARED_LIBS=OFF
    -DSD_WEBP=OFF
    -DSD_WEBM=OFF
    -DGGML_NATIVE=OFF
    -DGGML_OPENMP=OFF
    -DGGML_BACKEND_DL=OFF)
if(ANDROID_ABI STREQUAL "arm64-v8a")
    # Needs dot-product + FP16 (all mainstream phones since ~2019); ImageEngine checks this at runtime.
    list(APPEND AUREN_SD_ARGS -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16)
endif()
set(AUREN_SD_BIN ${CMAKE_CURRENT_BINARY_DIR}/sdcpp-build)
set(AUREN_SD_LIBS
    ${AUREN_SD_BIN}/libstable-diffusion.a
    ${AUREN_SD_BIN}/ggml/src/libggml.a
    ${AUREN_SD_BIN}/ggml/src/libggml-cpu.a
    ${AUREN_SD_BIN}/ggml/src/libggml-base.a)
ExternalProject_Add(sdcpp
    GIT_REPOSITORY https://github.com/leejet/stable-diffusion.cpp.git
    GIT_TAG 7010bb4dff7bd55b03d35ef9772142c21699eba9
    GIT_SUBMODULES ggml
    GIT_PROGRESS TRUE
    BINARY_DIR ${AUREN_SD_BIN}
    CMAKE_ARGS ${AUREN_SD_ARGS}
    INSTALL_COMMAND ""
    BUILD_BYPRODUCTS ${AUREN_SD_LIBS})
ExternalProject_Get_Property(sdcpp SOURCE_DIR)
add_library(auren_sd SHARED sdengine.cpp)
add_dependencies(auren_sd sdcpp)
target_include_directories(auren_sd PRIVATE ${SOURCE_DIR})
target_compile_features(auren_sd PRIVATE cxx_std_17)
target_link_libraries(auren_sd PRIVATE ${AUREN_SD_LIBS} android log)
target_link_options(auren_sd PRIVATE "-Wl,--exclude-libs,ALL" "-Wl,-Bsymbolic" "-Wl,-z,max-page-size=16384")
