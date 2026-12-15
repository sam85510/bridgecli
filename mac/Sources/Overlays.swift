import AppKit

private final class Artwork: NSView {
    var surface: Surface? { didSet { needsDisplay = true } }
    var hover: Int? { didSet { if oldValue != hover { needsDisplay = true } } }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        needsDisplay = true
    }
    override func draw(_ dirtyRect: NSRect) {
        guard let c = NSGraphicsContext.current?.cgContext else { return }
        surface?.draw(in:c, height:bounds.height, dark:effectiveAppearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua, hover:hover)
    }
}

final class MaterialView: NSVisualEffectView {
    private let art = Artwork()
    private var controls: [Control] = []
    private var tracking: NSTrackingArea?
    var pointer: ((Bool) -> Void)?
    override init(frame: NSRect) {
        super.init(frame: frame)
        state = .active
        material = .popover
        blendingMode = .behindWindow
        wantsLayer = true
        layer?.masksToBounds = true
        layer?.cornerCurve = .continuous
        addSubview(art)
    }
    required init?(coder: NSCoder) { fatalError() }
    func show(_ surface: Surface, buttons: [Control]) {
        art.surface = surface
        layer?.cornerRadius = surface.radius
        controls.filter { !buttons.contains($0) }.forEach { $0.removeFromSuperview() }
        controls = buttons
        for b in buttons where b.superview == nil {
            b.isTransparent = true
            addSubview(b)
        }
        needsLayout = true
    }
    override func layout() {
        super.layout()
        art.frame = bounds
        guard let surface = art.surface else { return }
        for (b,r) in zip(controls,surface.buttons(height:bounds.height)) { b.frame = r }
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect:.zero,options:[.inVisibleRect,.activeAlways,.mouseEnteredAndExited,.mouseMoved],owner:self,userInfo:nil)
        addTrackingArea(area)
        tracking = area
    }
    override func mouseEntered(with event: NSEvent) { pointer?(true) }
    override func mouseExited(with event: NSEvent) { art.hover = nil; pointer?(false) }
    override func mouseMoved(with event: NSEvent) {
        let p = convert(event.locationInWindow, from:nil)
        art.hover = controls.firstIndex { $0.frame.contains(p) }
    }
}

final class Bubble: NSPanel {
    let materialView = MaterialView(frame:.zero)
    var buttons: [Control] = []
    var lifetime = CardLifetime(now:ProcessInfo.processInfo.systemUptime)
    var size: CGSize = .zero
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init() {
        super.init(contentRect:.zero,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        isFloatingPanel = true
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        level = .statusBar
        hidesOnDeactivate = false
        isMovable = false
        isReleasedWhenClosed = false
        collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary,.stationary,.ignoresCycle]
        contentView = materialView
        materialView.pointer = { [weak self] inside in
            self?.lifetime.tick(now:ProcessInfo.processInfo.systemUptime,hovering:inside)
        }
    }
    func display(_ surface: Surface, _ controls: [Control]) {
        size = surface.size
        buttons = controls
        materialView.show(surface,buttons:controls)
    }
    func position(x: CGFloat, top: CGFloat) {
        let next = CGRect(x:x.rounded(),y:(top-size.height).rounded(),width:size.width,height:size.height)
        if frame != next { setFrame(next,display:true); invalidateShadow() }
        guard !isVisible else { return }
        let animate = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        alphaValue = animate ? 0 : 1
        orderFrontRegardless()
        if animate {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.14
                animator().alphaValue = 1
            }
        }
    }
}

@MainActor
final class Overlays {
    private(set) var cards: [Bubble] = []
    private(set) var pill: Bubble?
    private var gate = CardGate()
    private var timer: Timer?
    private var shrink: DispatchWorkItem?
    private var waiting: [Avatar] = []
    private var count = 0
    private var expanded = false
    var collapsed = false
    var open: ((Avatar) -> Void)?

    func update(count: Int, avatars: [Avatar]) {
        let rows = Array(avatars.filter(\.waiting).prefix(3))
        guard self.count != count || rows != waiting else { return }
        self.count = count
        waiting = rows
        if rows.isEmpty {
            shrink?.cancel()
            pill?.orderOut(nil)
            pill = nil
            expanded = false
            return
        }
        if pill == nil {
            pill = Bubble()
            pill?.materialView.pointer = { [weak self] inside in self?.hover(inside) }
        }
        drawPill()
    }
    func hover(_ inside: Bool) {
        shrink?.cancel()
        if inside {
            if !expanded { expanded = true; drawPill() }
        } else {
            let task = DispatchWorkItem { [weak self] in
                guard let self, self.expanded else { return }
                self.expanded = false
                self.drawPill()
            }
            shrink = task
            DispatchQueue.main.asyncAfter(deadline:.now()+0.18,execute:task)
        }
    }
    private func drawPill() {
        let rows = expanded ? waiting : []
        let buttons = rows.map { a in
            Control(a.title) { [weak self] in
                self?.hover(false)
                self?.open?(a)
            }
        }
        pill?.display(.capsule(count,rows),buttons)
        align()
    }
    // 回傳真的跳出小卡的事件。被節流或超過 3 張的直接丟掉，只留在系統通知中心。
    @discardableResult func enqueue(_ events: [SidebarEvent]) -> [SidebarEvent] {
        let shown = gate.admit(events,now:ProcessInfo.processInfo.systemUptime,visible:cards.count)
        fill(shown)
        return shown
    }
    private func fill(_ events: [SidebarEvent] = []) {
        for event in events {
            let card = Bubble()
            let button = Control("打開 " + event.avatar.title) { [weak self, weak card] in
                guard let self, let card else { return }
                card.orderOut(nil)
                self.cards.removeAll { $0 === card }
                self.open?(event.avatar)
                self.fill()
            }
            card.display(.card(event),[button])
            card.materialView.toolTip = event.avatar.title + "\n" + event.message
            cards.append(card)
        }
        align()
        if cards.isEmpty { timer?.invalidate(); timer = nil }
        else if timer == nil {
            let clock = Timer(timeInterval:0.1,repeats:true) { [weak self] clock in
                MainActor.assumeIsolated {
                    guard let self else { clock.invalidate(); return }
                    let now = ProcessInfo.processInfo.systemUptime
                    for card in self.cards { card.lifetime.tick(now:now) }
                    let before = self.cards.count
                    self.cards.removeAll { card in
                        guard card.lifetime.remaining <= 0 else { return false }
                        card.orderOut(nil)
                        return true
                    }
                    if self.cards.count != before { self.fill() }
                }
            }
            timer = clock
            RunLoop.main.add(clock,forMode:.common)
        }
    }
    func align() {
        guard let screen = NSScreen.screens.first else { return }
        let usable = screen.visibleFrame
        let safe = screen.safeAreaInsets.top
        let left = screen.auxiliaryTopLeftArea
        let right = screen.auxiliaryTopRightArea
        let notched = safe > 0 || left != nil
        let center = left.flatMap { l in right.map { (l.maxX + $0.minX)/2 } } ?? screen.frame.midX
        let top = notched ? min(usable.maxY,screen.frame.maxY-max(safe,left?.height ?? 0)) : usable.maxY
        if let pill { pill.position(x:center-pill.size.width/2,top:top-2) }
        guard let size = cards.first?.size else { return }
        let frames = Placement.cardFrames(count:cards.count,in:usable,top:top,collapsed:collapsed,
                                          pill:pill?.frame,size:size)
        for (card,frame) in zip(cards,frames) {
            card.position(x:frame.minX,top:frame.maxY)
        }
    }
    func stop() {
        timer?.invalidate()
        timer = nil
        shrink?.cancel()
        cards.forEach { $0.orderOut(nil) }
        cards = []
        update(count:0,avatars:[])
    }
}
