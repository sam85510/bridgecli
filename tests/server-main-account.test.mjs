// 主帳號可以選任何一家（Claude、Codex、Gemini）：主帳號做成設定（config mainAccountId＋設定頁 POST /api/main）
// 沒選＝照舊（Claude 預設帳號）；選了別家（例 Codex）→ 開新對話預設用它、用量排第一、交接單不派給它；換回「預設」恢復。
// 只在測試實例測（假 claude、假 codex 執行檔、暫存資料夾），不碰正式機（3100 只 GET 看它活著）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, FAKE } from './lib/instance.mjs';

let I, J;
const lim = p => JSON.stringify({ limits: [{ kind: 'seven_day', percentUsed: p }], at: new Date().toISOString() });
function cfg({ dirs }) {
  const cfgU = path.join(dirs.tmp, 'claude-cfg-u');
  fs.mkdirSync(path.join(cfgU, 'sessions'), { recursive: true });
  const u = n => { const f = path.join(dirs.tmp, n + '.json'); return f; };
  fs.writeFileSync(u('uT'), lim(10)); fs.writeFileSync(u('uU'), lim(20)); fs.writeFileSync(u('uX'), lim(30));
  fs.mkdirSync(path.join(dirs.tmp, 'codex-home'), { recursive: true });
  fs.mkdirSync(path.join(dirs.data, 'tickets'), { recursive: true });
  return {
    claude: { chrome: false, defaultAccountId: 'T', accounts: [
      { id: 'T', label: '測試帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: dirs.cfg },
      { id: 'U', label: '帳U', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: cfgU },
    ] },
    codex: { enabled: true, id: 'X', label: 'Codex', command: path.join(FAKE, 'cli.mjs'), home: path.join(dirs.tmp, 'codex-home') },
    usage: { sources: [{ label: '測試帳', file: u('uT') }, { label: '帳U', file: u('uU') }, { label: 'Codex', file: u('uX') }], auto: false, extra: false },
    handoff: { tickets: { format: 'markdown-sidecar', directory: path.join(dirs.data, 'tickets'), accounts: ['U', 'X'], defaultAccountId: 'X' }, toDesktop: [], fromDesktop: { claude: true } },
  };
}
const caps = async (inst = I) => (await inst.get('/api/caps')).json;
const usageNames = async (inst = I) => (await inst.get('/api/usage')).json.usage.map(x => x.name);

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({ config: cfg });
  J = await startInstance({ config: o => ({ ...cfg(o), mainAccountId: 'X' }) }); // 只寫在 config 的情況
});
after(async () => {
  await I?.stop(); await J?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('沒選：照舊用 Claude 預設帳號（T），用量照設定檔順序，交接單照設定', async () => {
  const c = await caps();
  assert.equal(c.mainSet, false);
  assert.equal(c.mainAccountId, 'T');
  assert.equal(c.defaultAccountId, 'T');
  assert.equal(c.baseAccountId, 'T');
  assert.deepEqual(await usageNames(), ['測試帳', '帳U', 'Codex']);
  assert.deepEqual(c.tickets.accountIds, ['U', 'X']);
  assert.equal(c.tickets.defaultAccountId, 'X');
});
test('設定頁選 Codex：開新對話預設 Codex、用量 Codex 排第一、交接單不派給 Codex；存進 prefs.json', async () => {
  const r = await I.post('/api/main', { id: 'X' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { mainAccountId: 'X', mainSet: true });
  const c = await caps();
  assert.equal(c.mainSet, true);
  assert.equal(c.mainAccountId, 'X');
  assert.equal(c.defaultAccountId, 'X', '網頁開新對話那排預設 Codex');
  assert.equal(c.baseAccountId, 'T', '「預設」那顆還是寫 Claude 預設帳號');
  assert.deepEqual(await usageNames(), ['Codex', '測試帳', '帳U'], '用量圓環 Codex 排第一');
  assert.deepEqual(c.tickets.accountIds, ['U'], '交接單不派給主帳號自己');
  assert.equal(c.tickets.defaultAccountId, 'U');
  assert.equal(JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'prefs.json'), 'utf8')).mainAccountId, 'X');
});
test('選 Claude 的帳U：/api/new 沒指定帳號就用帳U 開', async () => {
  assert.equal((await I.post('/api/main', { id: 'U' })).status, 200);
  assert.deepEqual(await usageNames(), ['帳U', '測試帳', 'Codex']);
  const r = await I.post('/api/new', { section: 'ws', text: '主帳號開的' });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.name, /^bridgecli-U-/, '用主帳號（帳U）開：' + r.json.name);
  try { I.tmux('kill-session', '-t', r.json.name); } catch { }
});
test('不能開的帳號、亂寫的代號不能當主帳號；空的＝回到預設', async () => {
  assert.equal((await I.post('/api/main', { id: 'NOPE' })).status, 400);
  assert.equal((await I.post('/api/main', { id: 'G' })).status, 400, 'Gemini 沒啟用，不能選');
  assert.equal((await caps()).mainAccountId, 'U', '選失敗不改');
  const r = await I.post('/api/main', { id: '' });
  assert.deepEqual(r.json, { mainAccountId: 'T', mainSet: false });
  assert.deepEqual(await usageNames(), ['測試帳', '帳U', 'Codex']);
  assert.deepEqual((await caps()).tickets.accountIds, ['U', 'X']);
});
test('只寫在 config（mainAccountId: "X"）也算；設定頁選了以設定頁為準', async () => {
  let c = await caps(J);
  assert.equal(c.mainSet, true);
  assert.equal(c.defaultAccountId, 'X');
  assert.deepEqual(await usageNames(J), ['Codex', '測試帳', '帳U']);
  await J.post('/api/main', { id: 'T' });
  c = await caps(J);
  assert.equal(c.defaultAccountId, 'T');
  assert.deepEqual(await usageNames(J), ['測試帳', '帳U', 'Codex']);
});
