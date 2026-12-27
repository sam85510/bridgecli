#!/usr/bin/env node
// 假 Codex／假 agy（多帳號測試用），不連任何 AI、不碰真的 ~/.codex、~/.gemini、鑰匙圈。
// 用法：multi-cli.mjs codex [參數…]  或  multi-cli.mjs agy [參數…]
// 每次開都在 FAKE_MULTI_LOG 記一筆：哪一家、參數、CODEX_HOME、HOME、有沒有帶「權杖存檔案」的環境變數
// - codex login [--device-auth]：在 $CODEX_HOME 寫 auth.json（假的）＝登入好了
// - agy usage：$HOME/.gemini/fake-token 在就印「Weekly Limit Remaining 61%」，不在就印 Please sign in
// - agy login：有 AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 才把權杖寫進 $HOME/.gemini/fake-token；
//   沒帶就寫 KEYCHAIN-HIT（真的 agy 這時會寫進鑰匙圈、蓋掉第一個帳號，測試要抓這個＝不准發生）
// - 其他：互動畫面（Codex「Ask Codex」、agy「Type your message」），每收到一行記一筆
import fs from 'node:fs';
import path from 'node:path';
const E = process.env;
const [kind, ...args] = process.argv.slice(2);
const note = obj => { if (E.FAKE_MULTI_LOG) try { fs.appendFileSync(E.FAKE_MULTI_LOG, JSON.stringify({ kind, ...obj, argv: args, codexHome: E.CODEX_HOME || '', home: E.HOME || '', fileToken: E.AGY_CLI_FORCE_FILE_TOKEN_STORAGE || '', pid: process.pid, at: Date.now() }) + '\n'); } catch { } };
const stay = () => setInterval(() => { }, 1 << 30);
if (kind === 'agy' && args[0] === 'usage') {
  note({ ev: 'usage' });
  if (fs.existsSync(path.join(E.HOME, '.gemini', 'fake-token'))) console.log('Gemini Models\tWeekly Limit Remaining\t61%\t' + new Date(Date.now() + 3 * 86400e3).toISOString()); // 重置時間要永遠在以後：寫死日期的話，過了那天伺服器就照「已重置」算成 0
  else console.log('Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.');
  process.exit(0);
}
if (args[0] === 'mcp') {
  console.log(kind==='agy'?'shared-chrome  stdio enabled':'shared-chrome');
  process.exit(0);
}
if (kind==='codex' && args[0]==='login' && args[1]==='status') {
  console.log(fs.existsSync(path.join(E.CODEX_HOME,'auth.json'))?'Logged in using ChatGPT':'Not logged in');
  process.exit(0);
}
if (args[0] === 'login') {
  note({ ev: 'login' });
  if (kind === 'codex') {
    fs.mkdirSync(E.CODEX_HOME, { recursive: true });
    fs.writeFileSync(path.join(E.CODEX_HOME, 'auth.json'), '{"fake":true}');
    console.log(args.includes('--device-auth') ? 'Open https://auth.example.test/device and enter code FAKE-123' : 'Open browser');
  } else {
    const g = path.join(E.HOME, '.gemini');
    fs.mkdirSync(g, { recursive: true });
    fs.writeFileSync(path.join(g, E.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === '1' ? 'fake-token' : 'KEYCHAIN-HIT'), 'x');
    console.log('Signed in');
  }
  console.log('Successfully logged in');
  stay();
} else {
  note({ ev: 'start' });
  const screen=path.join(E.HOME,'.gemini/fake-screen');
  if (kind==='agy' && fs.existsSync(screen)) {
    process.stdout.write(fs.readFileSync(screen,'utf8')+'\n? for shortcuts\n');
    if(process.stdin.isTTY)process.stdin.setRawMode(true);
    process.stdin.on('data',()=>note({ev:'unexpected'}));
    await new Promise(()=>stay());
  }
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  let buf = '';
  // 貼進來的字要畫在輸入框裡，跟真的 CLI 一樣：主機看到整句才會按 Enter
  const draw = () => process.stdout.write('\x1b[H\x1b[2J' + (kind === 'codex' ? '  >_ OpenAI Codex (fake)\n\n› ' + (buf || 'Ask Codex to do anything') + '\n\n  ? for shortcuts\n' : '  Antigravity (fake)\n\n> ' + (buf || 'Type your message') + '\n'));
  draw();
  process.stdin.on('data', d => {
    buf += d.replace(/\x1b\[20[01]~/g, '');
    let i;
    while ((i = buf.search(/[\r\n]/)) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line) continue;
      note({ ev: 'line', text: line });
      if (line === '/quit') process.exit(0);
    }
    draw();
  });
  stay();
}
