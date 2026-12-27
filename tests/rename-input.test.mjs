// 標題疊字：代打 /rename 沒送出去時，下次又接著貼 →「名字/rename 名字」；背景派工的名字打進母對話；使用者打到一半的字被送出去。
// 用假 Claude 輸入框（fake/claude-rename.mjs）＋測試自己的 tmux，不連 AI、不碰正式機。
// BRIDGE_TEST_OLD=1：改跑舊寫法（貼上、等 0.35 秒、按 Enter，不看結果），用來確認這支測試抓得到原本的毛病。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { BRIDGE, FAKE, startInstance, tmuxBin, waitFor } from './lib/instance.mjs';
import { inputBox } from '../lib/input-box.mjs';
import { typeRename } from '../lib/rename-input.mjs';

const OLD = !!process.env.BRIDGE_TEST_OLD, T1 = '2-12 範例網站 重新設計｜小明';
const host = 'bridgetest-rn' + crypto.randomBytes(3).toString('hex'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rename-'));
const tmux = (...a) => execFileSync(tmuxBin(), ['-L', host, '-f', '/dev/null', ...a], { timeout: 5000 }).toString();
const sleep = ms => new Promise(r => setTimeout(r, ms));
after(() => {
  try { tmux('kill-server'); } catch { }
  try { fs.unlinkSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, host)); } catch { }
  fs.rmSync(dir, { recursive: true, force: true });
});
let n = 0;
async function open(env = {}) {
  const name = 's' + ++n, log = path.join(dir, name + '.log'); fs.writeFileSync(log, '');
  const flags = Object.entries({ FAKE_LOG: log, ...env }).flatMap(([k, v]) => ['-e', k + '=' + v]);
  tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '30', ...flags, process.execPath, path.join(FAKE, 'claude-rename.mjs'));
  const read = async () => tmux('capture-pane', '-p', '-e', '-t', name);
  await waitFor(async () => inputBox(await read()), { timeout: 8000, what: '假輸入框' });
  const left = new Map();
  const put = async text => { tmux('set-buffer', '-b', name, text); tmux('paste-buffer', '-p', '-d', '-b', name, '-t', name); };
  const enter = async () => { tmux('send-keys', '-t', name, 'Enter'); };
  const rename = OLD ? async t => { await put('/rename ' + t); await sleep(350); await enter(); await sleep(200); return 'ok'; }
    : (t, io = {}) => typeRename(t, { read, put, enter, sleep, left, id: name, ...io });
  return { rename, read, put, enter, lines: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).line), box: async () => inputBox(await read()).text };
}

test('1 一般情況：送出一次，名字正確；框裡的灰字建議、上面寫到 Esc to cancel 都不影響', async () => {
  const c = await open({ FAKE_HINT: '現在寫測試', FAKE_SAY: '看到 Esc to cancel 就按 Esc' });
  assert.equal(await c.rename(T1), 'ok');
  assert.deepEqual(c.lines(), ['/rename ' + T1]);
});
test('2 Enter 沒被收到：補按 Enter，不再貼一次，名字不會疊', async () => {
  const c = await open({ FAKE_EAT: 2 });
  await c.rename(T1); await c.rename(T1); await c.rename(T1);
  assert.ok(c.lines().length, '有送出去');
  for (const l of c.lines()) assert.equal(l, '/rename ' + T1);
});
test('3 使用者打到一半的字：不送出、不清掉、不加東西', async () => {
  const c = await open({ FAKE_DRAFT: '幫我把這段' });
  const r = await c.rename(T1);
  assert.deepEqual(c.lines(), []);
  assert.equal(await c.box(), '幫我把這段');
  assert.equal(r, 'draft');
});
test('4 貼完到按 Enter 之間使用者又打了字：不按 Enter', { skip: OLD }, async () => {
  const c = await open();
  assert.equal(await c.rename(T1, { put: async t => { await c.put(t); await c.put('等等'); } }), 'left');
  assert.deepEqual(c.lines(), []);
  assert.equal(await c.rename(T1), 'draft');
  assert.deepEqual(c.lines(), []);
});
test('5 上次留在框裡的（Enter 一直沒收到）：下次只補按，換了新名字也不會接在後面', { skip: OLD }, async () => {
  const c = await open({ FAKE_EAT: 5 });
  assert.equal(await c.rename(T1), 'left');
  assert.equal(await c.rename('新的名字｜小華'), 'ok');
  assert.equal(await c.rename('新的名字｜小華'), 'ok');
  assert.deepEqual(c.lines(), ['/rename ' + T1, '/rename 新的名字｜小華']);
});
test('6 看得懂窄視窗：標題夾在框線裡、長名字折行；選單蓋住輸入框就不打', { skip: OLD }, async () => {
  const s = '─ 2-12 範例網站 … ─\n\x1b[39m❯\u00a0/rename 2-12 範例網站\n  重新設計｜小明\n──────────\n  ⏵⏵ bypass permissions on';
  assert.equal(inputBox(s).text.replace(/\s/g, ''), ('/rename ' + T1).replace(/\s/g, ''));
  assert.equal(inputBox('─── x ─\n❯\u00a0\x1b[38;5;2m字\x1b[0m\n─────').text, '字'); // 顏色碼裡的 2 不是灰字
  const io = { read: async () => 'Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel\n', put: () => assert.fail(), enter: () => assert.fail(), sleep: async () => { }, left: new Map(), id: 'x' };
  assert.equal(await typeRename(T1, io), 'blocked');
});

test('認輸入框：真的 Claude 畫面，灰色提示不算打的字，框上面和框下面不混進來', { skip: OLD }, () => {
  const { boxes, texts } = JSON.parse(fs.readFileSync(new URL('./real-boxes.json', import.meta.url), 'utf8')), flat = x => x.replace(/\s/g, '');
  for (const [size, shots] of Object.entries(boxes.claude)) for (const [name, shot] of Object.entries(shots)) {
    const box = inputBox('⏺ 前面的話\n────────\n❯ 舊的一句\n' + shot.screen);
    if (/\[Pasted text/.test(shot.screen)) assert.match(box.text, /^\[Pasted text #\d+ \+\d+ lines\]$/, size + ' ' + name); // 換行多的會收成記號
    else assert.equal(flat(box.text), flat(name === 'empty' ? '' : texts[name]), size + ' ' + name);
    assert.match(box.below, /shortcuts|^\s*$/i, size + ' ' + name);
  }
  for (const g of ['\x1b[38;5;245m', '\x1b[38;2;128;128;128m', '\x1b[90m', '\x1b[2m']) for (const cur of ['', '\x1b[7m接\x1b[27m'])
    assert.equal(inputBox('────────\n❯\u00a0' + cur + g + '著跑測試\x1b[0m\n────────').text, '', JSON.stringify(g + cur));
  assert.equal(inputBox('────────\n❯\u00a0草稿\x1b[38;5;240m 建議\x1b[39m\n────────').text, '草稿');
});

// 整台伺服器：背景派工（claude -p）改名，不能打進母對話；自己的改名照常
const MOM = crypto.randomUUID(), KID = crypto.randomUUID();
for (const old of [false, true]) test(`7 背景派工的名字不打進母對話${old ? '（登記檔沒寫啟動方式的舊版 CLI）' : ''}`, { skip: OLD && old }, async () => {
  const wantFile = path.join(dir, 'want' + old + '.json'); fs.writeFileSync(wantFile, '{}');
  const log = path.join(dir, 'server' + old + '.log'); fs.writeFileSync(log, '');
  const I = await startInstance({ config: ({ dirs }) => ({ claude: { chrome: false, defaultAccountId: 'T', renameWantFile: wantFile, accounts: [{ id: 'T', label: '測試帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: dirs.cfg }] } }) });
  try {
    const flags = Object.entries({ FAKE_LOG: log, FAKE_SESSION_DIR: path.join(I.dirs.cfg, 'sessions'), FAKE_SID: MOM, FAKE_CHILD: '1', FAKE_CHILD_SID: KID, ...(old ? { FAKE_CHILD_OLD: '1' } : {}) }).flatMap(([k, v]) => ['-e', k + '=' + v]);
    I.tmux('new-session', '-d', '-s', 'mom', '-x', '120', '-y', '30', ...flags, process.execPath, path.join(FAKE, 'claude-rename.mjs'));
    await waitFor(() => fs.readdirSync(path.join(I.dirs.cfg, 'sessions')).length === 2, { timeout: 8000, what: '兩個登記檔' });
    // 測試實例不跑每 8 秒的計時器，另開一個小程式載入同一份程式、同一份設定，直接叫 renameTick
    const tick = want => {
      fs.writeFileSync(wantFile, JSON.stringify(want));
      return execFileSync(process.execPath, [path.join(FAKE, 'rename-tick.mjs'), path.resolve(process.env.BRIDGE_TEST_ROOT || BRIDGE)], { env: I.env, cwd: I.dirs.run, timeout: 30000 }).toString();
    };
    const lines = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).line);
    tick({ [KID]: '2-cd 範例甲 重做｜小明' });
    assert.deepEqual(lines(), [], '背景派工的名字被打進母對話');
    tick({ [KID]: '2-cd 範例甲 重做｜小明', [MOM]: '🧸1 範例乙 製作｜小明' });
    assert.deepEqual(lines(), ['/rename 🧸1 範例乙 製作｜小明'], '母對話自己的改名要照常');
    // 網頁上按改名（/api/rename）走同一套
    const api = async (key, name) => { const r = await I.post('/api/rename', { key: 'T:' + key, name }); return [r.status, r.json?.error || '']; };
    assert.deepEqual(await api(MOM, '網頁改的名'), [200, '']);
    assert.equal(lines().at(-1), '/rename 網頁改的名');
    if (!old) { const r = await api(KID, '背景的名'); assert.equal(r[0], 400); assert.match(r[1], /背景工作/); }
    I.tmux('send-keys', '-t', 'mom', '-l', '打到一半');
    await sleep(300);
    const r = await api(MOM, '不該送出'); assert.equal(r[0], 400); assert.match(r[1], /還有沒送出的字/);
    assert.equal(lines().at(-1), '/rename 網頁改的名');
  } finally { await I.stop(); }
});
