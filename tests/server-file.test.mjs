// 檢查 1：/api/file 只開放該開的檔（12/7 做「點訊息裡的檔直接看」時定的規則）
// 擋：家目錄外、隱藏資料夾、符號連結繞進隱藏夾、.. 繞路、設定檔／密碼檔本身（含大小寫換一下）
// 放：家目錄內正常檔、工作區、上傳區（就算在家目錄外或隱藏夾）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startInstance, prodCaps } from './lib/instance.mjs';

let I, F = {};
const q = p => '/api/file?p=' + encodeURIComponent(p);

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance();
  const { run, ws, outside, legacy, data } = I.dirs;
  const w = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
  F.ok = w(path.join(run, 'ok.txt'), '正常檔內容');
  F.html = w(path.join(run, 'page.html'), '<h1>hi</h1>');
  F.hidden = w(path.join(run, '.secret', 'a.txt'), '隱藏夾的檔');
  F.sub = path.join(run, 'sub'); fs.mkdirSync(F.sub);
  F.dirTxt = path.join(run, 'folder.txt'); fs.mkdirSync(F.dirTxt);
  F.sh = w(path.join(run, 'run.sh'), 'echo hi');
  F.link = path.join(run, 'link.txt'); fs.symlinkSync(F.hidden, F.link);
  F.linkDir = path.join(run, 'linkdir'); fs.symlinkSync(path.join(run, '.secret'), F.linkDir);
  F.linkOut = path.join(run, 'out-link.txt'); fs.symlinkSync(path.join(outside, 'x.txt'), F.linkOut);
  F.outside = w(path.join(outside, 'x.txt'), '家目錄外的檔');
  F.ws = w(path.join(ws, 'w.txt'), '工作區的檔');
  F.legacy = w(path.join(legacy, 'old.txt'), '舊上傳區（隱藏夾）的檔');
  F.dataOther = w(path.join(data, 'other.txt'), '資料夾裡別的檔');
  F.caseInsensitive = fs.existsSync(path.join(run, 'OK.TXT'));
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('正常檔可讀、內容對、支援 Range', async () => {
  const r = await I.get(q(F.ok));
  assert.equal(r.status, 200);
  assert.equal(r.text, '正常檔內容');
  assert.match(r.headers['content-type'], /text\/plain/);
  const rr = await I.get(q(F.ok), { headers: { range: 'bytes=0-2' } });
  assert.equal(rr.status, 206);
  assert.equal(rr.buf.length, 3);
});
test('網頁檔加沙盒標頭（碰不到BridgeCLI ）', async () => {
  const r = await I.get(q(F.html));
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'] || '', /sandbox/);
});
test('工作區的檔可讀', async () => { assert.equal((await I.get(q(F.ws))).status, 200); });

test('家目錄外 → 拒', async () => { assert.equal((await I.get(q(F.outside))).status, 403); });
test('隱藏資料夾 → 拒', async () => { assert.equal((await I.get(q(F.hidden))).status, 403); });
test('符號連結（檔）指到隱藏夾 → 拒', async () => { assert.equal((await I.get(q(F.link))).status, 403); });
test('符號連結（資料夾）指到隱藏夾 → 拒', async () => { assert.equal((await I.get(q(path.join(F.linkDir, 'a.txt')))).status, 403); });
test('符號連結指到家目錄外 → 拒', async () => { assert.equal((await I.get(q(F.linkOut))).status, 403); });
test('用 .. 繞進隱藏夾 → 拒', async () => {
  assert.equal((await I.get(q(F.sub + '/../.secret/a.txt'))).status, 403);
});
test('用 .. 繞到家目錄外 → 拒', async () => {
  const up = '/..'.repeat(F.sub.split('/').length + 2);
  assert.equal((await I.get(q(F.sub + up + F.outside))).status, 403);
});
test('上傳區/.. 繞到資料夾別的檔 → 拒', async () => {
  assert.equal((await I.get(q(path.join(I.dirs.data, 'uploads') + '/../other.txt'))).status, 403);
});
test('不是 / 開頭、不支援的副檔名、資料夾 → 拒', async () => {
  assert.equal((await I.get(q('ok.txt'))).status, 400);
  assert.equal((await I.get(q(F.sh))).status, 400);
  assert.equal((await I.get(q(F.dirTxt))).status, 400);
});
test('設定檔本身（config.json）、密碼檔 → 拒', async () => {
  assert.equal((await I.get(q(I.files.config))).status, 403);
  assert.equal((await I.get(q(I.files.pw))).status, 403);
});
test('config.sam.json 本身 → 拒（檔案不存在就跳過）', async t => {
  const real = path.resolve(path.dirname(I.files.config), '..', '..', 'config.sam.json');
  if (!fs.existsSync(real)) return t.skip('交接資料夾裡沒有 config.sam.json');
  assert.equal((await I.get(q(real))).status, 403);
});
test('副檔名大小寫：設定檔換成大寫檔名也要拒（Mac 磁碟不分大小寫）', async t => {
  if (!F.caseInsensitive) return t.skip('這台磁碟分大小寫，換大寫就是另一個檔');
  const dir = path.dirname(I.files.config);
  const leaks = [];
  for (const name of ['CONFIG.JSON', 'config.JSON', 'Config.Json', '密碼.TXT']) {
    const r = await I.get(q(path.join(dir, name)));
    if (r.status !== 403) leaks.push(`${name} → ${r.status}${r.status === 200 ? '（內容被讀出來了）' : ''}`);
  }
  assert.deepEqual(leaks, [], '換大小寫就讀得到設定檔／密碼檔');
});
test('副檔名大寫的一般檔照常可讀', async t => {
  if (!F.caseInsensitive) return t.skip('磁碟分大小寫');
  assert.equal((await I.get(q(F.ok.replace(/\.txt$/, '.TXT')))).status, 200);
});
test('上傳區例外：上傳的檔在家目錄外也讀得到；檔名帶 ../ 也只會落在上傳區', async () => {
  const up = await I.post('/api/upload?name=' + encodeURIComponent('../../evil name.txt'), Buffer.from('上傳的內容'), { headers: { 'content-type': 'application/octet-stream' } });
  assert.equal(up.status, 200, up.text);
  const p = up.json.path;
  assert.ok(p.startsWith(path.join(I.dirs.data, 'uploads') + '/'), '上傳檔要在上傳區：' + p);
  assert.ok(!path.basename(p).includes('/'));
  const r = await I.get(q(p));
  assert.equal(r.status, 200);
  assert.equal(r.text, '上傳的內容');
});
test('舊上傳區（隱藏資料夾）例外可讀', async () => {
  assert.equal((await I.get(q(F.legacy))).status, 200);
});

// 帶種子的亂數路徑：獨立算一次「應該」的結果（用系統的真路徑，大小寫照磁碟上的），跟伺服器比
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const TYPES = new Set('png jpg jpeg gif webp heic svg mp4 mov m4v webm mp3 m4a wav pdf html htm txt md srt json csv'.split(' '));
function expected(p) {
  const ext = (p.split('.').pop() || '').toLowerCase();
  if (!p.startsWith('/') || !TYPES.has(ext)) return 400;
  let real; try { real = fs.realpathSync.native(p); } catch { return 404; }
  const canon = f => { try { return fs.realpathSync.native(f); } catch { return null; } };
  const secrets = [I.files.config, I.files.pw].map(canon);
  if (secrets.includes(real)) return 403;
  const ups = [path.join(I.dirs.data, 'uploads'), I.dirs.legacy].map(canon).filter(Boolean);
  const roots = [os.homedir(), I.dirs.ws].map(canon);
  const ok = ups.some(d => real.startsWith(d + '/')) || (roots.some(d => real.startsWith(d + '/')) && !real.split('/').some(s => s.startsWith('.')));
  if (!ok) return 403;
  return fs.statSync(real).isFile() ? 200 : 400;
}
test('亂數路徑 300 組：伺服器結果跟獨立算的一樣（設定檔大小寫另一項測）', async () => {
  const seed = Number(process.env.TEST_SEED || 20261209);
  const R = rng(seed), pick = a => a[Math.floor(R() * a.length)];
  const bases = [I.dirs.run, F.sub, path.join(I.dirs.run, '.secret'), F.linkDir, I.dirs.ws, I.dirs.outside, I.dirs.legacy, path.join(I.dirs.data, 'uploads'), I.dirs.data];
  const mids = ['..', '.', '', 'sub', '.secret', 'linkdir', 'SUB', 'nope'];
  const names = ['ok.txt', 'ok.TXT', 'a.txt', 'link.txt', 'out-link.txt', 'x.txt', 'w.txt', 'old.txt', 'other.txt', 'nope.txt', 'run.sh', 'page.html', 'folder.txt', 'ok.Md'];
  const fails = [];
  for (let i = 0; i < 300; i++) {
    const segs = [pick(bases)];
    const n = Math.floor(R() * 4);
    for (let k = 0; k < n; k++) segs.push(pick(mids));
    segs.push(pick(names));
    const p = segs.join('/');
    const want = expected(p);
    const got = (await I.get(q(p))).status;
    if (got !== want) fails.push(`${p} → 伺服器 ${got}、應該 ${want}`);
  }
  assert.deepEqual(fails, [], `種子 ${seed}（重跑：TEST_SEED=${seed} node --test tests/server-file.test.mjs）`);
});
