// 檢查：/api/compact（自動壓縮設定）
// GET 讀這個帳號 settings.json 的 autoCompactEnabled、modelSettings.<模型>.autoCompactWindow；POST 開／關只動 autoCompactEnabled 一個欄位、先備份、符號連結照留
// 假 HOME、假帳號設定資料夾，不碰這台真的設定；不碰正式機 3100
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps } from './lib/instance.mjs';

let I, real, link, cfgB;
const KEY = 'T:11111111-2222-3333-4444-555555555555';
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({
    env: ({ dirs }) => ({ HOME: dirs.tmp }),
    config: ({ dirs }) => {
      // 測試帳 T 的 settings.json 是符號連結，連到另一個資料夾的真檔；B 帳也連到同一份（好幾個帳號共用一份設定）
      const shared = path.join(dirs.tmp, 'shared'); fs.mkdirSync(shared, { recursive: true });
      cfgB = path.join(dirs.tmp, 'cfg-b'); fs.mkdirSync(path.join(cfgB, 'projects'), { recursive: true });
      real = path.join(shared, 'settings.json');
      fs.writeFileSync(real, JSON.stringify({ env: { A: '1' }, modelSettings: { 'claude-opus-5-5': { effortLevel: 'medium', autoCompactWindow: 350000 }, 'claude-haiku-5-5': { autoCompactWindow: 'auto' } } }, null, 2));
      link = path.join(dirs.cfg, 'settings.json');
      fs.symlinkSync(real, link); fs.symlinkSync(real, path.join(cfgB, 'settings.json'));
      return { claude: { chrome: false, defaultAccountId: 'T', accounts: [
        { id: 'T', label: '測試帳', command: path.join(dirs.tmp, 'nope'), args: [], configDir: dirs.cfg },
        { id: 'B', label: '測試帳2', command: path.join(dirs.tmp, 'nope'), args: [], configDir: cfgB }] } };
    },
  });
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('讀：開著、opus 是 350000、haiku 是 auto、沒寫的模型是 auto；共用同一份的帳號都列出來', async () => {
  let r = await I.get('/api/compact?key=' + encodeURIComponent(KEY) + '&model=claude-opus-5-5');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.enabled, true);
  assert.equal(r.json.window, 350000);
  assert.deepEqual(r.json.shared, ['測試帳', '測試帳2']);
  assert.deepEqual(r.json.windows, ['auto', '200k', '350k', '500k', '1m']);
  r = await I.get('/api/compact?key=' + encodeURIComponent(KEY) + '&model=claude-haiku-5-5');
  assert.equal(r.json.window, 'auto');
  r = await I.get('/api/compact?key=' + encodeURIComponent(KEY) + '&model=claude-sonnet-5-5[1m]');
  assert.equal(r.json.window, 'auto');
  assert.equal(r.json.model, 'claude-sonnet-5-5');
});

test('關：只多 autoCompactEnabled:false、其他欄位照原樣、符號連結還在、有備份；開：拿掉欄位回到原檔', async () => {
  const before = fs.readFileSync(real, 'utf8');
  let r = await I.post('/api/compact', { key: KEY, model: 'claude-opus-5-5', enabled: false });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.enabled, false);
  assert.ok(fs.lstatSync(link).isSymbolicLink(), '符號連結沒被換成一般檔');
  const now = JSON.parse(fs.readFileSync(real, 'utf8'));
  assert.equal(now.autoCompactEnabled, false);
  delete now.autoCompactEnabled;
  assert.deepEqual(now, JSON.parse(before), '其他欄位沒動');
  const bk = path.join(I.dirs.data, 'settings-backup');
  const files = fs.readdirSync(bk);
  assert.equal(files.length, 1);
  assert.equal(fs.readFileSync(path.join(bk, files[0]), 'utf8'), before, '備份是改之前那份');
  // 從 B 帳讀到的也是關（同一份）
  assert.equal((await I.get('/api/compact?key=' + encodeURIComponent('B:11111111-2222-3333-4444-555555555555'))).json.enabled, false);
  // 已經是關再關：不寫、不多備份
  await I.post('/api/compact', { key: KEY, enabled: false });
  assert.equal(fs.readdirSync(bk).length, 1);
  r = await I.post('/api/compact', { key: KEY, enabled: true });
  assert.equal(r.json.enabled, true);
  assert.equal(fs.readFileSync(real, 'utf8'), before, '開回來跟原檔一字不差');
});

test('擋：沒說開關、壞掉的設定檔不寫、Codex／不存在的帳號', async () => {
  assert.equal((await I.post('/api/compact', { key: KEY })).status, 400);
  const keep = fs.readFileSync(real, 'utf8');
  fs.writeFileSync(real, '{ 壞掉');
  const r = await I.post('/api/compact', { key: KEY, enabled: false });
  assert.equal(r.status, 400); assert.match(r.json.error, /讀不懂/);
  assert.equal(fs.readFileSync(real, 'utf8'), '{ 壞掉', '壞檔沒被蓋掉');
  fs.writeFileSync(real, keep);
  assert.equal((await I.get('/api/compact?key=X:abc')).status, 400);
  assert.equal((await I.get('/api/compact?key=nope:abc')).status, 400);
});
