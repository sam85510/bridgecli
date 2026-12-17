// 試用版防呆：伺服器跑在試用模式（config "trial": true）時，「接過來」「接續（接回、重開）」「送字」「叫醒」「換家」
// 碰到不是試用版自己 tmux 開的對話一律擋下、回清楚的錯；自己開的照常。正式模式（沒寫 trial）行為不變。
// 只在測試實例測（自己的 tmux、假 claude），不碰正式機。
// 試用版看得到別的 tmux（additionalSockets 指到另一個測試 tmux，模擬「正式的終端機」）時，
// 背景巡查看到的對話不能因此算成試用版的（不記進接回紀錄、不能接回、不能換家），
// 收起、快捷指令、終端機直接輸入、按鍵、改名、重開也跟送字一樣先查歸屬；重開機後結果一樣。正式模式照樣能動自己看得到的全部對話。
import { runInNewContext } from 'node:vm';
import { test as unit, before, after } from 'node:test';
const offline = process.env.BRIDGE_TRIAL_UNIT_ONLY === '1';
const test = offline ? unit.skip : unit;
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { startInstance, BRIDGE, waitFor, FAKE, tmuxBin } from './lib/instance.mjs';
import { registerSocket, rememberSocket, closeOwned } from './lib/run-guard.mjs';

let I, N, log;
const OTHER = crypto.randomUUID(); // 正式版的對話（存檔在，但不是試用 tmux 開的）
const MINE = crypto.randomUUID(); // 試用版自己 tmux 開的
const SEEN = crypto.randomUUID(); // 別的 tmux（模擬正式的終端機）裡開著、試用版巡查看得到的
const NSEEN = crypto.randomUUID(); // 正式模式對照：一樣在別的 tmux 裡
const SOCKDIR = path.resolve(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`);
const otherName = host => host + '-o'; // 「別的 tmux」的名字
const tmuxConf = host => ({ tmux: { binary: tmuxBin(), socketName: host, scanSocketDirectory: false, scanSocketPrefixes: [], loginShell: '', hiddenSessionPrefixes: [], additionalSockets: [path.join(SOCKDIR, otherName(host))] } });
// 在「別的 tmux」開一個假 claude（登記檔放在這個實例的帳號資料夾，實例才認得是哪個對話）
function openOther(inst, sid, title, logFile) {
  const name = otherName(inst.host);
  const env = { ...inst.env, BRIDGE_TEST_OWNER: crypto.randomUUID() };
  registerSocket(inst, tmuxBin(), name, env);
  execFileSync(tmuxBin(), ['-L', name, 'new-session', '-d', '-s', 'seen', '-x', '120', '-y', '30', '-c', inst.dirs.ws,
    '-e', `FAKE_CLI_LOG=${logFile}`, '-e', `FAKE_SESSION_DIR=${path.join(inst.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, '-e', `FAKE_NAME=${title}`,
    process.execPath, path.join(FAKE, 'cli.mjs')], { env, timeout: 5000 });
  rememberSocket(inst);
}
const killOther = inst => closeOwned(inst);
const lines = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(x => x.ev === 'line').map(x => x.text); } catch { return []; } };
function transcript(inst, sid, title, entry = 'cli') {
  const cwd = inst.dirs.ws, proj = path.join(inst.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date(Date.now() - 60e3).toISOString(), pad = '這是一段對話內容。'.repeat(120); // 舊對話清單只列 2000 位元組以上的存檔
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), [
    { type: 'user', sessionId: sid, cwd, entrypoint: entry, message: { role: 'user', content: title + '：' + pad }, timestamp: ts },
    { type: 'assistant', sessionId: sid, cwd, entrypoint: entry, message: { role: 'assistant', content: [{ type: 'text', text: '好的，' + pad }] }, timestamp: ts },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
}

if (!offline) before(async () => {
  const restore = { managerDelayMs: 500, goneMs: 3000, scanEvery: 1, autoWakeAll: false };
  I = await startInstance({ serverFile: (process.env.BRIDGE_TEST_SERVER || path.join(BRIDGE, 'server.mjs')), config: ({ host, dirs }) => {
    const q = { ['T:' + SEEN]: [{ id: 'hold', text: '外部接手後仍要保留' }] };
    fs.writeFileSync(path.join(dirs.data, 'queue.json'), JSON.stringify({ q }));
    return { trial: true, restore, ...tmuxConf(host) };
  } });
  N = await startInstance({ serverFile: (process.env.BRIDGE_TEST_SERVER || path.join(BRIDGE, 'server.mjs')), config: ({ host }) => ({ restore, ...tmuxConf(host) }) }); // 正式模式對照
  log = path.join(I.dirs.tmp, 'cli.log');
  transcript(I, OTHER, '正式版的對話');
  transcript(N, OTHER, '正式版的對話');
});
if (!offline) after(async () => {
  for (const x of [I, N]) if (x) killOther(x);
  await I?.stop(); await N?.stop();
});

test('試用模式：/api/caps 帶 trial:true；正式模式 trial:false', async () => {
  assert.equal((await I.get('/api/caps')).json.trial, true);
  assert.equal((await N.get('/api/caps')).json.trial, false);
});
test('試用模式：正式版的對話「接續」「送字」「叫醒」「換家」「接過來」都擋，錯誤講清楚', async () => {
  const key = 'T:' + OTHER;
  for (const [p, body] of [
    ['/api/resume', { key, acct: 'T' }],
    ['/api/send', { key, text: '不該送到正式對話' }],
    ['/api/wake', { key }],
    ['/api/switch', { key, to: 'T' }],
    ['/api/handoff', { key, to: 'T' }],
  ]) {
    const r = await I.post(p, body);
    assert.equal(r.status, 403, p + ' 要擋：' + r.text);
    assert.match(r.json.error, /試用版只能動試用版自己開的對話/, p);
  }
  // 沒有開出任何新的 tmux 對話
  assert.ok(!/bridgecli-T-/.test((() => { try { return I.tmux('list-sessions', '-F', '#{session_name}'); } catch { return ''; } })()), '沒開新對話');
});
test('試用模式：舊對話清單標 trialOwn:false（網頁拿來把按鈕變灰）', async () => {
  const r = await I.get('/api/old');
  const row = r.json.list.find(x => x.key.endsWith(OTHER));
  assert.ok(row, '舊對話清單看得到');
  assert.equal(row.trialOwn, false);
});
test('試用模式：自己 tmux 開的對話照常送字，清單標 trialOwn:true、記進 trial-own.json', async () => {
  I.tmux('new-session', '-d', '-s', 'mine', '-x', '120', '-y', '30', '-c', I.dirs.ws,
    '-e', `FAKE_CLI_LOG=${log}`, '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${MINE}`, '-e', 'FAKE_NAME=試用自己的',
    process.execPath, path.join(FAKE, 'cli.mjs'));
  const key = 'T:' + MINE;
  const row = await waitFor(async () => (await I.get('/api/list')).json.list?.find(x => x.key === key && x.canType), { timeout: 15000, what: '自己的對話出現' });
  assert.equal(row.trialOwn, true);
  const r = await I.post('/api/send', { key, text: '試用自己的可以送' });
  assert.equal(r.status, 200, r.text);
  await waitFor(() => { try { return fs.readFileSync(log, 'utf8').includes('試用自己的可以送'); } catch { return false; } }, { timeout: 8000, what: '假 claude 收到字' });
  assert.ok(JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'trial-own.json'), 'utf8')).includes(MINE), '記下這是試用版自己的');
});
test('正式模式：同樣的要求不會被試用防呆擋（照原本的錯誤）', async () => {
  const r = await N.post('/api/send', { key: 'T:' + OTHER, text: 'x' });
  assert.notEqual(r.status, 403);
  assert.doesNotMatch(r.text, /試用版/);
  const o = await N.get('/api/old');
  assert.ok(o.json.list.every(x => !('trialOwn' in x)), '正式模式清單不帶 trialOwn');
});

// ---------- 看得到 ≠ 自己的 ----------
const BLOCK_ALL = key => [
  ['/api/send', { key, text: '不該送到正式對話' }],
  ['/api/close', { key }],
  ['/api/cmd', { key, cmd: '/compact' }],
  ['/api/tty/in', { key, d: 'x' }],
  ['/api/tty/size', { key, cols: 80, rows: 20 }],
  ['/api/key', { key, k: 'esc' }],
  ['/api/rename', { key, name: '被改名' }],
  ['/api/reload', { key }],
  ['/api/resume', { key, acct: 'T' }],
  ['/api/wake', { key }],
  ['/api/switch', { key, to: 'T' }],
];
let seenLog;
test('試用模式：巡查看得到別的 tmux 的對話，清單標 trialOwn:false，不記進接回紀錄、不記成自己的', async () => {
  seenLog = path.join(I.dirs.tmp, 'seen.log');
  transcript(I, SEEN, '正式終端機的對話');
  openOther(I, SEEN, '正式終端機的對話', seenLog);
  const key = 'T:' + SEEN;
  const row = await waitFor(async () => (await I.get('/api/list')).json.list?.find(x => x.key === key && x.canType), { timeout: 15000, what: '別的 tmux 的對話出現在清單' });
  assert.equal(row.trialOwn, false);
  // 等巡查在「看得到它」之後再記過一輪（自己的那個 seen 更新＝巡查跑過了），別的 tmux 那個不能在裡面
  const liveF = path.join(I.dirs.data, 'live-sessions.json'), t0 = Date.now();
  await waitFor(() => { try { return JSON.parse(fs.readFileSync(liveF, 'utf8'))['T:' + MINE]?.seen > t0; } catch { return false; } }, { timeout: 20000, what: '巡查記過一輪' });
  assert.ok(!JSON.parse(fs.readFileSync(liveF, 'utf8'))[key], '別的 tmux 的對話不記進接回紀錄');
  let own = []; try { own = JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'trial-own.json'), 'utf8')); } catch { }
  assert.ok(!own.includes(SEEN), '不記成試用版自己的');
});
test('試用模式：別的 tmux 的對話，送字、收起、快捷指令、終端機輸入、按鍵、改名、重開、接回、叫醒、換家都擋', async () => {
  const key = 'T:' + SEEN;
  for (const [p, body] of BLOCK_ALL(key)) {
    const r = await I.post(p, body);
    assert.equal(r.status, 403, p + ' 要擋：' + r.text);
    assert.match(r.json.error, /試用版只能動試用版自己開的對話/, p);
  }
  await new Promise(r => setTimeout(r, 1500));
  assert.deepEqual(lines(seenLog), [], '別的 tmux 的對話一個字都沒收到');
  assert.ok((await I.get('/api/list')).json.list.some(x => x.key === key && x.canType), '別的 tmux 的對話還開著（沒被收起）');
});
test('試用模式：自己的對話，快捷指令、終端機輸入、按鍵照常', async () => {
  const key = 'T:' + MINE;
  for (const [p, body] of [['/api/cmd', { key, cmd: '/compact' }], ['/api/tty/in', { key, d: 'tty-in-ok\r' }], ['/api/key', { key, k: 'esc' }]]) {
    const r = await I.post(p, body);
    assert.equal(r.status, 200, p + '：' + r.text);
  }
  await waitFor(() => { try { return fs.readFileSync(log, 'utf8').includes('tty-in-ok'); } catch { return false; } }, { timeout: 8000, what: '自己的對話收到終端機輸入' });
});
// 已知問題：試用模式（開發用）重開機後，自己的對話不會以「睡著」留在清單；一般模式不受影響（見 server-restore）
test('試用模式：重開機後，別的 tmux 的對話一樣不是自己的；自己開過的還是自己的', { todo: '自己的對話重開機後沒留在清單' }, async () => {
  await I.reboot(); // 試用版自己的 tmux 整個關掉（自己的對話變成「睡著」），別的 tmux 不受影響
  const key = 'T:' + SEEN;
  const row = await waitFor(async () => (await I.get('/api/list')).json.list?.find(x => x.key === key && x.canType), { timeout: 15000, what: '重開後還看得到別的 tmux 的對話' });
  assert.equal(row.trialOwn, false);
  for (const p of ['/api/resume', '/api/switch', '/api/close', '/api/tty/in']) {
    const body = BLOCK_ALL(key).find(x => x[0] === p)[1];
    const r = await I.post(p, body);
    assert.equal(r.status, 403, '重開後 ' + p + ' 也要擋：' + r.text);
  }
  const mine = await waitFor(async () => { const j = (await I.get('/api/list')).json; return j.list?.find(x => x.key === 'T:' + MINE); }, { timeout: 15000, what: '自己的對話（睡著）還在清單' });
  assert.equal(mine.trialOwn, true, '自己開過的重開後還是自己的');
  assert.ok(!JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'live-sessions.json'), 'utf8'))[key], '重開後也不記進接回紀錄');
  assert.deepEqual(lines(seenLog), [], '別的 tmux 的對話一個字都沒收到');
});
test('正式模式：別的 tmux 的對話照常能動（終端機輸入、快捷指令都送得到）', async () => {
  const nlog = path.join(N.dirs.tmp, 'nseen.log');
  transcript(N, NSEEN, '正式模式看得到的');
  openOther(N, NSEEN, '正式模式看得到的', nlog);
  const key = 'T:' + NSEEN;
  await waitFor(async () => (await N.get('/api/list')).json.list?.find(x => x.key === key && x.canType), { timeout: 15000, what: '正式模式清單看得到' });
  for (const [p, body] of [['/api/tty/in', { key, d: 'prod-tty-ok\r' }], ['/api/cmd', { key, cmd: '/compact' }], ['/api/send', { key, text: '正式模式可以送' }]]) {
    const r = await N.post(p, body);
    assert.equal(r.status, 200, p + '：' + r.text);
  }
  await waitFor(() => lines(nlog).includes('prod-tty-ok') && lines(nlog).includes('/compact') && lines(nlog).some(l => l.includes('正式模式可以送')), { timeout: 10000, what: '正式模式送的字都收到' });
});

test('8 self 允許讀取，外部對話不能改標題、分區、收起或送回桌面', async () => {
  const base = { sid: SEEN, cfg: I.dirs.cfg, value: '不可改' };
  assert.equal((await I.post('/api/self', { ...base, op: 'get' })).status, 200);
  for (const op of ['title', 'section', 'close', 'todesk'])
    assert.equal((await I.post('/api/self', { ...base, op })).status, 403, op);
  assert.notEqual((await I.post('/api/self', { ...base, op: 'get' })).json.title, base.value);
});
test('9、12 外部母對話不能分工，撤回前先查歸屬', async () => {
  const key = 'T:' + SEEN;
  assert.equal((await I.post('/api/spawn', { key, task: '不能開工' })).status, 403);
  assert.equal((await I.post('/api/unqueue', { key, id: 'hold' })).status, 403);
  const saved = JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'queue.json'), 'utf8'));
  assert.equal(saved.q[key][0].text, '外部接手後仍要保留');
  assert.equal((await N.post('/api/unqueue', { key: 'T:' + NSEEN, id: 'missing' })).status, 400);
});

// 只載入待測函式，以可控制的快照、記憶體檔案測背景巡查和兩次查詢之間的變動。
const source = fs.readFileSync((process.env.BRIDGE_TEST_SERVER || path.join(BRIDGE, 'server.mjs')), 'utf8');
function part(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + 1);
  assert.ok(i >= 0 && j > i, start);
  return source.slice(i, j);
}
function scenario() {
  const key = 'T:' + MINE, listPane = Symbol(), listPid = Symbol();
  const pane = { sock: 'mine', pane: '%1', sess: 'mine', pid: 21 };
  const own = { acct: 'T', sid: MINE, t: pane, j: { pid: 21, sessionId: MINE } };
  const external = { ...own, t: { ...pane, sock: 'external' } };
  const row = { key, kind: 'claude', title: '主管', canType: true, [listPane]: pane, [listPid]: 21 };
  const events = [], queue = new Map(), LIVE = {}, WAKING = new Map();
  const ctx = {
    TRIAL: true, RESTORE: { goneMs: 3000, autoWakeAll: false }, TRIAL_F: 'own', SOCKET: 'mine', DATA: '/fake', sessionId: /^[0-9a-f-]{36}$/,
    ACCOUNTS: { T: { provider: 'claude' } }, available: Boolean, readJSON: () => [MINE],
    listPane, listPid, listCwd: Symbol(), listRc: Symbol(), LIVE, WAKING, queue,
    console: { log() {}, warn() {}, error() {} }, activity: [own], stopping: false, liveBooted: true,
    writeJSONAtomic: (file, ids) => events.push([...ids]), saveLive: () => events.push('live'),
    launchFlags: async () => [], newTask: async () => events.push('new'),
    skipCodexUpdate: async () => events.push('esc'), paste: async () => events.push('paste'),
    launching: () => false, capture: async () => '', WAIT_RE: /wait/, BUSY_RE: /busy/,
    saveQueue() {}, qDone() {}, qPush: () => events.push('queue'),
    CFG: { notify: { managerTitle: '主管' } }, pickManagers: async rows => rows,
    listSessions: async () => [{ ...row, [listPane]: external.t }],
    deliver: async () => events.push('deliver'), renameWant: () => ({ [MINE]: '改名' }),
    claudeSessionFiles: async () => [own], renameDone: () => events.push('renameDone'),
    path, SPAWN_DIR: '/fake', fsp: {
      readdir: async () => ['task.md.json'], stat: async () => ({ mtimeMs: 1000 }),
      readFile: async f => f.endsWith('.json') ? JSON.stringify({ parent: key, task: '分工', sentAt: 0 }) : '結論',
      writeFile: async () => events.push('sentAt'),
    },
  };
  const api = runInNewContext([
    part('const trialSaved =', 'async function trialActivity'),
    'async function trialActivity() { if (!activity) throw Error("查詢失敗"); return activity; }',
    part('async function trialState', 'const LOGIN_PREFIX'),
    part('const liveable =', 'function checkWaking'),
    part('const NOTIFIED =', 'async function findSession'),
    part('const renameTried =', '// 開在哪個分區'),
    part('async function flushQueues', '// ---------- 分出去做'),
    part('async function checkSpawns', '// ---------- 推播：'),
    '({ trialTarget, trialResume, recheckTrial, recordLive, trialMarkOwn, TRIAL_OWN, notifyManager, renameTick, flushQueues, checkSpawns })',
  ].join('\n'), ctx);
  return { ...api, ctx, events, own, external, key, row, listPane };
}
unit('6 桌面、其他帳號、同編號重複活動及外部接手均禁止接回，確認關閉才可重開', async () => {
  const f = scenario();
  for (const rows of [[{ ...f.own, t: null }], [{ ...f.external, acct: 'B' }], [f.own, f.external], [f.external]]) {
    f.ctx.activity = rows;
    f.ctx.LIVE[f.key] = { sid: MINE, acct: 'T', sleep: 1 };
    assert.equal(await f.trialTarget(f.key), null);
    await assert.rejects(f.trialResume(f.key, 'T', '', {}), /試用版/);
    await f.recordLive([]);
    assert.equal(f.ctx.LIVE[f.key], undefined);
  }
  assert.ok(!f.events.includes('new'));
  f.ctx.activity = [];
  await f.trialResume(f.key, 'T', '', {});
  assert.equal(f.events.at(-1), 'new');
});
unit('7 歸屬先存，失敗下輪重試，裁切保留待接回編號並略過 new-PID', async () => {
  const f = scenario(), write = f.ctx.writeJSONAtomic;
  f.TRIAL_OWN.delete(MINE);
  f.ctx.writeJSONAtomic = () => { throw Error('磁碟滿'); };
  await f.recordLive([f.row]);
  assert.equal(f.TRIAL_OWN.has(MINE), false);
  assert.deepEqual(f.events, []);
  f.ctx.writeJSONAtomic = write;
  await f.recordLive([f.row]);
  assert.deepEqual(f.events, [[MINE], 'live']);
  for (let i = 0; i < 2001; i++) f.TRIAL_OWN.add(crypto.randomUUID());
  f.trialMarkOwn([{ ...f.row, key: 'T:new-99' }, { ...f.row, key: 'T:' + OTHER }]);
  assert.equal(f.TRIAL_OWN.size, 2000);
  assert.ok(f.TRIAL_OWN.has(MINE) && f.TRIAL_OWN.has(OTHER) && !f.TRIAL_OWN.has('new-99'));
});
unit('8、11 延遲操作前換了窗格或 CLI 程序，即使同一個 socket 也擋', async () => {
  const f = scenario(), target = await f.trialTarget(f.key);
  await f.recheckTrial(target.t);
  for (const other of [f.external, { ...f.own, t: { ...f.own.t, pane: '%2' } }, { ...f.own, j: { pid: 99 } }]) {
    f.ctx.activity = [other];
    await assert.rejects(f.recheckTrial(target.t), /試用版/);
  }
});
unit('9 結論及排隊文字遇外部接手時保留，連自動按鍵也不送，回到本機才補送', async () => {
  const f = scenario(), msg = { id: 'm1', text: '保留' };
  f.ctx.activity = [f.external];
  f.ctx.queue.set(f.key, [msg]);
  await f.checkSpawns(); await f.flushQueues();
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.ctx.queue.get(f.key), [msg]);
  f.ctx.activity = [f.own];
  await f.checkSpawns(); await f.flushQueues();
  assert.deepEqual(f.events, ['queue', 'sentAt', 'esc', 'paste']);
});
unit('10 外部同名主管不收通知、不代打改名，本機主管可收到', async () => {
  const f = scenario();
  f.ctx.activity = [f.external];
  await f.notifyManager('外部', '原文'); await f.renameTick();
  assert.deepEqual(f.events, []);
  f.ctx.listSessions = async () => [f.row];
  f.ctx.activity = [f.own];
  await f.notifyManager('本機', '原文'); await f.renameTick();
  assert.deepEqual(f.events, ['deliver', 'paste']);
});
unit('11 有歷史歸屬仍不能在查詢失敗時放行', async () => {
  const f = scenario();
  f.ctx.activity = null;
  f.ctx.LIVE[f.key] = { sid: MINE, acct: 'T' };
  await f.recordLive([]);
  assert.equal(f.ctx.LIVE[f.key].sid, MINE);
  assert.equal(f.ctx.LIVE[f.key].sleep, undefined);
  assert.equal(await f.trialTarget(f.key), null);
  await assert.rejects(f.trialResume(f.key, 'T', '', {}), /試用版/);
  assert.deepEqual(f.events, []);
});

// 只使用記憶體裡的檔案和程序，不啟動伺服器。
function serverFunction(name) {
  return part('async function ' + name + '(', '\n}') + '\n}';
}
unit('strict 只容許不存在的目錄或登記檔，權限錯誤和損壞的 JSON 仍拒絕', async () => {
  const fsp = {};
  const sessions = runInNewContext([
    part('function trialMissing(', '\n}') + '\n}',
    serverFunction('claudeSessionFiles'), 'claudeSessionFiles',
  ].join('\n'), {
    TRIAL: true, TRIAL_NO: '禁止', ACCTS: { T: { cfg: '/fake' } },
    path, fsp, listLimit: () => fn => fn(),
  });
  const fail = code => async () => { throw Object.assign(Error(code), { code }); };
  for (const method of ['readdir', 'readFile']) {
    fsp.readdir = async () => ['a.json'];
    fsp[method] = fail('ENOENT');
    assert.equal((await sessions(false, ['T'], true)).length, 0);
    fsp[method] = fail('EACCES');
    await assert.rejects(sessions(false, ['T'], true), /EACCES/);
  }
  fsp.readFile = async () => '{';
  await assert.rejects(sessions(false, ['T'], true), /JSON/);
});
unit('killManaged 比對啟動紀錄、窗格 PID、開始時間與完整指令，正式模式沿用原紀錄', async () => {
  const identity = '$1|123|mine|%1', t = { sock: 'mine', pane: '%1' };
  let pid = 21, start = 'Fri Dec 18 12:34:56 2026', cmd = 'node a.js';
  const sent = [], sessions = {};
  const ctx = {
    TRIAL: true, SOCKET: 'mine', TRIAL_NO: '禁止', trialTargets: new WeakMap(),
    crypto, CENV: {}, ownSession: async () => identity,
    managedSessions: () => sessions, saveManaged() {},
    run: async () => ({ stdout: [pid, start, cmd].join(' ') }),
    tm: async (_, args) => args[0] === 'display-message' ? { stdout: String(pid) } : sent.push(args),
  };
  const api = runInNewContext([serverFunction('trialProcess'), serverFunction('killManaged'),
    '({ trialProcess, killManaged })'].join('\n'), ctx);
  sessions.$1 = identity;
  await api.killManaged(t);
  sessions.$1 = { identity, ...await api.trialProcess(pid) };
  pid++; await api.killManaged(t); pid--;
  cmd = 'node b.js'; await api.killManaged(t); cmd = 'node a.js';
  start = start.replace('56', '57'); await api.killManaged(t);
  assert.equal(sent.length, 0);
  start = start.replace('57', '56');
  assert.equal(await api.killManaged(t), true);
  ctx.TRIAL = false;
  sessions.$1 = identity;
  assert.equal(await api.killManaged(t), true);
  assert.equal(sent.length, 2);
});
unit('self 可查詢，但外部對話不能改名、移動、收起或送回桌面', async () => {
  const self = runInNewContext(serverFunction('selfEdit') + '\nselfEdit', {
    TRIAL: true, TRIAL_NO: '禁止', sessionId: /^[0-9a-f-]{36}$/, acctOfCfg: () => 'T',
    trialTarget: async () => null, webTitles: () => ({ ['T:' + OTHER]: '原標題' }),
    webSecs: () => ({ assign: {} }),
  });
  assert.equal((await self({ op: 'get', sid: OTHER })).title, '原標題');
  for (const op of ['title', 'section', 'close', 'todesk'])
    await assert.rejects(self({ op, sid: OTHER, value: '改名' }), /禁止/);
});

unit('各操作在查不到歸屬時先回 403，不能進入實際操作', async () => {
  for (const route of ['resume', 'rename', 'wake', 'close', 'unqueue', 'reload', 'handoff',
    'cmd', 'tty/in', 'tty/size', 'send', 'key', 'switch', 'spawn']) {
    const start = source.indexOf("if (u.pathname === '/api/" + route + "'");
    assert.ok(start > 0, route);
    const block = source.slice(start, source.indexOf('\n    }', start) + 6);
    const ctx = {
      u: { pathname: '/api/' + route }, req: { method: 'POST' }, res: {},
      TRIAL: true, TRIAL_NO: '禁止', SOCKET: 'mine', directLocal: () => true,
      body: async () => ({ key: 'T:' + OTHER, text: 'test', id: 'hold', to: 'desktop' }),
      trialTarget: async () => null,
      findSession: async (_, verify) => { assert.equal(verify, true); return null; },
      send: (_, status) => status,
    };
    assert.equal(await runInNewContext('(async () => {\n' + block + '\n})()', ctx), 403, route);
  }
});
