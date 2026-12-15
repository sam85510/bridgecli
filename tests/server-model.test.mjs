// 檢查：對話右上角的模型按鈕
// /api/msgs 多回 model（存檔最後一則 assistant 的 message.model）和 modelName（給按鈕顯示的短名）
// <synthetic> 這種不是真模型的要跳過；沒有回覆過的對話回空字串（按鈕顯示「模型」）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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

const ts = () => new Date().toISOString();
const user = (sid, t) => ({ type: 'user', sessionId: sid, timestamp: ts(), message: { role: 'user', content: t } });
const ai = (sid, model, t = '好') => ({ type: 'assistant', sessionId: sid, timestamp: ts(), message: { role: 'assistant', model, content: [{ type: 'text', text: t }] } });

async function msgsFor(lines) {
  const sid = crypto.randomUUID(), cwd = I.dirs.ws;
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), lines(sid).map(x => JSON.stringify(x)).join('\n') + '\n');
  const r = await I.get('/api/msgs?key=' + encodeURIComponent('T:' + sid));
  assert.equal(r.status, 200, r.text);
  return r.json;
}

test('存檔最後一則是 Sonnet：API 回 claude-sonnet-5-5、短名 Sonnet 5.5', async () => {
  const j = await msgsFor(sid => [user(sid, '你好'), ai(sid, 'claude-opus-5-5'), user(sid, '換一下'), ai(sid, 'claude-sonnet-5-5')]);
  assert.equal(j.model, 'claude-sonnet-5-5');
  assert.equal(j.modelName, 'Sonnet 5.5');
});

test('最後一則是 <synthetic>：往前找真的模型', async () => {
  const j = await msgsFor(sid => [user(sid, '你好'), ai(sid, 'claude-opus-5-5'), ai(sid, '<synthetic>', 'API Error')]);
  assert.equal(j.model, 'claude-opus-5-5');
  assert.equal(j.modelName, 'Opus 5.5');
});

test('舊型號名字（日期、版本在前面）也排得出短名', async () => {
  assert.equal((await msgsFor(sid => [user(sid, 'a'), ai(sid, 'claude-3-5-haiku-20241022')])).modelName, 'Haiku 3.5');
  assert.equal((await msgsFor(sid => [user(sid, 'a'), ai(sid, 'claude-sonnet-4-5-20250929')])).modelName, 'Sonnet 4.5');
  assert.equal((await msgsFor(sid => [user(sid, 'a'), ai(sid, 'claude-fable-5-2')])).modelName, 'Fable 5.2');
});

test('還沒有回覆：model 空字串', async () => {
  const j = await msgsFor(sid => [user(sid, '你好')]);
  assert.equal(j.model, '');
  assert.equal(j.modelName, '');
});
