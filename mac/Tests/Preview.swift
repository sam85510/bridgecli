import Foundation
import CoreGraphics
import CoreText
import ImageIO

// 離線預覽：用示範資料，畫出 14 吋 MacBook Pro（有瀏海）螢幕上方的瀏海膠囊和展開後的樣子。
// 排版和畫法跟 App 用同一份 Island／Surface，不需要開 App、不需要螢幕錄影權限、不連伺服器。
// 用法：./preview.sh <輸出資料夾>
@main
struct Preview {
    static func save(_ c: CGContext, _ path: String) throws {
        let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath:path) as CFURL,"public.png" as CFString,1,nil)!
        CGImageDestinationAddImage(dest,c.makeImage()!,nil)
        guard CGImageDestinationFinalize(dest) else { throw CocoaError(.fileWriteUnknown) }
    }
    static func label(_ c: CGContext, _ s: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ gray: CGFloat, bold: Bool = false) {
        let font = CTFontCreateUIFontForLanguage(bold ? .emphasizedSystem : .system, size, nil)!
        let a = NSAttributedString(string:s,attributes:[
            NSAttributedString.Key(kCTFontAttributeName as String):font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String):CGColor(gray:gray,alpha:1)])
        c.textMatrix = .identity
        c.textPosition = CGPoint(x:x,y:y)
        CTLineDraw(CTLineCreateWithAttributedString(a),c)
    }
    // 畫一個螢幕最上面一段：桌布、選單列、（有的話）瀏海、一個 App 視窗，再把膠囊疊上去。
    static func scene(_ s: ScreenGeometry, island: IslandScene, count: Int, dark: Bool, depth: CGFloat, path: String) throws {
        let W = s.frame.width, scale: CGFloat = 2
        let c = CGContext(data:nil,width:Int(W*scale),height:Int(depth*scale),bitsPerComponent:8,bytesPerRow:0,
                          space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
        c.scaleBy(x:scale,y:scale)
        // 全螢幕座標 → 畫布：畫布底 = 螢幕頂 - depth。
        c.translateBy(x:-s.frame.minX,y:-(s.frame.maxY-depth))
        let top = s.frame.maxY, bar = s.bar
        c.setFillColor(dark ? CGColor(red:0.10,green:0.12,blue:0.18,alpha:1) : CGColor(red:0.62,green:0.72,blue:0.86,alpha:1))
        c.fill(CGRect(x:s.frame.minX,y:top-depth,width:W,height:depth))
        // App 視窗：從選單列下面 12pt 開始。
        let win = CGRect(x:s.frame.minX+140,y:top-depth-40,width:W-280,height:depth+40-bar-12)
        c.setFillColor(CGColor(gray:dark ? 0.16 : 0.98,alpha:1))
        c.addPath(CGPath(roundedRect:win,cornerWidth:12,cornerHeight:12,transform:nil)); c.fillPath()
        c.setFillColor(CGColor(gray:dark ? 0.22 : 0.92,alpha:1))
        c.fill(CGRect(x:win.minX,y:win.maxY-36,width:win.width,height:24))
        c.addPath(CGPath(roundedRect:CGRect(x:win.minX,y:win.maxY-28,width:win.width,height:28),cornerWidth:12,cornerHeight:12,transform:nil)); c.fillPath()
        for (i,col) in [CGColor(red:1,green:0.37,blue:0.34,alpha:1),CGColor(red:1,green:0.74,blue:0.18,alpha:1),CGColor(red:0.16,green:0.79,blue:0.25,alpha:1)].enumerated() {
            c.setFillColor(col); c.fillEllipse(in:CGRect(x:win.minX+14+CGFloat(i)*20,y:win.maxY-20,width:12,height:12))
        }
        label(c,"BridgeCLI",win.midX-34,win.maxY-19,13,dark ? 0.8 : 0.3,bold:true)
        label(c,"主視窗（左邊是對話清單）",win.minX+24,win.maxY-80,15,dark ? 0.7 : 0.4)
        // 選單列
        c.setFillColor(CGColor(gray:dark ? 0.12 : 0.96,alpha:0.82))
        c.fill(CGRect(x:s.frame.minX,y:top-bar,width:W,height:bar))
        let ty = top-bar/2-4.5, ink: CGFloat = dark ? 0.95 : 0.1
        label(c,"",s.frame.minX+18,ty,14,ink)
        label(c,"BridgeCLI",s.frame.minX+44,ty,13,ink,bold:true)
        label(c,"編輯    顯示    視窗",s.frame.minX+128,ty,13,ink)
        label(c,"\(count)   Wi-Fi   週二 09:41",s.frame.maxX-200,ty,13,ink)
        // 硬體瀏海：全黑，下面兩角圓。
        if let n = s.notch {
            c.setFillColor(CGColor(gray:0,alpha:1))
            c.addPath(CGPath(roundedRect:n,cornerWidth:9,cornerHeight:9,transform:nil)); c.fillPath()
            c.fill(CGRect(x:n.minX,y:n.maxY-10,width:n.width,height:10))
        }
        // 膠囊（跟 App 同一套位置和畫法）
        var isl = island; isl.notch = s.anchor.width; isl.bar = bar; isl.placeholder = true
        let surface = Surface.island(isl)
        let f = Island.frame(on:s,size:surface.size)
        c.saveGState()
        c.translateBy(x:f.minX,y:f.minY)
        surface.draw(in:c,height:f.height,dark:dark,opaque:true)
        c.restoreGState()
        try save(c,path)
    }
    static func main() throws {
        guard CommandLine.arguments.count > 1 else { print("用法：./preview.sh <輸出資料夾>"); exit(1) }
        let dir = CommandLine.arguments[1].hasSuffix("/") ? CommandLine.arguments[1] : CommandLine.arguments[1] + "/"
        try FileManager.default.createDirectory(atPath:dir,withIntermediateDirectories:true)
        let mbp = ScreenGeometry(frame:CGRect(x:0,y:0,width:1512,height:982),visible:CGRect(x:0,y:0,width:1512,height:950),
                                 safeTop:32,left:CGSize(width:662.5,height:32),right:CGSize(width:662.5,height:32))
        // 示範資料（假的對話名稱）；權限畫面是 Claude Code 建檔時跳出來的那種。
        func row(_ key: String, _ title: String, _ status: String, _ t: Double, _ last: String, type: Bool = true) -> String {
            #"{"key":"\#(key)","title":"\#(title)","status":"\#(status)","mtime":\#(t),"canType":\#(type),"last":"\#(last)"}"#
        }
        let rows = [
            row("a","Hello world 範例｜Claude","wait",900,""),
            row("q","README 改寫｜Claude（工作）","ask",800,"開頭要用哪一版？"),
            row("f","資料整理｜Codex","idle",700,"API Error: 529 overloaded"),
            row("w1","登入頁 修版｜Claude","busy",600,"在跑單元測試…"),
            row("w2","API 文件 翻譯｜Gemini","busy",500,"翻到第 3 節"),
            row("w3","週報 整理｜Claude（工作）","busy",400,"讀最近兩天的紀錄"),
            row("r","報價單 草稿｜Claude","idle",300,"報價單改好了，放在 docs 資料夾。"),
        ]
        let notes = #"[{"id":"e1","k":"err","key":"f","text":"API Error: 529 overloaded，等一下再試","at":800}]"#
        func board(_ keep: [Int]) -> IslandBoard {
            let j = "{\"list\":[" + keep.map { rows[$0] }.joined(separator: ",") + "],\"notes\":" + notes + "}"
            return IslandBoard.build(try! JSONDecoder().decode(Inbox.self, from: Data(j.utf8)), replied: ["r"], dismissed: [])
        }
        let shot = (try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "Tests/權限畫面樣本.json"))) as! [String: Any])["text"] as! String
        let prompt = ApprovalPrompt.parse(shot)
        let reply = "開頭兩版都寫好了：\nA 版用問句開場，比較抓人。\nB 版直接講結論，節奏快。\n要用哪一版？"
        let all = Array(0..<rows.count)
        let states: [(String, IslandScene)] = [
            ("收合-等允許", IslandScene(board: board(all), notch: 0, bar: 0)),
            ("收合-等你", IslandScene(board: board(Array(1...6)), notch: 0, bar: 0)),
            ("收合-出錯", IslandScene(board: board(Array(2...6)), notch: 0, bar: 0)),
            ("收合-在跑", IslandScene(board: board(Array(3...6)), notch: 0, bar: 0)),
            ("展開-允許", IslandScene(board: board(all), expanded: true, notch: 0, bar: 0, approval: prompt, approvalLoaded: true)),
            ("展開-回覆", IslandScene(board: board(Array(1...6)), expanded: true, notch: 0, bar: 0, reply: reply)),
            ("展開-在跑", IslandScene(board: board(Array(3...6)), expanded: true, notch: 0, bar: 0)),
            ("展開-截斷只給打開", { var p = prompt!; p.truncated = true
                return IslandScene(board: board(all), expanded: true, notch: 0, bar: 0, approval: p, approvalLoaded: true) }()),
        ]
        for dark in [false,true] {
            let tail = dark ? "-深色" : ""
            for (name, isl) in states {
                try scene(mbp, island: isl, count: 2, dark: dark, depth: isl.expanded ? 330 : 120, path: dir + name + tail + ".png")
            }
        }
        print("預覽輸出到 \(dir)")
    }
}
