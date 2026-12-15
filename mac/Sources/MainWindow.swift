import AppKit
import WebKit

// 主視窗：一般的 Mac 視窗（Dock 有圖示、可縮放、記住大小位置），內容是完整的 3100 BridgeCLI 網頁。
// 用 App 的預設資料區（WKWebsiteDataStore.default），Cookie、草稿、設定存在 App 裡。
@MainActor
final class MainWindow: NSObject, NSWindowDelegate {
    let browser = Browser(verification: false)
    let window: NSWindow
    private let message = NSTextField(wrappingLabelWithString: "")
    private lazy var retry = Control("重新連線") { [weak self] in self?.retryHook?(); self?.browser.reload() }
    var retryHook: (() -> Void)?
    private var started = false
    var onShown: (() -> Void)?
    // 主畫面上方的警告列：權限沒算在 BridgeCLI 頭上時出現。
    let banner = NSTextField(wrappingLabelWithString: "")
    private let bannerBox = NSView()
    private(set) var warning: String?

    override init() {
        window = NSWindow(contentRect: NSRect(origin: .zero, size: MainWindowLayout.size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        super.init()
        window.title = "BridgeCLI"
        window.minSize = MainWindowLayout.minimum
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = [.managed, .fullScreenPrimary]
        window.delegate = self
        let root = NSView()
        root.wantsLayer = true
        browser.web.autoresizingMask = [.width, .height]
        root.addSubview(browser.web)
        message.alignment = .center
        message.font = .systemFont(ofSize: 15)
        message.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
        retry.bezelStyle = .rounded
        retry.isBordered = true
        retry.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
        root.addSubview(message)
        root.addSubview(retry)
        bannerBox.wantsLayer = true
        bannerBox.layer?.backgroundColor = NSColor.systemOrange.withAlphaComponent(0.18).cgColor
        bannerBox.autoresizingMask = [.width, .minYMargin]
        banner.font = .systemFont(ofSize: 13, weight: .medium)
        banner.textColor = .labelColor
        bannerBox.addSubview(banner)
        root.addSubview(bannerBox)
        bannerBox.isHidden = true
        window.contentView = root
        browser.web.frame = root.bounds
        layoutFailure()
        showFailure(nil)
        browser.failure = { [weak self] text in self?.showFailure(text) }
        if !window.setFrameUsingName(MainWindowLayout.autosave) { window.center() }
        window.setFrameAutosaveName(MainWindowLayout.autosave)
    }

    func setWarning(_ text: String?) {
        guard text != warning else { return }
        warning = text
        banner.stringValue = text ?? ""
        bannerBox.isHidden = text == nil
        layoutBanner()
    }
    private func layoutBanner() {
        guard let b = window.contentView?.bounds else { return }
        let h: CGFloat = warning == nil ? 0 : 44
        bannerBox.frame = CGRect(x: 0, y: b.height - h, width: b.width, height: h)
        banner.frame = CGRect(x: 16, y: 6, width: b.width - 32, height: 32)
        browser.web.frame = CGRect(x: 0, y: 0, width: b.width, height: b.height - h)
    }
    func windowDidResize(_ notification: Notification) { layoutBanner() }
    private func layoutFailure() {
        guard let b = window.contentView?.bounds else { return }
        message.frame = CGRect(x: 24, y: b.midY, width: b.width - 48, height: 52)
        retry.frame = CGRect(x: b.midX - 60, y: b.midY - 44, width: 120, height: 32)
    }
    private func showFailure(_ text: String?) {
        layoutFailure()
        message.stringValue = text ?? ""
        message.isHidden = text == nil
        retry.isHidden = text == nil
        browser.web.isHidden = text != nil
    }

    // activate：只有使用者在 App 裡明確要打開（選單、通知）才搶前景；
    // 打開 App、點 Dock 這類系統事件交給系統決定要不要帶到前景。
    func show(activate: Bool = true, front: Bool? = nil) {
        if !started { started = true; browser.start() }
        if window.isMiniaturized { window.deminiaturize(nil) }
        if front ?? (activate || NSApp.isActive) { window.makeKeyAndOrderFront(nil) } else { window.orderBack(nil) }
        if activate { NSApp.activate(ignoringOtherApps: true) }
        onShown?()
    }
    func windowDidDeminiaturize(_ notification: Notification) { onShown?() }
    var isVisible: Bool { window.isVisible && !window.isMiniaturized }
    // 3100 剛起來（App 讀到清單了），主視窗若還停在斷線畫面就重載。
    func revive() { if started { browser.reviveIfNeeded() } }
    func reload() { if started { browser.reload() } else { show() } }
    func open(_ avatar: Avatar) { show(); browser.open(avatar) }
    func openLogin(_ id: String?) { show(); browser.openLogin(id) }
}

// 網頁裡 3100 同源的新視窗（圖片、檔案預覽）：在 App 內開一個小視窗，跟主視窗共用同一份資料。
@MainActor
final class PopupWindows: NSObject, NSWindowDelegate, WKNavigationDelegate {
    private var windows: [NSWindow] = []
    weak var ui: WKUIDelegate?
    func make(_ configuration: WKWebViewConfiguration, _ request: URLRequest) -> WKWebView {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 700),
                         styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.title = request.url?.lastPathComponent.removingPercentEncoding ?? "BridgeCLI"
        w.delegate = self
        let web = WKWebView(frame: w.contentView!.bounds, configuration: configuration)
        web.autoresizingMask = [.width, .height]
        web.uiDelegate = ui
        web.navigationDelegate = self
        w.contentView?.addSubview(web)
        windows.append(w)
        w.cascadeTopLeft(from: NSPoint(x: 80 + 24 * CGFloat(windows.count % 8), y: NSScreen.main.map { $0.visibleFrame.maxY - 60 } ?? 800))
        w.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        return web
    }
    var count: Int { windows.count }
    // 小視窗也照同一套：留在 3100，外部網址交給預設瀏覽器，其他不開。
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame ?? true else { decisionHandler(.allow); return }
        switch NavPolicy.mainFrame(action.request.url, local: Server.local) {
        case .allow, .popup: decisionHandler(.allow)
        case .external: if let url = action.request.url { NSWorkspace.shared.open(url) }; decisionHandler(.cancel)
        case .drop: decisionHandler(.cancel)
        }
    }
    func windowWillClose(_ notification: Notification) {
        windows.removeAll { $0 === notification.object as? NSWindow }
    }
}
