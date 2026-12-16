#!/usr/bin/env node
// 假 claude（建議下一句用）：放在測試自己的 tmux 裡跑，不連任何 AI。
// 畫面照實測 Claude Code 2.1.347 的輸入框畫：上下兩條 ─ 框線，中間「❯ 」＋內容。
// 每 300ms 讀一次 FAKE_SUGGEST_CTRL 檔決定輸入框長怎樣：
//   suggest:<字> ＝ 灰字建議句（ESC[2m … ESC[0m）
//   typed:<字>   ＝ 使用者自己打的字（一般顏色）
//   busy         ＝ 在跑（畫面有 esc to interrupt、登記檔 status: busy）
//   空           ＝ 空的輸入框
import fs from 'node:fs';
import path from 'node:path';
const E = process.env;
const ri = process.argv.indexOf('-r');
const SID = ri >= 0 ? process.argv[ri + 1] : '';
const reg = SID && E.CLAUDE_CONFIG_DIR ? path.join(E.CLAUDE_CONFIG_DIR, 'sessions', process.pid + '.json') : '';
function register(status) {
  if (!reg) return;
  fs.mkdirSync(path.dirname(reg), { recursive: true });
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: SID, cwd: process.cwd(), status, kind: 'interactive', name: '建議測試', startedAt: Date.now(), updatedAt: Date.now() }));
}
let lastMode = null;
function draw() {
  let mode = '';
  try { mode = fs.readFileSync(E.FAKE_SUGGEST_CTRL, 'utf8').trim(); } catch { }
  if (mode === lastMode) return;
  lastMode = mode;
  register(mode === 'busy' ? 'busy' : 'idle');
  const cols = Math.min(process.stdout.columns || 100, 100), line = '\x1b[38;5;245m' + '─'.repeat(cols) + '\x1b[39m';
  let inp = '\x1b[39m❯ ';
  if (mode.startsWith('suggest:')) inp += '\x1b[2m' + mode.slice(8) + '\x1b[0m';
  else if (mode.startsWith('typed:')) inp += mode.slice(6);
  const body = ['⏺ 好，做完了。', '', mode === 'busy' ? '✻ Working… (esc to interrupt)' : '✻ Crunched for 3s', '', line, inp, line, '  \x1b[38;5;131m⏵⏵ bypass permissions on\x1b[38;5;241m (shift+tab to cycle)\x1b[39m'];
  const rows = process.stdout.rows || 30;
  process.stdout.write('\x1b[H\x1b[2J\x1b[3J' + '\n'.repeat(Math.max(0, rows - body.length - 1)) + body.join('\n'));
}
process.stdout.write('\x1b[?1049h');
draw();
setInterval(draw, 300);
process.stdin.resume();
process.on('SIGTERM', () => { try { if (reg) fs.unlinkSync(reg); } catch { } process.exit(0); });
