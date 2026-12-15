import Foundation

// App 當主機：3100 沒在聽時，由 App 自己用 tmux 帶起 BridgeCLI 伺服器。
// 純邏輯放這裡（只用 Foundation），離線測試直接編這支。
// 測試時用環境變數換 port、tmux socket、資料夾和指令，絕不碰正式的 bridgeweb 和放 CLI 的 tmux。
struct HostPlan: Equatable {
    var port: Int
    var socket: String
    var legacySockets: [String]
    var session: String
    var directory: String
    var command: String
    var tmux: String
    var cliSocket: String = "bridgecli"   // 伺服器開 CLI 用的 tmux socket（config.json 的 tmux.socketName）

    static let defaultCommand = "while true; do node server.mjs >> bridge.log 2>&1; sleep 3; done"
    // 伺服器資料夾（放 server.mjs 的那層）：
    // 1. defaults write <App 代號> serverDirectory <路徑>（自己指定）
    // 2. build.sh 建 App 時寫進 Info.plist 的 BridgeCLIServerDirectory（就是 clone 下來的那份）
    // 3. 都沒有：~/bridgecli
    static var defaultDirectory: String {
        func expand(_ p: String) -> String { (p as NSString).expandingTildeInPath }
        if let d = UserDefaults.standard.string(forKey: "serverDirectory"), !d.isEmpty { return expand(d) }
        if let d = Bundle.main.object(forInfoDictionaryKey: "BridgeCLIServerDirectory") as? String, !d.isEmpty { return expand(d) }
        return NSHomeDirectory() + "/bridgecli"
    }
    // 讀伺服器 config.json 的 tmux.socketName；沒有設定檔或沒寫就用伺服器的預設 bridgecli。
    static func cliSocket(directory: String, read: (String) -> Data? = { FileManager.default.contents(atPath: $0) }) -> String {
        guard let data = read(directory + "/config.json"),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tmux = json["tmux"] as? [String: Any],
              let name = tmux["socketName"] as? String,
              name.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { return "bridgecli" }
        return name
    }

    // 測試用的環境變數（換 port、socket、資料夾、指令）只在除錯／自拍模式才認，正式開 App 一律用預設。
    static func from(_ all: [String: String], debug: Bool, tmuxCandidates: [String] = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"],
                     exists: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) }) -> HostPlan {
        from(debug ? all : [:], tmuxCandidates: tmuxCandidates, exists: exists)
    }
    static func from(_ env: [String: String], tmuxCandidates: [String] = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"],
                     exists: (String) -> Bool = { FileManager.default.isExecutableFile(atPath: $0) }) -> HostPlan {
        let port = Int(env["BRIDGE_APP_PORT"] ?? "").flatMap { (1...65535).contains($0) ? $0 : nil } ?? 3100
        let custom = env["BRIDGE_HOST_SOCKET"].flatMap { $0.isEmpty ? nil : $0 }
        let directory = env["BRIDGE_HOST_DIR"].flatMap { $0.isEmpty ? nil : $0 } ?? defaultDirectory
        return HostPlan(
            port: port,
            socket: custom ?? "bridgeweb",
            // 舊版開在別的 socket 的伺服器：要的話用 BRIDGE_HOST_LEGACY_SOCKETS（逗號分隔，只在除錯版認）；正式版不用
            legacySockets: custom == nil ? (env["BRIDGE_HOST_LEGACY_SOCKETS"] ?? "").split(separator: ",").map(String.init).filter { !$0.isEmpty } : [],
            session: "bridge",
            directory: directory,
            command: env["BRIDGE_HOST_COMMAND"].flatMap { $0.isEmpty ? nil : $0 } ?? defaultCommand,
            tmux: tmuxCandidates.first(where: exists) ?? tmuxCandidates[0],
            cliSocket: cliSocket(directory: directory))
    }
    static let current = HostPlan.from(ProcessInfo.processInfo.environment, debug: DebugMode.on)

    var sockets: [String] { [socket] + legacySockets.filter { $0 != socket } }
    func hasSessionArgs(_ socket: String) -> [String] { ["-L", socket, "has-session", "-t", "=" + session] }
    var startArgs: [String] { ["-u", "-L", socket, "new-session", "-d", "-s", session, "-c", directory, command] }

    // 從 Finder／登入項目開的 App 環境很空，補上 node、claude 所在的路徑。
    static func environment(_ base: [String: String], home: String = NSHomeDirectory()) -> [String: String] {
        var env = base
        let extra = ["/opt/homebrew/bin", "/opt/homebrew/sbin", home + "/.local/bin", "/usr/local/bin"]
        let have = (base["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(separator: ":").map(String.init)
        env["PATH"] = (extra.filter { !have.contains($0) } + have).joined(separator: ":")
        if env["LANG"] == nil { env["LANG"] = "en_US.UTF-8" }
        env["HOME"] = home
        // 測試用的開關不往下傳給伺服器。
        for key in ["BRIDGE_APP_PORT", "BRIDGE_HOST_SOCKET", "BRIDGE_HOST_DIR", "BRIDGE_HOST_COMMAND", "BRIDGE_SIDEBAR_SNAPSHOT", "BRIDGE_DEBUG"] { env[key] = nil }
        return env
    }
}

enum DiskAccess: Equatable {
    case granted, denied, unknown
    // 完整磁碟取用沒有 API 可以問，只能實際讀一個受保護的資料夾看看。讀這些地方系統不會跳詢問。
    static func probe(home: String = NSHomeDirectory(),
                      list: (String) throws -> Void = { _ = try FileManager.default.contentsOfDirectory(atPath: $0) }) -> DiskAccess {
        var sawDenied = false
        for path in [home + "/Library/Safari", home + "/Library/Mail", "/Library/Application Support/com.apple.TCC"] {
            do { try list(path); return .granted }
            catch let e as NSError {
                let posix = (e.userInfo[NSUnderlyingErrorKey] as? NSError).flatMap { $0.domain == NSPOSIXErrorDomain ? $0.code : nil }
                if [Int(EPERM), Int(EACCES)].contains(posix ?? -1) || e.code == NSFileReadNoPermissionError { sawDenied = true }
            }
        }
        return sawDenied ? .denied : .unknown
    }
    var label: String { switch self { case .granted: "已開"; case .denied: "沒開"; case .unknown: "查不到" } }
}

enum SystemPages {
    static let fullDisk = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")!
    static let loginItems = URL(string: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension")!
}

enum MainWindowLayout {
    static let size = CGSize(width: 1100, height: 860)
    static let minimum = CGSize(width: 480, height: 400)
    static let autosave = "BridgeCLI.main"
}

// 除錯模式：編譯時決定。只有 ./build.sh --debug 建的測試版（另一個代號）才認 BRIDGE_DEBUG=1 或自拍；
// 正式版完全不認這些環境變數。
enum DebugMode {
    #if BRIDGE_DEBUG
    static let compiled = true
    #else
    static let compiled = false
    #endif
    static func on(_ env: [String: String], compiled: Bool = DebugMode.compiled) -> Bool {
        compiled && (env["BRIDGE_DEBUG"] == "1" || !(env["BRIDGE_SIDEBAR_SNAPSHOT"] ?? "").isEmpty)
    }
    static let on = on(ProcessInfo.processInfo.environment)
}

// 「不要自動登記小幫手」記號：--unregister-host 時寫，--register-host 時拿掉。
enum AgentOptOut {
    static func path(home: String = NSHomeDirectory(), bundleID: String = Bundle.main.bundleIdentifier ?? "io.github.sam85510.bridgecli") -> String {
        home + "/Library/Application Support/BridgeCLI/不要自動登記小幫手-" + bundleID
    }
}

// 伺服器、CLI 主機的權限是不是算在這個 App 頭上；不是就要警告。
struct Ownership: Equatable {
    var server: String?   // 3100 的 node 的負責程式路徑；nil＝沒在跑
    var cli: String?      // 放 CLI 的 tmux 本體的負責程式路徑；nil＝沒在跑
    func warning(bundle: String) -> String? {
        var bad: [String] = []
        if let s = server, !Owner.isSelf(s, bundle: bundle) { bad.append("伺服器：" + Owner.label(s, bundle: bundle)) }
        if let c = cli, !Owner.isSelf(c, bundle: bundle) { bad.append("CLI 主機：" + Owner.label(c, bundle: bundle)) }
        guard !bad.isEmpty else { return nil }
        return "權限沒有算在 BridgeCLI 頭上（" + bad.joined(separator: "，") + "）。還沒切到 App 主機、或更新 App／小幫手重開後都會這樣，要照 README「Mac App」一節的「重新接手」步驟做一次。"
    }
}

// 要不要開伺服器：3100 在聽就不動；任一 socket 已有 =bridge session 就等它；都沒有才開。
enum HostDecision: Equatable {
    case already, waiting(String), start
    static func decide(listening: Bool, sockets: [String], hasSession: (String) -> Bool) -> HostDecision {
        if listening { return .already }
        if let s = sockets.first(where: hasSession) { return .waiting(s) }
        return .start
    }
}

// 連續讀不到清單幾次就叫主機檢查一次伺服器。
struct FailureStreak {
    var count = 0
    let limit = 3
    mutating func record(ok: Bool) -> Bool {
        if ok { count = 0; return false }
        count += 1
        if count >= limit { count = 0; return true }
        return false
    }
}

// 背景小幫手（launchd agent）：畫面 App 可以 ⌘Q、更新，伺服器還是算在 BridgeCLI 這個 bundle 頭上。
enum HostAgent {
    static func plistName(_ bundleID: String) -> String { bundleID + ".host.plist" }
    static func label(_ bundleID: String) -> String { bundleID + ".host" }
    static func plist(bundleID: String, executable: String, environment: [String: String] = [:]) -> [String: Any] {
        var p: [String: Any] = [
            "Label": label(bundleID),
            "BundleProgram": "Contents/MacOS/" + executable,
            "ProgramArguments": [executable, "--host"],
            "RunAtLoad": true,
            "KeepAlive": true,
            "ThrottleInterval": 10,
            "AssociatedBundleIdentifiers": [bundleID],
        ]
        if !environment.isEmpty { p["EnvironmentVariables"] = environment }
        return p
    }
}

// 權限算在誰頭上，給使用者看的字。
enum Owner {
    static func label(_ path: String?, bundle: String) -> String {
        guard let path else { return "查不到" }
        if path.hasPrefix(bundle.hasSuffix("/") ? bundle : bundle + "/") { return "BridgeCLI（這個 App）" }
        if let r = path.range(of: ".app/") {
            return (String(path[..<r.lowerBound]) as NSString).lastPathComponent + ".app"
        }
        return "沒有跟著任何 App（" + path + "）"
    }
    static func isSelf(_ path: String?, bundle: String) -> Bool { label(path, bundle: bundle) == "BridgeCLI（這個 App）" }
}

// 網頁要開新視窗（target=_blank）或主畫面要跳走時怎麼處理。
enum NavPolicy: Equatable {
    case allow, popup, external, drop
    static func newWindow(_ url: URL?, local: URL) -> NavPolicy {
        guard let url, let scheme = url.scheme?.lowercased() else { return .drop }
        if Server.sameOrigin(url, local) || scheme == "blob" || scheme == "data" { return .popup }
        if ["http", "https", "mailto"].contains(scheme) { return .external }
        return .drop
    }
    static func mainFrame(_ url: URL?, local: URL) -> NavPolicy {
        guard let url, let scheme = url.scheme?.lowercased() else { return .allow }
        if ["about", "blob", "data"].contains(scheme) || Server.sameOrigin(url, local) { return .allow }
        if ["http", "https", "mailto"].contains(scheme) { return .external }
        return .drop
    }
}
