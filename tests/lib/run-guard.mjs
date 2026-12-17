// 整套測試的看門：①同時只跑一組（鎖檔）②跑完列出還活著的測試程序，有就算失敗，並強制收掉。
// tests/index.js 第一個載入它（要比其他測試先登記「結束時」的檢查，才會在強制收之前先檢查）。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BRIDGE = path.dirname(TESTS);
// hosts 供既有測試記錄名稱，不能當成程序歸屬證明。
export const OWN = globalThis.__bridgeTestOwn ||= { hosts: new Set(), profiles: new Set(), guarded: false };

const LOCK = path.join(os.tmpdir(), 'bridgecli-tests.lock');
// 測試曾把這台拖到正式伺服器卡住：測試程序一律降到最低優先，之後開的伺服器、假 CLI、Chrome 都跟著低優先
try { os.setPriority(0, 19); } catch { }
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// 拿鎖：別人在跑就說一聲退出；鎖檔的 pid 已經死了就接手
export function takeLock() {
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, dir: BRIDGE, at: new Date().toISOString() }), { flag: 'wx' }); return true; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    let o = {}; try { o = JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { }
    if (o.pid && o.pid !== process.pid && alive(o.pid)) {
      console.error(`另一組測試在跑（pid ${o.pid}，${o.dir || ''}，${o.at || ''} 開始），等它跑完再跑。`);
      return false;
    }
    try { fs.unlinkSync(LOCK); } catch { } // 舊鎖的程序已經不在：接手
  }
  return false;
}
function dropLock() {
  try { const o = JSON.parse(fs.readFileSync(LOCK, 'utf8')); if (o.pid === process.pid) fs.unlinkSync(LOCK); } catch { }
}

export const PROD_PORT = 3100;
export function listeners(r) {
  if (r.error || r.signal) throw new Error('3100 監聽查詢失敗');
  if (r.status === 1 && r.stdout === '') return new Set(); // lsof 無符合項目
  if (r.status !== 0 || !/^\d+(?:\n\d+)*\n?$/.test(r.stdout)) throw new Error('3100 監聽結果不完整');
  return new Set(r.stdout.trim().split('\n').map(Number));
}
function snapshot() {
  const opts = { encoding: 'utf8', timeout: 20000, maxBuffer: 32e6, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } };
  const rows = new Map();
  const ps = spawnSync('/bin/ps', ['-Aww', '-o', 'pid=,ppid=,state=,lstart=,command='], opts);
  if (ps.status !== 0 || ps.stderr || !ps.stdout) throw new Error('程序清單查詢失敗');
  for (const line of ps.stdout.trimEnd().split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.*)$/);
    if (!m || rows.has(+m[1])) throw new Error('程序清單格式錯誤');
    if (m[3].startsWith('Z')) continue;
    rows.set(+m[1], { pid: +m[1], ppid: +m[2], start: m[4], cmd: m[5] });
  }
  if (!rows.has(process.pid) || !rows.has(1)) throw new Error('程序清單不完整');
  const ask = () => spawnSync('/usr/sbin/lsof', ['-w', '-nP', '-iTCP:3100', '-sTCP:LISTEN', '-t'], opts);
  let found = ask();
  if (found.error || found.signal) found = ask(); // 電腦忙時偶爾逾時，再問一次；還是不行才停手
  const prod = listeners(found);
  return { rows, prod };
}
const same = (a, b) => a && b && a.start === b.start && a.cmd === b.cmd && a.pid === b.pid;
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function tree(rows, seeds) {
  const kids = new Map(), result = new Set();
  for (const p of rows.values()) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  // 已登記的子孫也可能在 seeds 裡，從父節點走才能在收尾時先關子程序。
  const roots = new Set(seeds);
  const todo = [...roots].filter(pid => !roots.has(rows.get(pid)?.ppid));
  while (todo.length) {
    const id = todo.pop();
    if (result.has(id)) continue;
    result.add(id);
    todo.push(...kids.get(id) || []);
  }
  return result;
}

// scope 是一次啟動專用的物件。只有登記時確認過的根、及從它追到的同一程序能跨掃描保留。
export function makeGuard(read, signal, wait = pause) {
  const known = new Map(), protectedRows = new Map();
  let failed;
  function observe() {
    if (failed) throw failed;
    const { rows, prod } = read();
    for (const pid of prod) if (!rows.has(pid)) throw new Error('監聽程序不在清單內');
    for (const [pid, p] of protectedRows) {
      if (!rows.has(pid)) protectedRows.delete(pid);
      else if (p.start !== rows.get(pid).start) throw new Error('受保護程序身分改變');
    }
    const blocked = tree(rows, [...prod, ...protectedRows.keys()]);
    for (const pid of blocked) protectedRows.set(pid, rows.get(pid));
    return { rows, blocked };
  }
  function register(scope, pid, verify, child) {
    try {
      const { rows } = observe();
      const p = rows.get(pid);
      if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw new Error('無效 PID');
      // 完整快照裡已經沒有該程序（含殭屍），不可把稍後重用此 PID 的程序算進來。
      if (!p || child?.exitCode != null || child?.signalCode != null) {
        known.delete(pid);
        return null;
      }
      if (!p.start || !p.cmd || !verify(p))
        throw new Error('無法核對登記程序 ' + pid);
      const prev = known.get(pid);
      if (prev && (!same(prev, p) || prev.scope !== scope)) throw new Error('重複登記身分不符 ' + pid);
      const entry = { ...p, scope };
      known.set(pid, entry);
      // 先保留登記當下已經存在的子孫，父程序提前退出也能核對。
      for (const id of tree(rows, [pid])) {
        if (!known.has(id)) known.set(id, { ...rows.get(id), scope, child: true });
      }
      child?.once('exit', () => { if (known.get(pid) === entry) known.delete(pid); });
      return entry;
    } catch (e) { failed = e; throw e; }
  }
  function scan(scope) {
    const out = { ok: false, own: [], prod: [], others: [] };
    try {
      const { rows, blocked } = observe();
      const seeds = [];
      for (const [pid, p] of known) {
        if (!rows.has(pid)) { known.delete(pid); continue; }
        // 子孫剛 fork 還沒 exec 時被拍到，命令列之後會變；PID 和開始時間都一樣就是同一支，更新命令列。自己登記的根照舊要完全一樣
        if (p.child && rows.get(pid).start === p.start) p.cmd = rows.get(pid).cmd;
        // 程序正在結束時，ps 讀不到參數，只剩「(tmux)」這種括號名；PID 和開始時間都一樣就還是同一支
        const now = rows.get(pid);
        if (now.start === p.start && /^\(.*\)$/.test(now.cmd)) { if (process.env.GUARD_LOG) console.error('正在結束', pid, now.cmd); now.cmd = p.cmd; }
        if (!same(rows.get(pid), p)) throw new Error('程序身分改變 ' + pid);
        if (!scope || scope === p.scope) seeds.push(pid);
      }
      const mine = tree(rows, seeds);
      for (const pid of mine) {
        const p = rows.get(pid);
        if (pid <= 1 || pid === process.pid || !p.start || !p.cmd || (p.ppid > 1 && p.ppid !== process.pid && !rows.has(p.ppid))) throw new Error('程序樹不明');
        if (!known.has(pid)) known.set(pid, { ...p, scope: known.get(p.ppid).scope, child: true });
        (blocked.has(pid) ? out.prod : out.own).push(p);
      }
      for (const p of rows.values()) if (!mine.has(p.pid) && p.pid !== process.pid &&
        (p.cmd.includes(path.join(BRIDGE, 'server.mjs')) || p.cmd.includes(path.join(BRIDGE, 'server.mjs')) ||
         p.cmd.includes(path.join(TESTS, 'fake') + path.sep))) out.others.push(p);
      out.ok = true;
    } catch (e) { failed = e; out.error = e.message; out.own = []; }
    return out;
  }
  function checked(scope) {
    const s = scan(scope);
    if (!s.ok) throw new Error(s.error);
    if (s.prod.length) {
      failed = new Error('拒絕收尾，涉及 3100 或其子孫 ' + s.prod.map(p => p.pid));
      throw failed;
    }
    return s;
  }
  function close(scope, sig = 'SIGKILL', first = checked(scope)) {
    // 逐支重查，不發群組訊號，也不依 socket 名稱關整台。
    for (const p of [...first.own].reverse()) {
      const now = checked(scope).own.find(q => q.pid === p.pid);
      if (!now) continue;
      if (!same(now, p)) throw new Error('送訊號前身分改變 ' + p.pid);
      try { signal(p.pid, sig); }
      catch (e) { if (e.code !== 'ESRCH') { failed = e; throw e; } }
    }
  }
  function finish(log) {
    let left = checked();
    if (left.own.length) { wait(1500); left = checked(); }
    for (const p of left.others) log('不是這輪測試開的，不動它', p.pid, p.cmd.slice(0, 160));
    if (!left.own.length) { log('✔ 收尾檢查：殘留 0'); return true; }
    log('✖ 測試程序沒關', left.own.map(p => p.pid));
    close(undefined, 'SIGKILL', left);
    return false;
  }
  return { register, scan, close, finish, active: () => known.size > 0 };
}
const guardState = makeGuard(snapshot, (pid, sig) => process.kill(pid, sig));
export const scan = guardState.scan;
export function leftovers() {
  const s = scan();
  if (!s.ok || s.prod.length) throw new Error(s.error || '涉及 3100');
  return s.own;
}
export function own(scope, child, mark) {
  // instance / cdp 仍使用 own(pid, mark)，路徑可能含空格。
  if (typeof scope === 'number') {
    mark = child;
    child = scope;
    scope = OWN;
  }
  const handle = typeof child === 'number' ? null : child;
  try {
    return guardState.register(scope, handle ? handle.pid : child, p => p.ppid === process.pid &&
      (!mark || (' ' + p.cmd + ' ').includes(' ' + mark + ' ') || p.cmd === handle?.spawnargs?.join(' ')), handle);
  } catch (e) {
    report(e);
    handle?.unref?.();
    for (const stream of handle?.stdio || []) stream?.unref?.();
    throw e;
  }
}
const sockets = new Map();
let cleanupError;
export function registerSocket(scope, bin, host, env) {
  const socket = path.resolve(env.TMUX_TMPDIR || '/tmp', 'tmux-' + process.getuid(), host);
  sockets.set(scope, () => {
    const st = fs.lstatSync(socket, { throwIfNoEntry: false });
    if (!st) return;
    if (!st.isSocket() || st.uid !== process.getuid()) throw new Error('測試 socket 身分不符');
    // 只接受專用 socket 回報的伺服器，不從命令列找同名用戶端。
    const query = (...args) => execFileSync(bin, ['-S', socket, ...args], { env, encoding: 'utf8', timeout: 3000 }).trim();
    let pid;
    try { pid = Number(query('display-message', '-p', '#{pid}')); }
    catch (e) {
      if (e.status === 1 && /no server running on|Connection refused|No such file or directory/.test(String(e.stderr))) return;
      throw e;
    }
    if (!env.BRIDGE_TEST_OWNER || query('show-environment', '-g', 'BRIDGE_TEST_OWNER') !== 'BRIDGE_TEST_OWNER=' + env.BRIDGE_TEST_OWNER ||
        Number(query('display-message', '-p', '#{pid}')) !== pid) throw new Error('無法核對測試 tmux ' + host);
    guardState.register(scope, pid, p => /^(?:\S*\/)?tmux(?:[: ]|$)/.test(p.cmd));
  });
}
export function rememberSocket(scope) {
  try { sockets.get(scope)?.(); }
  catch (e) { report(e); throw e; }
}
function report(e) {
  cleanupError ||= e;
  console.error('✖ 收尾未完成', e.message);
  process.exitCode ||= 1;
}
export function closeOwned(scope, sig) {
  try {
    if (cleanupError) throw cleanupError;
    if (!scope) throw new Error('缺少登記範圍');
    sockets.get(scope)?.();
    guardState.close(scope, sig || (sockets.has(scope) ? 'SIGTERM' : 'SIGKILL'));
    sockets.delete(scope);
  } catch (e) { report(e); throw e; }
}
process.on('exit', code => {
  try {
    if (cleanupError) throw cleanupError;
    for (const discover of sockets.values()) discover();
    if (OWN.guarded) {
      if (!guardState.finish(console.log) && !code) process.exitCode = 1;
    } else if (guardState.active()) guardState.close();
  } catch (e) { report(e); }
  finally { if (OWN.guarded) dropLock(); }
});
export function guard({ timeoutMs = 25 * 60 * 1000 } = {}) {
  if (OWN.guarded) return; OWN.guarded = true;
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGALRM', 142]]) process.on(sig, () => process.exit(code));
  setTimeout(() => { console.error('整套測試逾時'); process.exit(1); }, timeoutMs).unref();
}
