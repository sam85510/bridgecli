#!/bin/bash
# BridgeCLI Mac App（v0.5.0 Beta）：主視窗＋背景小幫手當主機＋系統通知＋動態島＋設定頁供應商。要先有網頁版（上一層的 server.mjs）。
#   ./build.sh          正式版 build/BridgeCLI.app（不認任何除錯、測試環境變數）
#   ./build.sh --debug  測試版 build/BridgeCLI-debug.app（代號 io.github.sam85510.bridgecli.debug，才認 BRIDGE_DEBUG／自拍）
# 簽名：有 Apple Development 憑證就用它（重建後「完整磁碟取用」不會掉）；
#       沒有就用 ad-hoc 簽名（自己電腦能用，但每次重建都要重新拖進「完整磁碟取用」）。
#       也可以自己指定：BRIDGECLI_SIGN_IDENTITY="<憑證名稱或雜湊>" ./build.sh
set -eu
cd "$(dirname "$0")"
source toolchain.sh
id="io.github.sam85510.bridgecli"; app="build/BridgeCLI.app"; flags=()
if [ "${1:-}" = "--debug" ]; then id="io.github.sam85510.bridgecli.debug"; app="build/BridgeCLI-debug.app"; flags=(-D BRIDGE_DEBUG); fi
server_dir="$(cd .. && pwd -P)"
if [ ! -f "$server_dir/server.mjs" ]; then echo "找不到 $server_dir/server.mjs：mac/ 要放在 BridgeCLI 資料夾裡面" >&2; exit 1; fi
identity="${BRIDGECLI_SIGN_IDENTITY:-$(security find-identity -v -p codesigning 2>/dev/null | awk '/Apple Development/{print $2; exit}')}"
if [ -z "$identity" ]; then
  identity="-"
  echo "沒有 Apple Development 簽名憑證，改用 ad-hoc 簽名。每次重建後要重新把 App 拖進「完整磁碟取用」。" >&2
fi
rm -rf "$app/Contents/Library/LaunchAgents"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Library/LaunchAgents"
compile_swift "$app/Contents/MacOS/BridgeCLI" BridgeCLI ${flags[@]+"${flags[@]}"} Sources/*.swift
plutil -lint Info.plist LaunchAgent.plist BridgeCLI.entitlements
cp ../public/index.html "$app/Contents/Resources/index.html"
cp Info.plist "$app/Contents/Info.plist"
# 小幫手要知道伺服器在哪：寫進 App 自己的 Info.plist（之後要換：defaults write <App 代號> serverDirectory <路徑>）
/usr/libexec/PlistBuddy -c "Add :BridgeCLIServerDirectory string $server_dir" "$app/Contents/Info.plist"
agent="$app/Contents/Library/LaunchAgents/$id.host.plist"
cp LaunchAgent.plist "$agent"
if [ "$id" != "io.github.sam85510.bridgecli" ]; then
  /usr/libexec/PlistBuddy -c "Set CFBundleIdentifier $id" -c "Set CFBundleName BridgeCLI測試" -c "Set CFBundleDisplayName BridgeCLI測試" "$app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set Label $id.host" -c "Set AssociatedBundleIdentifiers:0 $id" "$agent"
fi
cp Resources/icon.icns "$app/Contents/Resources/icon.icns"
# 強化執行環境（hardened runtime）＋麥克風權限。
codesign --force --sign "$identity" --timestamp=none --options runtime --entitlements BridgeCLI.entitlements "$app"
codesign --verify --strict --verbose=2 "$app"
codesign -dr - "$app" 2>&1 | grep designated || true
echo "建好了：$PWD/$app"
