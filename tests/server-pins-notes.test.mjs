// 檢查：釘選訊息存伺服器、通知欄的事件
// 釘選：POST /api/msgpins 存 dataDir/msgpins.json，/api/msgs 帶 pins（手機、電腦同一份）；代號不對、訊息代號不對要拒
// 通知：對話從「在做」變「停下來」時，/api/list 的 notes 多一筆（剛做完）；最後一句是 API Error 這類算「出錯了」
// 不開 tmux：對話登記檔的 pid 填這個測試程序自己（活著），狀態直接改登記檔
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, waitFor } from './lib/instance.mjs';

let I;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance();
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

const ts = () => new Date().toISOString();
function makeChat(lines) {
  const sid = crypto.randomUUID(), cwd = I.dirs.ws;
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const tr = path.join(proj, sid + '.jsonl');
  const write = ls => fs.writeFileSync(tr, ls.map(x => JSON.stringify({ sessionId: sid, cwd, timestamp: ts(), ...x })).join('\n') + '\n');
  write(lines);
  const reg = path.join(I.dirs.cfg, 'sessions', sid.slice(0, 8) + '.json');
  const status = st => fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: sid, cwd, status: st, kind: 'interactive', name: '通知測試' + sid.slice(0, 4), startedAt: Date.now(), updatedAt: Date.now() }));
  return { sid, key: 'T:' + sid, write, status, done: () => { try { fs.unlinkSync(reg); } catch { } } };
}
const u = t => ({ type: 'user', message: { role: 'user', content: t } });
const a = t => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] } });

test('釘選：存進 msgpins.json，/api/msgs 帶回來；取消就拿掉', async () => {
  const c = makeChat([u('你好'), a('第一則回覆')]);
  try {
    let r = await I.post('/api/msgpins', { key: c.key, id: 'abc12345', r: 'ai', t: '第一則回覆  有  空白\n換行', ts: '2026-12-14T10:00:00Z', on: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.pins.length, 1);
    assert.equal(r.json.pins[0].t, '第一則回覆 有 空白 換行', '空白收成一格');
    const f = JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'msgpins.json'), 'utf8'));
    assert.equal(f[c.key][0].id, 'abc12345', '存在 dataDir/msgpins.json');
    r = await I.post('/api/msgpins', { key: c.key, id: 'def67890', r: 'me', t: '你好', on: true });
    assert.equal(r.json.pins.length, 2);
    // 同一則再釘一次不重複
    r = await I.post('/api/msgpins', { key: c.key, id: 'abc12345', r: 'ai', t: '第一則回覆', on: true });
    assert.equal(r.json.pins.length, 2);
    const m = await I.get('/api/msgs?key=' + encodeURIComponent(c.key));
    assert.equal(m.status, 200, m.text);
    assert.deepEqual(m.json.pins.map(p => p.id).sort(), ['abc12345', 'def67890'], '/api/msgs 帶 pins（另一台裝置輪詢就看得到）');
    const g = await I.get('/api/msgpins?key=' + encodeURIComponent(c.key));
    assert.equal(g.json.pins.length, 2);
    r = await I.post('/api/msgpins', { key: c.key, id: 'abc12345', on: false });
    assert.deepEqual(r.json.pins.map(p => p.id), ['def67890']);
    r = await I.post('/api/msgpins', { key: c.key, id: 'def67890', on: false });
    assert.deepEqual(r.json.pins, []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'msgpins.json'), 'utf8'))[c.key], undefined, '都取消了就整筆拿掉');
  } finally { c.done(); }
});

test('釘選：對話代號、訊息代號不對要拒', async () => {
  for (const [b, why] of [
    [{ key: 'T:../../x', id: 'abc12345', on: true }, '對話代號'],
    [{ key: 'NOPE:' + crypto.randomUUID(), id: 'abc12345', on: true }, '沒有的帳號'],
    [{ key: 'T:' + crypto.randomUUID(), id: '../etc', on: true }, '訊息代號'],
    [{ key: 'T:' + crypto.randomUUID(), id: 'ABCDEFGH', on: true }, '訊息代號大寫'],
  ]) {
    const r = await I.post('/api/msgpins', b);
    assert.equal(r.status, 400, why + '：' + r.text);
  }
  assert.equal((await I.get('/api/msgpins?key=bad')).status, 400);
});

test('通知：在做 → 停下來，/api/list 多一筆「剛做完」；最後一句是 API Error 算「出錯了」', async () => {
  const ok = makeChat([u('幫我整理'), a('整理中')]);
  const bad = makeChat([u('再來一次'), a('好')]);
  try {
    ok.status('busy'); bad.status('busy');
    await waitFor(async () => { const l = (await I.get('/api/list')).json?.list || []; return l.find(x => x.key === ok.key)?.status === 'busy' && l.find(x => x.key === bad.key)?.status === 'busy'; }, { what: '兩個都在做' });
    ok.write([u('幫我整理'), a('整理好了，三份都放進資料夾。')]); ok.status('idle');
    bad.write([u('再來一次'), a('API Error: 529 overloaded')]); bad.status('idle');
    const notes = await waitFor(async () => { const n = (await I.get('/api/list')).json?.notes || []; return n.some(x => x.key === ok.key) && n.some(x => x.key === bad.key) ? n : null; }, { what: 'notes 出現兩筆' });
    const n1 = notes.find(x => x.key === ok.key), n2 = notes.find(x => x.key === bad.key);
    assert.equal(n1.k, 'done');
    assert.match(n1.text, /整理好了/);
    assert.match(n1.title, /通知測試/);
    assert.equal(n2.k, 'err', 'API Error 算出錯');
    assert.ok(n1.at > Date.now() - 60e3);
    // 再讀幾次不重複記
    await I.get('/api/list'); await I.get('/api/list');
    const again = (await I.get('/api/list')).json.notes.filter(x => x.key === ok.key);
    assert.equal(again.length, 1, '停著的時候不重複記');
    // 存檔：重開不掉
    const saved = JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'notes.json'), 'utf8'));
    assert.ok(saved.some(x => x.key === ok.key), '存在 dataDir/notes.json');
  } finally { ok.done(); bad.done(); }
});
