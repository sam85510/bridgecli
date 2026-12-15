import Foundation
import CoreGraphics
import CoreText

// App 和離線預覽共用排版。以左上角為座標原點，文字交給 Core Text 做字型替補與截尾。
enum Surface {
    case rail(String, String, [Avatar])
    case card(SidebarEvent)
    case capsule(Int, [Avatar])

    var size: CGSize {
        switch self {
        case .rail: return CGSize(width: 56, height: 898)
        case .card: return CGSize(width: 300, height: 100)
        case .capsule(_, let rows):
            return rows.isEmpty ? CGSize(width: 112, height: 28) : CGSize(width: 288, height: 44 + 44 * rows.count)
        }
    }
    var radius: CGFloat {
        if case .capsule(_, let rows) = self, !rows.isEmpty { return 20 }
        if case .card = self { return 20 }
        return 14
    }
    func buttons(height h: CGFloat) -> [CGRect] {
        func rect(_ x: CGFloat, _ top: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
            CGRect(x: x, y: h-top-height, width: width, height: height)
        }
        switch self {
        case .rail(_, _, let avatars):
            let step = min(48, max(38, (h-122)/CGFloat(max(1,avatars.count))))
            return [rect(4,4,48,44), rect(4,48,48,60)] + avatars.indices.map { rect(6,116+step*CGFloat($0),44,min(44,step)) }
        case .card: return [rect(232,8,60,40)]
        case .capsule(_, let rows): return rows.indices.map { rect(8,36+44*CGFloat($0),272,44) }
        }
    }
    func draw(in c: CGContext, height h: CGFloat, dark: Bool, opaque: Bool = false, hover: Int? = nil) {
        let width = size.width
        let areas = buttons(height: h)
        let ink = CGColor(gray: dark ? 0.98 : 0.09, alpha: 1)
        let muted = CGColor(gray: dark ? 0.83 : 0.30, alpha: 1)
        let base = CGColor(gray: dark ? 0.12 : 0.985, alpha: opaque ? 1 : 0.64)
        let orange = CGColor(red: 1, green: 0.56, blue: 0.07, alpha: 1)
        let green = CGColor(red: 0.12, green: 0.73, blue: 0.40, alpha: 1)
        let red = CGColor(red: 1, green: 0.26, blue: 0.24, alpha: 1)
        let blue = CGColor(red: 0.24, green: 0.52, blue: 0.98, alpha: 1)
        func tint(_ color: CGColor, _ alpha: CGFloat) -> CGColor { color.copy(alpha: alpha)! }
        func box(_ x: CGFloat,_ y: CGFloat,_ w: CGFloat,_ height: CGFloat,_ r: CGFloat,_ color: CGColor) {
            let rect = CGRect(x:x,y:h-y-height,width:w,height:height)
            c.setFillColor(color)
            c.addPath(CGPath(roundedRect:rect,cornerWidth:r,cornerHeight:r,transform:nil))
            c.fillPath()
        }
        func text(_ string: String,_ x: CGFloat,_ y: CGFloat,_ w: CGFloat,_ size: CGFloat,
                  _ color: CGColor, bold: Bool = false, center: Bool = false) {
            let font = CTFontCreateUIFontForLanguage(bold ? .emphasizedSystem : .system, size, nil)!
            func line(_ s: String) -> CTLine {
                let a = NSAttributedString(string:s,attributes:[
                    NSAttributedString.Key(kCTFontAttributeName as String):font,
                    NSAttributedString.Key(kCTForegroundColorAttributeName as String):color])
                return CTLineCreateWithAttributedString(a)
            }
            let original = line(string)
            let l = CTLineCreateTruncatedLine(original, w, .end, line("…")) ?? original
            let dx = center ? (w-CTLineGetTypographicBounds(l,nil,nil,nil))/2 : 0
            c.textMatrix = .identity
            c.textPosition = CGPoint(x:x+dx,y:h-y-(CTFontGetAscent(font)-CTFontGetDescent(font))/2)
            CTLineDraw(l,c)
        }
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
        func avatar(_ a: Avatar,_ x: CGFloat,_ y: CGFloat,_ d: CGFloat,_ mark: CGColor) {
            let palette = [blue,CGColor(red:0.55,green:0.43,blue:0.94,alpha:1),CGColor(red:0.05,green:0.66,blue:0.66,alpha:1)]
            let color = palette[a.initials.utf8.reduce(0) { $0+Int($1) } % palette.count]
            box(x,y,d,d,d/2,tint(color,dark ? 0.32 : 0.16))
            text(a.initials,x,y+d/2,d,d < 34 ? 12 : 14,ink,bold:true,center:true)
            box(x+d-11,y+d-11,12,12,6,CGColor(gray: dark ? 0.18 : 0.97,alpha:1))
            box(x+d-9,y+d-9,8,8,4,mark)
        }
        box(0,0,width,h,radius,base)
        if let hover, areas.indices.contains(hover) {
            let a = areas[hover]
            box(a.minX,h-a.maxY,a.width,a.height,10,tint(ink,0.07))
        }
        switch self {
        case .rail(let count,let caption,let avatars):
            arrow(27,25,-1)
            let active = (Int(count) ?? 0) > 0
            box(9,48,38,34,12,active ? tint(orange,0.20) : tint(ink,0.07))
            text(count,8,65,40,count.count > 2 ? 14 : 20,ink,bold:true,center:true)
            text(caption,0,94,56,12,muted,center:true)
            box(14,109,28,1,0,tint(ink,0.11))
            for (i,a) in avatars.enumerated() {
                let mark = a.waiting ? orange : a.status == "err" ? red : a.status == "busy" ? blue :
                    ["idle","done"].contains(a.status) ? green : muted
                avatar(a,10,h-areas[i+2].midY-18,36,mark)
            }
        case .card(let event):
            let mark = event.kind == .err ? red : event.kind == .done ? green : orange
            avatar(event.avatar,14,12,36,mark)
            text(event.avatar.title,60,20,168,14,ink,bold:true)
            text(event.kind.rawValue,60,40,150,12,muted)
            box(236,14,52,28,8,tint(ink,0.08))
            text("打開",236,28,52,13,ink,bold:true,center:true)
            box(16,58,268,1,0,tint(ink,0.09))
            text(event.message,16,78,268,14,muted)
        case .capsule(let count,let rows):
            let y: CGFloat = rows.isEmpty ? 14 : 20
            box(width/2-40,y-4,8,8,4,orange)
            text("\(count) 在等你",width/2-30,y,76,13,ink,bold:true,center:true)
            for (i,a) in rows.enumerated() {
                let cy = h-areas[i].midY
                avatar(a,16,cy-16,32,orange)
                text(a.title,60,cy,192,14,ink,bold:true)
                arrow(266,cy,1)
            }
        }
    }
}
