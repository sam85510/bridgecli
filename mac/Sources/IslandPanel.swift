import AppKit
import QuartzCore

// 畫 Surface 的一層。動態島分兩層：收合那條、展開的內容，才能各自淡入淡出。
final class SurfaceView: NSView {
    var surface: Surface? { didSet { needsDisplay = true } }
    var part: Surface.Part? = nil
    var background = true
    var hover: Int? { didSet { if oldValue != hover { needsDisplay = true } } }
    override var isFlipped: Bool { false }
    override func draw(_ dirtyRect: NSRect) {
        guard let c = NSGraphicsContext.current?.cgContext else { return }
        surface?.draw(in: c, height: bounds.height, dark: true, hover: hover, background: background, part: part)
    }
}

// 回覆輸入框：Enter 送出、Esc 收起。
final class ReplyField: NSTextField {
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

// 一個螢幕一顆動態島。不搶前景（nonactivatingPanel）；只有點進輸入框才暫時變成接鍵盤的視窗。
final class IslandPanel: NSPanel, NSTextFieldDelegate {
    let root = IslandRoot()
    let compactArt = SurfaceView()
    let expandedArt = SurfaceView()
    let field = ReplyField()
    private(set) var controls: [(IslandControl, Control)] = []
    private(set) var scene: IslandScene?
    private(set) var isExpandedShown = false
    var onControl: ((IslandControl) -> Void)?
    var onSubmit: ((String) -> Void)?
    var onCancel: (() -> Void)?
    var onPointer: ((Bool) -> Void)?
    var onKey: ((Bool) -> Void)?
    var onStep: ((Int) -> Void)?           // 左右滑、滾輪：-1 前一個、+1 下一個
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    // 瀏海膠囊要蓋在選單列那一條上，不讓系統把它往下推到選單列下面。
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    init() {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isFloatingPanel = true
        becomesKeyOnlyIfNeeded = true   // 點按鈕不拿鍵盤；點輸入框才拿
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        level = .statusBar
        hidesOnDeactivate = false
        isMovable = false
        isReleasedWhenClosed = false
        animationBehavior = .none
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        contentView = root
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor.black.cgColor
        root.layer?.masksToBounds = true
        root.layer?.cornerCurve = .continuous
        // 上緣貼齊螢幕頂：只圓下面兩個角（圖層座標 minY 在下）。
        root.layer?.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        root.pointer = { [weak self] inside in self?.onPointer?(inside) }
        root.moved = { [weak self] p in self?.trackHover(p) }
        root.stepped = { [weak self] d in self?.onStep?(d) }
        for v in [compactArt, expandedArt] {
            v.background = false
            v.wantsLayer = true
            v.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin]   // 貼頂、置中
            root.addSubview(v)
        }
        compactArt.part = .compact
        expandedArt.part = .expanded
        expandedArt.alphaValue = 0
        field.delegate = self
        field.isBordered = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.textColor = .white
        field.font = .systemFont(ofSize: 13)
        field.placeholderAttributedString = NSAttributedString(string: "回覆…（Enter 送出）",
            attributes: [.foregroundColor: NSColor(white: 1, alpha: 0.45), .font: NSFont.systemFont(ofSize: 13)])
        field.cell?.isScrollable = true
        field.cell?.wraps = false
        field.cell?.usesSingleLineMode = true
        field.isHidden = true
        expandedArt.addSubview(field)
        NotificationCenter.default.addObserver(self, selector: #selector(keyChanged(_:)), name: NSWindow.didBecomeKeyNotification, object: self)
        NotificationCenter.default.addObserver(self, selector: #selector(keyChanged(_:)), name: NSWindow.didResignKeyNotification, object: self)
    }
    @objc private func keyChanged(_ n: Notification) { onKey?(n.name == NSWindow.didBecomeKeyNotification) }

    private func trackHover(_ p: NSPoint) {
        let q = expandedArt.convert(p, from: root)
        expandedArt.hover = isExpandedShown ? controls.firstIndex { $0.1.frame.contains(q) } : nil
    }

    // 換內容。frame：螢幕座標。animate：要不要照 IslandMotion 做動畫。
    // compactX：收合那條左邊緣在螢幕上的 x（讓位：只長在左邊時，收合那條不在外框正中間）。
    func apply(_ s: IslandScene, frame: CGRect, compactX: CGFloat? = nil, reduceMotion: Bool) {
        let wasExpanded = isExpandedShown
        let expanding = s.expanded && s.board.mode != .idle
        scene = s
        var flat = s; flat.expanded = false
        let compact = Surface.island(flat)
        let full = Surface.island(s)
        compactArt.surface = compact
        // 收合那條永遠放在最上面中間（展開時淡掉）。
        let cs = compact.size
        // 展開內容用自己的尺寸，放在最上面中間；收合時也留著（透明），動畫時才不用重排。
        let es = expanding ? full.size : (expandedArt.surface?.size ?? cs)
        if expanding { expandedArt.surface = full }
        layoutArt(windowSize: frame.size, compact: cs, expanded: es, compactX: compactX.map { $0 - (isVisible ? self.frame.minX : frame.minX) })
        if expanding { placeControls(full) } else if !wasExpanded { placeControls(nil) }
        let current = self.frame
        let changedState = wasExpanded != expanding
        isExpandedShown = expanding
        if !isVisible {
            setFrame(frame, display: true)
            root.layer?.cornerRadius = full.radius
            compactArt.alphaValue = expanding ? 0 : 1
            expandedArt.alphaValue = expanding ? 1 : 0
            alphaValue = reduceMotion ? 0 : 1
            orderFrontRegardless()
            if reduceMotion { NSAnimationContext.runAnimationGroup { $0.duration = IslandMotion.fade; animator().alphaValue = 1 } }
            return
        }
        guard changedState else {
            // 同一個狀態、內容變了：大小不同就順順地換過去。
            if current != frame {
                NSAnimationContext.runAnimationGroup { ctx in
                    ctx.duration = reduceMotion ? 0 : 0.25
                    ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1, 0.36, 1)
                    animator().setFrame(frame, display: true)
                }
            }
            if !expanding { placeControls(nil) }
            return
        }
        let m = IslandMotion.plan(expanding: expanding, reduceMotion: reduceMotion)
        let radius = full.radius
        if m.resize == 0 {
            // 減少動態效果：外框直接換，只做淡入淡出。
            setFrame(frame, display: true)
            root.layer?.cornerRadius = radius
            (expanding ? expandedArt : compactArt).alphaValue = 0
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = m.fadeIn
                compactArt.animator().alphaValue = expanding ? 0 : 1
                expandedArt.animator().alphaValue = expanding ? 1 : 0
            }
            if !expanding { placeControls(nil) }
            return
        }
        let curve = CAMediaTimingFunction(controlPoints: IslandMotion.curve[0], IslandMotion.curve[1], IslandMotion.curve[2], IslandMotion.curve[3])
        let corner = CABasicAnimation(keyPath: "cornerRadius")
        corner.fromValue = root.layer?.cornerRadius
        corner.toValue = radius
        corner.duration = m.resize
        corner.timingFunction = curve
        root.layer?.add(corner, forKey: "corner")
        root.layer?.cornerRadius = radius
        if expanding {
            NSAnimationContext.runAnimationGroup { ctx in ctx.duration = 0.12; compactArt.animator().alphaValue = 0 }
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = m.resize
                ctx.timingFunction = curve
                animator().setFrame(frame, display: true)
            }
            // 內容晚約 90ms 才淡入。
            DispatchQueue.main.asyncAfter(deadline: .now() + m.delay) { [weak self] in
                guard let self, self.isExpandedShown else { return }
                NSAnimationContext.runAnimationGroup { ctx in ctx.duration = m.fadeIn; self.expandedArt.animator().alphaValue = 1 }
            }
        } else {
            NSAnimationContext.runAnimationGroup { ctx in ctx.duration = 0.1; expandedArt.animator().alphaValue = 0 }
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = m.resize
                ctx.timingFunction = curve
                animator().setFrame(frame, display: true)
            }, completionHandler: { [weak self] in
                guard let self, !self.isExpandedShown else { return }
                self.placeControls(nil)
            })
            DispatchQueue.main.asyncAfter(deadline: .now() + m.resize * 0.45) { [weak self] in
                guard let self, !self.isExpandedShown else { return }
                NSAnimationContext.runAnimationGroup { ctx in ctx.duration = m.fadeIn; self.compactArt.animator().alphaValue = 1 }
            }
        }
    }
    private func layoutArt(windowSize: CGSize, compact: CGSize, expanded: CGSize, compactX: CGFloat? = nil) {
        // 用目前（動畫前）的外框排，autoresizing 會讓它們跟著外框貼頂置中。
        let w = isVisible ? frame.width : windowSize.width, h = isVisible ? frame.height : windowSize.height
        let cx = compactX ?? ((w - compact.width) / 2)
        compactArt.frame = CGRect(x: cx.rounded(), y: h - compact.height, width: compact.width, height: compact.height)
        expandedArt.frame = CGRect(x: ((w - expanded.width) / 2).rounded(), y: h - expanded.height, width: expanded.width, height: expanded.height)
    }
    private func placeControls(_ s: Surface?) {
        let list = s?.controls ?? []
        let rects = s?.buttons(height: s?.size.height ?? 0) ?? []
        // 同一組按鈕就只挪位置，不重建（滑鼠停在上面時不閃）。
        if controls.map(\.0) != list {
            controls.forEach { $0.1.removeFromSuperview() }
            controls = list.map { c in
                let b = Control(c.label) { [weak self] in self?.onControl?(c) }
                b.isTransparent = true
                expandedArt.addSubview(b)
                return (c, b)
            }
            expandedArt.hover = nil
        }
        for (i, r) in rects.enumerated() where controls.indices.contains(i) { controls[i].1.frame = r }
        if let r = s?.input(height: s?.size.height ?? 0) {
            field.frame = r.insetBy(dx: 10, dy: 7).offsetBy(dx: 0, dy: -1)
            field.isHidden = false
        } else {
            field.isHidden = true
        }
    }
    // 按鈕的字（除錯驅動、測試用）
    var buttonLabels: [String] { controls.map(\.0.label) }
    func press(_ label: String) -> Bool {
        guard let b = controls.first(where: { $0.0.label == label || $0.1.title == label })?.1 else { return false }
        b.performClick(nil)
        return true
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if selector == #selector(NSResponder.insertNewline(_:)) {
            let text = field.stringValue
            if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { onSubmit?(text) }
            return true
        }
        if selector == #selector(NSResponder.cancelOperation(_:)) { onCancel?(); return true }
        return false
    }
}

// 黑色外框（跟瀏海連成一塊）。滑過、移開都回報。
final class IslandRoot: NSView {
    var pointer: ((Bool) -> Void)?
    var moved: ((NSPoint) -> Void)?
    private var tracking: NSTrackingArea?
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.inVisibleRect, .activeAlways, .mouseEnteredAndExited, .mouseMoved], owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }
    override func mouseEntered(with event: NSEvent) { pointer?(true) }
    override func mouseExited(with event: NSEvent) { pointer?(false); moved?(NSPoint(x: -1, y: -1)) }
    override func mouseMoved(with event: NSEvent) { moved?(convert(event.locationInWindow, from: nil)) }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    // 觸控板左右滑、滾輪：切前一個／下一個（慣性那段不算）。
    var stepped: ((Int) -> Void)?
    private var swipe = SwipeStepper()
    override func scrollWheel(with event: NSEvent) {
        guard event.momentumPhase.isEmpty else { return }
        let d = swipe.feed(dx: event.scrollingDeltaX, dy: event.scrollingDeltaY, precise: event.hasPreciseScrollingDeltas,
                           ended: event.phase.contains(.ended) || event.phase.contains(.cancelled), now: event.timestamp)
        if d != 0 { stepped?(d) }
    }
}
