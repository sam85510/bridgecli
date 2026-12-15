// 檢查：鈴鐺在 Mac App（User-Agent 有 BridgeCLI-Mac）裡不顯示，一般瀏覽器照常顯示
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { prodCaps } from './lib/instance.mjs';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

async function bellHidden(ua) {
  const st = defaultState(); st.caps.push = true;
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: 1440, height: 900, mobile: false });
  try {
    if (ua) await page.send('Emulation.setUserAgentOverride', { userAgent: ua });
    await page.goto(api.url);
    await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
    return await page.eval(`document.getElementById('bell').hidden`);
  } finally { await page.close(); await api.close(); }
}

test('一般瀏覽器：鈴鐺顯示', async () => { assert.equal(await bellHidden(), false); });
test('Mac App：鈴鐺不顯示', async () => {
  assert.equal(await bellHidden('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) BridgeCLI-Mac/4.0'), true);
});
