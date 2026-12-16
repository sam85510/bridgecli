// 試用版防呆：伺服器跑在試用模式（config "trial": true）時，「接過來」「接續（接回、重開）」「送字」「叫醒」「換家」
// 碰到不是試用版自己 tmux 開的對話一律擋下、回清楚的錯；自己開的照常。正式模式（沒寫 trial）行為不變。
// 只在測試實例測（自己的 tmux、假 claude），不碰正式機（3100 只 GET 看它活著）。
// 補：試用版看得到別的 tmux（additionalSockets 指到另一個測試 tmux，模擬「正式的終端機」）時，
// 背景巡查看到的對話不能因此算成試用版的（不記進接回紀錄、不能接回、不能換家），
// 收起、快捷指令、終端機直接輸入、按鍵、改名、重開也跟送字一樣先查歸屬；重開機後結果一樣。正式模式照樣能動自己看得到的全部對話。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { startInstance, prodCaps, waitFor, FAKE, tmuxBin } from './lib/instance.mjs';
import { OWN } from './lib/run-guard.mjs';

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
  OWN.hosts.add(name); // 收尾檢查：這個 tmux 是這輪開的
  execFileSync(tmuxBin(), ['-L', name, 'new-session', '-d', '-s', 'seen', '-x', '120', '-y', '30', '-c', inst.dirs.ws,
    '-e', `FAKE_CLI_LOG=${logFile}`, '-e', `FAKE_SESSION_DIR=${path.join(inst.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, '-e', `FAKE_NAME=${title}`,
    process.execPath, path.join(FAKE, 'cli.mjs')], { env: inst.env, timeout: 5000 });
}
const killOther = inst => { try { execFileSync(tmuxBin(), ['-L', otherName(inst.host), 'kill-server'], { stdio: 'ignore', timeout: 5000 }); } catch { } try { fs.unlinkSync(path.join(SOCKDIR, otherName(inst.host))); } catch { } };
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

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  const restore = { managerDelayMs: 500, goneMs: 3000, scanEvery: 1, autoWakeAll: false };
  I = await startInstance({ config: ({ host }) => ({ trial: true, restore, ...tmuxConf(host) }) });
  N = await startInstance({ config: ({ host }) => ({ restore, ...tmuxConf(host) }) }); // 正式模式對照
  log = path.join(I.dirs.tmp, 'cli.log');
  transcript(I, OTHER, '正式版的對話');
  transcript(N, OTHER, '正式版的對話');
});
after(async () => {
  for (const x of [I, N]) if (x) killOther(x);
  await I?.stop(); await N?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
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
test('試用模式：重開機後，別的 tmux 的對話一樣不是自己的；自己開過的還是自己的', async () => {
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
