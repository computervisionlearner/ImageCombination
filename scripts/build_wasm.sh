#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# Use a freestanding compiler so the desktop binaries need no runtime libraries.
compiler="${CXX:-clang++}"
if [ -n "${WASI_SDK_PATH:-}" ]; then compiler="$WASI_SDK_PATH/bin/clang++"; fi
"$compiler" --target=wasm32-unknown-unknown -std=c++17 -O3 -ffp-contract=off \
  -nostdlib -ffreestanding -fno-exceptions -fno-rtti -mbulk-memory \
  -Wl,--no-entry,--strip-all,--export-memory,--export=capacity,--export=pixels \
  -Wl,--export=source,--export=base,--export=plane,--export=measure,--export=pair,--export=bands \
  native/filters.cpp -o "${1:-web/filters.wasm}"
chmod 644 "${1:-web/filters.wasm}"
