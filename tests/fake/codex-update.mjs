#!/usr/bin/env node
// 假 Codex：模擬「Codex 有新版時一開就跳全螢幕更新提示」和「額度用完印 ■ 錯誤」，不連任何 AI。
// - 一開就是更新提示（跟 codex-cli 0.177.3 實際畫面一樣）：按 Esc ＝跳過；按 1 或 Enter ＝選了 Update（記 ev:update，測試要抓這個＝不准發生）
// - 跳過後畫面是「› Ask Codex to do anything」輸入框；每收到一行（伺服器 paste + Enter）記一筆 ev:line
// - FAKE_CODEX_CTRL 檔內容：update ＝再跳一次更新提示；limit ＝收到字後印「■ You've hit your usage limit…」
// - 全程用 raw mode（跟真的一樣，Esc 一按就收到）
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
const E = process.env;
// 模擬 TUI 持有的本次對話檔，讓正式讀取流程核對同一帳號、同一視窗的收件。
let fd, early = [];
function openFile() {
  const id=randomUUID(), timestamp=new Date().toISOString();
  const dir=path.join(E.CODEX_HOME,'sessions',...timestamp.slice(0,10).split('-'));
  fs.mkdirSync(dir,{recursive:true});
  fd=fs.openSync(path.join(dir,'rollout-'+timestamp.slice(0,19).replaceAll(':','-')+'-'+id+'.jsonl'),'ax');
  fs.writeSync(fd,JSON.stringify({type:'session_meta',timestamp,payload:{id,timestamp,cwd:process.cwd(),originator:'codex-tui'}})+'\n');
  early.splice(0).forEach(receipt);
}
function receipt(text) {
  if(fd===undefined){early.push(text);return;}
  fs.writeSync(fd,JSON.stringify({type:'event_msg',timestamp:new Date().toISOString(),payload:{type:'item_completed',item:{type:'UserMessage',content:[{type:'text',text}]}}})+'\n');
}
const note = obj => { if (E.FAKE_CODEX_LOG) try { fs.appendFileSync(E.FAKE_CODEX_LOG, JSON.stringify({ ...obj, at: Date.now() }) + '\n'); } catch { } };
note({ ev: 'start', pid: process.pid, argv: process.argv.slice(2) });
const ctrl = () => { try { return fs.readFileSync(E.FAKE_CODEX_CTRL, 'utf8').trim(); } catch { return ''; } };
// slow-file：對話檔晚 3 秒才建立（真的 Codex 忙的時候會這樣），用來測同資料夾兩個視窗會不會配反
if (E.BRIDGE_TEST && E.FAKE_CODEX_RECEIPTS === '1') ctrl() === 'slow-file' ? setTimeout(openFile, 3000) : openFile();
process.stdout.write('\x1b[?1049h');
let buf = '';
let mode = 'update', said = [], err = '';
const UPDATE = '  Update available · 0.177.3 → 0.179.0\n  Release notes: https://github.com/openai/codex/releases/latest\n\n› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n  3. Skip until next version\n\n  enter continue · esc skip\n';
function draw() {
  if (mode === 'chat' && ctrl() === 'starting') {
    process.stdout.write('\x1b[H\x1b[2J\x1b[3JStarting...\n');
    return;
  }
  process.stdout.write('\x1b[H\x1b[2J\x1b[3J' + (mode === 'update' ? UPDATE
    : '  >_ OpenAI Codex (v0.177.3)\n\n' + said.map(t => '› ' + t + '\n').join('') + (err ? '\n■ ' + err + '\n' : '') + '\n› ' + (buf || 'Ask Codex to do anything') + '\n' + '─'.repeat(36) + '\n  GPT-6.3-Astra high · Context 100% left\n' + (buf ? '' : '  ? for shortcuts') + '\n'));
}
draw();
setInterval(() => {
  if (mode === 'chat' && ctrl() === 'ready') { fs.writeFileSync(E.FAKE_CODEX_CTRL, ''); draw(); }
  if (mode === 'chat' && ctrl() === 'update') { fs.writeFileSync(E.FAKE_CODEX_CTRL, ''); mode = 'update'; draw(); } }, 100);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => {
  if (mode === 'update') {
    if (d.startsWith('\x1b[200~')) { note({ ev: 'pasted-into-update', text: d }); return; } // 貼進更新提示＝字被吃掉
    if (d === '\x1b') { note({ ev: 'esc' }); mode = 'chat'; draw(); return; }
    if (d.includes('1') || d.includes('\r') || d.includes('\n')) { note({ ev: 'update' }); return; }
    return;
  }
  buf += d.replace(/\x1b\[20[01]~/g, '');
  if (d === '\x1b') { note({ ev: 'esc-in-chat' }); buf = ''; return; }
  if (ctrl() === 'late' && buf) {
    mode = 'update';
    fs.writeFileSync(E.FAKE_CODEX_CTRL, 'ignore-enter');
    draw();
    return;
  }
  if (ctrl() === 'ignore-enter' && d === '\r') {
    note({ev:'ignored'});
    fs.writeFileSync(E.FAKE_CODEX_CTRL, '');
    buf = buf.slice(0,-1);
    return;
  }
  draw();
  let i;
  while ((i = buf.search(/[\r\n]/)) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line) continue;
    note({ ev: 'line', text: line, pid: process.pid });
    if (line === '/quit') process.exit(0);
    said.push(line);
    if (ctrl()==='hold-receipt') {
      const timer=setInterval(()=>{ if (ctrl()==='receipt') {clearInterval(timer);receipt(line);} },100);
    } else receipt(line);
    err = ctrl() === 'limit' ? 'You\'ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 19th, 2026 9:14 PM.' : '';
    draw();
  }
});
