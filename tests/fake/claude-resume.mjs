#!/usr/bin/env node
// 假 claude（接回舊對話用）：放在測試自己的 tmux 裡跑，不連任何 AI。
// 用「-r <對話編號>」開時，先照 FAKE_RESUME_CTRL 檔裡寫的樣子跳畫面：
//   sam     ＝ 較新版本的字（Resuming the full session uses a lot of your usage limits／❯ 1. Resume from summary (instant, recommended)）
//   v191    ＝ 2.1.191 的字（Resume from summary (recommended)）
//   swapped ＝ 順序顛倒（1 是整段、2 是摘要），確認伺服器是照字選、不是死按 1
//   quote   ＝ 沒有選單，但對話內容裡引用了那段選單字、下面就是輸入框 → 不能按任何鍵
//   other   ＝ 別的選單（Do you want to proceed? ❯ 1. Yes）→ 不能按
//   none    ＝ 直接開好
// 樣子後面加 -focus（例 v191-focus）：按數字只移游標、要再按 Enter 才算（確認伺服器會補 Enter）
// 選了什麼記到 FAKE_CLI_LOG（ev: pick）；之後每收到一行輸入記一筆（ev: line）
import fs from 'node:fs';
import path from 'node:path';
const E = process.env;
const note = obj => { if (E.FAKE_CLI_LOG) try { fs.appendFileSync(E.FAKE_CLI_LOG, JSON.stringify({ ...obj, at: Date.now() }) + '\n'); } catch { } };
const ri = process.argv.indexOf('-r');
const SID = ri >= 0 ? process.argv[ri + 1] : '';
let style = 'none';
try { style = fs.readFileSync(E.FAKE_RESUME_CTRL, 'utf8').trim() || 'none'; } catch { }
if (ri < 0) style = 'none';
const FOCUS = style.endsWith('-focus') || E.FAKE_RESUME_DIGIT === 'focus';
style = style.replace(/-focus$/, '');
note({ ev: 'start', pid: process.pid, argv: process.argv.slice(2), style });
// 真的 claude 一開就寫登記檔（選單還在畫面上時就有了）→ 這裡也一樣，測伺服器不會在選單還在時就貼字
if (SID && E.CLAUDE_CONFIG_DIR) {
  const d = path.join(E.CLAUDE_CONFIG_DIR, 'sessions');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: SID, cwd: process.cwd(), status: 'idle', kind: 'interactive', name: '接回測試', startedAt: Date.now(), updatedAt: Date.now() }));
}
const MENUS = {
  sam: { head: ['This session is 3h old and 512k tokens.', 'Resuming the full session uses a lot of your usage limits. We recommend resuming from a summary.'], opts: [['summary', 'Resume from summary (instant, recommended)'], ['full', 'Resume full session as-is'], ['dismiss', "Don't ask me again"]] },
  v191: { head: ['This session is 2h old and 300k tokens.', 'Resuming the full session will consume a substantial portion of your usage limits. We recommend resuming from a summary.'], opts: [['summary', 'Resume from summary (recommended)'], ['full', 'Resume full session as-is'], ['dismiss', "Don't ask me again"]] },
  swapped: { head: ['Resuming the full session uses a lot of your usage limits.'], opts: [['full', 'Resume full session as-is'], ['summary', 'Resume from summary (instant, recommended)']] },
  other: { head: ['Do you want to proceed?'], opts: [['yes', 'Yes'], ['no', 'No']] },
};
const menu = MENUS[style] || null;
let cur = 0, open = !!menu, picked = '';
process.stdout.write('\x1b[?1049h');
function draw() {
  let s = '\x1b[H\x1b[2J\x1b[3J';
  if (open) {
    s += '╭' + '─'.repeat(60) + '╮\n' + menu.head.map(h => '│ ' + h + '\n').join('') + '│\n';
    s += menu.opts.map(([, t], i) => '│ ' + (i === cur ? '❯ ' : '  ') + (i + 1) + '. ' + t + '\n').join('');
    s += '╰' + '─'.repeat(60) + '╯\n   Enter to confirm · Esc to cancel\n';
  } else if (style === 'quote') {
    s += '⏺ 上次卡住的畫面是這樣：\n  Resuming the full session uses a lot of your usage limits\n  ❯ 1. Resume from summary (instant, recommended)\n    2. Resume full session as-is\n' + '─'.repeat(60) + '\n> \n' + '─'.repeat(60) + '\n  ? for shortcuts\n';
  } else s += (picked ? 'resumed:' + picked + '\n' : '') + 'ready\n> ';
  // 跟真的 claude 一樣貼在畫面最下面（伺服器看「最後 16 行」判斷是不是在問人）
  const body = s.slice('\x1b[H\x1b[2J\x1b[3J'.length), n = body.split('\n').length, rows = process.stdout.rows || 30;
  process.stdout.write('\x1b[H\x1b[2J\x1b[3J' + '\n'.repeat(Math.max(0, rows - n - 1)) + body);
}
draw();
process.stdin.setEncoding('utf8');
if (open && process.stdin.isTTY) process.stdin.setRawMode(true); // 選單：按一個鍵就算
function choose(i) {
  picked = menu.opts[i][0]; open = false; note({ ev: 'pick', choice: picked, style });
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  draw();
}
let buf = '';
process.stdin.on('data', d => {
  if (open) {
    note({ ev: 'key', key: JSON.stringify(d) });
    for (const ch of d) {
      if (/[1-9]/.test(ch) && +ch <= menu.opts.length) { cur = +ch - 1; if (!FOCUS) return choose(cur); draw(); }
      else if (ch === '\r' || ch === '\n') return choose(cur);
      else if (ch === '\x1b') { open = false; picked = 'esc'; note({ ev: 'pick', choice: 'esc', style }); if (process.stdin.isTTY) process.stdin.setRawMode(false); draw(); return; }
    }
    return;
  }
  note({ ev: 'raw', d });
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
    note({ ev: 'line', text: line });
    if (line === '/exit' || line === '/quit') process.exit(0);
  }
});
setInterval(() => {}, 1000);
