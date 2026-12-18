// 檢查：供應商 CLI 版本提示
// 待辦列：有新版（寫怎麼升、按知道了收起）、版本變了測試沒過（紅條＋再測一次）、測過可以用
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { sleep, prodCaps, waitFor } from './lib/instance.mjs';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

test('有新版、測試沒過、測過可以用：等待額度補測：四種條都出現，按鈕會送出', async () => {
  const st = defaultState();
  st.cliver = [
    { id: 'new:codex:0.178.0', kind: 'codex', type: 'new', label: 'Codex', text: 'Codex 有新版 0.178.0（現在 0.177.3）', how: '沒有 Codex 對話在跑時，在終端機打 npm i -g @openai/codex@latest' },
    { id: 'fail:gemini:1.5.32', kind: 'gemini', type: 'fail', label: 'Gemini', text: 'Gemini 1.5.32 測試沒過，先別用', how: '超過 3 分鐘沒回應' },
    { id: 'skip:gemini:1.6.0', kind: 'gemini', type: 'deferred', label: 'Gemini', text: 'Gemini 換成 1.6.0，額度用完還沒測，額度回來會自己測' },
    { id: 'ok:claude:2.1.349', kind: 'claude', type: 'ok', label: 'Claude Code', text: 'Claude Code 升到 2.1.349，測過可以用' },
  ];
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: 390, height: 844, mobile: true });
  try {
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('#pend .cliver').length === 4`, { what: '四條版本提示', timeout: 10000 });
    const txt = await page.eval(`document.getElementById('pend').innerText`);
    assert.match(txt, /Codex 有新版 0\.178\.0/);
    assert.match(txt, /npm i -g @openai\/codex@latest/);
    assert.match(txt, /Gemini 1\.5\.32 測試沒過，先別用/);
    assert.match(txt, /Claude Code 升到 2\.1\.349，測過可以用/);
    assert.equal(await page.eval(`!!document.querySelector('#pend .pend.bad.cliver [data-clitest="gemini"]')`), true, '沒過的是紅條、有再測一次');
    const wide = await page.eval(`document.documentElement.scrollWidth <= innerWidth + 1`);
    assert.equal(wide, true, '手機不橫向超出');
    await page.eval(`document.querySelector('[data-cliseen="new:codex:0.178.0"]').click()`);
    await sleep(600);
    assert.ok(st.cliverPosts.some(b => b && b.op === 'seen' && b.id === 'new:codex:0.178.0'), '知道了有送出');
    await page.eval(`document.querySelector('[data-clitest="gemini"]').click()`);
    await sleep(600);
    assert.ok(st.cliverPosts.some(b => b && b.op === 'test' && b.kind === 'gemini'), '再測一次有送出');
    st.cliver = st.cliver.filter(x => x.id !== 'skip:gemini:1.6.0');
    await page.eval(`document.querySelector('[data-cliseen="skip:gemini:1.6.0"]').click()`);
    await page.waitFor(`!document.querySelector('[data-cliseen="skip:gemini:1.6.0"]')`);
    await waitFor(() => st.cliverPosts.some(b => b?.op === 'seen' && b.id === 'skip:gemini:1.6.0'), {what:'補測提醒的已讀請求到達伺服器'});
    assert.ok(await page.eval(`!!document.querySelector('[data-clitest="gemini"]')`));
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.close(); }
});
