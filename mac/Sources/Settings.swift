import AppKit

// 設定小視窗：完整磁碟取用、伺服器狀態、開機自動打開、動態島、供應商，全部在 App 裡設。
@MainActor
final class SettingsWindow: NSObject, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 720),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let host: ServerHost
    let diskValue = NSTextField(labelWithString: "…")
    let serverValue = NSTextField(labelWithString: "…")
    let ownerValue = NSTextField(labelWithString: "")
    let loginNote = NSTextField(labelWithString: "")
    let agentValue = NSTextField(labelWithString: "…")
    lazy var agentButton = NSButton(title: "打開登入項目", target: self, action: #selector(openLoginItems))
    lazy var diskButton = NSButton(title: "打開系統設定", target: self, action: #selector(openDisk))
    lazy var serverButton = NSButton(title: "現在開", target: self, action: #selector(startServer))
    lazy var login = NSButton(checkboxWithTitle: "開機時也打開 BridgeCLI 視窗（伺服器由背景小幫手開，不用勾）", target: self, action: #selector(toggleLogin))
    // 動態島（瀏海膠囊）三個開關：改了馬上存 UserDefaults，App 聽到就重畫。
    lazy var islandShow = NSButton(checkboxWithTitle: IslandText.show(notched: Self.hasNotch), target: self, action: #selector(saveIsland))
    lazy var islandIdle = NSButton(checkboxWithTitle: IslandText.idle, target: self, action: #selector(saveIsland))
    lazy var islandExternal = NSButton(checkboxWithTitle: IslandText.external, target: self, action: #selector(saveIsland))
    static var hasNotch: Bool { NSScreen.screens.contains { ScreenGeometry($0).notched } }
    // 供應商：每家一列（名稱、有裝／登入、按鈕）。資料來自 GET /api/clis，讀不到就照 config.json 在本機查。
    let providerRows = NSStackView()
    let providerNote = NSTextField(wrappingLabelWithString: "")
    lazy var providerRecheck = NSButton(title: "重新檢查", target: self, action: #selector(recheckProviders))
    lazy var providerAdd = NSButton(title: "加帳號…", target: self, action: #selector(addAccount))
    // 多帳號的登入、加帳號：打開主視窗的「帳號登入」。id 是 nil＝只打開清單。
    var openWebLogin: (String?) -> Void = { _ in }
    private(set) var providers: ProviderReport?
    var providerOverride: ProviderReport?   // 示範圖用：直接給一份狀態，不去查
    private var providerTick = 0
    private var checkingProviders = false
    private(set) var stack: NSStackView!
    private var timer: Timer?

    init(host: ServerHost) {
        self.host = host
        super.init()
        window.title = "BridgeCLI 設定"
        window.isReleasedWhenClosed = false
        window.delegate = self
        func title(_ s: String) -> NSTextField {
            let t = NSTextField(labelWithString: s); t.font = .systemFont(ofSize: 14, weight: .semibold); return t
        }
        func hint(_ s: String) -> NSTextField {
            let t = NSTextField(wrappingLabelWithString: s); t.font = .systemFont(ofSize: 12); t.textColor = .secondaryLabelColor; return t
        }
        [diskValue, serverValue, agentValue].forEach { $0.font = .systemFont(ofSize: 14) }
        ownerValue.font = .systemFont(ofSize: 12); ownerValue.textColor = .secondaryLabelColor
        ownerValue.maximumNumberOfLines = 3; ownerValue.lineBreakMode = .byCharWrapping
        loginNote.font = .systemFont(ofSize: 12); loginNote.textColor = .secondaryLabelColor
        let disk = NSStackView(views: [title("完整磁碟取用"), diskValue, NSView(), diskButton])
        let server = NSStackView(views: [title("BridgeCLI 伺服器"), serverValue, NSView(), serverButton])
        let agent = NSStackView(views: [title("背景小幫手"), agentValue, NSView(), agentButton])
        [disk, server, agent].forEach { $0.orientation = .horizontal; $0.spacing = 12 }
        func separator() -> NSBox { let b = NSBox(); b.boxType = .separator; b.widthAnchor.constraint(equalToConstant: 512).isActive = true; return b }
        let providerHead = NSStackView(views: [title("供應商"), NSView(), providerAdd, providerRecheck])
        providerHead.orientation = .horizontal
        providerHead.widthAnchor.constraint(equalToConstant: 512).isActive = true
        stack = NSStackView(views: [
            disk,
            hint("按「打開系統設定」後，把 Finder 裡選好的 BridgeCLI 拖進「完整磁碟取用」清單、打開開關，再重開一次 BridgeCLI。之後伺服器和裡面的每個 CLI 都跟著有權限。"),
            server, ownerValue, agent,
            login, loginNote,
            separator(),
            title("動態島"),
            islandShow, islandIdle, islandExternal,
            hint(IslandText.hint),
            separator(),
            providerHead,
            providerRows,
            providerNote,
            hint(ProviderReport.permissionNote),
        ])
        providerRows.orientation = .vertical
        providerRows.alignment = .leading
        providerRows.spacing = 8
        providerNote.font = .systemFont(ofSize: 12); providerNote.textColor = .secondaryLabelColor
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.edgeInsets = NSEdgeInsets(top: 20, left: 24, bottom: 20, right: 24)
        stack.translatesAutoresizingMaskIntoConstraints = false
        let root = NSView()
        root.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            stack.topAnchor.constraint(equalTo: root.topAnchor),
            disk.widthAnchor.constraint(equalToConstant: 512),
            server.widthAnchor.constraint(equalToConstant: 512),
            agent.widthAnchor.constraint(equalToConstant: 512),
        ])
        stack.arrangedSubviews.filter { $0 is NSTextField }.forEach {
            $0.widthAnchor.constraint(equalToConstant: 512).isActive = true
        }
        window.contentView = root
        window.center()
        loadIsland()
        // 在終端機登好、切回 BridgeCLI：馬上重新檢查，不用重開 App。
        NotificationCenter.default.addObserver(self, selector: #selector(appActivated),
            name: NSApplication.didBecomeActiveNotification, object: nil)
        showProviders(ProviderReport(rows: [], source: .none, note: "檢查中…"))
    }

    func show() {
        providerTick = 0
        refresh()
        // 從膠囊齒輪、Dock 右鍵點進來時 App 可能不在前景：先叫到前景，再把設定視窗放到最前面。
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
        timer?.invalidate()
        let t = Timer(timeInterval: 2, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.refresh() } }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }
    func windowWillClose(_ notification: Notification) { timer?.invalidate(); timer = nil }

    func refresh() {
        // 供應商每 10 秒查一次（計時器 2 秒一跳）。
        if providerTick % 5 == 0 { refreshProviders() }
        providerTick += 1
        let access = DiskAccess.probe()
        diskValue.stringValue = access.label
        diskValue.textColor = access == .granted ? .systemGreen : .systemOrange
        diskButton.isHidden = access == .granted
        let port = host.plan.port
        let up = host.isListening
        serverValue.stringValue = up ? "在跑（\(port)）" : "沒在跑"
        serverValue.textColor = up ? .systemGreen : .systemOrange
        serverButton.isHidden = up
        let bundle = Bundle.main.bundlePath
        let note = host.note
        Task.detached {
            let node = HostWork.listenerPID(port).flatMap(HostWork.responsiblePath)
            let tmux = HostWork.tmuxServerPID(HostPlan.current.cliSocket).flatMap(HostWork.responsiblePath)
            let text = "權限跟著　伺服器：" + (HostWork.listenerPID(port) == nil ? "沒在跑" : Owner.label(node, bundle: bundle)) +
                "　CLI 主機：" + (HostWork.tmuxServerPID(HostPlan.current.cliSocket) == nil ? "沒在跑" : Owner.label(tmux, bundle: bundle)) + "\n" + note
            await MainActor.run { self.ownerValue.stringValue = text }
        }
        agentValue.stringValue = host.usesAgent ? AgentControl.label : "除錯模式不用"
        agentValue.textColor = AgentControl.status == .enabled ? .systemGreen : .systemOrange
        agentButton.isHidden = !(host.usesAgent && AgentControl.status == .requiresApproval)
        login.state = LoginItem.enabled ? .on : .off
        loadIsland()
        loginNote.stringValue = LoginItem.needsApproval ? "要到「系統設定 › 一般 › 登入項目」打開 BridgeCLI 才會生效。" : ""
    }

    @objc func appActivated() { if window.isVisible { refreshProviders() } }
    @objc func recheckProviders() { refreshProviders() }
    func refreshProviders() {
        if let o = providerOverride { showProviders(o); return }
        guard !checkingProviders else { return }
        checkingProviders = true
        let base = host.plan.directory
        Task { @MainActor in
            defer { checkingProviders = false }
            let report = await ProviderCheck.run(base: base)
            showProviders(report)
        }
    }
    func showProviders(_ report: ProviderReport) {
        let changed = report.rows != providers?.rows || providers == nil
        providers = report
        providerNote.stringValue = report.note
        providerNote.textColor = report.source == .server ? .secondaryLabelColor : .systemOrange
        providerAdd.isHidden = !report.canAdd
        guard changed else { return }
        providerRows.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for row in report.rows { providerRows.addArrangedSubview(providerLine(row)) }
        fitWindow()
    }
    func providerLine(_ row: ProviderRow) -> NSView {
        let name = NSTextField(labelWithString: row.title)
        name.font = .systemFont(ofSize: 14, weight: .medium)
        name.widthAnchor.constraint(equalToConstant: 170).isActive = true
        let status = NSTextField(labelWithString: row.status)
        status.font = .systemFont(ofSize: 14)
        status.textColor = row.good ? .systemGreen : .systemOrange
        var views: [NSView] = [name, status, NSView()]
        if row.showsInstall {
            let b = ProviderButton(title: "打開安裝說明", target: self, action: #selector(openInstall(_:)))
            b.row = row; views.append(b)
        }
        if row.showsLogin {
            let b = ProviderButton(title: "登入", target: self, action: #selector(startLogin(_:)))
            b.row = row; b.keyEquivalent = ""; b.bezelColor = .controlAccentColor; views.append(b)
        }
        if row.showsWebLogin {
            let b = ProviderButton(title: "登入", target: self, action: #selector(webLogin(_:)))
            b.row = row; b.bezelColor = .controlAccentColor; views.append(b)
        }
        let line = NSStackView(views: views)
        line.orientation = .horizontal; line.spacing = 12
        line.widthAnchor.constraint(equalToConstant: 512).isActive = true
        guard let hint = row.hint else { return line }
        let h = NSTextField(wrappingLabelWithString: hint)
        h.font = .systemFont(ofSize: 12); h.textColor = .secondaryLabelColor; h.isSelectable = true
        h.widthAnchor.constraint(equalToConstant: 512).isActive = true
        let box = NSStackView(views: [line, h])
        box.orientation = .vertical; box.alignment = .leading; box.spacing = 2
        return box
    }
    func fitWindow() {
        guard let stack else { return }
        stack.layoutSubtreeIfNeeded()
        let size = NSSize(width: 560, height: ceil(stack.fittingSize.height))
        var frame = window.frameRect(forContentRect: NSRect(origin: .zero, size: size))
        frame.origin = NSPoint(x: window.frame.minX, y: window.frame.maxY - frame.height)
        window.setFrame(frame, display: true)
    }
    @objc func openInstall(_ sender: ProviderButton) {
        guard let row = sender.row else { return }
        NSWorkspace.shared.open(row.kind.installPage)
    }
    // 打開「終端機」App 跑那家的登入指令。不替使用者打密碼、不按任何授權視窗。
    @objc func startLogin(_ sender: ProviderButton) {
        guard let row = sender.row, let plan = row.login else { return }
        do { try ProviderCheck.openTerminal(plan, title: row.title, id: row.id) }
        catch { providerNote.stringValue = "打不開終端機：" + error.localizedDescription; providerNote.textColor = .systemOrange }
    }

    func loadIsland() {
        let p = IslandPrefs(.standard)
        islandShow.state = p.show ? .on : .off
        islandIdle.state = p.idle ? .on : .off
        islandExternal.state = p.external ? .on : .off
        islandIdle.isEnabled = p.show
        islandExternal.isEnabled = p.show
    }
    @objc func saveIsland() {
        IslandPrefs(show: islandShow.state == .on, idle: islandIdle.state == .on,
                    external: islandExternal.state == .on).save(.standard)
        loadIsland()
    }
    @objc func webLogin(_ sender: ProviderButton) { if let id = sender.row?.id { openWebLogin(id) } }
    @objc func addAccount() { openWebLogin(nil) }
    @objc func openLoginItems() { NSWorkspace.shared.open(SystemPages.loginItems) }
    @objc func openDisk() {
        NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
        NSWorkspace.shared.open(SystemPages.fullDisk)
    }
    @objc func startServer() { host.ensureRunning { [weak self] _ in self?.refresh() } }
    @objc func toggleLogin() {
        do { try LoginItem.set(login.state == .on) }
        catch { loginNote.stringValue = "設定失敗：" + error.localizedDescription }
        if LoginItem.needsApproval { NSWorkspace.shared.open(SystemPages.loginItems) }
        refresh()
    }
}

final class ProviderButton: NSButton { var row: ProviderRow? }

// 實際去讀：GET /api/clis（只讀）＋ config.json；開終端機。
enum ProviderCheck {
    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.urlCache = nil; c.httpShouldSetCookies = false; c.connectionProxyDictionary = [:]
        c.timeoutIntervalForRequest = 4
        return URLSession(configuration: c)
    }()
    static var path: String { HostPlan.environment(ProcessInfo.processInfo.environment)["PATH"] ?? "/usr/bin:/bin" }
    static func run(base: String) async -> ProviderReport {
        var api: Data?
        if var request = try? Server.request("/api/clis") {
            request.timeoutInterval = 4
            if let (data, response) = try? await session.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200 { api = data }
        }
        let path = self.path
        return await Task.detached {
            let env = ProviderEnv.live(path: path)
            let accounts = env.read(base + "/config.json").flatMap(ProviderConfig.parse)
            let f = DateFormatter(); f.dateFormat = "HH:mm:ss"
            return ProviderReport.build(api: api, accounts: accounts, env: env, base: base, time: f.string(from: Date()))
        }.value
    }
    static func openTerminal(_ plan: LoginPlan, title: String, id: String) throws {
        let dir = URL(fileURLWithPath: NSHomeDirectory() + "/Library/Application Support/BridgeCLI/登入")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let safe = id.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        let file = dir.appendingPathComponent("登入-" + (safe.isEmpty ? "cli" : safe) + ".command")
        try plan.script(title: title, path: path).write(to: file, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
        let terminal = URL(fileURLWithPath: "/System/Applications/Utilities/Terminal.app")
        NSWorkspace.shared.open([file], withApplicationAt: terminal, configuration: NSWorkspace.OpenConfiguration())
    }
}
