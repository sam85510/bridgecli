#!/usr/bin/env node
// 假 claude（ 測試第 4 題）：連著問權限，按一個鍵就算（跟真的一樣，不用 Enter）。
// FAKE_PERM_ASKS：要問幾題，用「|」隔開，例「改檔|刪除」→ 先問要不要改「筆記.txt」，答完 0.3 秒後再問要不要跑 rm -rf build；全部答完回到輸入框
// 每按一個鍵記一筆到 FAKE_CLI_LOG：{ ev:'key', key, during: 當下在問哪一題（沒在問＝'idle'） }
import fs from 'node:fs';
import path from 'node:path';
const E = process.env;
const note = obj => { if (E.FAKE_CLI_LOG) try { fs.appendFileSync(E.FAKE_CLI_LOG, JSON.stringify({ ...obj, at: Date.now() }) + '\n'); } catch { } };
if (E.FAKE_SESSION_DIR && E.FAKE_SID) {
  fs.mkdirSync(E.FAKE_SESSION_DIR, { recursive: true });
  fs.writeFileSync(path.join(E.FAKE_SESSION_DIR, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: E.FAKE_SID, cwd: process.cwd(), status: 'idle', kind: 'interactive', name: E.FAKE_NAME || '測試權限', startedAt: Date.now(), updatedAt: Date.now() }));
}
const SCREENS = {
  改檔: ['╭' + '─'.repeat(50) + '╮', '│ Edit file', '│   筆記.txt', '│', '│ Do you want to make this edit to 筆記.txt?', '│ ❯ 1. Yes', '│   2. Yes, allow all edits during this session', '│   3. No, and tell Claude what to do differently (esc)', '╰' + '─'.repeat(50) + '╯'],
  刪除: ['╭' + '─'.repeat(50) + '╮', '│ Bash command', '│   rm -rf build', '│   Remove build folder', '│', '│ Do you want to proceed?', '│ ❯ 1. Yes', '│   2. Yes, and don\'t ask again for rm commands', '│   3. No, and tell Claude what to do differently (esc)', '╰' + '─'.repeat(50) + '╯'],
};
let asks = String(E.FAKE_PERM_ASKS || '改檔').split('|').filter(Boolean), cur = asks.shift() || 'idle', typed = '';
process.stdout.write('\x1b[?1049h');
function draw() {
  process.stdout.write('\x1b[H\x1b[2J\x1b[3J⏺ 好，我來改\n\n' + (cur === 'idle' ? '─'.repeat(50) + '\n> ' + typed + '\n' + '─'.repeat(50) + '\n  ? for shortcuts' : SCREENS[cur].join('\n') + '\n  ⏵⏵ accept edits off · 3 tokens'));
}
draw();
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
// 換題中間按的鍵（Claude 還在處理上一個答案）先存著，下一題出來就照順序吃進去（真的 Claude 也是這樣，所以連點第二下會答到下一題）
let held = [];
function feed(ch) {
    if (cur === 'between') { held.push(ch); return; }
    note({ ev: 'key', key: ch, during: cur });
    if (cur === 'idle') { if (ch === '\r' || ch === '\n') { note({ ev: 'line', text: typed }); typed = ''; } else typed += ch; draw(); return; }
    if (/[123]/.test(ch)) {
      note({ ev: 'answer', ask: cur, choice: ch });
      cur = 'between'; process.stdout.write('\x1b[H\x1b[2J\x1b[3J⏺ 好，我來改\n\n✻ Working (esc to interrupt)');
      setTimeout(() => { cur = asks.shift() || 'idle'; draw(); const h = held; held = []; h.forEach(feed); }, Number(E.FAKE_PERM_GAP || 300));
    }
}
process.stdin.on('data', d => { for (const ch of d) feed(ch); });
