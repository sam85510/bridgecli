// 問題回報模組 lib/bugreport.mjs：全部用假 log、假指令，不碰正式 3100、tmux、launchd
// 查：collect 產出檔案齊、疑似原因判斷、Watchdog 同原因 30 分鐘只存一次、只留 50 份（只刪自己建的）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collect, deliver, diagnose, Watchdog, makeEnv, prune, stamp, etimeSec } from '../lib/bugreport.mjs';

let T;
before(() => { T = fs.mkdtempSync(path.join(os.tmpdir(), 'bugreport-test-')); });
after(() => { fs.rmSync(T, { recursive: true, force: true }); });

const APP = '/Applications/BridgeCLI.app/Contents/MacOS/BridgeCLI';
// 假指令：照情境回不同輸出
function fakeExec(sc = {}) {
  const calls = [];
  const fn = async (file, args) => {
    calls.push([file, ...args]);
    const b = path.basename(file);
    if (b === 'lsof') return '4242\n';
    if (b === 'ps' && args[0] === '-axo') return '  1 0 /sbin/launchd\n 5151 1 /opt/homebrew/bin/tmux -L bridgehost new -d\n 6161 1 /opt/homebrew/bin/tmux -L bridgeweb new -d\n';
    if (b === 'ps') return `   ${sc.etime ?? '30:46'}\n`;
    if (b === 'python3') { const p = sc.respPath ?? APP; return `4242 2794 ${p}\n5151 2794 ${p}\n`; }
    if (b === 'sysctl') return `vm.swapusage: total = 1000.00M  used = ${sc.swapUsed ?? 300}.00M  free = 1.00M  (encrypted)\n`;
    if (b === 'memory_pressure') return 'System-wide memory free percentage: 40%\n';
    if (b === 'tmux') {
      const sock = args[1];
      const n = sock === 'bridgehost' ? (sc.hostSessions ?? 2) : 1;
      if (!n) { const e = new Error('no server running on /tmp/tmux-501/bridgehost'); e.stderr = e.message; throw e; }
      return Array.from({ length: n }, (_, i) => `s${i}: 1 windows (created Wed Dec 16 13:0${i}:00 2026)`).join('\n') + '\n';
    }
    throw new Error('沒想到的指令 ' + file);
  };
  fn.calls = calls;
  return fn;
}

function fakeRoot(name, { restarts = 0, lines = 600 } = {}) {
  const root = path.join(T, name);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const L = [];
  for (let i = 0; i < lines; i++) L.push(`推播 A:x idle ${i}`);
  for (let i = 0; i < restarts; i++) L.push('交接 在 http://127.0.0.1:3100');
  fs.writeFileSync(path.join(root, 'bridge.log'), L.join('\n') + '\n');
  const now = new Date();
  const ts = d => { const p = n => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`; };
  const H = [];
  for (let i = 0; i < 100; i++) H.push(`${ts(new Date(now - 3 * 3600e3))} [1] 舊行 ${i}`);
  H.push(`${ts(new Date(now - 60e3))} [2794] 小幫手開始 port 3100 socket bridgeweb`);
  fs.writeFileSync(path.join(root, 'host.log'), H.join('\n') + '\n');
  fs.writeFileSync(path.join(root, 'data', 'live-sessions.json'), JSON.stringify({ 'A:1': {}, 'B:2': {} }));
  return root;
}
const opts = (root, sc = {}, extra = {}) => ({
  root, hostLog: path.join(root, 'host.log'), exec: fakeExec(sc),
  fetchList: async () => sc.list ?? { ok: true, status: 200, ms: 800 }, ...extra,
});

test('collect：檔案齊、summary 10 行內、沒問題時說沒抓到', async () => {
  const root = fakeRoot('ok');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const r = await collect({ note: '手機一直跳橘色警告', screenshotPng: png, source: 'web' }, opts(root));
  for (const f of ['note.txt', 'screenshot.png', 'bridge.log.txt', 'host.log.txt', 'tmux.txt', 'live-sessions.json', 'memory.txt', 'facts.json', 'summary.md', '.bugreport'])
    assert.ok(fs.existsSync(path.join(r.dir, f)), '少了 ' + f);
  assert.match(path.basename(r.dir), /^\d{8}-\d{6}-web$/);
  assert.deepEqual(fs.readFileSync(path.join(r.dir, 'screenshot.png')), png);
  assert.ok(r.summary.trim().split('\n').length <= 10, 'summary 超過 10 行');
  assert.match(r.summary, /使用者說：手機一直跳橘色警告/);
  assert.match(r.summary, /規則沒抓到明顯原因/);
  assert.match(r.summary, /bridgehost 2 個/);
  assert.match(r.summary, /小幫手 30 分鐘內開了 1 次/);
  // bridge.log 沒時間戳 → 最後 400 行
  const bl = fs.readFileSync(path.join(r.dir, 'bridge.log.txt'), 'utf8').trim().split('\n');
  assert.equal(bl.length, 401); assert.match(bl[0], /沒時間戳，取最後 400 行/);
  // host.log 最後 80 行
  assert.equal(fs.readFileSync(path.join(r.dir, 'host.log.txt'), 'utf8').trim().split('\n').length, 80);
});

test('collect：只准 GET、沒有改狀態的指令（kill、kickstart、tmux kill）', async () => {
  const root = fakeRoot('cmds');
  const o = opts(root);
  await collect({ source: 'mac' }, o);
  for (const c of o.exec.calls) {
    const s = c.join(' ');
    assert.doesNotMatch(s, /\bkill\b|kickstart|launchctl|kill-server|kill-session|new-session/, s);
    if (path.basename(c[0]) === 'tmux') assert.equal(c.at(-1), 'ls');
  }
  // 沒截圖就不寫 screenshot.png
  const dirs = fs.readdirSync(path.join(root, 'data', 'bug-reports')).filter(n => n.endsWith('-mac'));
  assert.ok(!fs.existsSync(path.join(root, 'data', 'bug-reports', dirs[0], 'screenshot.png')));
});

test('疑似原因：負責程式、swap、重開、慢、對話全斷', async () => {
  const root = fakeRoot('bad', { restarts: 3 });
  const r = await collect({ source: 'auto', reason: 'owner' }, opts(root, {
    respPath: '/opt/homebrew/Cellar/tmux/3.8/bin/tmux', swapUsed: 960, etime: '05:00', hostSessions: 0, list: { ok: true, status: 200, ms: 10800 },
  }));
  const s = r.summary;
  assert.match(s, /小幫手被重開/);
  assert.match(s, /swap 用了 96%/);
  assert.match(s, /30 分鐘內重開至少 1 次/);
  assert.doesNotMatch(s, /有人在換版/); // 舊的 3 次「交接」不知道是不是 30 分鐘內，不能算
  assert.match(s, /伺服器慢：對話清單要 10\.8 秒/);
  assert.match(s, /對話全斷/);
  assert.match(s, /伺服器 tmux（不對）/);
  // 邊界：swap 85% 不算、重開 1 次不算、5 秒整不算
  assert.deepEqual(diagnose({ owners: { server: { path: APP }, cli: { path: APP } }, memory: { swapPct: 85 }, restarts: { n: 1 }, list: { ok: true, ms: 5000 }, hostCount: 3 }), []);
  // 系統壓力正常時 swap 96% 也不算；壓力警告/嚴重才算
  assert.deepEqual(diagnose({ memory: { swapPct: 96, pressure: 1 }, hostCount: 3 }), []);
  assert.match(diagnose({ memory: { swapPct: 50, pressure: 2 }, hostCount: 3 })[0], /偏緊/);
  assert.match(diagnose({ memory: { swapPct: 50, pressure: 4 }, hostCount: 3 })[0], /快滿/);
  // 查不到負責程式（path null）不當成不對
  assert.deepEqual(diagnose({ owners: { server: { path: null }, cli: null }, hostCount: 1 }), []);
  assert.match(diagnose({ list: { ok: false, status: 0, error: '逾時' }, hostCount: 1 })[0], /連不到/);
});

test('重開次數：有 Watchdog 的檔案大小記錄就從 30 分鐘前的位置精準數', async () => {
  const root = fakeRoot('exact', { restarts: 5 });
  const env = makeEnv(opts(root));
  fs.mkdirSync(env.reports, { recursive: true });
  const size = fs.statSync(env.bridgeLog).size;
  fs.appendFileSync(env.bridgeLog, '交接 在 http://127.0.0.1:3100\nfoo\n');
  fs.writeFileSync(path.join(env.reports, '.logsize.jsonl'), JSON.stringify({ t: Date.now() - 40 * 60e3, size }) + '\n');
  let r = await collect({ source: 'web' }, { env });
  assert.equal(r.facts.restarts.n, 1); assert.equal(r.facts.restarts.exact, true);
  fs.appendFileSync(env.bridgeLog, '交接 在 http://127.0.0.1:3100\n');
  r = await collect({ source: 'web' }, { env });
  assert.equal(r.facts.restarts.n, 2); assert.match(r.summary, /有人在換版：30 分鐘內伺服器重開 2 次/);
});

test('沒有大小記錄時：伺服器開超過 30 分鐘＝0 次；etime 各種寫法', async () => {
  const r = await collect({ source: 'web' }, opts(fakeRoot('uptime', { restarts: 9 }), { etime: '1-02:03:04' }));
  assert.equal(r.facts.restarts.n, 0); assert.equal(r.facts.restarts.exact, true);
  assert.equal(etimeSec('30:46'), 1846); assert.equal(etimeSec('01:00:00'), 3600); assert.equal(etimeSec('1-00:00:01'), 86401); assert.equal(etimeSec(''), null);
});

test('Watchdog：同原因 30 分鐘只存一次、慢要連 2 次、換原因照存', async () => {
  const root = fakeRoot('wd');
  let t = Date.parse('2026-12-16T05:00:00Z');
  const sc = { respPath: '/opt/homebrew/bin/node', hostSessions: 2, list: { ok: true, ms: 100 } };
  const got = [];
  const wd = new Watchdog({ ...opts(root, sc), now: () => t, fetchList: async () => sc.list, collect: async a => { got.push(a); return { dir: 'x', summary: '' }; } });
  assert.deepEqual(await wd.tick(), ['owner']);
  t += 15e3; assert.deepEqual(await wd.tick(), []);              // 同原因去重
  t += 29 * 60e3; assert.deepEqual(await wd.tick(), []);         // 還沒滿 30 分
  t += 61e3; assert.deepEqual(await wd.tick(), ['owner']);       // 滿 30 分再存一次
  sc.respPath = APP; sc.list = { ok: false, ms: 0 };
  t += 15e3; assert.deepEqual(await wd.tick(), []);              // 慢第 1 次不算
  t += 15e3; assert.deepEqual(await wd.tick(), ['slow']);        // 連 2 次
  sc.list = { ok: true, ms: 9000 };
  t += 15e3; assert.deepEqual(await wd.tick(), []);              // 還慢，但去重
  sc.list = { ok: true, ms: 100 }; sc.hostSessions = 0;
  t += 15e3; assert.deepEqual(await wd.tick(), ['nohost']);
  assert.equal(got.length, 4);
  assert.ok(got.every(a => a.source === 'auto'));
  assert.match(got[0].note, /負責程式不是 BridgeCLI/);
  // 去重記在檔案：新的 Watchdog（伺服器重開）也不會馬上再存
  const wd2 = new Watchdog({ ...opts(root, sc), now: () => t, fetchList: async () => sc.list, collect: async a => { got.push(a); } });
  assert.deepEqual(await wd2.tick(), []);
  // 有記檔案大小（之後算重開次數用）
  assert.ok(fs.readFileSync(path.join(root, 'data', 'bug-reports', '.logsize.jsonl'), 'utf8').trim().split('\n').length >= 1);
});

test('只留最近 50 份，只刪自己建的', async () => {
  const root = fakeRoot('keep');
  const env = makeEnv(opts(root));
  fs.mkdirSync(env.reports, { recursive: true });
  const base = Date.parse('2026-12-01T00:00:00Z');
  for (let i = 0; i < 55; i++) {
    const d = path.join(env.reports, `${stamp(new Date(base + i * 60e3))}-auto`);
    fs.mkdirSync(d); fs.writeFileSync(path.join(d, '.bugreport'), '');
  }
  const foreign = path.join(env.reports, '20000101-000000-web'); fs.mkdirSync(foreign);       // 名字像但沒記號
  const other = path.join(env.reports, '別人的資料夾'); fs.mkdirSync(other);
  fs.writeFileSync(path.join(env.reports, 'inbox.jsonl'), '');
  const r = await collect({ source: 'web' }, { env });                                        // 第 56 份
  const left = fs.readdirSync(env.reports).filter(n => fs.existsSync(path.join(env.reports, n, '.bugreport')));
  assert.equal(left.length, 50);
  assert.ok(fs.existsSync(r.dir), '新的那份不能被刪');
  assert.ok(!fs.existsSync(path.join(env.reports, `${stamp(new Date(base))}-auto`)), '最舊的要刪');
  assert.ok(fs.existsSync(foreign) && fs.existsSync(other) && fs.existsSync(path.join(env.reports, 'inbox.jsonl')), '不是自己建的不能刪');
  assert.deepEqual(await prune(env), []);
});

test('deliver：寫 inbox.jsonl 一行', async () => {
  const root = fakeRoot('inbox');
  const env = makeEnv(opts(root));
  await deliver('/x/1', '摘要一', { env });
  await deliver('/x/2', '摘要二\n第二行', { env });
  const rows = fs.readFileSync(path.join(env.reports, 'inbox.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.equal(rows[1].dir, '/x/2'); assert.equal(rows[1].summary, '摘要二\n第二行');
});
