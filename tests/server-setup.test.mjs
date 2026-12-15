// 檢查：第一次打開的引導設定
// /api/setup 回的欄位；Tailscale 沒裝／沒開／沒登入／已登入沒接／已接好；POST /api/setup/tailscale 只准電腦上按、要確認、443 被佔用換 8443；
// setup.wizard=false 不跳；記完成後不跳；都設好的電腦自動當完成。
// 一律用 fake/tsbin/tailscale 假指令（放 PATH 前面），絕不改這台電腦真的 Tailscale。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, FAKE } from './lib/instance.mjs';

const TSBIN = path.join(FAKE, 'tsbin');
const ALL = [];
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); });
after(async () => {
  for (const x of ALL) await x.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

// mode：none（沒裝）、down、nologin、ok；state：一開始的 serve 設定
async function inst(mode, { state = {}, config = {}, login = false, extraEnv = {} } = {}) {
  const I = await startInstance({
    config: ({ dirs }) => ({ setup: mode === 'none' ? { tailscale: '/nonexistent/tailscale' } : {}, ...(typeof config === 'function' ? config({ dirs }) : config) }),
    env: ({ dirs }) => mode === 'none' ? {} : {
      PATH: TSBIN + path.delimiter + process.env.PATH, FAKE_TS_MODE: mode,
      FAKE_TS_STATE: path.join(dirs.tmp, 'ts-state.json'), FAKE_TS_LOG: path.join(dirs.tmp, 'ts-log.jsonl'), ...extraEnv,
    },
  });
  ALL.push(I);
  I.tsState = path.join(I.dirs.tmp, 'ts-state.json');
  I.tsLog = path.join(I.dirs.tmp, 'ts-log.jsonl');
  if (mode !== 'none') fs.writeFileSync(I.tsState, JSON.stringify(typeof state === 'function' ? state(I) : state));
  if (login) fs.writeFileSync(path.join(I.dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'tester@example.com' } }));
  return I;
}
const item = (r, id) => r.items.find(x => x.id === id);
const tsCalls = I => { try { return fs.readFileSync(I.tsLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };

test('/api/setup 回的欄位齊全', async () => {
  const I = await inst('ok');
  const r = await I.get('/api/setup');
  assert.equal(r.status, 200, r.text);
  const j = r.json;
  for (const k of ['wizard', 'done', 'show', 'items', 'core', 'anyAI', 'tailscale', 'phoneUrl', 'port']) assert.ok(k in j, '少欄位 ' + k);
  assert.equal(j.port, I.port);
  for (const id of ['node', 'tmux', 'cli:T', 'workspace', 'ts:installed', 'ts:login', 'ts:serve', 'password', 'push']) {
    const x = item(j, id);
    assert.ok(x, '少一項 ' + id);
    for (const k of ['group', 'ok', 'level', 'title', 'msg']) assert.ok(k in x, id + ' 少 ' + k);
    assert.ok(['ok', 'warn', 'todo'].includes(x.level));
    assert.ok(x.msg.length > 2, id + ' 要有白話原因');
  }
  assert.equal(item(j, 'tmux').ok, true);
  assert.equal(item(j, 'workspace').ok, true);
  assert.equal(item(j, 'password').ok, true, '測試實例有設密碼');
  assert.equal(item(j, 'push').level, 'warn', '測試實例關了通知');
  assert.equal(item(j, 'cli:T').ok, false, '假 claude 沒登入');
  assert.equal(item(j, 'cli:T').login, true, '要顯示去登入');
  // caps 也帶引導狀態
  const caps = (await I.get('/api/caps')).json;
  assert.deepEqual(caps.setup, { wizard: true, done: false });
});

test('Tailscale 沒裝：白話原因、按接上回要裝', async () => {
  const I = await inst('none');
  const j = (await I.get('/api/setup')).json;
  assert.equal(j.tailscale.installed, false);
  assert.equal(item(j, 'ts:installed').ok, false);
  assert.match(item(j, 'ts:installed').msg, /沒裝/);
  assert.ok(item(j, 'ts:installed').link);
  assert.equal(item(j, 'ts:login'), undefined);
  assert.equal(j.show, true);
  const r = await I.post('/api/setup/tailscale', { confirm: true });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.need, 'install');
});

test('Tailscale 有裝沒開', async () => {
  const I = await inst('down');
  const j = (await I.get('/api/setup')).json;
  assert.equal(j.tailscale.installed, true);
  assert.equal(item(j, 'ts:login').ok, false);
  assert.match(item(j, 'ts:login').msg, /沒開/);
  const r = await I.post('/api/setup/tailscale', { confirm: true });
  assert.equal(r.json.need, 'open');
  assert.ok(!tsCalls(I).some(a => a[0] === 'serve' && a.includes('--bg')), '沒開時不能跑 serve');
});

test('Tailscale 沒登入：不跑 serve、回要登入', async () => {
  const I = await inst('nologin');
  const j = (await I.get('/api/setup')).json;
  assert.equal(j.tailscale.installed, true);
  assert.equal(j.tailscale.loggedIn, false);
  assert.match(item(j, 'ts:login').msg, /登入/);
  assert.equal(item(j, 'ts:serve'), undefined);
  const r = await I.post('/api/setup/tailscale', { confirm: true });
  assert.equal(r.json.ok, false);
  assert.equal(r.json.need, 'login');
  assert.ok(!tsCalls(I).some(a => a[0] === 'serve' && a.includes('--bg')), '沒登入時不能跑 serve');
});

test('已登入沒接：要確認、只准電腦上按，按了接 443、回手機網址', async () => {
  const I = await inst('ok');
  let j = (await I.get('/api/setup')).json;
  assert.equal(j.tailscale.loggedIn, true);
  assert.equal(j.tailscale.served, false);
  assert.equal(item(j, 'ts:serve').action, 'tailscale');
  // 沒確認
  let r = await I.post('/api/setup/tailscale', {});
  assert.equal(r.status, 400);
  // 從 Tailscale 轉發進來（手機）：擋
  r = await I.post('/api/setup/tailscale', { confirm: true }, { headers: { 'tailscale-user-login': 'tester@example.com' } });
  assert.equal(r.status, 403);
  assert.ok(!tsCalls(I).some(a => a.includes('--bg')), '被擋時不能跑 serve');
  r = await I.post('/api/setup/tailscale', { confirm: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, true, r.text);
  assert.equal(r.json.url, 'https://test-mac.tailtest.ts.net');
  const call = tsCalls(I).find(a => a.includes('--bg'));
  assert.deepEqual(call, ['serve', '--bg', '--https=443', `http://localhost:${I.port}`]);
  j = (await I.get('/api/setup')).json;
  assert.equal(j.tailscale.served, true);
  assert.equal(j.phoneUrl, 'https://test-mac.tailtest.ts.net');
  // 再按一次：不重跑
  const n = tsCalls(I).filter(a => a.includes('--bg')).length;
  r = await I.post('/api/setup/tailscale', { confirm: true });
  assert.equal(r.json.already, true);
  assert.equal(tsCalls(I).filter(a => a.includes('--bg')).length, n);
});

test('443 被別的程式佔用：改接 8443、不蓋掉', async () => {
  const other = { TCP: { 443: { HTTPS: true } }, Web: { 'test-mac.tailtest.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } };
  const I = await inst('ok', { state: other });
  const r = await I.post('/api/setup/tailscale', { confirm: true });
  assert.equal(r.json.ok, true, r.text);
  assert.equal(r.json.url, 'https://test-mac.tailtest.ts.net:8443');
  const s = JSON.parse(fs.readFileSync(I.tsState, 'utf8'));
  assert.equal(s.Web['test-mac.tailtest.ts.net:443'].Handlers['/'].Proxy, 'http://127.0.0.1:3000', '原本的不能被蓋掉');
});

test('Tailscale 還沒開 HTTPS：回啟用連結', async () => {
  const I = await inst('ok', { extraEnv: { FAKE_TS_NEEDENABLE: '1' } });
  const r = await I.post('/api/setup/tailscale', { confirm: true });
  assert.equal(r.json.ok, false);
  assert.equal(r.json.need, 'enable');
  assert.equal(r.json.link, 'https://login.tailscale.com/f/serve?node=fake123');
});

test('已接好（別的 https 埠指到本伺服器也算）＋都設好：自動當完成、不跳', async () => {
  const I = await inst('ok', { login: true, state: I => ({ TCP: { 3445: { HTTPS: true } }, Web: { ['test-mac.tailtest.ts.net:3445']: { Handlers: { '/': { Proxy: `http://127.0.0.1:${I.port}` } } } } }) });
  const j = (await I.get('/api/setup')).json;
  assert.equal(j.tailscale.served, true);
  assert.equal(j.phoneUrl, 'https://test-mac.tailtest.ts.net:3445');
  assert.equal(item(j, 'cli:T').ok, true);
  assert.equal(j.core, true);
  assert.equal(j.show, false);
  assert.equal(j.done.how, 'auto');
  assert.equal((await I.get('/api/caps')).json.setup.done, true);
});

test('setup.wizard=false 不跳；記完成後不跳', async () => {
  const A = await inst('none', { config: { setup: { wizard: false, tailscale: '/nonexistent/tailscale' } } });
  const a = (await A.get('/api/setup')).json;
  assert.equal(a.wizard, false);
  assert.equal(a.show, false);
  assert.ok(a.items.length > 5, '關掉引導還是查得到狀態');
  const B = await inst('nologin');
  assert.equal((await B.get('/api/setup')).json.show, true);
  const d = await B.post('/api/setup/done', { skip: true });
  assert.equal(d.json.done.how, 'skip');
  assert.equal((await B.get('/api/setup')).json.show, false);
});
