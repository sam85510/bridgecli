// 整套測試的看門：①同時只跑一組（鎖檔）②跑完列出還活著的測試程序，有就算失敗，並強制收掉。
// tests/index.js 第一個載入它（要比其他測試先登記「結束時」的檢查，才會在強制收之前先檢查）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BRIDGE = path.dirname(TESTS);
// 測試這輪自己開的東西：instance.mjs 記 tmux 名字和伺服器 pid，cdp.mjs 記 Chrome 的暫存資料夾和 pid
export const OWN = globalThis.__bridgeTestOwn ||= { hosts: new Set(), profiles: new Set(), pids: new Map(), guarded: false };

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

// 找還活著的測試程序。只收「這輪自己登記的」，不再用「命令列含 server.mjs 完整路徑」就當殘留
// （正式主機若用完整路徑啟動、或別人用同一份程式開著，舊做法會把它 SIGKILL）。
// 算這輪的：① instance.mjs／cdp.mjs 開的程序（own() 登記 pid＋命令列特徵，收之前再比一次特徵，防 pid 被重用）
//          ② 這輪的測試 tmux（-L 名字在 OWN.hosts）、這輪 Chrome 的暫存資料夾（OWN.profiles）
//          ③ 以上程序、還有測試程序自己底下開出來的子孫（例：測試 tmux 裡的假 CLI）
// 看起來像（命令列含這份程式的 server.mjs、假 CLI 資料夾）但不是這輪的：只列出來，不殺、不算失敗。
// 正在聽正式 port 3100 的程序一律不碰（就算被誤算成這輪的也不殺）。
OWN.pids ||= new Map();
export function own(pid, mark = '') { if (Number(pid) > 0) OWN.pids.set(Number(pid), String(mark || '')); }
export const PROD_PORT = 3100;
function prodPids() {
  try { return new Set(execFileSync('/usr/sbin/lsof', ['-nP', `-iTCP:${PROD_PORT}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 5000 }).split('\n').map(Number).filter(Boolean)); }
  catch { return new Set(); }
}
export function leftovers() { return scan().own; }
export function scan() {
  let rows = [];
  // 不設 UTF-8，ps 會把中文路徑印成 M- 亂碼，比對不到
  try { rows = execFileSync('/bin/ps', ['-Ao', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 5000, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }).split('\n'); } catch { return { own: [], others: [], prod: [] }; }
  const me = process.pid, procs = new Map(), kids = new Map();
  for (const r of rows) {
    const m = r.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/); if (!m) continue;
    const pid = Number(m[1]), ppid = Number(m[2]), cmd = m[3];
    if (ppid === process.pid && /^\/bin\/ps -Ao /.test(cmd)) continue; // 這次查清單的 ps 自己
    procs.set(pid, { pid, ppid, cmd });
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const roots = new Set();
  for (const [pid, mark] of OWN.pids) { const p = procs.get(pid); if (p && (!mark || p.cmd.includes(mark))) roots.add(pid); }
  for (const p of procs.values()) {
    if ([...OWN.profiles].some(x => p.cmd.includes('--user-data-dir=' + x))) roots.add(p.pid);
    if (/\btmux\b/.test(p.cmd) && [...OWN.hosts].some(h => new RegExp(`-L ${h}(\\s|$)`).test(p.cmd))) roots.add(p.pid);
  }
  const mine = new Set(), st = [...roots, me];
  while (st.length) { const p = st.pop(); if (mine.has(p)) continue; mine.add(p); for (const c of kids.get(p) || []) st.push(c); }
  mine.delete(me);
  const looks = cmd => cmd.includes(path.join(BRIDGE, 'server.mjs')) || cmd.includes(path.join(TESTS, 'fake') + path.sep);
  const prod = prodPids(), out = { own: [], others: [], prod: [] };
  for (const p of procs.values()) {
    if (p.pid === me) continue;
    const row = { pid: p.pid, cmd: p.cmd.slice(0, 160) };
    if (mine.has(p.pid)) (prod.has(p.pid) ? out.prod : out.own).push(row);
    else if (looks(p.cmd)) out.others.push(row);
  }
  return out;
}
const tmux = () => ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find(p => fs.existsSync(p)) || 'tmux';
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// 結束時（正常跑完、失敗、逾時、被訊號砍）：先檢查、有殘留就列出來算失敗，再全部強制收
// 這個檔一定比 instance.mjs、cdp.mjs 先跑完（它們 import 它），所以這裡登記的檢查排在它們的強制收之前；呼叫 guard() 才會啟用
process.on('exit', code => {
    if (!OWN.guarded) return;
    let left = scan();
    if (left.own.length) { pause(1500); left = scan(); } // 剛送出關閉訊號、還在收的，等一下再看
    if (left.others.length) {
      console.log(`ℹ 收尾檢查：有 ${left.others.length} 個看起來像 BridgeCLI 的程序不是這輪測試開的，不動它：`);
      for (const l of left.others) console.log(`  ${l.pid}  ${l.cmd}`);
    }
    if (left.prod.length) {
      console.error(`✖ 收尾檢查：正在聽正式 ${PROD_PORT} 的程序被算進這輪測試，絕不關它，請查登記哪裡錯了：`);
      for (const l of left.prod) console.error(`  ${l.pid}  ${l.cmd}`);
      if (!code) process.exitCode = 1;
    }
    if (left.own.length) {
      console.error(`\n✖ 收尾檢查：測試跑完還有 ${left.own.length} 個程序沒關，算失敗（下面會強制關掉）：`);
      for (const l of left.own) console.error(`  ${l.pid}  ${l.cmd}`);
      for (const l of left.own) { try { process.kill(l.pid, 'SIGKILL'); } catch { } }
      for (const h of OWN.hosts) { try { execFileSync(tmux(), ['-L', h, 'kill-server'], { stdio: 'ignore', timeout: 3000 }); } catch { } }
      if (!code) process.exitCode = 1;
    } else console.log('✔ 收尾檢查：測試開的伺服器、假 CLI、Chrome、tmux 都關了（殘留 0）');
    dropLock();
});
export function guard({ timeoutMs = 25 * 60 * 1000 } = {}) {
  if (OWN.guarded) return; OWN.guarded = true;
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGALRM', 142]]) process.on(sig, () => process.exit(code));
  // 整套逾時：強制結束（上面的收尾照樣跑）
  setTimeout(() => { console.error(`\n✖ 整套測試超過 ${Math.round(timeoutMs / 60000)} 分鐘，強制結束`); process.exit(1); }, timeoutMs).unref();
}
