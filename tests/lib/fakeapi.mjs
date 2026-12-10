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
      artifacts: false, stt: false, usage: false, tickets: null, push: false, pushTest: false, quickModelChoices: false, role: false,
    },
    list: [{ key: KEY, acct: 'T', kind: 'claude', acctLabel: '測試帳', title: '測試對話', section: 'ws', status: 'idle', canType: true, where: '終端機', last: '', mtime: Date.now(), ctx: null, pinned: false }],
    items: [{ r: 'ai', t: '你好，我是假 AI', ts: new Date(Date.now() - 60000).toISOString() }],
    queue: [], status: 'idle', files: {},
    delay: {}, // 路徑 → 毫秒
    calls: [], // 每個 API 要求記一筆 { path, method, at, body }
    onSend: null, // (body, state) => 回應物件
    sttCount: 0,
  };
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
    const json = (obj, code = 200) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/' || u.pathname === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(html); }
    if (u.pathname === '/manifest.json') return json({ name: '測試交接' });
    if (!u.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
    switch (u.pathname) {
      case '/api/caps': return json(state.caps);
      case '/api/list': return json({ list: state.list, pending: [], now: Date.now(), order: ['ws'] });
      case '/api/msgs': return json({ items: state.items, files: [], handoffTargets: [], queue: state.queue, alive: true, canType: true, wait: false, status: state.status, mode: '', title: '' });
      case '/api/screen': return json({ text: 'ready\n> ' });
      case '/api/send': return json(state.onSend ? state.onSend(body, state) : { ok: true });
      case '/api/unqueue': state.queue = state.queue.filter(q => q.id !== body?.id); return json({ ok: true });
      case '/api/clis': return json({ list: [], role: null });
      case '/api/usage': return json({ usage: [] });
      case '/api/sections': return json({ sections: ['ws'] });
      case '/api/cmds': return json({ official: [], mine: [] });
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
