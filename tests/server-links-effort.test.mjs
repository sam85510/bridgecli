// 檢查：思考深度、網頁連結收集、釘選網頁
// /api/msgs 多回 effort（存檔最後一則 assistant 頂層的 effort）
// /api/links：整份存檔掃網址（不只尾巴）、去重、最新在上、最多 100、附第一次時間／說明／網域；存檔變長只讀新加的那段
// /api/linkpins：存 dataDir/linkpins.json；預設共用，scope:'chat' 只在這個對話；/api/list 帶共用的 lpins
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps } from './lib/instance.mjs';

let I;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance();
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

let clock = Date.parse('2026-12-14T10:00:00Z');
const ts = () => new Date(clock += 1000).toISOString();
const user = t => ({ type: 'user', timestamp: ts(), message: { role: 'user', content: t } });
const ai = (t, extra = {}) => ({ type: 'assistant', timestamp: ts(), message: { id: 'msg_' + crypto.randomUUID().slice(0, 8), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] }, ...extra });
function chat(lines) {
  const sid = crypto.randomUUID(), cwd = I.dirs.ws;
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const f = path.join(proj, sid + '.jsonl');
  fs.writeFileSync(f, lines.map(x => JSON.stringify({ sessionId: sid, ...x })).join('\n') + '\n');
  return { key: 'T:' + sid, f, add: ls => fs.appendFileSync(f, ls.map(x => JSON.stringify({ sessionId: sid, ...x })).join('\n') + '\n') };
}

test('思考深度：讀最後一則回覆的 effort；沒有就空字串', async () => {
  let c = chat([user('a'), ai('好', { effort: 'medium' }), user('b'), ai('好', { effort: 'xhigh', perTurnEffort: 'xhigh' })]);
  assert.equal((await I.get('/api/msgs?key=' + encodeURIComponent(c.key))).json.effort, 'xhigh');
  c = chat([user('a'), ai('好', { perTurnEffort: 'low' })]);
  assert.equal((await I.get('/api/msgs?key=' + encodeURIComponent(c.key))).json.effort, 'low');
  c = chat([user('a'), ai('好')]);
  assert.equal((await I.get('/api/msgs?key=' + encodeURIComponent(c.key))).json.effort, '');
});

test('連結：整份存檔都掃（前面塞 2MB 也找得到）、去重、最新在上、說明和標題、claude.ai／localhost／ts.net 都算', async () => {
  const big = 'x'.repeat(4000);
  const filler = Array.from({ length: 500 }, () => user('填充 ' + big)); // 約 2MB，/api/msgs 只讀尾巴讀不到最前面
  const c = chat([
    user('看一下 https://example.com/a?b=1，謝謝'),
    ...filler,
    ai('提案櫃發好了：\n[提案櫃](https://claude.ai/artifact/abc-123)'),
    ai('腳本工廠在 http://localhost:8787/factory 打開'),
    ai('手機從外面連 https://mac.tail1234.ts.net/ 。'),
    user('再看一次 https://example.com/a?b=1'),
    ai('程式碼 `https://bad.example/x`) 結尾的括號和反引號要去掉'),
  ]);
  const r = await I.get('/api/links?key=' + encodeURIComponent(c.key));
  assert.equal(r.status, 200, r.text);
  const L = r.json.links;
  assert.deepEqual(L.map(x => x.url), ['https://bad.example/x', 'https://example.com/a?b=1', 'https://mac.tail1234.ts.net/', 'http://localhost:8787/factory', 'https://claude.ai/artifact/abc-123']);
  const ex = L.find(x => x.host === 'example.com');
  assert.equal(ex.n, 2, '同一個網址只留一筆、記次數');
  assert.ok(ex.at < ex.last && ex.at < L.find(x => x.host === 'claude.ai').at, '時間是第一次出現的（比後面那些都早）');
  assert.equal(ex.note, '看一下 ，謝謝');
  const ca = L.find(x => x.host === 'claude.ai');
  assert.equal(ca.title, '提案櫃', 'markdown 連結用它的標題');
  assert.equal(ca.note, '提案櫃發好了', '那行只有網址 → 拿上一行當說明');
  assert.equal(L.find(x => x.host === 'localhost:8787').note, '腳本工廠在 打開');
  assert.ok(Array.isArray(r.json.pins));
  // 存檔再加一則 → 新的排最上面
  c.add([ai('新的 https://new.example.org/p')]);
  const r2 = await I.get('/api/links?key=' + encodeURIComponent(c.key));
  assert.equal(r2.json.links[0].url, 'https://new.example.org/p');
  assert.equal(r2.json.links.length, 6);
  // 最多 100 個
  const many = chat(Array.from({ length: 130 }, (_, i) => ai(`第${i} https://s${i}.example.com/`)));
  const r3 = await I.get('/api/links?key=' + encodeURIComponent(many.key));
  assert.equal(r3.json.links.length, 100);
  assert.equal(r3.json.links[0].host, 's129.example.com');
  // 代號不對
  assert.equal((await I.get('/api/links?key=nope')).status, 400);
});

test('釘選網頁：預設共用、scope:chat 只在這個對話、互換、取消；/api/list 帶共用的；網址不對要拒', async () => {
  const c = chat([user('a'), ai('https://a.example.com/')]);
  const k = c.key;
  let r = await I.post('/api/linkpins', { key: k, url: 'https://a.example.com/', title: '甲', on: true });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.pins.map(p => [p.url, p.scope, p.title, p.host]), [['https://a.example.com/', 'all', '甲', 'a.example.com']]);
  const file = JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'linkpins.json'), 'utf8'));
  assert.equal(file.all.length, 1);
  assert.equal((await I.get('/api/list')).json.lpins.length, 1, '/api/list 帶共用的釘選');
  // 改成只在這個對話：共用那筆拿掉
  r = await I.post('/api/linkpins', { key: k, url: 'https://a.example.com/', title: '甲', on: true, scope: 'chat' });
  assert.deepEqual(r.json.pins.map(p => p.scope), ['chat']);
  assert.equal((await I.get('/api/list')).json.lpins.length, 0);
  assert.equal((await I.get('/api/linkpins')).json.pins.length, 0, '別的對話看不到');
  assert.equal((await I.get('/api/linkpins?key=' + encodeURIComponent(k))).json.pins.length, 1);
  assert.equal((await I.get('/api/links?key=' + encodeURIComponent(k))).json.pins.length, 1, '/api/links 也帶這個對話的釘選');
  // 取消
  r = await I.post('/api/linkpins', { key: k, url: 'https://a.example.com/', on: false });
  assert.deepEqual(r.json.pins, []);
  // 不收 javascript: 之類
  for (const url of ['javascript:alert(1)', 'ftp://x.com/', 'https://', 'not a url']) {
    assert.equal((await I.post('/api/linkpins', { url, on: true })).status, 400, url + ' 要拒');
  }
  assert.equal((await I.post('/api/linkpins', { key: 'bad', url: 'https://a.com/', on: true })).status, 400);
});
