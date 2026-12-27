#!/usr/bin/env node
// 假 Claude 輸入框（標題疊字）：畫面跟真的一樣有上下兩條框線和 ❯，會認括號貼上（bracketed paste）。
// 環境變數：FAKE_LOG 記送出的每一句；FAKE_EAT 前幾次 Enter 當作沒收到；FAKE_DRAFT 一開始框裡就有的字；
// FAKE_HINT 框裡空的時候顯示的灰字建議；FAKE_SESSION_DIR＋FAKE_SID 寫登記檔；FAKE_CHILD=1 另外開一個背景派工的假 claude（子程序）；
// FAKE_KEYS 記收到的每一下按鍵（含 Esc、方向鍵）
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const E = process.env, W = Number(E.FAKE_WIDTH) || 100;
const register = (sid, name, extra = {}) => {
  if (!E.FAKE_SESSION_DIR) return;
  fs.writeFileSync(path.join(E.FAKE_SESSION_DIR, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: sid, cwd: process.cwd(), status: 'idle', kind: 'interactive', entrypoint: 'cli', name, updatedAt: Date.now(), ...extra }));
};
if (E.FAKE_ROLE === 'child') { register(E.FAKE_CHILD_SID, '2-cd', E.FAKE_CHILD_OLD ? { entrypoint: undefined } : { entrypoint: 'sdk-cli' }); const mom = process.ppid; setInterval(() => { if (process.ppid !== mom) process.exit(0); }, 300); } // 母對話關了就跟著關
else {
  let name = E.FAKE_NAME || '原本名字', box = E.FAKE_DRAFT || '', eat = Number(E.FAKE_EAT) || 0, pasting = false;
  const log = o => fs.appendFileSync(E.FAKE_LOG, JSON.stringify(o) + '\n');
  register(E.FAKE_SID, name);
  if (E.FAKE_CHILD) spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...E, FAKE_ROLE: 'child' }, stdio: 'ignore' });
  const draw = () => {
    const title = ' ' + name.slice(0, 40) + ' ─';
    process.stdout.write('\x1b[H\x1b[2J⏺ ' + (E.FAKE_SAY || '好，改好了。') + '\n\n\x1b[38;5;245m' + '─'.repeat(W - 60) + title + '\n\x1b[39m❯\u00a0' + (box || (E.FAKE_HINT ? '\x1b[2m' + E.FAKE_HINT + '\x1b[0m' : '')) +
      '\n\x1b[38;5;245m' + '─'.repeat(W - 2) + '\n\x1b[39m  \x1b[38;5;125m⏵⏵ bypass permissions on\x1b[39m\n');
  };
  const submit = () => {
    if (eat > 0) { eat--; return; }
    if (!box) return;
    log({ line: box });
    if (box.startsWith('/rename ')) { name = box.slice(8); register(E.FAKE_SID, name); }
    box = '';
  };
  process.stdin.setRawMode(true); process.stdin.setEncoding('utf8');
  process.stdout.write('\x1b[?2004h'); draw();
  process.on('exit', () => process.stdout.write('\x1b[?2004l'));
  process.stdin.on('data', d => {
    if (E.FAKE_KEYS) fs.appendFileSync(E.FAKE_KEYS, JSON.stringify(d) + '\n');
    for (const part of d.split(/(\x1b\[20[01]~|\r)/)) {
      if (part === '\x1b[200~') pasting = true; else if (part === '\x1b[201~') pasting = false;
      else if (part === '\r' && !pasting) submit(); else if (part) box += part;
    }
    draw();
  });
}
