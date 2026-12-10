#!/usr/bin/env node
// 假語音 worker：取代 stt/*.py，絕不載真模型。
// 跟真 worker 一樣：先印 {"ready":true}，之後每收到一行 {"id","path"} 就回 {"id","text"}。
// 行為由 FAKE_STT_CTRL 檔決定（每次被開起來時讀一次）：
//   normal（預設）、delay:<毫秒>（晚一點才 ready）、crash（一開就掛）、never（一直不 ready，6 秒後自己結束）
import fs from 'node:fs';
const ctrl = process.env.FAKE_STT_CTRL, log = process.env.FAKE_STT_LOG;
let mode = 'normal';
try { mode = fs.readFileSync(ctrl, 'utf8').trim() || 'normal'; } catch { }
const note = obj => { if (log) try { fs.appendFileSync(log, JSON.stringify(obj) + '\n'); } catch { } };
note({ ev: 'spawn', mode, pid: process.pid, argv: process.argv.slice(2) });
if (mode === 'crash') process.exit(3);
const ready = () => process.stdout.write(JSON.stringify({ ready: true }) + '\n');
if (mode.startsWith('delay:')) setTimeout(ready, Number(mode.slice(6)) || 0);
else if (mode === 'never') setTimeout(() => process.exit(4), 6000);
else ready();
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    let size = -1, head = '';
    try { const b = fs.readFileSync(m.path); size = b.length; head = b.subarray(0, 32).toString('utf8'); } catch { }
    note({ ev: 'job', id: m.id, path: m.path, size, head });
    process.stdout.write(JSON.stringify({ id: m.id, text: size >= 0 ? `假字${size}` : '' }) + '\n');
  }
});
process.stdin.on('end', () => process.exit(0));
