// 網頁打開通知時送的「測試推播」只送給按鈴鐺的那一台（以前會發給所有裝置，別台手機也跟著跳）
// 推播網址全部指到這支自己開的假推播伺服器（只聽 127.0.0.1），不碰正式推播名單、不打 3100（只 GET 看它活著）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { startInstance, prodCaps, BRIDGE } from './lib/instance.mjs';

let I, fake, hits = [], base;
const keys = () => {
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  return { p256dh: e.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
};

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  fake = http.createServer((q, s) => { hits.push(q.url); q.resume(); q.on('end', () => { s.writeHead(201); s.end(); }); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${fake.address().port}`;
  I = await startInstance({ config: ({ dirs }) => ({ push: { enabled: true, dataDir: path.join(dirs.data, 'push'), testMode: 'broadcast' } }) });
  fs.writeFileSync(path.join(I.dirs.data, 'push', 'push-subs.json'), JSON.stringify(['/apple/phone1', '/apple/phone2', '/fcm/send/MAC1'].map(p => ({ endpoint: base + p, keys: keys() }))));
});
after(async () => {
  await I?.stop();
  fake?.close();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('帶自己的 endpoint：只送那一台，別台不跳', async () => {
  hits = [];
  const r = await I.post('/api/push/test', { endpoint: base + '/apple/phone2' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results, [201]);
  assert.deepEqual(hits, ['/apple/phone2']);
});
test('沒帶 endpoint：不送、回清楚的錯（不會退回發給全部）', async () => {
  hits = [];
  const r = await I.post('/api/push/test', {});
  assert.equal(r.status, 400);
  assert.match(r.json.error, /訂閱/);
  assert.deepEqual(hits, []);
});
test('endpoint 不在名單：不送、回 404', async () => {
  hits = [];
  const r = await I.post('/api/push/test', { endpoint: base + '/apple/someone-else' });
  assert.equal(r.status, 404);
  assert.deepEqual(hits, []);
});
test('網頁送測試時有帶自己的 endpoint（開通知、按「送一則測試」兩處）', async () => {
  const html = fs.readFileSync(path.join(BRIDGE, 'public', 'index.html'), 'utf8');
  assert.ok(!/api\('\/api\/push\/test', \{\}\)/.test(html), '不能再送空的 {}');
  assert.match(html, /api\('\/api\/push\/test', \{ endpoint: sub\.endpoint \}\)/);
  assert.match(html, /api\('\/api\/push\/test', \{ endpoint \}\)/);
});
