#!/usr/bin/env node
// 假的 `claude -p`：bridgecli-handoff send 傳結論回主視窗時叫的那支，不連任何 AI。
// - 把收到的參數和交代（標準輸入）記一筆到 FAKE_SEND_LOG
// - FAKE_SEND_TRANSCRIPT 有寫：把交代裡的記號（handoff-xxxxxxxx）寫進那份「主視窗對話檔」＝主視窗收到了
// - FAKE_SEND_MODE=no：回 NO（找不到主視窗）
import fs from 'node:fs';
const E = process.env;
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  if (E.FAKE_SEND_LOG) fs.appendFileSync(E.FAKE_SEND_LOG, JSON.stringify({ argv: process.argv.slice(2), input, configDir: E.CLAUDE_CONFIG_DIR || '', at: Date.now() }) + '\n');
  if (E.FAKE_SEND_MODE === 'no') { console.log('NO'); return; }
  const mark = input.match(/handoff-[0-9a-f]{8}/)?.[0];
  if (mark && E.FAKE_SEND_TRANSCRIPT) fs.appendFileSync(E.FAKE_SEND_TRANSCRIPT, JSON.stringify({ type: 'user', message: { role: 'user', content: input } }) + '\n');
  console.log('OK');
});
