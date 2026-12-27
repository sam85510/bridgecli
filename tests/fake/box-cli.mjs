#!/usr/bin/env node
// 假 Claude（有真的輸入框）：上下兩條橫線、中間「❯」，收得到貼上和一個一個打的字，不連任何 AI。
// - FAKE_CLI_CTRL 檔內容：draft＝有人在終端機打了「還沒打完的草稿」；clear＝清掉輸入框（做完會把檔案清空）
//   behead＝下一次貼上的字，前面十個不見了
//   deaf＝貼上的字先不理（電腦卡住），hear＝恢復
// - 空的時候畫灰色建議句；貼上超過 2 個換行就跟真的一樣收成 [Pasted text #1 +N lines]
// - 按 Enter 送出整句，記到 FAKE_CLI_LOG（ev: line）
import fs from 'node:fs';
import path from 'node:path';
const E = process.env, bar = '─'.repeat(100);
const note = obj => { try { fs.appendFileSync(E.FAKE_CLI_LOG, JSON.stringify({ ...obj, at: Date.now() }) + '\n'); } catch { } };
fs.mkdirSync(E.FAKE_SESSION_DIR, { recursive: true });
fs.writeFileSync(path.join(E.FAKE_SESSION_DIR, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: E.FAKE_SID, cwd: process.cwd(), status: 'idle', kind: 'interactive', name: '輸入框測試', startedAt: Date.now(), updatedAt: Date.now() }));
let shown = '', real = '', folds = 0, deaf = false, behead = false;
const draw = () => process.stdout.write('\x1b[H\x1b[2J\x1b[3J⏺ 好了\n\n\x1b[38;5;245m' + bar + '\x1b[39m\n❯\xa0' + (shown ? shown.replace(/[^\n]{50}/g, '$&\n').replaceAll('\n', '\n  ') : '\x1b[2m要不要接著做下一步？\x1b[0m') + '\n\x1b[38;5;245m' + bar + '\x1b[39m\n  ⏵⏵ bypass permissions on (shift+tab to cycle)');
const add = (s, pasted) => { const n = s.split('\n').length - 1; real += s; shown += pasted && n > 2 ? `[Pasted text #${++folds} +${n} lines]` : s; };
process.stdout.write('\x1b[?1049h\x1b[?2004h');
draw();
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', d => {
  if (deaf) return;
  buf += d;
  while (buf) {
    if (buf.startsWith('\x1b[200~')) {
      const end = buf.indexOf('\x1b[201~'); if (end < 0) return;
      add(buf.slice(behead ? 16 : 6, end).replace(/\r\n?/g, '\n'), true); behead = false; buf = buf.slice(end + 6);
    } else if (buf[0] === '\r') {
      if (real) note({ ev: 'line', text: real });
      real = shown = ''; buf = buf.slice(1);
    } else { const c = [...buf][0]; add(c); buf = buf.slice(c.length); }
  }
  draw();
});
setInterval(() => {
  let c = ''; try { c = fs.readFileSync(E.FAKE_CLI_CTRL, 'utf8').trim(); } catch { }
  if (c === 'behead') { behead = true; return fs.writeFileSync(E.FAKE_CLI_CTRL, ''); }
  if (c === 'deaf' || c === 'hear') { deaf = c === 'deaf'; return fs.writeFileSync(E.FAKE_CLI_CTRL, ''); }
  if (c !== 'draft' && c !== 'clear') return;
  real = shown = c === 'draft' ? '還沒打完的草稿' : '';
  fs.writeFileSync(E.FAKE_CLI_CTRL, ''); draw();
}, 100);
