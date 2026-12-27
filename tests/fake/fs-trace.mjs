// 記下伺服器對檔案做了哪些「寫進硬碟」的動作和順序（斷電測不了，改看順序對不對）
import fs from 'node:fs';
const out = process.env.FS_TRACE, names = new Map();
if (out) {
  const { openSync, closeSync, fsyncSync, renameSync, appendFileSync } = fs;
  const note = x => { try { appendFileSync(out, JSON.stringify(x) + '\n'); } catch { } };
  fs.openSync = (p, ...a) => { const fd = openSync(p, ...a); names.set(fd, String(p)); return fd; };
  fs.closeSync = fd => { names.delete(fd); return closeSync(fd); };
  fs.fsyncSync = fd => {
    if (fs.existsSync(out + '.fail') && fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('模擬資料夾存不進硬碟'), { code: 'EIO' }); // 測試放這個檔就讓資料夾同步失敗
    const r = fsyncSync(fd); note({ op: 'fsync', p: names.get(fd) || '' }); return r; };
  fs.renameSync = (a, b) => { const r = renameSync(a, b); note({ op: 'rename', p: String(b), from: String(a) }); return r; };
}
