import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';

const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function fixture(onLine, fetch) {
  const source = page.match(/async function api\([\s\S]*?\n}/)?.[0];
  assert.ok(source);
  const calls = [];
  const api = Function('navigator', 'fetch', 'setOffline', source + '\nreturn api')(
    { onLine }, fetch, (...args) => calls.push(args));
  return { api, calls };
}

const timeout = async () => { throw Object.assign(new Error(), { name: 'AbortError' }); };

// 電腦忙到逾時曾被誤判為斷線，手機會跳出連不到電腦。
test('手機在線遇到 AbortError 只說電腦在忙', async () => {
  const { api, calls } = fixture(true, timeout);
  await assert.rejects(api('/api/list'), { message: /^電腦在忙/ });
  assert.deepEqual(calls, []);
});

// 若把所有逾時都當成電腦忙，手機真的沒網路時會漏報。
test('手機離線時仍顯示斷線原因', async () => {
  const { api, calls } = fixture(false, timeout);
  await assert.rejects(api('/api/list'), /連不到電腦/);
  assert.equal(calls[0][0], true);
  assert.match(calls[0][1], /手機沒有網路/);
});

// 回應傳到一半中斷，殘缺清單會讓整頁卡死。
test('成功狀態但 JSON 不完整時拒絕更新並標記連線不穩', async () => {
  const { api, calls } = fixture(true, async () => ({
    status: 200, ok: true, json: async () => JSON.parse('[')
  }));
  await assert.rejects(api('/api/list'), /連線不穩/);
  assert.equal(calls[0][0], true);
});

// 換家處理較久，任一入口沿用短時限都會提前報錯。
test('兩個換家入口都至少等待 90 秒', () => {
  const calls = [...page.matchAll(/\bapi\s*\(\s*['"]\/api\/switch['"]\s*,/g)];
  assert.ok(calls.length >= 2);
  for (const call of calls) {
    const args = page.slice(call.index + call[0].length);
    const ms = args.match(/^\s*\{[^{}]*\}\s*,\s*(\d[\d_]*)\s*\)/)?.[1];
    assert.ok(ms && Number(ms.replaceAll('_', '')) >= 90000, args.slice(0, 100));
  }
});

// 清除私人文字曾刪掉附件副檔名的括號，語法錯誤會讓整頁無法操作。
test('每段 script 都能編譯，附件名稱確實呼叫 pop()', () => {
  const scripts = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)];
  assert.equal(scripts.length, (page.match(/<script\b/gi) || []).length);
  assert.ok(scripts.some(([, code]) => /a\.name\.split\(['"]\.['"]\)\.pop\(\)/.test(code)));
  for (const [i, [, code]] of scripts.entries()) {
    new Script(code, { filename: 'index.html#script-' + (i + 1) });
  }
});
