// 回報問題 POST /api/bugreport、電腦狀況 GET /api/perf（只在測試實例測，不碰正式 3100：3100 只 GET 看它活著）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, BRIDGE } from './lib/instance.mjs';
import { PNG as PNG1 } from './lib/fakeapi.mjs';

const PROD = path.join(BRIDGE, 'server.mjs');
const SERVER = process.env.BRIDGE_TEST_SERVER || PROD;
let I;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); I = await startInstance({ serverFile: SERVER }); });
after(async () => { await I?.stop(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });
const reports = () => path.join(I.dirs.data, 'bug-reports');
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('回報問題：caps 有 bugreport、perf', async () => {
  const c = (await I.get('/api/caps')).json;
  assert.equal(c.bugreport, true); assert.equal(c.perf, true);
});
test('回報問題：一句話＋截圖 → 存一包（note、截圖、summary、facts），inbox.jsonl 多一行', async () => {
  const shot = 'data:image/png;base64,' + PNG1.toString('base64');
  const r = await I.post('/api/bugreport', { note: '清單一直轉圈圈\n打不開', shot }, { timeout: 40000 });
  assert.equal(r.status, 200, r.text);
  const dir = path.join(reports(), r.json.dir);
  for (const f of ['note.txt', 'screenshot.png', 'summary.md', 'facts.json', 'bridge.log.txt', 'tmux.txt', 'memory.txt', '.bugreport']) assert.ok(fs.existsSync(path.join(dir, f)), '有 ' + f);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'screenshot.png')), PNG1);
  assert.match(fs.readFileSync(path.join(dir, 'note.txt'), 'utf8'), /清單一直轉圈圈/);
  const sum = fs.readFileSync(path.join(dir, 'summary.md'), 'utf8');
  assert.match(sum, /手機網頁/); assert.match(sum, /使用者說：清單一直轉圈圈 打不開/); assert.match(sum, /截圖：有/);
  assert.ok(sum.trim().split('\n').length <= 10);
  const inbox = fs.readFileSync(path.join(reports(), 'inbox.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(inbox.length, 1); assert.equal(inbox[0].dir, dir); assert.equal(inbox[0].summary, sum);
});
test('回報問題：5 秒內再送擋 429；空的擋 400；不是 PNG 擋 400；超過 12MB 擋 413；不是 JSON 擋 415', async () => {
  assert.equal((await I.post('/api/bugreport', { note: '馬上又送' })).status, 429);
  await sleep(5200);
  const e = await I.post('/api/bugreport', { note: '  ' });
  assert.equal(e.status, 400); assert.match(e.json.error, /打一句話或附一張截圖/);
  const bad = await I.post('/api/bugreport', { note: 'x', shot: Buffer.from('GIF89a........').toString('base64') });
  assert.equal(bad.status, 400); assert.match(bad.json.error, /PNG/);
  const big = await I.post('/api/bugreport', { note: 'x', shot: 'A'.repeat(13 << 20) }, { timeout: 30000 }).catch(e => ({ status: 'reset:' + e.message }));
  assert.ok(big.status === 413 || /^reset:/.test(big.status), String(big.status));
  assert.equal((await I.req('POST', '/api/bugreport', { body: 'note=x', headers: { 'content-type': 'text/plain' } })).status, 415);
  // 擋下的都沒存
  assert.equal(fs.readFileSync(path.join(reports(), 'inbox.jsonl'), 'utf8').trim().split('\n').length, 1);
});
test('回報問題：從外面轉進來、沒登入的擋 401', async () => {
  const r = await I.req('POST', '/api/bugreport', { body: { note: 'x' }, headers: { 'x-forwarded-for': '1.2.3.4' } });
  assert.equal(r.status, 401);
});
test('電腦狀況：GET /api/perf 有記憶體、硬碟、伺服器、對話、歷史、警報；10 秒內同一份；/api/list 帶 perfAlerts', async () => {
  const a = await I.get('/api/perf', { timeout: 30000 });
  assert.equal(a.status, 200, a.text);
  const s = a.json.snapshot;
  assert.ok(['green', 'yellow', 'red'].includes(s.mem.level));
  assert.ok(Array.isArray(s.disks) && s.disks.some(d => d.path === '/'));
  assert.equal(s.server.ok, true); assert.ok(s.server.ms < 5000);
  assert.ok(Array.isArray(s.sessions));
  assert.ok(s.self.rssMB > 0);
  assert.ok(Array.isArray(a.json.alerts));
  assert.equal(a.json.history.length, 1, '打開面板時順手記一筆');
  const b = await I.get('/api/perf');
  assert.equal(b.json.at, a.json.at, '10 秒內拿同一份');
  const l = await I.get('/api/list');
  assert.ok(Array.isArray(l.json.perfAlerts));
  assert.equal((await I.post('/api/perf', {})).status, 404, '只准 GET');
  // 測試實例（BRIDGE_TEST=1）不開看門狗：沒有自動存的包
  assert.ok(!fs.readdirSync(reports()).some(n => /-auto/.test(n)));
});
