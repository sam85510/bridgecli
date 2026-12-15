import Foundation

enum Server {
    static let local = URL(string: "http://127.0.0.1:\(HostPlan.current.port)/")!

    static func request(_ path: String) throws -> URLRequest {
        guard let url = URL(string:path,relativeTo:local)?.absoluteURL,
              sameOrigin(url,local), url.user == nil, url.password == nil, url.fragment == nil,
              ["/api/list","/api/msgs","/api/pend/screen"].contains(url.path),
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

enum Placement {
    static let rail: CGFloat = 56
    static let initial: CGFloat = 420
    static func frame(in screen: CGRect, width: CGFloat, collapsed: Bool) -> CGRect {
        let w = min(screen.width, collapsed ? rail : max(340, width.rounded()))
        return CGRect(x: screen.maxX - w, y: screen.minY, width: w, height: screen.height)
    }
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
        let key, title, status, last: String
        let mtime: Double
        enum Keys: CodingKey { case key, title, status, last, mtime }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            key = c.text(.key)
            title = c.text(.title)
            status = c.text(.status).lowercased()
            last = c.text(.last)
            mtime = c.number(.mtime)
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

// 用單調時鐘算實際經過的秒數。進出卡片時先結算前一段，不重設五秒。
struct CardLifetime {
    private(set) var remaining: TimeInterval = 5
    private var last: TimeInterval
    private var paused = false
    init(now: TimeInterval) { last = now }
    mutating func tick(now: TimeInterval, hovering: Bool? = nil) {
        if !paused { remaining = max(0, remaining - max(0,now-last)) }
        last = now
        if let hovering { paused = hovering }
    }
}

extension Placement {
    static let cardLimit = 3
    static func cardFrames(count: Int, in screen: CGRect, top: CGFloat, collapsed: Bool,
                           pill: CGRect?, size: CGSize) -> [CGRect] {
        let x = screen.maxX - (collapsed ? rail : 0) - 8 - size.width
        var y = top - 12
        if let pill, x < pill.maxX+8 { y = min(y,pill.minY-8) }
        return (0..<min(cardLimit,count)).map { i in
            CGRect(x:x,y:y-size.height-CGFloat(i)*(size.height+8),width:size.width,height:size.height)
        }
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

// 小卡節流：同一個視窗 60 秒內只跳一次小卡；畫面上最多 3 張，放不下的只進系統通知中心，不排隊補跳。
struct CardGate {
    static let cooldown: TimeInterval = 60
    private var shown: [Avatar.Destination: TimeInterval] = [:]
    mutating func admit(_ events: [SidebarEvent], now: TimeInterval, visible: Int) -> [SidebarEvent] {
        var room = max(0, Placement.cardLimit - visible)
        var accepted: [SidebarEvent] = []
        for event in events where room > 0 {
            let target = event.avatar.destination
            if let last = shown[target], now - last < Self.cooldown { continue }
            shown[target] = now
            accepted.append(event)
            room -= 1
        }
        return accepted
    }
}
