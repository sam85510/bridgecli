// 問題回報
// collect()：按一下「回報問題」或自動偵測到怪事時，把當下狀況收成一包，存 data/bug-reports/<時間>-<來源>/
// Watchdog：每 15 秒看一次（負責程式不對、/api/list 連不到或太慢、bridgehost 沒對話），有事自動存一包，不推播
// deliver()：先只寫 data/bug-reports/inbox.jsonl 一行，之後再決定怎麼通知工程視窗
// 只用 Node 內建；所有外部指令、時間、/api/list 都可以從 opts 換掉（測試用）。只讀、只 GET，不重開、不 kill 任何東西。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const KEEP = 50;
const DIR_RE = /^\d{8}-\d{6}-(web|mac|auto)(-\d+)?$/;
const MARK = '.bugreport'; // 自己建的資料夾才有，刪舊的時只認這個
const REASON_TEXT = {
  owner: '負責程式不是 BridgeCLI（小幫手被重開過）',
  slow: '伺服器連不到或太慢',
  nohost: '對話全斷（bridgehost 裡 0 個對話）',
  manual: '手動回報',
};

const pad = n => String(n).padStart(2, '0');
export const stamp = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

const tmuxBin = () => ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find(p => fs.existsSync(p)) || 'tmux';

// 負責程式：python3 ctypes 叫 responsibility_get_pid_responsible_for_pid，再用 proc_pidpath 拿路徑
const RESP_PY = `import ctypes,sys
L=ctypes.CDLL(None)
f=L.responsibility_get_pid_responsible_for_pid;f.restype=ctypes.c_int;f.argtypes=[ctypes.c_int]
for a in sys.argv[1:]:
  r=f(int(a));b=ctypes.create_string_buffer(4096)
  n=L.proc_pidpath(r,b,4096)
  print(a,r,b.value.decode('utf-8','replace') if n>0 else '')`;

function defaultExec(file, args, { timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer: 8 << 20, encoding: 'utf8', env: { ...process.env, LC_ALL: 'en_US.UTF-8' } },
      (err, stdout, stderr) => err && !stdout ? reject(Object.assign(err, { stderr })) : resolve(String(stdout || '')));
  });
}

// 只准 GET
function defaultFetchList({ port = 3100, timeout = 20000 } = {}) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const req = http.request({ host: '127.0.0.1', port, path: '/api/list', method: 'GET', headers: { 'x-local': '1' }, timeout }, res => {
      let n = 0; res.on('data', c => { n += c.length; });
      res.on('end', () => resolve({ ok: res.statusCode === 200, status: res.statusCode, ms: Date.now() - t0, bytes: n }));
    });
    req.on('timeout', () => { req.destroy(new Error('逾時')); });
    req.on('error', e => resolve({ ok: false, status: 0, ms: Date.now() - t0, error: e.message }));
    req.end();
  });
}

export function makeEnv(opts = {}) {
  const root = opts.root || ROOT;
  const data = opts.dataDir || path.join(root, 'data');
  return {
    root,
    data,
    reports: opts.reportsDir || path.join(data, 'bug-reports'),
    bridgeLog: opts.bridgeLog || path.join(root, 'bridge.log'),
    hostLog: opts.hostLog || path.join(os.homedir(), 'Library/Logs/BridgeCLI/host.log'),
    liveSessions: opts.liveSessions || path.join(data, 'live-sessions.json'),
    port: opts.port || 3100,
    sockets: opts.sockets || ['bridgehost', 'bridgeweb'],
    exec: opts.exec || defaultExec,
    fetchList: opts.fetchList || (() => defaultFetchList({ port: opts.port || 3100, timeout: opts.listTimeout || 20000 })),
    now: opts.now || (() => Date.now()),
    tmux: opts.tmux || tmuxBin(),
    keep: opts.keep || KEEP,
  };
}

const safe = async (fn, dflt = null) => { try { return await fn(); } catch { return dflt; } };

async function tail(file, lines) {
  const st = await fsp.stat(file);
  // 讀最後 2MB 就夠
  const size = st.size, len = Math.min(size, 2 << 20);
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(len); await fh.read(buf, 0, len, size - len);
    const all = buf.toString('utf8').split('\n');
    if (all.at(-1) === '') all.pop();
    return { text: all.slice(-lines).join('\n') + '\n', mtime: st.mtimeMs, size };
  } finally { await fh.close(); }
}

// bridge.log 最近 5 分鐘：大部分行沒時間戳，有時間戳的行少；最後一個時間戳比 5 分鐘前早，就整段取最後 400 行
async function bridgeRecent(env) {
  const t = await tail(env.bridgeLog, 4000);
  const lines = t.text.split('\n'); if (lines.at(-1) === '') lines.pop();
  const cut = env.now() - 5 * 60e3;
  let from = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/);
    if (m && Date.parse(m[1]) >= cut) { from = i; break; }
  }
  const picked = from >= 0 ? lines.slice(from) : lines.slice(-400);
  return { text: picked.join('\n') + '\n', how: from >= 0 ? '依時間戳取最近 5 分鐘' : '沒時間戳，取最後 400 行', mtime: t.mtime, size: t.size, lines: picked };
}

// 3100 重開次數：bridge.log 每次重開會寫「交接 在 http」，但沒時間。
// Watchdog 每 15 秒記一次檔案大小（.logsize.jsonl），就知道 30 分鐘前檔案寫到哪；從那個位置之後數。
// 沒有記錄（Watchdog 沒在跑）就看伺服器這次開了多久。
async function restartsIn30(env, uptimeSec) {
  const cut = env.now() - 30 * 60e3;
  const samples = await safe(async () => (await fsp.readFile(path.join(env.reports, '.logsize.jsonl'), 'utf8'))
    .split('\n').filter(Boolean).map(l => JSON.parse(l)), []);
  const old = samples.filter(s => s.t <= cut).at(-1);
  if (old) {
    const st = await fsp.stat(env.bridgeLog);
    const from = old.size <= st.size ? old.size : 0; // 檔案被清過就從頭數
    const fh = await fsp.open(env.bridgeLog, 'r');
    try {
      const len = Math.min(st.size - from, 16 << 20), buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, st.size - len);
      return { n: (buf.toString('utf8').match(/交接 在 http/g) || []).length, exact: true };
    } finally { await fh.close(); }
  }
  // 沒記錄：看這次伺服器開了多久。開超過 30 分鐘＝這 30 分鐘沒重開；不到 30 分鐘＝至少 1 次（更早的不知道）
  if (uptimeSec != null) return uptimeSec >= 30 * 60 ? { n: 0, exact: true } : { n: 1, exact: false, atLeast: true };
  return { n: null, exact: false };
}
// ps etime：[[dd-]hh:]mm:ss → 秒
export function etimeSec(s) {
  const m = String(s || '').trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3]) * 60 + (+m[4])) : null;
}

async function tmuxList(env, sock) {
  try { return (await env.exec(env.tmux, ['-L', sock, 'ls'], { timeout: 4000 })).trim(); }
  catch (e) { return /no server running|error connecting|No such file/i.test(String(e.stderr || e.message)) ? '' : `（讀不到：${(e.stderr || e.message || '').trim()}）`; }
}
const countSessions = s => s && !s.startsWith('（') ? s.split('\n').filter(l => /:\s*\d+ windows?/.test(l)).length : 0;

async function listenerPid(env) {
  const s = await safe(() => env.exec('/usr/sbin/lsof', ['-tiTCP:' + env.port, '-sTCP:LISTEN'], { timeout: 4000 }), '');
  return Number(String(s).trim().split('\n')[0]) || null;
}
async function tmuxServerPid(env, sock) {
  const s = await safe(() => env.exec('/bin/ps', ['-axo', 'pid=,ppid=,command='], { timeout: 4000 }), '');
  for (const line of String(s).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m && m[2] === '1' && /tmux/.test(m[3]) && new RegExp(`-L ${sock}(\\s|$)`).test(m[3])) return Number(m[1]);
  }
  return null;
}
// 回 { server:{pid,resp,path}, cli:{...} }；查不到的欄位是 null
export async function owners(env) {
  const [sp, tp] = await Promise.all([listenerPid(env), tmuxServerPid(env, env.sockets[0])]);
  const pids = [sp, tp].filter(Boolean);
  const out = { server: sp ? { pid: sp, resp: null, path: null } : null, cli: tp ? { pid: tp, resp: null, path: null } : null };
  if (!pids.length) return out;
  const s = await safe(() => env.exec('/usr/bin/python3', ['-c', RESP_PY, ...pids.map(String)], { timeout: 6000 }), '');
  for (const line of String(s).split('\n')) {
    const m = line.match(/^(\d+)\s+(-?\d+)\s*(.*)$/); if (!m) continue;
    for (const k of ['server', 'cli']) if (out[k] && out[k].pid === Number(m[1])) { out[k].resp = Number(m[2]); out[k].path = m[3] || null; }
  }
  return out;
}
// 有查到路徑、而且路徑裡沒有 BridgeCLI ＝ 不對
export const ownerBad = o => ['server', 'cli'].filter(k => o?.[k]?.path && !/BridgeCLI/.test(o[k].path));

async function memory(env) {
  const swap = await safe(() => env.exec('/usr/sbin/sysctl', ['vm.swapusage', 'kern.memorystatus_vm_pressure_level'], { timeout: 4000 }), '');
  const press = await safe(() => env.exec('/usr/bin/memory_pressure', ['-Q'], { timeout: 6000 }), '');
  const m = String(swap).match(/total = ([\d.]+)M\s+used = ([\d.]+)M/);
  const f = String(press).match(/free percentage:\s*(\d+)%/);
  const lv = String(swap).match(/kern\.memorystatus_vm_pressure_level:\s*(\d+)/);
  return {
    swapRaw: String(swap).trim(), pressureRaw: String(press).trim(),
    swapPct: m && Number(m[1]) > 0 ? Math.round(Number(m[2]) / Number(m[1]) * 100) : null,
    swapUsedMB: m ? Math.round(Number(m[2])) : null, swapTotalMB: m ? Math.round(Number(m[1])) : null,
    freePct: f ? Number(f[1]) : null,
    pressure: lv ? Number(lv[1]) : null, // 系統記憶體壓力：1 正常、2 警告、4 嚴重（跟活動監視器同一個）
  };
}

async function hostLogFacts(env, text) {
  const cut = env.now() - 30 * 60e3;
  let helperStarts = 0, ownerWarn = 0;
  for (const l of text.split('\n')) {
    const m = l.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) ([+-]\d{4})/); if (!m) continue;
    const t = Date.parse(`${m[1].replace(' ', 'T')}${m[2].slice(0, 3)}:${m[2].slice(3)}`);
    if (!(t >= cut)) continue;
    if (l.includes('小幫手開始')) helperStarts++;
    if (l.includes('權限沒有算在 BridgeCLI 頭上')) ownerWarn++;
  }
  return { helperStarts, ownerWarn };
}

// 規則判斷疑似原因
export function diagnose(f) {
  const out = [];
  const bad = ownerBad(f.owners);
  if (bad.length) out.push(`小幫手被重開：${bad.map(k => k === 'server' ? '伺服器' : 'CLI 主機').join('、')}的負責程式不是 BridgeCLI，App 會跳「權限沒有算在 BridgeCLI 頭上」`);
  // 這台 swap 平常就 90% 上下，只看 swap 每份都會寫記憶體快滿：有系統壓力就看壓力，讀不到才退回看 swap
  const mp = f.memory?.pressure;
  if (mp === 4 || mp === 2) out.push(`記憶體${mp === 4 ? '快滿（系統壓力嚴重）' : '偏緊（系統壓力警告）'}：swap 用了 ${f.memory.swapPct ?? '?'}%，電腦會變慢、對話可能被擠掉`);
  else if (mp == null && f.memory?.swapPct != null && f.memory.swapPct > 85) out.push(`記憶體快滿：swap 用了 ${f.memory.swapPct}%，電腦會變慢、對話可能被擠掉`);
  if (f.restarts?.n >= 2) out.push(`有人在換版：30 分鐘內伺服器重開 ${f.restarts.n} 次`);
  if (f.list && (!f.list.ok || f.list.ms > 5000)) out.push(f.list.ok ? `伺服器慢：對話清單要 ${(f.list.ms / 1000).toFixed(1)} 秒才回` : `伺服器連不到：對話清單沒回（${f.list.error || f.list.status}）`);
  if (f.hostCount === 0) out.push('對話全斷：bridgehost 裡 0 個對話');
  return out;
}

export function summarize(f) {
  const L = [];
  const when = new Date(f.at);
  L.push(`# 問題回報 ${when.toLocaleString('zh-TW', { hour12: false })}（${{ web: '手機網頁', mac: 'Mac App', auto: '自動偵測' }[f.source] || f.source}${f.reason ? '：' + f.reason.split('+').map(r => REASON_TEXT[r] || r).join('、') : ''}）`);
  if (f.note) L.push(`使用者說：${f.note.replace(/\s+/g, ' ').slice(0, 120)}`);
  const why = diagnose(f);
  L.push(`疑似原因：${why.length ? why.join('；') : '規則沒抓到明顯原因，要看紀錄'}`);
  L.push(`伺服器：${f.list ? (f.list.ok ? `對話清單 ${(f.list.ms / 1000).toFixed(1)} 秒回` : `連不到（${f.list.error || f.list.status}）`) : '沒測'}；30 分鐘內重開${f.restarts?.atLeast ? '至少 ' : ' '}${f.restarts?.n ?? '?'} 次${f.serverSince ? `；這次開著 ${f.serverSince}` : ''}`);
  const ow = k => !f.owners?.[k] ? '沒在跑' : f.owners[k].path ? (/BridgeCLI/.test(f.owners[k].path) ? 'BridgeCLI（對）' : `${path.basename(f.owners[k].path)}（不對）`) : '查不到';
  L.push(`負責程式：伺服器 ${ow('server')}、CLI 主機 ${ow('cli')}；小幫手 30 分鐘內開了 ${f.host?.helperStarts ?? '?'} 次`);
  L.push(`對話：bridgehost ${f.hostCount} 個、bridgeweb ${f.webCount} 個；live 紀錄 ${f.liveCount ?? '?'} 筆`);
  const m = f.memory || {};
  L.push(`記憶體：swap ${m.swapPct != null ? `${m.swapPct}%（${m.swapUsedMB}/${m.swapTotalMB}MB）` : '讀不到'}、可用 ${m.freePct != null ? m.freePct + '%' : '讀不到'}`);
  L.push(`截圖：${f.hasShot ? '有' : '沒有'}；bridge.log ${f.bridgeHow || '讀不到'}`);
  return L.slice(0, 10).join('\n') + '\n';
}

async function uniqueDir(base) {
  let d = base;
  for (let i = 2; fs.existsSync(d); i++) d = `${base}-${i}`;
  await fsp.mkdir(d, { recursive: true });
  return d;
}

// 留最近 keep 份；只刪 bug-reports 裡、名字對、而且有 .bugreport 記號的資料夾
export async function prune(env) {
  const names = await safe(() => fsp.readdir(env.reports), []);
  const mine = names.filter(n => DIR_RE.test(n) && fs.existsSync(path.join(env.reports, n, MARK))).sort();
  const drop = mine.slice(0, Math.max(0, mine.length - env.keep));
  for (const n of drop) await fsp.rm(path.join(env.reports, n), { recursive: true, force: true });
  return drop;
}

export async function collect({ note = '', screenshotPng = null, source = 'web', reason = '' } = {}, opts = {}) {
  const env = opts.env || makeEnv(opts);
  source = ['web', 'mac', 'auto'].includes(source) ? source : 'web';
  const at = env.now();
  await fsp.mkdir(env.reports, { recursive: true });
  const dir = await uniqueDir(path.join(env.reports, `${stamp(new Date(at))}-${source}`));
  await fsp.writeFile(path.join(dir, MARK), '');
  const w = (n, s) => fsp.writeFile(path.join(dir, n), s);

  const [br, host, hostTmux, webTmux, live, mem, list, own, since] = await Promise.all([
    safe(() => bridgeRecent(env)),
    safe(() => tail(env.hostLog, 80)),
    tmuxList(env, env.sockets[0]),
    tmuxList(env, env.sockets[1]),
    safe(() => fsp.readFile(env.liveSessions, 'utf8')),
    memory(env),
    safe(() => env.fetchList(), { ok: false, status: 0, ms: 0, error: '測不到' }),
    safe(() => owners(env), { server: null, cli: null }),
    safe(async () => { const p = await listenerPid(env); return p ? String(await env.exec('/bin/ps', ['-o', 'etime=', '-p', String(p)], { timeout: 4000 })).trim() : ''; }, ''),
  ]);
  const restarts = await safe(() => restartsIn30(env, etimeSec(since)), { n: null, exact: false });
  let liveCount = null; if (live) { try { liveCount = Object.keys(JSON.parse(live)).length; } catch { } }

  const f = {
    at, source, reason, note: String(note || ''), hasShot: !!(screenshotPng && screenshotPng.length),
    list, owners: own, memory: mem, restarts, serverSince: since,
    hostCount: countSessions(hostTmux), webCount: countSessions(webTmux), liveCount,
    host: host ? await hostLogFacts(env, host.text) : null,
    bridgeHow: br ? `${br.how}（檔案最後寫入 ${new Date(br.mtime).toLocaleString('zh-TW', { hour12: false })}）` : '',
  };

  await Promise.all([
    w('note.txt', f.note + '\n'),
    f.hasShot ? w('screenshot.png', screenshotPng) : null,
    w('bridge.log.txt', br ? `# ${f.bridgeHow}\n${br.text}` : '（讀不到 bridge.log）\n'),
    w('host.log.txt', host ? host.text : '（讀不到 host.log）\n'),
    w('tmux.txt', `## bridgehost\n${hostTmux || '（沒有對話／伺服器沒開）'}\n\n## bridgeweb\n${webTmux || '（沒有／伺服器沒開）'}\n`),
    live != null ? w('live-sessions.json', live) : null,
    w('memory.txt', `${mem.swapRaw}\n\n${mem.pressureRaw}\n`),
    w('facts.json', JSON.stringify(f, null, 1)),
  ]);
  const summary = summarize(f);
  await w('summary.md', summary);
  await prune(env);
  return { dir, summary, facts: f };
}

// 送給工程視窗：先只寫 inbox.jsonl 一行
export async function deliver(dir, summary, opts = {}) {
  const env = opts.env || makeEnv(opts);
  await fsp.mkdir(env.reports, { recursive: true });
  const row = { at: new Date(env.now()).toISOString(), dir, summary };
  await fsp.appendFile(path.join(env.reports, 'inbox.jsonl'), JSON.stringify(row) + '\n');
  return row;
}

// 自動偵測：不推播、不跳通知，只存一包
export class Watchdog {
  constructor(opts = {}) {
    this.env = makeEnv(opts);
    this.interval = opts.interval || 15e3;
    this.dedupMs = opts.dedupMs || 30 * 60e3;
    this.slowMs = opts.slowMs || 8000;
    this.collect = opts.collect || ((a) => collect(a, { env: this.env }));
    this.onReport = opts.onReport || (() => {});
    this.last = {}; // 原因 → 上次存的時間
    this.slowStreak = 0;
    this.busy = false;
    this.timer = null;
    this.state = path.join(this.env.reports, '.watchdog.json');
    try { this.last = JSON.parse(fs.readFileSync(this.state, 'utf8')).last || {}; } catch { }
  }
  start() { if (!this.timer) { this.timer = setInterval(() => this.tick().catch(() => {}), this.interval); this.timer.unref?.(); } return this; }
  stop() { clearInterval(this.timer); this.timer = null; }

  async sampleLog() {
    const env = this.env, f = path.join(env.reports, '.logsize.jsonl');
    const st = await safe(() => fsp.stat(env.bridgeLog)); if (!st) return;
    await fsp.mkdir(env.reports, { recursive: true });
    const now = env.now();
    let rows = await safe(async () => (await fsp.readFile(f, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l)), []);
    rows.push({ t: now, size: st.size });
    rows = rows.filter(r => r.t >= now - 60 * 60e3);
    await fsp.writeFile(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  }

  // 回這次觸發的原因（測試用）
  async tick() {
    if (this.busy) return [];
    this.busy = true;
    try {
      const env = this.env;
      await safe(() => this.sampleLog());
      const [own, list, hostTmux] = await Promise.all([
        safe(() => owners(env), null),
        safe(() => env.fetchList(), { ok: false, ms: 0 }),
        tmuxList(env, env.sockets[0]),
      ]);
      const hits = [];
      if (own && ownerBad(own).length) hits.push('owner');
      this.slowStreak = (!list.ok || list.ms > this.slowMs) ? this.slowStreak + 1 : 0;
      if (this.slowStreak >= 2) hits.push('slow');
      if (!hostTmux.startsWith('（') && countSessions(hostTmux) === 0) hits.push('nohost');
      const now = env.now(), fired = [];
      for (const r of hits) {
        if (this.last[r] && now - this.last[r] < this.dedupMs) continue;
        this.last[r] = now; fired.push(r);
      }
      if (fired.length) {
        await safe(() => fsp.writeFile(this.state, JSON.stringify({ last: this.last })));
        const res = await this.collect({ source: 'auto', reason: fired.join('+'), note: `自動偵測：${fired.map(r => REASON_TEXT[r]).join('、')}` });
        if (res) this.onReport(res);
      }
      return fired;
    } finally { this.busy = false; }
  }
}
