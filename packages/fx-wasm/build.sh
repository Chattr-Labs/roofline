#!/usr/bin/env bash
# Compile WLED's effect engine (submodule ./wled, pinned to the controller's release) to
# WebAssembly. Uses local emcc if present, otherwise the official Emscripten Docker image.
#   ./build.sh          -> dist/wled-fx.mjs + dist/wled-fx.wasm
#   ./build.sh native   -> build/native/libwledfx.a (for native tests)
set -euo pipefail
# Emscripten 7.0.1, pinned by digest so the build is reproducible.
EMSDK_IMAGE="${EMSDK_IMAGE:-emscripten/emsdk@sha256:73aece2e0ab748487945ad117b79fc4d277e9f656e54fc800a9b1a0a6562715b}"
cd "$(dirname "$0")"
[ -f wled/wled00/FX.cpp ] || git submodule update --init --depth 1 wled

SRC="wled00/FX.cpp wled00/FX_fcn.cpp wled00/FX_2Dfcn.cpp wled00/FXparticleSystem.cpp wled00/colors.cpp wled00/palettes.cpp
     wled00/wled_math.cpp wled00/util.cpp wled00/fontmanager.cpp wled00/src/dependencies/fastled_slim/fastled_slim.cpp
     wled00/src/dependencies/time/Time.cpp wled00/src/dependencies/time/DateStrings.cpp"
DEFS="-Uunix -Ulinux -DARDUINO_ARCH_ESP32 -DESP32 -DWLED_DISABLE_ALEXA -DWLED_DISABLE_MQTT -DWLED_DISABLE_OTA
      -DWLED_PS_DONT_REPLACE_FX -DWLED_DISABLE_ESPNOW -DWLED_DISABLE_INFRARED -DWLED_DISABLE_HUESYNC -DWLED_DISABLE_ADALIGHT -DWLED_DISABLE_LOXONE"
CXXFLAGS="-std=gnu++17 -O2 -w $DEFS -include shim/preinclude.h -Ishim -Iwled/wled00"
FILES="$(for f in $SRC; do printf 'wled/%s ' "$f"; done) src/glue.cpp"

if [ "${1:-wasm}" = native ]; then
  mkdir -p build/native
  objs=()
  for f in $FILES; do o="build/native/$(basename "${f%.cpp}").o"; g++ $CXXFLAGS -c "$f" -o "$o" & objs+=("$o"); done
  wait
  ar rcs build/native/libwledfx.a "${objs[@]}"
  echo "built build/native/libwledfx.a"
  exit 0
fi

EXPORTS=_fxw_init,_fxw_segments,_fxw_segment,_fxw_reset,_fxw_write_file,_fxw_clear_files,_fxw_reload_palettes,_fxw_tick,_fxw_length,_fxw_max_segments,_fxw_mode_data,_fxw_mode_count,_fxw_seed,_malloc,_free
EMFLAGS="-sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createWledFx -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1
         -sEXPORTED_FUNCTIONS=$EXPORTS -sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString,stringToUTF8,lengthBytesUTF8
         -sFILESYSTEM=0 -sASSERTIONS=0 -sSTACK_SIZE=1048576"
mkdir -p dist build
# Flatten to one line and run from a script file (keeps quoting intact inside Docker).
echo "em++ $(echo $CXXFLAGS $FILES $EMFLAGS) -o dist/wled-fx.mjs" > build/emcc.sh
if command -v em++ >/dev/null; then
  bash build/emcc.sh
else
  docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/src -w /src "$EMSDK_IMAGE" bash build/emcc.sh
fi
ls -la dist/
