// 檢查：共用 Chrome「讓 AI 用 Chrome 不再每次問」（各帳號連 Chrome 不用每次按允許）
// 程式自己從 Chrome 的 Local Storage（LevelDB）讀 Playwright 擴充的通行碼，存成只有本人讀得到的檔；回應裡不能出現通行碼
// 假 HOME、假 Chrome 資料夾（自己做 .ldb 和 .log），不碰這台真的 Chrome；不碰正式機 3100
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps } from './lib/instance.mjs';

const EXT = 'mmlmfjhmonkocbjadbfplnigmagldckm';
const OLD = 'A'.repeat(43), NEW = 'b_-9'.repeat(10) + 'xyz';
let I, ldbDir, tokenFile;

const varint = n => { const o = []; while (n >= 0x80) { o.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); } o.push(n); return Buffer.from(o); };
const lsKey = name => Buffer.from(`_chrome-extension://${EXT}\u0000\u0001${name}`, 'latin1');
const lsVal = v => Buffer.concat([Buffer.from([1]), Buffer.from(v, 'latin1')]);
function block(entries) { // 一個 restart、不共用前綴
  const parts = entries.map(([k, v]) => Buffer.concat([varint(0), varint(k.length), varint(v.length), k, v]));
  return Buffer.concat([...parts, Buffer.alloc(4), Buffer.from([1, 0, 0, 0])]);
}
function ikey(k, seq, type = 1) { const t = Buffer.alloc(8); t.writeBigUInt64LE((BigInt(seq) << 8n) | BigInt(type)); return Buffer.concat([k, t]); }
function ldb(entries) { // 資料區塊用 snappy（全是原文段）壓，索引區塊不壓
  const raw = block(entries);
  const snap = Buffer.concat([varint(raw.length), ...(() => { const out = []; for (let i = 0; i < raw.length; i += 60) { const c = raw.subarray(i, i + 60); out.push(Buffer.from([(c.length - 1) << 2]), c); } return out; })()]);
  const data = Buffer.concat([snap, Buffer.from([1, 0, 0, 0, 0])]);
  const idx = block([[entries.at(-1)[0], Buffer.concat([varint(0), varint(snap.length)])]]);
  const idxOff = data.length, footer = Buffer.alloc(48);
  Buffer.concat([varint(0), varint(0), varint(idxOff), varint(idx.length)]).copy(footer);
  return Buffer.concat([data, idx, Buffer.from([0, 0, 0, 0, 0]), footer]);
}
function wal(seq, key, val) {
  const b = Buffer.concat([Buffer.alloc(12), Buffer.from([1]), varint(key.length), key, varint(val.length), val]);
  b.writeBigUInt64LE(BigInt(seq), 0); b.writeUInt32LE(1, 8);
  const h = Buffer.alloc(7); h.writeUInt16LE(b.length, 4); h[6] = 1;
  return Buffer.concat([h, b]);
}

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({
    env: ({ dirs }) => ({ HOME: dirs.tmp }),
    config: ({ dirs }) => {
      const prof = path.join(dirs.tmp, 'Library/Application Support/Google/Chrome/Default');
      fs.mkdirSync(path.join(prof, 'Extensions', EXT, '0.7.0_0'), { recursive: true });
      ldbDir = path.join(prof, 'Local Storage', 'leveldb'); fs.mkdirSync(ldbDir, { recursive: true });
      tokenFile = path.join(dirs.data, 'playwright-token');
      return { claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: path.join(dirs.tmp, 'nope'), args: [], configDir: dirs.cfg }] },
        codex: { enabled: false }, gemini: { enabled: false }, browser: { shared: { enabled: true, profile: 'Default' } } };
    },
  });
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('Chrome 裡還沒有通行碼：打開會說要先按一次允許，不建檔', async () => {
  const r = await I.post('/api/shared', { noAsk: true });
  assert.equal(r.status, 400, r.text);
  assert.match(r.json.error, /允許/);
  assert.ok(!fs.existsSync(tokenFile));
  assert.equal((await I.get('/api/shared')).json.noAsk, false);
});

test('打開：讀到最新那筆（.log 比 .ldb 新）、存成 0600、回應不帶通行碼；關掉：刪檔', async () => {
  fs.writeFileSync(path.join(ldbDir, '000005.ldb'), ldb([[ikey(Buffer.from('_chrome://x\u0000\u0001y', 'latin1'), 3), lsVal('不是這個')], [ikey(lsKey('auth-token'), 7), lsVal(OLD)]]));
  fs.writeFileSync(path.join(ldbDir, '000009.log'), wal(20, lsKey('auth-token'), lsVal(NEW)));
  let r = await I.post('/api/shared', { noAsk: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.noAsk, true);
  assert.ok(!r.text.includes(NEW) && !r.text.includes(OLD), '回應裡沒有通行碼');
  assert.equal(fs.readFileSync(tokenFile, 'utf8'), NEW);
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  r = await I.post('/api/shared', { noAsk: false });
  assert.equal(r.json.noAsk, false);
  assert.ok(!fs.existsSync(tokenFile));
});

test('只有 .ldb（snappy 壓過）也讀得到', async () => {
  fs.unlinkSync(path.join(ldbDir, '000009.log'));
  const r = await I.post('/api/shared', { noAsk: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(fs.readFileSync(tokenFile, 'utf8'), OLD);
  await I.post('/api/shared', { noAsk: false });
});
