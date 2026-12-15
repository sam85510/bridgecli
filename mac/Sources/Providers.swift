import Foundation

// 列出 Claude（每個帳號一列）、Codex、Gemini：有沒有裝、有沒有登入；沒裝給安裝說明，沒登入給「登入」鈕（在終端機跑那家的登入指令）。
// 純邏輯放這裡（只用 Foundation），離線測試直接編這支。
// 資料來源：先 GET BridgeCLI 伺服器的 /api/clis；讀不到就照 config.json 在這台電腦直接檢查（規則跟 server.mjs 的 cliStatus 一樣）。

enum ProviderKind: String, Equatable, CaseIterable {
    case claude, codex, gemini
    var name: String { switch self { case .claude: "Claude"; case .codex: "Codex"; case .gemini: "Gemini" } }
    // 官方安裝頁：Claude 官方文件 setup 頁、OpenAI 的 Codex CLI 頁、Google Antigravity 的 Get started 頁。
    var installPage: URL {
        switch self {
        case .claude: URL(string: "https://code.claude.com/docs/en/setup")!
        case .codex: URL(string: "https://learn.chatgpt.com/docs/codex/cli")!
        case .gemini: URL(string: "https://antigravity.google/docs/getting-started")!
        }
    }
    // 官方頁上 macOS 的安裝指令。
    var installCommand: String {
        switch self {
        case .claude: "curl -fsSL https://claude.ai/install.sh | bash"
        case .codex: "curl -fsSL https://chatgpt.com/codex/install.sh | sh"
        case .gemini: "curl -fsSL https://antigravity.google/cli/install.sh | bash"
        }
    }
    var installHint: String { "沒裝。要用就在終端機貼上：" + installCommand }
    // 各家登入子指令：claude auth login、codex login、agy login。
    var defaultLoginArgs: [String] { self == .claude ? ["auth", "login"] : ["login"] }
}

enum Tri: Equatable { case yes, no, unknown }

// 在終端機跑的登入指令。
struct LoginPlan: Equatable {
    var argv: [String]
    var set: [String: String]
    var unset: [String]

    static func quote(_ s: String) -> String { "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'" }

    // 給「終端機」App 打開的 .command 檔。只跑登入指令，不碰密碼；登好回 BridgeCLI 會自動重新檢查。
    func script(title: String, path: String) -> String {
        var lines = ["#!/bin/zsh", "rm -f -- \"$0\"", "clear",
                     "echo " + Self.quote("BridgeCLI：登入 " + title),
                     "echo " + Self.quote("照畫面做，瀏覽器跳出來就在那邊登入。登好回到 BridgeCLI，設定頁會自己重新檢查。"),
                     "echo",
                     "export PATH=" + Self.quote(path)]
        for k in unset.sorted() { lines.append("unset " + k) }
        for k in set.keys.sorted() { lines.append("export " + k + "=" + Self.quote(set[k]!)) }
        lines.append("cd ~")
        lines.append(argv.map(Self.quote).joined(separator: " "))
        lines.append("echo")
        lines.append("echo " + Self.quote("做完了，可以關掉這個視窗。"))
        return lines.joined(separator: "\n") + "\n"
    }
}

// config.json 裡一家（Claude 一個帳號算一家）。
struct ProviderAccount: Equatable {
    var id: String
    var label: String
    var kind: ProviderKind
    var command: String
    var args: [String] = []
    var loginCommand: String?
    var loginArgs: [String]?
    var configDir: String?     // Claude：CLAUDE_CONFIG_DIR
    var loginFile: String?     // Claude：哪個檔有 oauthAccount 就算登入；Gemini：哪個檔在就算登入
    var loginEnv: [String: String?] = [:]
    var home: String?          // Codex：CODEX_HOME

    var title: String { label == kind.name ? kind.name : kind.name + "（" + label + "）" }
}

enum ProviderConfig {
    // 照 server.mjs 的 DEFAULTS 和 register：Claude 預設一個帳號；Codex、Gemini enabled 不是 false 就列。
    static func parse(_ data: Data) -> [ProviderAccount]? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        func str(_ d: [String: Any], _ k: String) -> String? { (d[k] as? String).flatMap { $0.isEmpty ? nil : $0 } }
        func strs(_ d: [String: Any], _ k: String) -> [String]? { d[k] as? [String] }
        var out: [ProviderAccount] = []
        let claude = root["claude"] as? [String: Any] ?? [:]
        let accounts = (claude["accounts"] as? [[String: Any]]) ?? [["id": "claude", "label": "Claude", "command": "claude"]]
        for a in accounts where (a["enabled"] as? Bool) != false {
            guard let id = str(a, "id") else { continue }
            var env: [String: String?] = [:]
            for (k, v) in a["loginEnv"] as? [String: Any] ?? [:] { env[k] = v as? String }
            out.append(ProviderAccount(id: id, label: str(a, "label") ?? id, kind: .claude, command: str(a, "command") ?? "claude",
                                       args: strs(a, "args") ?? [], loginCommand: str(a, "loginCommand"), loginArgs: strs(a, "loginArgs"),
                                       configDir: str(a, "configDir"), loginFile: str(a, "loginFile"), loginEnv: env))
        }
        for kind in [ProviderKind.codex, .gemini] {
            let d = root[kind.rawValue] as? [String: Any] ?? [:]
            if (d["enabled"] as? Bool) == false { continue }
            var env: [String: String?] = [:]
            for (k, v) in d["loginEnv"] as? [String: Any] ?? [:] { env[k] = v as? String }
            out.append(ProviderAccount(id: str(d, "id") ?? kind.rawValue, label: str(d, "label") ?? kind.name, kind: kind,
                                       command: str(d, "command") ?? (kind == .codex ? "codex" : "agy"), args: strs(d, "args") ?? [],
                                       loginCommand: str(d, "loginCommand"), loginArgs: strs(d, "loginArgs"),
                                       loginFile: str(d, "loginFile"), loginEnv: env, home: str(d, "home")))
        }
        return out
    }
}

// 讀這台電腦的檔案：換成假的就能離線測。
struct ProviderEnv {
    var home: String
    var path: String
    var isExecutable: (String) -> Bool
    var exists: (String) -> Bool
    var read: (String) -> Data?

    static func live(path: String) -> ProviderEnv {
        ProviderEnv(home: NSHomeDirectory(), path: path,
                    isExecutable: { FileManager.default.isExecutableFile(atPath: $0) },
                    exists: { FileManager.default.fileExists(atPath: $0) },
                    read: { FileManager.default.contents(atPath: $0) })
    }
    func expand(_ p: String, base: String) -> String {
        if p == "~" { return home }
        if p.hasPrefix("~/") { return home + "/" + p.dropFirst(2) }
        if p.hasPrefix("/") { return p }
        return base + "/" + p
    }
    // 跟 server.mjs 的 executable() 一樣：有斜線就是路徑，沒有就從 PATH 找。
    func resolve(_ command: String, base: String) -> String? {
        if command.contains("/") { let p = expand(command, base: base); return isExecutable(p) ? p : nil }
        return path.split(separator: ":").map { $0 + "/" + command }.first(where: isExecutable)
    }
}

struct ProviderRow: Equatable {
    var id: String
    var title: String
    var kind: ProviderKind
    var installed: Tri
    var loggedIn: Tri
    var login: LoginPlan?
    // 加出來的第二個以後的帳號：這台的設定檔沒有它的登入指令，登入改走主視窗的「帳號登入」。
    var webLogin = false

    var status: String {
        switch (installed, loggedIn) {
        case (.no, _): "沒裝"
        case (.unknown, _): "查不到"
        case (.yes, .yes): "有裝・已登入"
        case (.yes, .no): "有裝・還沒登入"
        case (.yes, .unknown): "有裝・登入狀態查不到"
        }
    }
    var good: Bool { installed == .yes && loggedIn == .yes }
    var showsInstall: Bool { installed == .no }
    var showsLogin: Bool { installed == .yes && loggedIn == .no && login != nil }
    var showsWebLogin: Bool { installed == .yes && loggedIn == .no && login == nil && webLogin }
    var hint: String? { showsInstall ? kind.installHint : nil }
}

enum ProviderSource: Equatable { case server, local, none }

struct ProviderReport: Equatable {
    var rows: [ProviderRow]
    var source: ProviderSource
    var note: String
    var canAdd = false   // 伺服器開放加帳號（/api/clis 的 add.kinds 有東西）

    static let permissionNote = "Mac 的檔案權限不用再設：BridgeCLI 開的每一家都共用 App 的完整磁碟取用。"

    // api：/api/clis 回的 JSON（讀不到＝nil）；accounts：config.json（讀不到＝nil）。
    static func build(api: Data?, accounts: [ProviderAccount]?, env: ProviderEnv, base: String, time: String) -> ProviderReport {
        let server = api.flatMap(ServerList.parse)
        let plan = { (a: ProviderAccount) in Providers.loginPlan(a, env: env, base: base) }
        if let server {
            var rows: [ProviderRow] = []
            var seen = Set<String>()
            for a in accounts ?? [] {
                seen.insert(a.id)
                // /api/clis 只列「可用」的；設定檔有、清單沒有＝沒裝。
                let s = server.first { $0.id == a.id }
                rows.append(ProviderRow(id: a.id, title: a.title, kind: a.kind,
                                        installed: s.map { $0.installed ? .yes : .no } ?? .no,
                                        loggedIn: s.map { $0.loggedIn ? .yes : .no } ?? .no,
                                        login: plan(a)))
            }
            for s in server where !seen.contains(s.id) {
                let title = s.label == s.kind.name ? s.kind.name : s.kind.name + "（" + s.label + "）"
                rows.append(ProviderRow(id: s.id, title: title, kind: s.kind, installed: s.installed ? .yes : .no,
                                        loggedIn: s.loggedIn ? .yes : .no, login: nil, webLogin: true))
            }
            let note = accounts == nil ? "設定檔讀不到，不知道各家的登入指令，「登入」鈕先不放。" : ""
            return ProviderReport(rows: rows, source: .server, note: [note, time + " 檢查"].filter { !$0.isEmpty }.joined(separator: "　"),
                                  canAdd: api.map(ServerList.canAdd) ?? false)
        }
        if let accounts {
            let rows = accounts.map { a in
                let s = Providers.localStatus(a, env: env, base: base)
                return ProviderRow(id: a.id, title: a.title, kind: a.kind, installed: s.installed, loggedIn: s.loggedIn, login: plan(a))
            }
            return ProviderReport(rows: rows, source: .local, note: "BridgeCLI 伺服器沒回應，改用這台電腦直接檢查。　" + time + " 檢查")
        }
        return ProviderReport(rows: [], source: .none,
                              note: "讀不到供應商狀態：BridgeCLI 伺服器沒回應，設定檔也讀不到。按「重新檢查」再試一次。　" + time + " 檢查")
    }
}

// /api/clis 的 list：{ id, label, kind, installed, loggedIn }。
struct ServerList: Equatable {
    var id: String, label: String, kind: ProviderKind, installed: Bool, loggedIn: Bool
    // add：{ main, kinds:[{kind,label}] }；kinds 有東西＝能從主視窗加帳號。
    static func canAdd(_ data: Data) -> Bool {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let add = root["add"] as? [String: Any], let kinds = add["kinds"] as? [[String: Any]] else { return false }
        return kinds.contains { ($0["kind"] as? String).flatMap(ProviderKind.init) != nil }
    }
    static func parse(_ data: Data) -> [ServerList]? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let list = root["list"] as? [[String: Any]] else { return nil }
        return list.compactMap { d in
            guard let id = d["id"] as? String, let kind = (d["kind"] as? String).flatMap(ProviderKind.init) else { return nil }
            return ServerList(id: id, label: d["label"] as? String ?? id, kind: kind,
                              installed: d["installed"] as? Bool ?? false, loggedIn: d["loggedIn"] as? Bool ?? false)
        }
    }
}

enum Providers {
    // 跟 server.mjs 一樣的判斷：
    // Claude：登入檔（loginFile，沒寫就是 configDir/.claude.json 或 ~/.claude.json）有 oauthAccount；
    // Codex：CODEX_HOME/auth.json 在；Gemini：loginFile（預設 ~/.gemini/oauth_creds.json）在。
    static func localStatus(_ a: ProviderAccount, env: ProviderEnv, base: String) -> (installed: Tri, loggedIn: Tri) {
        guard env.resolve(a.command, base: base) != nil else { return (.no, .no) }
        switch a.kind {
        case .claude:
            let file = a.loginFile.map { env.expand($0, base: base) }
                ?? (a.configDir.map { env.expand($0, base: base) + "/.claude.json" } ?? env.home + "/.claude.json")
            guard let data = env.read(file) else { return (.yes, .no) }
            guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return (.yes, .unknown) }
            let v = json["oauthAccount"]
            let has = v != nil && !(v is NSNull) && (v as? Bool) != false && (v as? String) != ""
            return (.yes, has ? .yes : .no)
        case .codex:
            return (.yes, env.exists(env.expand(a.home ?? "~/.codex", base: base) + "/auth.json") ? .yes : .no)
        case .gemini:
            return (.yes, env.exists(env.expand(a.loginFile ?? "~/.gemini/oauth_creds.json", base: base)) ? .yes : .no)
        }
    }

    // 登入指令：照帳號設定的 loginCommand（沒寫就用 command）＋各家的登入子指令；
    // Claude 帶 CLAUDE_CONFIG_DIR（configDir），Codex 帶 CODEX_HOME；loginEnv 寫 null 的變數拿掉（例如要用預設 ~/.claude.json 的帳號）。
    static func loginPlan(_ a: ProviderAccount, env: ProviderEnv, base: String) -> LoginPlan? {
        guard let exe = env.resolve(a.loginCommand ?? a.command, base: base) else { return nil }
        let args = a.loginArgs ?? (a.loginCommand == nil ? a.args : []) + a.kind.defaultLoginArgs
        var set: [String: String] = [:]
        var unset: [String] = []
        switch a.kind {
        case .claude: if let d = a.configDir { set["CLAUDE_CONFIG_DIR"] = env.expand(d, base: base) }
        case .codex: if let h = a.home { set["CODEX_HOME"] = env.expand(h, base: base) }
        case .gemini: break
        }
        for (k, v) in a.loginEnv {
            if let v { set[k] = v } else { set[k] = nil; unset.append(k) }
        }
        return LoginPlan(argv: [exe] + args, set: set, unset: unset.sorted())
    }
}
