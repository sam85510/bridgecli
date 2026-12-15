import AppKit
import WebKit

// 唯一的網路出口。網頁只讀取此處快取的清單，避免隱藏 WebView 限速或重複輪詢。
private final class RejectRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

final class LocalFeed: NSObject, WKScriptMessageHandlerWithReply {
    let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpShouldSetCookies = false
        config.connectionProxyDictionary = [:]
        return URLSession(configuration:config,delegate:RejectRedirect(),delegateQueue:nil)
    }()
    let verification: Bool
    var cachedList: String?
    init(verification: Bool) { self.verification = verification }
    func get(_ path: String) async throws -> Data {
        let request = try Server.request(path)
        let (data, response) = try await session.data(for:request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return data
    }
    @MainActor func userContentController(_ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let path = message.body as? String else { replyHandler(nil,"唯讀"); return }
        switch path {
        case "/api/list":
            replyHandler(cachedList,cachedList == nil ? "連線中" : nil)
        case "/api/caps":
            // 使用唯讀清單需要的最少功能資訊。伺服器的其他功能設定不影響清單。
            replyHandler(#"{"accounts":[],"workspaces":[],"scheduleModes":{},"appName":"BridgeCLI"}"#,nil)
        default:
            if !verification && (path.hasPrefix("/api/msgs?") || path.hasPrefix("/api/pend/screen?")) {
                Task { @MainActor in
                    do { replyHandler(String(decoding:try await get(path),as:UTF8.self),nil) }
                    catch { replyHandler(nil,error.localizedDescription) }
                }
            } else {
                replyHandler(#"{"list":[],"items":[],"queue":[],"text":""}"#,nil)
            }
        }
    }
}

@MainActor
final class Browser: NSObject, WKNavigationDelegate, WKUIDelegate {
    let web: TypingWebView
    let feed: LocalFeed
    var received: ((Inbox?, String?) -> Void)?
    var failure: ((String?) -> Void)?
    // 3100 同源的新視窗（圖片、檔案）在 App 內另開小視窗。
    var popup: ((WKWebViewConfiguration, URLRequest) -> WKWebView?)?
    private var queued: Avatar?
    private var ready = false
    private var polling = false
    private var loading = false
    private var verification: Bool { feed.verification }
    var isReady: Bool { ready }

    // 一般模式：跟 Chrome 開 http://127.0.0.1:3100/ 一樣，網頁自己打字、送出、上傳、語音，Cookie 存在 App 的持久資料區。
    // 原生程式只另外 GET /api/list 算等你數、動態島和系統通知（動態島共用這個 session）。
    // 驗證模式（--verify-readonly）：照舊載入隔離的內建網頁，頁內禁止連網。
    init(verification: Bool) {
        feed = LocalFeed(verification:verification)
        let config = WKWebViewConfiguration()
        if verification {
            config.websiteDataStore = .nonPersistent()
            config.userContentController.addScriptMessageHandler(feed,contentWorld:.page,name:"readLocal")
        } else {
            config.websiteDataStore = .default()
            config.mediaTypesRequiringUserActionForPlayback = []
            if SnapshotMode.folder != nil {
                config.preferences.javaScriptCanOpenWindowsAutomatically = true
                config.userContentController.addUserScript(WKUserScript(source:SnapshotMode.guardScript,
                    injectionTime:.atDocumentStart,forMainFrameOnly:true))
            }
        }
        web = TypingWebView(frame:.zero,configuration:config)
        super.init()
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = false
        // 網頁檢查器只在除錯／自拍時開。
        if #available(macOS 13.3, *) { web.isInspectable = DebugMode.on }
    }
    // 一般模式開 App 就載入正式網頁；驗證模式等第一次讀到清單才載入隔離頁。
    func start() { if !verification { loadPage() } }
    func reviveIfNeeded() { if !verification && !ready && !loading { loadPage() } }
    func reload() {
        if verification { loadPage() }
        else { ready = false; loading = false; loadPage() }
        poll()
    }
    func loadPage() {
        guard !loading else { return }
        if !verification {
            loading = true
            ready = false
            web.load(URLRequest(url:Server.local,cachePolicy:.useProtocolCachePolicy,timeoutInterval:15))
            return
        }
        guard let file = Bundle.main.url(forResource:"index",withExtension:"html"),
              let html = try? String(contentsOf:file,encoding:.utf8), html.contains("<head>") else {
            failure?("無法載入內建清單。")
            return
        }
        loading = true
        ready = false
        let isolation = """
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">
        <style>
        #plus,#viewBtn,#artifactBtn,#bell,#composer,#seg,#mdl,#keyrow,#wait .row,#wakeBtn,
        #pendKill,[data-pk],.brand img,.setup,.swipeActions { display:none!important }
        </style>
        <script>
        \(Inbox.readOnlyScript)
        </script>
        """
        let page = html
            .replacingOccurrences(of:#"<link\b[^>]*>|<script[^>]*\bsrc=[^>]*></script>"#,with:"",options:.regularExpression)
            .replacingOccurrences(of:"<head>",with:"<head>"+isolation)
            .replacingOccurrences(of:"__BRIDGE_APP_NAME__",with:"BridgeCLI")
        web.loadHTMLString(page,baseURL:URL(string:"https://sidebar.invalid/"))
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if verification {
            let local = url?.scheme == "about" || url?.host == "sidebar.invalid"
            decisionHandler(local && action.request.httpMethod == "GET" && action.navigationType == .other ? .allow : .cancel)
            return
        }
        // 子框架（網頁裡嵌的東西）照網頁原本的行為。主畫面只留在 3100，其他網址交給預設瀏覽器。
        guard action.targetFrame?.isMainFrame ?? true, webView === web else { decisionHandler(.allow); return }
        switch NavPolicy.mainFrame(url, local: Server.local) {
        case .allow, .popup: decisionHandler(.allow)
        case .external: if let url { NSWorkspace.shared.open(url) }; decisionHandler(.cancel)
        case .drop: decisionHandler(.cancel)
        }
    }
    // target=_blank 的連結（檔案、圖片、外部網址）用預設瀏覽器開。
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard !verification else { return nil }
        switch NavPolicy.newWindow(action.request.url, local: Server.local) {
        case .popup: return popup?(configuration, action.request)
        case .external: if let url = action.request.url { NSWorkspace.shared.open(url) }; return nil
        default: return nil
        }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard !verification else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        NSApp.activate(ignoringOtherApps:true)
        panel.begin { completionHandler($0 == .OK ? panel.urls : nil) }
    }
    private func alert(_ text: String, buttons: [String], field: NSTextField? = nil) -> Bool {
        let a = NSAlert()
        a.messageText = "BridgeCLI"
        a.informativeText = text
        buttons.forEach { a.addButton(withTitle:$0) }
        a.accessoryView = field
        NSApp.activate(ignoringOtherApps:true)
        return a.runModal() == .alertFirstButtonReturn
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        if !verification { _ = alert(message,buttons:["好"]) }
        completionHandler()
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(!verification && alert(message,buttons:["好","取消"]))
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard !verification else { completionHandler(nil); return }
        let field = NSTextField(frame:NSRect(x:0,y:0,width:260,height:24))
        field.stringValue = defaultText ?? ""
        completionHandler(alert(prompt,buttons:["好","取消"],field:field) ? field.stringValue : nil)
    }
    // 麥克風：只對 3100 本機網頁直接允許（網頁這層不再問；系統層第一次仍會問 BridgeCLI 能不能用麥克風）。
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let local = origin.host == Server.local.host && origin.port == Server.local.port
        decisionHandler(!verification && local ? .grant : .deny)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loading = false
        ready = true
        failure?(nil)
        if let avatar = queued { queued = nil; open(avatar) }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { disconnected(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { disconnected(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        disconnected(nil)
        if !verification { loadPage() }
    }
    private func disconnected(_ error: Error?) {
        // 被網頁自己取消的跳轉（例如外部連結改用瀏覽器開）不算斷線。
        if let e = error as NSError?, e.domain == NSURLErrorDomain, e.code == NSURLErrorCancelled { loading = false; return }
        if let e = error as NSError?, e.domain == "WebKitErrorDomain", e.code == 102 { loading = false; return }
        ready = false
        loading = false
        failure?(verification ? "清單載入失敗，請重新連線。" : "連不到本機 BridgeCLI 網頁（3100）。\n" + (error?.localizedDescription ?? ""))
    }
    func poll() {
        guard !verification, !polling else { return }
        polling = true
        Task { @MainActor in
            defer { polling = false }
            do { try accept(try await feed.get("/api/list")) }
            catch { received?(nil,"讀不到清單") }
        }
    }
    @discardableResult func accept(_ raw: Data) throws -> Inbox {
        let data = Inbox.repairingSurrogates(raw)
        let inbox = try JSONDecoder().decode(Inbox.self,from:data)
        received?(inbox,nil)
        if verification {
            feed.cachedList = String(decoding:data,as:UTF8.self)
            failure?(nil)
            if !ready && !loading { loadPage() }
            else if ready { web.evaluateJavaScript("void refresh()") }
        } else if !ready && !loading {
            // 3100 恢復了但網頁還停在斷線畫面，自動重載一次。
            loadPage()
        }
        return inbox
    }
    // 打開網頁的「帳號登入」：有 id 就直接開那個帳號的登入畫面；沒有就停在清單（下面有加帳號）。
    static let loginScript = """
        if (typeof loginPaint === 'function' && typeof sh === 'function') {
            await loginPaint(); sh('loginSheet', true);
            if (id && typeof loginOpen === 'function') { try { await loginOpen(id); } catch (e) { } }
        }
        """
    func openLogin(_ id: String?, tries: Int = 0) {
        guard ready else {
            if tries < 10 { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.openLogin(id, tries: tries + 1) } }
            return
        }
        web.callAsyncJavaScript(Self.loginScript, arguments:["id":id ?? ""],in:nil,in:.page,completionHandler:nil)
    }
    func open(_ avatar: Avatar) {
        guard ready else { queued = avatar; return }
        let target = avatar.destination
        web.callAsyncJavaScript(target.script, arguments:["id":target.argument],in:nil,in:.page,completionHandler:nil)
    }
}
