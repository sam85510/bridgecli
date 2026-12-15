import Foundation
import JavaScriptCore

var total = 0
var failures = 0
func check(_ condition: Bool, _ label: String) {
    total += 1
    if !condition { print("失敗 \(label)"); failures += 1 }
}
func read(_ json: String) throws -> Inbox {
    try JSONDecoder().decode(Inbox.self, from: Data(json.utf8))
}
let data = try Data(contentsOf: URL(fileURLWithPath: "Tests/fixture.json"))
let payload = try JSONSerialization.jsonObject(with: data) as! [String: Any]
let sample = try JSONDecoder().decode(Inbox.self, from: JSONSerialization.data(withJSONObject: payload["/api/list"]!))
let result = sample.summary
check(result.count == 3, "待回 2 加 pending.ask 1")
check(result.avatars.count == 6, "最多六個")
check(result.avatars.map(\.initials) == ["Je", "At", "新", "Ge", "Ci", "Vi"], "縮寫與排序")
check(result.avatars.first?.destination == .chat("T:0"), "排序第一個")
check(result.avatars[2].destination == .pending("p1"), "尚在等候的任務")
check(result.avatars.prefix(3).allSatisfy(\.waiting), "等待優先")
let empty = try read(#"{"list":[]}"#).summary
check(empty.count == 0 && empty.avatars.isEmpty, "空清單")
let completed = try read(#"{"list":[{"key":"a","status":"busy"},{"key":"b","status":"closing"},{"key":"c","status":"sleep"}],"pending":[{"name":"a","state":"好了"},{"name":"b","ask":false}]}"#).summary
check(completed.count == 0 && completed.avatars.count == 2, "非待回與關閉中")
let rows = (1...22).map { #"{"key":"\#($0)","status":"ask","mtime":\#($0)}"# }.joined(separator: ",")
let many = try read("{\"list\":[" + rows + "]}").summary
check(many.count == 22 && many.avatars.count == 6 && many.avatars.first?.destination == .chat("22"), "總數不被六個頭像截斷")
check((try? read("{}")) == nil, "漏清單不誤判零")
let real = try JSONDecoder().decode(Inbox.self, from: Data(contentsOf: URL(fileURLWithPath: "Tests/清單樣本_api_list.json")))
check(real.list.count == 18 && real.notes.count == 51 && real.summary.count == 4, "樣本 18 個對話、51 筆通知、4 個待回")
check(real.summary.avatars.prefix(4).allSatisfy(\.waiting), "樣本資料待回優先")
let mixed = try read(#"{"list":[null,false,{"key":7,"title":null,"mtime":"42","last":{},"status":"ask","other":[]},{"key":null},{"key":"x","title":"工作｜小美","status":null}],"pending":[{"name":"p","what":false,"at":null,"ask":"true"},null],"notes":null,"now":[]}"#)
check(mixed.summary.count == 2 && mixed.summary.avatars.first?.time == 42 && mixed.entries.count == 3, "容忍 null、混合型別、數字代號")
check(mixed.entries[1].initials == "小" && sample.entries.first?.initials == "Je", "人名縮寫")
check((try? read(#"{"list":null}"#)) == nil, "壞清單不重設基準")
func state(_ status: String, notes: String = "[]") -> Inbox {
    try! read(#"{"list":[{"key":"a","title":"校對｜Rita","status":"\#(status)","last":"等你\n確認"}],"notes":\#(notes)}"#)
}
var tracker = EventTracker()
let err = #"[{"id":"e1","k":"err","key":"a","text":"錯誤"}]"#
check(tracker.update(state("ask", notes: err)).isEmpty, "第一輪忽略待回和歷史錯誤")
check(tracker.update(state("busy")).isEmpty, "開始工作")
let done = tracker.update(state("idle", notes: err))
check(done.count == 1 && done.first?.kind == .done && done.first?.message == "等你 確認", "在做轉停，舊錯誤不重播")
check(tracker.update(state("idle")).isEmpty, "完成不重複")
for status in ["ask","wait"] {
    _ = tracker.update(state("busy"))
    let waiting = tracker.update(state(status, notes: #"[{"k":"done","key":"a"}]"#))
    check(waiting.map(\.kind) == [.wait], "在做轉 " + status)
    check(tracker.update(state("wait")).isEmpty, "同一待回不重複")
}
_ = tracker.update(state("busy"))
let failedState = state("idle", notes: #"[{"k":"err","id":2,"key":"a","at":"54"}]"#)
check(tracker.update(failedState).map(\.kind) == [.err], "出錯取代完成")
check(tracker.update(failedState).isEmpty, "錯誤不重複")
check(tracker.update(state("idle", notes: #"[{"k":"err","id":3,"key":"a"}]"#)).map(\.kind) == [.err], "新錯誤獨立通知")
_ = tracker.update(state("busy"))
check(tracker.update(state("closing")).isEmpty, "關閉不報完成")
_ = tracker.update(state("busy"))
check(tracker.update(state("done")).map(\.kind) == [.done], "明確 done")
check(tracker.update(sample).filter { $0.kind == .wait }.count == 3 && tracker.update(sample).isEmpty, "新增待允許任務與對話只發一次")
for screen in [CGRect(x: 0, y: 71, width: 1440, height: 800), CGRect(x: -1600, y: -45, width: 1600, height: 998),
               CGRect(x: 77, y: 0, width: 1024, height: 768), CGRect(x: 30, y: 16, width: 375, height: 560)] {
    for (proposed, expected) in [(420,420), (0,340), (800,800), (4000,4000)] {
        for folded in [true,false] {
            let frame = Placement.frame(in: screen, width: CGFloat(proposed), collapsed: folded)
            check(frame.maxX == screen.maxX && frame.minY == screen.minY && frame.height == screen.height &&
                  frame.width == min(screen.width, CGFloat(folded ? 56 : expected)), "面板位置 \(screen) \(proposed) \(folded)")
        }
    }
}
check(Server.parse(" 127.0.0.1:3100 ") == Server.local, "預設網址")
check(Server.parse("https://example.test")?.absoluteString == "https://example.test/", "加密網址")
for bad in ["","file:///bin","javascript:alert(1)","http://u:p@localhost","http://127.0.0.1:99999","https://abc/path","http://127.0.0.1/?q=secret"] {
    check(Server.parse(bad) == nil, "拒絕網址 \(bad)")
}
check(Server.sameOrigin(Server.local.appendingPathComponent("api/list"),Server.local), "同來源")
check(!Server.sameOrigin(URL(string:"http://127.0.0.1:3101/"),Server.local), "不同埠")
check(!Server.sameOrigin(URL(string:"https://127.0.0.1:3100/"),Server.local), "不同協定")

// 載入原站的兩個開啟函式，隔離 DOM 和網路，確認同一個頭像代號進到 CUR 或 PENDNAME。
let bundledPage = "build/BridgeCLI.app/Contents/Resources/index.html"
let html = try String(contentsOfFile: FileManager.default.fileExists(atPath:bundledPage) ? bundledPage : "../public/index.html", encoding: .utf8)
func fragment(_ start: String, _ end: String) -> String {
    let a = html.range(of: start)!.lowerBound
    let b = html.range(of: end, range: a..<html.endIndex)!.lowerBound
    return String(html[a..<b])
}
let context = JSContext()!
context.exceptionHandler = { _, ex in print("JS錯誤", ex?.toString() ?? ""); failures += 1 }
context.setObject(payload["/api/list"], forKeyedSubscript: "sample" as NSString)
context.evaluateScript("""
    var LIST = sample.list, location = { hash:'' }, history={pushState(){}}, app={classList:{add(){}}},
        CUR = null, PENDNAME='', pendTimer=null, msgTimer=null, DOM = {classList:{contains(){return false}}};
    function noop(){}
    function $(){return DOM}
    var clearInterval=noop, setInterval=noop, renderList=noop, refresh=noop, sh=noop, pendShow=noop,
        STTOK=noop, slashOff=noop, setView=noop, mdlClose=noop, lnkClose=noop, pinClose=noop, msgPopOff=noop,
        notesReadKey=noop, draftLoad=noop, head=noop, loadMsgs=noop, micStop=noop, draftSave=noop,
        chainLoad=noop, sttWarm=noop, micOn=noop, FOLDED=[], SWJOB=null, MODEL={}, LASTMODE='';
    """ + fragment("function openChat(key", "function closeChat()") +
          fragment("function pendOpen(name)", "$('#pendSheet').addEventListener"))
let req = try Server.request("/api/list")
check(req.httpMethod == "GET" && req.url?.absoluteString == "http://127.0.0.1:3100/api/list" && req.httpBody == nil, "原生清單 GET 的完整網址")
for path in ["/api/msgs?key=a%3Ab","/api/pend/screen?name=a"] {
    check((try? Server.request(path))?.httpMethod == "GET","本機唯讀路徑 " + path)
}
for path in ["/api/send", "/api/list#x", "//other.invalid/api/list", "http://127.0.0.1:3101/api/list","/api/tty"] {
    check((try? Server.request(path)) == nil,"禁止其他路徑 " + path)
}
context.evaluateScript("""
    var window = this, calls = [], responseText, denied, webkit = {messageHandlers:{readLocal:{
        postMessage:async path => {calls.push(path);return JSON.stringify(sample)}
    }}};
    function Response(data, options) { this.data=data; this.status=options.status||200 }
    \(Inbox.readOnlyScript)
    fetch('/api/list').then(r=>responseText=r.data);
    fetch('/api/send',{method:'POST',body:'x'}).then(r=>denied=r.status);
    """)
check(context.evaluateScript("calls.length === 1 && calls[0] === '/api/list' && denied === 403")?.toBool() == true,"離線模擬阻擋寫入，未送網路")
let fetched = try read(context.evaluateScript("responseText")!.toString())
check(fetched.summary.count == 3 && fetched.summary.avatars == result.avatars, "網頁讀取後交給 Swift 解碼")
func click(_ d: Avatar.Destination) {
    context.setObject(d.argument, forKeyedSubscript: "id" as NSString)
    context.evaluateScript(d.script)
}
for avatar in result.avatars {
    let target = avatar.destination
    click(target)
    switch target {
    case .chat: check(context.evaluateScript("CUR?.key")?.toString() == target.argument, "開啟 \(target)")
    case .pending: check(context.evaluateScript("PENDNAME")?.toString() == target.argument, "等候 \(target)")
    }
}
check(context.evaluateScript("PENDNAME")?.toString() == "", "切換後關閉等候面板")
let special = "a:中 /#%');oops()"
click(.chat(special))
check(context.evaluateScript("decodeURIComponent(location.hash)")?.toString() == special, "清單未更新時用網址代號")
var clock = CardLifetime(now:10)
clock.tick(now:12,hovering:true)
clock.tick(now:42)
check(clock.remaining == 3, "滑過三十秒不倒數")
clock.tick(now:44,hovering:false)
clock.tick(now:46)
check(clock.remaining == 1, "移開只剩原來的時間")
clock.tick(now:47)
check(clock.remaining == 0, "累計五秒後消失")
let card = Surface.card(.init(kind:.wait,avatar:real.summary.avatars[0]))
let compact = Surface.capsule(4,[])
let expanded = Surface.capsule(4,Array(real.summary.avatars.prefix(3)))
check(card.size.width == 300 && compact.size.height == 28 && expanded.buttons(height:expanded.size.height).count == 3, "卡片及展開膠囊尺寸")
for width: CGFloat in [375,1024,1512,1600] {
    let screen = CGRect(x:0,y:0,width:width,height:800)
    let pill = CGRect(x:width/2-144,y:622,width:288,height:176)
    for collapsed in [false,true] {
        let frames = Placement.cardFrames(count:5,in:screen,top:800,collapsed:collapsed,pill:pill,size:card.size)
        check(frames.count == 3 && frames.allSatisfy { screen.contains($0) && !$0.intersects(pill) &&
            $0.maxX == width-(collapsed ? 64 : 8) } && frames[0].minY-frames[1].maxY == 8,"小卡堆疊避開細欄和膠囊 \(width) \(collapsed)")
    }
}
for avatar in real.summary.avatars + result.avatars {
    let decoded = Avatar.Destination(notificationInfo:avatar.destination.notificationInfo)
    check(decoded == avatar.destination,"點通知回到原對話或待允許項目")
}
check(Avatar.Destination(notificationInfo:[:]) == nil,"忽略缺少代號的通知")
let raw = try Data(contentsOf:URL(fileURLWithPath:"Tests/清單樣本_api_list.json"))
let repaired = Inbox.repairingSurrogates(raw)
let savedJSON = try JSONSerialization.jsonObject(with:repaired)
let repairedInbox = try JSONDecoder().decode(Inbox.self,from:repaired)
check(repairedInbox.notes[22].text.hasSuffix("[�") && repairedInbox.notes[22].text.count > 50, "保留第 23 筆截斷的文字")
check(repairedInbox.summary.avatars == real.summary.avatars, "修復後排序一致")
let tricky = Data(#"["\ud83d\ude00","\\ud83d","\ud83d","\uDE00","中😀"]"#.utf8)
let parsed = try JSONDecoder().decode([String].self,from:Inbox.repairingSurrogates(tricky))
check(parsed == ["😀",#"\ud83d"#,"�","�","中😀"],"成對的 Unicode 跳脫、字面反斜線和原字元都保留")
context.setObject(savedJSON,forKeyedSubscript:"sample" as NSString)
context.evaluateScript("fetch('/api/list').then(r=>{LIST=JSON.parse(r.data).list})")
for avatar in real.summary.avatars.prefix(3) {
    click(avatar.destination)
    check(context.evaluateScript("CUR?.key")?.toString() == avatar.destination.argument,"樣本清單前三筆開啟指定對話")
}
// 不吵：同一視窗 60 秒只跳一次小卡，最多 3 張，多的只進通知中心。
func ev(_ key: String, _ kind: SidebarEvent.Kind = .wait) -> SidebarEvent {
    .init(kind:kind,avatar:Avatar(destination:.chat(key),title:key,status:"ask",time:0))
}
var gate = CardGate()
check(gate.admit([ev("a")],now:100,visible:0).count == 1, "第一次跳小卡")
check(gate.admit([ev("a",.done)],now:130,visible:0).isEmpty, "同一視窗 30 秒內不再跳")
check(gate.admit([ev("a",.err)],now:159.9,visible:0).isEmpty, "同一視窗 59.9 秒內不再跳")
check(gate.admit([ev("a")],now:160,visible:0).count == 1, "滿 60 秒可以再跳")
check(gate.admit([ev("b"),ev("c"),ev("d"),ev("e"),ev("f")],now:200,visible:0).map(\.avatar.title) == ["b","c","d"], "一次最多 3 張")
check(gate.admit([ev("e"),ev("f")],now:201,visible:3).isEmpty, "已有 3 張時多的不跳")
check(gate.admit([ev("e"),ev("f")],now:202,visible:2).map(\.avatar.title) == ["e"], "只補到 3 張")
check(gate.admit([ev("f")],now:203,visible:0).map(\.avatar.title) == ["f"], "被擋下的不算跳過，不吃冷卻")
check(gate.admit([.init(kind:.wait,avatar:Avatar(destination:.pending("a"),title:"a",status:"wait",time:0))],now:204,visible:0).count == 1, "對話和待允許任務分開算")
var fresh = EventTracker()
check(fresh.update(sample).isEmpty && fresh.update(real).count > 0, "App 剛開第一輪不跳，之後的變化才跳")
let plist = try PropertyListSerialization.propertyList(from:Data(contentsOf:URL(fileURLWithPath:"Info.plist")),format:nil) as! [String:Any]
check((plist["NSMicrophoneUsageDescription"] as? String)?.isEmpty == false, "有麥克風用途說明，網頁語音可詢問權限")
// 主機版：主視窗、App 名稱、App 當主機。
check(plist["CFBundleName"] as? String == "BridgeCLI" && plist["CFBundleDisplayName"] as? String == "BridgeCLI", "App 名稱叫 BridgeCLI，不叫側邊欄")
check(plist["CFBundleIdentifier"] as? String == "io.github.sam85510.bridgecli", "公開版 App 代號")
check(plist["CFBundleExecutable"] as? String == "BridgeCLI", "執行檔名 BridgeCLI")
check(plist["LSUIElement"] == nil, "不是選單列配件，Dock 有圖示")
check(plist["CFBundleIconFile"] as? String == "icon" && FileManager.default.fileExists(atPath:"Resources/icon.icns"), "沿用原本的 icon.icns")
check(!((plist["NSMicrophoneUsageDescription"] as? String) ?? "").contains("側邊欄"), "麥克風說明不寫側邊欄")
check(MainWindowLayout.size == CGSize(width:1100,height:860), "主視窗預設 1100×860")
check(MainWindowLayout.minimum.width <= 480 && !MainWindowLayout.autosave.isEmpty, "主視窗可縮小、會記住大小位置")
let prodPlan = HostPlan.from([:], exists:{ $0 == "/opt/homebrew/bin/tmux" })
check(prodPlan.port == 3100 && prodPlan.socket == "bridgeweb" && prodPlan.session == "bridge", "正式：3100、tmux bridgeweb 的 bridge session")
check(prodPlan.sockets == ["bridgeweb"], "正式版只看自己的 bridgeweb")
check(prodPlan.cliSocket == "bridgecli" || FileManager.default.fileExists(atPath: prodPlan.directory + "/config.json"), "CLI 的 tmux 預設跟伺服器一樣叫 bridgecli")
check(HostPlan.cliSocket(directory:"/x", read:{ _ in Data(#"{"tmux":{"socketName":"mine_1"}}"#.utf8) }) == "mine_1", "照 config.json 的 tmux.socketName")
check(HostPlan.cliSocket(directory:"/x", read:{ _ in nil }) == "bridgecli" && HostPlan.cliSocket(directory:"/x", read:{ _ in Data(#"{"tmux":{"socketName":"a b;rm"}}"#.utf8) }) == "bridgecli", "沒設定檔或名字不合法：用 bridgecli")
check(HostPlan.from(["BRIDGE_HOST_LEGACY_SOCKETS":"old1,old2"]).sockets == ["bridgeweb","old1","old2"], "除錯版可加舊 socket")
check(prodPlan.command == "while true; do node server.mjs >> bridge.log 2>&1; sleep 3; done", "伺服器指令跟現在正式機一樣（掛了 3 秒後自己重開）")
check(prodPlan.directory == NSHomeDirectory() + "/bridgecli" || UserDefaults.standard.string(forKey:"serverDirectory") != nil, "測試程式沒有 Info.plist：預設 ~/bridgecli")
check(prodPlan.startArgs == ["-u","-L","bridgeweb","new-session","-d","-s","bridge","-c",prodPlan.directory,prodPlan.command], "開 tmux 的參數")
check(prodPlan.hasSessionArgs("bridgeweb") == ["-L","bridgeweb","has-session","-t","=bridge"], "has-session 用 =bridge 精確比對（不會把 bridge2、bridgecli-… 當成 bridge）")
check(prodPlan.tmux == "/opt/homebrew/bin/tmux", "用 Homebrew 的 tmux")
let testPlan = HostPlan.from(["BRIDGE_APP_PORT":"3199","BRIDGE_HOST_SOCKET":"bridgetcctest","BRIDGE_HOST_DIR":"/tmp/x","BRIDGE_HOST_COMMAND":"echo hi"], exists:{ _ in false })
check(testPlan.port == 3199 && testPlan.socket == "bridgetcctest" && testPlan.sockets == ["bridgetcctest"], "測試設定完全不碰 bridgeweb")
check(testPlan.directory == "/tmp/x" && testPlan.command == "echo hi", "測試可換資料夾和指令")
check(HostPlan.from(["BRIDGE_APP_PORT":"99999"]).port == 3100 && HostPlan.from(["BRIDGE_APP_PORT":"abc"]).port == 3100, "亂填 port 回到 3100")
check(HostPlan.from(["BRIDGE_HOST_SOCKET":""]).socket == "bridgeweb", "空白 socket 當沒填")
let env = HostPlan.environment(["PATH":"/usr/bin:/bin","BRIDGE_APP_PORT":"3199","BRIDGE_HOST_COMMAND":"x","BRIDGE_SIDEBAR_SNAPSHOT":"/tmp","BRIDGE_DEBUG":"1"], home:"/Users/u")
check(env["PATH"] == "/opt/homebrew/bin:/opt/homebrew/sbin:/Users/u/.local/bin:/usr/local/bin:/usr/bin:/bin", "補上 node、claude 的路徑")
check(env["BRIDGE_APP_PORT"] == nil && env["BRIDGE_HOST_COMMAND"] == nil && env["BRIDGE_SIDEBAR_SNAPSHOT"] == nil && env["BRIDGE_DEBUG"] == nil, "測試開關不傳給伺服器")
check(env["LANG"] == "en_US.UTF-8" && env["HOME"] == "/Users/u", "有語系和家目錄")
check(HostPlan.environment(["PATH":"/opt/homebrew/bin:/usr/bin"], home:"/h")["PATH"]!.components(separatedBy:"/opt/homebrew/bin").count == 2, "路徑不重複")
let denied = NSError(domain:NSCocoaErrorDomain, code:NSFileReadNoPermissionError, userInfo:[NSUnderlyingErrorKey:NSError(domain:NSPOSIXErrorDomain,code:Int(EPERM))])
let missing = NSError(domain:NSCocoaErrorDomain, code:NSFileReadNoSuchFileError)
check(DiskAccess.probe(home:"/h", list:{ _ in }) == .granted, "讀得到受保護資料夾＝已開")
check(DiskAccess.probe(home:"/h", list:{ _ in throw denied }) == .denied, "被系統擋＝沒開")
check(DiskAccess.probe(home:"/h", list:{ _ in throw missing }) == .unknown, "資料夾都不存在＝查不到，不亂說已開")
check(DiskAccess.probe(home:"/h", list:{ p in if p.hasSuffix("Safari") { throw missing } else { throw denied } }) == .denied, "Safari 不存在時改看別的受保護資料夾")
check(DiskAccess.denied.label == "沒開" && DiskAccess.granted.label == "已開", "顯示文字")
check(SystemPages.fullDisk.absoluteString == "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles", "按鈕打開系統設定的完整磁碟取用那頁")
let evil = ["BRIDGE_APP_PORT":"3199","BRIDGE_HOST_SOCKET":"x","BRIDGE_HOST_DIR":"/tmp","BRIDGE_HOST_COMMAND":"rm -rf ~"]
check(HostPlan.from(evil, debug:false) == HostPlan.from([:]), "正式模式不認測試環境變數（換不了指令、資料夾、socket、port）")
check(HostPlan.from(evil, debug:true).command == "rm -rf ~" && HostPlan.from(evil, debug:true).port == 3199, "除錯模式才認")
check(!DebugMode.compiled && !DebugMode.on(["BRIDGE_DEBUG":"1","BRIDGE_SIDEBAR_SNAPSHOT":"/tmp/x"]), "正式編譯完全不認 BRIDGE_DEBUG、自拍")
check(!DebugMode.on([:], compiled:true) && !DebugMode.on(["BRIDGE_DEBUG":"0"], compiled:true) && !DebugMode.on(["BRIDGE_SIDEBAR_SNAPSHOT":""], compiled:true), "測試版沒開除錯")
check(DebugMode.on(["BRIDGE_DEBUG":"1"], compiled:true) && DebugMode.on(["BRIDGE_SIDEBAR_SNAPSHOT":"/tmp/x"], compiled:true), "測試版 BRIDGE_DEBUG=1 或自拍才算除錯")
check(!DebugMode.on(["BRIDGE_DEBUG":"1"], compiled:false), "正式版給 BRIDGE_DEBUG=1 也不算")
var asked: [String] = []
check(HostDecision.decide(listening:true, sockets:["bridgeweb","oldhost"], hasSession:{ asked.append($0); return false }) == .already && asked.isEmpty, "3100 在聽：什麼都不查不動")
asked = []
check(HostDecision.decide(listening:false, sockets:["bridgeweb","oldhost"], hasSession:{ asked.append($0); return $0 == "oldhost" }) == .waiting("oldhost") && asked == ["bridgeweb","oldhost"], "舊 socket 有 bridge session：等它，不重開")
check(HostDecision.decide(listening:false, sockets:["bridgeweb","oldhost"], hasSession:{ $0 == "bridgeweb" }) == .waiting("bridgeweb"), "bridgeweb 有 session 在重啟中：等它")
check(HostDecision.decide(listening:false, sockets:["bridgeweb","oldhost"], hasSession:{ _ in false }) == .start, "都沒有才開")
var streak = FailureStreak()
check([false,false,true].map { _ in streak.record(ok:false) } == [false,false,true], "連續 3 次讀不到才叫主機")
check(!streak.record(ok:false) && !streak.record(ok:true) && !streak.record(ok:false) && !streak.record(ok:false), "中間讀到一次就重算")
check(streak.record(ok:false), "再滿 3 次又叫一次")
let agentPlist = try PropertyListSerialization.propertyList(from:Data(contentsOf:URL(fileURLWithPath:"LaunchAgent.plist")),format:nil) as! NSDictionary
check(agentPlist == HostAgent.plist(bundleID:"io.github.sam85510.bridgecli", executable:"BridgeCLI") as NSDictionary, "小幫手 plist 跟程式算的一致")
check(HostAgent.plistName("io.github.sam85510.bridgecli") == "io.github.sam85510.bridgecli.host.plist" && HostAgent.label("a") == "a.host", "小幫手名稱")
check((agentPlist["ProgramArguments"] as? [String]) == ["BridgeCLI","--host"] && agentPlist["BundleProgram"] as? String == "Contents/MacOS/BridgeCLI", "小幫手就是 BridgeCLI 主執行檔加 --host（權限算在同一個 bundle）")
check(agentPlist["KeepAlive"] as? Bool == true && agentPlist["RunAtLoad"] as? Bool == true, "小幫手開機就跑、掛了 launchd 會重開")
check(plist["LSMultipleInstancesProhibited"] as? Bool == true, "不准同時開兩個 BridgeCLI")
let ent = try PropertyListSerialization.propertyList(from:Data(contentsOf:URL(fileURLWithPath:"BridgeCLI.entitlements")),format:nil) as! [String:Any]
check(ent["com.apple.security.device.audio-input"] as? Bool == true, "強化執行環境下麥克風可用")
let buildScript = try String(contentsOfFile:"build.sh", encoding:.utf8)
check(buildScript.contains("--options runtime") && buildScript.contains("Apple Development") && buildScript.contains("identity=\"-\"") && buildScript.contains("BridgeCLIServerDirectory"), "build：強化執行環境；有 Apple Development 憑證用它，沒有改用 ad-hoc；寫入伺服器資料夾")
let bundle = "/Users/u/Applications/BridgeCLI.app"
check(Owner.label(bundle + "/Contents/MacOS/BridgeCLI", bundle:bundle) == "BridgeCLI（這個 App）", "負責程式是自己")
check(Owner.label("/Users/u/Applications/BridgeCLI.app.old/Contents/MacOS/BridgeCLI", bundle:bundle) == "BridgeCLI.app.old.app" || !Owner.isSelf("/Users/u/Applications/BridgeCLI.app.old/x", bundle:bundle), "名字開頭一樣的別的資料夾不算自己")
check(Owner.label("/Applications/Claude.app/Contents/MacOS/claude", bundle:bundle) == "Claude.app", "別的 App 顯示 App 名")
check(Owner.label("/opt/homebrew/Cellar/tmux/3.8/bin/tmux", bundle:bundle) == "沒有跟著任何 App（/opt/homebrew/Cellar/tmux/3.8/bin/tmux）", "不是 App 顯示完整路徑")
check(Owner.label(nil, bundle:bundle) == "查不到", "查不到")
let L = URL(string:"http://127.0.0.1:3100/")!
check(NavPolicy.newWindow(URL(string:"http://127.0.0.1:3100/file?p=a.png"), local:L) == .popup, "3100 的圖片、檔案：App 內小視窗")
check(NavPolicy.newWindow(URL(string:"blob:http://127.0.0.1:3100/uuid"), local:L) == .popup, "blob 也在 App 內開")
check(NavPolicy.newWindow(URL(string:"https://claude.ai/x"), local:L) == .external, "外部網址：預設瀏覽器")
check(NavPolicy.newWindow(URL(string:"http://localhost:3100/"), local:L) == .external && NavPolicy.newWindow(URL(string:"http://127.0.0.1:3101/"), local:L) == .external, "不同主機名或 port 不算同源")
check(NavPolicy.newWindow(URL(string:"file:///etc/passwd"), local:L) == .drop && NavPolicy.newWindow(nil, local:L) == .drop, "file:、沒有網址：不開")
check(NavPolicy.mainFrame(URL(string:"http://127.0.0.1:3100/#A:1"), local:L) == .allow && NavPolicy.mainFrame(URL(string:"about:blank"), local:L) == .allow, "主畫面留在 3100")
check(NavPolicy.mainFrame(URL(string:"https://example.com"), local:L) == .external && NavPolicy.mainFrame(URL(string:"file:///x"), local:L) == .drop, "主畫面不跳去別的網站")
let me = "/Users/u/Applications/BridgeCLI.app"
let mine = me + "/Contents/MacOS/BridgeCLI"
check(Ownership(server:mine, cli:mine).warning(bundle:me) == nil, "兩個都算自己：不警告")
check(Ownership(server:nil, cli:nil).warning(bundle:me) == nil, "都沒在跑：不警告")
check(Ownership(server:"/Applications/Claude.app/Contents/MacOS/claude", cli:mine).warning(bundle:me)?.contains("伺服器：Claude.app") == true, "伺服器算在 Claude：警告")
let lost = Ownership(server:nil, cli:"/opt/homebrew/Cellar/tmux/3.8/bin/tmux").warning(bundle:me) ?? ""
check(lost.contains("CLI 主機：沒有跟著任何 App") && lost.contains("重新接手"), "小幫手重開後 tmux 變成自己：警告要重新接手")
check(AgentOptOut.path(home:"/h", bundleID:"io.github.sam85510.bridgecli") == "/h/Library/Application Support/BridgeCLI/不要自動登記小幫手-io.github.sam85510.bridgecli", "退路記號位置（每個代號各一個，測試版不影響正式版）")
let build2 = try String(contentsOfFile:"build.sh", encoding:.utf8)
check(build2.contains("-D BRIDGE_DEBUG") && build2.contains("io.github.sam85510.bridgecli.debug"), "除錯版另外 build、另一個代號")
print("離線測試共 \(total) 項，\(total-failures) 項通過，\(failures) 項失敗")
if failures > 0 { exit(1) }
