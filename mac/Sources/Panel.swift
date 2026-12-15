import AppKit
import WebKit

final class TypingWebView: WKWebView {
    override var needsPanelToBecomeKey: Bool { true }
    override func mouseDown(with event: NSEvent) {
        window?.makeKey()
        super.mouseDown(with: event)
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
