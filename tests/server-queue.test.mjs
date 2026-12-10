// 檢查 5：排隊訊息不重送
// 做法（黑箱）：在測試自己的 tmux 裡跑假 claude，畫面印選單＝停在選單等人按。
// 停在選單時送的話會排隊；改成閒著後，伺服器每 5 秒巡一次、一次送一則。
// 檢查：每則只送進去一次、順序對、收回的那則不送、送完排隊清單是空的、之後再巡幾輪也不會補送。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, sleep, waitFor, FAKE } from './lib/instance.mjs';

let I, key, ctrl, log;
const lines = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(x => x.ev === 'line').map(x => x.text); } catch { return []; } };
// 12/9 起 Claude 忙的時候也直接送（它會中途讀到）；只有停在選單才排隊，所以這裡的「卡住」＝停在選單
const busy = on => fs.writeFileSync(ctrl, on ? 'wait' : 'idle');
const queueNow = async () => (await I.get('/api/msgs?key=' + encodeURIComponent(key))).json?.queue;

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance();
  const sid = crypto.randomUUID();
  key = 'T:' + sid;
  ctrl = path.join(I.dirs.tmp, 'cli-ctrl.txt');
  log = path.join(I.dirs.tmp, 'cli-log.jsonl');
  busy(true);
  const cwd = I.dirs.ws;
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), '');
  // 用跟伺服器同一個測試 socket 開假 claude
  I.tmux('new-session', '-d', '-s', 'q', '-x', '120', '-y', '30', '-c', cwd,
    '-e', `FAKE_CLI_CTRL=${ctrl}`, '-e', `FAKE_CLI_LOG=${log}`, '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`,
    process.execPath, path.join(FAKE, 'cli.mjs'));
  await waitFor(async () => (await I.get('/api/list')).json?.list?.some(x => x.key === key && x.canType), { timeout: 10000, what: '假 claude 出現在清單、可以打字' });
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('閒著時直接送：只送一次', async () => {
  busy(false);
  await sleep(300);
  const r = await I.post('/api/send', { key, text: '直接送的' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, true);
  await waitFor(() => lines().includes('直接送的'), { timeout: 5000, what: '假 claude 收到' });
  await sleep(6000); // 巡一輪以上
  assert.deepEqual(lines().filter(t => t === '直接送的'), ['直接送的']);
});

test('忙的時候排隊 → 閒下來依序各送一次，收回的不送，之後不補送', async () => {
  busy(true);
  await sleep(300);
  const a = await I.post('/api/send', { key, text: '排隊一' });
  const b = await I.post('/api/send', { key, text: '排隊二' });
  const c = await I.post('/api/send', { key, text: '排隊三（會收回）' });
  for (const r of [a, b, c]) assert.ok(r.json?.queued, '忙的時候要排隊：' + r.text);
  assert.deepEqual((await queueNow()).map(q => q.text), ['排隊一', '排隊二', '排隊三（會收回）']);
  const un = await I.post('/api/unqueue', { key, id: c.json.queued });
  assert.equal(un.status, 200);
  assert.deepEqual((await queueNow()).map(q => q.text), ['排隊一', '排隊二']);
  // 還在忙：排隊時就算閒著也要排在後面（前面還有排隊的）
  await sleep(6000);
  assert.deepEqual(lines().filter(t => t.startsWith('排隊')), [], '還在忙不能送');

  busy(false);
  await waitFor(() => lines().filter(t => t.startsWith('排隊')).length >= 2, { timeout: 20000, what: '兩則排隊都送出' });
  await sleep(11000); // 再巡兩輪，看會不會補送
  assert.deepEqual(lines().filter(t => t.startsWith('排隊')), ['排隊一', '排隊二']);
  assert.deepEqual(await queueNow(), []);
  const late = await I.post('/api/unqueue', { key, id: a.json.queued });
  assert.equal(late.status, 400, '已經送出的收不回來');
});

test('閒著但前面還有排隊的：新的也排在後面，不插隊', async () => {
  busy(true);
  await sleep(300);
  const a = await I.post('/api/send', { key, text: '順序甲' });
  assert.ok(a.json.queued);
  busy(false);
  await sleep(200);
  const b = await I.post('/api/send', { key, text: '順序乙' });
  // 伺服器剛好巡到的話甲會先送出、乙就直接送；兩種都可以，只要順序對、各一次
  await waitFor(() => lines().filter(t => t.startsWith('順序')).length >= 2, { timeout: 20000, what: '甲乙都送出' });
  await sleep(6000);
  assert.deepEqual(lines().filter(t => t.startsWith('順序')), ['順序甲', '順序乙'], 'b=' + b.text);
});

test('Claude 在忙（做事中）：直接送進去，不排隊（要它中途就讀到）', async () => {
  fs.writeFileSync(ctrl, 'busy');
  await sleep(300);
  const r = await I.post('/api/send', { key, text: '中途插話' });
  assert.ok(r.json?.ok && !r.json?.queued, '忙的時候要直接送：' + r.text);
  await waitFor(() => lines().includes('中途插話'), { timeout: 5000, what: '假 claude 收到插話' });
  fs.writeFileSync(ctrl, 'idle');
});
