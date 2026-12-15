import AppKit
import WebKit

// 實機自拍：只在環境變數 BRIDGE_SIDEBAR_SNAPSHOT=<資料夾> 時啟用（給開發測試用，平常開 App 不會跑）。
// 用 App 自己的繪圖拍自己的視窗，不需要螢幕錄影權限。期間網頁的非 GET 請求一律擋下並記錄，結束後自動退出。
enum SnapshotMode {
    static let folder: URL? = DebugMode.compiled ? ProcessInfo.processInfo.environment["BRIDGE_SIDEBAR_SNAPSHOT"].map { URL(fileURLWithPath:$0) } : nil
    static let guardScript = """
        (() => { window.__blocked = [];
          const f = window.fetch;
          window.fetch = (p, o={}) => { const m = String(o.method || (p && p.method) || 'GET').toUpperCase();
            if (m !== 'GET') { window.__blocked.push(m + ' ' + String(p && p.url || p)); return Promise.reject(new Error('自拍模式不送出')); }
            return f(p, o); };
          const send = XMLHttpRequest.prototype.send, open = XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open = function(m, u, ...r) { this.__m = String(m).toUpperCase(); this.__u = u; return open.call(this, m, u, ...r); };
          XMLHttpRequest.prototype.send = function(b) { if (this.__m !== 'GET') { window.__blocked.push(this.__m + ' ' + this.__u); return; } return send.call(this, b); };
          navigator.sendBeacon = u => { window.__blocked.push('BEACON ' + u); return false; };
        })();
        """
}

extension App {
    func runSnapshot(_ folder: URL) {
        var log = ""
        func record(_ s: String) {
            log += s + "\n"
            try? log.write(to:folder.appendingPathComponent("實機_紀錄.txt"),atomically:true,encoding:.utf8)
        }
        func save(_ image: NSImage?, _ name: String) {
            guard let image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data:tiff),
                  let png = rep.representation(using:.png,properties:[:]) else { record("\(name) 拍攝失敗"); return }
            try? png.write(to:folder.appendingPathComponent(name + ".png"))
            record("\(name).png  \(Int(image.size.width))x\(Int(image.size.height))")
        }
        func viewImage(_ v: NSView) -> NSImage? {
            guard let rep = v.bitmapImageRepForCachingDisplay(in:v.bounds) else { return nil }
            v.cacheDisplay(in:v.bounds,to:rep)
            let image = NSImage(size:v.bounds.size)
            image.addRepresentation(rep)
            return image
        }
        func mjs(_ s: String) async -> String { (try? await main.browser.web.evaluateJavaScript(s)).map { "\($0)" } ?? "（讀不到）" }
        Task { @MainActor in
            try? FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
            record("實機自拍開始 \(Date())")
            for _ in 0..<40 { if main.browser.isReady { break }; try? await Task.sleep(for:.milliseconds(250)) }
            try? await Task.sleep(for:.seconds(2))
            record("主視窗 標題 \(main.window.title)  位置 \(main.window.frame)  看得到 \(main.isVisible)  可縮放 \(main.window.styleMask.contains(.resizable))  Dock 圖示 \(NSApp.activationPolicy() == .regular)")
            record("主視窗網址 \(await mjs("location.href"))  網頁就緒 \(main.browser.isReady)  清單筆數 \(await mjs("typeof LIST!=='undefined'?LIST.length:-1"))  輸入框 \(await mjs("!!document.querySelector('#composer')"))")
            record("伺服器 \(host.note)  畫面上的 App 視窗 \(NSApp.windows.filter(\.isVisible).map(\.title))（只該有主視窗）")
            await withCheckedContinuation { (done: CheckedContinuation<Void,Never>) in
                var finished = false
                main.browser.web.takeSnapshot(with:nil) { image, _ in if !finished { finished = true; save(image,"實機_主視窗"); done.resume() } }
                DispatchQueue.main.asyncAfter(deadline:.now()+6) { if !finished { finished = true; record("主視窗截圖逾時"); done.resume() } }
            }
            for _ in 0..<16 { if main.warning != nil { break }; try? await Task.sleep(for:.milliseconds(500)) }
            record("主畫面警告列 \(main.warning ?? "沒有")")
            if let frame = main.window.contentView.flatMap(viewImage) { save(frame,"實機_主視窗外框") }
            // 3100 同源的新視窗：在 App 內另開小視窗（自拍模式允許網頁自己開窗，才能不用滑鼠測）。
            let before = popups.count
            _ = await mjs("window.open('/icons/icon-512.png','_blank'),1")
            try? await Task.sleep(for:.seconds(2))
            record("同源新視窗：App 內小視窗 \(before) → \(popups.count)（應多 1）  標題 \(NSApp.windows.last(where:{ $0.isVisible && $0 !== main.window })?.title ?? "無")")
            if let w = NSApp.windows.last(where:{ $0.isVisible && $0.title.hasPrefix("icon-512") }) {
                if let v = w.contentView { save(viewImage(v),"實機_小視窗") }
                w.close()
            }
            settings.show()
            for _ in 0..<20 { try? await Task.sleep(for:.milliseconds(500)); if !settings.ownerValue.stringValue.isEmpty { break } }
            record("設定視窗 磁碟取用 \(settings.diskValue.stringValue)  伺服器 \(settings.serverValue.stringValue)  \(settings.ownerValue.stringValue)  開機自動 \(settings.login.state == .on)")
            if let v = settings.window.contentView { save(viewImage(v),"實機_設定") }
            settings.window.close()
            record("被擋下的非 GET 請求 \(await mjs("JSON.stringify(window.__blocked||[])"))")
            record("實機自拍結束，退出 App")
            quit()
        }
    }
}
