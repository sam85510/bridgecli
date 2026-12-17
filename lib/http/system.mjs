import { registerUpdates } from './updates.mjs';
import fs from 'node:fs';
import path from 'node:path';

export function registerSystem(on, {
  CLIVER, DATA, SYSNOW, body, bugReport, capabilities, directLocal, notifyManager, perfData, send,
  setupMark, setupStatus, setupTailscale
}) {
  registerUpdates(on, body, send);
  function logEvents(req, events) {
    const lines = events.map(ev => JSON.stringify({ t: new Date().toISOString(), ua: String(req.headers['user-agent'] || '').slice(0, 120), ...(typeof ev === 'object' && ev ? ev : { msg: String(ev) }) }).slice(0, 2000));
    const f = path.join(DATA, 'client.log');
    try { if (fs.existsSync(f) && fs.statSync(f).size > 2e6) fs.renameSync(f, f + '.1'); } catch { }
    if (lines.length) fs.appendFileSync(f, lines.join('\n') + '\n');
  }

  on('POST', '/api/clientlog', async function handleClientlog(req, res, u) {
    // 手機端的錯誤和語音事件記在電腦上，當掉時查得到
    let b; try { b = await body(req); } catch { return send(res, 400, { error: 'bad' }); }
    const events = (Array.isArray(b?.events) ? b.events : []).slice(0, 50);
    logEvents(req, events);
    for (const ev of events)


      if (ev && ev.k === 'error' && !/^ResizeObserver loop/.test(String(ev.msg || '')) && !(/^Script error\.?$/.test(String(ev.msg || '')) && !String(ev.src || '').replace(/[:0\s]/g, ''))) notifyManager('client:' + String(ev.msg).slice(0, 80) + ev.src, `網頁出錯：${String(ev.msg).slice(0, 300)}（位置 ${ev.src || '?'}）。裝置：${/iPhone|iPad|Android/.exec(req.headers['user-agent'] || '')?.[0] || '電腦'}。完整紀錄在交接程式的 data/client.log。請找交接程式的工程師修。`);
    return send(res, 200, { ok: true });
  });

  on('*', '/api/caps', async function handleCaps(req, res, u) {
    return send(res, 200, capabilities());
  });

  on('POST', '/api/bugreport', async function handleBugreport(req, res, u) {

    try { return send(res, 200, await bugReport(req)); } catch (e) { return send(res, e.code || 500, { error: e instanceof SyntaxError ? '資料讀不懂' : String(e.message || e) }, e.code === 413 ? { connection: 'close' } : {}); } // 太大的沒讀完：回完就關這條連線，不讓下一個要求接著用
  });

  on('GET', '/api/sys', async function handleSys(req, res, u) {
    return send(res, 200, { sys: SYSNOW.get() });
  });

  on('GET', '/api/perf', async function handlePerf(req, res, u) {
    return send(res, 200, await perfData());
  });


  on('*', '/api/cliver', async function handleCliver(req, res, u) {
    return send(res, 200, req.method === 'POST' ? await CLIVER.handle(await body(req)) : CLIVER.state());
  });

  on('GET', '/api/setup', async function handleSetup(req, res, u) {
    return send(res, 200, await setupStatus());
  });

  on('POST', '/api/setup/done', async function handleSetupDone(req, res, u) {
    const b = await body(req); return send(res, 200, { done: setupMark(b.skip ? 'skip' : 'finish') });
  });

  on('POST', '/api/setup/tailscale', async function handleSetupTailscale(req, res, u) {
    // 會改這台電腦的 Tailscale 設定：只准在電腦上直接按，手機或轉發進來的一律擋
    if (!directLocal(req)) return send(res, 403, { ok: false, msg: '這一步只能在電腦上按（會改這台電腦的 Tailscale 設定）。' });
    const b = await body(req);
    if (b.confirm !== true) return send(res, 400, { ok: false, msg: '要先按確認。' });
    return send(res, 200, await setupTailscale());
  });
}
