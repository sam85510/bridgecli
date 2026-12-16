#!/bin/bash
# 離線畫動態島示範圖（跟 App 同一套排版和畫法）。用法：./preview.sh <輸出資料夾>
set -eu
cd "$(dirname "$0")"
source toolchain.sh
compile_swift build/Preview Preview Sources/Model.swift Sources/Surface.swift Sources/HostLogic.swift Sources/IslandState.swift Sources/MenuBarRoom.swift Tests/Preview.swift
build/Preview "$@"
