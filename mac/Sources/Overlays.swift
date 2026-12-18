import AppKit

extension ScreenGeometry {
    init(_ s: NSScreen) {
        self.init(frame:s.frame,visible:s.visibleFrame,safeTop:s.safeAreaInsets.top,
                  left:s.auxiliaryTopLeftArea?.size,right:s.auxiliaryTopRightArea?.size)
    }
}

// 動態島要從 App 拿的東西（讀畫面、讀回覆、送鍵和字）。都是對 3100（除錯版可換 port）。
struct IslandLink {
    var screen: (String) async -> String? = { _ in nil }          // GET /api/screen?key=
    var reply: (String) async -> String? = { _ in nil }           // GET /api/msgs?key= → 最後一則回覆
    var command: (IslandCommand) async -> String? = { _ in "沒接上" }  // POST；回傳錯誤字，nil＝成功
}

@MainActor
final class Overlays {
    // 每個要放膠囊的螢幕一顆（螢幕索引 → 膠囊）。
    weak var monitor: MonitorMenu?
    private(set) var pills: [Int: IslandPanel] = [:]
    var pill: IslandPanel? { pills.keys.min().flatMap { pills[$0] } }
    private(set) var count = 0
    // 伺服器給的整排；pick＝使用者用左右切到哪一個（nil＝看最急的）。board＝現在畫出來的那一個。
    private(set) var source = IslandBoard.idle
    private(set) var pick: Avatar.Destination?
    var board: IslandBoard { source.focused(on: pick) }
    private var waitingBoard: IslandBoard?   // 打字時先不換內容，打完再換
    private(set) var hover = HoverMachine()
    private var hoverTimer: DispatchWorkItem?
    private var hoveredScreen: Int?
    private(set) var expandedScreen: Int?
    // 展開後讀到的內容
    private(set) var approval: (key: String, prompt: ApprovalPrompt?, loaded: Bool)?
    private(set) var reply: (key: String, text: String?)?
    private var notice: (String, Double)?
    private var focus = FocusKeeper()
    private(set) var editing = false
    private var busy = false
    var link = IslandLink()
    var open: ((Avatar) -> Void)?
    var dismissError: ((String) -> Void)?
    var replied: ((String) -> Void)?       // 送出回覆或打開：這則算看過了
    var refresh: (() -> Void)?             // 按了之後叫 App 早一點重讀清單
    var openSettings: (() -> Void)?        // 展開後標題列的小齒輪
    // 等你數變了就通知（選單列圖示的數字用）。
    var counted: ((Int, Bool) -> Void)?
    private var reportedPill: Bool?
    var pillShown: Bool { !pills.isEmpty }
    var screens: () -> [ScreenGeometry] = { NSScreen.screens.map(ScreenGeometry.init) }
    var reduceMotion: () -> Bool = { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    // 設定頁的三個開關。改了馬上重畫，不用重開 App。
    var prefs = IslandPrefs(.standard) {
        didSet {
            guard prefs != oldValue else { return }
            drawPills()
        }
    }

    func update(board next: IslandBoard, count: Int) {
        if self.count != count { self.count = count; reportedPill = pillShown; counted?(count, pillShown) }
        if editing { waitingBoard = next; return }
        guard next != source else { if expandedScreen != nil { loadDetail(force: true) } else { recheckIcons() }; return }
        let before = board
        source = next
        // 切到的那一個不在了（處理完、關掉）：回到最急的。
        if let p = pick, board.primary?.avatar.destination != p { pick = nil }
        let keyChanged = board.primary?.key != before.primary?.key || board.mode != before.mode
        if keyChanged { notice = nil }
        if board.mode == .idle { hover.collapse(); expandedScreen = nil }
        drawPills()
        if expandedScreen != nil { loadDetail(force: keyChanged) }
    }

    // ── 滑過展開、移開收起 ──
    func pointer(_ inside: Bool, screen: Int) {
        if inside { hoveredScreen = screen }
        hover.pointer(inside, now: ProcessInfo.processInfo.systemUptime)
        scheduleHover()
    }
    private func scheduleHover() {
        hoverTimer?.cancel()
        guard let deadline = hover.deadline else { return }
        let task = DispatchWorkItem { [weak self] in self?.hoverTick() }
        hoverTimer = task
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, deadline - ProcessInfo.processInfo.systemUptime) + 0.005, execute: task)
    }
    private func hoverTick() {
        let changed = hover.tick(now: ProcessInfo.processInfo.systemUptime, allowed: board.mode != .idle)
        if changed {
            expandedScreen = hover.expanded ? (hoveredScreen ?? pills.keys.min()) : nil
            if hover.expanded { loadDetail(force: true) } else { endEditing(); notice = nil }
            drawPills()
        }
        scheduleHover()
    }
    // 給除錯驅動和自拍用：等同滑鼠進出（照樣等 0.3／0.1 秒）。
    func debugPointer(_ inside: Bool) { pointer(inside, screen: pills.keys.min() ?? 0) }
    func collapseNow() {
        hover.collapse()
        hoverTimer?.cancel()
        expandedScreen = nil
        endEditing()
        drawPills()
    }

    // ── 展開後要讀的內容 ──
    private func loadDetail(force: Bool) {
        guard let item = board.primary, let key = item.key else { return }
        switch board.mode {
        case .approval:
            if !force, approval?.key == key { return }
            if approval?.key != key { approval = (key, nil, false); drawPills() }
            Task { @MainActor in
                let text = await link.screen(key)
                guard board.primary?.key == key, board.mode == .approval else { return }
                let p = text.flatMap(ApprovalPrompt.parse)
                if approval?.key == key, approval?.loaded == true, approval?.prompt == p { return }
                approval = (key, p, true)
                drawPills()
            }
        case .question, .replied:
            if reply?.key == key, !force || reply?.text != nil { return }
            if reply?.key != key { reply = (key, nil) }
            Task { @MainActor in
                let text = await link.reply(key)
                guard board.primary?.key == key else { return }
                if reply?.key == key, reply?.text == text { return }
                reply = (key, text)
                drawPills()
            }
        default: break
        }
    }

    func scene(for screen: Int, geometry g: ScreenGeometry) -> IslandScene {
        var s = IslandScene(board: board, expanded: expandedScreen == screen && board.mode != .idle, notch: g.anchor.width, bar: g.bar)
        s.room = MenuBarRoom.room(on: g, icons: icons)
        if let key = board.primary?.key {
            if board.mode == .approval, approval?.key == key { s.approval = approval?.prompt; s.approvalLoaded = approval?.loaded ?? false }
            if board.mode == .question || board.mode == .replied, reply?.key == key { s.reply = reply?.text }
        }
        if let n = notice, ProcessInfo.processInfo.systemUptime - n.1 < 8 { s.notice = n.0 }
        return s
    }

    // ── 讓位：選單列上別的 App 的小圖示 ──
    // 每次畫膠囊前重讀一次（清單每 5 秒輪一次也會順便看圖示有沒有變）。自己的膠囊不算圖示；
    // BridgeCLI 自己在選單列的圖示要算（也不能蓋）。
    private(set) var icons: [CGRect] = []
    var readIcons: (Set<Int>) -> [CGRect] = { skip in
        let raw = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
        let windows = raw.compactMap { d -> MenuBarRoom.Window? in
            guard let layer = d[kCGWindowLayer as String] as? Int, layer == MenuBarRoom.statusLayer,
                  let n = d[kCGWindowNumber as String] as? Int,
                  let b = d[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { return nil }
            return MenuBarRoom.Window(number: n, layer: layer, bounds: r)
        }
        let primary = NSScreen.screens.first?.frame.height ?? 0
        return MenuBarRoom.icons(windows, skip: skip, primaryHeight: primary)
    }
    private func ownWindows() -> Set<Int> { Set(pills.values.map(\.windowNumber)) }
    // 圖示變了才重畫（給輪詢用）。
    func recheckIcons() {
        let now = readIcons(ownWindows())
        if now != icons, !pills.isEmpty { drawPills() }
    }

    // 螢幕換了（插拔外接螢幕、改解析度）也走這裡。
    func drawPills() {
        let all = screens()
        icons = readIcons(ownWindows())
        let wanted = Set(Island.screens(all, prefs: prefs, active: board.mode != .idle))
        for (i, b) in pills where !wanted.contains(i) { b.orderOut(nil); pills[i] = nil }
        if let e = expandedScreen, !wanted.contains(e) { expandedScreen = nil; hover.collapse() }
        for i in wanted.sorted() {
            let panel = pills[i] ?? makePanel(i)
            let s = scene(for: i, geometry: all[i])
            var flat = s; flat.expanded = false
            let fit = Surface.fit(flat)
            // 收合時照兩耳實際寬度放（只長在左邊時外框往左挪）；展開時照舊以瀏海為中心。
            let f = Island.frame(on: all[i], size: Surface.island(s).size, shift: s.expanded ? 0 : fit.shift)
            panel.apply(s, frame: f, compactX: all[i].anchor.minX - fit.left, reduceMotion: reduceMotion())
        }
        if reportedPill != pillShown { reportedPill = pillShown; counted?(count, pillShown) }
    }
    private func makePanel(_ i: Int) -> IslandPanel {
        let p = IslandPanel()
        if let monitor {
            let menu = NSMenu()
            monitor.attach(menu)
            p.root.menu = menu
            p.compactArt.menu = menu
            p.expandedArt.menu = menu
        }
        p.onPointer = { [weak self] inside in self?.pointer(inside, screen: i) }
        p.onControl = { [weak self] c in self?.perform(c) }
        p.onStep = { [weak self] d in self?.step(d) }
        p.onSubmit = { [weak self] text in self?.submit(text) }
        p.onCancel = { [weak self] in self?.collapseNow() }
        p.onKey = { [weak self, weak p] key in
            guard let self else { return }
            if key {
                // 點進輸入框：記下原本在前面的 App，打字時不收起。
                self.focus.take(frontmost: NSWorkspace.shared.frontmostApplication?.processIdentifier, me: getpid())
                self.editing = true
                self.hover.locked = true
            } else if self.editing {
                // 點到別的地方：不打了。
                self.editing = false
                self.hover.locked = false
                _ = self.focus.release(appActive: false)
                if let b = self.waitingBoard { self.waitingBoard = nil; self.update(board: b, count: self.count) }
                self.scheduleHover()
            }
            _ = p
        }
        pills[i] = p
        return p
    }
    // 送出或收起：把鍵盤還給原本的 App。
    private func endEditing() {
        guard editing || focus.holding else { return }
        editing = false
        hover.locked = false
        let back = focus.release(appActive: NSApp.isActive)
        for p in pills.values where p.isKeyWindow {
            p.makeFirstResponder(nil)
            // 面板不再接鍵盤：拿下來再放回去（不拿前景）。
            p.orderOut(nil)
            p.orderFrontRegardless()
        }
        if case .activate(let pid) = back { NSRunningApplication(processIdentifier: pid)?.activate() }
        if let b = waitingBoard { waitingBoard = nil; source = b; if let p = pick, board.primary?.avatar.destination != p { pick = nil }; if board.mode == .idle { expandedScreen = nil; hover.collapse() } }
    }

    // ── 按鈕 ──
    private func say(_ text: String) {
        notice = (text, ProcessInfo.processInfo.systemUptime)
        drawPills()
    }
    // 左右切換（箭頭、觸控板左右滑、滾輪）。打字時不切，免得回覆送錯對話。
    func step(_ delta: Int) {
        guard !editing, delta != 0, let dest = board.step(delta) else { return }
        pick = dest
        notice = nil
        drawPills()
        if expandedScreen != nil { loadDetail(force: true) }
    }
    func perform(_ c: IslandControl) {
        let items = board.items
        switch c {
        case .prev: step(-1)
        case .next: step(1)
        case .open(let i), .row(let i):
            guard items.indices.contains(i) else { return }
            let a = items[i].avatar
            if let k = items[i].key { replied?(k) }
            collapseNow()
            open?(a)
        case .settings:
            collapseNow()
            openSettings?()
        case .dismiss:
            guard let it = board.primary else { return }
            dismissError?(it.errorID)
            collapseNow()
        case .stop(let i):
            guard items.indices.contains(i), let key = items[i].key, !busy else { return }
            busy = true
            Task { @MainActor in
                defer { busy = false }
                if let err = await link.command(.key(key, "esc")) { say("停不下來：" + err) } else { say("已叫它停下") ; refresh?() }
            }
        case .allow, .deny:
            guard let item = board.primary, let key = item.key, item.canType, !busy else { return }
            let shown = approval?.key == key ? approval?.prompt : nil
            busy = true
            Task { @MainActor in
                defer { busy = false }
                // 送之前再抓一次畫面，跟剛剛顯示的一樣才按。
                let now = (await link.screen(key)).flatMap(ApprovalPrompt.parse)
                guard let k = ApprovalGuard.key(allow: c == .allow, shown: shown, now: now) else {
                    approval = (key, now, true)
                    say("CLI 的畫面變了，沒有按。看清楚再按一次。")
                    return
                }
                if let err = await link.command(.key(key, k)) { say("沒送出去：" + err); return }
                approval = nil
                collapseNow()
                refresh?()
            }
        }
    }
    func submit(_ text: String) {
        guard let item = board.primary, let key = item.key, !busy else { return }
        busy = true
        Task { @MainActor in
            defer { busy = false }
            if let err = await link.command(.send(key, text)) { say("沒送出去：" + err); return }
            for p in pills.values { p.field.stringValue = "" }
            replied?(key)
            collapseNow()
            refresh?()
        }
    }

    func stop() {
        hoverTimer?.cancel()
        pills.values.forEach { $0.orderOut(nil) }
        pills = [:]
    }
}
