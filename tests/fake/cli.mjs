#!/usr/bin/env node
// 假 claude 終端機：放在測試自己的 tmux 裡跑，不連任何 AI。
// - FAKE_CLI_CTRL 檔內容是 busy 就在畫面印「Working (esc to interrupt)」，伺服器會當它在忙；wait 就印選單（等人按）；其他就是閒著
// - 每收到一行輸入（伺服器 paste + Enter）就記一筆到 FAKE_CLI_LOG
// - 有 FAKE_SESSION_DIR + FAKE_SID 時，自己寫一份跟真 claude 一樣格式的對話登記檔（sessions/<pid>.json）
import fs from 'node:fs';
import path from 'node:path';
const E = process.env;
const note = obj => { if (E.FAKE_CLI_LOG) try { fs.appendFileSync(E.FAKE_CLI_LOG, JSON.stringify({ ...obj, at: Date.now() }) + '\n'); } catch { } };
note({ ev: 'start', pid: process.pid, argv: process.argv.slice(2) });
// FAKE_TRUST=1：先跳「要不要信任這個資料夾」，按 1 才算開好（才寫登記檔）
let trusted = !E.FAKE_TRUST;
// 伺服器用「-r <對話編號>」接回時（重開機後叫醒），沒有 FAKE_SID 就照 -r 那個編號登記在 CLAUDE_CONFIG_DIR/sessions
const ri = process.argv.indexOf('-r');
const SID = E.FAKE_SID || (ri >= 0 ? process.argv[ri + 1] : '');
const SDIR = E.FAKE_SESSION_DIR || (ri >= 0 && E.CLAUDE_CONFIG_DIR ? path.join(E.CLAUDE_CONFIG_DIR, 'sessions') : '');
function register() {
  if (!(SDIR && SID)) return;
  fs.mkdirSync(SDIR, { recursive: true });
  fs.writeFileSync(path.join(SDIR, process.pid + '.json'), JSON.stringify({
    pid: process.pid, sessionId: SID, cwd: process.cwd(), status: 'idle', kind: 'interactive',
    name: E.FAKE_NAME || '測試排隊', startedAt: Date.now(), updatedAt: Date.now(),
  }));
}
if (trusted) register();
// 用備用畫面（跟全螢幕程式一樣），清畫面時舊字不會留在捲動紀錄裡被伺服器讀到
process.stdout.write('\x1b[?1049h');
let last = null;
function draw(force) {
  let st = 'idle';
  try { st = fs.readFileSync(E.FAKE_CLI_CTRL, 'utf8').trim(); } catch { }
  if (!trusted) st = 'trust';
  if (st === last && !force) return;
  last = st;
  process.stdout.write('\x1b[H\x1b[2J\x1b[3J' + (st === 'trust' ? 'Do you trust this folder?\n❯ 1. Yes, I trust this folder\n  2. No, exit\nEnter to confirm · Esc to cancel\n' : st === 'busy' ? '✻ Working (esc to interrupt)\n' : st === 'wait' ? 'Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel\n' : 'ready\n') + '> ');
}
draw(true);
setInterval(draw, 100);
let buf = '';
process.stdin.setEncoding('utf8');
if (!trusted && process.stdin.isTTY) process.stdin.setRawMode(true); // 跟真的一樣：按一個鍵就算，不用 Enter
process.stdin.on('data', d => {
  if (!trusted) { if (d.includes('1')) { trusted = true; if (process.stdin.isTTY) process.stdin.setRawMode(false); register(); draw(true); } else if (d.includes('2')) process.exit(0); return; }
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
    note({ ev: 'line', text: line });
    if (line === '/exit' || line === '/quit') process.exit(0); // 跟真的一樣：/exit 就離開
    draw(true);
  }
});
