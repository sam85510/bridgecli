// 頁面測試用的小假 API：送真的 public/index.html（唯讀），其他 /api/* 回罐頭資料，延遲可控。
// 不接真伺服器、不碰 tmux。BRIDGE_TEST_INDEX 可指定另一份 index.html（驗證測試抓得到舊 bug 用）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { BRIDGE, sleep } from './instance.mjs';

export const SID = '11111111-2222-3333-4444-555555555555';
export const KEY = 'T:' + SID;

export function defaultState() {
  return {
    caps: {
      appName: '測試交接', accounts: [{ id: 'T', label: '測試帳', provider: 'claude', canLaunch: true, toDesktop: false, fromDesktop: false }],
      defaultAccountId: 'T', defaultWorkspaceId: 'ws', workspaces: [{ id: 'ws', label: 'ws' }], scheduleModes: { default: '跟開新對話一樣' },
      artifacts: false, stt: false, usage: false, tickets: null, push: false, pushTest: false, quickModelChoices: false, role: false, sendIds: true,
    },
    list: [{ key: KEY, acct: 'T', kind: 'claude', acctLabel: '測試帳', title: '測試對話', section: 'ws', status: 'idle', canType: true, where: '終端機', last: '', mtime: Date.now(), ctx: null, pinned: false }],
    items: [{ r: 'ai', t: '你好，我是假 AI', ts: new Date(Date.now() - 60000).toISOString() }],
    queue: [], status: 'idle', files: {},
    delay: {}, // 路徑 → 毫秒
    calls: [], // 每個 API 要求記一筆 { path, method, at, body }
    onSend: null, // (body, state) => 回應物件；帶 code 就用那個狀態碼
    onUnqueue: null, now: null, // 取消時回什麼；now()＝主機的時間（回應的 Date 標頭）
    sttCount: 0,
    pins: {}, // 對話 key → 釘選的訊息
    notes: [], pending: [], // 通知欄：伺服器記的事件、開新對話的狀態
    links: [], lpins: { all: [], chats: {} }, // 對話裡的網址、釘選的網頁
    switchPreview: null, // 換家預覽（沒設就回「權限和工具都一樣」）
    // 對話延續：每個對話自己的訊息（沒設就用 items）、前一段是誰、/api/chain 回的前面幾段、收進接續那列的、換家時要做什麼
    itemsBy: {}, prevOf: {}, chains: {}, folded: [], onSwitch: null,
    msgsBy: {}, onResume: null, // 關掉的對話接回：某對話的 /api/msgs 改哪些欄位、按接回時回什麼
  };
}

function lpinsFor(state, k) {
  const lp = state.lpins || { all: [], chats: {} };
  return [...lp.all.map(p => ({ ...p, scope: 'all' })), ...((k && lp.chats[k]) || []).map(p => ({ ...p, scope: 'chat' }))].sort((a, b) => b.at - a.at);
}

export async function startFakeApi(state = defaultState()) {
  const html = fs.readFileSync(process.env.BRIDGE_TEST_INDEX || path.join(BRIDGE, 'public', 'index.html'), 'utf8').replaceAll('__BRIDGE_APP_NAME__', '測試交接');
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    let body = null; try { body = JSON.parse(raw.toString() || 'null'); } catch { }
    state.calls.push({ path: u.pathname, method: req.method, at: Date.now(), body, size: raw.length });
    const d = state.delay[u.pathname]; if (d) await sleep(d);
    const json = (obj, code = 200) => { res.writeHead(code, { ...(state.now ? { date: new Date(state.now()).toUTCString() } : {}), 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/' || u.pathname === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(state.html || html); } // state.html：測試模擬「頁面檔換新版」
    const i18n = u.pathname.match(/^\/i18n\/(en|translate)\.js$/);
    if (i18n) { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(path.join(process.env.BRIDGE_TEST_INDEX ? path.dirname(process.env.BRIDGE_TEST_INDEX) : path.join(BRIDGE, 'public'), 'i18n', i18n[1] + '.js'))); }
    if (u.pathname === '/manifest.json') return json({ name: '測試交接' });
    if (!u.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
    switch (u.pathname) {
      case '/api/caps': return json(state.caps);
      case '/api/old': return json(state.old || { list: [], sleep: [] }); // 舊對話清單（含重開機前開著的）
      case '/api/list': return json({ perfAlerts: state.perfAlerts || [], list: state.list, folded: state.folded || [], pending: state.pending || [], notes: state.notes || [], lpins: (state.lpins?.all || []).map(p => ({ ...p, scope: 'all' })), now: Date.now(), order: ['ws'] });
      case '/api/chain': return json({ segs: (state.chains || {})[u.searchParams.get('key')] || [] });
      case '/api/switch': return json(state.onSwitch ? state.onSwitch(body, state) : { name: 'sw-1' });
      case '/api/msgs': return json({ prev: (state.prevOf || {})[u.searchParams.get('key')] || '', items: (state.itemsBy || {})[u.searchParams.get('key')] || state.items, files: [], handoffTargets: [], queue: state.queue, pins: state.pins[u.searchParams.get('key')] || [], alive: true, canType: true, wait: false, status: state.status, mode: '', title: '', model: state.model, modelName: state.modelName, effort: state.effort, ...((state.msgsBy || {})[u.searchParams.get('key')] || {}) }); // msgsBy：某個對話改回傳的欄位（例 alive:false 模擬已經關了）
      case '/api/screen': return json(state.screen || { text: 'ready\n> ' }); // state.screen：{ text, ask }（權限選單和它的指紋）
      case '/api/key': { const r = state.onKey ? state.onKey(body, state) : { ok: true }; return json(r, r?.code || (r?.error ? 400 : 200)); } // 按鍵回什麼（例 409 題目換了）
      case '/api/new': { const r = state.onNew ? state.onNew(body, state) : { name: 'new-1' }; return json(r, r?.error ? 400 : 200); } // 開新對話回什麼
      case '/api/send': { const r = state.onSend ? state.onSend(body, state) : { ok: true }; return json(r, r?.code || (r?.error ? 400 : 200)); } // 回 error 就當 400（模擬「不能從這裡打字」）
      case '/api/resume': { const r = state.onResume ? state.onResume(body, state) : { name: 'resume-1' }; return json(r, r?.error ? 400 : 200); }
      case '/api/msgpins': {
        const k = body?.key, l = (state.pins[k] || []).filter(p => p.id !== body.id);
        if (body?.on) l.push({ id: body.id, r: body.r, t: body.t, ts: body.ts, at: Date.now() });
        state.pins[k] = l;
        return json({ ok: true, pins: l });
      }
      case '/api/links': {
        const k = u.searchParams.get('key') || '';
        return json({ links: state.links || [], pins: lpinsFor(state, k) });
      }
      case '/api/linkpins': {
        if (req.method !== 'POST') return json({ pins: lpinsFor(state, u.searchParams.get('key') || '') });
        const lp = state.lpins, url = body?.url, k = body?.key || '';
        lp.all = lp.all.filter(p => p.url !== url); if (k) lp.chats[k] = (lp.chats[k] || []).filter(p => p.url !== url);
        if (body?.on) { const p = { url, host: new URL(url).host, title: body.title || '', at: Date.now() }; if (k && body.scope === 'chat') lp.chats[k].push(p); else lp.all.push(p); }
        return json({ ok: true, pins: lpinsFor(state, k) });
      }
      case '/api/compact': { // 自動壓縮：state.compact = { enabled, window, shared }；model 照頁面送來的
        const c = state.compact || (state.compact = { enabled: true, window: 'auto', shared: ['Work'] });
        if (req.method === 'POST') { if (state.compactErr) return json({ error: state.compactErr }, 400); c.enabled = !!body?.enabled; }
        return json({ ok: true, ...c, model: (req.method === 'POST' ? body?.model : u.searchParams.get('model')) || '', windows: ['auto', '200k', '350k', '500k', '1m'] });
      }
      case '/api/switch/preview': return json(state.switchPreview || { ok: true, notes: [], from: {}, to: {} });
      case '/api/unqueue': if (state.onUnqueue) { const r = state.onUnqueue(body, state); return json(r, r?.code || (r?.error ? 400 : 200)); } state.queue = state.queue.filter(q => q.id !== body?.id); return json({ ok: true });
      case '/api/clis': return json({ list: [], role: null });
      case '/api/shared': return json(state.shared || { enabled: false, list: [] }); // 共用 Chrome：state.shared = { enabled, ready, token, noAsk, list }
      case '/api/usage': return json({ usage: state.usage || [], order: state.usageOrder ?? null });
      case '/api/usage-order': state.usageOrder = body?.order; return json({ ok: true, order: body?.order }); // 用量順序手機電腦共用
      case '/api/cliver': { (state.cliverPosts ||= []).push(body); return json({ on: true, list: state.cliver || [], kinds: state.cliverKinds || {} }); } // 供應商版本
      case '/api/main': { // 主帳號：預設回選好的那個，caps 跟著換（跟真伺服器一樣，換了以後 /api/caps 讀到新的）
        const r = state.onMain ? state.onMain(body, state) : { mainAccountId: body?.id || state.caps.baseAccountId || state.caps.defaultAccountId, mainSet: !!body?.id };
        if (!r.error) Object.assign(state.caps, { mainAccountId: r.mainAccountId, mainSet: r.mainSet, defaultAccountId: r.mainAccountId });
        return json(r, r.error ? 400 : 200);
      }
      case '/api/usage-detail': return json(state.usageDetail ? state.usageDetail(Number(u.searchParams.get('days')) || 7, state) : { pending: true }); // 用量明細：state.usageDetail(days) 回罐頭資料
      case '/api/sections': return json({ sections: ['ws'] });
      case '/api/perf': return json(state.perf || { at: Date.now(), snapshot: {}, alerts: [], history: [] }); // 電腦狀況
      case '/api/bugreport': { const r = state.onBug ? state.onBug(body, state) : { ok: true, dir: 'x' }; return json(r, r?.code || (r?.error ? 400 : 200)); } // 回報問題
      case '/api/cmds': return json(state.cmds || { official: [], mine: [] }); // state.cmds：指令清單（測斜線清單）
      case '/api/stt': state.sttCount++; return json({ text: '段' + state.sttCount });
      case '/api/file': {
        const p = u.searchParams.get('p'), f = state.files[p];
        if (!f) return json({ error: '找不到' }, 404);
        res.writeHead(200, { 'content-type': f.type, 'cache-control': 'no-store' });
        return res.end(f.body);
      }
      default: return json({ ok: true });
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { port, url: `http://127.0.0.1:${port}/`, state, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }) };
}

// 一個 1x1 的 PNG
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
// 最小的 PDF
export const PDF = Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
