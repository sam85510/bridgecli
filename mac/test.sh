#!/bin/bash
set -eu
cd "$(dirname "$0")"
source toolchain.sh
compile_swift build/SidebarTests SidebarTests Sources/ServiceReadings.swift Sources/Model.swift Sources/Navigation.swift Sources/Surface.swift Sources/HostLogic.swift Sources/Providers.swift Sources/IslandState.swift Sources/MenuBarRoom.swift Tests/Island.swift Tests/main.swift
build/SidebarTests
