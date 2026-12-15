#!/bin/bash
set -eu
cd "$(dirname "$0")"
source toolchain.sh
compile_swift build/SidebarTests SidebarTests Sources/Model.swift Sources/Navigation.swift Sources/HostLogic.swift Tests/main.swift
build/SidebarTests
