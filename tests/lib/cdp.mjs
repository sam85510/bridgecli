// 本機 Chrome 無頭模式＋Node 內建 WebSocket 講 CDP。用暫存的使用者資料夾，不碰你平常用的 Chrome 設定檔。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
try { os.setPriority(0, 19); } catch { } // 平行跑（不經 index.js）也降到最低優先，不跟正式伺服器搶
import path from 'node:path';
import { sleep } from './instance.mjs';
import { OWN, own } from './run-guard.mjs';

export const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export async function launchChrome({ extraArgs = [] } = {}) {
  if (!fs.existsSync(CHROME)) throw new Error('找不到 Chrome：' + CHROME);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgetest-chrome-'));
  OWN.profiles.add(profile); // 收尾檢查用
  const args = [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
    '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--password-store=basic', '--use-mock-keychain',
    ...extraArgs, 'about:blank',
  ];
  const proc = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  OPEN.add(proc); proc.once('exit', () => OPEN.delete(proc));
  own(proc.pid, '--user-data-dir=' + profile); // 收尾檢查只收這輪登記的程序
  let err = '';
  proc.stderr.on('data', d => { err += d; });
  const t0 = Date.now();
  let wsUrl = null;
  while (!wsUrl) {
    const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) wsUrl = m[1];
    else {
      try { const [port, p] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n'); if (port && p) wsUrl = `ws://127.0.0.1:${port}${p}`; } catch { }
    }
    if (proc.exitCode !== null) throw new Error('Chrome 開不起來：' + err.slice(-500));
    if (Date.now() - t0 > 20000) { killTree(proc); throw new Error('Chrome 20 秒沒開好：' + err.slice(-500)); }
    if (!wsUrl) await sleep(50);
  }
  const cdp = await connect(wsUrl);
  return {
    cdp, proc, profile,
    async newPage(opts) { return newPage(cdp, opts); },
    async close() {
      try { await Promise.race([cdp.send('Browser.close'), sleep(1500)]); } catch { }
      cdp.close();
      await Promise.race([new Promise(r => proc.once('exit', r)), sleep(3000)]);
      killTree(proc);
      // Chrome 會順手帶起 GoogleUpdater／crashpad，它們接著 Chrome 的錯誤輸出（stderr）活很久；不放掉我們這端，整套測試跑完程序不會結束
      try { proc.stderr?.destroy(); proc.unref(); } catch { }
      for (let i = 0; i < 10; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(200); } }
    },
  };
}
// 整套測試被中途砍掉時 close() 不會跑；Chrome 是另開一組程序（detached），不會跟著死 → 結束前同步殺掉還開著的
const OPEN = new Set();
process.on('exit', () => { for (const p of OPEN) killTree(p); OPEN.clear(); });
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGALRM', 142]]) process.on(sig, () => process.exit(code));
function killTree(proc) {
  try { process.kill(-proc.pid, 'SIGKILL'); } catch { }
  try { proc.kill('SIGKILL'); } catch { }
}

function connect(url) {
  return new Promise((ok, bad) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map(), listeners = new Set();
    ws.onmessage = ev => {
      const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        m.error ? p.bad(new Error(p.method + '：' + m.error.message)) : p.ok(m.result);
      } else for (const l of listeners) l(m);
    };
    ws.onerror = e => bad(new Error('CDP 連不上：' + (e.message || '')));
    ws.onopen = () => ok({
      send(method, params = {}, sessionId) {
        const i = ++id;
        ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
        return new Promise((ok2, bad2) => pending.set(i, { ok: ok2, bad: bad2, method }));
      },
      on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      close() { try { ws.close(); } catch { } },
    });
  });
}

// 開一個分頁（預設手機寬 375）
// lang：介面語言（預設中文，跑測試的電腦是哪國語言都一樣）；null＝不設，照瀏覽器語言
async function newPage(cdp, { width = 375, height = 812, mobile = true, lang = 'zh' } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => cdp.send(m, p, sessionId);
  const errors = [];
  const off = cdp.on(m => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === 'Page.javascriptDialogOpening') S('Page.handleJavaScriptDialog', { accept: true }).catch(() => { });
  });
  await S('Page.enable'); await S('Runtime.enable');
  await S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
  if (mobile) await S('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  if (lang) await S('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.getItem('blang') || localStorage.setItem('blang', ${JSON.stringify(lang)}); } catch { }` });
  const page = {
    sessionId, targetId, errors, send: S,
    async eval(expr) {
      const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('頁面執行錯誤：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async goto(url) {
      const loaded = new Promise(r => { const o = cdp.on(m => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { o(); r(); } }); });
      await S('Page.navigate', { url });
      await Promise.race([loaded, sleep(10000)]);
    },
    async waitFor(expr, { timeout = 8000, what = expr } = {}) {
      const t0 = Date.now(); let v;
      while (Date.now() - t0 < timeout) { try { v = await page.eval(expr); if (v) return v; } catch { } await sleep(50); }
      throw new Error(`頁面等 ${timeout}ms 還沒等到：${what}`);
    },
    async key(key, code = key, keyCode = 0) {
      await S('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode });
      await S('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
    },
    async tap(selector) {
      const box = await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (!box) throw new Error('找不到 ' + selector);
      for (const type of ['mousePressed', 'mouseReleased']) await S('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    },
    async close() { off(); try { await cdp.send('Target.closeTarget', { targetId }); } catch { } },
  };
  return page;
}
