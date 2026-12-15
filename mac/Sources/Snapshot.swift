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
        func web() async -> NSImage? {
            // 網頁沒在畫（例如螢幕關著）時 takeSnapshot 可能一直不回，最多等 6 秒。
            await withCheckedContinuation { (done: CheckedContinuation<NSImage?,Never>) in
                var finished = false
                browser.web.takeSnapshot(with:nil) { image, _ in if !finished { finished = true; done.resume(returning:image) } }
                DispatchQueue.main.asyncAfter(deadline:.now()+6) { if !finished { finished = true; record("網頁截圖逾時（網頁沒有在畫面上重畫）"); done.resume(returning:nil) } }
            }
        }
        func js(_ s: String) async -> String { (try? await browser.web.evaluateJavaScript(s)).map { "\($0)" } ?? "（讀不到）" }
        Task { @MainActor in
            try? FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
            record("實機自拍開始 \(Date())")
            for _ in 0..<40 { try? await Task.sleep(for:.milliseconds(250)); if browser.isReady && view.count.title != "…" { break } }
            try? await Task.sleep(for:.seconds(2))
            record("主視窗開著時側邊欄自動收成細欄 \(collapsed)  面板寬 \(panel.frame.width)")
            if collapsed { toggle(); try? await Task.sleep(for:.milliseconds(600)) }
            record("網址 \(await js("location.href"))  網頁就緒 \(browser.isReady)")
            record("網頁清單筆數 \(await js("typeof LIST!=='undefined'?LIST.length:-1"))  輸入框存在 \(await js("!!document.querySelector('#composer')"))  上傳鈕存在 \(await js("!!document.querySelector('#attIn')"))")
            record("細欄待回數 \(view.count.title)  頭像 \(view.circles.count)  面板 \(panel.frame)  小卡 \(overlays.cards.count)（第一輪應為 0）  瀏海 \(overlays.pill == nil ? "隱藏" : "顯示")")
            try? await Task.sleep(for:.seconds(2))
            record("排版 \(await js("JSON.stringify({w:innerWidth,h:innerHeight,sx:scrollX,sw:document.documentElement.scrollWidth,vis:document.visibilityState,focus:document.hasFocus(),op:[...document.querySelectorAll('body,#app,#items,.list,main')].map(e=>(e.id||e.className||e.tagName)+':'+getComputedStyle(e).opacity+'/'+getComputedStyle(e).filter+'/'+getComputedStyle(e).transform),cls:document.body.className+'|'+(document.querySelector('#app')||{}).className})"))")
            save(await web(),"實機_展開")
            // 主視窗：一般視窗、Dock 圖示、跟側邊欄共用資料。
            for _ in 0..<40 { if main.browser.isReady { break }; try? await Task.sleep(for:.milliseconds(250)) }
            try? await Task.sleep(for:.seconds(2))
            func mjs(_ s: String) async -> String { (try? await main.browser.web.evaluateJavaScript(s)).map { "\($0)" } ?? "（讀不到）" }
            record("主視窗 標題 \(main.window.title)  位置 \(main.window.frame)  看得到 \(main.isVisible)  可縮放 \(main.window.styleMask.contains(.resizable))  Dock 圖示 \(NSApp.activationPolicy() == .regular)")
            record("主視窗網址 \(await mjs("location.href"))  網頁就緒 \(main.browser.isReady)  清單筆數 \(await mjs("typeof LIST!=='undefined'?LIST.length:-1"))  輸入框 \(await mjs("!!document.querySelector('#composer')"))")
            let token = "share-\(Int(Date().timeIntervalSince1970))"
            _ = await mjs("localStorage.setItem('__bridgeAppShare','\(token)'),1")
            _ = await mjs("document.cookie='__bridgeAppShare=\(token); path=/; max-age=60',1")
            try? await Task.sleep(for:.milliseconds(1500))
            let seen = await js("localStorage.getItem('__bridgeAppShare')")
            let cookie = await js("document.cookie.includes('__bridgeAppShare=\(token)')")
            _ = await mjs("localStorage.removeItem('__bridgeAppShare'),document.cookie='__bridgeAppShare=; path=/; max-age=0',1")
            record("共用資料：主視窗寫入 \(token)，1.5 秒後側邊欄讀到 localStorage \(seen)（一致 \(seen == token)）、Cookie 一致 \(cookie)")
            record("同一個資料區 \(main.browser.web.configuration.websiteDataStore === browser.web.configuration.websiteDataStore)  伺服器 \(host.note)")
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
            record("同源新視窗：App 內小視窗 \(before) → \(popups.count)（應多 1）  標題 \(NSApp.windows.last(where:{ $0.isVisible && $0 !== main.window && $0 !== panel })?.title ?? "無")")
            if let w = NSApp.windows.last(where:{ $0.isVisible && $0.title.hasPrefix("icon-512") }) {
                if let v = w.contentView { save(viewImage(v),"實機_小視窗") }
                w.close()
            }
            settings.show()
            for _ in 0..<20 { try? await Task.sleep(for:.milliseconds(500)); if !settings.ownerValue.stringValue.isEmpty { break } }
            record("設定視窗 磁碟取用 \(settings.diskValue.stringValue)  伺服器 \(settings.serverValue.stringValue)  \(settings.ownerValue.stringValue)  開機自動 \(settings.login.state == .on)")
            if let v = settings.window.contentView { save(viewImage(v),"實機_設定") }
            settings.window.close()
            if let pill = overlays.pill {
                save(viewImage(pill.materialView),"實機_瀏海")
                overlays.hover(true)
                try? await Task.sleep(for:.milliseconds(400))
                save(viewImage(pill.materialView),"實機_瀏海展開")
                record("瀏海展開列數 \(pill.buttons.count)")
            }
            let first = view.avatars.first
            if let first {
                // 模擬一張小卡看樣子（不送系統通知）；同一視窗再塞一次應被 1 分鐘節流擋下。
                let shown1 = overlays.enqueue([.init(kind:.wait,avatar:first)])
                let shown2 = overlays.enqueue([.init(kind:.wait,avatar:first)])
                record("模擬小卡：第一次跳 \(shown1.count) 張，同視窗馬上再跳 \(shown2.count) 張（應為 0）")
                try? await Task.sleep(for:.milliseconds(400))
                if let card = overlays.cards.first { save(viewImage(card.materialView),"實機_小卡") ; record("小卡位置 \(card.frame)") }
                toggle()
                try? await Task.sleep(for:.milliseconds(500))
                save(viewImage(view),"實機_細欄")
                record("收起後面板 \(panel.frame)")
                if let card = overlays.cards.first, let open = card.buttons.first {
                    open.performClick(nil)
                    record("按小卡「打開」")
                } else { show(first) }
                try? await Task.sleep(for:.seconds(5))
                let target = first.destination.argument
                let picked = await mjs("typeof CUR!=='undefined'&&CUR?CUR.key:(typeof PENDNAME!=='undefined'?PENDNAME:'')")
                record("主視窗開著，點小卡在主視窗打開  目標 \(target)  網頁目前開的 \(picked)  一致 \(picked == target)")
                await withCheckedContinuation { (done: CheckedContinuation<Void,Never>) in
                    var finished = false
                    main.browser.web.takeSnapshot(with:nil) { image, _ in if !finished { finished = true; save(image,"實機_主視窗打開對話"); done.resume() } }
                    DispatchQueue.main.asyncAfter(deadline:.now()+6) { if !finished { finished = true; done.resume() } }
                }
            } else { record("目前清單沒有對話，略過小卡和打開測試") }
            record("被擋下的非 GET 請求 \(await js("JSON.stringify(window.__blocked||[])"))")
            record("實機自拍結束，退出 App")
            quit()
        }
    }
}
