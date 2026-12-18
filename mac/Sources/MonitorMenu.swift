import AppKit

@MainActor final class MonitorMenu: NSObject, NSMenuDelegate {
    private let menus = NSHashTable<NSMenu>.weakObjects()
    private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.urlCredentialStorage = nil
        c.timeoutIntervalForResource = 12
        return URLSession(configuration:c)
    }()
    private var quota: [MenuQuota.Account]?
    private var health = [ServiceReading:ServiceReading.Health]()
    private var timer: Timer?
    private var busy = false
    private var last = Date.distantPast, lastRemote = Date.distantPast
    private let tag = 5319
    func attach(_ menu: NSMenu) {
        menu.autoenablesItems = false
        menu.delegate = self
        menus.add(menu)
        render(menu)
    }
    func start() {
        refresh()
        let t = Timer(timeInterval:60, repeats:true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
        timer = t
        RunLoop.main.add(t, forMode:.common)
    }
    func menuWillOpen(_ menu:NSMenu) {
        if Date().timeIntervalSince(last) > 30 { refresh() }
    }
    private func render(_ menu:NSMenu) {
        for item in menu.items where item.tag == tag { menu.removeItem(item) }
        var i = 0
        func add(_ title:String, _ hint:String? = nil, _ action:Selector? = nil, _ heading:Bool = false) -> NSMenuItem {
            let item = title.isEmpty ? NSMenuItem.separator() : NSMenuItem(title:title,action:action,keyEquivalent:"")
            item.tag = tag
            if !title.isEmpty {
                item.target = self
                item.isEnabled = action != nil
                item.toolTip = hint
                if heading { item.attributedTitle = NSAttributedString(string:title, attributes:[.font:NSFont.boldSystemFont(ofSize:12)]) }
            }
            menu.insertItem(item, at:i); i += 1
            return item
        }
        _ = add("剩餘額度　— 表示沒有讀數",nil,nil,true)
        if let quota {
            if quota.isEmpty { _ = add("尚無用量資料") }
            for q in quota { _ = add(q.title,q.detail) }
        } else { _ = add(last == .distantPast ? "讀取中…" : "暫時讀不到本機額度") }
        _ = add("")
        let time = lastRemote == .distantPast ? "" : DateFormatter.localizedString(from:lastRemote,dateStyle:.none,timeStyle:.short)
        _ = add("官方服務狀態　" + time,nil,nil,true)
        for s in ServiceReading.allCases {
            let text = health[s]?.rawValue ?? "查詢中…"
            let hint = s == .gemini ? "Google Cloud 公告，未涵蓋 Antigravity CLI。點此看官方公告。" : "點此看官方公告"
            let item = add(s.rawValue + "　" + text,hint,#selector(openStatus(_:)))
            item.representedObject = s.site
            let symbol:String
            switch health[s] {
            case .normal, .clear: symbol = "checkmark.circle"
            case .unknown, nil: symbol = "questionmark.circle"
            default: symbol = "exclamationmark.triangle"
            }
            item.image = NSImage(systemSymbolName:symbol, accessibilityDescription:text)
        }
        _ = add("Google 公告不含 Antigravity CLI")
        _ = add("重新整理額度與狀態", nil,#selector(manual))
        _ = add("")
    }
    @objc private func openStatus(_ sender:NSMenuItem) {
        if let site = sender.representedObject as? String, let url = URL(string:site) { NSWorkspace.shared.open(url) }
    }
    @objc private func manual() { refresh(force:true) }
    private func refresh(force:Bool = false) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            let data = await Self.read(Server.local.appendingPathComponent("api/usage"), session)
            quota = (try? JSONDecoder().decode(MenuQuota.self,from:data))?.sorted
            last = Date()
            for menu in menus.allObjects { render(menu) }
            if force || Date().timeIntervalSince(lastRemote) >= 295 {
                let session = self.session
                await withTaskGroup(of:(ServiceReading,ServiceReading.Health).self) { group in
                    for s in ServiceReading.allCases {
                        group.addTask { (s,s.parse(await Self.read(s.endpoint,session))) }
                    }
                    for await (s,result) in group { health[s] = result }
                }
                lastRemote = Date()
                for menu in menus.allObjects { render(menu) }
            }
        }
    }
    private nonisolated static func read(_ url:URL,_ session:URLSession) async -> Data {
        let request = URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:10)
        guard let (bytes,response) = try? await session.data(for:request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return Data() }
        return bytes
    }
}
