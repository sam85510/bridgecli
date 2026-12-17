// 全用模擬快照與訊號紀錄，連出錯路徑也不操作系統程序。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { makeGuard, listeners } from './lib/run-guard.mjs';

const row = (pid, ppid = process.pid, cmd = 'node /test/server.mjs', start = 'A') => ({ pid, ppid, cmd, start });
function fixture(...list) {
  const rows = new Map(list.map(p => [p.pid, p])), prod = new Set(), sent = [], logs = [];
  const scope = {}, child = new EventEmitter();
  const f = { rows, prod, sent, logs, child, scope };
  const g = makeGuard(() => {
    f.beforeRead?.();
    return { rows, prod };
  }, (pid, sig) => sent.push([pid, sig]), () => f.wait?.());
  f.register = () => g.register(scope, 810001, p => p.cmd === 'node /test/server.mjs', child);
  f.finish = () => g.finish((...args) => logs.push(args.join(' ')));
  return Object.assign(f, { scan: g.scan, close: g.close, active: g.active });
}
test('1 未登記的直屬子程序、同路徑、同名 tmux 客戶端與 Chrome 參數不認領', () => {
  const f = fixture(row(810001), row(810002), row(810003, process.pid, 'tmux -L test attach'),
    row(810004, process.pid, 'other --user-data-dir=/test'), row(810005, 810001));
  assert.deepEqual(f.scan().own, []);
  f.register();
  assert.equal(f.finish(), false);
  assert.deepEqual(f.sent, [[810005, 'SIGKILL'], [810001, 'SIGKILL']]);
});
test('2 監聽查詢空結果、失敗、逾時及格式錯誤分開', () => {
  assert.deepEqual([...listeners({ status: 1, stdout: '' })], []);
  assert.deepEqual([...listeners({ status: 0, stdout: '42\n' })], [42]);
  assert.deepEqual([...listeners({ status: 0, stdout: '42\n', stderr: 'warning' })], [42]);
  assert.deepEqual([...listeners({ status: 1, stdout: '', stderr: 'warning' })], []);
  for (const r of [{ status: 1, stderr: '拒絕' }, { error: Error() }, { signal: 'SIGTERM' }, { status: 0, stdout: '?' }])
    assert.throws(() => listeners(r));
});
test('2、3 正式監聽者與子孫即使登記也只報錯，不能報殘留零', () => {
  for (const id of [810000, 810001, 810002]) {
    const f = fixture(row(810000), row(810001, 810000), row(810002, 810001), row(810003, 810002));
    f.register(); f.prod.add(id);
    assert.ok(f.scan().prod.some(p => p.pid === 810003));
    assert.throws(f.finish, /3100/);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.logs, []);
  }
});
test('3 首掃、複掃、送訊號前掃描失敗一律不關且不報成功', () => {
  for (const nth of [1, 2, 3]) {
    const f = fixture(row(810001));
    f.register();
    let n = 0;
    f.beforeRead = () => { if (++n === nth) throw Error('掃描失敗'); };
    assert.throws(f.finish, /掃描失敗/);
    assert.equal(f.scan().ok, false);
    assert.deepEqual(f.sent, []);
    assert.doesNotMatch(f.logs.join(''), /殘留 0/);
  }
});
test('4 父程序先退出，保留首掃已確認的孤兒身分', () => {
  const f = fixture(row(810001), row(810002, 810001, 'fake cli'));
  f.register();
  f.wait = () => { f.rows.delete(810001); f.rows.set(810002, row(810002, 1, 'fake cli')); };
  assert.equal(f.finish(), false);
  assert.deepEqual(f.sent, [[810002, 'SIGKILL']]);
});
test('5 退出撤銷登記，重用同路徑 PID 與送訊號前換身分都不關', () => {
  const f = fixture(row(810001));
  f.register(); f.child.emit('exit');
  assert.equal(f.finish(), true);
  assert.deepEqual(f.sent, []);
  for (const nth of [1, 3]) {
    const g = fixture(row(810001));
    g.register();
    let n = 0;
    g.beforeRead = () => { if (++n === nth) g.rows.set(810001, { ...row(810001), start: 'B' }); };
    assert.throws(g.finish, /身分/);
    assert.deepEqual(g.sent, []);
  }
});
test('2 送訊號前才開始監聽或已脫離正式父程序，仍然不關', () => {
  const f = fixture(row(810001));
  f.register();
  let n = 0;
  f.beforeRead = () => { if (++n === 2) f.prod.add(810001); };
  assert.throws(() => f.close(f.scope), /3100/);
  assert.deepEqual(f.sent, []);

  const g = fixture(row(810000), row(810001, 810000));
  g.prod.add(810000); g.register();
  g.prod.clear(); g.rows.delete(810000); g.rows.set(810001, row(810001, 1));
  assert.throws(() => g.close(g.scope), /3100/);
  assert.deepEqual(g.sent, []);
});
test('4 登記當下已經存在的子程序，在首次收尾前成為孤兒仍可核對', () => {
  const f = fixture(row(810001), row(810002, 810001));
  f.register(); f.child.emit('exit');
  f.rows.delete(810001); f.rows.set(810002, row(810002, 1));
  f.close(f.scope);
  assert.deepEqual(f.sent, [[810002, 'SIGKILL']]);
});
test('登記時已秒退，不追蹤重用的 PID，也不阻斷後續登記', () => {
  const f = fixture();
  assert.equal(f.register(), null);
  f.rows.set(810001, row(810001));
  assert.equal(f.finish(), true);
  f.register();
  assert.equal(f.finish(), false);
  assert.deepEqual(f.sent, [[810001, 'SIGKILL']]);
});
