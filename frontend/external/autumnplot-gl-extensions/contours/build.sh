#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# Emscripten 4.0.9, upstream source commit recorded in provenance.json.
# Build in a temporary directory so no object files enter the source tree.
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT
em++ -std=c++17 -O3 -c main.cpp -o "$build_dir/main.o"
em++ -std=c++17 -O3 -c marchingsquares.cpp -o "$build_dir/marchingsquares.o"
em++ -lembind "$build_dir/main.o" "$build_dir/marchingsquares.o" -o "$build_dir/marchingsquares.js" \
  -sENVIRONMENT=web,worker -sMODULARIZE=1 -sALLOW_MEMORY_GROWTH -sNO_DISABLE_EXCEPTION_CATCHING \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,HEAPF64,ccall,cwrap
cp "$build_dir/marchingsquares.js" packed-contours.cjs
cp "$build_dir/marchingsquares.wasm" packed-contours.wasm
