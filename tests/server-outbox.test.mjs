// 排隊的話不能不見、也不能重貼：
// - 貼到一半主機被強制關掉 → 重開後不自動重貼，標成「不確定」讓人核對
// - 還沒貼的 → 重開後照常送一次
// - 存檔失敗 → 當場說沒收下，不能回「已排隊」
// - 紀錄檔壞掉 → 留底、照常開機、清單有提醒
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, sleep, waitFor, FAKE } from './lib/instance.mjs';

let I, key, ctrl, log, file;
const lines = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(x => x.ev === 'line').map(x => x.text); } catch { return []; } };
const count = t => lines().filter(x => x === t).length;
const state = s => fs.writeFileSync(ctrl, s);
const msgs = async () => (await I.get('/api/msgs?doubt=1&key=' + encodeURIComponent(key))).json;
const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const ready = () => waitFor(async () => (await I.get('/api/list')).json?.list?.some(x => x.key === key && x.canType), { timeout: 15000, what: '對話可以打字' });

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({ env: ({ dirs }) => ({ NODE_OPTIONS: '--import ' + new URL('./fake/fs-trace.mjs', import.meta.url).href, FS_TRACE: path.join(dirs.tmp, 'fs.jsonl') }) });
  const sid = crypto.randomUUID(), cwd = I.dirs.ws;
  key = 'T:' + sid; ctrl = path.join(I.dirs.tmp, 'ctrl.txt'); log = path.join(I.dirs.tmp, 'log.jsonl'); file = path.join(I.dirs.data, 'queue.json');
  state('wait');
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), '');
  I.tmux('new-session', '-d', '-s', 'q', '-x', '120', '-y', '30', '-c', cwd, '-e', `FAKE_CLI_CTRL=${ctrl}`, '-e', `FAKE_CLI_LOG=${log}`,
    '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, process.execPath, path.join(FAKE, 'cli.mjs'));
  await ready();
});
after(async () => { try { fs.chmodSync(I.dirs.data, 0o700); } catch { } await I?.stop(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

test('貼字途中主機被強制關掉：重開後不重貼，標成不確定；後面那句照常送一次', async () => {
  const a = (await I.post('/api/send', { key, text: '貼到一半的話' })).json.queued, b = (await I.post('/api/send', { key, text: '還沒貼的話' })).json.queued;
  assert.ok(a && b);
  // 盯著存檔，一看到「正在送」就強制關掉
  state('idle');
  const end = Date.now() + 15000;
  while (Date.now() < end) { try { if (saved().q[key]?.[0]?.sending) break; } catch { } await sleep(5); }
  let q;
  await I.reboot({ keepTmux: true, before: () => { q = saved().q[key]; } });
  assert.ok(q?.[0]?.sending, '貼之前要先把「正在送」存進檔案');
  await ready();
  await waitFor(() => count('還沒貼的話') === 1, { timeout: 20000, what: '還沒貼的那句送出' });
  await sleep(6000);
  assert.ok(count('貼到一半的話') <= 1, '最多一次，不能重貼');
  assert.equal(count('還沒貼的話'), 1);
  const j = await msgs();
  assert.equal(j.qdone.find(x => x.id === a)?.uncertain, true, '要標成不確定：' + JSON.stringify(j.qdone));
  assert.equal(j.qdone.find(x => x.id === a)?.how, 'sent');
  // 舊網頁不認得「不確定」：不能說送出、也不能把字放回輸入框，改在對話裡寫一行
  const old = (await I.get('/api/msgs?key=' + encodeURIComponent(key))).json;
  assert.equal(old.qdone.find(x => x.id === a)?.how, 'unqueued');
  assert.ok(old.items.some(x => x.r === 'note' && /貼到一半的話/.test(x.t) && /不確定有沒有送到/.test(x.t)), JSON.stringify(old.items));
  assert.ok(!j.items.some(x => x.r === 'note'), '新網頁自己會標，不重複');
});

test('存檔失敗：回錯誤，不說「已排隊」；恢復後同一句再送只有一次', async () => {
  state('wait'); await sleep(400);
  fs.chmodSync(I.dirs.data, 0o500);
  try {
    const r = await I.post('/api/send', { key, text: '存不進去的話' });
    assert.ok(r.status >= 400, r.text);
    assert.ok(!r.json?.queued);
    assert.ok(!(await msgs()).queue.some(x => x.text === '存不進去的話'));
  } finally { fs.chmodSync(I.dirs.data, 0o700); }
  assert.ok((await I.post('/api/send', { key, text: '存不進去的話' })).json.queued);
  state('idle');
  await waitFor(() => count('存不進去的話') === 1, { timeout: 15000, what: '恢復後送出' });
});

test('排隊紀錄檔壞掉：留底、照常開機、清單提醒，權限只有自己讀得到', async () => {
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  await I.reboot({ keepTmux: true, before: () => fs.writeFileSync(file, '{"q":{"T:x":[{"id"') });
  await ready();
  assert.ok(fs.readdirSync(I.dirs.data).some(f => f.startsWith('queue.json.broken-')), '壞掉的要留一份');
  assert.ok((await I.get('/api/list')).json.perfAlerts.some(x => x.type === 'outbox'));
});

test('收下之前真的寫進硬碟：先存好檔案內容、再換名、再存好資料夾', async () => {
  state('wait'); await sleep(400);
  const trace = path.join(I.dirs.tmp, 'fs.jsonl');
  fs.writeFileSync(trace, '');
  assert.ok((await I.post('/api/send', { key, text: '斷電也要在的話' })).json.queued);
  const ops = fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(x => x.p.startsWith(I.dirs.data) && (x.p === I.dirs.data || x.p.includes('queue.json')));
  const renamed = ops.findIndex(x => x.op === 'rename');
  assert.ok(renamed > 0, JSON.stringify(ops));
  assert.ok(ops.slice(0, renamed).some(x => x.op === 'fsync' && x.p === ops[renamed].from), '換名前要先存好內容：' + JSON.stringify(ops));
  assert.ok(ops.slice(renamed).some(x => x.op === 'fsync' && x.p === I.dirs.data), '換名後要存好資料夾：' + JSON.stringify(ops));
});

test('資料夾存不進硬碟：照樣收下，主機紀錄留一行，同一種只記一次', async () => {
  const trace = path.join(I.dirs.tmp, 'fs.jsonl');
  fs.writeFileSync(trace + '.fail', '');
  try {
    for (const text of ['資料夾同步失敗甲', '資料夾同步失敗乙']) assert.ok((await I.post('/api/send', { key, text })).json.queued);
    assert.ok(saved().q[key].some(m => m.text === '資料夾同步失敗乙'), '檔案本身有存好');
    await waitFor(() => /資料夾.*沒存進硬碟.*EIO/.test(I.log()), { timeout: 3000, what: '主機紀錄' });
    assert.equal(I.log().match(/沒存進硬碟/g).length, 1);
    assert.ok(!I.log().split('\n').find(l => l.includes('沒存進硬碟')).includes('資料夾同步失敗甲'), '紀錄不能帶訊息內容');
  } finally { fs.rmSync(trace + '.fail', { force: true }); }
});
