import Foundation

enum Server {
    static let local = URL(string: "http://127.0.0.1:\(HostPlan.current.port)/")!

    // 原生程式只准 GET 這幾條（清單、訊息、等允許畫面、CLI 畫面、供應商狀態）。base：離線測試指到假伺服器。
    static func request(_ path: String, base: URL = local) throws -> URLRequest {
        guard let url = URL(string:path,relativeTo:base)?.absoluteURL,
              sameOrigin(url,base), url.user == nil, url.password == nil, url.fragment == nil,
              ["/api/list","/api/msgs","/api/pend/screen","/api/clis","/api/screen"].contains(url.path),
              path.hasPrefix("/api/") else { throw URLError(.unsupportedURL) }
        var request = URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:8)
        request.httpMethod = "GET"
        return request
    }

    static func parse(_ input: String) -> URL? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.contains("://") { text = "http://" + text }
        guard var c = URLComponents(string: text), let host = c.host, !host.isEmpty,
              ["http","https"].contains(c.scheme?.lowercased() ?? ""),
              c.user == nil, c.password == nil, c.query == nil, c.fragment == nil,
              c.path == "" || c.path == "/", (1...65535).contains(c.port ?? 80) else { return nil }
        c.path = "/"
        return c.url
    }

    static func sameOrigin(_ a: URL?, _ b: URL) -> Bool {
        guard let a else { return false }
        func port(_ u: URL) -> Int { u.port ?? (u.scheme?.lowercased() == "https" ? 443 : 80) }
        return a.scheme?.lowercased() == b.scheme?.lowercased() &&
               a.host?.lowercased() == b.host?.lowercased() && port(a) == port(b)
    }
}

// 一個螢幕的幾何資料。從 NSScreen 讀出來，排版規則只吃這份，離線測試才測得到。
// 設定入口的字（膠囊展開後的齒輪、Dock 圖示右鍵）。
enum SettingsEntry {
    static let gear = "設定"
    static let dockMenu = "設定…"
}

struct ScreenGeometry: Equatable {
    var frame: CGRect
    var visible: CGRect
    var safeTop: CGFloat = 0
    // auxiliaryTopLeftArea／auxiliaryTopRightArea：瀏海左右兩側還能用的選單列。只用寬高，不用它的座標。
    var left: CGSize? = nil
    var right: CGSize? = nil
    var notched: Bool { safeTop > 0 || left != nil || right != nil }
    // 選單列高度（有瀏海時就是瀏海高度）。選單列自動隱藏、或這個螢幕沒有選單列時，當 24。
    var bar: CGFloat {
        if notched { return max(safeTop, left?.height ?? 0, right?.height ?? 0) }
        let h = frame.maxY - visible.maxY
        return h >= 18 && h <= 60 ? h : 24
    }
    // 瀏海本身在全螢幕座標的位置。左右兩塊都有時用寬度推回去；只知道有瀏海時，假設 200 寬置中。
    var notch: CGRect? {
        guard notched else { return nil }
        let x: CGFloat, w: CGFloat
        if let left, let right, left.width + right.width < frame.width {
            x = frame.minX + left.width
            w = frame.width - left.width - right.width
        } else {
            w = min(200, frame.width)
            x = frame.midX - w / 2
        }
        return CGRect(x: x, y: frame.maxY - bar, width: w, height: bar)
    }
    // 膠囊要貼著的位置：有瀏海＝瀏海本身；沒有＝螢幕最上方正中間一條寬 0 的線。
    var anchor: CGRect { notch ?? CGRect(x: frame.midX, y: frame.maxY - bar, width: 0, height: bar) }
}

// 設定頁「動態島」三個開關。存 UserDefaults；每次都重讀，改了馬上生效、不用重開 App。
struct IslandPrefs: Equatable {
    static let showKey = "island.show"          // 在瀏海／螢幕上方顯示，預設開
    static let idleKey = "island.idle"          // 沒有對話在等你時也顯示，預設關
    static let externalKey = "island.external"  // 外接螢幕也顯示，預設關
    var show = true
    var idle = false
    var external = false
    init(show: Bool = true, idle: Bool = false, external: Bool = false) {
        self.show = show; self.idle = idle; self.external = external
    }
    init(_ d: UserDefaults) {
        show = d.object(forKey: Self.showKey) as? Bool ?? true
        idle = d.object(forKey: Self.idleKey) as? Bool ?? false
        external = d.object(forKey: Self.externalKey) as? Bool ?? false
    }
    func save(_ d: UserDefaults) {
        d.set(show, forKey: Self.showKey)
        d.set(idle, forKey: Self.idleKey)
        d.set(external, forKey: Self.externalKey)
    }
}

// 設定頁「動態島」那一區的字。沒有瀏海的電腦，第一項寫成「在螢幕上方顯示」。
enum IslandText {
    static func show(notched: Bool) -> String { notched ? "在瀏海顯示等你數" : "在螢幕上方顯示等你數" }
    static let idle = "沒有對話在等你時也顯示"
    static let external = "外接螢幕也顯示"
    static let hint = "滑過膠囊會展開，可以直接按「允許／拒絕」、打字回覆或停止，會真的送鍵給 CLI。不想要就關掉第一項（系統通知照常跳）。改了馬上生效，不用重開 App。"
}

// 動態島：有瀏海就貼著瀏海左右兩側、選單列高度；寬度跟著內容走，不小於瀏海。
// 沒有瀏海的螢幕看「外接螢幕也顯示」決定，出現時放在螢幕最上方中間、選單列那一條的高度。
enum Island {
    static let wing: CGFloat = 36       // 瀏海左右各至少多出來的寬度
    // 哪幾個螢幕要放膠囊（螢幕索引）。沒事（沒有任何一件）且沒開「沒事也顯示」、或關掉「顯示」：一個都不放。
    static func screens(_ all: [ScreenGeometry], prefs: IslandPrefs, active: Bool) -> [Int] {
        guard prefs.show, active || prefs.idle else { return [] }
        return all.indices.filter { all[$0].notched || prefs.external }
    }
    static func screens(_ all: [ScreenGeometry], prefs: IslandPrefs, count: Int) -> [Int] { screens(all, prefs: prefs, active: count > 0) }
    // 膠囊外框：以瀏海（沒有就螢幕頂中間）為中心、頂端貼齊螢幕頂；寬不小於瀏海，不超出螢幕。
    // shift：外框中心從瀏海中心往右挪多少（讓位：右邊放不下時膠囊只長在左邊，shift 是負的）。
    static func frame(on s: ScreenGeometry, size: CGSize, shift: CGFloat = 0) -> CGRect {
        let a = s.anchor
        let w = min(max(size.width, a.width), s.frame.width)
        let x = min(max(a.midX + shift - w / 2, s.frame.minX), s.frame.maxX - w)
        return CGRect(x: x, y: s.frame.maxY - size.height, width: w, height: size.height)
    }
    // 選單列圖示旁的數字：0 不顯示。
    // 膠囊正在顯示時不重複秀數字；沒有瀏海、或膠囊關掉時才靠選單列的數字。
    static func menuTitle(_ count: Int, pillShown: Bool = false) -> String { count > 0 && !pillShown ? " \(count)" : "" }
}

struct Avatar: Equatable {
    enum Destination: Hashable { case chat(String), pending(String) }
    let destination: Destination
    let title: String
    let status: String
    let time: Double
    var waiting: Bool { status == "ask" || status == "wait" }
    var last: String = ""
    var initials: String {
        let name = title.split(whereSeparator: { $0 == "｜" || $0 == "|" }).last ?? ""
        guard let word = name.split(whereSeparator: { !$0.isLetter }).first else { return "聊" }
        return word.first?.isASCII == true ? String(word.prefix(2)).capitalized : String(word.prefix(1))
    }
}

// 只辨識介面用到的欄位。整個 list 必須是陣列，避免把登入頁或壞回應當成空清單。
private extension KeyedDecodingContainer {
    func text(_ key: Key) -> String {
        if let value = try? decode(String.self, forKey: key) {
            return value.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return (try? decode(Int64.self, forKey: key)).map(String.init) ?? ""
    }
    func number(_ key: Key) -> Double {
        let value = (try? decode(Double.self, forKey: key)) ?? Double(text(key)) ?? 0
        return value.isFinite ? value : 0
    }
    func rows<T: Decodable>(_ key: Key) throws -> [T] {
        var items = try nestedUnkeyedContainer(forKey: key)
        var result: [T] = []
        while !items.isAtEnd {
            let row = try items.superDecoder()
            if let value = try? T(from: row) { result.append(value) }
        }
        return result
    }
}

struct Inbox: Decodable {
    struct Conversation: Decodable {
        let key, title, status, last, err: String
        let mtime: Double
        let canType: Bool
        enum Keys: CodingKey { case key, title, status, last, mtime, err, canType }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            key = c.text(.key)
            title = c.text(.title)
            status = c.text(.status).lowercased()
            last = c.text(.last)
            mtime = c.number(.mtime)
            err = c.text(.err)
            canType = (try? c.decode(Bool.self, forKey: .canType)) ?? false
        }
    }
    struct Pending: Decodable {
        let name, what, state: String
        let ask: Bool
        let at: Double
        enum Keys: CodingKey { case name, what, state, ask, at }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            name = c.text(.name)
            what = c.text(.what)
            state = c.text(.state)
            ask = (try? c.decode(Bool.self, forKey: .ask)) ?? ["1","true","yes"].contains(c.text(.ask).lowercased())
            at = c.number(.at)
        }
    }
    struct Note: Decodable {
        let id, k, key, text, title: String
        let at: Double
        enum Keys: CodingKey { case id, k, key, text, title, at }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            id = c.text(.id)
            k = c.text(.k)
            key = c.text(.key)
            title = c.text(.title)
            text = c.text(.text)
            at = c.number(.at)
        }
        var identity: String { id.isEmpty ? "\(key)|\(at)|\(text)" : "\(key)|\(id)" }
    }
    let list: [Conversation]
    let pending: [Pending]
    let notes: [Note]
    enum Keys: CodingKey { case list, pending, notes }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        list = try c.rows(.list)
        pending = (try? c.rows(.pending)) ?? []
        notes = (try? c.rows(.notes)) ?? []
    }

    var entries: [Avatar] {
        var seen = Set<Avatar.Destination>()
        var all = list.filter { !$0.key.isEmpty && $0.status != "closing" && seen.insert(.chat($0.key)).inserted }.map {
            Avatar(destination: .chat($0.key), title: $0.title.isEmpty ? "對話" : $0.title,
                   status: $0.status, time: $0.mtime, last: $0.last)
        }
        for p in pending where p.ask && !p.name.isEmpty && seen.insert(.pending(p.name)).inserted {
            all.append(Avatar(destination: .pending(p.name), title: p.what.isEmpty ? "新任務" : p.what,
                              status: "wait", time: p.at, last: p.state))
        }
        return all
    }
    var summary: (count: Int, avatars: [Avatar]) {
        var all = entries
        all.sort {
            if $0.waiting != $1.waiting { return $0.waiting }
            if ($0.status == "sleep") != ($1.status == "sleep") { return $1.status == "sleep" }
            return $0.time > $1.time
        }
        let latest = notes.reduce(into: [String:Note]()) { map, n in
            if n.at >= (map[n.key]?.at ?? 0) { map[n.key] = n }
        }
        let top = all.prefix(6).map { a -> Avatar in
            guard case .chat(let key) = a.destination, ["idle","done"].contains(a.status),
                  let note = latest[key], note.k == "err", note.at >= a.time else { return a }
            return Avatar(destination: a.destination, title: a.title, status: "err", time: a.time, last: a.last)
        }
        return (all.filter(\.waiting).count, top)
    }
}

struct SidebarEvent {
    enum Kind: String { case done = "做完了", wait = "在等你", err = "出錯了" }
    let kind: Kind
    let avatar: Avatar
    var message: String {
        let text = avatar.last.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return text.isEmpty ? kind.rawValue : text
    }
}

struct EventTracker {
    private var previous: [Avatar.Destination:Avatar]?
    private var seenErrors = Set<String>()

    mutating func update(_ inbox: Inbox) -> [SidebarEvent] {
        let rows = inbox.entries
        var current = Dictionary(uniqueKeysWithValues: rows.map { ($0.destination, $0) })
        var events: [SidebarEvent] = []
        var errors: [String:Inbox.Note] = [:]
        for n in inbox.notes where n.k == "err" && !n.key.isEmpty && seenErrors.insert(n.identity).inserted {
            if n.at >= (errors[n.key]?.at ?? 0) { errors[n.key] = n }
        }
        defer { previous = current }
        guard let old = previous else { return [] }
        // 伺服器會在 busy 結束時也寫 done。一次只報一種，錯誤優先，其次是待回。
        for var a in rows {
            let prior = old[a.destination]
            if case .chat(let key) = a.destination, let n = errors.removeValue(forKey: key) {
                if a.last.isEmpty { a.last = n.text }
                events.append(.init(kind: .err, avatar: a))
            } else if a.waiting && prior?.waiting != true {
                events.append(.init(kind: .wait, avatar: a))
            } else if prior?.status == "busy" && ["idle","done","sleep"].contains(a.status) {
                events.append(.init(kind: .done, avatar: a))
            }
            if a.status.isEmpty { current[a.destination] = prior }
        }
        for n in errors.values {
            let a = Avatar(destination: .chat(n.key), title: n.title.isEmpty ? "對話" : n.title,
                           status: "err", time: n.at, last: n.text)
            events.append(.init(kind: .err, avatar: a))
        }
        return events.sorted { $0.avatar.time > $1.avatar.time }
    }
}

extension Inbox {
    // 伺服器以 JS slice 截短文字時，可能只留下 UTF-16 代理對的一半。
    // 直接掃描 JSON 的跳脫序列，保留有效代理對和字面上的雙反斜線。
    static func repairingSurrogates(_ data: Data) -> Data {
        var bytes = Array(data)
        func unit(_ i: Int) -> UInt16? {
            guard i+5 < bytes.count, bytes[i] == 92, bytes[i+1] == 117,
                  bytes[i+2] == 100 || bytes[i+2] == 68 else { return nil }
            return UInt16(String(decoding:bytes[(i+2)...(i+5)],as:UTF8.self),radix:16)
        }
        var i = 0
        while i < bytes.count {
            guard bytes[i] == 92 else { i += 1; continue }
            guard let u = unit(i), (0xD800...0xDFFF).contains(u) else { i += 2; continue }
            if u < 0xDC00, let next = unit(i+6), (0xDC00...0xDFFF).contains(next) {
                i += 12
            } else {
                bytes.replaceSubrange(i+2...i+5,with:"FFFD".utf8)
                i += 6
            }
        }
        return Data(bytes)
    }
}
