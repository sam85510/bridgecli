// 檢查 4：「從桌面接過來」先停掉桌面 App 那份
// 只在測試實例測：PATH 前面放假 ps，把測試自己開的 sleep 報成桌面 claude 指令列。
// 只有 --resume=<sid> 或 --session-id=<sid> 完全相符、而且是桌面 App 路徑的才被停；相似的不能被誤殺。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { startInstance, prodCaps, sleep, waitFor } from './lib/instance.mjs';

let I;
const kids = [];
function sleeper() { const c = spawn('/bin/sleep', ['300'], { stdio: 'ignore' }); kids.push(c); return c; }
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const DESK = '/Users/tester/Library/Application Support/Claude/claude-code/2.1.99/abc123/claude.app/Contents/MacOS/claude';

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({ fakePs: true });
});
after(async () => {
  for (const c of kids) { try { c.kill('SIGKILL'); } catch { } }
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('從桌面接過來：只停完全相符的桌面那份，相似的都不動', async () => {
  const sid = crypto.randomUUID();
  const other = crypto.randomUUID();
  const similar = sid.slice(0, -1) + (sid.at(-1) === '0' ? '1' : '0'); // 只差最後一個字
  const cases = [
    { name: '桌面 --resume=sid', cmd: `${DESK} --resume=${sid} --output-format stream-json`, kill: true },
    { name: '桌面 --session-id=sid', cmd: `${DESK} --session-id=${sid} --verbose`, kill: true },
    { name: '桌面 sid 只差一字', cmd: `${DESK} --resume=${similar}`, kill: false },
    { name: '桌面 sid 少最後一字（前綴）', cmd: `${DESK} --resume=${sid.slice(0, -1)}`, kill: false },
    { name: '桌面 sid 後面多字', cmd: `${DESK} --resume=${sid}x`, kill: false },
    { name: '桌面 別的對話', cmd: `${DESK} --resume=${other}`, kill: false },
    { name: '桌面 --resume 空格 sid', cmd: `${DESK} --resume ${sid}`, kill: false },
    { name: '非桌面路徑（終端機 claude）', cmd: `/Users/tester/.local/bin/claude --resume=${sid}`, kill: false },
    { name: '桌面資料夾但不是 claude.app', cmd: `/Users/tester/Library/Application Support/Claude/claude-code/2.1.99/abc123/other.app/Contents/MacOS/claude --resume=${sid}`, kill: false },
    { name: '相對路徑', cmd: `Library/Application Support/Claude/claude-code/2.1.99/abc123/claude.app/Contents/MacOS/claude --resume=${sid}`, kill: false },
    { name: '參數裡提到 sid（不是 --resume=）', cmd: `${DESK} --prompt=--resume=${sid}`, kill: false },
  ];
  const map = {};
  for (const c of cases) { c.proc = sleeper(); map[c.proc.pid] = c.cmd; }
  fs.writeFileSync(I.files.psMap, JSON.stringify(map));

  // 桌面那個對話的登記檔（伺服器靠它認得「這是桌面 App 的對話」）＋對話存檔
  const holder = sleeper(); // 代表桌面那份對話活著的程序（不在假 ps 名單裡，不會被殺）
  const cwd = I.dirs.ws;
  fs.writeFileSync(path.join(I.dirs.cfg, 'sessions', holder.pid + '.json'), JSON.stringify({
    pid: holder.pid, sessionId: sid, cwd, status: 'idle', kind: 'interactive', entrypoint: 'claude-desktop', name: '桌面對話', updatedAt: Date.now(),
  }));
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), JSON.stringify({ type: 'user', sessionId: sid, timestamp: new Date().toISOString(), message: { role: 'user', content: '你好' } }) + '\n');

  const key = 'T:' + sid;
  const msgs = await I.get('/api/msgs?key=' + encodeURIComponent(key));
  assert.equal(msgs.status, 200, msgs.text);
  assert.deepEqual(msgs.json.handoffTargets, ['T'], '桌面對話應該可以接到測試帳');

  const r = await I.post('/api/handoff', { key, to: 'T' });
  assert.equal(r.status, 200, r.text);
  await sleep(300);
  const wrong = [];
  for (const c of cases) {
    const isAlive = alive(c.proc.pid) && c.proc.exitCode === null && c.proc.signalCode === null;
    if (c.kill && isAlive) wrong.push(`該停沒停：${c.name}`);
    if (!c.kill && !isAlive) wrong.push(`誤殺：${c.name}`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(alive(holder.pid), '不在名單裡的程序不能動');
  // 接過來的那份在測試自己的 tmux 裡開起來（假 claude，帶 -r sid）
  await waitFor(() => I.tmux('list-sessions', '-F', '#{session_name}').includes('bridgecli-T-'), { timeout: 8000, what: '測試 tmux 裡開出接過來的對話' });
});

test('sid 格式不對（不是 36 字 UUID）→ 不接、不殺任何程序', async () => {
  const p = sleeper();
  fs.writeFileSync(I.files.psMap, JSON.stringify({ [p.pid]: `${DESK} --resume=abc` }));
  const r = await I.post('/api/handoff', { key: 'T:abc', to: 'T' });
  assert.notEqual(r.status, 200);
  await sleep(200);
  assert.ok(alive(p.pid));
});
