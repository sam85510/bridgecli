// 對話換了編號之後的取消、重送，和主機重開後：找得到原本那句、不重做、不送進別的視窗
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, sleep, waitFor, FAKE } from './lib/instance.mjs';

let I, ctrl, log, codexCtrl, codexLog;
const read = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const count = t => [...read(log), ...read(codexLog)].filter(x => x.ev === 'line' && x.text === t).length;
const id = () => crypto.randomBytes(16).toString('hex');
const list = async () => (await I.get('/api/list')).json?.list || [];
const msgs = async key => (await I.get('/api/msgs?key=' + encodeURIComponent(key))).json;
const pidOf = name => Number(I.tmux('display-message', '-p', '-t', name, '#{pane_pid}').trim());
const isNew = (key, pid) => new RegExp(`^X:new-${pid}(-|$)`).test(key || '');

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({
    config: ({ dirs }) => ({ codex: { enabled: true, id: 'X', command: path.join(FAKE, 'codex-update.mjs'), home: path.join(dirs.tmp, 'codex-home'), processNames: ['node'] } }),
    env: ({ dirs }) => ({ FAKE_CODEX_RECEIPTS: '1', FAKE_CODEX_LOG: path.join(dirs.tmp, 'codex-log.jsonl'), FAKE_CODEX_CTRL: path.join(dirs.tmp, 'codex-ctrl.txt') }),
  });
  ctrl = path.join(I.dirs.tmp, 'ctrl.txt'); log = path.join(I.dirs.tmp, 'log.jsonl');
  codexCtrl = path.join(I.dirs.tmp, 'codex-ctrl.txt'); codexLog = path.join(I.dirs.tmp, 'codex-log.jsonl');
  fs.mkdirSync(path.join(I.dirs.tmp, 'codex-home'), { recursive: true });
  fs.writeFileSync(path.join(I.dirs.tmp, 'codex-home', 'auth.json'), '{}');
  fs.writeFileSync(codexCtrl, '');
});
after(async () => { await I?.stop(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

test('排隊中對話換了編號：用舊編號取消，真的取消到，不能說已經送出去', async () => {
  const a = crypto.randomUUID(), b = crypto.randomUUID(), dir = path.join(I.dirs.cfg, 'sessions'), A = 'T:' + a, B = 'T:' + b;
  fs.writeFileSync(ctrl, 'wait');
  const proj = path.join(I.dirs.cfg, 'projects', I.dirs.ws.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  for (const s of [a, b]) fs.writeFileSync(path.join(proj, s + '.jsonl'), '');
  I.tmux('new-session', '-d', '-s', 'move', '-x', '120', '-y', '30', '-c', I.dirs.ws, '-e', `FAKE_CLI_CTRL=${ctrl}`, '-e', `FAKE_CLI_LOG=${log}`,
    '-e', `FAKE_SESSION_DIR=${dir}`, '-e', `FAKE_SID=${a}`, process.execPath, path.join(FAKE, 'cli.mjs'));
  await waitFor(async () => (await list()).some(x => x.key === A && x.canType), { timeout: 15000, what: '對話出現' });
  const mine = { key: A, text: '換編號後取消', clientId: id() }, keep = { key: A, text: '換編號後照送', clientId: id() };
  assert.equal((await I.post('/api/send', mine)).json.queued, mine.clientId);
  assert.equal((await I.post('/api/send', keep)).json.queued, keep.clientId);
  const old = (await I.post('/api/send', { key: A, text: '舊網頁換編號後收回' })).json.queued;
  const f = path.join(dir, fs.readdirSync(dir).find(n => fs.readFileSync(path.join(dir, n), 'utf8').includes(a)));
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(a, b));
  await waitFor(async () => { await list(); return (await msgs(B)).queue?.length === 3; }, { timeout: 15000, what: '排隊的跟著搬到新編號' });
  const r = await I.post('/api/unqueue', { key: A, id: mine.clientId, pending: true });
  assert.equal(r.status, 200, r.text);
  assert.equal((await I.post('/api/unqueue', { key: A, id: old })).status, 200);
  assert.deepEqual((await msgs(B)).queue.map(x => x.text), [keep.text]);
  assert.equal((await I.post('/api/unqueue', { key: A, id: mine.clientId, pending: true })).status, 200, '取消重送一次，答案一樣');
  assert.equal((await I.post('/api/send', mine)).json.duplicate, true, '取消過的晚到也不送');
  fs.writeFileSync(ctrl, 'idle');
  await waitFor(() => count(keep.text) === 1, { timeout: 15000, what: '沒取消的照送' });
  await sleep(5500);
  assert.equal(count(mine.text), 0); assert.equal(count('舊網頁換編號後收回'), 0); assert.equal(count(keep.text), 1);
  assert.equal((await I.post('/api/unqueue', { key: A, id: keep.clientId, pending: true })).status, 400, '真的送出去的才說來不及');
});

test('換成正式編號後收下、手機沒等到回覆、主機重開：用舊編號重送，不再做一次', async () => {
  fs.writeFileSync(codexCtrl, 'slow-file');
  const r = await I.post('/api/new', { acct: 'X', text: '重開測試的第一句' });
  assert.equal(r.status, 200, r.text);
  const pid = await waitFor(() => pidOf(r.json.name), { what: '假 Codex 啟動' });
  const old = (await waitFor(async () => (await list()).find(x => isNew(x.key, pid)), { timeout: 8000, what: '先看到暫時編號' })).key;
  const now = await waitFor(async () => (await list()).find(x => isNew(x.startKey, pid)), { timeout: 20000, what: '換成正式編號' });
  assert.equal(now.startKey, old, '暫時編號前後要一致');
  fs.writeFileSync(codexCtrl, '');
  await waitFor(() => count('重開測試的第一句') === 1, { timeout: 25000, what: '第一句送出' });
  const body = { key: old, text: '重開前就收下的', clientId: id() };
  assert.equal((await I.post('/api/send', body)).json.queued, body.clientId);
  await waitFor(() => count(body.text) === 1, { timeout: 25000, what: '送進去' });
  await waitFor(async () => (await msgs(now.key)).qdone.some(x => x.id === body.clientId), { timeout: 5000, what: '記下結果' });
  await I.reboot({ keepTmux: true });
  await waitFor(async () => (await list()).some(x => x.key === now.key), { timeout: 15000, what: '重開後對話還在' });
  const again = await I.post('/api/send', { ...body, since: Date.now() - 5000 });
  assert.equal(again.json.duplicate, true, again.text);
  await sleep(6000);
  assert.equal(count(body.text), 1, '不能再做一次');
  // 沒送過的新話，用舊編號送：還是同一個視窗，排在正式編號底下看得到
  const next = { key: old, text: '重開後用舊編號送', clientId: id() };
  assert.equal((await I.post('/api/send', next)).json.queued, next.clientId);
  await waitFor(() => count(next.text) === 1, { timeout: 25000, what: '送進同一個視窗' });
  assert.equal(read(codexLog).find(x => x.ev === 'line' && x.text === next.text).pid, pid);
  await waitFor(async () => (await msgs(now.key)).qdone.some(x => x.id === next.clientId), { timeout: 5000, what: '結果記在正式編號底下' });
});

test('程序號被別的視窗接手：舊編號對不上就不送', async () => {
  fs.writeFileSync(codexCtrl, '');
  const r = await I.post('/api/new', { acct: 'X', text: '後來才開的視窗' });
  const pid = await waitFor(() => pidOf(r.json.name), { what: '假 Codex 啟動' });
  await waitFor(() => count('後來才開的視窗') === 1, { timeout: 25000, what: '第一句送出' });
  const key = (await waitFor(async () => (await list()).find(x => isNew(x.startKey, pid)), { timeout: 15000, what: '正式編號' })).startKey;
  // 同一個程序號、但不是同一次啟動；以及上一版主機留下、分不出是哪一次啟動的舊編號
  for (const [old, code, why] of [[key.replace(/\d+$/, n => String(n - 3600)), 400, /不能從這裡打字/], ['X:new-' + pid, 409, /核對/]]) {
    const body = { key: old, text: '給上一個視窗的話', clientId: id() };
    const x = await I.post('/api/send', body);
    assert.equal(x.status, code, old + '：' + x.text); assert.match(x.json.error, why);
  }
  await sleep(5500);
  assert.equal(count('給上一個視窗的話'), 0);
});

test('上一版留下、沒有啟動時間的編號：主機重開也不能證明是同一個視窗，新來的不送；早就排好的，那時候這個程序已經在跑才送', async () => {
  fs.writeFileSync(codexCtrl, '');
  const r = await I.post('/api/new', { acct: 'X', text: '升級前開的視窗' });
  const pid = await waitFor(() => pidOf(r.json.name), { what: '假 Codex 啟動' });
  await waitFor(() => count('升級前開的視窗') === 1, { timeout: 25000, what: '第一句送出' });
  const old = 'X:new-' + pid, now = Date.now(), file = path.join(I.dirs.data, 'queue.json');
  const row = (text, at) => ({ id: id(), text, at });
  await I.reboot({ keepTmux: true, before: () => fs.writeFileSync(file, JSON.stringify({ q: { [old]: [row('升級前排的', now)] }, done: {} })) });
  await waitFor(() => count('升級前排的') === 1, { timeout: 25000, what: '證明得了的照送' });
  const x = await I.post('/api/send', { key: old, text: '升級後用舊編號', clientId: id() });
  assert.equal(x.status, 409, x.text); assert.match(x.json.error, /核對/);
  await I.reboot({ keepTmux: true, before: () => fs.writeFileSync(file, JSON.stringify({ q: { [old]: [row('給上一個程序的', now - 3600e3)] }, done: {} })) });
  await waitFor(async () => (await list()).length, { timeout: 15000, what: '重開' });
  await sleep(6500);
  assert.equal(count('給上一個程序的'), 0); assert.equal(count('升級後用舊編號'), 0); assert.equal(count('升級前排的'), 1);
});
