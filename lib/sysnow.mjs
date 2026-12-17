// 手機上直接看電腦現在的數字（CPU、GPU、記憶體、硬碟、外接碟…），不是警示。
// 背景每 10 秒量一次、放記憶體；/api/list 帶最新那份，不另外輪詢、不在請求時才量。
import os from 'node:os';
import { execFile } from 'node:child_process';

const run = (bin, args) => new Promise(r => execFile(bin, args, { timeout: 4000, env: { ...process.env, LC_ALL: 'C' } }, (e, out) => r(e ? '' : String(out))));
const r1 = n => Math.round(n * 10) / 10;

let prev = null;
function cpuPct() {
  const t = os.cpus().reduce((a, c) => { const v = c.times; a.idle += v.idle; a.all += v.user + v.nice + v.sys + v.idle + v.irq; return a; }, { idle: 0, all: 0 });
  const p = prev; prev = t;
  if (!p || t.all <= p.all) return null;
  return Math.round(100 * (1 - (t.idle - p.idle) / (t.all - p.all)));
}

export function parseGpu(out) {
  const m = /"Device Utilization %"=(\d+)/.exec(out || '');
  return m ? Number(m[1]) : null;
}
export function parseBatt(out) {
  const m = /(\d+)%;\s*([^;]+);/.exec(out || '');
  return m ? { pct: Number(m[1]), state: /discharging/i.test(m[2]) ? '用電池' : /charging/i.test(m[2]) && !/not charging/i.test(m[2]) ? '充電中' : '插電' } : null;
}

export function startSysNow({ perf, disks, intervalMs = 10e3 }) {
  const S = { at: 0, data: null };
  cpuPct();
  const tick = async () => {
    try {
      const [snap, gpuOut, battOut] = await Promise.all([
        perf.snapshot({ disks }).catch(() => ({})),
        run('/usr/sbin/ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator']),
        run('/usr/bin/pmset', ['-g', 'batt']),
      ]);
      const [l1, l5] = os.loadavg();
      const m = snap.mem;
      S.data = {
        cpu: { pct: cpuPct(), load1: r1(l1), load5: r1(l5), cores: os.cpus().length },
        gpu: { pct: parseGpu(gpuOut) },
        mem: m ? { usedGB: m.usedGB, totalGB: m.totalGB, level: m.level, swapUsedGB: m.swapUsedGB } : null,
        disks: (snap.disks || []).map(d => ({ path: d.path, freeGB: d.freeGB, totalGB: d.totalGB, usedPct: d.usedPct, level: d.level })),
        batt: parseBatt(battOut),
        upH: Math.round(os.uptime() / 3600),
      };
      S.at = Date.now();
    } catch { }
  };
  tick();
  const t = setInterval(tick, intervalMs); t.unref?.();
  return { get: () => (S.data && Date.now() - S.at < 60e3 ? { at: S.at, ...S.data } : null), stop: () => clearInterval(t) };
}
