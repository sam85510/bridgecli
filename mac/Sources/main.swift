import AppKit
import Carbon


@MainActor
final class App: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let verification = CommandLine.arguments.contains("--verify-readonly")
    let panel = SidebarPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                             backing: .buffered, defer: false)
    lazy var browser = Browser(verification:verification)
    let overlays = Overlays()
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
    lazy var view = SidebarView(web: browser.web)
    var width = Placement.initial
    var collapsed = false
    var status: NSStatusItem!
    let toggleItem = NSMenuItem(title: "收起側邊欄", action: #selector(toggle), keyEquivalent: "")
    var shortcutAvailable: Bool { hotKey != nil }
    private var hotKey: EventHotKeyRef?
    private var animation: Timer?
    private var pollTimer: Timer?
    var screen: CGRect { NSScreen.screens.first!.visibleFrame }

    func applicationWillFinishLaunching(_ notification: Notification) {
        guard !verification else { return }
        atLogin = LoginItem.launchedAtLogin
        notifications.open = { [weak self] avatar in self?.show(avatar) }
        notifications.install()
    }

    func show(_ avatar: Avatar) {
        // 主視窗開著：就在主視窗打開那個對話。
        if !verification, main.isVisible { main.open(avatar); return }
        if collapsed { toggle() }
        panel.orderFrontRegardless()
        if !verification { panel.makeKey() }
        browser.open(avatar)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !verification, let saved = UserDefaults.standard.object(forKey: "width") as? Double { width = saved }
        panel.title = "BridgeCLI"
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.isMovable = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.contentView = view
        view.toggle = { [weak self] in self?.toggle() }
        view.reload = { [weak self] in self?.host.ensureRunning(); self?.browser.reload() }
        view.open = { [weak self] avatar in self?.show(avatar) }
        overlays.open = view.open
        view.refresh(nil)
        view.grip.resize = { [weak self] newWidth in
            guard let self, !self.collapsed else { return }
            self.width = Placement.frame(in: self.screen, width: newWidth, collapsed: false).width
            self.align()
            if !self.verification { UserDefaults.standard.set(Double(self.width), forKey: "width") }
        }
        browser.received = { [weak self] inbox, error in
            guard let self else { return }
            self.view.refresh(inbox,error:error)
            if inbox != nil, !self.verification { self.main.revive() }
            // 連續 3 次讀不到清單：叫主機檢查伺服器。
            if !self.verification, self.streak.record(ok: inbox != nil) { self.host.ensureRunning() }
            guard let inbox else { self.overlays.update(count:0,avatars:[]); return }
            let data = inbox.summary
            self.overlays.update(count:data.count,avatars:data.avatars)
            let events = self.tracker.update(inbox)
            // 第一輪只建基準（tracker 回空）。小卡經節流，通知中心照收全部。
            guard !self.verification, !events.isEmpty else { return }
            self.overlays.enqueue(events)
            self.notifications.deliver(events)
        }
        browser.failure = { [weak self] text in self?.view.showFailure(text) }
        align()
        panel.orderFrontRegardless()
        NotificationCenter.default.addObserver(self, selector: #selector(align),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        if verification {
            verify()
        } else {
            configureMenu()
            configureMainMenu()
            registerShortcut()
            // App 當主機：3100 沒在聽就由 App 帶起伺服器；起來後側邊欄、主視窗會自己重載。
            host.installAgent()
            host.ensureRunning { [weak self] _ in self?.browser.poll() }
            popups.ui = browser
            browser.popup = { [weak self] c, r in self?.popups.make(c, r) }
            main.browser.popup = browser.popup
            main.retryHook = { [weak self] in self?.host.ensureRunning() }
            // 主視窗看得到時，側邊欄自動收成細欄。
            main.onShown = { [weak self] in if let self, !self.collapsed { self.toggle() } }
            // 開機由登入項目帶起時只在背景當主機；平常點圖示就打開主視窗。
            if (!atLogin && !background) || SnapshotMode.folder != nil { main.show(activate: false, front: true) }
            debugLog("啟動 前景 \(NSApp.isActive) 背景參數 \(background) 開機帶起 \(atLogin)")
            // 權限沒算在 BridgeCLI 頭上時，主畫面上方顯示警告（每 30 秒查一次）。
            let owner = Timer(timeInterval: 30, target: self, selector: #selector(checkOwnership), userInfo: nil, repeats: true)
            RunLoop.main.add(owner, forMode: .common)
            ownerTimer = owner
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.checkOwnership() }
            browser.start()
            browser.poll()
            let timer = Timer(timeInterval: 5, target: self, selector: #selector(refresh), userInfo: nil, repeats: true)
            timer.tolerance = 0.5
            RunLoop.main.add(timer, forMode: .common)
            pollTimer = timer
            if let folder = SnapshotMode.folder { runSnapshot(folder) }
        }
    }

    @objc func refresh() { browser.poll() }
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
        if !verification {
            host.ensureRunning()
            if NSApp.isActive { main.show(activate: false, front: true) }
        }
        return false
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    @objc func align() { place(animated: false) }
    @objc func toggle() {
        guard panel.attachedSheet == nil, NSApp.modalWindow == nil else { return }
        collapsed.toggle()
        if collapsed {
            panel.makeFirstResponder(nil)
            if panel.isKeyWindow {
                panel.orderOut(nil)
                panel.orderFrontRegardless()
            }
        }
        place(animated: !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }
    func place(animated: Bool) {
        animation?.invalidate()
        overlays.collapsed = collapsed
        overlays.align()
        let available = screen
        let end = Placement.frame(in: available, width: width, collapsed: collapsed)
        let start = panel.frame.width
        view.pageWidth = Placement.frame(in: available, width: width, collapsed: false).width
        view.needsLayout = true
        view.rail.isHidden = true
        view.page.isHidden = false
        func finish() {
            panel.setFrame(end, display: true)
            view.page.isHidden = collapsed
            view.rail.isHidden = !collapsed
            view.layoutSubtreeIfNeeded()
        }
        guard animated, start != end.width else { finish(); return }
        // 每一幀都以右緣定位，只裁切網頁，避免動畫中反覆切換網頁的寬窄版。
        let began = ProcessInfo.processInfo.systemUptime
        let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self else { timer.invalidate(); return }
                let t = min(1, (ProcessInfo.processInfo.systemUptime - began) / 0.22)
                if t >= 1 { timer.invalidate(); finish(); return }
                let w = (start + (end.width - start) * t * t * (3 - 2 * t)).rounded()
                self.panel.setFrame(CGRect(x: end.maxX - w, y: end.minY, width: w, height: end.height), display: true)
            }
        }
        animation = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func configureMenu() {
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        status.button?.image = NSImage(systemSymbolName: "sidebar.right", accessibilityDescription: "BridgeCLI")
        status.button?.toolTip = "BridgeCLI"
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.delegate = self
        menu.addItem(withTitle: "打開主視窗", action: #selector(showMain), keyEquivalent: "")
        menu.addItem(toggleItem)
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
            item("展開／收起側邊欄（⌥⌘B）", #selector(toggle), target: self),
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
    func menuNeedsUpdate(_ menu: NSMenu) {
        toggleItem.title = (collapsed ? "展開側邊欄" : "收起側邊欄") + (hotKey == nil ? "（快捷鍵未啟用）" : "    ⌥⌘B")
    }
    func registerShortcut() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let installed = InstallEventHandler(GetApplicationEventTarget(), { _, _, context in
            guard let context else { return OSStatus(eventNotHandledErr) }
            MainActor.assumeIsolated { Unmanaged<App>.fromOpaque(context).takeUnretainedValue().toggle() }
            return noErr
        }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), nil)
        guard installed == noErr else { return }
        let id = EventHotKeyID(signature: 0x42434C49, id: 1)
        if RegisterEventHotKey(UInt32(kVK_ANSI_B), UInt32(optionKey | cmdKey), id,
                               GetApplicationEventTarget(), 0, &hotKey) != noErr { hotKey = nil }
    }
    @objc func quit() { NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) {
        if let hotKey { UnregisterEventHotKey(hotKey) }
        animation?.invalidate()
        overlays.stop()
        ownerTimer?.invalidate()
        pollTimer?.invalidate()
        panel.orderOut(nil)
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
    // 一般 App：Dock 有圖示、有主視窗。--verify-readonly 驗證照舊當配件跑。
    application.setActivationPolicy(CommandLine.arguments.contains("--verify-readonly") ? .accessory : .regular)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
