// 檢查：整套測試的收尾只收「這輪自己登記的」程序
// 以前只要命令列含這份程式 server.mjs 的完整路徑就當殘留、直接 SIGKILL：正式主機若用完整路徑啟動，跑測試會把它殺掉。
// 做法：開一個「用完整路徑、在正式資料夾啟動、但不是這輪登記的」假伺服器（不聽任何 port，只是命令列長得像），
// 另開一個小程序當「這輪的收尾」：它自己登記一個程序後結束 → 收尾要關掉登記的那個、假伺服器要還活著、只被列出來。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BRIDGE, waitFor, sleep } from './lib/instance.mjs';

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const kids = [];
after(() => { for (const c of kids) { try { process.kill(c.pid, 'SIGKILL'); } catch { } } });

test('收尾只關這輪登記的程序；用完整路徑啟動、沒登記的假伺服器要還活著', async () => {
  // 假伺服器：在正式資料夾、命令列帶 server.mjs 完整路徑（跟「用完整路徑啟動的正式主機」長得一樣）
  const decoy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', path.join(BRIDGE, 'server.mjs')], { cwd: BRIDGE, stdio: 'ignore', detached: true });
  kids.push(decoy); decoy.unref();
  await waitFor(() => alive(decoy.pid), { what: '假伺服器開好' });
  await sleep(200);
  // 「這輪的測試」：登記一個自己開的程序（命令列也帶 server.mjs 完整路徑），不收就結束 → 收尾要把它關掉
  const guardUrl = pathToFileURL(path.join(BRIDGE, 'tests', 'lib', 'run-guard.mjs')).href;
  const script = `
    import { spawn } from 'node:child_process';
    const g = await import(${JSON.stringify(guardUrl)});
    g.guard();
    const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ${JSON.stringify(path.join(BRIDGE, 'server.mjs'))}], { stdio: 'ignore', detached: true });
    c.unref();
    g.own(c.pid, ${JSON.stringify(path.join(BRIDGE, 'server.mjs'))});
    console.log('OWNPID=' + c.pid);
    await new Promise(r => setTimeout(r, 300));
    process.exit(0);
  `;
  const env = { ...process.env }; delete env.BRIDGE_TEST_SERVER;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env, timeout: 30000 });
  const out = r.stdout + r.stderr;
  const ownPid = Number((out.match(/OWNPID=(\d+)/) || [])[1]);
  assert.ok(ownPid, '小程序有登記自己的程序：' + out);
  kids.push({ pid: ownPid });
  assert.equal(r.status, 1, '有登記的程序沒關，收尾算失敗：' + out);
  assert.match(out, new RegExp(`沒關[\\s\\S]*\\b${ownPid}\\b`), '列出沒關的那個');
  await waitFor(() => !alive(ownPid), { timeout: 5000, what: '登記的程序被收尾關掉' });
  assert.ok(alive(decoy.pid), '沒登記的假伺服器（完整路徑啟動）要還活著：' + out);
  assert.match(out, new RegExp(`不是這輪測試開的[\\s\\S]*\\b${decoy.pid}\\b`), '假伺服器只被列出來');
  assert.doesNotMatch(out.split('沒關')[1] || '', new RegExp(`\\b${decoy.pid}\\b`), '假伺服器不在「要關」的清單');
});
