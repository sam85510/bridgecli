// 檢查：語音轉字選手機或電腦模型
// - 電腦模型能用時 caps.sttInfo.ready=true
// - 語音程式或模型放在外接碟、碟沒接：caps 講「drive」，/api/stt 回 503 code=offline，錯誤講外接碟
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, FAKE } from './lib/instance.mjs';

const ALL = [];
const NODRIVE = '/Volumes/沒接的碟-bridgetest';
const stt = I => I.req('POST', '/api/stt', { body: Buffer.alloc(3000, 7), headers: { 'content-type': 'audio/webm' } });
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); });
after(async () => {
  for (const x of ALL) await x.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('電腦模型能用：sttInfo ready', async () => {
  const I = await startInstance(); ALL.push(I);
  const c = (await I.get('/api/caps')).json;
  assert.equal(c.stt, true);
  assert.deepEqual(c.sttInfo, { setup: true, ready: true, why: '' });
});

test('語音程式放在沒接的外接碟：講 drive，轉字回 offline', async () => {
  const I = await startInstance({ config: { stt: { python: NODRIVE + '/venv/bin/python', model: 'paraformer-zh' } } }); ALL.push(I);
  const c = (await I.get('/api/caps')).json;
  assert.equal(c.stt, false);
  assert.deepEqual(c.sttInfo, { setup: true, ready: false, why: 'drive' });
  const r = await stt(I);
  assert.equal(r.status, 503, r.text);
  assert.equal(r.json.code, 'offline');
  assert.equal(r.json.why, 'drive');
  assert.match(r.json.error, /外接碟/);
});

test('模型資料夾是連到沒接外接碟的連結：講 drive', async () => {
  const I0 = await startInstance(); ALL.push(I0);
  const link = path.join(I0.dirs.tmp, 'model-link');
  fs.symlinkSync(NODRIVE + '/AI模型', link);
  const I = await startInstance({ config: { stt: { python: path.join(FAKE, 'stt-worker.mjs'), model: 'fake', modelDir: link, language: 'zh' } } }); ALL.push(I);
  const c = (await I.get('/api/caps')).json;
  assert.deepEqual(c.sttInfo, { setup: true, ready: false, why: 'drive' });
  assert.equal((await stt(I)).json.code, 'offline');
});

test('沒設定語音模型：setup=false', async () => {
  const I = await startInstance({ config: { stt: { python: null } } }); ALL.push(I);
  const c = (await I.get('/api/caps')).json;
  assert.equal(c.stt, false);
  assert.equal(c.sttInfo.setup, false);
});
