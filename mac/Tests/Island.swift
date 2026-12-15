import Foundation
import Network

// 動態島（一次只顯示最急的一件）的離線測試。
// 送出的請求用這支自己開的假伺服器收（只聽 127.0.0.1、隨機 port），絕不打 3100。

final class FakeServer {
    struct Hit { let method: String; let path: String; let headers: [String: String]; let body: Data }
    private let listener: NWListener
    private let queue = DispatchQueue(label: "fake-server")
    private let lock = NSLock()
    private var log: [Hit] = []
    let port: UInt16
    var handler: (Hit) -> (Int, String)
    var hits: [Hit] { lock.lock(); defer { lock.unlock() }; return log }
    init(handler: @escaping (Hit) -> (Int, String)) throws {
        self.handler = handler
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let l = try NWListener(using: params)
        listener = l
        let ready = DispatchSemaphore(value: 0)
        l.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        var me: FakeServer?
        l.newConnectionHandler = { conn in conn.start(queue: DispatchQueue(label: "fake-conn")); me?.receive(conn, Data()) }
        l.start(queue: queue)
        _ = ready.wait(timeout: .now() + 5)
        port = l.port?.rawValue ?? 0
        me = self
    }
    private func receive(_ conn: NWConnection, _ buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] data, _, done, error in
            var buf = buffer
            if let data { buf.append(data) }
            guard let end = buf.range(of: Data("\r\n\r\n".utf8)) else {
                if done || error != nil { conn.cancel() } else { receive(conn, buf) }
                return
            }
            let head = String(decoding: buf[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            let first = head.first?.split(separator: " ") ?? []
            var headers: [String: String] = [:]
            for h in head.dropFirst() { if let i = h.firstIndex(of: ":") { headers[h[..<i].lowercased()] = h[h.index(after: i)...].trimmingCharacters(in: .whitespaces) } }
            let length = Int(headers["content-length"] ?? "0") ?? 0
            guard buf.count >= end.upperBound + length else { receive(conn, buf); return }
            let hit = Hit(method: first.count > 0 ? String(first[0]) : "", path: first.count > 1 ? String(first[1]) : "",
                          headers: headers, body: buf[end.upperBound..<(end.upperBound + length)])
            lock.lock(); log.append(hit); lock.unlock()
            let (code, body) = handler(hit)
            let bytes = Data(body.utf8)
            let reply = "HTTP/1.1 \(code) X\r\nContent-Type: application/json\r\nContent-Length: \(bytes.count)\r\nConnection: close\r\n\r\n"
            conn.send(content: Data(reply.utf8) + bytes, completion: .contentProcessed { _ in conn.cancel() })
        }
    }
    func stop() { listener.cancel() }
}

func wait<T>(_ work: @escaping () async -> T) -> T {
    let sem = DispatchSemaphore(value: 0)
    var out: T?
    Task.detached { out = await work(); sem.signal() }
    _ = sem.wait(timeout: .now() + 10)
    return out!
}

func runIslandTests() {
    func inbox(_ json: String) -> Inbox { try! JSONDecoder().decode(Inbox.self, from: Data(json.utf8)) }
    func row(_ key: String, _ status: String, _ t: Double, title: String? = nil, type: Bool = true, err: String = "", last: String = "最後一句") -> String {
        #"{"key":"\#(key)","title":"\#(title ?? "★\(Int(t)) 任務\(key)｜Claude")","status":"\#(status)","mtime":\#(t),"canType":\#(type),"last":"\#(last)","err":"\#(err)"}"#
    }
    func list(_ rows: [String], notes: String = "[]", pending: String = "[]") -> Inbox {
        inbox(#"{"list":[\#(rows.joined(separator: ","))],"notes":\#(notes),"pending":\#(pending)}"#)
    }
    let none = Set<String>()

    // ── 1. 優先順序：等你允許 > 在問你 > 出錯 > 在跑 > 回覆了 > 沒事 ──
    let errNote = #"[{"id":"e1","k":"err","key":"f","text":"API Error: overloaded","at":500}]"#
    let five = list([row("r", "idle", 600), row("w", "busy", 400), row("f", "idle", 300), row("q", "ask", 200), row("a", "wait", 100)], notes: errNote)
    var b = IslandBoard.build(five, replied: ["r"], dismissed: none)
    check(b.mode == .approval && b.primary?.key == "a" && b.total == 5 && b.remaining == 4, "優先：等你允許最急，其他算還有 4 件")
    check(IslandMode.allCases.sorted() == [.approval, .question, .failed, .working, .replied, .idle], "優先順序表")
    b = IslandBoard.build(list([row("r", "idle", 600), row("w", "busy", 400), row("f", "idle", 300), row("q", "ask", 200)], notes: errNote), replied: ["r"], dismissed: none)
    check(b.mode == .question && b.primary?.key == "q" && b.remaining == 3, "沒有等允許：在問你")
    b = IslandBoard.build(list([row("r", "idle", 600), row("w", "busy", 400), row("f", "idle", 300)], notes: errNote), replied: ["r"], dismissed: none)
    check(b.mode == .failed && b.primary?.errorText == "API Error: overloaded" && b.remaining == 2, "再來是出錯，帶錯誤那句")
    b = IslandBoard.build(list([row("r", "idle", 600), row("w", "busy", 400), row("f", "idle", 300)], notes: errNote), replied: ["r"], dismissed: ["f|e1"])
    check(b.mode == .working && b.primary?.key == "w", "按過「知道了」的錯誤不再算")
    b = IslandBoard.build(list([row("r", "idle", 600)]), replied: ["r"], dismissed: none)
    check(b.mode == .replied && b.total == 1 && b.remaining == 0, "只剩回覆了")
    check(IslandBoard.build(list([row("r", "idle", 600)]), replied: none, dismissed: none) == .idle, "回覆過也看過了：沒事")
    check(IslandBoard.build(list([row("s", "sleep", 1), row("c", "closing", 2), row("g", "gone", 3)]), replied: ["s"], dismissed: none) == .idle, "睡著、關閉中、不在：不算")
    let oldErr = #"[{"id":"e0","k":"err","key":"f","text":"舊錯","at":100}]"#
    check(IslandBoard.build(list([row("f", "idle", 300)], notes: oldErr), replied: none, dismissed: none) == .idle, "錯誤比最後一則舊（之後又做過事）：不算出錯")
    b = IslandBoard.build(list([row("x", "idle", 9, err: "quota", last: "額度用完")]), replied: none, dismissed: none)
    check(b.mode == .failed && b.primary?.errorText == "額度用完", "Codex 清單直接標 err：算出錯")
    let w4 = list([row("w1", "busy", 1), row("w2", "busy", 4), row("w3", "busy", 3), row("w4", "busy", 2)])
    b = IslandBoard.build(w4, replied: none, dismissed: none)
    check(b.mode == .working && b.items.map { $0.key! } == ["w2", "w3", "w4"] && b.remaining == 1, "在跑：最新的 3 個，還有 1 件")
    b = IslandBoard.build(list([row("q1", "ask", 1), row("q2", "ask", 5)]), replied: none, dismissed: none)
    check(b.items.count == 1 && b.primary?.key == "q2" && b.remaining == 1, "同一種只顯示最新的一件")
    b = IslandBoard.build(list([row("w", "busy", 1)], pending: #"[{"name":"p1","what":"開新視窗","ask":true,"at":3}]"#), replied: none, dismissed: none)
    check(b.mode == .approval && b.primary?.isPending == true && b.primary?.canType == false, "還沒開好的新視窗在等你確認：算等允許，不能直接按")
    check(IslandBoard.waitingCount(five) == 2, "選單列數字照舊（等允許＋在問你）")

    // 剛做完、還沒看
    var mem = ReplyMemory()
    let doneEv = SidebarEvent(kind: .done, avatar: Avatar(destination: .chat("r"), title: "r", status: "idle", time: 0))
    let waitEv = SidebarEvent(kind: .wait, avatar: Avatar(destination: .chat("q"), title: "q", status: "ask", time: 0))
    mem.record([doneEv, waitEv], now: 100)
    check(mem.keys == ["r"], "在做→停下來才記成回覆了")
    mem.prune(list([row("r", "idle", 1)]), now: 200)
    check(mem.keys == ["r"], "還停著：留著")
    mem.prune(list([row("r", "busy", 1)]), now: 201)
    check(mem.keys.isEmpty, "又開始做：不算回覆了")
    mem.record([doneEv], now: 300); mem.seen("r")
    check(mem.keys.isEmpty, "打開或回覆過：不算")
    mem.record([doneEv], now: 300); mem.prune(list([row("r", "idle", 1)]), now: 300 + ReplyMemory.ttl)
    check(mem.keys.isEmpty, "30 分鐘沒看：不再顯示")

    // ── 2. 收合：左耳頭像＋短名字、右耳顏色標籤；寬度跟著內容走、不小於瀏海 ──
    check(IslandName.short("★2 Login page fix｜Frontend") == "Login page fix" && IslandName.badge("★2 Login page fix｜Frontend") == "Lo", "短名去掉開頭符號號碼、頭像取頭兩個字")
check(IslandName.short("🔧5 修登入頁｜前端") == "修登入頁", "開頭是 emoji＋號碼也拿掉")
    check(IslandName.short("校對｜Claude") == "校對" && IslandName.badge("校對｜Claude") == "校對" && IslandName.badge("") == "對話", "中文名字、空名字")
    check(IslandName.short("★ 動態島") == "動態島" && IslandName.short("ws-9d") == "ws-9d", "只有一個字也不砍光")
    let tags = [IslandMode.approval, .question, .failed, .working, .replied].map { ($0.tag, $0.color) }
    check(tags.map(\.0) == ["等允許", "等你", "出錯", "在跑", "回覆了"], "右耳標籤字")
    check(tags.map(\.1) == [.yellow, .blue, .red, .green, .blue], "顏色：黃＝等允許、藍＝等你／回覆了、紅＝出錯、綠＝在跑")
    for (name, board) in [("等允許", IslandBoard.build(five, replied: ["r"], dismissed: none)),
                          ("在跑", IslandBoard.build(w4, replied: none, dismissed: none)),
                          ("出錯", IslandBoard.build(list([row("x", "idle", 9, err: "q", last: "額度用完")]), replied: none, dismissed: none)),
                          ("等你", IslandBoard.build(list([row("q", "ask", 1)]), replied: none, dismissed: none))] {
        let s = IslandScene(board: board, notch: 187, bar: 32)
        let size = Surface.island(s).size
        check(size.height == 32 && size.width >= 187 + 72 && Surface.earWidth(s) >= Island.wing && Surface.island(s).controls.isEmpty, "收合「\(name)」：選單列高、寬度不小於瀏海、沒有按鈕")
        check(Surface.compactWidth(s) == 187 + Surface.earWidth(s) * 2, "收合「\(name)」：左右兩耳一樣寬，瀏海在正中間")
    }
    let longName = IslandScene(board: IslandBoard.build(list([row("q", "ask", 1, title: "一個非常非常非常非常非常長的對話名稱寫不完｜Claude")]), replied: none, dismissed: none), notch: 187, bar: 32)
    check(Surface.earWidth(longName) <= 8 + 20 + 6 + 84 + 10, "名字太長：耳朵有上限，名字截掉")
    check(Surface.compactWidth(IslandScene(board: .idle, notch: 0, bar: 25)) == 72, "沒有瀏海的螢幕：寬度照內容")

    // ── 3. 展開：每種狀態的內容 ──
    let shot = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "Tests/權限畫面樣本.json"))) as? [String: Any])?["text"] as? String ?? ""
    let prompt = ApprovalPrompt.parse(shot)
    check(prompt?.title == "Create file" && prompt?.question == "Do you want to create hello.txt?" && prompt?.detail == ["hello.txt", " 1 hi"], "Claude 權限畫面樣本：抓到標題、問題、內容")
    check(prompt?.options.map(\.digit) == ["1", "2", "3"] && prompt?.allowKey == "1" && prompt?.denyKey == "3" && prompt?.truncated == false, "權限畫面樣本：允許按 1、拒絕按 3（No）")
    check(prompt?.summary == "要建立「hello.txt」嗎？", "問題翻成白話")
    let approveBoard = IslandBoard.build(list([row("a", "wait", 1)]), replied: none, dismissed: none)
    var sc = IslandScene(board: approveBoard, expanded: true, notch: 187, bar: 32, approval: prompt, approvalLoaded: true)
    var L = Surface.layout(sc)
    check(L.controls.map(\.0) == [.open(0), .deny, .allow] && L.box != nil && L.note == nil && L.input == nil, "展開等允許：在問什麼＋允許、拒絕、打開對話")
    check(L.width >= 380 && L.controls.allSatisfy { CGRect(x: 0, y: 0, width: L.width, height: L.height).contains($0.1) }, "按鈕都在展開範圍裡")
    check(L.controls.last?.1.maxX == L.width - Surface.pad, "允許在最右邊")
    sc.approvalLoaded = false
    check(Surface.layout(sc).controls.map(\.0) == [.open(0)] && Surface.layout(sc).note?.text.hasPrefix("讀取") == true, "還沒讀到畫面：只給打開對話")
    sc.approvalLoaded = true; sc.approval = nil
    check(Surface.layout(sc).controls.map(\.0) == [.open(0)] && Surface.layout(sc).note?.text.hasPrefix("讀不到") == true, "讀不到在問什麼：只給打開對話")
    var cut = prompt!; cut.truncated = true
    sc.approval = cut
    check(Surface.layout(sc).controls.map(\.0) == [.open(0)] && Surface.layout(sc).note?.text.contains("沒有完整") == true, "截斷時不給允許，只給打開對話")
    let pendScene = IslandScene(board: IslandBoard.build(list([], pending: #"[{"name":"p1","what":"新","ask":true,"at":3}]"#), replied: none, dismissed: none),
                                expanded: true, notch: 187, bar: 32, approval: prompt, approvalLoaded: true)
    check(Surface.layout(pendScene).controls.map(\.0) == [.open(0)], "不能從這裡打字的（新視窗）：不給允許")

    let qBoard = IslandBoard.build(list([row("q", "ask", 1)]), replied: none, dismissed: none)
    sc = IslandScene(board: qBoard, expanded: true, notch: 187, bar: 32, reply: "第一行\n第二行\n第三行\n第四行")
    L = Surface.layout(sc)
    check(L.input != nil && L.controls.map(\.0) == [.open(0)] && L.body.first?.lines.count == 4, "展開等你回：回覆前幾行＋輸入框＋打開對話")
    check(!L.input!.intersects(L.controls[0].1) && L.input!.maxX < L.controls[0].1.minX, "輸入框和按鈕不重疊")
    sc.reply = (1...9).map { "第 \($0) 行" }.joined(separator: "\n")
    check(Surface.layout(sc).body.first?.lines.count == ReplyText.maxLines, "回覆太長：最多 4 行")
    let rBoard = IslandBoard.build(list([row("r", "idle", 1)]), replied: ["r"], dismissed: none)
    check(Surface.layout(IslandScene(board: rBoard, expanded: true, notch: 187, bar: 32, reply: "好了")).input != nil, "展開回覆了：也能直接回")
    let roBoard = IslandBoard.build(list([row("q", "ask", 1, type: false)]), replied: none, dismissed: none)
    check(Surface.layout(IslandScene(board: roBoard, expanded: true, notch: 187, bar: 32)).input == nil, "不能打字的對話：沒有輸入框")
    let fBoard = IslandBoard.build(list([row("f", "idle", 300)], notes: errNote), replied: none, dismissed: none)
    L = Surface.layout(IslandScene(board: fBoard, expanded: true, notch: 187, bar: 32))
    check(L.controls.map(\.0) == [.open(0), .dismiss] && !(L.body.first?.lines.isEmpty ?? true), "展開出錯：錯誤那句＋打開對話、知道了")
    let wBoard = IslandBoard.build(list([row("w1", "busy", 1), row("w2", "busy", 4, type: false), row("w3", "busy", 3), row("w4", "busy", 2)]), replied: none, dismissed: none)
    L = Surface.layout(IslandScene(board: wBoard, expanded: true, notch: 187, bar: 32))
    check(L.rows.count == 3 && L.controls.map(\.0) == [.row(0), .row(1), .stop(1), .row(2), .stop(2)] && L.footer != nil, "展開在跑：最多 3 列，能打字的才有停止，還有 N 件")
    check(zip(L.controls, L.controls.dropFirst()).allSatisfy { !$0.0.1.intersects($0.1.1) || $0.0.0 == $0.1.0 }, "點一列和停止不重疊")
    check(IslandControl.stop(0).label == "停止" && IslandControl.open(0).label == "打開對話" && IslandControl.dismiss.label == "知道了", "按鈕字")
    let note = IslandScene(board: approveBoard, expanded: true, notch: 187, bar: 32, approval: prompt, approvalLoaded: true, notice: "CLI 的畫面變了")
    check(Surface.layout(note).notice != nil && Surface.layout(note).height > Surface.layout(IslandScene(board: approveBoard, expanded: true, notch: 187, bar: 32, approval: prompt, approvalLoaded: true)).height, "按了之後的結果寫在下面")
    check(Surface.layout(IslandScene(board: .idle, expanded: true, notch: 187, bar: 32)).height == 32, "沒事時不會展開")

    // ── 4. 截斷、看不清楚：不給允許 ──
    func screen(_ body: [String], question: String = " Do you want to proceed?", options: [String] = [" ❯ 1. Yes", "   2. Yes, and don't ask again for rm commands", "   3. No"]) -> String {
        (["❯ hi", "", String(repeating: "─", count: 80), " Bash command", ""] + body + ["", question] + options + ["", " esc to cancel"]).joined(separator: "\n")
    }
    let bash = ApprovalPrompt.parse(screen(["   rm -rf build", "   Remove build folder"]))
    check(bash?.title == "Bash command" && bash?.detail == ["rm -rf build", "Remove build folder"] && bash?.allowKey == "1" && bash?.summary == "要繼續嗎？", "Bash 權限：抓得到")
    check(ApprovalPrompt.parse(screen(["   cat a | \\", "   … +12 lines (ctrl+o to expand)"]))?.allowKey == nil, "CLI 摺起來（+12 lines）：不給允許")
    check(ApprovalPrompt.parse(screen((1...8).map { "   line \($0)" }))?.truncated == true, "超過 6 行：算截斷")
    check(ApprovalPrompt.parse(screen(["   " + String(repeating: "x", count: 79)]))?.truncated == true, "行跟終端機一樣寬（可能被換行切掉）：算截斷")
    check(ApprovalPrompt.parse(screen(["   echo hi"], question: " 請選一個"))?.allowKey == nil, "找不到問句：不給允許")
    check(ApprovalPrompt.parse(screen(["   echo hi"], options: [" ❯ 1. No", "   2. Yes"]))?.allowKey == nil, "第一個選項不是 Yes：不給允許")
    check(ApprovalPrompt.parse("❯ hello\n Do you want to proceed?\n ❯ 1. Yes\n   2. No")?.truncated == true, "上面沒有分隔線（不知道從哪開始）：算截斷")
    check(ApprovalPrompt.parse("一般的回覆，沒有選單") == nil, "沒有選單：不是權限畫面")
    check(ApprovalPrompt.parse(screen(["   echo hi"], options: [" ❯ 1. Yes", "   2. Yes, always", "   3. Maybe", "   4. No"]))?.denyKey == "esc", "No 在第 4 項：拒絕改按 Esc")
    // 送之前再抓一次，一樣才按
    check(ApprovalGuard.key(allow: true, shown: prompt, now: prompt) == "1" && ApprovalGuard.key(allow: false, shown: prompt, now: prompt) == "3", "畫面沒變：允許 1、拒絕 3")
    check(ApprovalGuard.key(allow: true, shown: prompt, now: bash) == nil, "畫面換成別的問題：不按")
    check(ApprovalGuard.key(allow: true, shown: prompt, now: nil) == nil && ApprovalGuard.key(allow: true, shown: nil, now: prompt) == nil, "讀不到：不按")
    check(ApprovalGuard.key(allow: true, shown: cut, now: cut) == nil, "截斷的：不按")

    // ── 5. 送出的 API 和按鍵 ──
    let base = URL(string: "http://127.0.0.1:3195/")!
    let k1 = try? Server.post(.key("C:abc", "1"), base: base)
    check(k1?.httpMethod == "POST" && k1?.url?.absoluteString == "http://127.0.0.1:3195/api/key" && k1?.value(forHTTPHeaderField: "Content-Type") == "application/json", "按鍵：POST /api/key、JSON")
    check(k1?.httpBody.map { String(decoding: $0, as: UTF8.self) } == #"{"k":"1","key":"C:abc"}"#, "按鍵內容")
    let s1 = try? Server.post(.send("C:abc", "好，照做"), base: base)
    check(s1?.url?.path == "/api/send" && s1?.httpBody.map { String(decoding: $0, as: UTF8.self) } == #"{"key":"C:abc","text":"好，照做"}"#, "回覆：POST /api/send")
    for bad in [IslandCommand.key("C:abc", "enter"), .key("C:abc", "kill"), .key("", "1"), .send("C:abc", "   "), .send("", "x")] {
        check((try? Server.post(bad, base: base)) == nil, "不准送的：\(bad)")
    }
    check((try? Server.post(.key("a", "1")))?.url?.port == 3100, "正式版預設送到 3100（這裡只建請求，不送）")
    check((try? Server.request("/api/screen?key=a", base: base))?.httpMethod == "GET", "讀畫面用 GET /api/screen")
    check(IslandClient.query("C:ab/c&d") == "C:ab%2Fc%26d", "對話代號放網址要編碼")

    // 假伺服器：真的送一次，看它收到什麼
    let msgs = ###"{"items":[{"r":"me","t":"幫我寫"},{"r":"ai","t":"## 好了\n**第一行**\n- 第二行\n\n第三行\n第四行\n第五行"}]}"###
    let shotJSON = String(decoding: try! JSONSerialization.data(withJSONObject: ["text": shot]), as: UTF8.self)
    guard let fake = try? FakeServer(handler: { hit in
        if hit.path.hasPrefix("/api/screen") { return (200, shotJSON) }
        if hit.path.hasPrefix("/api/msgs") { return (200, msgs) }
        if hit.method == "POST", hit.path == "/api/key" || hit.path == "/api/send" {
            let j = (try? JSONSerialization.jsonObject(with: hit.body) as? [String: String]) ?? [:]
            return j["key"] == "C:bad" ? (400, #"{"error":"不能按"}"#) : (200, #"{"ok":true}"#)
        }
        return (404, #"{"error":"not found"}"#)
    }), fake.port != 0 else { check(false, "假伺服器開不起來"); return }
    check(fake.port != 3100, "假伺服器不是 3100")
    let client = IslandClient(base: URL(string: "http://127.0.0.1:\(fake.port)/")!, session: URLSession(configuration: .ephemeral))
    let gotScreen = wait { await client.screen("C:abc") }
    check(gotScreen.flatMap(ApprovalPrompt.parse)?.allowKey == "1", "讀畫面：從假伺服器拿到權限詢問")
    check(wait { await client.reply("C:abc") } == "好了\n第一行\n第二行\n第三行", "讀回覆：最後一則 AI 回覆的前 4 行，去掉標題符號")
    check(wait { await client.command(.key("C:abc", "1")) } == nil, "按允許：成功")
    check(wait { await client.command(.key("C:abc", "esc")) } == nil, "按停止：成功")
    check(wait { await client.command(.send("C:abc", "收到")) } == nil, "送回覆：成功")
    check(wait { await client.command(.key("C:bad", "1")) } == "不能按", "伺服器拒絕：把原因帶回來")
    let posts = fake.hits.filter { $0.method == "POST" }
    check(posts.map(\.path) == ["/api/key", "/api/key", "/api/send", "/api/key"], "假伺服器收到的路徑")
    check(posts.map { String(decoding: $0.body, as: UTF8.self) } == [#"{"k":"1","key":"C:abc"}"#, #"{"k":"esc","key":"C:abc"}"#, #"{"key":"C:abc","text":"收到"}"#, #"{"k":"1","key":"C:bad"}"#], "假伺服器收到的按鍵和字")
    check(posts.allSatisfy { $0.headers["content-type"] == "application/json" && $0.headers["host"] == "127.0.0.1:\(fake.port)" }, "帶 JSON 標頭、Host 是本機（伺服器才認得是直連）")
    check(fake.hits.filter { $0.method == "GET" }.map { $0.path } == ["/api/screen?key=C:abc", "/api/msgs?key=C:abc"], "讀的時候只用 GET")
    fake.stop()
    let dead = IslandClient(base: URL(string: "http://127.0.0.1:\(fake.port)/")!, session: URLSession(configuration: .ephemeral))
    check(wait { await dead.command(.key("C:abc", "1")) } == "連不到 BridgeCLI 伺服器", "伺服器沒開：說連不到")

    // ── 6. 焦點歸還 ──
    var f = FocusKeeper()
    check(f.release(appActive: true) == .nothing, "沒拿過焦點：什麼都不做")
    f.take(frontmost: 501, me: 900)
    f.take(frontmost: 900, me: 900)
    check(f.holding && f.previous == 501, "點輸入框：記下原本在前面的 App（再點一次不蓋掉）")
    check(f.release(appActive: true) == .activate(501), "送出／收起時 BridgeCLI 跑到前面了：把前景還給原本的 App")
    check(f.release(appActive: true) == .nothing, "還過就不再還")
    f.take(frontmost: 501, me: 900)
    check(f.release(appActive: false) == .dropKey, "BridgeCLI 沒到前面：只放掉鍵盤，原本的 App 照樣在前面")
    f.take(frontmost: 900, me: 900)
    check(f.release(appActive: true) == .dropKey, "原本在前面的就是自己：不亂叫別的 App")
    let panelSrc = (try? String(contentsOfFile: "Sources/IslandPanel.swift", encoding: .utf8)) ?? ""
    let overlaySrc = (try? String(contentsOfFile: "Sources/Overlays.swift", encoding: .utf8)) ?? ""
    check(panelSrc.contains(".nonactivatingPanel") && panelSrc.contains("becomesKeyOnlyIfNeeded = true"), "膠囊不搶前景；點按鈕不拿鍵盤，只有輸入框拿")
    check(!panelSrc.contains("NSApp.activate") && !overlaySrc.contains("NSApp.activate"), "點膠囊不會把 BridgeCLI 叫到前面")
    check(overlaySrc.contains("focus.release(appActive: NSApp.isActive)") && overlaySrc.contains("NSRunningApplication(processIdentifier: pid)?.activate()"), "送出或收起後把焦點還回去")
    check(overlaySrc.contains("ApprovalGuard.key(allow:"), "按允許／拒絕前一定再比對畫面")
    check(panelSrc.contains("backgroundColor = .clear") && panelSrc.contains("isOpaque = false"), "膠囊外的透明地方點得穿")

    // ── 7. 滑過 0.3 秒展開、移開 0.1 秒收起；動畫 ──
    var h = HoverMachine()
    h.pointer(true, now: 10)
    check(h.deadline == 10.3 && !h.tick(now: 10.29) && !h.expanded, "滑過不到 0.3 秒：不展開")
    check(h.tick(now: 10.3) && h.expanded, "滑過約 0.3 秒：展開")
    h.pointer(false, now: 12)
    check(!h.tick(now: 12.05) && h.expanded && h.tick(now: 12.1) && !h.expanded, "移開約 0.1 秒：收起")
    h.pointer(true, now: 20); h.pointer(false, now: 20.2)
    check(!h.tick(now: 20.5) && !h.expanded, "只是滑過去（不到 0.3 秒就離開）：不展開")
    h.pointer(true, now: 30); _ = h.tick(now: 30.3); h.locked = true; h.pointer(false, now: 31)
    check(h.deadline == nil && !h.tick(now: 40) && h.expanded, "在打字：移開也不收")
    h.locked = false
    check(h.tick(now: 40) && !h.expanded, "打完：收起")
    h.pointer(true, now: 50); _ = h.tick(now: 50.3)
    check(h.tick(now: 51, allowed: false) && !h.expanded, "變成沒事：自己收起")
    let ex = IslandMotion.plan(expanding: true, reduceMotion: false), co = IslandMotion.plan(expanding: false, reduceMotion: false)
    check(ex.resize == 0.4 && ex.delay == 0.09 && co.resize == 0.45, "動畫：展開 0.4 秒、內容晚 90ms、收起 0.45 秒")
    check(IslandMotion.curve.allSatisfy { (0...1).contains($0) }, "曲線控制點都在 0～1：不回彈")
    let rm = IslandMotion.plan(expanding: true, reduceMotion: true)
    check(rm.resize == 0 && rm.delay == 0 && rm.fadeIn > 0, "減少動態效果：只淡入淡出")
    check(panelSrc.contains("IslandMotion.plan(expanding:") && overlaySrc.contains("accessibilityDisplayShouldReduceMotion"), "App 有照系統的「減少動態效果」")

    // ── 8. 第一段的別弄壞 ──
    let mbp2 = ScreenGeometry(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visible: CGRect(x: 0, y: 0, width: 1512, height: 950),
                              safeTop: 32, left: CGSize(width: 662.5, height: 32), right: CGSize(width: 662.5, height: 32))
    check(Island.screens([mbp2], prefs: IslandPrefs(), active: false).isEmpty, "沒事：膠囊消失")
    check(Island.screens([mbp2], prefs: IslandPrefs(show: true, idle: true, external: false), active: false) == [0], "開「沒事也顯示」：留著")
    check(Island.screens([mbp2], prefs: IslandPrefs(show: false, idle: true, external: true), active: true).isEmpty, "關掉「顯示」：不出現")
    check(overlaySrc.contains("Island.screens(all, prefs: prefs, active: board.mode != .idle)"), "App 用「有沒有事」決定顯示")
    let mainSrc = (try? String(contentsOfFile: "Sources/main.swift", encoding: .utf8)) ?? ""
    check(mainSrc.contains("notifications.deliver(events)") && mainSrc.contains("IslandBoard.build(inbox"), "系統通知照常、膠囊用清單算最急的一件")
}
