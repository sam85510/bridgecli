import AppKit
import WebKit

final class TypingWebView: WKWebView {
    override var needsPanelToBecomeKey: Bool { true }
    override func mouseDown(with event: NSEvent) {
        window?.makeKey()
        super.mouseDown(with: event)
    }
}

final class SidebarPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override var acceptsFirstResponder: Bool { true }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.modifierFlags.intersection([.command,.control,.option]) == [.command],
           let key = event.charactersIgnoringModifiers?.lowercased(),
           let action = ["a":"selectAll:", "x":"cut:", "c":"copy:", "v":"paste:",
                         "z":event.modifierFlags.contains(.shift) ? "redo:" : "undo:"][key] {
            return NSApp.sendAction(Selector(action), to: nil, from: self)
        }
        return super.performKeyEquivalent(with: event)
    }
}

final class Grip: NSView {
    var resize: ((CGFloat) -> Void)?
    private var offset: CGFloat = 0
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }
    override func mouseDown(with event: NSEvent) { offset = event.locationInWindow.x }
    override func mouseDragged(with event: NSEvent) {
        guard let window else { return }
        resize?(window.frame.maxX - window.convertPoint(toScreen: event.locationInWindow).x + offset)
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.tertiaryLabelColor.setFill()
        NSBezierPath(roundedRect: NSRect(x: 2, y: bounds.midY - 22, width: 3, height: 44), xRadius: 1.5, yRadius: 1.5).fill()
    }
}

final class Control: NSButton {
    let perform: () -> Void
    init(_ label: String, symbol: String? = nil, perform: @escaping () -> Void) {
        self.perform = perform
        super.init(frame: .zero)
        title = symbol == nil ? label : ""
        if let symbol {
            image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
            imagePosition = .imageOnly
            symbolConfiguration = .init(pointSize: 17, weight: .medium)
        }
        setButtonType(.momentaryChange)
        isBordered = false
        focusRingType = .none
        setAccessibilityLabel(label)
        toolTip = label
        target = self
        action = #selector(clicked)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    @objc private func clicked() { perform() }
}

final class SidebarView: NSView {
    override var isFlipped: Bool { true }
    let page = NSView()
    let rail = MaterialView(frame:.zero)
    let grip = Grip()
    let web: WKWebView
    let brand = NSTextField(labelWithString: "BridgeCLI")
    let caption = NSTextField(labelWithString: "等你")
    let rule = NSBox()
    var toggle: (() -> Void)?
    var open: ((Avatar) -> Void)?
    lazy var expand = Control("展開  ⌥⌘B", symbol: "chevron.left") { [weak self] in self?.toggle?() }
    lazy var fold = Control("收起  ⌥⌘B", symbol: "chevron.right") { [weak self] in self?.toggle?() }
    lazy var count = Control("…") { [weak self] in self?.toggle?() }
    var avatars: [Avatar] = []
    var circles: [Control] = []
    var pageWidth: CGFloat = Placement.initial
    let message = NSTextField(wrappingLabelWithString: "")
    lazy var retry = Control("重新連線") { [weak self] in self?.reload?() }
    var reload: (() -> Void)?

    init(web: WKWebView) {
        self.web = web
        super.init(frame: .zero)
        wantsLayer = true
        clipsToBounds = true
        addSubview(page)
        addSubview(rail)
        brand.font = .systemFont(ofSize: 14, weight: .semibold)
        brand.textColor = .secondaryLabelColor
        count.font = .monospacedDigitSystemFont(ofSize: 18, weight: .semibold)
        count.wantsLayer = true
        count.layer?.cornerRadius = 12
        caption.font = .systemFont(ofSize: 12, weight: .medium)
        caption.alignment = .center
        caption.textColor = .secondaryLabelColor
        message.alignment = .center
        message.font = .systemFont(ofSize: 14)
        retry.bezelStyle = .rounded
        retry.isBordered = true
        rule.boxType = .separator
        [web, grip, brand, fold, rule, message, retry].forEach { page.addSubview($0) }
        rail.material = .sidebar
        page.wantsLayer = true
        showFailure(nil)
        rail.isHidden = true
        recolor()
    }
    required init?(coder: NSCoder) { fatalError() }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        recolor()
    }
    private func recolor() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            page.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        }
    }
    private func paintRail() {
        rail.show(.rail(count.title,caption.stringValue,avatars),buttons:[expand,count]+circles)
    }
    func showFailure(_ text: String?) {
        message.stringValue = text ?? ""
        message.isHidden = text == nil
        retry.isHidden = text == nil
        web.isHidden = text != nil
    }
    func refresh(_ inbox: Inbox?, error: String? = nil) {
        let data = inbox?.summary
        let number = data?.count
        count.title = number.map { String($0) } ?? (error == nil ? "…" : "—")
        count.font = .monospacedDigitSystemFont(ofSize: count.title.count > 2 ? 13 : 18, weight: .semibold)
        count.contentTintColor = (number ?? 0) > 0 ? .systemOrange : .labelColor
        count.toolTip = error ?? "在等你的對話　" + count.title
        count.setAccessibilityLabel(count.toolTip)
        caption.stringValue = error == nil ? "等你" : "離線"
        let next = data?.avatars ?? []
        defer { paintRail() }
        guard next != avatars else { return }
        avatars = next
        circles.forEach { $0.removeFromSuperview() }
        circles = next.map { avatar in
            let b = Control(avatar.initials) { [weak self] in self?.open?(avatar) }
            b.toolTip = (avatar.waiting ? "等你 · " : "") + avatar.title
            b.setAccessibilityLabel(b.toolTip)
            b.font = .systemFont(ofSize: 14, weight: .semibold)
            b.wantsLayer = true
            b.layer?.cornerRadius = 18
            return b
        }
        recolor()
        needsLayout = true
    }
    override func layout() {
        super.layout()
        let h = bounds.height, w = pageWidth
        page.frame = CGRect(x: 0, y: 0, width: w, height: h)
        rail.frame = CGRect(x: bounds.width - 56, y: 0, width: 56, height: h)
        grip.frame = CGRect(x: 0, y: 0, width: 7, height: h)
        brand.frame = CGRect(x: 16, y: h - 30, width: w - 68, height: 20)
        fold.frame = CGRect(x: w - 44, y: h - 40, width: 40, height: 40)
        rule.frame = CGRect(x: 0, y: h - 41, width: w, height: 1)
        web.frame = CGRect(x: 7, y: 0, width: w - 7, height: max(h - 41, 0))
        message.frame = CGRect(x: 16, y: h / 2, width: w - 32, height: 48)
        retry.frame = CGRect(x: w / 2 - 55, y: h / 2 - 40, width: 110, height: 32)
    }
}
