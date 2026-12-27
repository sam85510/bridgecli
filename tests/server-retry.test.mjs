// 手機斷線後用同一個編號重送：主機每句最多做一次；取消比原本那句先到，那句就不會送；沒帶編號的舊網頁照樣能用
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, sleep, waitFor, FAKE } from './lib/instance.mjs';

let I, key, ctrl, log, chat;
const lines = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(x => x.ev === 'line').map(x => x.text); } catch { return []; } };
const count = t => lines().filter(x => x === t).length;
const state = async s => { fs.writeFileSync(ctrl, s); await sleep(350); };
const msgs = async () => (await I.get('/api/msgs?key=' + encodeURIComponent(key))).json;
const id = () => crypto.randomBytes(16).toString('hex');
const say = t => fs.appendFileSync(chat, JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: t } }) + '\n');

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance();
  const sid = crypto.randomUUID(), cwd = I.dirs.ws;
  key = 'T:' + sid; ctrl = path.join(I.dirs.tmp, 'ctrl.txt'); log = path.join(I.dirs.tmp, 'log.jsonl');
  fs.writeFileSync(ctrl, 'idle');
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  chat = path.join(proj, sid + '.jsonl'); fs.writeFileSync(chat, '');
  I.tmux('new-session', '-d', '-s', 'q', '-x', '120', '-y', '30', '-c', cwd, '-e', `FAKE_CLI_CTRL=${ctrl}`, '-e', `FAKE_CLI_LOG=${log}`,
    '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, process.execPath, path.join(FAKE, 'cli.mjs'));
  await waitFor(async () => (await I.get('/api/list')).json?.list?.some(x => x.key === key && x.canType), { timeout: 15000, what: '對話可以打字' });
});
after(async () => { await I?.stop(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

test('主機收到後手機斷線：回應沒拿到，用同一個編號重送只做一次', async () => {
  const body = { key, text: '收件後斷線', clientId: id() };
  await new Promise(done => { // 送出去、不等回應就切斷
    const req = http.request({ host: '127.0.0.1', port: I.port, path: '/api/send', method: 'POST', headers: { 'content-type': 'application/json' } });
    req.on('error', done); req.end(JSON.stringify(body), () => setTimeout(() => { req.destroy(); done(); }, 30));
  });
  await sleep(200);
  for (let i = 0; i < 3; i++) assert.equal((await I.post('/api/send', body)).json.queued, body.clientId);
  await waitFor(() => count(body.text) >= 1, { timeout: 12000, what: '送進去' });
  assert.equal((await I.post('/api/send', body)).json.duplicate, true);
  await sleep(6000);
  assert.equal(count(body.text), 1);
});
test('同一個編號同時到兩次、主機重開後再重送：都只有一次', async () => {
  const body = { key, text: '同時到兩次', clientId: id() };
  const r = await Promise.all([I.post('/api/send', body), I.post('/api/send', body)]);
  assert.ok(r.every(x => x.json.queued === body.clientId));
  await waitFor(() => count(body.text) >= 1, { timeout: 12000, what: '送進去' });
  await waitFor(async () => (await msgs()).qdone.some(x => x.id === body.clientId), { timeout: 5000, what: '記下結果' });
  await I.reboot({ keepTmux: true });
  await waitFor(async () => (await I.get('/api/list')).json?.list?.some(x => x.key === key && x.canType), { timeout: 15000, what: '重開後對話還在' });
  assert.equal((await I.post('/api/send', body)).json.duplicate, true);
  await sleep(6000);
  assert.equal(count(body.text), 1);
});
test('取消比原本那句先到：晚到的那句不會送', async () => {
  const body = { key, text: '先取消才到', clientId: id() };
  const c = await I.post('/api/unqueue', { key, id: body.clientId, pending: true });
  assert.equal(c.status, 200, c.text);
  assert.equal((await I.post('/api/send', body)).json.duplicate, true);
  await sleep(6000);
  assert.equal(count(body.text), 0);
});
test('排隊中取消就不送；已經送出的取消要說來不及，不能假裝收回了', async () => {
  await state('wait');
  const a = { key, text: '排隊時取消', clientId: id() };
  await I.post('/api/send', a);
  assert.equal((await I.post('/api/unqueue', { key, id: a.clientId, pending: true })).status, 200);
  await state('idle');
  const b = { key, text: '送完才取消', clientId: id() };
  await I.post('/api/send', b);
  await waitFor(async () => (await msgs()).qdone.some(x => x.id === b.clientId), { timeout: 12000, what: '送進去' });
  assert.equal((await I.post('/api/unqueue', { key, id: b.clientId, pending: true })).status, 400);
  assert.equal(count(a.text), 0);
});
test('兩句開頭一樣：各送一次，紀錄只出現前一句時，後一句還列在等確認', async () => {
  const head = '這段開頭很長而且兩句完全一樣，要測試的是後面不同的地方有沒有被認出來，'.repeat(3), a = head + '甲', b = head + '乙', ids = [id(), id()];
  await I.post('/api/send', { key, text: a, clientId: ids[0] });
  await I.post('/api/send', { key, text: b, clientId: ids[1] });
  await waitFor(() => count(a) === 1 && count(b) === 1, { timeout: 15000, what: '兩句都送進去' });
  say(a);
  await waitFor(async () => { const r = (await msgs()).receipts.map(x => x.id); return !r.includes(ids[0]) && r.includes(ids[1]); }, { timeout: 8000, what: '只核對到前一句' });
  say(b);
  await waitFor(async () => !(await msgs()).receipts.some(x => ids.includes(x.id)), { timeout: 8000, what: '兩句都核對到' });
});
test('舊網頁沒帶編號：直接送、排隊、收回都跟以前一樣', async () => {
  const r = await I.post('/api/send', { key, text: '舊網頁直接送' });
  assert.equal(r.json.ok, true, r.text);
  assert.equal(count('舊網頁直接送'), 1);
  await state('wait');
  const q = await I.post('/api/send', { key, text: '舊網頁排隊' });
  assert.match(q.json.queued, /^[a-f0-9]{8}$/);
  assert.ok((await msgs()).queue.some(x => x.id === q.json.queued && x.text === '舊網頁排隊'));
  assert.equal((await I.post('/api/unqueue', { key, id: q.json.queued })).status, 200);
  await state('idle');
  await sleep(5500);
  assert.equal(count('舊網頁排隊'), 0);
});
test('編號格式不對、對話不存在：講清楚，不收', async () => {
  assert.equal((await I.post('/api/send', { key, text: 'x', clientId: 'abc' })).status, 400);
  const r = await I.post('/api/send', { key: 'T:' + crypto.randomUUID(), text: 'x', clientId: id() });
  assert.equal(r.status, 400); assert.match(r.json.error, /不能從這裡打字/);
});

test('主機說得出自己認編號；很久以前送過、主機已經忘記的，不做、請人核對', async () => {
  assert.equal((await I.get('/api/caps')).json.sendIds, true);
  const DAY = 86400e3, old = { key, text: '八天前送過的', clientId: id(), since: Date.now() - 8 * DAY };
  const r = await I.post('/api/send', old);
  assert.equal(r.status, 410, r.text);
  assert.equal((await I.post('/api/unqueue', { key, id: old.clientId, pending: true, since: old.since })).status, 410, '也不能說取消成功');
  assert.equal((await I.post('/api/send', { ...old, since: 0 })).status, 410, '不知道哪天送的，一樣不做');
  const fresh = { key, text: '一小時前送過的', clientId: id(), since: Date.now() - 3600e3 };
  assert.equal((await I.post('/api/send', fresh)).json.queued, fresh.clientId);
  assert.equal((await I.post('/api/send', { ...fresh, since: Date.now() - 8 * DAY })).json.duplicate, true, '還記得的照樣回收過');
  await waitFor(() => count(fresh.text) === 1, { timeout: 12000, what: '近的照送' });
  await sleep(1500);
  assert.equal(count(old.text), 0);
});
test('輸入框裡有人打到一半的字：不貼、排隊、講得出在等什麼；清掉後自動送，長文照常', async () => {
  const sid = crypto.randomUUID(), k = 'T:' + sid, c = path.join(I.dirs.tmp, 'box.txt'), l = path.join(I.dirs.tmp, 'box.jsonl');
  const got = () => { try { return fs.readFileSync(l, 'utf8').trim().split('\n').map(JSON.parse).map(x => x.text); } catch { return []; } };
  fs.writeFileSync(c, ''); fs.writeFileSync(path.join(path.dirname(chat), sid + '.jsonl'), '');
  I.tmux('new-session', '-d', '-s', 'box', '-x', '120', '-y', '30', '-c', I.dirs.ws, '-e', `FAKE_CLI_CTRL=${c}`, '-e', `FAKE_CLI_LOG=${l}`,
    '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, process.execPath, path.join(FAKE, 'box-cli.mjs'));
  await waitFor(async () => (await I.get('/api/list')).json?.list?.some(x => x.key === k && x.canType), { timeout: 15000, what: '對話可以打字' });
  const view = async () => (await I.get('/api/msgs?key=' + encodeURIComponent(k))).json;
  assert.equal((await I.post('/api/send', { key: k, text: '灰色建議句不算有字' })).json.ok, true);
  assert.deepEqual(got(), ['灰色建議句不算有字']);
  fs.writeFileSync(c, 'draft'); await waitFor(() => fs.readFileSync(c, 'utf8') === '');
  const long = Array.from({ length: 40 }, (_, i) => `${i + 1}. 第 ${i + 1} 行`).join('\n');
  assert.ok((await I.post('/api/send', { key: k, text: '舊網頁送的' })).json.queued, '舊網頁也排隊');
  assert.equal((await I.post('/api/send', { key: k, text: long, clientId: id() })).status, 200);
  await sleep(6000);
  assert.deepEqual(got().slice(1), []);
  assert.equal((await view()).draft, true); assert.equal((await view()).queue.length, 2);
  assert.match(I.tmux('capture-pane', '-p', '-t', 'box'), /❯.還沒打完的草稿\s*\n/);
  fs.writeFileSync(c, 'clear');
  await waitFor(() => got().length === 3, { timeout: 20000, what: '清掉後兩句都送出' });
  assert.deepEqual(got().slice(1), ['舊網頁送的', long]);
  assert.ok(!(await view()).draft);
});

test('舊網頁直接送、結果不明：不能回成功，字留在它的輸入框；換新網頁也看得到這句要核對', async () => {
  const sid = crypto.randomUUID(), k = 'T:' + sid, c = path.join(I.dirs.tmp, 'deaf.txt'), l = path.join(I.dirs.tmp, 'deaf.jsonl');
  fs.writeFileSync(c, 'deaf'); fs.writeFileSync(path.join(path.dirname(chat), sid + '.jsonl'), '');
  I.tmux('new-session', '-d', '-s', 'deaf', '-x', '120', '-y', '30', '-c', I.dirs.ws, '-e', `FAKE_CLI_CTRL=${c}`, '-e', `FAKE_CLI_LOG=${l}`,
    '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, process.execPath, path.join(FAKE, 'box-cli.mjs'));
  await waitFor(async () => (await I.get('/api/list')).json?.list?.some(x => x.key === k && x.canType) && !fs.readFileSync(c, 'utf8'), { timeout: 15000, what: '對話可以打字' });
  const r = await I.post('/api/send', { key: k, text: '舊網頁的不明句' });
  assert.equal(r.status, 409, r.text); assert.match(r.json.error, /不確定有沒有送到/);
  const j = (await I.get('/api/msgs?doubt=1&key=' + encodeURIComponent(k))).json;
  assert.ok(j.receipts.some(x => x.text === '舊網頁的不明句' && x.uncertain));
});

test('剛開的對話、畫面還很空：長句少了開頭就不按 Enter，不能當成框太高要捲動', async () => {
  const sid = crypto.randomUUID(), k = 'T:' + sid, c = path.join(I.dirs.tmp, 'behead.txt'), l = path.join(I.dirs.tmp, 'behead.jsonl');
  fs.writeFileSync(c, 'behead'); fs.writeFileSync(path.join(path.dirname(chat), sid + '.jsonl'), '');
  I.tmux('new-session', '-d', '-s', 'behead', '-x', '120', '-y', '50', '-c', I.dirs.ws, '-e', `FAKE_CLI_CTRL=${c}`, '-e', `FAKE_CLI_LOG=${l}`,
    '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, process.execPath, path.join(FAKE, 'box-cli.mjs'));
  await waitFor(async () => (await I.get('/api/list')).json?.list?.some(x => x.key === k && x.canType) && !fs.readFileSync(c, 'utf8'), { timeout: 15000, what: '對話可以打字' });
  const long = Array.from({ length: 80 }, (_, i) => `第${i}句不一樣`).join('，');
  assert.equal((await I.post('/api/send', { key: k, text: long, clientId: id() })).status, 200);
  await waitFor(async () => (await I.get('/api/msgs?doubt=1&key=' + encodeURIComponent(k))).json.receipts?.some(x => x.text === long && x.uncertain), { timeout: 15000, what: '標成不確定' });
  assert.equal(fs.existsSync(l), false, '沒有送出去');
  assert.match(I.tmux('capture-pane', '-p', '-t', 'behead'), /❯.不一樣，第2句/, '字真的貼進去了');
});
