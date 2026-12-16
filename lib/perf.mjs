// 電腦效能（1 記憶體壓力、3 每個 AI 對話吃多少、5 硬碟、6 伺服器反應時間、7 警報、8 最近 24 小時曲線）
// Gemini B 寫的 試用/perf/perf.mjs 審過搬來，改了這幾處：
//  - 記憶體燈號改看系統自己的「記憶體壓力」（kern.memorystatus_vm_pressure_level：1 正常、2 警告、4 嚴重），跟「活動監視器」同一個數字；
//    原本只看 swap 比例，這台 swap 平常就用 90%（系統會自己長大），會一直亮紅燈。讀不到系統壓力才退回看 swap＋可用比例。
//  - 硬碟已用比例改用「(總量 − 可用) ÷ 總量」：APFS 的 / 是唯讀系統卷，df 印的 Capacity 只算那一卷，剩 30GB 也只顯示 29%。
//  - 硬碟警報改看剩多少：剩不到 20GB 或 5% → 紅；剩不到 50GB 或 10% → 黃（黃的只在面板顯示，不跳警報）。
//  - 外部指令一律寫完整路徑、LC_ALL=C（數字小數點不會被語系改成逗號），5 秒逾時，失敗只回 null 不丟錯。
//  - ping 只准 GET。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EXEC_TIMEOUT_MS = 5000;
export const DEFAULT_DISKS = ['/'];
const HOUR_MS = 3600_000;
const BIN = { sysctl: '/usr/sbin/sysctl', memory_pressure: '/usr/bin/memory_pressure', vm_stat: '/usr/bin/vm_stat', ps: '/bin/ps', df: '/bin/df' };

const round1 = n => Math.round(n * 10) / 10;
const round2 = n => Math.round(n * 100) / 100;

function runCmd(cmd, args = [], timeout = EXEC_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(BIN[cmd] || cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout) => err ? reject(err) : resolve(String(stdout)));
  });
}

function sizeToGB(value, unit = 'B') {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  switch (String(unit).toUpperCase()) {
    case 'T': return num * 1024;
    case 'G': return num;
    case 'M': return num / 1024;
    case 'K': return num / (1024 * 1024);
    default: return num / (1024 ** 3);
  }
}

// 燈號：有系統壓力就照它（1 綠、2 黃、4 紅）；沒有才看 swap 比例＋可用比例
export function calcMemLevel({ pressure = null, freePct, swapUsedGB = 0, swapTotalGB = 0 }) {
  if (pressure === 4) return 'red';
  if (pressure === 2) return 'yellow';
  if (pressure === 1) return 'green';
  const swapPct = swapTotalGB > 0 ? (swapUsedGB / swapTotalGB) * 100 : 0;
  if (swapPct > 80 || freePct < 10) return 'red';
  if (swapPct > 50 || freePct < 20) return 'yellow';
  return 'green';
}

export function parseMemoryPressure(output) {
  if (!output) return null;
  const freeMatch = output.match(/System-wide memory free percentage:\s*(\d+)%/i);
  if (!freeMatch) return null;
  return { freePct: Number(freeMatch[1]) };
}

export function parseVmStat(output) {
  if (!output) return null;
  const pageMatch = output.match(/page size of\s+(\d+)\s+bytes/i);
  const pageSize = pageMatch ? Number(pageMatch[1]) : 16384;
  const grab = label => { const m = output.match(new RegExp(`${label}:\\s*(\\d+)`, 'i')); return m ? Number(m[1]) : 0; };
  const usedBytes = (grab('Pages active') + grab('Pages wired down') + grab('Pages occupied by compressor')) * pageSize;
  return { pageSize, usedBytes };
}

export function parseSysctlMem(output) {
  if (!output) return null;
  const memMatch = output.match(/hw\.memsize:\s*(\d+)/);
  if (!memMatch) return null;
  const totalBytes = Number(memMatch[1]);
  const swapMatch = output.match(/vm\.swapusage:\s*total\s*=\s*([\d.]+)([KMGTB]?)\s+used\s*=\s*([\d.]+)([KMGTB]?)/i);
  const pr = output.match(/kern\.memorystatus_vm_pressure_level:\s*(\d+)/);
  return {
    totalBytes,
    totalGB: round2(totalBytes / 1024 ** 3),
    swapTotalGB: swapMatch ? round2(sizeToGB(swapMatch[1], swapMatch[2])) : 0,
    swapUsedGB: swapMatch ? round2(sizeToGB(swapMatch[3], swapMatch[4])) : 0,
    pressure: pr ? Number(pr[1]) : null,
  };
}

async function getMemory() {
  try {
    const [sysctlRes, mpRes] = await Promise.allSettled([
      runCmd('sysctl', ['hw.memsize', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level']),
      runCmd('memory_pressure', ['-Q']),
    ]);
    if (sysctlRes.status !== 'fulfilled') return null;
    const sysMem = parseSysctlMem(sysctlRes.value);
    if (!sysMem || !sysMem.totalBytes) return null;
    let freePct = null, usedGB = null;
    if (mpRes.status === 'fulfilled') {
      const mp = parseMemoryPressure(mpRes.value);
      if (mp) { freePct = mp.freePct; usedGB = round2(sysMem.totalGB * (1 - freePct / 100)); }
    }
    if (freePct === null) {
      const vm = parseVmStat(await runCmd('vm_stat'));
      if (!vm) return null;
      usedGB = round2(vm.usedBytes / 1024 ** 3);
      freePct = Math.max(0, Math.min(100, Math.round((1 - vm.usedBytes / sysMem.totalBytes) * 100)));
    }
    return {
      level: calcMemLevel({ pressure: sysMem.pressure, freePct, swapUsedGB: sysMem.swapUsedGB, swapTotalGB: sysMem.swapTotalGB }),
      pressure: sysMem.pressure, freePct, usedGB, totalGB: sysMem.totalGB, swapUsedGB: sysMem.swapUsedGB, swapTotalGB: sysMem.swapTotalGB,
    };
  } catch { return null; }
}

export function parsePsOutput(output) {
  if (!output) return [];
  const procs = [];
  for (const line of output.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)/);
    if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), rssKB: Number(m[3]), cpu: Number(m[4]) });
  }
  return procs;
}

// 每個對話：從它的 CLI 程序往下把所有子孫程序（MCP、跑的指令…）的記憶體、CPU 加起來；同一個程序不算兩次
export function aggregateSessionProcesses(sessions, procs) {
  if (!Array.isArray(sessions) || sessions.length === 0) return [];
  const procMap = new Map(), childrenMap = new Map();
  for (const p of procs) {
    procMap.set(p.pid, p);
    if (!childrenMap.has(p.ppid)) childrenMap.set(p.ppid, []);
    childrenMap.get(p.ppid).push(p.pid);
  }
  const results = sessions.map(s => {
    const rootPid = Number(s?.pid);
    const base = { ...s }; delete base.pid;
    if (!Number.isInteger(rootPid) || rootPid <= 0 || !procMap.has(rootPid)) return { ...base, rssMB: 0, cpu: 0, procs: 0 };
    let rssKB = 0, cpu = 0, n = 0;
    const visited = new Set([rootPid]), queue = [rootPid];
    while (queue.length) {
      const pid = queue.shift(), proc = procMap.get(pid);
      if (proc) { rssKB += proc.rssKB; cpu += proc.cpu; n++; }
      for (const c of childrenMap.get(pid) || []) if (!visited.has(c)) { visited.add(c); queue.push(c); }
    }
    return { ...base, rssMB: round2(rssKB / 1024), cpu: round1(cpu), procs: n };
  });
  results.sort((a, b) => b.rssMB - a.rssMB || b.cpu - a.cpu);
  return results;
}

async function getSessions(sessions) {
  if (!Array.isArray(sessions) || sessions.length === 0) return [];
  try { return aggregateSessionProcesses(sessions, parsePsOutput(await runCmd('ps', ['-axo', 'pid=,ppid=,rss=,pcpu=']))); }
  catch { return null; }
}

export function parseDfOutput(output, targetPath) {
  if (!output) return null;
  const lines = output.trim().split('\n');
  if (lines.length < 2) return null;
  const m = lines.slice(1).join(' ').match(/(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%/);
  if (!m) return null;
  const totalKB = Number(m[1]), availKB = Number(m[3]);
  if (!totalKB) return null;
  return {
    path: targetPath,
    freeGB: round2(availKB / (1024 * 1024)),
    totalGB: round2(totalKB / (1024 * 1024)),
    usedPct: Math.round((totalKB - availKB) / totalKB * 100), // APFS：總量扣掉可用（同一個容器裡別卷用掉的也算）
  };
}

export function diskLevel(d) {
  if (!d) return null;
  const freePct = d.totalGB ? d.freeGB / d.totalGB * 100 : 100;
  if (d.freeGB < 20 || freePct < 5) return 'red';
  if (d.freeGB < 50 || freePct < 10) return 'yellow';
  return 'green';
}

async function getDisks(diskPaths = DEFAULT_DISKS) {
  if (!Array.isArray(diskPaths) || diskPaths.length === 0) return [];
  try {
    const existing = (await Promise.all(diskPaths.map(async p => { try { await fs.promises.access(p); return p; } catch { return null; } }))).filter(Boolean);
    if (!existing.length) return [];
    const settled = await Promise.allSettled(existing.map(async p => parseDfOutput(await runCmd('df', ['-k', p]), p)));
    const results = settled.filter(r => r.status === 'fulfilled' && r.value).map(r => ({ ...r.value, level: diskLevel(r.value) }));
    if (!results.length && settled.some(r => r.status !== 'fulfilled')) return null;
    return results;
  } catch { return null; }
}

async function pingServer(pingUrl, timeoutMs = EXEC_TIMEOUT_MS) {
  if (!pingUrl) return null;
  const t0 = performance.now();
  try {
    const res = await fetch(pingUrl, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) }); // 只准 GET
    await res.body?.cancel().catch(() => {});
    return { ms: Math.round(performance.now() - t0), ok: res.ok };
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError' || err?.cause?.name === 'TimeoutError';
    return isTimeout ? { ms: Math.max(ms, timeoutMs), ok: false, timeout: true } : { ms, ok: false };
  }
}

// opts：sessions [{key,title,pid,...}]（不給就不跑 ps）、disks、pingUrl（不給就不測）
export async function snapshot(opts = {}) {
  const [mem, sessions, disks, server] = await Promise.all([
    getMemory(),
    getSessions(opts.sessions),
    getDisks(opts.disks ?? DEFAULT_DISKS),
    pingServer(opts.pingUrl, opts.serverTimeoutMs ?? EXEC_TIMEOUT_MS),
  ]);
  return { mem, sessions, disks, server };
}

export class History {
  constructor(filePath, opts = {}) {
    if (!filePath) throw new Error('History 需要提供 jsonl 檔案路徑');
    this.filePath = filePath;
    this.retentionHours = opts.retentionHours ?? 24;
    this.intervalMs = opts.intervalMs ?? 60_000;
    this.pruneIntervalMs = opts.pruneIntervalMs ?? HOUR_MS;
    this.now = opts.now ?? (() => Date.now());
    this._recordTimer = null; this._pruneTimer = null;
    this.lastAt = 0;
    try { this.prune(); } catch { }
    const last = this._readAll().at(-1); if (last) this.lastAt = last.t;
  }

  static toEntry(snap, nowMs = Date.now()) {
    return {
      t: nowMs,
      memLevel: snap?.mem?.level ?? null,
      pressure: snap?.mem?.pressure ?? null,
      freePct: snap?.mem?.freePct ?? null,
      swapUsedGB: snap?.mem?.swapUsedGB ?? null,
      serverMs: snap?.server?.ms ?? null,
      listMs: snap?.server?.listMs ?? null,
    };
  }

  append(entryOrSnap) {
    const nowMs = this.now();
    const isSnap = entryOrSnap && typeof entryOrSnap === 'object' && ('mem' in entryOrSnap || 'server' in entryOrSnap || 'disks' in entryOrSnap);
    const entry = isSnap ? History.toEntry(entryOrSnap, nowMs) : { ...entryOrSnap, t: typeof entryOrSnap?.t === 'number' ? entryOrSnap.t : nowMs };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    this.lastAt = entry.t;
    return entry;
  }

  // 距離上一筆超過 minGapMs 才記（打開面板時順手記，不會一秒記好幾筆）
  maybeAppend(snap, minGapMs = 55_000) {
    if (this.now() - this.lastAt < minGapMs) return null;
    return this.append(snap);
  }

  _readAll() {
    if (!fs.existsSync(this.filePath)) return [];
    const entries = [];
    for (const line of fs.readFileSync(this.filePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const p = JSON.parse(line); if (p && typeof p.t === 'number') entries.push(p); } catch { } // 壞掉的一行跳過
    }
    return entries;
  }

  prune(nowMs = this.now()) {
    if (!fs.existsSync(this.filePath)) return 0;
    const cutoff = nowMs - this.retentionHours * HOUR_MS;
    const entries = this._readAll(), kept = entries.filter(e => e.t >= cutoff);
    if (kept.length !== entries.length) fs.writeFileSync(this.filePath, kept.length ? `${kept.map(e => JSON.stringify(e)).join('\n')}\n` : '', 'utf8');
    return entries.length - kept.length;
  }

  recent(hours = 24) {
    const cutoff = this.now() - hours * HOUR_MS;
    return this._readAll().filter(e => e.t >= cutoff).sort((a, b) => a.t - b.t);
  }

  // fn：回一份 snapshot（由呼叫的人決定測什麼）
  start(fn) {
    this.stop();
    const collect = async () => { try { this.append(await fn()); } catch { } };
    this._recordTimer = setInterval(collect, this.intervalMs); this._recordTimer.unref?.();
    this._pruneTimer = setInterval(() => { try { this.prune(); } catch { } }, this.pruneIntervalMs); this._pruneTimer.unref?.();
    return this;
  }

  stop() {
    clearInterval(this._recordTimer); clearInterval(this._pruneTimer);
    this._recordTimer = null; this._pruneTimer = null;
  }
}

const DISK_NAME = p => p === '/' ? '內建硬碟' : path.basename(p);
// 只回資料，不推播
export function alerts(snap) {
  if (!snap || typeof snap !== 'object') return [];
  const list = [];
  if (snap.mem?.level === 'red') list.push({ type: 'mem', level: 'red', message: '記憶體快滿了，電腦會變慢' });
  if (snap.server) {
    if (snap.server.timeout || (typeof snap.server.ms === 'number' && snap.server.ms > 5000)) list.push({ type: 'server', level: 'red', message: '伺服器反應很慢' });
    else if (snap.server.ok === false) list.push({ type: 'server', level: 'red', message: '伺服器連不到' });
    else if (typeof snap.server.listMs === 'number' && snap.server.listMs > 8000) list.push({ type: 'server', level: 'yellow', message: `對話清單要 ${Math.round(snap.server.listMs / 1000)} 秒才出來` });
  }
  if (Array.isArray(snap.disks)) for (const d of snap.disks) {
    const lv = diskLevel(d);
    if (lv === 'red') list.push({ type: 'disk', level: 'red', path: d.path, usedPct: d.usedPct, message: `${DISK_NAME(d.path)}只剩 ${Math.round(d.freeGB)}GB` });
  }
  return list;
}
