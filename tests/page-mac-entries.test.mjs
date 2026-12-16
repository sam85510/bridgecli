// 檢查（外殼分開、對話頁共用）：在 Mac App（User-Agent 有 BridgeCLI-Mac）裡打開時，
// 跟 App 齒輪重複的設定入口收起來、改一行字指到 App 的齒輪；手機、一般瀏覽器照舊。
// 要截圖：SHOT_DIR=<資料夾> node --test tests/page-mac-entries.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { prodCaps } from './lib/instance.mjs';

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) BridgeCLI-Mac/4.0';
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

const vis = id => `(() => { const e = document.getElementById('${id}'); return !!e && !e.hidden && getComputedStyle(e).display !== 'none'; })()`;

async function look(ua, { mobile = false, shot } = {}) {
  const st = defaultState(); st.caps.push = true;
  st.shared = { enabled: true, ready: true, token: 'x', noAsk: false, list: [] };
  const api = await startFakeApi(st);
  const page = await B.newPage(mobile ? { width: 390, height: 844, mobile: true } : { width: 1440, height: 900, mobile: false });
  const snap = async name => {
    if (!shot || !process.env.SHOT_DIR) return;
    await new Promise(r => setTimeout(r, 400));
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(process.env.SHOT_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.SHOT_DIR, `${shot}_${name}.png`), Buffer.from(data, 'base64'));
  };
  try {
    await page.send('Emulation.setUserAgentOverride', { userAgent: ua });
    await page.goto(api.url);
    await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
    const r = { bell: await page.eval(vis('bell')) };
    await page.eval(`document.getElementById('viewBtn').click()`);
    await page.waitFor(`document.getElementById('viewSheet').classList.contains('show')`, { what: '設定打開' });
    r.gearNote = await page.eval(vis('macGearNote'));
    r.loginBtn = await page.eval(`!!document.querySelector('[data-open="loginSheet"]')`);
    await page.eval(`document.getElementById('macGearNote').scrollIntoView({ block: 'end' })`);
    await snap('設定');
    await page.eval(`document.querySelector('[data-open="loginSheet"]').click()`);
    await page.waitFor(`document.getElementById('loginSheet').classList.contains('show') && !document.getElementById('shareBox').hidden`, { what: '共用 Chrome 那塊出現' });
    r.noAskRow = await page.eval(vis('shareNoAskRow'));
    r.noAskMac = await page.eval(vis('shareNoAskMac'));
    r.shareList = await page.eval(vis('shareList'));
    await snap('帳號登入');
    return r;
  } finally { await page.close(); await api.close(); }
}

test('Mac App：重複的入口收起來，改一行字指到 App 的齒輪', async () => {
  const r = await look(MAC_UA, { shot: 'Mac模式' });
  assert.equal(r.bell, false, '鈴鐺不顯示（通知由 App 管）');
  assert.equal(r.gearNote, true, '設定頁有一行指到 App 齒輪的字');
  assert.equal(r.noAskRow, false, '「讓 AI 用 Chrome 不再每次問」開關收起來');
  assert.equal(r.noAskMac, true, '開關的位置改寫一行字指到 App');
  assert.equal(r.loginBtn, true, '帳號登入照留');
  assert.equal(r.shareList, true, '各帳號接 Chrome 的開關照留');
});
test('電腦 Chrome：照舊不藏', async () => {
  const r = await look(CHROME_UA, { shot: '一般模式' });
  assert.equal(r.bell, true);
  assert.equal(r.gearNote, false);
  assert.equal(r.noAskRow, true);
  assert.equal(r.noAskMac, false);
});
test('手機 Safari：照舊不藏', async () => {
  const r = await look(IPHONE_UA, { mobile: true });
  assert.equal(r.gearNote, false);
  assert.equal(r.noAskRow, true);
  assert.equal(r.noAskMac, false);
});
