// 檢查：供應商 CLI 新版自動測試，回答要「整段就是 OK」才算過（「NOT OK」、夾在錯誤訊息裡的 OK 都不算）
// 不叫真的 CLI：用暫存資料夾裡的假執行檔（--version 回版本號，-p 回 FAKE_REPLY 的內容）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isOkReply, createCliVersions } from '../cli-versions.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgetest-cliver-'));
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } });
const bin = path.join(tmp, 'fake-claude');
fs.writeFileSync(bin, `#!${process.execPath}\nif (process.argv.includes('--version')) { console.log('9.9.9 (Claude Code)'); process.exit(0); }\nprocess.stdout.write(process.env.FAKE_REPLY || '');\n`);
fs.chmodSync(bin, 0o755);

test('isOkReply：整段等於 OK（不分大小寫、可帶前後空白和結尾標點）才算過', () => {
  for (const s of ['OK', 'ok', 'Ok', '  OK  ', 'OK\n', 'OK.', 'OK!', 'OK。', 'OK！', '\nOK.\n', '`OK`', '**OK**', '_OK_', '**OK**.']) assert.equal(isOkReply(s), true, JSON.stringify(s));
  for (const s of ['NOT OK', 'not ok', 'OK, but something failed', 'Error: OK', 'OKAY', 'O K', '', '   ', null, undefined, 'The answer is OK', '**OK', 'OK___', 'OK...', '`OK*']) assert.equal(isOkReply(s), false, JSON.stringify(s));
});

async function selfTestWith(reply) {
  const dataDir = fs.mkdtempSync(path.join(tmp, 'data-'));
  const notes = [];
  const cv = createCliVersions({
    cfg: { versions: { claude: { bin } } }, dataDir,
    accounts: () => [{ id: 'T', provider: 'claude', env: { FAKE_REPLY: reply } }],
    notify: (id, text) => notes.push(text), push: () => { },
    log: { log() { }, warn() { } },
  });
  const st = await cv.handle({ op: 'test', kind: 'claude' });
  return { test: st.kinds.claude.test, notes };
}
test('自動測試：回 OK 算過', async () => {
  const r = await selfTestWith('OK\n');
  assert.equal(r.test.ok, true, r.test.msg);
  assert.equal(r.notes.length, 0);
});
test('自動測試：回「NOT OK」不算過，要通知', async () => {
  const r = await selfTestWith('NOT OK');
  assert.equal(r.test.ok, false);
  assert.match(r.test.msg, /沒照指示回 OK/);
  assert.equal(r.notes.length, 1);
});
test('自動測試：錯誤訊息裡夾一個 OK 也不算過', async () => {
  const r = await selfTestWith('Error: could not reach server, OK button disabled');
  assert.equal(r.test.ok, false);
});
test('自動測試：回空白不算過', async () => {
  const r = await selfTestWith('   ');
  assert.equal(r.test.ok, false);
});

test('額度不足提醒可按版本收起，保留補測和失敗通知', async () => {
  const options = {dataDir:fs.mkdtempSync(path.join(tmp,'skip-')), accounts:()=>[{provider:'gemini',id:'g'}]};
  const cv = createCliVersions({...options, accounts:()=>[]});
  cv._S().latestAt=Date.now();
  const x = cv._S().kinds.gemini = {version:'1.6.0',test:{version:'1.6.0',skip:true,ok:false}};
  const read=()=>createCliVersions(options).items();
  // handle 也會觸發版本偵測，寫入用的實例不接任何真帳號。
  await cv.handle({op:'seen',id:'skip:gemini:0.1.0'});
  assert.equal(read()[0].type,'deferred');
  await cv.handle({op:'seen',id:'skip:gemini:1.6.0'});
  assert.equal(read().length,0);
  assert.equal(x.test.skip,true);
  x.test.skip=false;
  await cv.handle({op:'seen',id:'skip:gemini:1.6.0'});
  assert.equal(read()[0].type,'fail');
  x.version=x.test.version='1.6.1'; x.test.skip=true;
  await cv.handle({op:'seen',id:'skip:gemini:1.6.0'});
  assert.equal(read()[0].type,'deferred');
});
