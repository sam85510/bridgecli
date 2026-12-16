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
    // 只拿掉主線符號和它後面的號碼，開頭本來就是數字的要留著。
    check(IslandName.short("2048 小遊戲") == "2048 小遊戲", "短名：開頭數字（2048）不吃掉")
    check(IslandName.short("12/25 Holiday video｜Editor") == "12/25 Holiday video", "短名：開頭日期不吃掉")
    check(IslandName.short("3 個方案 比較") == "3 個方案 比較" && IslandName.badge("3 個方案 比較") == "3個", "短名：開頭數字留著、頭像也照留")
    check(IslandName.short("△3 修膠囊") == "修膠囊" && IslandName.short("🔧12 改網頁｜Frontend") == "改網頁" && IslandName.short("● 等你") == "等你", "短名：主線符號＋號碼照樣拿掉")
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
    check(L.controls.map { $0.0 }.filter { $0 != .settings } == [.open(0), .deny, .allow] && L.box != nil && L.note == nil && L.input == nil, "展開等允許：在問什麼＋允許、拒絕、打開對話")
    check(L.width >= 380 && L.controls.allSatisfy { CGRect(x: 0, y: 0, width: L.width, height: L.height).contains($0.1) }, "按鈕都在展開範圍裡")
    check(L.controls.last?.1.maxX == L.width - Surface.pad, "允許在最右邊")
    sc.approvalLoaded = false
    check(Surface.layout(sc).controls.map { $0.0 }.filter { $0 != .settings } == [.open(0)] && Surface.layout(sc).note?.text.hasPrefix("讀取") == true, "還沒讀到畫面：只給打開對話")
    sc.approvalLoaded = true; sc.approval = nil
    check(Surface.layout(sc).controls.map { $0.0 }.filter { $0 != .settings } == [.open(0)] && Surface.layout(sc).note?.text.hasPrefix("讀不到") == true, "讀不到在問什麼：只給打開對話")
    var cut = prompt!; cut.truncated = true
    sc.approval = cut
    check(Surface.layout(sc).controls.map { $0.0 }.filter { $0 != .settings } == [.open(0)] && Surface.layout(sc).note?.text.contains("沒有完整") == true, "截斷時不給允許，只給打開對話")
    let pendScene = IslandScene(board: IslandBoard.build(list([], pending: #"[{"name":"p1","what":"新","ask":true,"at":3}]"#), replied: none, dismissed: none),
                                expanded: true, notch: 187, bar: 32, approval: prompt, approvalLoaded: true)
    check(Surface.layout(pendScene).controls.map { $0.0 }.filter { $0 != .settings } == [.open(0)], "不能從這裡打字的（新視窗）：不給允許")

    let qBoard = IslandBoard.build(list([row("q", "ask", 1)]), replied: none, dismissed: none)
    sc = IslandScene(board: qBoard, expanded: true, notch: 187, bar: 32, reply: "第一行\n第二行\n第三行\n第四行")
    L = Surface.layout(sc)
    check(L.input != nil && L.controls.map { $0.0 }.filter { $0 != .settings } == [.open(0)] && L.body.first?.lines.count == 4, "展開等你回：回覆前幾行＋輸入框＋打開對話")
    check(!L.input!.intersects(L.controls[0].1) && L.input!.maxX < L.controls[0].1.minX, "輸入框和按鈕不重疊")
    sc.reply = (1...9).map { "第 \($0) 行" }.joined(separator: "\n")
    check(Surface.layout(sc).body.first?.lines.count == ReplyText.maxLines, "回覆太長：最多 4 行")
    let rBoard = IslandBoard.build(list([row("r", "idle", 1)]), replied: ["r"], dismissed: none)
    check(Surface.layout(IslandScene(board: rBoard, expanded: true, notch: 187, bar: 32, reply: "好了")).input != nil, "展開回覆了：也能直接回")
    let roBoard = IslandBoard.build(list([row("q", "ask", 1, type: false)]), replied: none, dismissed: none)
    check(Surface.layout(IslandScene(board: roBoard, expanded: true, notch: 187, bar: 32)).input == nil, "不能打字的對話：沒有輸入框")
    let fBoard = IslandBoard.build(list([row("f", "idle", 300)], notes: errNote), replied: none, dismissed: none)
    L = Surface.layout(IslandScene(board: fBoard, expanded: true, notch: 187, bar: 32))
    check(L.controls.map { $0.0 }.filter { $0 != .settings } == [.open(0), .dismiss] && !(L.body.first?.lines.isEmpty ?? true), "展開出錯：錯誤那句＋打開對話、知道了")
    let wBoard = IslandBoard.build(list([row("w1", "busy", 1), row("w2", "busy", 4, type: false), row("w3", "busy", 3), row("w4", "busy", 2)]), replied: none, dismissed: none)
    L = Surface.layout(IslandScene(board: wBoard, expanded: true, notch: 187, bar: 32))
    check(L.rows.count == 3 && L.controls.map { $0.0 }.filter { $0 != .settings } == [.row(0), .row(1), .stop(1), .row(2), .stop(2)] && L.footer != nil, "展開在跑：最多 3 列，能打字的才有停止，還有 N 件")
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
    // 第一項不是單純的 Yes（會變成以後都不問），不給「允許」。
    let plan = ApprovalPrompt.parse(screen(["   計畫內容"], question: " Would you like to proceed?", options: [" ❯ 1. Yes, and auto-accept edits", "   2. Yes, and manually approve edits", "   3. No, keep planning"]))
    check(plan != nil && plan?.truncated == false && plan?.allowKey == nil, "計畫畫面：第一項是「Yes, and auto-accept edits」，不給允許")
    check(plan?.blockedChoice == "Yes, and auto-accept edits", "計畫畫面：膠囊寫出第一項是什麼")
    check(ApprovalGuard.key(allow: false, shown: plan, now: plan) == nil, "計畫畫面：拒絕也不從膠囊送")
    check(ApprovalPrompt.parse(screen(["   echo hi"], options: [" ❯ 1. Yes, and bypass permissions", "   2. No"]))?.allowKey == nil, "第一項是「Yes, and bypass permissions」：不給允許")
    check(ApprovalPrompt.parse(screen(["   echo hi"], options: [" ❯ 1. Yes, and don't ask again this session", "   2. No"]))?.allowKey == nil, "第一項是「以後不再問」：不給允許")
    check(ApprovalPrompt.parse(screen(["   echo hi"], options: [" ❯ 1. Yes, always", "   2. No"]))?.allowKey == nil, "第一項是「Yes, always」：不給允許")
    check(ApprovalPrompt.parse(screen(["   echo hi"], options: [" ❯ 1. Allow all edits during this session", "   2. No"]))?.allowKey == nil, "第一項是「這段都允許」：不給允許")
    check(ApprovalPrompt.parse(screen(["   echo hi"]))?.blockedChoice == nil, "單純 Yes：不用另外寫")
    // Codex 的選單
    let codex = ApprovalPrompt.parse(screen(["   $ rm -rf build"], question: " Would you like to run the following command?", options: [" › 1. Yes, proceed (y)", "   2. Yes, and don't ask again for this command (a)", "   3. No, and tell Codex what to do differently (esc)"]))
    check(codex?.allowKey == "1" && codex?.denyKey == "3", "Codex：「Yes, proceed」是只這一次，給允許")
    check(ApprovalPrompt.parse(screen(["   $ rm -rf build"], question: " Would you like to run the following command?", options: [" › 1. Yes, and don't ask again for this command (a)", "   2. No (esc)"]))?.allowKey == nil, "Codex：第一項是「以後不再問」，不給允許")
    // Gemini 的選單（選到的那項前面是 ●）
    let gemini = ApprovalPrompt.parse(screen(["   rm -rf build"], question: " Allow execution of: 'rm'?", options: [" ● 1. Yes, allow once", "   2. Yes, allow always", "   3. No, suggest changes (esc)"]))
    check(gemini?.options.map(\.digit) == ["1", "2", "3"] && gemini?.allowKey == "1" && gemini?.denyKey == "3", "Gemini：抓得到 ● 那項，「allow once」給允許")
    check(ApprovalPrompt.parse(screen(["   rm -rf build"], question: " Allow execution of: 'rm'?", options: [" ● 1. Allow once", "   2. Allow for this session", "   3. No"]))?.allowKey == "1", "Gemini 舊版：「Allow once」給允許")
    check(ApprovalPrompt.parse(screen(["   rm -rf build"], question: " Allow execution of: 'rm'?", options: [" ● 1. Yes, allow always", "   2. No (esc)"]))?.allowKey == nil, "Gemini：第一項是「allow always」，不給允許")
    // 膠囊畫面：第一項不是單純 Yes 時只有「打開對話」，還把那一項寫出來
    let planBoard = IslandBoard.build(list([row("p", "wait", 1)]), replied: none, dismissed: none)
    var planScene = IslandScene(board: planBoard, expanded: true, notch: 187, bar: 32)
    planScene.approval = plan; planScene.approvalLoaded = true
    let planLayout = Surface.layout(planScene)
    check(planLayout.controls.map { $0.0 }.filter { $0 != .settings } == [IslandControl.open(0)], "計畫畫面：膠囊只給「打開對話」")
    check(planLayout.note?.1.contains("Yes, and auto-accept edits") == true, "計畫畫面：膠囊寫出第一項的字")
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
    // ── 膠囊左右切換，一次看一個 ──
    var c = IslandBoard.build(five, replied: ["r"], dismissed: none)
    check(c.queue.map { $0.key ?? "" } == ["a", "q", "f", "r"], "切換：在跑以外照急的排（等允許→等你→出錯→回覆了）")
    check(c.primary?.key == "a" && c.index == 0 && c.position == "1/4", "切換：一開始看最急的，顯示 1/4")
    let toQ = c.step(1)
    var fc = c.focused(on: toQ)
    check(fc.primary?.key == "q" && fc.mode == .question && fc.position == "2/4" && fc.items.count == 1, "切換：往右切到第 2 個，模式跟著那一個")
    check(c.focused(on: c.step(-1)).primary?.key == "r", "切換：最前面再往左，接到最後一個")
    fc = c.focused(on: fc.step(2))
    check(fc.primary?.key == "r", "切換：往右切兩個")
    check(c.focused(on: .chat("不存在")) == c, "切換：切到的不在了，回到最急的")
    let one = IslandBoard.build(list([row("q", "ask", 1)]), replied: none, dismissed: none)
    check(!one.canStep && one.step(1) == nil && one.position == nil, "切換：只有一個不能切、不顯示 1/1")
    let runs = IslandBoard.build(w4, replied: none, dismissed: none)
    check(runs.queue.isEmpty && !runs.canStep, "切換：全部都在跑，照舊列三個，不切")
    c = IslandBoard.build(list([row("w", "busy", 9), row("q1", "ask", 1), row("q2", "ask", 5)]), replied: none, dismissed: none)
    check(c.queue.map { $0.key ?? "" } == ["q2", "q1"], "切換：在跑的不排進去；同一級新的在前")
    // 膠囊和展開
    let scC = IslandScene(board: IslandBoard.build(five, replied: ["r"], dismissed: none), notch: 187, bar: 32)
    check(Surface.more(scC.board) == "1/4", "切換：右耳寫 1/4，不再寫 +N")
    var exC = scC; exC.expanded = true
    let ctl = Surface.layout(exC).controls.map { $0.0 }
    check(ctl.contains(IslandControl.prev) && ctl.contains(IslandControl.next), "切換：展開後標題列有 ‹ ›")
    // 切到名字長短、狀態不同的每一個，‹ › 的位置和面板寬都要一樣。
    let mixed = IslandBoard.build(list([row("a", "wait", 9, title: "🔧1 短｜J"),
        row("b", "ask", 8, title: "🔧2 一個非常非常非常非常非常長的對話名稱寫不完會被截短｜Claude"),
        row("c", "ask", 7, title: "🔧3 中等長度的名字｜Atlas"),
        row("d", "idle", 6, title: "🔧4 錯｜Leo", err: "quota", last: "額度用完")]), replied: none, dismissed: none)
    func arrows(_ b: IslandBoard, _ expanded: Bool, notch: CGFloat) -> [CGRect] {
        let sc = IslandScene(board: b, expanded: expanded, notch: notch, bar: 32)
        let L = Surface.layout(sc)
        let screen = ScreenGeometry(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visible: CGRect(x: 0, y: 0, width: 1512, height: 950), safeTop: notch > 0 ? 32 : 0, left: notch > 0 ? CGSize(width: 662, height: 32) : nil, right: notch > 0 ? CGSize(width: 662, height: 32) : nil)
        let f = Island.frame(on: screen, size: CGSize(width: L.width, height: L.height))
        return [CGRect(x: f.minX, y: 0, width: L.width, height: 0)] + L.controls.filter { $0.0 == IslandControl.prev || $0.0 == IslandControl.next }.map { $0.1.offsetBy(dx: f.minX, dy: 0) }
    }
    for notch: CGFloat in [187, 0] {
        var seenRects: [[CGRect]] = []
        var seenCompact: [CGFloat] = []
        var cur: Avatar.Destination? = nil
        for _ in 0..<mixed.queue.count {
            let b = mixed.focused(on: cur)
            seenRects.append(arrows(b, true, notch: notch))
            seenCompact.append(Surface.compactWidth(IslandScene(board: b, notch: notch, bar: 32)))
            cur = b.step(1)
        }
        check(seenRects.count == 4 && Set(seenRects.map { "\($0)" }).count == 1 && seenRects[0].count == 3,
              "切換：名字長短、狀態不同的 4 個，展開後 ‹ › 位置和面板位置都一樣（\(notch > 0 ? "有瀏海" : "沒瀏海")）")
        check(Set(seenCompact).count == 1, "切換：收合的膠囊寬度也不變（\(notch > 0 ? "有瀏海" : "沒瀏海")）")
    }
    let exOne = IslandScene(board: one, expanded: true, notch: 187, bar: 32)
    check(!Surface.layout(exOne).controls.map { $0.0 }.contains(IslandControl.prev), "切換：只有一個時不出箭頭")
    let exRun = IslandScene(board: runs, expanded: true, notch: 187, bar: 32)
    check(!Surface.layout(exRun).controls.map { $0.0 }.contains(IslandControl.next), "切換：在跑那種不出箭頭")
    // 觸控板左右滑、滾輪
    var sw = SwipeStepper()
    check(sw.feed(dx: -10, dy: 0, precise: true, ended: false, now: 0) == 0, "滑動：還沒滑夠不切")
    check(sw.feed(dx: -20, dy: 0, precise: true, ended: false, now: 0.01) == 1, "滑動：往左滑夠了切下一個")
    check(sw.feed(dx: -80, dy: 0, precise: true, ended: false, now: 0.02) == 0, "滑動：同一次手勢只切一次")
    _ = sw.feed(dx: 0, dy: 0, precise: true, ended: true, now: 0.03)
    check(sw.feed(dx: 30, dy: 0, precise: true, ended: false, now: 0.1) == -1, "滑動：手指放開再往右滑，切前一個")
    var wheel = SwipeStepper()
    check(wheel.feed(dx: 0, dy: -1, precise: false, ended: false, now: 1) == 1 && wheel.feed(dx: 0, dy: -1, precise: false, ended: false, now: 1.1) == 0
          && wheel.feed(dx: 0, dy: 1, precise: false, ended: false, now: 1.5) == -1, "滾輪：一格切一個，太快的不算")
    let ovSrc2 = (try? String(contentsOfFile: "Sources/Overlays.swift", encoding: .utf8)) ?? ""
    check(ovSrc2.contains("guard !editing, delta != 0"), "切換：打字時不切（免得回覆送錯對話）")
    // ── 讓位：膠囊收起時不蓋選單列右邊別的 App 的圖示 ──
    let mbpR = ScreenGeometry(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visible: CGRect(x: 0, y: 0, width: 1512, height: 950),
                              safeTop: 32, left: CGSize(width: 662.5, height: 32), right: CGSize(width: 662.5, height: 32))
    let extR = ScreenGeometry(frame: CGRect(x: 1512, y: -200, width: 2560, height: 1440), visible: CGRect(x: 1512, y: -200, width: 2560, height: 1415))
    // 視窗清單（CG 座標，主螢幕左上原點）：自己的膠囊、選單列本身（layer 24）、大視窗都不算圖示。
    let wins = [MenuBarRoom.Window(number: 1, layer: 25, bounds: CGRect(x: 1000, y: 0, width: 30, height: 32)),
                MenuBarRoom.Window(number: 2, layer: 25, bounds: CGRect(x: 620, y: 0, width: 280, height: 32)),   // 自己的膠囊
                MenuBarRoom.Window(number: 3, layer: 24, bounds: CGRect(x: 0, y: 0, width: 1512, height: 32)),    // 選單列
                MenuBarRoom.Window(number: 4, layer: 25, bounds: CGRect(x: 100, y: 100, width: 300, height: 200)), // 不是圖示
                MenuBarRoom.Window(number: 5, layer: 0, bounds: CGRect(x: 1100, y: 0, width: 30, height: 32))]
    let got = MenuBarRoom.icons(wins, skip: [2], primaryHeight: 982)
    check(got == [CGRect(x: 1000, y: 950, width: 30, height: 32)], "讓位：只挑 layer 25 的小圖示、排除自己的膠囊，換成螢幕座標")
    check(MenuBarRoom.room(on: mbpR, icons: got) == MenuBarRoom.Room(left: 662, right: 144), "讓位：瀏海右邊到最近的圖示留 6pt")
    let hidden = CGRect(x: 700, y: 950, width: 30, height: 32)    // 系統藏到瀏海後面的
    let lower = CGRect(x: 900, y: 600, width: 30, height: 32)     // 不在選單列那一條
    check(MenuBarRoom.room(on: mbpR, icons: [hidden, lower]).right == 662, "讓位：瀏海後面藏起來的、不在選單列的圖示不算")
    check(Surface.fit(IslandScene(board: one, notch: 187, bar: 32)).style == .full, "讓位：不知道圖示在哪（預覽、舊路）時照舊")

    func pillFrame(_ b: IslandBoard, _ g: ScreenGeometry, icons: [CGRect]) -> (CGRect, IslandFit) {
        var sc = IslandScene(board: b, notch: g.anchor.width, bar: g.bar)
        sc.room = MenuBarRoom.room(on: g, icons: icons)
        let fit = Surface.fit(sc)
        return (Island.frame(on: g, size: Surface.island(sc).size, shift: fit.shift), fit)
    }
    let boards: [(String, IslandBoard)] = [("一件", one), ("可切換", mixed), ("在跑", runs)]
    for (gname, g) in [("有瀏海", mbpR), ("沒瀏海", extR)] {
        let a = g.anchor
        for (bname, b) in boards {
            var overlap = 0, uncovered = 0, styles: [IslandFit.Style] = []
            // 最近的圖示從瀏海右邊 0pt 一路挪到 600pt 外
            for d in stride(from: CGFloat(0), through: 600, by: 5) {
                let icon = CGRect(x: a.maxX + d, y: g.frame.maxY - g.bar, width: 28, height: g.bar)
                let more = CGRect(x: icon.maxX + 4, y: icon.minY, width: 40, height: g.bar)
                let (f, fit) = pillFrame(b, g, icons: [icon, more])
                if f.intersects(icon) || f.intersects(more) { overlap += 1 }
                if g.notch != nil && (f.minX > a.minX + 0.5 || f.maxX < a.maxX - 0.5) { uncovered += 1 }
                if styles.last != fit.style { styles.append(fit.style) }
            }
            check(overlap == 0, "讓位：圖示在 0～600pt 各種位置，收合的膠囊都不重疊（\(gname)、\(bname)）")
            check(uncovered == 0, "讓位：膠囊一定蓋住整個瀏海（\(gname)、\(bname)）")
            check(styles.first == .tuck && styles.last == .full, "讓位：越擠越窄（只長左邊→收窄→照舊），\(gname)、\(bname) 實際 \(styles)")
        }
    }
    // 收窄：只留記號＋顏色點＋件數；只長左邊時外框右緣就是瀏海右緣。
    let tight = CGRect(x: mbpR.notch!.maxX + 10, y: 950, width: 28, height: 32)
    let (ft, fitT) = pillFrame(mixed, mbpR, icons: [tight])
    check(fitT.style == .tuck && ft.maxX == mbpR.notch!.maxX && fitT.right == 0, "讓位：右邊只剩 10pt → 只長在左邊，右緣貼著瀏海")
    let mid = CGRect(x: mbpR.notch!.maxX + 50, y: 950, width: 28, height: 32)
    let (fm, fitM) = pillFrame(mixed, mbpR, icons: [mid])
    check(fitM.style == .slim && fm.midX == mbpR.notch!.midX && fm.width < Surface.compactWidth(IslandScene(board: mixed, notch: 187, bar: 32)), "讓位：右邊剩 50pt → 收窄、還是以瀏海為中心")
    // 箭頭位置固定照舊：同一個空間下，切到名字長短不同的每一個，收合寬度都一樣（用能用的最寬算）。
    for d: CGFloat in [50, 110, 150, 400] {
        var widths = Set<CGFloat>(), cur: Avatar.Destination? = nil
        for _ in 0..<mixed.queue.count {
            let b = mixed.focused(on: cur)
            widths.insert(pillFrame(b, mbpR, icons: [CGRect(x: mbpR.notch!.maxX + d, y: 950, width: 28, height: 32)]).0.width)
            cur = b.step(1)
        }
        check(widths.count == 1, "讓位：右邊剩 \(Int(d))pt 時左右切換，收合寬度不變")
    }
    // 名字截短那一段：寬度剛好用到能用的最寬。
    let roomy = CGRect(x: mbpR.notch!.maxX + 110, y: 950, width: 28, height: 32)
    let (fr, fitR) = pillFrame(mixed, mbpR, icons: [roomy])
    check(fitR.style == .full && fr.maxX <= roomy.minX - MenuBarRoom.gap && fr.maxX >= roomy.minX - MenuBarRoom.gap - 1, "讓位：放得下標籤但放不下全名 → 名字截短、用到能用的最寬")
    // 展開（滑過去）照舊以瀏海為中心，可以蓋過選單列，移開就收回。
    var exR = IslandScene(board: mixed, expanded: true, notch: 187, bar: 32); exR.room = MenuBarRoom.Room(left: 600, right: 10)
    check(Island.frame(on: mbpR, size: Surface.island(exR).size).midX == mbpR.notch!.midX && Surface.layout(exR).width == Surface.expandedWidth, "讓位：展開照舊置中、寬 380")
    let ovSrc3 = (try? String(contentsOfFile: "Sources/Overlays.swift", encoding: .utf8)) ?? ""
    check(ovSrc3.contains("CGWindowListCopyWindowInfo") && ovSrc3.contains("s.room = MenuBarRoom.room"), "讓位：App 真的讀選單列圖示並交給膠囊排版")
    // ── 設定入口：膠囊展開後標題列一顆小齒輪 ──
    for (name, sc) in [("等允許", IslandScene(board: IslandBoard.build(five, replied: ["r"], dismissed: none), expanded: true, notch: 187, bar: 32)),
                       ("一件", IslandScene(board: one, expanded: true, notch: 187, bar: 32)),
                       ("在跑", IslandScene(board: runs, expanded: true, notch: 187, bar: 32))] {
        let L = Surface.layout(sc)
        let gear = L.controls.first { $0.0 == .settings }?.1
        let others = L.controls.filter { $0.0 != .settings && !{ if case .row = $0.0 { return true }; return false }($0) }.map(\.1)
        check(gear != nil && gear!.maxX <= L.width - Surface.pad && gear!.minY >= sc.bar && gear!.maxY <= L.header + 42,
              "設定入口：展開後標題列有小齒輪（\(name)）")
        check(gear.map { g in others.allSatisfy { !$0.intersects(g) } } ?? false, "設定入口：齒輪不跟其他按鈕（‹ ›）重疊（\(name)）")
    }
    check(Surface.layout(IslandScene(board: one, notch: 187, bar: 32)).controls.isEmpty, "設定入口：收合時沒有齒輪（不多佔寬）")
    let ovSrc4 = (try? String(contentsOfFile: "Sources/Overlays.swift", encoding: .utf8)) ?? ""
    let mainSrc2 = (try? String(contentsOfFile: "Sources/main.swift", encoding: .utf8)) ?? ""
    let setSrc = (try? String(contentsOfFile: "Sources/Settings.swift", encoding: .utf8)) ?? ""
    check(ovSrc4.contains("case .settings:") && ovSrc4.contains("openSettings?()"), "設定入口：膠囊齒輪接到打開設定")
    check(mainSrc2.contains("func applicationDockMenu") && mainSrc2.contains("SettingsEntry.dockMenu"), "設定入口：Dock 圖示右鍵有「設定…」")
    check(setSrc.contains("NSApp.activate(ignoringOtherApps: true)") && setSrc.contains("makeKeyAndOrderFront"), "設定入口：打開設定會帶到最前面")

}
