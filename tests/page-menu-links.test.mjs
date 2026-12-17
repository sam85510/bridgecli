// 檢查：右上角選單升級（換家／模型／思考深度）＋網頁連結收集、釘選
// 放回小版：按鈕縮小（手機「Opus·高」）、換家走對話延續（同視窗分隔線）、通知欄拿掉 → 釘選只在連結鈕的下拉
// 真的 public/index.html＋假 API＋無頭 Chrome；手機 390、電腦 1440、亮色暗色
// 想留截圖：MENU_SHOTS=<資料夾> node --test tests/page-menu-links.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, KEY } from './lib/fakeapi.mjs';
import { sleep, prodCaps } from './lib/instance.mjs';

// 兩層選單：第二層要先點第一層那列打開
const mdlSub = async (page, k) => { await page.tap(`#mdlMenu [data-sub="${k}"]`); await page.waitFor(`!document.querySelector('#mdlMenu [data-subp="${k}"]').hidden`, { what: '第二層 ' + k + ' 打開' }); await sleep(220); };
let B;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  B = await launchChrome();
});
after(async () => {
  await B?.close();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

const now = Date.now();
const LINKS = [
  { url: 'https://claude.ai/artifact/abc123', host: 'claude.ai', title: '提案櫃', note: '提案櫃新版發好了', at: now - 60e3, last: now - 60e3, r: 'ai', n: 1 },
  { url: 'http://localhost:8787/factory', host: 'localhost:8787', title: '', note: '腳本工廠在這', at: now - 120e3, last: now - 120e3, r: 'ai', n: 2 },
  { url: 'https://mac-mini.tail1234.ts.net/', host: 'mac-mini.tail1234.ts.net', title: '', note: '手機從外面連這個', at: now - 300e3, last: now - 300e3, r: 'me', n: 1 },
];
const ACCTS = [
  { id: 'T', label: 'Work', provider: 'claude', canLaunch: true, toDesktop: false, fromDesktop: false },
  { id: 'B', label: '工作帳', provider: 'claude', canLaunch: true, toDesktop: false, fromDesktop: false },
  { id: 'X', label: 'Codex', provider: 'codex', canLaunch: true, toDesktop: false, fromDesktop: false },
  { id: 'G', label: 'Gemini', provider: 'gemini', canLaunch: true, toDesktop: false, fromDesktop: false },
];

async function open({ width = 390, height = 844, mobile = true, dark = false, kind = 'claude', effort = 'high', links = LINKS, lpins, accounts = ACCTS, title = '測試對話' } = {}) {
  const st = defaultState();
  st.caps.quickModelChoices = true;
  st.caps.accounts = accounts;
  st.list[0].kind = kind; st.list[0].title = title; st.list[0].acctLabel = 'Work';
  st.model = kind === 'claude' ? 'claude-opus-5-5' : ''; st.modelName = kind === 'claude' ? 'Opus 5.5' : '';
  st.effort = kind === 'claude' ? effort : '';
  st.links = links;
  if (lpins) st.lpins = lpins;
  const api = await startFakeApi(st);
  const page = await B.newPage({ width, height, mobile });
  if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
  await page.eval(`openChat(${JSON.stringify(KEY)})`);
  await page.waitFor(`document.getElementById('app').classList.contains('chatting') && !!document.querySelector('#msgs .bub')`, { what: '對話打開' });
  return { api, page, async done() { await page.close(); await api.close(); } };
}
const rect = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; })()`;
async function shot(page, name) {
  const dir = process.env.MENU_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
const btnText = `document.getElementById('mdlBtn').textContent.trim()`;
const visBtn = `document.getElementById('mdlBtn').innerText.replace(/\\s+/g, ' ').replace(/ ?· ?/, '·').trim()`; // 看得到的字（手機藏版本號）
// 按鈕看起來小，但手指按得到：按鈕上緣往上 5px、下緣往下 5px 還是點到它
const hitOk = sel => `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top - 5)?.closest('${sel}') && !!document.elementFromPoint(r.left + r.width / 2, r.bottom + 5)?.closest('${sel}'); })()`;

test('按鈕顯示「Opus 5.5·高」；第一層三列（換家／模型／思考深度＋目前值）；電腦版第二層往左側邊展開、滑過就開', async () => {
  const { page, done } = await open({ width: 1440, height: 900, mobile: false });
  try {
    await page.waitFor(`${btnText} === 'Opus 5.5·高'`, { what: '按鈕顯示 Opus 5.5 · 高' });
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`, { what: '選單展開' });
    assert.equal(await page.eval(`getComputedStyle(document.getElementById('mdlMenu')).animationName`), 'mdlIn', '展開有小動畫');
    await sleep(250);
    // 兩層：第一層只有三列，右邊是目前值，第二層先藏著
    const roots = await page.eval(`[...document.querySelectorAll('#mdlMenu [data-sub]')].map(b => [b.querySelector('.ml').textContent, b.querySelector('small').textContent])`);
    assert.deepEqual(roots, [['換家', 'Claude Work'], ['模型', 'Opus'], ['思考深度', '高'], ['自動壓縮', '自動']]);
    assert.equal(await page.eval(`[...document.querySelectorAll('#mdlMenu [data-subp]')].every(p => p.hidden)`), true, '第二層先藏著');
    const r0 = await page.eval(rect('#mdlMenu'));
    assert.ok(r0.h <= 164, `第一層矮（${r0.h}px，四列）`);
    // 滑過「模型」就展開第二層（電腦）
    const mg = await page.eval(rect('#mdlMenu [data-sub="model"]'));
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mg.l + 20, y: mg.t + mg.h / 2 });
    await page.waitFor(`!document.querySelector('#mdlMenu [data-subp="model"]').hidden`, { what: '滑過模型就展開' });
    await sleep(220);
    const fly = await page.eval(rect('#mdlMenu [data-subp="model"]'));
    assert.ok(fly.r <= r0.l + 0.5 && fly.l >= 0, `第二層在第一層左邊（${fly.l}～${fly.r}／${r0.l}）`);
    assert.ok(Math.abs(fly.t - mg.t) <= 8, `第二層跟那一列對齊（${fly.t}／${mg.t}）`);
    await shot(page, '3b-電腦-亮-第二層模型');
    await mdlSub(page, 'eff');
    const sw = await page.eval(`[...document.querySelectorAll('#mdlMenu [data-sw]')].map(b => [b.dataset.sw, b.querySelector('.ml').textContent, b.querySelector('small')?.textContent || '', b.classList.contains('on')])`);
    assert.deepEqual(sw, [['T', 'Claude', 'Work', true], ['B', 'Claude', '工作帳', false], ['X', 'Codex', '', false], ['G', 'Gemini', '', false]]);
    const eff = await page.eval(`[...document.querySelectorAll('#mdlMenu [data-eff]')].map(b => [b.dataset.eff, b.querySelector('.ml').textContent, b.classList.contains('on')])`);
    assert.deepEqual(eff, [['low', '低', false], ['medium', '中', false], ['high', '高', true], ['xhigh', '很高', false], ['max', '最高', false]]);
    // 選項至少 34px 高（下拉要緊湊：列高改 34、列與列無空隙、整列可點，手指點偏一點也會點到相鄰那列而不是空白）；打勾在右邊
    const geo = await page.eval(`[...document.querySelectorAll('#mdlMenu [data-sub], #mdlMenu [data-subp="eff"] [data-eff]')].map(b => { const r = b.getBoundingClientRect(), g = b.querySelector('.glyph').getBoundingClientRect(), t = b.querySelector('.ml').getBoundingClientRect(); return [r.height, g.left >= t.right - 0.5]; })`);
    assert.ok(geo.every(([h]) => h >= 34), '每個選項至少 34px 高');
    assert.ok(geo.every(([, right]) => right), '打勾在右邊');
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('#mdlMenu [data-eff="high"] .glyph')).visibility`), 'visible');
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('#mdlMenu [data-eff="low"] .glyph')).visibility`), 'hidden');
    const menu = await page.eval(rect('#mdlMenu'));
    assert.ok(menu.l >= 0 && menu.r <= 1440 && menu.b <= 900, '選單在畫面內');
    const fe = await page.eval(rect('#mdlMenu [data-subp="eff"]'));
    assert.ok(fe.l >= 0 && fe.b <= 900, '第二層也在畫面內');
    await shot(page, '3-電腦-亮-選單展開');
    assert.deepEqual(page.errors, [], '頁面沒有錯誤');
  } finally { await done(); }
});

test('思考深度：點「最高」送 /effort max、按鈕變「·最高」；存檔讀不到時記住這頁選的', async () => {
  const { api, page, done } = await open({ effort: '' });
  try {
    await page.waitFor(`${btnText} === 'Opus 5.5'`, { what: '讀不到深度時不顯示深度' });
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await sleep(250);
    assert.equal(await page.eval(`document.querySelectorAll('#mdlMenu [data-eff].on').length`), 0, '讀不到就不打勾');
    await mdlSub(page, 'eff');
    await page.eval(`document.querySelector('#mdlMenu [data-eff="max"]').scrollIntoView()`);
    await page.tap('#mdlMenu [data-eff="max"]');
    await page.waitFor(`${btnText} === 'Opus 5.5·最高'`, { what: '按鈕變最高' });
    assert.deepEqual(api.state.calls.filter(c => c.path === '/api/cmd').map(c => c.body), [{ key: KEY, cmd: '/effort max' }]);
    await page.waitFor(`document.getElementById('mdlMenu').hidden`, { what: '選單收起' });
    // 存檔一直讀不到 → 重新整理後照這台記的顯示
    await page.goto(api.url);
    await page.waitFor(`!!document.querySelector('.item[data-key]')`);
    await page.eval(`openChat(${JSON.stringify(KEY)})`);
    await page.waitFor(`${btnText} === 'Opus 5.5·最高'`, { what: '重新整理後記得最高' });
    // 存檔讀到 medium（之後真的回覆了）→ 照存檔
    api.state.effort = 'medium';
    await page.waitFor(`${btnText} === 'Opus 5.5·中'`, { timeout: 8000, what: '照存檔改成中' });
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('換家：點 Codex 先跳確認小框（寫同視窗接著聊、有分隔線），按「換過去」才送 /api/switch；送了走對話延續（分隔線）；取消不送', async () => {
  const { api, page, done } = await open();
  try {
    await page.waitFor(`${btnText} === 'Opus 5.5·高'`);
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await sleep(250);
    await mdlSub(page, 'sw');
    await page.tap('#mdlMenu [data-sw="X"]');
    await page.waitFor(`!document.getElementById('swAsk').hidden && !document.getElementById('swAskGo').disabled`, { what: '確認小框出現、可以按' });
    const p = await page.eval(`document.getElementById('swAskP').textContent`);
    assert.match(p, /在這個視窗接著聊，換成 Codex/); assert.match(p, /分隔線/);
    assert.equal(await page.eval(`document.getElementById('swAskGo').textContent`), '換過去');
    assert.equal(await page.eval(`document.getElementById('swAskT').textContent`), '換到 Codex？');
    await shot(page, '6-手機-亮-換家確認');
    // 取消
    await page.tap('#swAskNo');
    await sleep(40);
    assert.equal(await page.eval(`document.getElementById('swAsk').classList.contains('closing')`), true, '小框收起有動畫');
    await page.waitFor(`document.getElementById('swAsk').hidden`);
    assert.equal(api.state.calls.filter(c => c.path === '/api/switch').length, 0, '取消不送');
    // 再來一次，選工作帳，按換過去
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await sleep(250);
    await mdlSub(page, 'sw');
    await page.tap('#mdlMenu [data-sw="B"]');
    await page.waitFor(`!document.getElementById('swAsk').hidden && !document.getElementById('swAskGo').disabled`);
    assert.equal(await page.eval(`document.getElementById('swAskT').textContent`), '換到 Claude（工作帳）？');
    await page.eval(`document.getElementById('swAskNote').value = '接著改第三段'`);
    await page.tap('#swAskGo');
    await page.waitFor(`document.getElementById('swAsk').hidden`, { what: '送出後小框關掉' });
    assert.deepEqual(api.state.calls.filter(c => c.path === '/api/switch').map(c => c.body), [{ key: KEY, to: 'B', note: '接著改第三段' }]);
    await page.waitFor(`/從這裡換成 工作帳/.test(document.querySelector('#msgs .swline')?.textContent || '')`, { what: '同一個視窗出現分隔線（對話延續）' });
    assert.match(await page.eval(`document.querySelector('#msgs .swwait').textContent`), /正在開 工作帳/);
    assert.equal(await page.eval(`!!document.querySelector('#msgs .qnote')`), false, '不再寫「新對話在清單裡」');
    await shot(page, '6b-手機-亮-換家後分隔線');
    await page.eval(`swEnd(); lastSig = ''; loadMsgs(false)`);
    await page.waitFor(`!document.querySelector('#msgs .swline')`);
    // 點目前這家：不跳框
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await sleep(250);
    await mdlSub(page, 'sw');
    await page.tap('#mdlMenu [data-sw="T"]');
    await sleep(300);
    assert.equal(await page.eval(`document.getElementById('swAsk').hidden`), true, '點目前這家不跳框');
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('換家預覽有擋的（還沒登入）：「換過去」不能按', async () => {
  const { api, page, done } = await open();
  api.state.switchPreview = { ok: false, notes: [{ bad: true, t: 'Gemini 還沒登入，換過去開不起來' }], from: {}, to: {} };
  try {
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await sleep(250);
    await mdlSub(page, 'sw');
    await page.eval(`document.querySelector('#mdlMenu [data-sw="G"]').scrollIntoView()`);
    await page.tap('#mdlMenu [data-sw="G"]');
    await page.waitFor(`document.querySelector('#swAskN li.bad')`, { what: '列出擋的原因' });
    assert.equal(await page.eval(`document.getElementById('swAskGo').disabled`), true);
    await page.key('Escape', 'Escape', 27);
    await page.waitFor(`document.getElementById('swAsk').hidden`, { what: 'Esc 關小框' });
  } finally { await done(); }
});

test('Codex 對話：讀不到模型清單時「模型」寫在 CLI 選，換家段 Codex 打勾', async () => {
  const st = { kind: 'codex' };
  const { page, done } = await open(st);
  try {
    await page.eval(`CUR.acct = 'X'`);
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await sleep(250);
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('#mdlMenu [data-sub] .ml')].map(x => x.textContent)`), ['換家', '模型', '思考深度', '自動壓縮'], 'Codex 第一層四列');
    assert.equal(await page.eval(`document.querySelector('#mdlMenu [data-sw].on').dataset.sw`), 'X');
    assert.match(await page.eval(`document.querySelector('#mdlMenu [data-mcmd="/model"]').textContent`), /在 CLI 畫面選/);
    await shot(page, '7-手機-Codex-選單');
    await mdlSub(page, 'sw');
    await shot(page, '7b-手機-Codex-第二層換家');
  } finally { await done(); }
});

test('連結鈕：有連結才出現、只顯示小圖示和數量；展開「釘選的」「這個對話的連結」；點圖釘釘選（預設共用）；沒有通知欄', async () => {
  const { api, page, done } = await open({ width: 1440, height: 900, mobile: false });
  try {
    await page.waitFor(`!document.getElementById('lnk').hidden && document.getElementById('lnkN').textContent === '3'`, { what: '連結鈕出現、顯示 3' });
    const lr = await page.eval(rect('#lnkBtn')), mr = await page.eval(rect('#mdlBtn'));
    assert.ok(lr.r <= mr.l + 0.5, '連結鈕在模型按鈕左邊');
    assert.equal(await page.eval(`document.getElementById('lnkBtn').innerText.trim()`), '3', '連結鈕只有圖示＋數字');
    assert.equal(await page.eval(`getComputedStyle(document.getElementById('notes')).display`), 'none', '通知欄不出現');
    await page.tap('#lnkBtn');
    await page.waitFor(`!document.getElementById('lnkMenu').hidden`, { what: '連結選單展開' });
    assert.equal(await page.eval(`getComputedStyle(document.getElementById('lnkMenu')).animationName`), 'mdlIn', '展開有小動畫');
    await sleep(250);
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('#lnkMenu .mdlsec')].map(x => x.childNodes[0].textContent)`), ['釘選的', '這個對話的連結']);
    const rows = await page.eval(`[...document.querySelectorAll('#lnkMenu .wlrow')].map(r => [r.querySelector('.lgo').getAttribute('href'), r.querySelector('.lgo').target, r.querySelector('.lav').textContent, r.querySelector('.lt b').textContent, r.querySelector('.lt span').textContent])`);
    assert.deepEqual(rows, [
      ['https://claude.ai/artifact/abc123', '_blank', 'C', '提案櫃', '提案櫃新版發好了'],
      ['http://localhost:8787/factory', '_blank', 'L', 'localhost:8787', '腳本工廠在這'],
      ['https://mac-mini.tail1234.ts.net/', '_blank', 'M', 'mac-mini.tail1234.ts.net', '手機從外面連這個'],
    ]);
    assert.equal(await page.eval(`document.querySelectorAll('img[src*="favicon"]').length`), 0, '不去外部抓網站圖示');
    // 釘第一個
    await page.tap('#lnkMenu .wlrow .lpin');
    await page.waitFor(`document.querySelectorAll('#lnkMenu .lpin.on').length === 2`, { what: '釘選區和清單裡都變成釘著' });
    const pinCall = api.state.calls.filter(c => c.path === '/api/linkpins' && c.method === 'POST').map(c => c.body);
    assert.deepEqual(pinCall, [{ key: KEY, url: 'https://claude.ai/artifact/abc123', title: '提案櫃', on: true, scope: 'all' }]);
    assert.equal(await page.eval(`document.querySelector('#lnkMenu .wlrow .lscope').textContent`), '共用');
    await shot(page, '8-電腦-亮-連結展開＋釘選');
    // 改成只在這個對話
    await page.tap('#lnkMenu .wlrow .lscope');
    await page.waitFor(`document.querySelector('#lnkMenu .wlrow .lscope')?.textContent === '這個對話'`, { what: '改成只在這個對話' });
    assert.deepEqual(api.state.lpins.all, []);
    assert.equal(api.state.lpins.chats[KEY].length, 1);
    // 取消釘選（從下拉的釘選區按）
    await page.tap('#lnkMenu .wlrow .lpin');
    await page.waitFor(`document.querySelectorAll('#lnkMenu .lpin.on').length === 0`, { what: '下拉的釘選消失' });
    await page.tap('#lnkBtn');
    await sleep(40);
    assert.equal(await page.eval(`document.getElementById('lnkMenu').classList.contains('closing')`), true, '收起有動畫');
    await page.waitFor(`document.getElementById('lnkMenu').hidden`, { what: '點按鈕收起' });
    assert.deepEqual(api.state.lpins.chats[KEY], []);
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('共用的釘選：連結鈕的下拉看得到，回清單再進來還在；沒連結也沒釘選時連結鈕不出現', async () => {
  const lp = { all: [{ url: 'https://claude.ai/artifact/zzz', host: 'claude.ai', title: '排程頁', at: now }], chats: {} };
  const { page, done } = await open({ width: 1440, height: 900, mobile: false, links: [], lpins: lp });
  try {
    await page.waitFor(`!document.getElementById('lnk').hidden`, { what: '有釘選就出現連結鈕' });
    assert.equal(await page.eval(`document.getElementById('lnkN').textContent`), '', '這個對話沒有連結就不顯示數字');
    await page.tap('#lnkBtn');
    await page.waitFor(`document.querySelector('#lnkMenu .wlrow .lt b')?.textContent === '排程頁'`, { what: '下拉看得到共用的釘選' });
    await page.eval(`closeChat()`);
    await sleep(400);
    await page.eval(`openChat(${JSON.stringify(KEY)})`);
    await page.waitFor(`!document.getElementById('lnk').hidden`, { what: '再進來連結鈕還在' });
    await page.tap('#lnkBtn');
    await page.waitFor(`document.querySelector('#lnkMenu .wlrow .lt b')?.textContent === '排程頁'`, { what: '回清單再進來還在' });
  } finally { await done(); }
  const o2 = await open({ links: [] });
  try {
    await sleep(800);
    assert.equal(await o2.page.eval(`document.getElementById('lnk').hidden`), true, '沒連結沒釘選不出現');
  } finally { await o2.done(); }
});

test('手機 390、電腦 1440、亮暗色：頂列放得下（小的連結鈕＋模型＋切換），標題多留字，選單在畫面內、可以捲、開有動畫', async () => {
  const cases = [
    ['1-手機-亮-收起', { title: '一個很長很長的對話標題用來看會不會把右上角的按鈕擠掉' }, 390, null],
    ['2-手機-亮-選單展開', {}, 390, 'mdl'],
    ['4-手機-暗-選單展開', { dark: true }, 390, 'mdl'],
    ['5-電腦-暗-選單展開', { width: 1440, height: 900, mobile: false, dark: true }, 1440, 'mdl'],
    ['9-手機-亮-連結展開', {}, 390, 'lnk'],
    ['10-手機-暗-連結展開', { dark: true }, 390, 'lnk'],
    ['11-電腦-暗-連結展開', { width: 1440, height: 900, mobile: false, dark: true }, 1440, 'lnk'],
  ];
  for (const [name, o, w, which] of cases) {
    const { page, done } = await open(o);
    try {
      await page.waitFor(`!document.getElementById('lnk').hidden && ${btnText}.startsWith('Opus')`, { what: name + ' 頂列就緒' });
      await sleep(300);
      const l = await page.eval(rect('#lnkBtn')), m = await page.eval(rect('#mdlBtn')), seg = await page.eval(rect('#seg')), tt = await page.eval(rect('.bar .tt'));
      assert.ok(tt.r <= l.l + 0.5 && l.r <= m.l + 0.5 && m.r <= seg.l + 0.5 && seg.r <= w + 0.5, `${name}：標題、連結、模型、切換依序不疊（${tt.r}/${l.l}-${l.r}/${m.l}-${m.r}/${seg.l}-${seg.r}）`);
      assert.ok(tt.w >= (w === 390 ? 88 : 300), `${name}：標題多留字（${tt.w}px）`);
      assert.ok(l.h <= 34 && m.h <= 34, `${name}：按鈕是小的（連結 ${l.h}px、模型 ${m.h}px）`);
      assert.ok(m.w <= (w === 390 ? 88.5 : 190.5) && l.w <= 44, `${name}：按鈕不寬（連結 ${l.w}px、模型 ${m.w}px）`);
      assert.equal(await page.eval(hitOk('#mdlBtn')), true, '模型鈕手指按得到（上下有多的按壓範圍）');
      assert.equal(await page.eval(hitOk('#lnkBtn')), true, '連結鈕手指按得到');
      if (w === 390) assert.equal(await page.eval(visBtn), 'Opus·高', '手機只顯示「Opus·高」（版本號藏起來）');
      else assert.equal(await page.eval(visBtn), 'Opus 5.5·高');
      assert.equal(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), true, '沒有橫向捲動');
      if (which) {
        await page.tap(which === 'mdl' ? '#mdlBtn' : '#lnkBtn');
        const menu = which === 'mdl' ? '#mdlMenu' : '#lnkMenu';
        await page.waitFor(`!document.querySelector('${menu}').hidden`);
        assert.equal(await page.eval(`getComputedStyle(document.querySelector('${menu}')).animationName`), 'mdlIn', name + '：展開有動畫');
        await sleep(60);
        if (name === '2-手機-亮-選單展開') await shot(page, '2a-手機-亮-選單展開動畫中');
        await sleep(200);
        const r = await page.eval(rect(menu));
        assert.ok(r.l >= 0 && r.r <= w + 0.5, `${name}：選單左右在畫面內（${r.l}～${r.r}）`);
        assert.ok(r.b <= (o.height || 844), `${name}：選單底在畫面內（${r.b}）`);
        if (o.dark) {
          const [bg, fg] = await page.eval(`[getComputedStyle(document.querySelector('${menu}')).backgroundColor, getComputedStyle(document.querySelector('${menu} button, ${menu} .lgo')).color]`);
          assert.equal(bg, 'rgb(0, 0, 0)', '暗色選單用暗底');
          assert.equal(fg, 'rgb(236, 236, 239)', '暗色選單字是亮的');
        }
      }
      await shot(page, name);
      assert.deepEqual(page.errors, [], name + ' 頁面沒有錯誤');
    } finally { await done(); }
  }
});

// ：手機同一個面板往左滑進第二層，上面「‹ 模型」返回；選完整個收起
test('兩層選單：手機點「模型」滑進第二層（有動畫、有返回）、選完整個收起；電腦暗色側邊展開', async () => {
  for (const [tag, o] of [['手機-亮', {}], ['手機-暗', { dark: true }]]) {
    const { api, page, done } = await open(o);
    try {
      await page.waitFor(`${btnText} === 'Opus 5.5·高'`);
      await page.tap('#mdlBtn');
      await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
      await sleep(250);
      const r0 = await page.eval(rect('#mdlMenu'));
      assert.ok(r0.h <= 164, `${tag}：第一層矮（${r0.h}px，四列）`);
      await shot(page, `12-${tag}-第一層`);
      await page.tap('#mdlMenu [data-sub="model"]');
      await page.waitFor(`!document.querySelector('#mdlMenu [data-subp="model"]').hidden`);
      assert.equal(await page.eval(`getComputedStyle(document.querySelector('#mdlMenu [data-subp="model"]')).animationName`), 'mdlSubIn', '滑進第二層有動畫');
      assert.equal(await page.eval(`getComputedStyle(document.querySelector('#mdlMenu .mdlroot')).display`), 'none', '手機第一層讓位');
      await sleep(70);
      await shot(page, `13a-${tag}-第二層滑入動畫中`);
      await sleep(200);
      const r1 = await page.eval(rect('#mdlMenu'));
      assert.ok(r1.l >= 0 && r1.r <= 390.5 && r1.b <= 844, `${tag}：第二層在畫面內`);
      assert.match(await page.eval(`document.querySelector('#mdlMenu [data-subp="model"] .mdlback').textContent`), /模型/);
      await shot(page, `13-${tag}-第二層模型`);
      // 返回
      await page.tap('#mdlMenu [data-subp="model"] .mdlback');
      await page.waitFor(`document.querySelector('#mdlMenu [data-subp="model"]').hidden && getComputedStyle(document.querySelector('#mdlMenu .mdlroot')).display !== 'none'`, { what: '返回第一層' });
      assert.equal(await page.eval(`getComputedStyle(document.querySelector('#mdlMenu .mdlroot')).animationName`), 'mdlSubBack', '返回有動畫');
      await sleep(220);
      // 思考深度選「中」：送 /effort medium、整個收起，下次打開回到第一層
      await mdlSub(page, 'eff');
      await page.tap('#mdlMenu [data-eff="medium"]');
      await page.waitFor(`document.getElementById('mdlMenu').hidden`, { what: '選完整個收起' });
      assert.deepEqual(api.state.calls.filter(c => c.path === '/api/cmd').map(c => c.body.cmd), ['/effort medium']);
      await page.tap('#mdlBtn');
      await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
      assert.equal(await page.eval(`[...document.querySelectorAll('#mdlMenu [data-subp]')].every(p => p.hidden)`), true, '再打開回到第一層');
      assert.equal(await page.eval(`document.querySelector('#mdlMenu [data-sub="eff"] small').textContent`), '中', '第一層顯示新的值');
      assert.deepEqual(page.errors, []);
    } finally { await done(); }
  }
  const { page, done } = await open({ width: 1440, height: 900, mobile: false, dark: true });
  try {
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await sleep(250);
    await shot(page, '14-電腦-暗-第一層');
    await mdlSub(page, 'model');
    await shot(page, '15-電腦-暗-第二層模型');
    // 電腦：再點同一列收起第二層
    await page.tap('#mdlMenu [data-sub="model"]');
    await page.waitFor(`document.querySelector('#mdlMenu [data-subp="model"]').hidden`, { what: '再點收起第二層' });
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('減少動態：第二層直接切換、沒有動畫', async () => {
  const { page, done } = await open();
  try {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await page.tap('#mdlMenu [data-sub="model"]');
    await page.waitFor(`!document.querySelector('#mdlMenu [data-subp="model"]').hidden`);
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('#mdlMenu [data-subp="model"]')).animationName`), 'none');
  } finally { await done(); }
});
