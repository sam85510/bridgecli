#!/usr/bin/env node
// 假 Codex：模擬「Codex 有新版時一開就跳全螢幕更新提示」和「額度用完印 ■ 錯誤」，不連任何 AI。
// - 一開就是更新提示（跟 codex-cli 0.177.3 實際畫面一樣）：按 Esc ＝跳過；按 1 或 Enter ＝選了 Update（記 ev:update，測試要抓這個＝不准發生）
// - 跳過後畫面是「› Ask Codex to do anything」輸入框；每收到一行（伺服器 paste + Enter）記一筆 ev:line
// - FAKE_CODEX_CTRL 檔內容：update ＝再跳一次更新提示；limit ＝收到字後印「■ You've hit your usage limit…」
// - 全程用 raw mode（跟真的一樣，Esc 一按就收到）
import fs from 'node:fs';
const E = process.env;
const note = obj => { if (E.FAKE_CODEX_LOG) try { fs.appendFileSync(E.FAKE_CODEX_LOG, JSON.stringify({ ...obj, at: Date.now() }) + '\n'); } catch { } };
note({ ev: 'start', pid: process.pid, argv: process.argv.slice(2) });
const ctrl = () => { try { return fs.readFileSync(E.FAKE_CODEX_CTRL, 'utf8').trim(); } catch { return ''; } };
process.stdout.write('\x1b[?1049h');
let mode = 'update', said = [], err = '';
const UPDATE = '  Update available · 0.177.3 → 0.177.4\n  Release notes: https://github.com/openai/codex/releases/latest\n\n› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n  3. Skip until next version\n\n  enter continue · esc skip\n';
function draw() {
  if (mode === 'chat' && ctrl() === 'starting') {
    process.stdout.write('\x1b[H\x1b[2J\x1b[3JStarting...\n');
    return;
  }
  process.stdout.write('\x1b[H\x1b[2J\x1b[3J' + (mode === 'update' ? UPDATE
    : '  >_ OpenAI Codex (v0.177.3)\n\n' + said.map(t => '› ' + t + '\n').join('') + (err ? '\n■ ' + err + '\n' : '') + '\n› Ask Codex to do anything\n\n  ? for shortcuts\n'));
}
draw();
setInterval(() => {
  if (mode === 'chat' && ctrl() === 'ready') { fs.writeFileSync(E.FAKE_CODEX_CTRL, ''); draw(); }
  if (mode === 'chat' && ctrl() === 'update') { fs.writeFileSync(E.FAKE_CODEX_CTRL, ''); mode = 'update'; draw(); } }, 100);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', d => {
  if (mode === 'update') {
    if (d.startsWith('\x1b[200~')) { note({ ev: 'pasted-into-update', text: d }); return; } // 貼進更新提示＝字被吃掉
    if (d === '\x1b') { note({ ev: 'esc' }); mode = 'chat'; draw(); return; }
    if (d.includes('1') || d.includes('\r') || d.includes('\n')) { note({ ev: 'update' }); return; }
    return;
  }
  buf += d.replace(/\x1b\[20[01]~/g, '');
  if (d === '\x1b') { note({ ev: 'esc-in-chat' }); buf = ''; return; }
  let i;
  while ((i = buf.search(/[\r\n]/)) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line) continue;
    note({ ev: 'line', text: line });
    if (line === '/quit') process.exit(0);
    said.push(line);
    err = ctrl() === 'limit' ? 'You\'ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 19th, 2026 9:14 PM.' : '';
    draw();
  }
});
