// 測試報告「壞掉」第 4、5、6、7、8、9、13、15 題（伺服器那一半）
// 4  連點「允許」會多允許一件：按鍵帶「這一題的指紋」，伺服器比過還在問同一題才送；剛答過的同一題再按不送
// 5  長中文送出後變亂碼：先收齊位元組再轉成字
// 6  第二、第三個帳號開的對話關掉後接不回來（舊對話清單只列第一個帳號）
// 7  排隊的話伺服器重開後不見 → 存檔、叫醒後補送
// 8  排隊中對話被關掉、接回後那句不見 → 留著、接回後補送
// 9  一次傳兩個同名檔，前一個被蓋掉
// 13 10 秒內開第二件不同的事，帶回第一件、字不見
// 15 開對話失敗後馬上重開，還是拿到上一次的失敗
// 做法：測試實例（自己的 tmux 通道、暫存資料夾）＋假 claude；三個測試帳號：T（主）、U（存檔跟 T 共用，舊對話清單只列 T）、F（一開就結束）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, sleep, waitFor, FAKE, BRIDGE } from './lib/instance.mjs';

// ---------- 一、第 5 題：直接拿 server.mjs 的 body() 餵切在中文字中間的資料 ----------
const SRC = fs.readFileSync(path.join(BRIDGE, 'lib/core/runtime.mjs'), 'utf8');
const body = new Function('Buffer', SRC.slice(SRC.indexOf('async function body(req)'), SRC.indexOf('\n', SRC.indexOf('return s ? JSON.parse(s) : {};')) + 3) + '\nreturn body;')(Buffer);
const LONG = '這是一段很長的中文，用來測試會不會變亂碼。'.repeat(3000); // 6 萬字
async function* chunked(buf, size) { for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size); }

test('第 5 題：6 萬字中文切成 1000 位元組一塊（一定有字被切在兩塊中間）收進來一字不差', async () => {
  const raw = Buffer.from(JSON.stringify({ text: LONG }));
  for (const size of [1000, 65536, 7]) {
    const got = await body(chunked(raw, size));
    assert.equal(got.text, LONG, '切成 ' + size + ' 位元組一塊時不能有亂碼');
  }
});
test('第 5 題：超過 20 萬字還是擋（太長）', async () => {
  await assert.rejects(() => body(chunked(Buffer.from(JSON.stringify({ text: 'a'.repeat(200_001) })), 65536)), /太長/);
});

// ---------- 二、整套 ----------
let I, log;
const evs = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const lines = () => evs().filter(x => x.ev === 'line').map(x => x.text);
const list = async () => (await I.get('/api/list')).json || {};
const msgs = async key => (await I.get('/api/msgs?key=' + encodeURIComponent(key))).json || {};
function transcript(sid, title) {
  const cwd = I.dirs.ws, proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date(Date.now() - 60e3).toISOString(), pad = '這是一段很長的對話內容。'.repeat(80);
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), [
    { type: 'user', sessionId: sid, cwd, entrypoint: 'cli', message: { role: 'user', content: title + '：' + pad }, timestamp: ts },
    { type: 'assistant', sessionId: sid, cwd, entrypoint: 'cli', message: { role: 'assistant', content: [{ type: 'text', text: '好的，' + pad }] }, timestamp: ts },
    { type: 'custom-title', customTitle: title, sessionId: sid },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
}
// 在測試 tmux 裡開一個假 claude（帳號 T 或 U 的設定資料夾）
function openFake(name, sid, { cmd = 'cli.mjs', acctCfg, env = {} } = {}) {
  const e = { FAKE_CLI_LOG: log, FAKE_SESSION_DIR: path.join(acctCfg || I.dirs.cfg, 'sessions'), FAKE_SID: sid, FAKE_NAME: name, ...env };
  I.tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '30', '-c', I.dirs.ws, ...Object.entries(e).flatMap(([k, v]) => ['-e', `${k}=${v}`]), process.execPath, path.join(FAKE, cmd));
}
const ready = key => waitFor(async () => (await list()).list?.some(x => x.key === key && x.canType), { timeout: 15000, what: key + ' 出現在清單、可以打字' });
let cfgU;

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  fs.chmodSync(path.join(FAKE, 'claude-perm.mjs'), 0o755);
  I = await startInstance({
    config: ({ dirs }) => {
      cfgU = path.join(dirs.tmp, 'claude-cfg-u');
      fs.mkdirSync(path.join(cfgU, 'sessions'), { recursive: true });
      fs.symlinkSync(path.join(dirs.cfg, 'projects'), path.join(cfgU, 'projects')); // 跟正式機一樣：存檔資料夾共用
      const cfgF = path.join(dirs.tmp, 'claude-cfg-f');
      fs.mkdirSync(path.join(cfgF, 'sessions'), { recursive: true });
      for (const d of [dirs.cfg, cfgU, cfgF]) fs.writeFileSync(path.join(d, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 } })); // 算已登入
      return {
        claude: { chrome: false, defaultAccountId: 'T', accounts: [
          { id: 'T', label: '測試帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: dirs.cfg },
          { id: 'U', label: '測試帳二', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: cfgU },
          { id: 'F', label: '一開就壞', command: '/usr/bin/false', args: [], configDir: cfgF },
        ] },
        history: { accountIds: ['T'], dedupeClaudeBySession: true }, // 舊對話清單只列 T（正式機也是只列第一個帳號）
        restore: { managerDelayMs: 300, wakeGapMs: 300, goneMs: 3000, scanEvery: 1 },
      };
    },
    env: ({ dirs }) => ({ FAKE_CLI_LOG: path.join(dirs.tmp, 'cli-log.jsonl') }), // 伺服器自己開的假 claude（叫醒、接回）也記到同一份
  });
  log = path.join(I.dirs.tmp, 'cli-log.jsonl');
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

// ---------- 第 4 題 ----------
async function permSession(asks) {
  const sid = crypto.randomUUID(), key = 'T:' + sid, name = 'perm' + sid.slice(0, 6);
  transcript(sid, '權限 ' + asks);
  openFake(name, sid, { cmd: 'claude-perm.mjs', env: { FAKE_PERM_ASKS: asks, FAKE_PERM_GAP: '300' } });
  await ready(key);
  await waitFor(async () => /Do you want/.test((await I.get('/api/screen?key=' + encodeURIComponent(key))).json?.text || ''), { timeout: 8000, what: '畫面出現權限選單' });
  return { key, name };
}
// 網頁讀選項時拿到的指紋（改之前的伺服器不給，就帶一個假的：舊伺服器不看這欄，照樣送）
const askOf = async key => (await I.get('/api/screen?key=' + encodeURIComponent(key))).json?.ask || '舊伺服器沒有指紋';
const answers = name => evs().filter(x => x.ev === 'answer');
const keysOf = () => evs().filter(x => x.ev === 'key');

test('第 4 題：連著兩個權限，點「允許」後 0.5 秒又點一下（帶同一題的指紋）→ 第二下不送，刪除那題沒被偷偷允許', async () => {
  const { key } = await permSession('改檔|刪除');
  const before0 = answers().length;
  const ask = await askOf(key);
  const r1 = await I.post('/api/key', { key, k: '1', ask });
  assert.equal(r1.status, 200, r1.text);
  await sleep(500); // 第二題已經出來了
  const r2 = await I.post('/api/key', { key, k: '1', ask });
  await sleep(800);
  const a = answers().slice(before0);
  assert.deepEqual(a.map(x => x.ask), ['改檔'], '只能答到改檔那題（刪除不能被偷偷允許）：' + JSON.stringify(a));
  assert.equal(r2.status, 409, '第二下要擋：' + r2.text);
  const now = (await I.get('/api/screen?key=' + encodeURIComponent(key))).json;
  assert.match(now.text, /rm -rf build/, '刪除那題還在等人看');
  assert.ok(now.ask && now.ask !== ask, '新的一題指紋不一樣');
  // 用新的指紋按才會送
  const r3 = await I.post('/api/key', { key, k: '3', ask: now.ask });
  assert.equal(r3.status, 200, r3.text);
  await waitFor(() => answers().slice(before0).length === 2, { timeout: 3000, what: '刪除那題答「3 不要」' });
});

test('第 4 題：兩下同時送到（網路慢）→ 只送一下；只有一個權限時第二下不會變成下一句開頭的「1」', async () => {
  const { key } = await permSession('改檔');
  const before0 = keysOf().length;
  const ask = await askOf(key);
  const [r1, r2] = await Promise.all([I.post('/api/key', { key, k: '1', ask }), I.post('/api/key', { key, k: '1', ask })]);
  await sleep(1200);
  const r3 = await I.post('/api/key', { key, k: '1', ask }); // 晚一點再按：已經沒在問了
  await sleep(500);
  const k = keysOf().slice(before0);
  assert.deepEqual(k.map(x => x.during), ['改檔'], '只能有一個鍵、而且是在選單上按的（不能變成輸入框裡的「1」）：' + JSON.stringify(k));
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409], r1.text + ' / ' + r2.text);
  assert.equal(r3.status, 409, r3.text);
  assert.match(r3.json.error, /沒在問|換成別的|回答過/);
});

test('第 4 題：題目已經換了（拿舊的指紋）→ 不送；沒帶指紋的舊用法照常送（停止、切模式那些）', async () => {
  const { key } = await permSession('改檔|刪除');
  const old = await askOf(key);
  assert.equal((await I.post('/api/key', { key, k: '1', ask: old })).status, 200);
  await sleep(4500); // 過了「剛答過」的時間，只靠比指紋擋
  const before0 = answers().length;
  const r = await I.post('/api/key', { key, k: '1', ask: old });
  await sleep(500);
  assert.equal(answers().length, before0, '不能答到刪除那題');
  assert.equal(r.status, 409, r.text);
  assert.match(r.json.error, /換成別的/);
  const r2 = await I.post('/api/key', { key, k: '2' }); // 沒帶指紋：跟以前一樣直接送
  assert.equal(r2.status, 200);
  await waitFor(() => answers().length === before0 + 1, { timeout: 3000, what: '沒帶指紋的照送' });
});

// ---------- 第 9 題 ----------
test('第 9 題：同一秒傳兩個內容不同的同名檔 → 存成兩個檔、各是各的內容', async () => {
  const up = (txt) => I.post('/api/upload?name=' + encodeURIComponent('同名.txt'), Buffer.from(txt), { headers: { 'content-type': 'application/octet-stream' } });
  const [a, b, c] = await Promise.all([up('第一份'), up('第二份'), up('第三份')]);
  for (const r of [a, b, c]) assert.equal(r.status, 200, r.text);
  const ps = [a, b, c].map(r => r.json.path);
  assert.equal(new Set(ps).size, 3, '三個檔要不同路徑：' + ps.join(' | '));
  assert.deepEqual(ps.map(p => fs.readFileSync(p, 'utf8')).sort(), ['第一份', '第三份', '第二份'].sort());
  for (const p of ps) assert.match(path.basename(p), /同名\.txt$/, '檔名結尾還是原本的名字');
});

// ---------- 第 13、15 題 ----------
test('第 13 題：開「買菜」後 8 秒內再開「訂機票」→ 另開一個；同一句連按兩下還是只開一個', async () => {
  const a = await I.post('/api/new', { acct: 'T', section: 'ws', text: '買菜' });
  assert.equal(a.status, 200, a.text);
  await sleep(1500);
  const b = await I.post('/api/new', { acct: 'T', section: 'ws', text: '訂機票' });
  assert.equal(b.status, 200, b.text);
  assert.ok(!b.json.dup, '不同的字不算重複：' + b.text);
  assert.notEqual(b.json.name, a.json.name, '要另開一個');
  const c = await I.post('/api/new', { acct: 'T', section: 'ws', text: '訂機票' });
  assert.equal(c.json.dup, true, '同一句連按要擋');
  assert.equal(c.json.name, b.json.name);
});

test('第 15 題：開對話一開就壞 → 馬上再按同一句會真的重開，不是拿上一次的失敗', async () => {
  const a = await I.post('/api/new', { acct: 'F', section: 'ws', text: '開不起來的那句' });
  assert.equal(a.status, 200, a.text);
  await waitFor(async () => /開不起來/.test((await list()).pending?.find(p => p.name === a.json.name)?.state || ''), { timeout: 15000, what: '第一次開不起來' });
  const b = await I.post('/api/new', { acct: 'F', section: 'ws', text: '開不起來的那句' });
  assert.equal(b.status, 200, b.text);
  assert.ok(!b.json.dup, '上一次失敗了，不能當成重複：' + b.text);
  assert.notEqual(b.json.name, a.json.name, '要真的重開一個');
});

// ---------- 第 6 題 ----------
test('第 6 題：帳號 U 開的對話（舊對話清單只列 T）關掉後，用 U 接回 → 接得回來、用的是 U', async () => {
  const sid = crypto.randomUUID(), key = 'U:' + sid;
  transcript(sid, '帳二開的對話');
  openFake('u-' + sid.slice(0, 6), sid, { acctCfg: cfgU });
  await ready(key);
  I.tmux('kill-session', '-t', 'u-' + sid.slice(0, 6)); // 在終端機 /exit
  await waitFor(async () => !(await list()).list?.some(x => x.key === key && x.canType), { timeout: 10000, what: '關掉了' });
  const r = await I.post('/api/resume', { key, acct: 'U' });
  assert.equal(r.status, 200, '要接得回來：' + r.text);
  const p = await waitFor(async () => { const x = (await list()).pending?.find(p => p.name === r.json.name); return x?.state === '好了' && x; }, { timeout: 25000, what: '接回開好' });
  assert.equal(p.key, key, '用原本的帳號 U 接回');
  const st = evs().filter(x => x.ev === 'start' && x.argv.includes(sid));
  assert.ok(st.some(x => x.argv.includes('-r')), '用 -r 接回同一段對話');
});

// ---------- 第 8 題 ----------
test('第 8 題：排隊一句 → 對話被關掉 → 字還留著（畫面看得到沒送出）→ 接回後自動補送一次', async () => {
  const sid = crypto.randomUUID(), key = 'T:' + sid, name = 'q8-' + sid.slice(0, 6), ctrl = path.join(I.dirs.tmp, 'ctrl8.txt');
  transcript(sid, '排隊後被關掉');
  fs.writeFileSync(ctrl, 'wait'); // 停在選單：送的字會排隊
  openFake(name, sid, { env: { FAKE_CLI_CTRL: ctrl } });
  await ready(key);
  await sleep(300);
  const s = await I.post('/api/send', { key, text: '排隊等接回的那句' });
  assert.ok(s.json?.queued, '停在選單要排隊：' + s.text);
  I.tmux('kill-session', '-t', name);
  await sleep(7000); // 巡查跑過一輪以上（以前這裡就把排隊的字丟掉）
  const m = await msgs(key);
  assert.deepEqual((m.queue || []).map(q => q.text), ['排隊等接回的那句'], '關掉後排隊的字要還在：' + JSON.stringify(m.queue));
  assert.ok(!(m.qdone || []).some(x => x.how === 'sent'), '沒送出就不能記成送出');
  const r = await I.post('/api/resume', { key, acct: 'T' });
  assert.equal(r.status, 200, r.text);
  await waitFor(() => lines().includes('排隊等接回的那句'), { timeout: 30000, what: '接回後補送' });
  await sleep(6000);
  assert.equal(lines().filter(t => t === '排隊等接回的那句').length, 1, '只送一次');
  const m2 = await msgs(key);
  assert.deepEqual(m2.queue, []);
  assert.ok((m2.qdone || []).some(x => x.id === s.json.queued && x.how === 'sent'), '記成送出（網頁才會寫「已送出」）');
});

// ---------- 第 7 題（含第 5 題走一趟真的 HTTP）＋ 重開機，放最後 ----------
test('第 5 題（HTTP）：6 萬字中文送進去排隊，排隊清單讀回來一字不差', async () => {
  const sid = crypto.randomUUID(), key = 'T:' + sid, ctrl = path.join(I.dirs.tmp, 'ctrl5.txt');
  transcript(sid, '長中文');
  fs.writeFileSync(ctrl, 'wait');
  openFake('l5-' + sid.slice(0, 6), sid, { env: { FAKE_CLI_CTRL: ctrl } });
  await ready(key);
  await sleep(300);
  const s = await I.post('/api/send', { key, text: LONG });
  assert.ok(s.json?.queued, s.text);
  const q = (await msgs(key)).queue;
  assert.equal(q.length, 1);
  assert.equal(q[0].text, LONG, '伺服器收到的字要一字不差（以前每次壞 3–5 個字）');
  assert.equal((await I.post('/api/unqueue', { key, id: s.json.queued })).status, 200);
  I.tmux('kill-session', '-t', 'l5-' + sid.slice(0, 6));
});

test('第 7 題：停在選單時排隊一句 → 伺服器重開（tmux 也關掉）→ 字還在，對話叫醒後補送一次', async () => {
  const sid = crypto.randomUUID(), key = 'T:' + sid, ctrl = path.join(I.dirs.tmp, 'ctrl7.txt');
  transcript(sid, '重開前排隊');
  fs.writeFileSync(ctrl, 'wait');
  openFake('q7-' + sid.slice(0, 6), sid, { env: { FAKE_CLI_CTRL: ctrl } });
  await ready(key);
  await waitFor(() => { try { return JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'live-sessions.json'), 'utf8'))[key]; } catch { return false; } }, { timeout: 10000, what: '記進活對話' });
  await sleep(300);
  const s = await I.post('/api/send', { key, text: '重開前排的那句' });
  assert.ok(s.json?.queued, s.text);
  await I.reboot();
  const m = await msgs(key);
  assert.deepEqual((m.queue || []).map(q => q.text), ['重開前排的那句'], '重開後排隊的字要還在：' + JSON.stringify(m.queue));
  await waitFor(() => lines().includes('重開前排的那句'), { timeout: 40000, what: '叫醒後補送' });
  await sleep(6000);
  assert.equal(lines().filter(t => t === '重開前排的那句').length, 1, '只送一次');
  await waitFor(async () => {
    const all = (await list()).list || [];
    const row = all.find(x => x.key.endsWith(sid));
    const mm = row ? await msgs(row.key) : {};
    return (mm.qdone || []).some(x => x.id === s.json.queued && x.how === 'sent');
  }, { timeout: 8000, what: '記成送出' });
});
