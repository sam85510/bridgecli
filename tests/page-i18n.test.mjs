// 檢查：英文介面。每個面板打開都沒有漏翻的中文；對話內容、標題不翻；可以切換語言；沒設過時照瀏覽器語言；手機不橫捲；換字不會一直空轉
// 截圖：I18N_SHOTS=<資料夾>
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { prodCaps, sleep, BRIDGE } from './lib/instance.mjs';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

async function shot(page, name) {
  const dir = process.env.I18N_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
// 看得到的字裡還有沒有中文（不翻的區塊除外）
const LEFT = `(() => {
  const CJK = /[\\u3400-\\u9fff]/, SKIP = '.bub.me,.bub.ai,.item .t>b,.item .summary:not(.err),#ctitle,#burn .tt,.xterm,#term,pre,code,textarea,script,style,[data-noi18n]', out = [];
  const scan = root => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) { const p = n.parentElement; if (p && CJK.test(n.data) && !p.closest(SKIP) && p.checkVisibility()) out.push(n.data.trim()); continue; }
      if (n.shadowRoot) scan(n.shadowRoot);
      if (n.closest(SKIP) || !n.checkVisibility()) continue;
      for (const a of ['title', 'placeholder', 'aria-label']) { const v = n.getAttribute(a); if (v && CJK.test(v)) out.push('[' + a + '] ' + v); }
    }
  };
  scan(document.body); return [...new Set(out)];
})()`;
const PANELS = [['操作', 'cmdSheet(true)'], ['開子視窗', 'spawnSheet(true)'], ['換家', 'switchSheet(true)'], ['模型', 'mdlOpen()'], ['回報', 'bugOpen()'], ['電腦狀況', 'perfOpen()'],
  ['分區管理', "sh('secSheet', true)"], ['指令清單', "sh('slashSheet', true)"], ['帳號登入', "sh('loginSheet', true)"], ['角色機', "sh('roleSheet', true)"], ['通知', "sh('notesSheet', true)"], ['設定引導', 'wzOpen()']];
const NAMES = /測試交接|測試對話|測試帳|測試|甲帳|乙帳/g; // 使用者自己取的名字不翻
const left = async page => (await page.eval(LEFT)).filter(s => /[\u3400-\u9fff]/.test(s.replace(NAMES, '')));

for (const [name, w, h, mobile] of [['手機', 375, 812, true], ['電腦', 1440, 900, false]]) test(`英文介面：每個面板都沒有漏翻的中文（${name}）`, async () => {
  const st = defaultState(); st.caps.usage = true;
  st.usage = [{ name: '甲帳', week: 43, weekReset: '2026-12-19T10:00:00.000Z', five: 12, fiveReset: '2026-12-17T15:00:00.000Z' }];
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: w, height: h, mobile, lang: 'en' });
  const bad = {};
  const look = async what => { await sleep(350); const l = await left(page); if (l.length) bad[what] = l; await shot(page, `${name}-${what}`); assert.ok(await page.eval('document.documentElement.scrollWidth <= innerWidth'), what + '：整頁不橫捲'); };
  try {
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('.item').length > 0`, { what: '清單出現' });
    assert.equal(await page.eval('document.documentElement.lang'), 'en');
    await look('清單');
    const secs = await page.eval(`[...document.querySelectorAll('#vNav [data-vsec]')].map(b => b.dataset.vsec)`);
    await page.eval('viewSheet(true)');
    for (const s of secs) { await page.eval(`document.querySelector('#vNav [data-vsec="${s}"]').click()`); await look('設定-' + s); }
    await page.eval('viewSheet(false)'); await sleep(300);
    await page.eval(`document.getElementById('usage').click()`); await look('用量'); await page.key('Escape', 'Escape', 27); await sleep(300);
    const title = await page.eval(`document.querySelector('.item .t>b').textContent`);
    await page.eval(`document.querySelector('.item').click()`);
    await page.waitFor(`document.querySelectorAll('.bub').length > 0`, { what: '對話打開' });
    await look('對話');
    // 其他面板：直接叫頁面自己的打開函式，一個一個看
    for (const [what, js] of PANELS) {
      await page.eval(`(document.querySelectorAll('div.sheet.show').forEach(e => sh(e.id, false)), 1)`); await sleep(250);
      await page.eval(`(() => { ${js} })()`);
      await look(what);
    }
    assert.ok(title.length > 0);
    assert.deepEqual(page.errors, []);
    assert.deepEqual(bad, {}, '還有中文沒翻');
  } finally { await page.close(); await api.close(); }
});

test('英文介面：對話內容照原文；換字不會一直空轉；設定裡換回中文', async () => {
  const st = defaultState();
  const api = await startFakeApi(st);
  const page = await B.newPage({ lang: 'en' });
  try {
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('.item').length > 0`, { what: '清單出現' });
    // 使用者打的字剛好跟介面一樣，也不能翻
    assert.equal(await page.eval(`(() => { const d = document.createElement('div'); d.className = 'bub me'; d.textContent = '設定'; document.body.append(d); return new Promise(r => setTimeout(() => { r(d.textContent); d.remove(); }, 200)); })()`), '設定');
    assert.equal(await page.eval(`(() => { const d = document.createElement('div'); d.textContent = '設定'; document.body.append(d); return new Promise(r => setTimeout(() => { r(d.textContent); d.remove(); }, 200)); })()`), 'Settings');
    const n = await page.eval(`new Promise(r => { let n = 0; const o = new MutationObserver(l => n += l.length); o.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }); setTimeout(() => { o.disconnect(); r(n); }, 3000); })`);
    assert.ok(n < 400, '三秒內畫面變動 ' + n + ' 次');
    assert.deepEqual(await page.eval(`['記憶 12.5 萬', '{0} 萬'.replace('{0}', '30'), '3 分'].map(tr)`), ['Context 125K', '300K', '3 min']);
    // 使用者的標題、對話裡的話包在句子裡：外面翻、裡面照原文；帳號名不翻；串在一起的提醒每段都翻
    assert.deepEqual(await page.eval(`['〈設定〉現在在：收件匣', '在問你：設定好了嗎・12/22（二）', '甲帳 本週 已達 80%、乙帳 本週 已達 90%', '甲帳 · 桌面 App', '模型：Opus，點了換家、換模型、調思考深度'].map(tr)`),
      ['“設定” is in 收件匣', 'Question for you: 設定好了嗎・12/22（二）', '甲帳 reached 80% of weekly quota, 乙帳 reached 90% of weekly quota', '甲帳 · Desktop app', 'Model: Opus. Tap to switch provider, model or thinking depth.']);
    await page.eval(`(viewSheet(true), document.querySelector('#langTgs [data-lang="zh"]').click())`);
    await page.waitFor(`document.documentElement.lang !== 'en' && document.querySelectorAll('.item').length > 0`, { what: '換回中文' });
    assert.equal(await page.eval(`typeof window.tr`), 'undefined', '中文不載換字程式');
    assert.match(await page.eval(`document.querySelector('#langTgs .on').textContent`), /中文/);
  } finally { await page.close(); await api.close(); }
});

for (const [langs, want] of [['en-US,en', 'en'], ['zh-TW,zh,en', 'zh'], ['en-US,zh-TW', 'zh'], ['ja-JP', 'en']]) test(`沒設過語言：瀏覽器 ${langs} → ${want === 'en' ? '英文' : '中文'}`, async () => {
  const api = await startFakeApi(defaultState());
  const page = await B.newPage({ lang: null });
  try {
    await page.send('Emulation.setUserAgentOverride', { userAgent: await page.eval('navigator.userAgent'), acceptLanguage: langs });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'languages', { get: () => ${JSON.stringify(langs.split(','))} });` });
    await page.goto(api.url);
    assert.equal(await page.eval(`document.documentElement.lang === 'en' ? 'en' : 'zh'`), want);
  } finally { await page.close(); await api.close(); }
});

test('通知：英文註冊時固定的字換英文，對話內容不動；中文照舊', () => {
  const src = fs.readFileSync(process.env.BRIDGE_TEST_SW || path.join(BRIDGE, 'push', 'sw.js'), 'utf8');
  const run = href => { const ctx = vm.createContext({ URL, self: { location: { href }, addEventListener() {} } }); vm.runInContext(src, ctx); return s => vm.runInContext('pushText', ctx)(s); };
  const en = run('https://x/sw.js?lang=en'), zh = run('https://x/sw.js');
  assert.equal(en('做完了：改好設定'), 'Done: 改好設定');
  assert.equal(zh('做完了：改好設定'), '做完了：改好設定');
});
