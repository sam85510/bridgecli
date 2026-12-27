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
check(result.avatars.map(\.initials) == ["Je", "Al", "新", "Ge", "Ci", "Vi"], "縮寫與排序")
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
check(Server.parse(" 127.0.0.1:3100 ") == Server.local, "預設網址")
check(Server.parse("https://example.test")?.absoluteString == "https://example.test/", "加密網址")
for bad in ["","file:///bin","javascript:alert(1)","http://u:p@localhost","http://127.0.0.1:99999","https://abc/path","http://127.0.0.1/?q=secret"] {
    check(Server.parse(bad) == nil, "拒絕網址 \(bad)")
}
check(Server.sameOrigin(Server.local.appendingPathComponent("api/list"),Server.local), "同來源")
check(!Server.sameOrigin(URL(string:"http://127.0.0.1:3101/"),Server.local), "不同埠")
check(!Server.sameOrigin(URL(string:"https://127.0.0.1:3100/"),Server.local), "不同協定")

// 載入原站的兩個開啟函式，隔離 DOM 和網路，確認同一個頭像代號進到 CUR 或 PENDNAME。
let html = try String(contentsOfFile: "../public/index.html", encoding: .utf8)
func fragment(_ start: String, _ end: String) -> String {
    let a = html.range(of: start)!.lowerBound
    let b = html.range(of: end, range: a..<html.endIndex)!.lowerBound
    return String(html[a..<b])
}
let context = JSContext()!
context.exceptionHandler = { _, ex in print("JS錯誤", ex?.toString() ?? ""); failures += 1 }
context.setObject(payload["/api/list"], forKeyedSubscript: "sample" as NSString)
context.evaluateScript("""
    var LIST = sample.list, location = { hash:'' }, history={pushState(){}}, app={classList:{add(){},remove(){}}},
        CUR = null, PENDNAME='', LASTPEND=[], pendTimer=null, msgTimer=null, DOM = {classList:{contains(){return false}}};
    var chatVisit=0, recentChats=new Map(), quickTalk=noop, sayStop=noop, IN_MAC_APP=false,
        RESTORE_ROOM='', viewingSegment=false, paintWaitOpts=noop, document={hidden:false};
    function noop(){}
    function $(){return DOM}
    var rememberPosition=noop,clearInterval=noop, setInterval=noop, renderList=noop, refresh=noop, sh=noop, pendShow=noop,
        STTOK=noop, slashOff=noop, setView=noop, mdlClose=noop, lnkClose=noop, pinClose=noop, msgPopOff=noop,
        notesReadKey=noop, draftLoad=noop, head=noop, loadMsgs=noop, micStop=noop, draftSave=noop,
        chainLoad=noop, sttWarm=noop, micOn=noop, FOLDED=[], SWJOB=null, MODEL={}, LASTMODE='';
    """ + fragment("function roomTarget(id", "function closeChat()") +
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
// 動態島（瀏海膠囊）：位置規則、三個開關。小卡在 v0.3.1 拿掉了，這裡只測膠囊。
let idleScene = IslandScene(board:.idle,notch:185,bar:32)
let compact = Surface.island(idleScene)
check(compact.size == CGSize(width:185+72,height:32), "沒事時的瀏海膠囊尺寸（左右各 36）")
check(compact.squareTop, "瀏海膠囊上緣是直角，貼齊螢幕頂")
// 14 吋 MacBook Pro：1512×982，選單列（瀏海）高 32，瀏海左右各 662.5 → 瀏海寬 187。
let mbp = ScreenGeometry(frame:CGRect(x:0,y:0,width:1512,height:982),visible:CGRect(x:0,y:0,width:1512,height:950),
                         safeTop:32,left:CGSize(width:662.5,height:32),right:CGSize(width:662.5,height:32))
let ext = ScreenGeometry(frame:CGRect(x:1512,y:-200,width:2560,height:1440),visible:CGRect(x:1512,y:-200,width:2560,height:1415))
let plain = ScreenGeometry(frame:CGRect(x:0,y:0,width:1920,height:1080),visible:CGRect(x:0,y:0,width:1920,height:1055))
check(mbp.notched && mbp.bar == 32 && mbp.notch == CGRect(x:662.5,y:950,width:187,height:32), "有瀏海：算出瀏海位置和高度")
check(!ext.notched && ext.notch == nil && ext.bar == 25, "外接螢幕沒有瀏海，選單列高 25")
check(ScreenGeometry(frame:plain.frame,visible:plain.frame).bar == 24, "選單列自動隱藏時當 24 高")
check(ScreenGeometry(frame:mbp.frame,visible:mbp.visible,safeTop:32).notch == CGRect(x:656,y:950,width:200,height:32), "只知道有瀏海（沒有左右兩塊）時假設 200 寬置中")
let island = Island.frame(on:mbp,size:CGSize(width:187+72,height:32))
check(island == CGRect(x:662.5-36,y:950,width:187+72,height:32), "有瀏海：膠囊貼在瀏海左右兩側，跟瀏海連成一塊")
check(island.maxY == mbp.frame.maxY && island.minY >= mbp.visible.maxY, "有瀏海：膠囊在選單列那一條裡，不往下蓋到視窗")
check(island.minX < mbp.notch!.minX && island.maxX > mbp.notch!.maxX, "膠囊左右都伸出瀏海外")
check(Island.frame(on:mbp,size:CGSize(width:100,height:32)).width == 187, "寬度不小於瀏海")
let open3 = Island.frame(on:mbp,size:CGSize(width:380,height:220))
check(open3.maxY == mbp.frame.maxY && open3.width == 380 && open3.midX == mbp.notch!.midX, "滑過去：從瀏海往下展開，置中")
let top = Island.frame(on:ext,size:CGSize(width:72,height:25))
check(top == CGRect(x:1512+1280-36,y:1240-25,width:72,height:25), "沒有瀏海：放在螢幕最上方中間、選單列高度")
check(top.minY >= ext.visible.maxY, "沒有瀏海：不往下蓋到視窗")
let edge = ScreenGeometry(frame:CGRect(x:0,y:0,width:200,height:400),visible:CGRect(x:0,y:0,width:200,height:375))
check(Island.frame(on:edge,size:CGSize(width:380,height:200)).width == 200 && Island.frame(on:edge,size:CGSize(width:380,height:200)).minX == 0, "螢幕太窄時展開卡不超出螢幕")
let on = IslandPrefs()
check(on == IslandPrefs(show:true,idle:false,external:false), "預設：顯示開、沒事也顯示關、外接螢幕關")
check(Island.screens([mbp],prefs:on,count:5) == [0], "有瀏海、有等你：放膠囊")
check(Island.screens([mbp],prefs:on,count:0).isEmpty, "等你數 0：整個消失")
check(Island.screens([plain],prefs:on,count:5).isEmpty, "沒有瀏海的電腦、外接螢幕關：不掛膠囊")
check(Island.screens([mbp,ext],prefs:on,count:5) == [0], "多螢幕：只放在有瀏海的那個")
check(Island.screens([ext,mbp],prefs:on,count:5) == [1], "多螢幕：主螢幕是外接時，仍放在有瀏海的內建螢幕")
var p = IslandPrefs()
p.show = false
check(Island.screens([mbp,ext],prefs:p,count:5).isEmpty, "關掉「顯示」：膠囊不出現")
p = IslandPrefs(); p.idle = true
check(Island.screens([mbp],prefs:p,count:0) == [0] && Island.screens([plain],prefs:p,count:0).isEmpty, "開「沒事也顯示」：0 也顯示（沒瀏海仍看外接開關）")
check(Island.screens([mbp],prefs:IslandPrefs(show:false,idle:true,external:true),count:0).isEmpty, "「顯示」關掉時其他兩項不作用")
p = IslandPrefs(); p.external = true
check(Island.screens([mbp,ext],prefs:p,count:5) == [0,1] && Island.screens([plain],prefs:p,count:5) == [0], "開「外接螢幕也顯示」：沒有瀏海的螢幕也放")
// 存 UserDefaults，改了不用重開：同一份 defaults 改值後，下一次讀就是新的。
let suite = "bridgecli.test.\(ProcessInfo.processInfo.processIdentifier)"
let d = UserDefaults(suiteName:suite)!
d.removePersistentDomain(forName:suite)
check(IslandPrefs(d) == IslandPrefs(), "沒設過＝預設值")
var live = IslandPrefs(d)
check(Island.screens([mbp,ext],prefs:live,count:5) == [0], "改之前：只有瀏海")
IslandPrefs(show:true,idle:false,external:true).save(d)
live = IslandPrefs(d)
check(live.external && Island.screens([mbp,ext],prefs:live,count:5) == [0,1], "改「外接螢幕也顯示」：重讀馬上生效")
IslandPrefs(show:false,idle:false,external:true).save(d)
check(Island.screens([mbp,ext],prefs:IslandPrefs(d),count:5).isEmpty, "改「顯示」關：重讀馬上生效")
IslandPrefs(show:true,idle:true,external:false).save(d)
check(Island.screens([mbp],prefs:IslandPrefs(d),count:0) == [0], "改「沒事也顯示」：重讀馬上生效")
check(d.object(forKey:IslandPrefs.showKey) as? Bool == true && d.object(forKey:IslandPrefs.idleKey) as? Bool == true, "存的鍵是 island.show／island.idle／island.external")
d.removePersistentDomain(forName:suite)
check(IslandText.show(notched:true) == "在瀏海顯示等你數" && IslandText.show(notched:false) == "在螢幕上方顯示等你數", "沒有瀏海時第一項寫成「在螢幕上方顯示」")
check(IslandText.hint.contains("允許／拒絕") && IslandText.hint.contains("真的送鍵給 CLI"), "設定頁寫清楚膠囊能直接按允許、會真的送鍵")
check(Island.menuTitle(0) == "" && Island.menuTitle(5) == " 5", "選單列圖示：0 不顯示數字")
check(Island.menuTitle(8, pillShown: true) == "", "選單列圖示：膠囊在顯示就不重複秀數字")
check(Island.menuTitle(8, pillShown: false) == " 8", "選單列圖示：沒有瀏海或膠囊關掉才顯示數字")
let appSource = try String(contentsOfFile:"Sources/main.swift", encoding:.utf8)
check(appSource.contains("UserDefaults.didChangeNotification"), "App 聽設定變化，改了不用重開")
check(appSource.contains("notifications.deliver(events)") && appSource.contains("Island.menuTitle(count, pillShown: pillShown)"), "系統通知照常；選單列圖示旁有等你數")
let overlaySource = try String(contentsOfFile:"Sources/Overlays.swift", encoding:.utf8)
check(!overlaySource.contains("Bubble") && !overlaySource.contains("enqueue") && !appSource.contains("enqueue"), "右上角小卡沒有搬回來（v0.3.1 拿掉了）")
for gone in ["Dock.swift","DockLogic.swift","DockPanel.swift","DockDrive.swift","Notify.swift","PushMuter.swift","PhoneLogic.swift","IslandDrive.swift"] {
    check(!FileManager.default.fileExists(atPath:"Sources/" + gone), "公開版不含 \(gone)")
}
// 設定頁「供應商」
check((try? Server.request("/api/clis"))?.httpMethod == "GET", "供應商狀態只用 GET /api/clis")
check((try? Server.request("/api/screen?key=a"))?.httpMethod == "GET", "動態島讀 CLI 畫面只用 GET /api/screen")
check((try? Server.request("/api/send")) == nil && (try? Server.request("/api/key")) == nil, "GET 白名單不含送字、送鍵")
let cfgJSON = #"{"claude":{"accounts":[{"id":"A","label":"個人","command":"claude","configDir":"~/.claude","loginFile":"~/.claude.json","loginEnv":{"CLAUDE_CONFIG_DIR":null}},{"id":"B","label":"工作","command":"~/.local/bin/claude-work","configDir":"~/.claude-work","loginCommand":"claude"},{"id":"Z","label":"關掉的","command":"claude","enabled":false}]},"codex":{"enabled":"auto","id":"X","command":"~/.local/bin/codex","home":"~/.codex"},"gemini":{"enabled":"auto","id":"G","command":"~/.local/bin/agy"}}"#
let accts = ProviderConfig.parse(Data(cfgJSON.utf8)) ?? []
check(accts.map(\.id) == ["A","B","X","G"], "設定檔：Claude 每個帳號一列＋Codex＋Gemini，關掉的不列")
check(accts.map(\.title) == ["Claude（個人）","Claude（工作）","Codex","Gemini"], "名稱")
check(ProviderConfig.parse(Data("{}".utf8))?.map(\.id) == ["claude","codex","gemini"], "空設定檔照伺服器預設：claude、codex、gemini")
check(ProviderConfig.parse(Data("{}".utf8))?.map(\.command) == ["claude","codex","agy"], "預設指令跟伺服器一樣：claude、codex、agy")
check(ProviderConfig.parse(Data(#"{"codex":{"enabled":false},"gemini":{"enabled":false}}"#.utf8))?.map(\.kind) == [.claude], "Codex、Gemini 設 enabled=false 就不列")
check(ProviderConfig.parse(Data("壞掉".utf8)) == nil && ProviderConfig.parse(Data("[]".utf8)) == nil, "設定檔壞掉＝讀不到")
var files: [String: String] = ["/h/.claude.json": #"{"oauthAccount":{"emailAddress":"x"}}"#, "/h/.claude-work/.claude.json": #"{"theme":"dark"}"#]
var bins: Set<String> = ["/h/.local/bin/claude-work", "/h/.local/bin/codex", "/opt/homebrew/bin/claude"]
func fakeEnv() -> ProviderEnv {
    ProviderEnv(home: "/h", path: "/opt/homebrew/bin:/h/.local/bin:/usr/bin", isExecutable: { bins.contains($0) },
                exists: { files[$0] != nil }, read: { files[$0].map { Data($0.utf8) } })
}
let pA = Providers.loginPlan(accts[0], env: fakeEnv(), base: "/srv")
check(pA?.argv == ["/opt/homebrew/bin/claude","auth","login"], "Claude 登入指令：從 PATH 找＋auth login")
check(pA?.unset == ["CLAUDE_CONFIG_DIR"] && pA?.set["CLAUDE_CONFIG_DIR"] == nil, "loginEnv 寫 null 就拿掉 CLAUDE_CONFIG_DIR（用 ~/.claude.json）")
let pB = Providers.loginPlan(accts[1], env: fakeEnv(), base: "/srv")
check(pB?.set["CLAUDE_CONFIG_DIR"] == "/h/.claude-work" && pB?.unset == [], "第二個帳號：帶 CLAUDE_CONFIG_DIR=~/.claude-work")
check(pB?.set.keys.sorted() == ["CLAUDE_CONFIG_DIR"], "登入時不帶額外的私人環境變數")
let pX = Providers.loginPlan(accts[2], env: fakeEnv(), base: "/srv")
check(pX?.argv == ["/h/.local/bin/codex","login"] && pX?.set["CODEX_HOME"] == "/h/.codex", "Codex：codex login，帶 CODEX_HOME")
check(Providers.loginPlan(accts[3], env: fakeEnv(), base: "/srv") == nil, "指令不在：沒有登入指令")
bins.insert("/h/.local/bin/agy")
check(Providers.loginPlan(accts[3], env: fakeEnv(), base: "/srv")?.argv == ["/h/.local/bin/agy","login"], "Gemini：agy login")
check(Providers.loginPlan(ProviderAccount(id:"Q", label:"Q", kind:.claude, command:"~/.local/bin/claude-work", args:["--x"]), env: fakeEnv(), base: "/srv")?.argv == ["/h/.local/bin/claude-work","--x","auth","login"], "沒寫 loginCommand：用帳號 command 加原本的 args")
check(Providers.loginPlan(ProviderAccount(id:"R", label:"R", kind:.codex, command:"~/.local/bin/codex", loginArgs:["login","--device-auth"]), env: fakeEnv(), base: "/srv")?.argv == ["/h/.local/bin/codex","login","--device-auth"], "設定檔寫了 loginArgs 就照它")
let script = pA!.script(title: "Claude（個人）", path: "/opt/homebrew/bin:/usr/bin")
check(script.hasPrefix("#!/bin/zsh\n") && script.contains("unset CLAUDE_CONFIG_DIR\n") && script.contains("\n'/opt/homebrew/bin/claude' 'auth' 'login'\n"), "終端機腳本：拿掉變數、跑登入指令")
check(!script.lowercased().contains("password") && !script.contains("osascript") && !script.contains("keystroke"), "終端機腳本不打密碼、不按任何按鈕")
check(LoginPlan.quote("it's") == "'it'\\''s'" && pB!.script(title:"x", path:"/a b").contains("export CLAUDE_CONFIG_DIR='/h/.claude-work'"), "引號跳脫")
// 狀態顯示：伺服器有回
let api = Data(#"{"list":[{"id":"A","label":"個人","kind":"claude","installed":true,"loggedIn":true},{"id":"B","label":"工作","kind":"claude","installed":true,"loggedIn":false},{"id":"X","label":"Codex","kind":"codex","installed":true,"loggedIn":true}],"role":{}}"#.utf8)
let rep1 = ProviderReport.build(api: api, accounts: accts, env: fakeEnv(), base: "/srv", time: "20:00:00")
check(rep1.source == .server && rep1.rows.map(\.status) == ["有裝・已登入","有裝・還沒登入","有裝・已登入","沒裝"], "伺服器狀態：已登入、沒登入、清單沒有的＝沒裝")
check(rep1.rows.map(\.showsLogin) == [false,true,false,false], "登入鈕只在有裝、沒登入的那列")
check(rep1.rows.map(\.showsInstall) == [false,false,false,true], "安裝鈕只在沒裝的那列")
check(rep1.rows[3].hint == "沒裝。要用就在終端機貼上：curl -fsSL https://antigravity.google/cli/install.sh | bash" && rep1.rows[1].hint == nil, "沒裝才給一行安裝說明")
check(rep1.rows[0].good && !rep1.rows[1].good && rep1.note == "20:00:00 檢查", "顏色、檢查時間")
check(ProviderKind.claude.installPage.absoluteString == "https://code.claude.com/docs/en/setup" && ProviderKind.codex.installPage.absoluteString == "https://learn.chatgpt.com/docs/codex/cli" && ProviderKind.gemini.installPage.absoluteString == "https://antigravity.google/docs/getting-started", "官方安裝頁")
check(ProviderKind.allCases.allSatisfy { $0.installPage.scheme == "https" }, "安裝頁都是 https")
let extra = ProviderReport.build(api: Data(#"{"list":[{"id":"N","label":"新帳號","kind":"claude","installed":true,"loggedIn":false},{"id":"?","kind":"other"}]}"#.utf8), accounts: [], env: fakeEnv(), base: "/srv", time: "t")
check(extra.rows.map(\.title) == ["Claude（新帳號）"] && !extra.rows[0].showsLogin, "設定檔沒有的帳號也列；不認得的種類略過；不知道指令就不放登入鈕")
let noCfg = ProviderReport.build(api: api, accounts: nil, env: fakeEnv(), base: "/srv", time: "t")
check(noCfg.rows.count == 3 && noCfg.rows.allSatisfy { !$0.showsLogin } && noCfg.note.contains("設定檔讀不到"), "設定檔讀不到：照伺服器列，但不放登入鈕並說明")
// 資料來源讀不到
let local = ProviderReport.build(api: nil, accounts: accts, env: fakeEnv(), base: "/srv", time: "t")
check(local.source == .local && local.note.hasPrefix("BridgeCLI 伺服器沒回應，改用這台電腦直接檢查"), "伺服器沒回應：改本機檢查並寫出來")
check(local.rows.map(\.status) == ["有裝・已登入","有裝・還沒登入","有裝・還沒登入","有裝・還沒登入"], "本機檢查：第一個帳號有 oauthAccount、第二個沒有、Codex 沒 auth.json、Gemini 沒登入檔")
files["/h/.codex/auth.json"] = "{}"; files["/h/.gemini/oauth_creds.json"] = "{}"
check(ProviderReport.build(api: nil, accounts: accts, env: fakeEnv(), base: "/srv", time: "t").rows.map(\.loggedIn) == [.yes,.no,.yes,.yes], "本機檢查：auth.json、oauth_creds.json 在就算登入")
files["/h/.claude.json"] = "壞掉"
check(ProviderReport.build(api: nil, accounts: accts, env: fakeEnv(), base: "/srv", time: "t").rows[0].status == "有裝・登入狀態查不到", "登入檔壞掉：寫查不到，不亂說")
bins.remove("/h/.local/bin/claude-work")
check(ProviderReport.build(api: nil, accounts: accts, env: fakeEnv(), base: "/srv", time: "t").rows[1].showsInstall, "本機找不到指令＝沒裝")
let none = ProviderReport.build(api: nil, accounts: nil, env: fakeEnv(), base: "/srv", time: "t")
check(none.source == .none && none.rows.isEmpty && none.note.hasPrefix("讀不到供應商狀態：BridgeCLI 伺服器沒回應，設定檔也讀不到"), "兩邊都讀不到：不列假資料，寫原因")
check(ProviderReport.build(api: Data("<html>".utf8), accounts: accts, env: fakeEnv(), base: "/srv", time: "t").source == .local, "伺服器回的不是清單：當作讀不到")
check(ProviderReport.permissionNote == "Mac 的檔案權限不用再設：BridgeCLI 開的每一家都共用 App 的完整磁碟取用。", "權限說明那行")
let settingsSrc = try String(contentsOfFile: "Sources/Settings.swift", encoding: .utf8)
check(settingsSrc.contains("didBecomeActiveNotification") && settingsSrc.contains("refreshProviders()"), "回到 App 自動重新檢查")
check(settingsSrc.contains("Terminal.app") && !settingsSrc.contains("NSAppleScript") && !settingsSrc.contains("httpMethod = \"POST\""), "登入用終端機打開，不用 AppleScript 代打、不 POST")
check(settingsSrc.contains("ProviderReport.permissionNote") && settingsSrc.contains("IslandText.hint"), "設定頁放權限說明、動態島說明")
check(settingsSrc.contains("HostWork.tmuxServerPID(HostPlan.current.cliSocket)") && !settingsSrc.contains("tmuxServerPID(\""), "設定頁的 CLI 主機名從伺服器設定讀，不寫死")
// 多帳號（Codex、Gemini 第二個以後的帳號）：伺服器有、設定檔沒有登入指令 → 「登入」走主視窗；add.kinds 有東西才放「加帳號…」
let multi = #"{"list":[{"id":"X","label":"Codex","kind":"codex","installed":true,"loggedIn":true},{"id":"codex2","label":"工作","kind":"codex","installed":true,"loggedIn":false},{"id":"gemini2","label":"副","kind":"gemini","installed":true,"loggedIn":true}],"add":{"main":"","kinds":[{"kind":"codex","label":"Codex"},{"kind":"gemini","label":"Gemini"}]}}"#
let mr = ProviderReport.build(api: Data(multi.utf8), accounts: accts, env: fakeEnv(), base: "/srv", time: "t")
let c2 = mr.rows.first { $0.id == "codex2" }
check(c2?.title == "Codex（工作）" && c2?.status == "有裝・還沒登入" && c2?.showsWebLogin == true && c2?.showsLogin == false, "第二個 Codex：列出來、沒登入給主視窗登入鈕")
check(mr.rows.first { $0.id == "gemini2" }?.showsWebLogin == false, "第二個 Gemini 已登入：不放登入鈕")
check(mr.canAdd, "伺服器開放加帳號：放「加帳號…」")
check(!ProviderReport.build(api: Data(#"{"list":[],"add":null}"#.utf8), accounts: accts, env: fakeEnv(), base: "/srv", time: "t").canAdd, "add 是 null：不放加帳號")
check(mr.rows.filter { $0.id != "codex2" && $0.id != "gemini2" }.allSatisfy { !$0.showsWebLogin }, "設定檔裡的帳號照舊用終端機登入")
let browserSrc = try String(contentsOfFile: "Sources/Browser.swift", encoding: .utf8)
check(browserSrc.contains("loginPaint") && browserSrc.contains("sh('loginSheet', true)") && browserSrc.contains("loginOpen(id)"), "主視窗打開帳號登入、直接開那個帳號")
let mq = try JSONDecoder().decode(MenuQuota.self,from:Data(#"{"usage":[{"name":"B","week":88},{"name":"A","five":0,"week":100}],"order":["A","B"]}"#.utf8))
check(mq.sorted[0].name=="A","沿用使用者帳號順序")
check(mq.sorted[0].title.contains("5 小時 100%") && mq.sorted[0].title.contains("本週 0%"),"用量轉剩餘")
check(mq.sorted[1].title.contains("5 小時 —") && mq.sorted[1].title.contains("本週 12%"),"缺額度不代表已用完")
let readings = Data(#"{"components":[{"name":"Claude Code","status":"operational"},{"name":"Codex API","status":"partial_outage"}]}"#.utf8)
check(ServiceReading.claude.parse(readings) == .normal,"Claude Code 狀態")
check(ServiceReading.codex.parse(readings) == .partial,"Codex API 異常")
check(ServiceReading.codex.parse(Data(#"{"components":[]}"#.utf8)) == .unknown,"無元件不算正常")
check(ServiceReading.gemini.parse(Data(#"[{"affected_products":[{"title":"Vertex Gemini API"}]}]"#.utf8)) == .incident,"Gemini 進行中事件")
check(ServiceReading.gemini.parse(Data(#"[{"end":"done","affected_products":[{"title":"Vertex Gemini API"}]},{"affected_products":[{"title":"Other"}]}]"#.utf8)) == .clear,"已結束或其他事件不誤報")
check(ServiceReading.allCases.allSatisfy { $0.parse(Data()) == .unknown },"無回應顯示未知")
runIslandTests()
print("離線測試共 \(total) 項，\(total-failures) 項通過，\(failures) 項失敗")
if failures > 0 { exit(1) }
