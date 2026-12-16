import Foundation
import CoreGraphics
import CoreText

// 動態島要畫的東西（App 和離線預覽共用）。
struct IslandScene: Equatable {
    var board: IslandBoard
    var expanded = false
    var notch: CGFloat
    var bar: CGFloat
    var approval: ApprovalPrompt? = nil   // 等允許：抓到的權限詢問
    var approvalLoaded = false            // 已經讀過畫面（讀不到也算讀過）
    var reply: String? = nil              // 等你回／回覆了：最後一則回覆的前幾行
    var placeholder = false               // 預覽用：輸入框畫提示字（App 裡由真的輸入框畫）
    var notice: String? = nil             // 按了之後的結果（送不出去、畫面變了）
    var room: MenuBarRoom.Room? = nil     // 瀏海左右還能長多寬（讓位給選單列別的圖示）；nil＝不限
    var shown: Bool { board.mode != .idle || expanded }
}

// 展開後的按鈕。index 指 board.items 第幾個。
enum IslandControl: Equatable {
    case allow, deny, open(Int), stop(Int), row(Int), dismiss, prev, next, settings
    var label: String {
        switch self {
        case .settings: SettingsEntry.gear
        case .prev: "‹"
        case .next: "›"
        case .allow: "允許"
        case .deny: "拒絕"
        case .open: "打開對話"
        case .stop: "停止"
        case .row: "打開這個對話"
        case .dismiss: "知道了"
        }
    }
}

// App 和離線預覽共用排版。以左上角為座標原點，文字交給 Core Text 做字型替補與截尾。
enum Surface {
    case island(IslandScene)

    // ── 動態島排版常數 ──
    static let expandedWidth: CGFloat = 380
    static let pad: CGFloat = 16
    static let buttonH: CGFloat = 30
    static let inputH: CGFloat = 32
    static let rowH: CGFloat = 48

    static func font(_ size: CGFloat, bold: Bool = false) -> CTFont {
        CTFontCreateUIFontForLanguage(bold ? .emphasizedSystem : .system, size, nil)!
    }
    static func line(_ s: String, _ size: CGFloat, bold: Bool = false, color: CGColor? = nil) -> CTLine {
        var attrs: [NSAttributedString.Key: Any] = [NSAttributedString.Key(kCTFontAttributeName as String): font(size, bold: bold)]
        if let color { attrs[NSAttributedString.Key(kCTForegroundColorAttributeName as String)] = color }
        return CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: attrs))
    }
    static func textWidth(_ s: String, _ size: CGFloat, bold: Bool = false) -> CGFloat {
        CGFloat(CTLineGetTypographicBounds(line(s, size, bold: bold), nil, nil, nil)).rounded(.up)
    }
    // 自動換行，最多 max 行；放不下的最後一行用「…」收尾。
    static func wrap(_ s: String, width: CGFloat, size: CGFloat, bold: Bool = false, max: Int, color: CGColor? = nil) -> [CTLine] {
        var attrs: [NSAttributedString.Key: Any] = [NSAttributedString.Key(kCTFontAttributeName as String): font(size, bold: bold)]
        if let color { attrs[NSAttributedString.Key(kCTForegroundColorAttributeName as String)] = color }
        // 每一行記下它所在的段落和起點，超過 max 行時最後一行從起點接到段落尾再截。
        var all: [(para: NSAttributedString, start: Int, line: CTLine)] = []
        for para in s.components(separatedBy: "\n") {
            let a = NSAttributedString(string: para.isEmpty ? " " : para, attributes: attrs)
            let ts = CTTypesetterCreateWithAttributedString(a)
            var start = 0
            while start < a.length {
                let count = Swift.max(CTTypesetterSuggestLineBreak(ts, start, Double(width)), 1)
                all.append((a, start, CTTypesetterCreateLine(ts, CFRange(location: start, length: count))))
                start += count
            }
        }
        guard all.count > max, max > 0 else { return all.map(\.line) }
        let cut = all[max - 1]
        let rest = NSMutableAttributedString(attributedString: cut.para.attributedSubstring(from: NSRange(location: cut.start, length: cut.para.length - cut.start)))
        rest.append(NSAttributedString(string: "…", attributes: attrs))
        let dots = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attrs))
        let full = CTLineCreateWithAttributedString(rest)
        return all.prefix(max - 1).map(\.line) + [CTLineCreateTruncatedLine(full, Double(width), .end, dots) ?? full]
    }

    // ── 收合：左耳 BridgeCLI 記號＋短名字，右耳顏色標籤 ──
    // 左耳原本的頭像換成 BridgeCLI 記號（同一格 20pt，寬度不變），一看就知道是 BridgeCLI。
    static func earWidth(_ s: IslandScene) -> CGFloat {
        guard let item = s.board.primary else { return Island.wing }
        // 能左右切的時候：寬度不看現在這一個的名字和標籤長短，
        // 一律用最寬的算，膠囊和展開面板就不會一切換就變寬變窄，‹ › 停在同一個地方。
        let fixed = s.board.canStep
        let name = fixed ? 84 : min(max(textWidth(IslandName.short(item.avatar.title), 12, bold: true), 24), 84)
        let left = 8 + 20 + 6 + name + 10
        return max(Island.wing, left, rightNeed(s)).rounded(.up)
    }
    // 右耳（顏色點＋標籤＋「2/8」或「+N」）要的寬。
    static func rightNeed(_ s: IslandScene) -> CGFloat {
        let fixed = s.board.canStep
        let moreText = fixed ? "\(s.board.queue.count)/\(s.board.queue.count)" : Surface.more(s.board)
        let more = moreText.isEmpty ? 0 : 4 + textWidth(moreText, 11, bold: true)
        let tag = fixed ? IslandMode.allCases.map { textWidth($0.tag, 12, bold: true) }.max() ?? 0 : textWidth(s.board.mode.tag, 12, bold: true)
        return 10 + 8 + 6 + tag + more + 10
    }
    // full 最窄：名字最少留 24pt，右耳標籤要完整。
    static func fullMin(_ s: IslandScene) -> CGFloat {
        guard s.board.primary != nil else { return Island.wing }
        return max(Island.wing, 8 + 20 + 6 + 24 + 10, rightNeed(s)).rounded(.up)
    }
    // 收窄時右耳的數字：有兩件以上才寫件數。
    static func slimNumber(_ s: IslandScene) -> String { s.board.total > 1 ? "\(s.board.total)" : "" }
    static let slimMark: CGFloat = 16
    static func slimEar(_ s: IslandScene) -> CGFloat {
        let n = slimNumber(s)
        let nw = n.isEmpty ? 0 : 4 + textWidth(n, 11, bold: true)
        return max(7 + slimMark + 7, 8 + 8 + nw + 8).rounded(.up)
    }
    static func tuckEar(_ s: IslandScene) -> CGFloat {
        let n = slimNumber(s)
        let nw = n.isEmpty ? 0 : 4 + textWidth(n, 11, bold: true)
        return (7 + slimMark + 7 + 8 + nw + 9).rounded(.up)
    }
    // 兩耳怎麼放：放得下照舊；放不下先截短名字（能左右切時就用能用的最寬，切換時寬度不變）；
    // 再不夠就收窄成記號＋顏色點＋件數；右邊連這個都放不下就只長在左邊。
    static func fit(_ s: IslandScene) -> IslandFit {
        let want = earWidth(s)
        guard let room = s.room else { return IslandFit(style: .full, left: want, right: want) }
        let r = min(room.left, room.right)
        if want <= r { return IslandFit(style: .full, left: want, right: want) }
        if r >= fullMin(s) { return IslandFit(style: .full, left: r, right: r) }
        let slim = slimEar(s)
        if r >= slim { return IslandFit(style: .slim, left: slim, right: slim) }
        return IslandFit(style: .tuck, left: tuckEar(s), right: 0)
    }
    static func compactWidth(_ s: IslandScene) -> CGFloat { let f = fit(s); return s.notch + f.left + f.right }

    // BridgeCLI 記號：藍到青綠的圓角方塊＋白色拱橋（跟 App 圖示同一個造型），r 是 y 往上的座標。
    static func brandMark(_ c: CGContext, _ r: CGRect) {
        c.saveGState()
        c.addPath(CGPath(roundedRect: r, cornerWidth: r.width * 0.27, cornerHeight: r.height * 0.27, transform: nil))
        c.clip()
        let colors = [CGColor(red: 0.12, green: 0.56, blue: 1, alpha: 1), CGColor(red: 0, green: 0.88, blue: 0.78, alpha: 1)] as CFArray
        if let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
            c.drawLinearGradient(g, start: CGPoint(x: r.minX, y: r.maxY), end: CGPoint(x: r.maxX, y: r.minY), options: [])
        }
        c.restoreGState()
        c.saveGState()
        c.setStrokeColor(CGColor(gray: 1, alpha: 1))
        c.setLineWidth(max(1.3, r.width * 0.1))
        c.setLineCap(.round)
        c.addArc(center: CGPoint(x: r.midX, y: r.minY + r.height * 0.31), radius: r.width * 0.27,
                 startAngle: .pi * 20 / 180, endAngle: .pi * 160 / 180, clockwise: false)
        c.strokePath()
        c.restoreGState()
    }
    // 右耳標籤後面的小字：能左右切就寫「2/8」，不然照舊「+N」。
    static func more(_ b: IslandBoard) -> String { b.position ?? (b.remaining > 0 ? "+\(b.remaining)" : "") }
    static let arrowSize: CGFloat = 28
    static let gearSize: CGFloat = 24

    // ── 展開：每一塊的位置（左上角原點） ──
    struct Layout {
        var width: CGFloat
        var height: CGFloat
        var header: CGFloat = 0
        var body: [(y: CGFloat, lines: [CTLine], lineH: CGFloat, x: CGFloat)] = []
        var box: CGRect? = nil
        var boxLines: [CTLine] = []
        var note: (y: CGFloat, text: String)? = nil
        var controls: [(IslandControl, CGRect)] = []
        var input: CGRect? = nil
        var rows: [CGRect] = []
        var footer: CGFloat? = nil
        var notice: CGFloat? = nil
    }
    static func layout(_ s: IslandScene) -> Layout {
        let compact = compactWidth(s)
        guard s.expanded, s.board.mode != .idle else { return Layout(width: compact, height: s.bar) }
        let W = max(compact, expandedWidth)
        let x0 = pad, cw = W - pad * 2
        var L = Layout(width: W, height: 0)
        var y = s.bar + 10
        L.header = y
        // 能切的時候，標題列右邊放 ‹ ›（不在跑的那種）。
        var gearRight = W - pad
        if s.board.canStep, s.board.mode != .working {
            let a = arrowSize, top = y + 3
            L.controls.append((.prev, CGRect(x: W - pad - a * 2 - 8, y: top, width: a, height: a)))
            L.controls.append((.next, CGRect(x: W - pad - a, y: top, width: a, height: a)))
            gearRight = W - pad - a * 2 - 8 - 8
        }
        // 標題列右邊一顆小齒輪，點了打開設定。
        let g = gearSize
        L.controls.append((.settings, CGRect(x: gearRight - g, y: y + 5, width: g, height: g)))
        y += 42
        let white = CGColor(gray: 0.98, alpha: 1), muted = CGColor(gray: 0.72, alpha: 1)
        func buttons(_ list: [IslandControl]) {
            // 靠右排，最後一顆（允許）在最右邊；controls 照 list 的順序。
            var x = W - pad
            var placed: [(IslandControl, CGRect)] = []
            for c in list.reversed() {
                let w: CGFloat = c == .allow ? 76 : textWidth(c.label, 13, bold: true) + 26
                x -= w
                placed.insert((c, CGRect(x: x, y: y, width: w, height: buttonH)), at: 0)
                x -= 8
            }
            L.controls += placed
            y += buttonH
        }
        let item = s.board.primary
        switch s.board.mode {
        case .approval:
            if let p = s.approval, s.approvalLoaded {
                let q = wrap(p.summary, width: cw, size: 13, bold: true, max: 2, color: white)
                L.body.append((y, q, 18, x0)); y += CGFloat(q.count) * 18 + 6
                let lines = ([p.title] + p.detail).filter { !$0.isEmpty }
                if !lines.isEmpty {
                    let mono = lines.prefix(1 + ApprovalPrompt.maxDetail).map { l -> CTLine in
                        let full = line(l, 12, color: muted)
                        return CTLineCreateTruncatedLine(full, Double(cw - 20), .end, line("…", 12, color: muted)) ?? full
                    }
                    L.boxLines = Array(mono)
                    L.box = CGRect(x: x0, y: y, width: cw, height: CGFloat(mono.count) * 16 + 14)
                    y += L.box!.height + 8
                }
            }
            let canAllow = s.approvalLoaded && s.approval?.allowKey != nil && item?.canType == true
            if !canAllow {
                let text = !s.approvalLoaded ? "讀取 CLI 在問什麼…" : s.approval == nil ? "讀不到它在問什麼，打開對話看清楚再決定。"
                    : s.approval?.blockedChoice.map { "第一項是「\($0)」，不是單純允許。" }
                    ?? "內容沒有完整顯示，打開對話看清楚再決定。"
                L.note = (y, text); y += 22
            }
            y += 4
            buttons(canAllow ? [.open(0), .deny, .allow] : [.open(0)])
        case .question, .replied:
            let text = (s.reply?.isEmpty == false ? s.reply! : item?.avatar.last ?? "")
            let q = wrap(text.isEmpty ? "（沒有讀到回覆內容）" : text, width: cw, size: 13, max: ReplyText.maxLines, color: white)
            L.body.append((y, q, 18, x0)); y += CGFloat(q.count) * 18 + 10
            if item?.canType == true {
                L.input = CGRect(x: x0, y: y, width: cw - 96, height: inputH)
                let w: CGFloat = 88
                L.controls.append((.open(0), CGRect(x: W - pad - w, y: y + 1, width: w, height: buttonH)))
                y += inputH
            } else {
                L.note = (y, "這個對話不能從這裡打字。"); y += 22
                buttons([.open(0)])
            }
        case .failed:
            let red = CGColor(red: 1, green: 0.62, blue: 0.6, alpha: 1)
            let q = wrap((item?.errorText.isEmpty == false ? item!.errorText : "出錯了"), width: cw, size: 13, max: 3, color: red)
            L.body.append((y, q, 18, x0)); y += CGFloat(q.count) * 18 + 10
            buttons([.open(0), .dismiss])
        case .working:
            y -= 8
            for (i, it) in s.board.items.enumerated() {
                let r = CGRect(x: x0 - 6, y: y, width: cw + 12, height: rowH)
                L.rows.append(r)
                let stopW: CGFloat = 56
                L.controls.append((.row(i), it.canType ? CGRect(x: r.minX, y: r.minY, width: r.width - stopW - 10, height: r.height) : r))
                if it.canType { L.controls.append((.stop(i), CGRect(x: r.maxX - 6 - stopW, y: r.midY - 13, width: stopW, height: 26))) }
                y += rowH
            }
            if s.board.remaining > 0 { L.footer = y + 2; y += 22 }
        case .idle: break
        }
        if s.notice != nil { L.notice = y + 6; y += 24 }
        L.height = y + 14
        return L
    }

    var scene: IslandScene { switch self { case .island(let s): return s } }
    var size: CGSize {
        let l = Surface.layout(scene)
        return CGSize(width: l.width, height: l.height)
    }
    var radius: CGFloat { scene.expanded && scene.board.mode != .idle ? 22 : min(10, scene.bar / 3) }
    // 瀏海膠囊上緣貼齊螢幕頂端：只有下面兩個角是圓的。
    var squareTop: Bool { true }
    // 按鈕（App 裡疊透明按鈕的位置），座標原點在左下角。
    var controls: [IslandControl] { Surface.layout(scene).controls.map(\.0) }
    func buttons(height h: CGFloat) -> [CGRect] {
        func flip(_ r: CGRect) -> CGRect { CGRect(x: r.minX, y: h - r.maxY, width: r.width, height: r.height) }
        return Surface.layout(scene).controls.map { flip($0.1) }
    }
    // 輸入框位置（左下角原點）
    func input(height h: CGFloat) -> CGRect? {
        guard let r = Surface.layout(scene).input else { return nil }
        return CGRect(x: r.minX, y: h - r.maxY, width: r.width, height: r.height)
    }

    static func cg(_ c: IslandColor) -> CGColor {
        switch c {
        case .yellow: CGColor(red: 1, green: 0.80, blue: 0.18, alpha: 1)
        case .blue: CGColor(red: 0.38, green: 0.64, blue: 1, alpha: 1)
        case .red: CGColor(red: 1, green: 0.36, blue: 0.33, alpha: 1)
        case .green: CGColor(red: 0.22, green: 0.82, blue: 0.45, alpha: 1)
        case .gray: CGColor(gray: 0.55, alpha: 1)
        }
    }

    // background：App 裡外框由圖層畫（才能做展開動畫），只畫內容；預覽連底一起畫。
    // part：nil＝全部；.compact／.expanded 只畫那一層（App 分兩層做淡入淡出）。
    enum Part { case compact, expanded }
    func draw(in c: CGContext, height h: CGFloat, dark: Bool, opaque: Bool = false, hover: Int? = nil, background: Bool = true, part: Part? = nil) {
        let width = size.width
        // 瀏海膠囊跟瀏海一樣全黑、白字，不分深淺色。
        let night = dark || squareTop
        let ink = CGColor(gray: night ? 0.98 : 0.09, alpha: 1)
        let muted = CGColor(gray: night ? 0.72 : 0.30, alpha: 1)
        let base = squareTop ? CGColor(gray: 0, alpha: 1) : CGColor(gray: dark ? 0.12 : 0.985, alpha: opaque ? 1 : 0.64)
        let red = CGColor(red: 1, green: 0.26, blue: 0.24, alpha: 1)
        let blue = CGColor(red: 0.24, green: 0.52, blue: 0.98, alpha: 1)
        func tint(_ color: CGColor, _ alpha: CGFloat) -> CGColor { color.copy(alpha: alpha)! }
        func box(_ x: CGFloat,_ y: CGFloat,_ w: CGFloat,_ height: CGFloat,_ r: CGFloat,_ color: CGColor) {
            let rect = CGRect(x:x,y:h-y-height,width:w,height:height)
            c.setFillColor(color)
            c.addPath(CGPath(roundedRect:rect,cornerWidth:min(r,w/2,height/2),cornerHeight:min(r,w/2,height/2),transform:nil))
            c.fillPath()
        }
        func put(_ l: CTLine, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat) {
            let f = Surface.font(size)
            c.textMatrix = .identity
            c.textPosition = CGPoint(x:x,y:h-y-(CTFontGetAscent(f)-CTFontGetDescent(f))/2)
            CTLineDraw(l,c)
        }
        func text(_ string: String,_ x: CGFloat,_ y: CGFloat,_ w: CGFloat,_ size: CGFloat,
                  _ color: CGColor, bold: Bool = false, center: Bool = false, right: Bool = false) {
            let original = Surface.line(string, size, bold: bold, color: color)
            let l = CTLineCreateTruncatedLine(original, Double(max(w, 1)), .end, Surface.line("…", size, bold: bold, color: color)) ?? original
            let lw = CGFloat(CTLineGetTypographicBounds(l,nil,nil,nil))
            let dx = center ? (w-lw)/2 : right ? w-lw : 0
            let f = Surface.font(size, bold: bold)
            c.textMatrix = .identity
            c.textPosition = CGPoint(x:x+dx,y:h-y-(CTFontGetAscent(f)-CTFontGetDescent(f))/2)
            CTLineDraw(l,c)
        }
        func mark(_ x: CGFloat,_ y: CGFloat,_ d: CGFloat) { Surface.brandMark(c, CGRect(x:x,y:h-y-d,width:d,height:d)) }
        func arrow(_ x: CGFloat,_ y: CGFloat,_ dir: CGFloat) {
            c.setLineWidth(1.7)
            c.setLineJoin(.round)
            c.setLineCap(.round)
            c.setStrokeColor(muted)
            c.move(to: CGPoint(x:x-2*dir,y:h-y-4))
            c.addLine(to: CGPoint(x:x+2*dir,y:h-y))
            c.addLine(to: CGPoint(x:x-2*dir,y:h-y+4))
            c.strokePath()
        }
        let palette = [blue,CGColor(red:0.55,green:0.43,blue:0.94,alpha:1),CGColor(red:0.05,green:0.66,blue:0.66,alpha:1)]
        func avatar(_ a: Avatar,_ x: CGFloat,_ y: CGFloat,_ d: CGFloat,_ mark: CGColor?, badge: String? = nil) {
            let label = badge ?? a.initials
            let color = palette[label.utf8.reduce(0) { $0+Int($1) } % palette.count]
            box(x,y,d,d,d/2,tint(color,night ? (squareTop ? 0.55 : 0.32) : 0.16))
            text(label,x,y+d/2,d,d < 24 ? 9.5 : d < 34 ? 12 : 14,ink,bold:true,center:true)
            if let mark {
                box(x+d-11,y+d-11,12,12,6,CGColor(gray: squareTop ? 0 : dark ? 0.18 : 0.97,alpha:1))
                box(x+d-9,y+d-9,8,8,4,mark)
            }
        }
        if background {
            box(0,0,width,h,radius,base)
            if squareTop { box(0,0,width,min(h,radius),0,base) }
        }
        switch self {
        case .island(let s):
            let mode = s.board.mode
            let tag = Surface.cg(mode.color)
            // 收合那一條（展開時也在最上面那一條，跟瀏海同高）
            // 展開時收合那條淡掉（App 分兩層做；預覽整張畫時直接不畫）。
            if part == .compact || (part == nil && !(s.expanded && mode != .idle)) {
                let fit = Surface.fit(s)
                let ear = fit.left
                let left = (width - Surface.compactWidth(s)) / 2
                let right = left + ear + s.notch
                let mid = s.bar/2
                if fit.style != .full {
                    // 收窄（讓位給選單列別的圖示）：記號＋顏色點＋件數，細節滑過去展開才看。
                    let sm = Surface.slimMark
                    let dot = s.board.primary == nil ? tint(muted,0.6) : tag
                    let n = Surface.slimNumber(s)
                    let dx: CGFloat
                    if fit.style == .slim {
                        mark(left+(ear-sm)/2,mid-sm/2,sm)
                        dx = right+8
                    } else {
                        mark(left+7,mid-sm/2,sm)
                        dx = left+7+sm+7
                    }
                    box(dx,mid-4,8,8,4,dot)
                    if !n.isEmpty { text(n,dx+12,mid,Surface.textWidth(n,11,bold:true)+2,11,ink,bold:true) }
                } else if let item = s.board.primary {
                    mark(left+9,mid-9,18)
                    text(IslandName.short(item.avatar.title),left+34,s.bar/2,ear-34-8,12,ink,bold:true)
                    box(right+10,s.bar/2-4,8,8,4,tag)
                    let more = Surface.more(s.board)
                    let tw = Surface.textWidth(mode.tag,12,bold:true)
                    text(mode.tag,right+24,s.bar/2,tw+2,12,tag,bold:true)
                    if !more.isEmpty { text(more,right+24+tw+4,s.bar/2,ear-24-tw-4,11,muted,bold:true) }
                } else {
                    // 沒事（開了「沒事也顯示」）：左耳 BridgeCLI 記號、右耳灰字。
                    mark(left+(ear-16)/2,mid-8,16)
                    text(mode.tag,right,s.bar/2,ear,12,muted,bold:true,center:true)
                }
            }
            guard part != .compact, s.expanded, mode != .idle else { return }
            let L = Surface.layout(s)
            let x0 = Surface.pad, cw = width - Surface.pad * 2
            // 標題列
            if mode == .working {
                let n = s.board.items.count
                text("\(n) 個對話在跑",x0,L.header+10,cw-Surface.gearSize-8,14,ink,bold:true)
                text("點一列打開，按「停止」叫它停下",x0,L.header+28,cw-Surface.gearSize-8,12,muted)
            } else if let item = s.board.primary {
                let tw = cw - 40 - (s.board.canStep ? Surface.arrowSize * 2 + 16 : 0) - Surface.gearSize - 8
                avatar(item.avatar,x0,L.header+2,30,nil,badge:IslandName.badge(item.avatar.title))
                text(item.avatar.title,x0+40,L.header+10,tw,14,ink,bold:true)
                let st = mode.status
                let sw = Surface.textWidth(st,12,bold:true)
                text(st,x0+40,L.header+28,sw+2,12,tag,bold:true)
                if s.board.canStep { text("　第 \(s.board.index + 1) 個／共 \(s.board.queue.count) 個",x0+40+sw,L.header+28,tw-sw,12,muted) }
                else if s.board.remaining > 0 { text("　還有 \(s.board.remaining) 件",x0+40+sw,L.header+28,tw-sw,12,muted) }
            }
            for b in L.body {
                for (i,l) in b.lines.enumerated() { put(l,b.x,b.y+b.lineH*CGFloat(i)+b.lineH/2,13) }
            }
            if let r = L.box {
                box(r.minX,r.minY,r.width,r.height,10,tint(ink,0.08))
                for (i,l) in L.boxLines.enumerated() { put(l,r.minX+10,r.minY+7+16*CGFloat(i)+8,12) }
            }
            if let n = L.note { text(n.text,x0,n.y+9,cw,12,muted) }
            if let r = L.input {
                box(r.minX,r.minY,r.width,r.height,9,tint(ink,0.12))
                if s.placeholder { text("回覆…（Enter 送出）",r.minX+10,r.midY,r.width-20,13,tint(ink,0.45)) }
            }
            for (i,r) in L.rows.enumerated() where s.board.items.indices.contains(i) {
                let it = s.board.items[i]
                if let hv = hover, L.controls.indices.contains(hv), L.controls[hv].0 == .row(i) {
                    box(r.minX,r.minY,r.width,r.height,12,tint(ink,0.08))
                }
                avatar(it.avatar,r.minX+6,r.minY+10,28,nil,badge:IslandName.badge(it.avatar.title))
                let textW = r.width - 6 - 38 - (it.canType ? 72 : 22)
                text(it.avatar.title,r.minX+44,r.minY+17,textW,13,ink,bold:true)
                let last = it.avatar.last.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
                text(last.isEmpty ? "在跑…" : last,r.minX+44,r.minY+34,textW,12,muted)
                if !it.canType { arrow(r.maxX-12,r.midY,1) }
            }
            if let y = L.notice, let n = s.notice { text(n,x0,y+9,cw,12,CGColor(red:1,green:0.62,blue:0.6,alpha:1),bold:true) }
            if let f = L.footer { text("還有 \(s.board.remaining) 件在等",x0,f+9,cw,12,muted) }
            for (i,(ctl,r)) in L.controls.enumerated() {
                if case .row = ctl { continue }
                let hovered = hover == i
                let primary = ctl == .allow
                if ctl == .settings {
                    box(r.minX,r.minY,r.width,r.height,r.height/2,tint(ink,hovered ? 0.22 : 0.0))
                    text("⚙︎",r.minX,r.midY,r.width,18,hovered ? ink : muted,center:true)
                    continue
                }
                if ctl == .prev || ctl == .next {
                    box(r.minX,r.minY,r.width,r.height,r.height/2,tint(ink,hovered ? 0.24 : 0.12))
                    text(ctl.label,r.minX,r.midY-1,r.width,17,ink,bold:true,center:true)
                    continue
                }
                let fill: CGColor = primary ? Surface.cg(.yellow) : ctl.isStop ? tint(red,hovered ? 0.55 : 0.38) : tint(ink,hovered ? 0.24 : 0.14)
                box(r.minX,r.minY,r.width,r.height,9,fill)
                text(ctl.label,r.minX,r.midY,r.width,13,primary ? CGColor(gray:0.08,alpha:1) : ink,bold:true,center:true)
                if primary && hovered { box(r.minX,r.minY,r.width,r.height,9,tint(CGColor(gray:1,alpha:1),0.18)) }
            }
        }
    }
}

extension IslandControl {
    var isStop: Bool { if case .stop = self { return true }; return false }
}
