import AppKit
import ServiceManagement

// App 當主機。正式做法：App 內附的背景小幫手（launchd agent，執行檔就是 BridgeCLI 本身加 --host）
// 負責帶起 tmux。小幫手由 launchd 直接開，負責程式是它自己＝BridgeCLI 這個 bundle 的主執行檔，
// 所以畫面 App ⌘Q、更新都不影響；給 BridgeCLI 一次完整磁碟取用，伺服器和 CLI 都跟著有。
// 小幫手沒啟用時（例如被關掉、等批准），才退回由畫面 App 自己帶起。
enum HostWork {
    static func listening(_ port: Int) -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(UInt16(port).bigEndian)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        return withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0 }
        }
    }
    @discardableResult static func run(_ tool: String, _ args: [String], env: [String: String]? = nil, output: Pipe? = nil) -> Int32 {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: tool)
        p.arguments = args
        if let env { p.environment = env }
        p.standardOutput = output ?? FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return -1 }
        p.waitUntilExit()
        return p.terminationStatus
    }
    // 先讀完再等結束：輸出超過管線容量（ps 很長）時，先等會卡死。
    static func capture(_ tool: String, _ args: [String]) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: tool)
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return "" }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: data, as: UTF8.self)
    }
    // 檢查一次，需要就開。回傳給人看的結果。
    static func ensureOnce(_ plan: HostPlan) -> String {
        switch HostDecision.decide(listening: listening(plan.port), sockets: plan.sockets,
                                   hasSession: { run(plan.tmux, plan.hasSessionArgs($0)) == 0 }) {
        case .already: return "已經在跑（\(plan.port)）"
        case .waiting(let s): return "tmux \(s) 裡已有伺服器，等它起來"
        case .start:
            let code = run(plan.tmux, plan.startArgs, env: HostPlan.environment(ProcessInfo.processInfo.environment))
            return code == 0 ? "由 BridgeCLI 開好（tmux \(plan.socket)）" : "開伺服器失敗（tmux 回 \(code)）"
        }
    }
    static func waitListening(_ port: Int, seconds: Double) {
        let end = Date().addingTimeInterval(seconds)
        while !listening(port) && Date() < end { usleep(300_000) }
    }

    // 背景小幫手本體：每 5 秒看一次，3100 不在、也沒有 bridge session 才開。
    static func daemon() -> Never {
        let plan = HostPlan.current
        let log = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/BridgeCLI")
        try? FileManager.default.createDirectory(at: log, withIntermediateDirectories: true)
        let file = log.appendingPathComponent("host.log").path
        func write(_ s: String) {
            let line = "\(Date()) [\(getpid())] \(s)\n"
            if let h = FileHandle(forWritingAtPath: file) { h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close() }
            else { try? line.write(toFile: file, atomically: true, encoding: .utf8) }
        }
        write("小幫手開始 port \(plan.port) socket \(plan.socket)")
        // 小幫手重開（更新 App、被殺）後，原本的 tmux 不會再算在 BridgeCLI 頭上（實測過），寫下來。
        if let w = ownership(plan).warning(bundle: Bundle.main.bundlePath) { write("警告：" + w) }
        var last = ""
        while true {
            let r = ensureOnce(plan)
            if r != last { write(r); last = r }
            sleep(5)
        }
    }

    // 誰是負責程式（macOS 判斷權限用的那一個）。
    static func responsiblePath(_ pid: Int32) -> String? {
        typealias F = @convention(c) (Int32) -> Int32
        guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return nil }
        let r = unsafeBitCast(sym, to: F.self)(pid)
        var buf = [CChar](repeating: 0, count: 4096)
        guard proc_pidpath(r, &buf, UInt32(buf.count)) > 0 else { return nil }
        return String(cString: buf)
    }
    static func ownership(_ plan: HostPlan) -> Ownership {
        let cliSocket = plan.cliSocket
        return Ownership(server: listenerPID(plan.port).map { responsiblePath($0) ?? "查不到" },
                         cli: tmuxServerPID(cliSocket).map { responsiblePath($0) ?? "查不到" })
    }
    static func listenerPID(_ port: Int) -> Int32? {
        Int32(capture("/usr/sbin/lsof", ["-tiTCP:\(port)", "-sTCP:LISTEN"]).split(separator: "\n").first ?? "")
    }
    // tmux 伺服器本體：命令列帶 -L <socket>、父程序是 1 的那個。
    static func tmuxServerPID(_ socket: String) -> Int32? {
        for line in capture("/bin/ps", ["-axo", "pid=,ppid=,command="]).split(separator: "\n") {
            let parts = line.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
            guard parts.count == 3, parts[1] == "1", parts[2].contains("tmux"),
                  parts[2].contains("-L \(socket) ") else { continue }
            return Int32(parts[0])
        }
        return nil
    }
}

enum AgentControl {
    static var bundleID: String { Bundle.main.bundleIdentifier ?? "io.github.sam85510.bridgecli" }
    static var service: SMAppService { SMAppService.agent(plistName: HostAgent.plistName(bundleID)) }
    static var status: SMAppService.Status { service.status }
    static var label: String {
        switch status {
        case .enabled: "已啟用"
        case .requiresApproval: "要到登入項目打開"
        case .notRegistered: "沒啟用"
        case .notFound: "找不到"
        @unknown default: "不明"
        }
    }
    static var optedOut: Bool { FileManager.default.fileExists(atPath: AgentOptOut.path()) }
    static func register() throws {
        try service.register()
        try? FileManager.default.removeItem(atPath: AgentOptOut.path())
    }
    static func unregister() throws {
        let p = AgentOptOut.path()
        try? FileManager.default.createDirectory(atPath: (p as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: p, contents: Data("退路：--unregister-host 寫的。拿掉這個檔或執行 --register-host，App 才會再自動登記小幫手。\n".utf8))
        try service.unregister()
    }
    // 叫 launchd 現在跑一次（沒在跑才會開；已在跑就不動）。
    static func kick() { HostWork.run("/bin/launchctl", ["kickstart", "gui/\(getuid())/\(HostAgent.label(bundleID))"]) }
}

@MainActor
final class ServerHost {
    let plan: HostPlan
    private(set) var note = "還沒檢查"
    private var starting = false
    init(plan: HostPlan = .current) { self.plan = plan }
    var isListening: Bool { HostWork.listening(plan.port) }
    // 除錯／自拍不登記正式小幫手，也不留背景程式。
    var usesAgent: Bool { !DebugMode.on }

    // 打開 App 時呼叫：登記背景小幫手（第一次會出現在系統的「登入項目 › 允許在背景」）。
    func installAgent() {
        guard usesAgent, AgentControl.status != .enabled else { return }
        if AgentControl.optedOut { note = "小幫手已手動取消，不自動登記"; return }
        do { try AgentControl.register() } catch { note = "小幫手登記失敗：" + error.localizedDescription }
    }

    func ensureRunning(_ done: ((String) -> Void)? = nil) {
        guard !starting else { return }
        starting = true
        let plan = self.plan
        let agent = usesAgent && AgentControl.status == .enabled
        Task.detached {
            var result: String
            if HostWork.listening(plan.port) {
                result = "已經在跑（\(plan.port)）"
            } else if agent {
                AgentControl.kick()
                HostWork.waitListening(plan.port, seconds: 15)
                result = HostWork.listening(plan.port) ? "由背景小幫手開好" : "背景小幫手還在開"
            } else {
                // 退路：小幫手沒啟用，由畫面 App 自己帶起（權限算在畫面 App 頭上，⌘Q 後的狀態未保證）。
                result = HostWork.ensureOnce(plan) + "（小幫手沒啟用，由畫面 App 代開）"
                HostWork.waitListening(plan.port, seconds: 15)
            }
            let final = result
            await MainActor.run {
                self.note = final
                self.starting = false
                done?(final)
            }
        }
    }
}

enum LoginItem {
    static var enabled: Bool { SMAppService.mainApp.status == .enabled }
    static var needsApproval: Bool { SMAppService.mainApp.status == .requiresApproval }
    static func set(_ on: Bool) throws {
        if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
    }
    static var launchedAtLogin: Bool {
        guard let e = NSAppleEventManager.shared().currentAppleEvent else { return false }
        return e.eventID == AEEventID(kAEOpenApplication) &&
            e.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == OSType(keyAELaunchedAsLogInItem)
    }
}
