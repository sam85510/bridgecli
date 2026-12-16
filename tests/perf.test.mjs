// 電腦效能模組 lib/perf.mjs：全部用假資料，不碰正式 3100
// 查：子孫程序加總、記憶體燈號（看系統壓力）、APFS 硬碟比例、警報、24 小時歷史裁切
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { History, aggregateSessionProcesses, alerts, calcMemLevel, parsePsOutput, parseDfOutput, parseSysctlMem, diskLevel, snapshot } from '../lib/perf.mjs';

let T;
before(() => { T = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-test-')); });
after(() => { fs.rmSync(T, { recursive: true, force: true }); });

test('perf：每個對話把子孫程序的記憶體、CPU 加起來，由大到小；同一個程序不算兩次', () => {
  const procs = parsePsOutput(['  100     1   10240  1.5', '  101   100   20480  2.0', '  102   101   30720  3.5', '  200     1  102400 10.0', '  201   200   51200  5.5', '  999     1   99999 99.0'].join('\n'));
  assert.equal(procs.length, 6);
  const r = aggregateSessionProcesses([{ key: 's1', title: '小', pid: 100 }, { key: 's2', title: '大', pid: 200 }, { key: 's3', title: '關了', pid: 77777 }, { key: 's4', title: '巢狀', pid: 101 }], procs);
  assert.deepEqual(r.map(x => [x.key, x.rssMB, x.cpu, x.procs]), [['s2', 150, 15.5, 2], ['s1', 60, 7, 3], ['s4', 50, 5.5, 2], ['s3', 0, 0, 0]]);
  assert.ok(!('pid' in r[0]), '回給網頁的資料不帶 pid');
});

test('perf：記憶體燈號先看系統壓力（1 綠 2 黃 4 紅），swap 用 90% 但壓力正常＝綠', () => {
  assert.equal(calcMemLevel({ pressure: 1, freePct: 47, swapUsedGB: 12, swapTotalGB: 13 }), 'green');
  assert.equal(calcMemLevel({ pressure: 2, freePct: 47, swapUsedGB: 0, swapTotalGB: 13 }), 'yellow');
  assert.equal(calcMemLevel({ pressure: 4, freePct: 47, swapUsedGB: 0, swapTotalGB: 13 }), 'red');
  // 讀不到系統壓力：退回看 swap＋可用比例
  assert.equal(calcMemLevel({ freePct: 45, swapUsedGB: 1, swapTotalGB: 10 }), 'green');
  assert.equal(calcMemLevel({ freePct: 50, swapUsedGB: 5.1, swapTotalGB: 10 }), 'yellow');
  assert.equal(calcMemLevel({ freePct: 9, swapUsedGB: 0, swapTotalGB: 10 }), 'red');
  const m = parseSysctlMem('hw.memsize: 17179869184\nvm.swapusage: total = 13312.00M  used = 11950.75M  free = 1361.25M  (encrypted)\nkern.memorystatus_vm_pressure_level: 2\n');
  assert.deepEqual([m.totalGB, m.swapTotalGB, m.swapUsedGB, m.pressure], [16, 13, 11.67, 2]);
});

test('perf：硬碟已用比例＝(總量−可用)÷總量（APFS 系統卷的 Capacity 不準），剩不到 50GB 黃、20GB 紅', () => {
  const d = parseDfOutput('Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s1s1 482797652 11530544 27275512 30% 453019 272755120 0% /\n', '/');
  assert.equal(d.usedPct, 94);
  assert.equal(Math.round(d.freeGB), 26);
  assert.equal(diskLevel(d), 'yellow');
  assert.equal(diskLevel({ freeGB: 10, totalGB: 500 }), 'red');
  assert.equal(diskLevel({ freeGB: 150, totalGB: 4000 }), 'red', '剩不到 5% 也紅');
  assert.equal(diskLevel({ freeGB: 600, totalGB: 4000 }), 'green');
  assert.equal(diskLevel({ freeGB: 300, totalGB: 3500 }), 'yellow', '剩不到 10% 黃');
});

test('perf：警報只回資料（記憶體很緊、伺服器慢或連不到、硬碟快滿），正常時是空的', () => {
  assert.deepEqual(alerts(null), []);
  assert.deepEqual(alerts({ mem: { level: 'green' }, disks: [{ path: '/', freeGB: 100, totalGB: 500 }], server: { ms: 25, ok: true } }), []);
  const a = alerts({ mem: { level: 'red' }, disks: [{ path: '/', freeGB: 200, totalGB: 500 }, { path: '/Volumes/Backup', freeGB: 12, totalGB: 4000, usedPct: 99 }], server: { ms: 6000, ok: false, timeout: true } });
  assert.deepEqual(a.map(x => x.type), ['mem', 'server', 'disk']);
  assert.match(a[2].message, /Backup只剩 12GB/);
  assert.deepEqual(alerts({ server: { ms: 30, ok: false } }).map(x => x.message), ['伺服器連不到']);
  assert.deepEqual(alerts({ server: { ms: 30, ok: true, listMs: 9500 } }).map(x => x.level), ['yellow']);
});

test('perf：24 小時歷史：開的時候裁掉舊的、maybeAppend 不到 55 秒不重複記、壞掉的一行跳過', () => {
  const H = 3600e3, f = path.join(T, 'h.jsonl'); let now = 1_700_000_000_000;
  fs.writeFileSync(f, [{ t: now - 30 * H, freePct: 50 }, { t: now - 23.9 * H, freePct: 40 }, { t: now - 0.5 * H, freePct: 8, memLevel: 'red' }].map(e => JSON.stringify(e)).join('\n') + '\n{壞掉\n');
  const h = new History(f, { now: () => now });
  assert.equal(h.recent(24).length, 2);
  assert.equal(h.maybeAppend({ mem: { level: 'green', freePct: 55, swapUsedGB: 1, pressure: 1 }, server: { ms: 18, ok: true, listMs: 900 } }).serverMs, 18);
  now += 30e3;
  assert.equal(h.maybeAppend({ mem: { level: 'green', freePct: 50 } }), null, '30 秒內不記第二筆');
  now += 30e3;
  assert.ok(h.maybeAppend({ mem: { level: 'green', freePct: 50 } }));
  assert.equal(h.recent(24).length, 4);
  assert.equal(h.recent(24).at(-2).listMs, 900);
  now += 3 * H; assert.equal(h.prune(), 1, '-23.9 小時那筆變超過 24 小時，裁掉');
});

test('perf：真的量一次這台（只 GET、不跑 ps 時不帶對話、5 秒內回）', async () => {
  const t0 = Date.now();
  const s = await snapshot({ disks: ['/'], pingUrl: null });
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(s.mem && ['green', 'yellow', 'red'].includes(s.mem.level), JSON.stringify(s.mem));
  assert.deepEqual(s.sessions, []);
  assert.equal(s.server, null);
  assert.equal(s.disks[0].path, '/');
});
