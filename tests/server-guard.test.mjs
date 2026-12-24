// 檢查 2：外站、轉發、沒帶 x-local 的要求要被擋
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startInstance, prodCaps } from './lib/instance.mjs';

let I;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance();
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});
const TS = { 'tailscale-user-login': 'tester@example.com' }; // 允許名單內的 Tailscale 帳號（＝不是直連本機）

test('本機直連可讀 /api/caps', async () => { assert.equal((await I.get('/api/caps')).status, 200); });
test('Host 不是本機（DNS rebinding）→ 401', async () => {
  assert.equal((await I.get('/api/caps', { headers: { host: 'evil.example:80' } })).status, 401);
});
test('帶轉發標頭（從外面轉進來）沒登入 → 401', async () => {
  assert.equal((await I.get('/api/caps', { headers: { 'x-forwarded-for': '1.2.3.4' } })).status, 401);
});
test('不在允許名單的 Tailscale 帳號 → 401', async () => {
  assert.equal((await I.get('/api/caps', { headers: { 'tailscale-user-login': 'someone@else.com' } })).status, 401);
});
test('錯的 cookie → 401；對的 cookie → 200', async () => {
  const bad = 'bt=' + '0'.repeat(64), good = 'bt=' + I.token;
  assert.equal((await I.get('/api/caps', { headers: { host: 'mac.tail.ts.net', cookie: bad } })).status, 401);
  assert.equal((await I.get('/api/caps', { headers: { host: 'mac.tail.ts.net', cookie: good } })).status, 200);
});
test('密碼打錯 → 401', async () => {
  assert.equal((await I.post('/api/login', { pw: 'wrong' }, { headers: { host: 'mac.tail.ts.net' } })).status, 401);
});

test('非直連：排程、頁面管理沒帶 x-local → 403，帶了才放行', async () => {
  assert.equal((await I.get('/api/caps', { headers: TS })).status, 200, '名單內 Tailscale 帳號本身可以進來');
  assert.equal((await I.get('/api/schedules', { headers: TS })).status, 403);
  assert.equal((await I.post('/api/schedules', { name: 'x' }, { headers: TS })).status, 403);
  assert.equal((await I.post('/api/schedules/delete', { id: 'x' }, { headers: TS })).status, 403);
  assert.equal((await I.post('/api/schedules/run', { id: 'x' }, { headers: TS })).status, 403);
  assert.equal((await I.post('/api/artifacts/state', {}, { headers: TS })).status, 403);
  assert.equal((await I.get('/api/schedules', { headers: { ...TS, 'x-local': '1' } })).status, 200);
});

test('POST 不是 JSON（外站表單能送的格式）→ 415', async () => {
  for (const p of ['/api/send', '/api/pin', '/api/new', '/api/close', '/api/handoff', '/api/stt/warm', '/api/schedules']) {
    const r = await I.req('POST', p, { body: '{"key":"x"}', headers: { 'content-type': 'text/plain' } });
    assert.equal(r.status, 415, p);
    const r2 = await I.req('POST', p, { body: 'key=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(r2.status, 415, p + '（表單）');
  }
});
test('上傳、語音：外站（Sec-Fetch-Site 不是 same-origin）→ 403', async () => {
  for (const site of ['cross-site', 'same-site', 'none']) {
    for (const p of ['/api/upload?name=a.txt', '/api/stt']) {
      const r = await I.req('POST', p, { body: Buffer.from('abc'), headers: { 'sec-fetch-site': site, 'content-type': 'application/octet-stream' } });
      assert.equal(r.status, 403, `${p} ${site}`);
    }
  }
});
test('外站的 JSON POST 會被瀏覽器先問（OPTIONS），伺服器不給跨站許可', async () => {
  const r = await I.req('OPTIONS', '/api/send', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
  assert.equal(r.headers['access-control-allow-origin'], undefined);
  assert.equal(r.headers['access-control-allow-headers'], undefined);
  const g = await I.get('/api/caps', { headers: { origin: 'https://evil.example' } });
  assert.equal(g.headers['access-control-allow-origin'], undefined, '一般回應也不能帶跨站許可');
});

test('允許名單的帳號：從 Tailscale 網址進來照常，別的網域自己加標頭不算登入', async () => {
  const ask = host => I.get('/api/caps', { headers: { ...TS, host } }).then(r => r.status);
  for (const h of ['mac.tail1.ts.net', 'mac.tail1.ts.net:3445', 'localhost:3100']) assert.equal(await ask(h), 200, h);
  for (const h of ['evil.example', 'evil.ts.net.example', 'localhost.evil.example']) assert.equal(await ask(h), 401, h);
});
