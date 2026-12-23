// 共編連結接在真的伺服器上：預設關、開關、只有拿到連結的人進得來、進來也碰不到 BridgeCLI 別的功能（AI 用假的，不花額度）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, waitFor } from './lib/instance.mjs';

let I, page;
const guest = { headers: { 'tailscale-user-login': 'friend@example.org', 'tailscale-user-name': 'Friend', host: 'mac.tail1.ts.net' } };
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({ config: ({ dirs }) => ({
    setup: { wizard: false, tailscale: path.join(dirs.tmp, 'tailscale') },
    claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: path.join(dirs.tmp, 'claude'), args: [], configDir: dirs.cfg }] },
  }), env: ({ dirs }) => {
    // 假 tailscale：說已登入、已把這個埠轉出去。假 claude：把「舊」改成「新」
    fs.writeFileSync(path.join(dirs.tmp, 'tailscale'), `#!${process.execPath}\nconst a=process.argv.slice(2);console.log(JSON.stringify(a[0]==='serve'?{Web:{'mac.tail1.ts.net:443':{Handlers:{'/':{Proxy:'http://127.0.0.1:'+process.env.BRIDGE_PORT}}}}}:{BackendState:'Running',Self:{DNSName:'mac.tail1.ts.net.'}}))`, { mode: 0o755 });
    fs.writeFileSync(path.join(dirs.tmp, 'claude'), `#!${process.execPath}\nconst fs=require('fs');if(process.argv.includes('--restricted')){fs.writeFileSync('page.html',fs.readFileSync('page.html','utf8').replace('舊','新'));console.log(JSON.stringify({result:'標題改好了'}))}`, { mode: 0o755 });
    return {};
  } });
  page = path.join(I.dirs.ws, 'report.html');
  fs.writeFileSync(page, '<!doctype html><html><head><title>報告</title></head><body><h1>舊標題</h1></body></html>');
  fs.writeFileSync(path.join(I.dirs.data, 'artifacts-index.json'), JSON.stringify({ version: 1, files: { x: { mtime: 1, size: 1, publications: { t1: { id: 'demoPage1', url: 'https://claude.ai/artifact/demoPage1', title: '報告', at: Date.now(), cwd: I.dirs.ws, file_path: page } } } } }));
});
after(async () => { await I?.stop(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

test('預設關：/p/ 對主人和別人都是 404，舊的看頁面方式照常', async () => {
  assert.deepEqual((await I.get('/api/page-share')).json, { on: false, can: true, claude: true });
  for (const o of [{}, guest]) assert.equal((await I.get('/p/demoPage1/', o)).status, 404);
  assert.equal((await I.post('/p/demoPage1/share', {})).status, 404);
  assert.equal((await I.get('/api/view/demoPage1/')).status, 200);
});

test('別人改過的頁在主人面前打開，也不能用主人的身分叫 BridgeCLI 做事', async () => {
  const raw = (p, headers) => fetch(`http://127.0.0.1:${I.port}${p}`, { method: 'POST', headers, body: '{"on":true}' }).then(r => r.status);
  const J = 'application/json', at = `http://127.0.0.1:${I.port}`;
  assert.equal(await raw('/api/page-share', { 'content-type': 'text/plain; application/json' }), 415, '假裝成 JSON');
  for (const h of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'null' }, { origin: 'https://evil.example' }])
    for (const p of ['/api/page-share', '/api/new', '/api/upload', '/api/stt', '/api/clientlog']) assert.equal(await raw(p, { 'content-type': J, ...h }), 403, p + JSON.stringify(h));
  assert.equal((await I.get('/api/page-share')).json.on, false);
  for (const h of [{}, { origin: at }, { 'sec-fetch-site': 'same-origin', origin: at }]) { assert.equal(await raw('/api/page-share', { 'content-type': J + '; charset=utf-8', ...h }), 200); await I.post('/api/page-share', { on: false }); }
});

test('打開、給連結、別人改、關掉', async () => {
  assert.equal((await I.post('/api/page-share', { on: true }, guest)).status, 401, '別人不能打開總開關');
  assert.equal((await I.post('/api/page-share', { on: 'yes' })).status, 400);
  assert.equal((await I.post('/api/page-share', { on: true })).json.on, true);
  assert.equal((await I.get('/p/demoPage1/', guest)).status, 403, '打開功能不等於打開頁面');
  const url = new URL((await I.post('/p/demoPage1/share', {})).json.url), p = url.pathname;
  assert.equal(url.origin, 'https://mac.tail1.ts.net');
  assert.equal((await I.get(p, guest)).status, 200);
  assert.equal((await I.get(p + 'raw/', guest)).status, 200);
  // 直接連本機埠：沒有標頭、自己加標頭但沒有連結碼、從公開網域進來
  assert.equal((await I.get(p, { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await I.get('/p/demoPage1/', guest)).status, 403);
  assert.equal((await I.get(p, { headers: { ...guest.headers, host: 'evil.example' } })).status, 403);
  // 有連結也碰不到別的功能、別的檔
  for (const x of ['/api/list', '/api/caps', '/api/artifacts', '/api/view/demoPage1/', '/api/page-share', '/api/file?path=' + encodeURIComponent(page)]) assert.equal((await I.get(x, guest)).status, 401, x);
  for (const x of ['raw/../../../api/list', 'raw/%2e%2e/%2e%2e/etc/hosts', 'raw/..%2f..%2fetc%2fhosts', 'raw/%2fetc%2fhosts', 'raw/%00', 'raw/%zz']) assert.ok([400, 401, 403, 404].includes((await I.get(p + x, guest)).status), x);
  assert.equal((await I.post(p + 'edit', { text: '標題改掉' }, guest)).status, 200);
  const d = await waitFor(async () => { const j = (await I.get(p + 'state', guest)).json; return j.jobs[0]?.status === 'done' && j; }, { what: '改好' });
  assert.equal(d.jobs[0].who, 'Friend'); assert.match(fs.readFileSync(page, 'utf8'), /新標題/);
  assert.equal(fs.statSync(path.join(I.dirs.data, 'page-shares.json')).mode & 0o77, 0, '連結碼只有自己讀得到');
  assert.equal((await I.post('/api/page-share', { on: false })).json.on, false);
  assert.equal((await I.get(p, guest)).status, 404);
  await I.post('/api/page-share', { on: true });
  assert.equal((await I.get(p, guest)).status, 403, '再打開，舊連結不會活過來');
});
