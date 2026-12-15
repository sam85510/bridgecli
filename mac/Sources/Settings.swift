import AppKit

// 設定小視窗：完整磁碟取用、伺服器狀態、開機自動打開，全部在 App 裡設。
@MainActor
final class SettingsWindow: NSObject, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 300),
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
        let stack = NSStackView(views: [
            disk,
            hint("按「打開系統設定」後，把 Finder 裡選好的 BridgeCLI 拖進「完整磁碟取用」清單、打開開關，再重開一次 BridgeCLI。之後伺服器和裡面的每個 CLI 都跟著有權限。"),
            server, ownerValue, agent,
            login, loginNote,
        ])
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
    }

    func show() {
        refresh()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        timer?.invalidate()
        let t = Timer(timeInterval: 2, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.refresh() } }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }
    func windowWillClose(_ notification: Notification) { timer?.invalidate(); timer = nil }

    func refresh() {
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
        loginNote.stringValue = LoginItem.needsApproval ? "要到「系統設定 › 一般 › 登入項目」打開 BridgeCLI 才會生效。" : ""
    }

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
