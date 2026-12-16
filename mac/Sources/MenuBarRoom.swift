import Foundation
import CoreGraphics

// 瀏海膠囊讓位給選單列右邊別的 App 的小圖示（Wi-Fi、電池以外，各 App 自己放的那些）。
// 這支只放純邏輯（Foundation＋CoreGraphics），離線測試直接編。
// App 那邊用 CGWindowListCopyWindowInfo 讀所有視窗的範圍，丟進來挑出「選單列上的小圖示」，
// 再算瀏海（沒有瀏海＝螢幕頂中線）左右各還能往外長多寬。讀視窗範圍不用螢幕錄影權限。
enum MenuBarRoom {
    static let statusLayer = 25         // 選單列小圖示的視窗層級（kCGStatusWindowLevel）
    static let gap: CGFloat = 6         // 膠囊跟最近的圖示至少留這麼寬
    static let maxIconWidth: CGFloat = 400

    // 一個視窗：CG 座標（主螢幕左上角原點、往下為正）。
    struct Window: Equatable {
        var number: Int
        var layer: Int
        var bounds: CGRect
    }
    // 瀏海左右兩邊各能往外長多寬（從瀏海邊算起；沒有瀏海＝從螢幕頂中線算起）。
    struct Room: Equatable {
        var left: CGFloat
        var right: CGFloat
        static let unlimited = Room(left: .greatestFiniteMagnitude, right: .greatestFiniteMagnitude)
    }

    // 挑出小圖示，換成 Cocoa 全螢幕座標（主螢幕左下角原點）。skip：自己的膠囊、小卡、側欄那些視窗編號。
    static func icons(_ windows: [Window], skip: Set<Int>, primaryHeight: CGFloat) -> [CGRect] {
        windows.filter { w in
            w.layer == statusLayer && !skip.contains(w.number) &&
            w.bounds.width > 0 && w.bounds.width <= maxIconWidth && w.bounds.height > 0 && w.bounds.height <= 60
        }.map { CGRect(x: $0.bounds.minX, y: primaryHeight - $0.bounds.maxY, width: $0.bounds.width, height: $0.bounds.height) }
    }

    // 這個螢幕選單列那一條上的圖示。被瀏海蓋住的（系統擠不下時藏到瀏海後面）不算。
    static func onBar(_ icons: [CGRect], screen s: ScreenGeometry) -> [CGRect] {
        let notch = s.notch?.insetBy(dx: 1, dy: 0)
        return icons.filter { r in
            r.midX > s.frame.minX && r.midX < s.frame.maxX &&
            abs(r.maxY - s.frame.maxY) <= 3 && r.height <= s.bar + 6 &&
            !(notch.map { r.intersects($0) } ?? false)
        }
    }

    static func room(on s: ScreenGeometry, icons: [CGRect]) -> Room {
        let a = s.anchor
        let bar = onBar(icons, screen: s)
        let rightEdge = bar.filter { $0.midX > a.midX }.map(\.minX).min().map { $0 - gap } ?? s.frame.maxX
        let leftEdge = bar.filter { $0.midX <= a.midX }.map(\.maxX).max().map { $0 + gap } ?? s.frame.minX
        return Room(left: max(0, (a.minX - leftEdge).rounded(.down)), right: max(0, (rightEdge - a.maxX).rounded(.down)))
    }
}

// 收合時膠囊兩耳怎麼放。
//   full：照舊（左耳 BridgeCLI 記號＋短名字，右耳顏色點＋標籤）；寬度不夠時名字截短。
//   slim：右邊空間不夠，兩耳都收窄：左耳只留 BridgeCLI 記號，右耳只留顏色點＋件數。
//   tuck：右邊連小記號都放不下，右耳不長，記號、顏色點、件數全放左耳。
// 滑鼠移上去照舊約 0.3 秒展開成完整小卡（展開時可以蓋過選單列，移開就收回）。
struct IslandFit: Equatable {
    enum Style: Equatable { case full, slim, tuck }
    var style: Style
    var left: CGFloat
    var right: CGFloat
    // 外框中心要從瀏海中心往右挪多少（tuck 時往左）。
    var shift: CGFloat { (right - left) / 2 }
}
