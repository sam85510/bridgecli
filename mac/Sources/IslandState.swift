import Foundation

// 動態島（瀏海膠囊）：一次只顯示最急的一件。
// 這支只放純邏輯（只用 Foundation），離線測試直接編。

// 狀態，數字越小越急。
enum IslandMode: Int, Comparable, CaseIterable {
    case approval = 0   // 等你允許（CLI 跳出權限詢問）
    case question       // 在問你／等你回
    case failed         // 出錯
    case working        // 在跑
    case replied        // 回覆了（剛做完、你還沒看）
    case idle           // 沒事
    static func < (a: IslandMode, b: IslandMode) -> Bool { a.rawValue < b.rawValue }
    // 右耳的標籤字
    var tag: String {
        switch self {
        case .approval: "等允許"
        case .question: "等你"
        case .failed: "出錯"
        case .working: "在跑"
        case .replied: "回覆了"
        case .idle: "沒事"
        }
    }
    // 展開後名字下面那行
    var status: String {
        switch self {
        case .approval: "在等你允許"
        case .question: "在問你，等你回"
        case .failed: "出錯了"
        case .working: "在跑"
        case .replied: "回覆了"
        case .idle: "沒事"
        }
    }
    // 黃＝等允許、藍＝等你／回覆了、紅＝出錯、綠＝在跑
    var color: IslandColor {
        switch self {
        case .approval: .yellow
        case .question, .replied: .blue
        case .failed: .red
        case .working: .green
        case .idle: .gray
        }
    }
}
enum IslandColor: Equatable { case yellow, blue, red, green, gray }

struct IslandItem: Equatable {
    let mode: IslandMode
    let avatar: Avatar
    var canType = false
    var errorText = ""
    var errorID = ""
    var key: String? { if case .chat(let k) = avatar.destination { return k }; return nil }
    var isPending: Bool { if case .pending = avatar.destination { return true }; return false }
}

// 膠囊名字：「★2 Login page fix｜Frontend」→ 短名「Login page fix」，頭像「Lo」（對話名稱的頭兩個字）。
enum IslandName {
    static func short(_ title: String) -> String {
        let task = title.split(whereSeparator: { $0 == "｜" || $0 == "|" }).first.map(String.init) ?? title
        var words = task.split(separator: " ", omittingEmptySubsequences: true).map(String.init)
        // 開頭的「符號＋號碼」（★2、△3、🔧5）拿掉；整個都是符號就保留原字。
        // 只認「符號開頭、後面只接號碼」那種；開頭本來就是數字（911、12/25、3 個）要留著。
        if words.count > 1, let first = words.first,
           first.range(of: #"^[^\p{L}\p{N}]+[0-9]*$"#, options: .regularExpression) != nil {
            words.removeFirst()
        }
        let s = words.joined(separator: " ").trimmingCharacters(in: .whitespaces)
        return s.isEmpty ? (title.isEmpty ? "對話" : title) : s
    }
    static func badge(_ title: String) -> String {
        let letters = short(title).filter { $0.isLetter || $0.isNumber }
        return letters.isEmpty ? "聊" : String(letters.prefix(2))
    }
}

// 一次只顯示最急的一件（在跑最多列 3 個），其他算進「還有 N 件」。
struct IslandBoard: Equatable {
    var mode: IslandMode
    var items: [IslandItem]
    var total: Int
    // 膠囊左右切換，一次看一個。queue＝可以切的那一排（在跑的不算，照急的排）；index＝現在看第幾個。
    var queue: [IslandItem] = []
    var index = 0
    var remaining: Int { max(0, total - items.count) }
    var primary: IslandItem? { items.first }
    var canStep: Bool { queue.count > 1 }
    // 膠囊右耳、展開標題用的「2/8」
    var position: String? { canStep ? "\(index + 1)/\(queue.count)" : nil }
    static let idle = IslandBoard(mode: .idle, items: [], total: 0)

    // 改看 queue 裡的某一個（找不到就照舊看最急的）。
    func focused(on pick: Avatar.Destination?) -> IslandBoard {
        guard canStep, let pick, let i = queue.firstIndex(where: { $0.avatar.destination == pick }) else { return self }
        var b = self
        b.index = i
        b.mode = queue[i].mode
        b.items = [queue[i]]
        return b
    }
    // 往左（-1）往右（+1）切，頭尾接起來。回傳切過去那一個是誰。
    func step(_ delta: Int) -> Avatar.Destination? {
        guard canStep else { return nil }
        let n = queue.count
        return queue[((index + delta) % n + n) % n].avatar.destination
    }
    static let workingLimit = 3

    // replied：剛做完、還沒看的對話代號；dismissed：按過「知道了」的錯誤。
    static func build(_ inbox: Inbox, replied: Set<String>, dismissed: Set<String>) -> IslandBoard {
        var latestErr: [String: Inbox.Note] = [:]
        for n in inbox.notes where n.k == "err" && !n.key.isEmpty {
            if n.at >= (latestErr[n.key]?.at ?? -1) { latestErr[n.key] = n }
        }
        var all: [(IslandItem, Double)] = []
        var seen = Set<String>()
        for c in inbox.list where !c.key.isEmpty && seen.insert(c.key).inserted {
            let a = Avatar(destination: .chat(c.key), title: c.title.isEmpty ? "對話" : c.title, status: c.status, time: c.mtime, last: c.last)
            var item: IslandItem?
            switch c.status {
            case "wait": item = IslandItem(mode: .approval, avatar: a, canType: c.canType)
            case "ask": item = IslandItem(mode: .question, avatar: a, canType: c.canType)
            case "busy": item = IslandItem(mode: .working, avatar: a, canType: c.canType)
            case "idle", "done":
                if let n = latestErr[c.key], n.at >= c.mtime, !dismissed.contains(n.identity) {
                    item = IslandItem(mode: .failed, avatar: a, canType: c.canType, errorText: n.text.isEmpty ? c.last : n.text, errorID: n.identity)
                } else if !c.err.isEmpty, !dismissed.contains(c.key + "|" + c.last) {
                    item = IslandItem(mode: .failed, avatar: a, canType: c.canType, errorText: c.last, errorID: c.key + "|" + c.last)
                } else if replied.contains(c.key) {
                    item = IslandItem(mode: .replied, avatar: a, canType: c.canType)
                }
            default: item = nil   // sleep、closing、gone：不算
            }
            if let item { all.append((item, c.mtime)) }
        }
        // 還沒開好的新視窗在等你確認：當等允許，但看不到在問什麼，只給「打開對話」。
        for p in inbox.pending where p.ask && !p.name.isEmpty && seen.insert("pending:" + p.name).inserted {
            let a = Avatar(destination: .pending(p.name), title: p.what.isEmpty ? "新任務" : p.what, status: "wait", time: p.at, last: p.state)
            all.append((IslandItem(mode: .approval, avatar: a), p.at))
        }
        guard let top = all.map(\.0.mode).min() else { return .idle }
        let same = all.filter { $0.0.mode == top }.sorted { $0.1 > $1.1 }.map(\.0)
        let shown = top == .working ? Array(same.prefix(workingLimit)) : [same[0]]
        // 可以切的：在跑以外的，照急的排、同一級新的在前（跟上面挑最急那個同一套，第一個就是 shown[0]）。
        let queue = top == .working ? [] : all.filter { $0.0.mode != .working }
            .sorted { $0.0.mode != $1.0.mode ? $0.0.mode < $1.0.mode : $0.1 > $1.1 }.map(\.0)
        return IslandBoard(mode: top, items: shown, total: all.count, queue: queue, index: 0)
    }
    // 選單列數字照舊：等你的（等允許＋在問你）。
    static func waitingCount(_ inbox: Inbox) -> Int { inbox.summary.count }
}

// 剛做完、還沒看：從「在做→停下來」那個事件記起。打開那個對話、它又開始做、或 30 分鐘後就不算。
struct ReplyMemory {
    static let ttl: TimeInterval = 30 * 60
    private(set) var unseen: [String: TimeInterval] = [:]
    var keys: Set<String> { Set(unseen.keys) }
    mutating func record(_ events: [SidebarEvent], now: TimeInterval) {
        for e in events where e.kind == .done { if case .chat(let k) = e.avatar.destination { unseen[k] = now } }
    }
    mutating func seen(_ key: String) { unseen[key] = nil }
    mutating func prune(_ inbox: Inbox, now: TimeInterval) {
        let status = Dictionary(inbox.list.map { ($0.key, $0.status) }, uniquingKeysWith: { a, _ in a })
        unseen = unseen.filter { k, t in now - t < Self.ttl && ["idle", "done"].contains(status[k] ?? "") }
    }
}

// 從終端機畫面抓權限詢問。抓不完整（截斷、太長、找不到題目或選項）就 truncated，不給「允許」。
struct ApprovalPrompt: Equatable {
    struct Option: Equatable { let digit: String; let label: String }
    var title: String = ""          // 「Create file」「Bash command」
    var question: String = ""       // 「Do you want to create hello.txt?」
    var detail: [String] = []       // 中間那段內容（最多 6 行）
    var options: [Option] = []
    var truncated = false
    static let maxDetail = 6

    // 第一個選項是「只答應這一次」的 Yes／Allow 才按 1。
    // 「Yes, and auto-accept edits」「Yes, and don't ask again」「Allow always」這種會變成以後都不問，一律不給允許。
    static let plainYes: Set<String> = ["yes", "allow", "allow once", "yes, allow once", "yes, proceed", "proceed", "approve", "approve once"]
    static func isPlainYes(_ label: String) -> Bool {
        let l = label.replacingOccurrences(of: #"\s*\((y|enter|return|↵)\)\s*$"#, with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: ".。")).lowercased()
        return plainYes.contains(l)
    }
    var allowKey: String? {
        guard !truncated, let first = options.first, first.digit == "1", Self.isPlainYes(first.label) else { return nil }
        return "1"
    }
    // 看得完整、但第一項不是單純 Yes：把那一項的字給膠囊寫出來。
    var blockedChoice: String? {
        guard !truncated, let first = options.first, allowKey == nil else { return nil }
        return first.label
    }
    // 拒絕：有「No」那一項（1～3）就按它的數字，沒有就按 Esc（CLI 寫的 esc to cancel）。
    var denyKey: String {
        if let no = options.first(where: { $0.label.range(of: #"^no\b"#, options: [.regularExpression, .caseInsensitive]) != nil }),
           ["1", "2", "3"].contains(no.digit) { return no.digit }
        return "esc"
    }
    // 送鍵前再抓一次畫面比對，不一樣就不送（免得「1」打進輸入框）。
    var signature: String { ([title, question] + detail + options.map { $0.digit + "." + $0.label }).joined(separator: "\n") }
    // 給使用者看的那句（跟網頁版同一套翻法）
    var summary: String {
        let q = question
        let rules: [(String, String)] = [
            (#"^Do you want to make this edit to (.+?)\?$"#, "要改「$1」這個檔嗎？"),
            (#"^Do you want to create (.+?)\?$"#, "要建立「$1」嗎？"),
            (#"^Do you want to proceed\?$"#, "要繼續嗎？"),
            (#"^Do you want to allow (.+?)\?$"#, "要允許 $1 嗎？"),
        ]
        for (p, r) in rules where q.range(of: p, options: [.regularExpression, .caseInsensitive]) != nil {
            return q.replacingOccurrences(of: p, with: r, options: [.regularExpression, .caseInsensitive])
        }
        return q.isEmpty ? "在等你允許" : q
    }

    static func parse(_ screen: String) -> ApprovalPrompt? {
        let raw = screen.replacingOccurrences(of: "\r", with: "").components(separatedBy: "\n")
        func clean(_ s: String) -> String {
            s.replacingOccurrences(of: #"[│┃╭╮╰╯]"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        }
        // 最後一段選項（從下面往上找）
        let optionRE = try! NSRegularExpression(pattern: #"^[\s│|]*[❯›>●]?\s*(\d)[.)]\s+(.+?)\s*[│|]?\s*$"#)
        func option(_ s: String) -> ApprovalPrompt.Option? {
            let ns = s as NSString
            guard let m = optionRE.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return nil }
            return .init(digit: ns.substring(with: m.range(at: 1)), label: ns.substring(with: m.range(at: 2)))
        }
        guard let lastOpt = raw.indices.reversed().prefix(20).first(where: { option(raw[$0]) != nil }) else { return nil }
        var first = lastOpt
        while first > 0, option(raw[first - 1]) != nil { first -= 1 }
        var p = ApprovalPrompt()
        p.options = raw[first...lastOpt].compactMap(option)
        // 題目：選項上面最近一行有字的，要是問句
        var q = first - 1
        while q >= 0, clean(raw[q]).isEmpty { q -= 1 }
        guard q >= 0 else { p.truncated = true; return p }
        let question = clean(raw[q])
        if question.hasSuffix("?") || question.hasSuffix("？") { p.question = question } else { p.truncated = true; q += 1 }
        // 內容：往上找到整條實線（─）為止
        let solid = { (s: String) in s.trimmingCharacters(in: .whitespaces).range(of: #"^[─━]{20,}$"#, options: .regularExpression) != nil }
        let dashed = { (s: String) in s.trimmingCharacters(in: .whitespaces).range(of: #"^[╌┄┈╍─━-]{10,}$"#, options: .regularExpression) != nil }
        guard let top = (0..<q).reversed().first(where: { solid(raw[$0]) }) else { p.truncated = true; return p }
        let width = raw[top].trimmingCharacters(in: .whitespaces).count
        var body = raw[(top + 1)..<q].filter { !dashed($0) }
        while let l = body.first, clean(l).isEmpty { body.removeFirst() }
        while let l = body.last, clean(l).isEmpty { body.removeLast() }
        if let h = body.first { p.title = clean(h); body.removeFirst() }
        let lines = body.map { $0.replacingOccurrences(of: #"[│┃]"#, with: "", options: .regularExpression).replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression) }
            .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        let indent = lines.map { $0.prefix(while: { $0 == " " }).count }.min() ?? 0
        p.detail = Array(lines.map { String($0.dropFirst(indent)) }.prefix(maxDetail))
        // 看不完整：太多行、被 CLI 摺起來、行太長（可能換行或被切掉）
        let folded = #"(…|\.\.\.)$|\+\d+ (more )?lines|ctrl\+o to expand|\(ctrl\+r"#
        if lines.count > maxDetail || lines.contains(where: { $0.range(of: folded, options: [.regularExpression, .caseInsensitive]) != nil }) ||
            (width > 0 && lines.contains(where: { $0.count >= width - 1 })) || p.title.isEmpty {
            p.truncated = true
        }
        return p
    }
}

// 送允許／拒絕前再抓一次畫面：跟剛剛給使用者看的一模一樣才送，不然什麼都不按。
enum ApprovalGuard {
    static func key(allow: Bool, shown: ApprovalPrompt?, now: ApprovalPrompt?) -> String? {
        guard let shown, let now, !shown.truncated, shown.signature == now.signature, now.allowKey != nil else { return nil }
        return allow ? now.allowKey : now.denyKey
    }
}

// 等你回／回覆了：最後一則 AI 回覆的前幾行。
enum ReplyText {
    static let maxLines = 4
    static func preview(_ msgs: Data, maxLines: Int = maxLines) -> String? {
        guard let j = try? JSONSerialization.jsonObject(with: msgs) as? [String: Any],
              let items = j["items"] as? [[String: Any]],
              let ai = items.last(where: { ($0["r"] as? String) == "ai" && !(($0["t"] as? String) ?? "").isEmpty }),
              let t = ai["t"] as? String else { return nil }
        return lines(t, maxLines: maxLines)
    }
    static func lines(_ t: String, maxLines: Int = maxLines) -> String {
        t.components(separatedBy: "\n")
            .map { $0.replacingOccurrences(of: #"^\s*(#+\s*|[-*]\s+|>\s*)"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "`", with: "")
                .trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && $0.range(of: #"^[-─━=]{3,}$"#, options: .regularExpression) == nil }
            .prefix(maxLines).joined(separator: "\n")
    }
}

// 膠囊上按的動作要送的請求。只准兩條路：/api/key（1、2、3、Esc）和 /api/send。
enum IslandCommand: Equatable {
    case key(String, String)    // 對話代號、按鍵
    case send(String, String)   // 對話代號、要送的字
    static let keys: Set<String> = ["1", "2", "3", "esc"]
    var path: String { if case .key = self { return "/api/key" }; return "/api/send" }
    var body: [String: String] {
        switch self {
        case .key(let key, let k): return ["key": key, "k": k]
        case .send(let key, let text): return ["key": key, "text": text]
        }
    }
}

extension Server {
    static func post(_ command: IslandCommand, base: URL = local) throws -> URLRequest {
        switch command {
        case .key(let key, let k): guard !key.isEmpty, IslandCommand.keys.contains(k) else { throw URLError(.unsupportedURL) }
        case .send(let key, let text):
            guard !key.isEmpty, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.count <= 20000 else { throw URLError(.unsupportedURL) }
        }
        guard let url = URL(string: command.path, relativeTo: base)?.absoluteURL, sameOrigin(url, base) else { throw URLError(.unsupportedURL) }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: command.body, options: [.sortedKeys])
        return r
    }
}

// 點輸入框才暫時拿焦點；送出或收起後還給原本的 App。
enum FocusReturn: Equatable { case activate(Int32), dropKey, nothing }
struct FocusKeeper {
    private(set) var previous: Int32?
    private(set) var holding = false
    mutating func take(frontmost: Int32?, me: Int32) {
        if !holding, let f = frontmost, f != me { previous = f }
        holding = true
    }
    // appActive：BridgeCLI 這時是不是在前景（膠囊是不搶前景的面板，照理不會）。
    mutating func release(appActive: Bool) -> FocusReturn {
        guard holding else { return .nothing }
        defer { holding = false; previous = nil }
        if appActive, let p = previous { return .activate(p) }
        return .dropKey
    }
}

// 滑過約 0.3 秒展開，移開約 0.1 秒收起；在打字時不收。
struct HoverMachine {
    static let enterDelay: TimeInterval = 0.3
    static let exitDelay: TimeInterval = 0.1
    private(set) var expanded = false
    private(set) var inside = false
    private var since: TimeInterval = 0
    var locked = false
    mutating func pointer(_ inside: Bool, now: TimeInterval) {
        guard inside != self.inside else { return }
        self.inside = inside
        since = now
    }
    // 下一次要檢查的時間；nil＝不用等。
    var deadline: TimeInterval? {
        if inside && !expanded { return since + Self.enterDelay }
        if !inside && expanded && !locked { return since + Self.exitDelay }
        return nil
    }
    // 回傳 true＝展開／收起變了
    mutating func tick(now: TimeInterval, allowed: Bool = true) -> Bool {
        if inside && !expanded && allowed && now - since >= Self.enterDelay - 0.0001 { expanded = true; return true }
        if !inside && expanded && !locked && now - since >= Self.exitDelay - 0.0001 { expanded = false; return true }
        if expanded && !allowed { expanded = false; return true }
        return false
    }
    mutating func collapse() { expanded = false; locked = false }
}

// 動畫：展開約 0.4 秒不回彈、內容晚約 90ms 淡入、收起約 0.45 秒；減少動態效果時只淡入淡出。
struct IslandMotion: Equatable {
    static let expand: TimeInterval = 0.4
    static let contentDelay: TimeInterval = 0.09
    static let collapse: TimeInterval = 0.45
    static let fade: TimeInterval = 0.2
    // 減速曲線（cubic-bezier 0.22,1,0.36,1）：控制點都在 0～1，不會超過終點，不回彈。
    static let curve: [Float] = [0.22, 1, 0.36, 1]
    var resize: TimeInterval   // 外框變大變小的時間；0＝直接換
    var delay: TimeInterval    // 內容晚多久淡入
    var fadeIn: TimeInterval
    static func plan(expanding: Bool, reduceMotion: Bool) -> IslandMotion {
        if reduceMotion { return IslandMotion(resize: 0, delay: 0, fadeIn: fade) }
        return expanding ? IslandMotion(resize: expand, delay: contentDelay, fadeIn: 0.22)
            : IslandMotion(resize: collapse, delay: 0, fadeIn: 0.18)
    }
}

// 動態島對伺服器的讀寫。base 預設 3100；離線測試指到假伺服器。
struct IslandClient {
    let base: URL
    let session: URLSession
    static func query(_ key: String) -> String {
        var ok = CharacterSet.alphanumerics; ok.insert(charactersIn: "-_.:")
        return key.addingPercentEncoding(withAllowedCharacters: ok) ?? ""
    }
    func get(_ path: String) async throws -> Data {
        let (data, response) = try await session.data(for: try Server.request(path, base: base))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return data
    }
    // CLI 現在的畫面（給等允許抓在問什麼）
    func screen(_ key: String) async -> String? {
        guard let d = try? await get("/api/screen?key=" + Self.query(key)),
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
        return j["text"] as? String
    }
    func reply(_ key: String, maxLines: Int = ReplyText.maxLines) async -> String? {
        guard let d = try? await get("/api/msgs?key=" + Self.query(key)) else { return nil }
        return ReplyText.preview(d, maxLines: maxLines)
    }
    // 回傳錯誤字；nil＝成功。
    func command(_ c: IslandCommand) async -> String? {
        do {
            let (data, response) = try await session.data(for: try Server.post(c, base: base))
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if code == 200 { return nil }
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            return msg ?? "伺服器回 \(code)"
        } catch { return "連不到 BridgeCLI 伺服器" }
    }
}

// 在膠囊上用觸控板左右滑、或滾輪：累積到一格就切一個，一次手勢只切一次（不會一滑跳好幾個）。
struct SwipeStepper {
    static let threshold: CGFloat = 24      // 觸控板（精確捲動）要滑多少點
    static let cooldown: TimeInterval = 0.35  // 滾輪一格一格：隔這麼久才再切
    private var sum: CGFloat = 0
    private var fired = false
    private var last: TimeInterval = -1
    // dx、dy：系統給的捲動量；precise：觸控板；ended：手勢結束（手指離開）。回傳 -1、0、+1。
    mutating func feed(dx: CGFloat, dy: CGFloat, precise: Bool, ended: Bool, now: TimeInterval) -> Int {
        defer { if ended { sum = 0; fired = false } }
        let d = abs(dx) >= abs(dy) ? dx : dy
        guard d != 0 else { return 0 }
        if !precise {
            guard now - last >= Self.cooldown else { return 0 }
            last = now
            return d < 0 ? 1 : -1
        }
        guard !fired else { return 0 }
        sum += d
        guard abs(sum) >= Self.threshold else { return 0 }
        fired = true
        let r = sum < 0 ? 1 : -1
        sum = 0
        return r
    }
}
