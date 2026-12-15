// 檢查 15：重開機後接回
// // 做法：測試 tmux 裡開 5 個假 claude（一個標題含「CLI主管」＝管理視窗、一個帶 --chrome）→ 伺服器記進 live-sessions.json；
// 收起一個、在終端機關掉一個 → 紀錄拿掉；
// 模擬重開機（伺服器直接被殺、測試 tmux 整個關掉、一個資料夾被刪）→ 用同一份資料重開伺服器：
// 管理視窗自動接回、其他標「睡著」不自動叫；打字送出會叫醒（帶原本的 --chrome）再把字送進去；資料夾不在的顯示原因。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, sleep, waitFor, FAKE } from './lib/instance.mjs';

let I, log, wsB;
const S = { mgr: crypto.randomUUID(), a: crypto.randomUUID(), b: crypto.randomUUID(), c: crypto.randomUUID(), d: crypto.randomUUID(), desk: crypto.randomUUID(), cliOld: crypto.randomUUID() };
const K = Object.fromEntries(Object.entries(S).map(([k, v]) => [k, 'T:' + v]));
const events = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const lines = () => events().filter(x => x.ev === 'line').map(x => x.text);
const starts = sid => events().filter(x => x.ev === 'start' && x.argv.includes(sid));
const liveFile = () => { try { return JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'live-sessions.json'), 'utf8')); } catch { return {}; } };
const list = async () => (await I.get('/api/list')).json?.list || [];
const row = async k => (await list()).find(x => x.key === k);

// 對話存檔（舊對話清單要 2000 字以上才列；entrypoint 分辨是誰開的）
function transcript(sid, cwd, { entry = 'cli', title = '' } = {}) {
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date().toISOString(), pad = '這是一段很長的對話內容。'.repeat(80);
  const l = [
    { type: 'user', sessionId: sid, cwd, entrypoint: entry, message: { role: 'user', content: (title || '測試對話') + '：' + pad }, timestamp: ts },
    { type: 'assistant', sessionId: sid, cwd, entrypoint: entry, message: { role: 'assistant', content: [{ type: 'text', text: '好的，' + pad }] }, timestamp: ts },
  ];
  if (title) l.push({ type: 'custom-title', customTitle: title, sessionId: sid });
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), l.map(x => JSON.stringify(x)).join('\n') + '\n');
}
function openFake(name, sid, cwd, title, args = []) {
  I.tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '30', '-c', cwd,
    '-e', `FAKE_CLI_LOG=${log}`, '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, '-e', `FAKE_NAME=${title}`,
    process.execPath, path.join(FAKE, 'cli.mjs'), ...args);
}

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({
    config: ({ dirs }) => {
      fs.writeFileSync(path.join(dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 } })); // 算已登入
      return { notify: { managerTitle: 'CLI主管' }, restore: { managerDelayMs: 500, goneMs: 3000, scanEvery: 1, autoWakeAll: false } };
    },
    env: ({ dirs }) => ({ FAKE_CLI_LOG: path.join(dirs.tmp, 'cli-log.jsonl') }), // 伺服器叫醒開的假 claude 也記到同一份
  });
  log = path.join(I.dirs.tmp, 'cli-log.jsonl');
  wsB = path.join(I.dirs.tmp, 'ws-b');
  fs.mkdirSync(wsB, { recursive: true });
  const ws = I.dirs.ws;
  transcript(S.mgr, ws, { title: 'CLI主管 測試' });
  transcript(S.a, ws, { title: '甲 一般對話' });
  transcript(S.b, wsB, { title: '乙 資料夾會被刪' });
  transcript(S.c, ws, { title: '丙 按收起' });
  transcript(S.d, ws, { title: '丁 終端機自己關' });
  transcript(S.desk, ws, { title: '戊 桌面 App 開的', entry: 'claude-desktop' });
  transcript(S.cliOld, ws, { title: '己 終端機開過的', entry: 'cli' });
  openFake('mgr', S.mgr, ws, 'CLI主管 測試');
  openFake('a', S.a, ws, '甲 一般對話', ['--chrome']);
  openFake('b', S.b, wsB, '乙 資料夾會被刪');
  openFake('c', S.c, ws, '丙 按收起');
  openFake('d', S.d, ws, '丁 終端機自己關');
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('開著的對話記進 live-sessions.json（帳號、編號、資料夾、標題、--chrome）', async () => {
  await waitFor(() => { const f = liveFile(); return ['mgr', 'a', 'b', 'c', 'd'].every(k => f[K[k]]); }, { timeout: 15000, what: '5 個對話都記到' });
  const f = liveFile();
  assert.equal(f[K.a].acct, 'T');
  assert.equal(f[K.a].sid, S.a);
  assert.equal(f[K.a].cwd, I.dirs.ws);
  assert.equal(f[K.a].title, '甲 一般對話');
  assert.equal(f[K.a].kind, 'claude');
  assert.deepEqual(f[K.a].args, ['--chrome'], '啟動參數要記到 --chrome');
  assert.deepEqual(f[K.mgr].args, []);
  assert.equal(f[K.b].cwd, wsB);
  assert.ok(!f[K.a].sleep, '開著的不算睡著');
});

test('按收起的馬上拿掉；在終端機自己關的，伺服器還開著、過一陣子也拿掉', async () => {
  const r = await I.post('/api/close', { key: K.c });
  assert.equal(r.status, 200, r.text);
  assert.ok(!liveFile()[K.c], '按收起後紀錄要馬上拿掉');
  I.tmux('kill-session', '-t', 'd');
  await waitFor(() => !liveFile()[K.d], { timeout: 15000, what: '終端機關掉的對話從紀錄拿掉' });
  const f = liveFile();
  for (const k of ['mgr', 'a', 'b']) assert.ok(f[K[k]] && !f[K[k]].sleep, k + ' 還開著要留著');
});

test('重開機：管理視窗自動接回，其他標睡著、不自動叫', async () => {
  await I.post('/api/close', { key: K.c }).catch(() => {}); // 保險：丙一定不在
  fs.rmSync(wsB, { recursive: true, force: true }); // 乙的資料夾不見了
  const before = events().length;
  await I.reboot();
  // 管理視窗：伺服器自己用 -r 接回
  await waitFor(async () => { const x = await row(K.mgr); return x && x.status !== 'sleep' && x.canType; }, { timeout: 20000, what: '管理視窗自動接回、可以打字' });
  const st = events().slice(before).filter(x => x.ev === 'start');
  assert.equal(st.length, 1, '開機後只自動開管理視窗一個：' + JSON.stringify(st.map(x => x.argv)));
  assert.deepEqual(st[0].argv.slice(-2), ['-r', S.mgr]);
  // 其他：睡著，留在清單
  const a = await row(K.a), b = await row(K.b);
  assert.equal(a?.status, 'sleep', '甲要標睡著：' + JSON.stringify(a));
  assert.equal(a.canType, true, '睡著的也能打字（送出會叫醒）');
  assert.equal(a.where, '睡著');
  assert.match(a.last, /重開機前開著，打字會自動叫醒/);
  assert.equal(a.title, '甲 一般對話');
  assert.equal(b?.status, 'sleep');
  assert.ok(!(await row(K.c)) && !(await row(K.d)), '收掉的不會變睡著');
  await sleep(3000);
  assert.equal(starts(S.a).length, 0, '甲不能自己被叫醒（沒有用 -r 開過）');
  const f = liveFile();
  assert.ok(f[K.a].sleep && f[K.b].sleep, '紀錄標睡著');
  await waitFor(() => liveFile()[K.mgr] && !liveFile()[K.mgr].sleep, { timeout: 10000, what: '管理視窗接回後紀錄不算睡著' });
});

test('舊對話清單：重開機前開著的另外一組；每筆帶是誰開的（cli／桌面 App）', async () => {
  const j = (await I.get('/api/old')).json;
  const zz = j.sleep.map(x => x.key).sort();
  assert.deepEqual(zz, [K.a, K.b].sort(), '睡著的那組＝甲、乙：' + JSON.stringify(j.sleep));
  const keys = j.list.map(x => x.key);
  assert.ok(!keys.includes(K.a) && !keys.includes(K.b), '下面的清單不重複列睡著的');
  assert.equal(j.list.find(x => x.key === K.desk)?.entry, 'claude-desktop');
  assert.equal(j.list.find(x => x.key === K.cliOld)?.entry, 'cli');
});

test('資料夾不在的：叫不醒、寫原因；按收起從清單拿掉', async () => {
  const r = await I.post('/api/wake', { key: K.b });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /資料夾不在了/);
  const b = await row(K.b);
  assert.match(b.last, /叫不醒：資料夾不在了/);
  assert.match(b.sleep.why, /資料夾不在了/);
  const s = await I.post('/api/send', { key: K.b, text: '乙你好' });
  assert.equal(s.status, 400);
  assert.match(s.json.error, /叫不醒：資料夾不在了/);
  const c = await I.post('/api/close', { key: K.b });
  assert.equal(c.status, 200);
  assert.ok(!(await row(K.b)), '收起後清單沒有乙');
  assert.ok(!liveFile()[K.b]);
});

test('睡著的打字送出：叫醒（帶原本的 --chrome）→ 開好後字送進去，接著打的也依序送', async () => {
  const r1 = await I.post('/api/send', { key: K.a, text: '甲醒來第一句' });
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r1.json.woke, true);
  const r2 = await I.post('/api/send', { key: K.a, text: '甲醒來第二句' });
  assert.equal(r2.status, 200, r2.text);
  assert.ok(r2.json.queued, '叫醒中再打的先排隊：' + r2.text);
  const x = await row(K.a);
  assert.ok(x, '叫醒中清單上還在');
  if (x.status === 'sleep') assert.match(x.last, /叫醒中/, '還沒開好前，清單上寫叫醒中');
  await waitFor(() => lines().includes('甲醒來第二句'), { timeout: 30000, what: '兩句都送進去' });
  assert.deepEqual(lines().filter(t => t.startsWith('甲醒來')), ['甲醒來第一句', '甲醒來第二句'], '順序對、各一次');
  const st = starts(S.a);
  assert.equal(st.length, 1, '只叫醒一次');
  const argv = st.at(-1).argv;
  assert.ok(argv.includes('--chrome'), '叫醒時要帶原本的 --chrome：' + argv.join(' '));
  assert.deepEqual(argv.slice(-2), ['-r', S.a]);
  await waitFor(async () => { const y = await row(K.a); return y && y.status !== 'sleep'; }, { timeout: 10000, what: '甲不再是睡著' });
  await sleep(6000);
  assert.deepEqual(lines().filter(t => t.startsWith('甲醒來')), ['甲醒來第一句', '甲醒來第二句'], '之後不補送');
  assert.ok(!liveFile()[K.a].sleep);
});

test('設定 autoWakeAll（預設開）：重開機後管理視窗先接回，其他睡著的自己一個一個叫醒', async () => {
  const cf = I.files?.config || path.join(path.dirname(I.dirs.data), 'config.json');
  const c = JSON.parse(fs.readFileSync(cf, 'utf8'));
  c.restore = { ...c.restore, autoWakeAll: true, wakeGapMs: 300 };
  fs.writeFileSync(cf, JSON.stringify(c));
  const before = starts(S.a).length;
  await I.reboot();
  await waitFor(async () => { const x = await row(K.mgr); return x && x.status !== 'sleep' && x.canType; }, { timeout: 20000, what: '管理視窗自動接回' });
  await waitFor(() => starts(S.a).length > before, { timeout: 20000, what: '甲沒人打字也自己被叫醒' });
  assert.deepEqual(starts(S.a).at(-1).argv.slice(-2), ['-r', S.a]);
  assert.ok(starts(S.a).at(-1).argv.includes('--chrome'), '自動叫醒也帶原本的 --chrome');
  await waitFor(async () => { const y = await row(K.a); return y && y.status !== 'sleep'; }, { timeout: 10000, what: '甲不再是睡著' });
});
