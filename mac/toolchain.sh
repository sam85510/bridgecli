# 由 build.sh / test.sh 在工作目錄載入。把編譯暫存留在 build 內。
# 完整 Xcode 或只裝 Xcode Command Line Tools（xcode-select --install）都可以。
set -eu
export TMPDIR="$PWD/build/.tmp/"
export CLANG_MODULE_CACHE_PATH="$PWD/build/.cache"
mkdir -p "$TMPDIR" "$CLANG_MODULE_CACHE_PATH"
dev="${DEVELOPER_DIR:-$(xcode-select -p 2>/dev/null || true)}"
if [ -z "$dev" ] || [ ! -d "$dev" ]; then
    echo "找不到 Xcode 或 Command Line Tools。先在終端機跑：xcode-select --install" >&2
    exit 1
fi
export DEVELOPER_DIR="$dev"
export SDKROOT="${SDKROOT:-$(xcrun --sdk macosx --show-sdk-path)}"
frontend="$(xcrun -f swift-frontend 2>/dev/null || true)"
if [ -z "$frontend" ]; then
    echo "找不到 swift-frontend（Swift 編譯器）。請裝 Xcode Command Line Tools：xcode-select --install" >&2
    exit 1
fi
tools="$(dirname "$(dirname "$frontend")")"
target="$(uname -m)-apple-macosx14.0"
compile_swift() {
    local output="$1" module="$2"
    shift 2
    "$tools/bin/swift-frontend" -emit-object -whole-module-optimization -swift-version 5 \
        -sdk "$SDKROOT" -target "$target" -module-cache-path "$CLANG_MODULE_CACHE_PATH" \
        -module-name "$module" "$@" -o "build/$module.o"
    "$(xcrun -f clang)" -target "$target" -isysroot "$SDKROOT" -L"$tools/lib/swift/macosx" \
        -L"$SDKROOT/usr/lib/swift" -Wl,-rpath,/usr/lib/swift "build/$module.o" -o "$output"
}
