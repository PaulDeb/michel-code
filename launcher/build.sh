#!/usr/bin/env bash
# Builds "Michel Code.exe" (Windows launcher) with mingw-w64, into the repo root.
# Only needed if this launcher itself changes: the app code is rebuilt at each launch.
set -euo pipefail
cd "$(dirname "$0")"
x86_64-w64-mingw32-windres michel-code.rc -O coff -o michel-code.res.o
x86_64-w64-mingw32-gcc -O2 -s -municode -mwindows -o "../Michel Code.exe" michel-code.c michel-code.res.o
rm -f michel-code.res.o
echo "ok → ../Michel Code.exe"
