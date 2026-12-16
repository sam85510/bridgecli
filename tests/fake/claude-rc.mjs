#!/usr/bin/env node
// 假 claude（遠端控制）：畫面底下跟真的一樣有權限模式那行，遠端控制開著時那行最右邊多一個「/rc」。
// - 收到 /remote-control 就打開（再收到也還是開著）；每一行輸入記到 FAKE_CLI_LOG（帶 pid）
// - FAKE_RC=1，或 FAKE_RC_FILE 檔裡有自己的對話編號：一開就是開著的
// - 用 -r <編號> 接回時照那個編號登記；沒有就用 FAKE_SID 或新編號。登記檔放 FAKE_SESSION_DIR 或 CLAUDE_CONFIG_DIR/sessions
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const E = process.env;
const note = obj => { if (E.FAKE_CLI_LOG) try { fs.appendFileSync(E.FAKE_CLI_LOG, JSON.stringify({ ...obj, pid: process.pid, at: Date.now() }) + '\n'); } catch { } };
const ri = process.argv.indexOf('-r');
const SID = (ri >= 0 ? process.argv[ri + 1] : '') || E.FAKE_SID || crypto.randomUUID();
const SDIR = E.FAKE_SESSION_DIR || (E.CLAUDE_CONFIG_DIR ? path.join(E.CLAUDE_CONFIG_DIR, 'sessions') : '');
let rc = E.FAKE_RC === '1';
try { if (E.FAKE_RC_FILE && fs.readFileSync(E.FAKE_RC_FILE, 'utf8').includes(SID)) rc = true; } catch { }
note({ ev: 'start', sid: SID, rc, argv: process.argv.slice(2) });
if (SDIR) {
  fs.mkdirSync(SDIR, { recursive: true });
  fs.writeFileSync(path.join(SDIR, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: SID, cwd: process.cwd(), status: 'idle', kind: 'interactive', name: E.FAKE_NAME || '遠端控制測試', startedAt: Date.now(), updatedAt: Date.now() }));
}
process.stdout.write('\x1b[?1049h');
const draw = () => process.stdout.write('\x1b[H\x1b[2J\x1b[3J' + '以前的對話：/remote-control is active · /rc\n\n' + '─'.repeat(60) + '\n❯ \n' + '─'.repeat(60) + '\n  ⏵⏵ bypass permissions on (shift+tab to cycle)' + (rc ? '                    /rc' : '') + '\n');
draw();
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
    note({ ev: 'line', sid: SID, text: line });
    if (line === '/exit' || line === '/quit') process.exit(0);
    if (line.trim() === '/remote-control') rc = true;
    draw();
  }
});
setInterval(() => {}, 1e6);
