#!/usr/bin/env node
// 假 claude（接回「別的帳號開的」對話用）：用 -r 接回時，看對話存檔最後一筆 session-owner 是哪個帳號，
// 跟 CLAUDE_CONFIG_DIR/.claude.json 登入的帳號不一樣、而且這個帳號資料夾裡有 strict 檔（模擬會跳的那種），
// 就跟真的 Claude 2.1.347 一樣停在「This session belongs to another account」畫面（登記檔照寫），收到任何鍵都記下來（測試要確認程式沒按）。
// 其他情況交給 cli.mjs（一般的假 claude）。每次開都記一筆 owner-start（帶是哪個帳號資料夾）。
import fs from 'node:fs';
import path from 'node:path';
const E = process.env;
const note = obj => { if (E.FAKE_CLI_LOG) try { fs.appendFileSync(E.FAKE_CLI_LOG, JSON.stringify({ ...obj, at: Date.now() }) + '\n'); } catch { } };
const ri = process.argv.indexOf('-r');
const SID = ri >= 0 ? process.argv[ri + 1] : '';
const CFG = E.CLAUDE_CONFIG_DIR || '';
let me = '', owner = '';
try { me = JSON.parse(fs.readFileSync(path.join(CFG, '.claude.json'), 'utf8')).oauthAccount?.accountUuid || ''; } catch { }
try {
  const proj = path.join(CFG, 'projects');
  for (const d of fs.readdirSync(proj)) {
    const f = path.join(proj, d, SID + '.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) { try { const x = JSON.parse(l); if (x.type === 'session-owner') owner = x.accountUuid; } catch { } }
  }
} catch { }
const strict = fs.existsSync(path.join(CFG, 'strict'));
note({ ev: 'owner-start', cfg: CFG, sid: SID, me, owner, strict });
if (SID && owner && me && owner !== me && strict) {
  const d = path.join(CFG, 'sessions');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: SID, cwd: process.cwd(), status: 'waiting', waitingFor: 'dialog open', kind: 'interactive', name: '卡住測試', startedAt: Date.now(), updatedAt: Date.now() }));
  process.stdout.write('\x1b[?1049h\x1b[H\x1b[2J' + [
    '⏺ 前面的對話', '─'.repeat(60), '  This session belongs to another account', '  Started as    another account', '  Logged in as  someone@example.com',
    '  ❯ Exit Claude Code', '    Change login', '    Copy to someone@example.com and continue', '  enter to confirm · esc to exit',
  ].join('\n'));
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.on('data', k => note({ ev: 'owner-key', sid: SID, key: String(k) }));
  setInterval(() => { }, 1e6);
} else {
  await import('./cli.mjs');
}
