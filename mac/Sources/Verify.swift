import AppKit
import WebKit

extension App {
    // 只讀一次 /api/list。後續點按在隔離頁內完成，絕不觸發通知授權或送出通知。
    func verify() {
        let folder = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
        let shots = folder.appendingPathComponent("截圖")
        var log = ""
        func record(_ text: String) {
            log += text + "\n"
            print(text)
            try? log.write(to:shots.appendingPathComponent("第二輪驗證.txt"),atomically:false,encoding:.utf8)
        }
        func capture(_ window: NSWindow,_ name: String) throws {
            window.contentView?.layoutSubtreeIfNeeded()
            window.displayIfNeeded()
            record("\(name) 位置 \(window.frame) 鍵盤焦點 \(window.isKeyWindow)")
            let file = shots.appendingPathComponent(name + ".png")
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath:"/usr/sbin/screencapture")
            proc.arguments = ["-x","-o","-l",String(window.windowNumber),file.path]
            try proc.run()
            proc.waitUntilExit()
            guard proc.terminationStatus == 0 else { throw CocoaError(.fileWriteUnknown) }
        }
        func checkTarget(_ a: Avatar) async throws {
            try await Task.sleep(for:.milliseconds(550))
            let expr: String
            switch a.destination {
            case .chat: expr = "CUR?.key"
            case .pending: expr = "PENDNAME"
            }
            let selected = try await browser.web.evaluateJavaScript(expr)
            guard selected as? String == a.destination.argument && !collapsed else { throw CocoaError(.coderReadCorrupt) }
            record("已展開並開啟指定目標")
        }
        Task { @MainActor in
            defer { quit() }
            do {
                try FileManager.default.createDirectory(at:shots,withIntermediateDirectories:true)
                view.brand.stringValue = "BridgeCLI  ·  唯讀驗證"
                record("第二輪唯讀驗證，未註冊快捷鍵、未要求系統通知")
                var prefix = ""
                let inbox: Inbox
                let sample = folder.appendingPathComponent("Tests/清單樣本_api_list.json")
                do {
                    let data = try await browser.feed.get("/api/list")
                    inbox = try browser.accept(data)
                    record("3100 GET /api/list 成功，\(inbox.list.count) 筆對話")
                } catch {
                    prefix = "真實樣本-"
                    record("GET 或解碼失敗 \(error)，採用已存真實清單")
                    inbox = try browser.accept(Data(contentsOf:sample))
                }
                let expectedCount = inbox.list.filter { !$0.key.isEmpty }.count
                var webReady = false
                for _ in 0..<60 {
                    try await Task.sleep(for:.milliseconds(150))
                    if (try? await browser.web.evaluateJavaScript("typeof LIST !== 'undefined' && LIST.length === \(expectedCount)")) as? Bool == true { webReady = true; break }
                }
                record("網頁清單與原生清單一致 \(webReady)")
                let summary = inbox.summary
                record("待回 \(summary.count)  細欄 \(view.count.title)  頭像 \(view.circles.count)")
                guard view.count.title == String(summary.count), view.circles.count == summary.avatars.count,
                      overlays.cards.isEmpty else { throw CocoaError(.coderReadCorrupt) }
                try capture(panel,prefix+"展開")
                view.fold.performClick(nil)
                try await Task.sleep(for:.milliseconds(500))
                guard panel.frame == Placement.frame(in:screen,width:width,collapsed:true) else { throw CocoaError(.coderReadCorrupt) }
                try capture(panel,prefix+"細欄")
                var demo = summary
                if demo.count == 0 {
                    demo = try browser.accept(Data(contentsOf:sample)).summary
                    prefix = "真實樣本-"
                    record("目前無待回，以下使用已存真實清單示範。")
                    try await Task.sleep(for:.milliseconds(400))
                }
                guard let first = demo.avatars.first, let pill = overlays.pill else { throw CocoaError(.fileReadUnknown) }
                overlays.enqueue([.init(kind:.wait,avatar:first)])
                overlays.hover(true)
                try await Task.sleep(for:.milliseconds(350))
                guard let card = overlays.cards.first, card.frame.width == 300,
                      pill.buttons.count == min(3,demo.count), !card.isKeyWindow, !pill.isKeyWindow else { throw CocoaError(.coderReadCorrupt) }
                record("小卡為本機模擬事件，未送系統通知")
                try capture(card,prefix+"小卡")
                try capture(pill,prefix+"瀏海展開")
                card.buttons.first?.performClick(nil)
                try await checkTarget(first)
                view.fold.performClick(nil)
                try await Task.sleep(for:.milliseconds(400))
                overlays.hover(true)
                guard let last = pill.buttons.last else { throw CocoaError(.coderReadCorrupt) }
                let target = demo.avatars[pill.buttons.count-1]
                last.performClick(nil)
                try await checkTarget(target)
                view.fold.performClick(nil)
                try await Task.sleep(for:.milliseconds(400))
                view.circles.first?.performClick(nil)
                try await checkTarget(first)
                guard webReady else { throw CocoaError(.coderReadCorrupt) }
                record("驗證結束，關閉側邊欄。")
            } catch { record("驗證失敗 \(error)") }
        }
    }
}
