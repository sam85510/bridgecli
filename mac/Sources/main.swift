import AppKit


@MainActor
final class App: NSObject, NSApplicationDelegate {
    // v0.3.1：拿掉右側欄、螢幕上方小膠囊和小卡。App ＝ 主視窗（同一個網頁）＋背景小幫手＋系統通知。
    lazy var main = MainWindow()
    let host = ServerHost()
    lazy var settings = SettingsWindow(host: host)
    var atLogin = false
    // hook 用 open -g … --args --background 帶起：只當主機，完全不跳主視窗。
    let background = CommandLine.arguments.contains("--background")
    private var ownerTimer: Timer?
    let popups = PopupWindows()
    var streak = FailureStreak()
    let notifications = Notifications()
    var tracker = EventTracker()
    // 只讀清單（GET /api/list）算通知，不開網頁。
    let feed = LocalFeed(verification: false)
    private var polling = false
    var status: NSStatusItem!
    private var pollTimer: Timer?

    func applicationWillFinishLaunching(_ notification: Notification) {
        atLogin = LoginItem.launchedAtLogin
        notifications.open = { [weak self] avatar in self?.show(avatar) }
        notifications.install()
    }

    // 點系統通知：在主視窗打開那個對話。
    func show(_ avatar: Avatar) { main.open(avatar) }

    func applicationDidFinishLaunching(_ notification: Notification) {
        configureMenu()
        configureMainMenu()
        // App 當主機：3100 沒在聽就由 App 帶起伺服器；起來後主視窗會自己重載。
        host.installAgent()
        host.ensureRunning { [weak self] _ in self?.poll() }
        popups.ui = main.browser
        main.browser.popup = { [weak self] c, r in self?.popups.make(c, r) }
        main.retryHook = { [weak self] in self?.host.ensureRunning() }
        // 開機由登入項目帶起時只在背景當主機；平常點圖示就打開主視窗。
        if (!atLogin && !background) || SnapshotMode.folder != nil { main.show(activate: false, front: true) }
        debugLog("啟動 前景 \(NSApp.isActive) 背景參數 \(background) 開機帶起 \(atLogin)")
        // 權限沒算在 BridgeCLI 頭上時，主畫面上方顯示警告（每 30 秒查一次）。
        let owner = Timer(timeInterval: 30, target: self, selector: #selector(checkOwnership), userInfo: nil, repeats: true)
        RunLoop.main.add(owner, forMode: .common)
        ownerTimer = owner
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.checkOwnership() }
        poll()
        let timer = Timer(timeInterval: 5, target: self, selector: #selector(refresh), userInfo: nil, repeats: true)
        timer.tolerance = 0.5
        RunLoop.main.add(timer, forMode: .common)
        pollTimer = timer
        if let folder = SnapshotMode.folder { runSnapshot(folder) }
    }

    @objc func refresh() { poll() }
    func poll() {
        guard !polling else { return }
        polling = true
        Task { @MainActor in
            defer { polling = false }
            var inbox: Inbox?
            if let raw = try? await feed.get("/api/list") { inbox = try? JSONDecoder().decode(Inbox.self, from: Inbox.repairingSurrogates(raw)) }
            received(inbox)
        }
    }
    func received(_ inbox: Inbox?) {
        if inbox != nil { main.revive() }
        // 連續 3 次讀不到清單：叫主機檢查伺服器。
        if streak.record(ok: inbox != nil) { host.ensureRunning() }
        guard let inbox else { return }
        // 第一輪只建基準（tracker 回空），之後的變化送系統通知。
        let events = tracker.update(inbox)
        if !events.isEmpty { notifications.deliver(events) }
    }
    @objc func showMain() { main.show() }
    @objc func checkOwnership() {
        let plan = host.plan, bundle = Bundle.main.bundlePath
        Task.detached {
            let w = HostWork.ownership(plan).warning(bundle: bundle)
            await MainActor.run { self.main.setWarning(w) }
        }
    }
    func debugLog(_ s: String) {
        guard DebugMode.on, let path = ProcessInfo.processInfo.environment["BRIDGE_DEBUG_LOG"] else { return }
        let line = "\(Date()) \(s)\n"
        if let h = FileHandle(forWritingAtPath: path) { h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close() }
        else { try? line.write(toFile: path, atomically: true, encoding: .utf8) }
    }
    @objc func showSettings() { settings.show() }
    @objc func reloadMain() { main.reload() }
    // 點 Dock 圖示或再點一次 App 圖示：打開主視窗。
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        // 點 Dock：系統會先把 App 帶到前景，這裡只把主視窗拿出來。
        // App 不在前景（例如 open -g 叫到）：不搶前景、不跳主視窗，只確認伺服器。
        debugLog("重開事件 前景 \(NSApp.isActive)")
        host.ensureRunning()
        if NSApp.isActive { main.show(activate: false, front: true) }
        return false
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func configureMenu() {
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        status.button?.image = NSImage(systemSymbolName: "bubble.left.and.bubble.right", accessibilityDescription: "BridgeCLI")
        status.button?.toolTip = "BridgeCLI"
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(withTitle: "打開主視窗", action: #selector(showMain), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "設定…", action: #selector(showSettings), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "結束 BridgeCLI", action: #selector(quit), keyEquivalent: "q")
        for item in menu.items where !item.isSeparatorItem { item.target = self }
        status.menu = menu
    }
    // 一般 App 的選單列：BridgeCLI、編輯（拷貝貼上給網頁用）、顯示、視窗。
    func configureMainMenu() {
        let bar = NSMenu()
        func sub(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let m = NSMenu(title: title)
            items.forEach { m.addItem($0) }
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            holder.submenu = m
            bar.addItem(holder)
            return m
        }
        func item(_ t: String, _ a: Selector?, _ k: String = "", _ mask: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
            i.keyEquivalentModifierMask = mask
            i.target = target
            return i
        }
        _ = sub("BridgeCLI", [
            item("關於 BridgeCLI", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("設定…", #selector(showSettings), ",", target: self),
            .separator(),
            item("隱藏 BridgeCLI", #selector(NSApplication.hide(_:)), "h"),
            item("隱藏其他", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            .separator(),
            item("結束 BridgeCLI", #selector(quit), "q", target: self),
        ])
        _ = sub("編輯", [
            item("復原", Selector(("undo:")), "z"),
            item("重做", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("剪下", #selector(NSText.cut(_:)), "x"),
            item("拷貝", #selector(NSText.copy(_:)), "c"),
            item("貼上", #selector(NSText.paste(_:)), "v"),
            item("全選", #selector(NSText.selectAll(_:)), "a"),
        ])
        _ = sub("顯示", [
            item("重新載入", #selector(reloadMain), "r", target: self),
        ])
        let windows = sub("視窗", [
            item("主視窗", #selector(showMain), "0", target: self),
            item("最小化", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("縮放", #selector(NSWindow.performZoom(_:))),
            item("關閉視窗", #selector(NSWindow.performClose(_:)), "w"),
        ])
        NSApp.mainMenu = bar
        NSApp.windowsMenu = windows
    }
    @objc func quit() { NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) {
        ownerTimer?.invalidate()
        pollTimer?.invalidate()
    }
}
// 背景小幫手模式（launchd 帶起，不開畫面、不碰 NSApplication）。
if CommandLine.arguments.contains("--host") { HostWork.daemon() }
// 管理小幫手：--register-host／--unregister-host／--host-status（給維護的人用）。
if let flag = ["--register-host", "--unregister-host", "--host-status"].first(where: CommandLine.arguments.contains) {
    do {
        if flag == "--register-host" { try AgentControl.register() }
        if flag == "--unregister-host" { try AgentControl.unregister() }
        print("背景小幫手：\(AgentControl.label)")
        exit(0)
    } catch { print("失敗：\(error.localizedDescription)"); exit(1) }
}
MainActor.assumeIsolated {
    let application = NSApplication.shared
    let delegate = App()
    // 一般 App：Dock 有圖示、有主視窗。
    application.setActivationPolicy(.regular)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
