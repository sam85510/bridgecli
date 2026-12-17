// 檢查：對話右上角的模型按鈕
// 真的 public/index.html＋假 API＋無頭 Chrome；手機 390 寬、電腦 1440 寬、亮色暗色
// 想留截圖：MODEL_SHOTS=<資料夾> node --test tests/page-model.test.mjs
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

async function open({ width = 390, height = 844, mobile = true, dark = false, kind = 'claude', quick = true, model = 'claude-opus-5-5', modelName = 'Opus 5.5', title = '測試對話' } = {}) {
  const st = defaultState();
  st.caps.quickModelChoices = quick;
  st.list[0].kind = kind; st.list[0].title = title;
  st.model = model; st.modelName = modelName;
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
  const dir = process.env.MODEL_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
// 頂列：模型按鈕、對話／CLI 切換都整個在畫面裡、彼此不疊、沒有橫向捲動
async function checkBar(page, width) {
  await sleep(300); // 等版面排好
  const m = await page.eval(rect('#mdlBtn')), seg = await page.eval(rect('#seg')), back = await page.eval(rect('#back')), tt = await page.eval(rect('.bar .tt'));
  assert.ok(m && m.w > 0, '模型按鈕看得到');
  assert.ok(m.l >= 0 && m.r <= width, `模型按鈕在畫面內（${m.l}～${m.r}）`);
  assert.ok(seg.r <= width + 0.5 && seg.l >= m.r - 0.5, `對話／CLI 切換在模型按鈕右邊、在畫面內（模型 ${m.r}，切換 ${seg.l}～${seg.r}）`);
  assert.ok(back.r <= tt.l + 0.5 && tt.r <= m.l + 0.5, '返回、標題、模型按鈕依序排、不疊');
  assert.ok(tt.w >= 60, `標題還留得下字（${tt.w}px）`);
  assert.ok(m.h <= 34, `按鈕縮小（${m.h}px）`);
  assert.equal(await page.eval(`(() => { const r = document.getElementById('mdlBtn').getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top - 5)?.closest('#mdlBtn'); })()`), true, '按鈕上下有多的按壓範圍，手指按得到');
  assert.equal(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), true, '沒有橫向捲動');
}

test('Claude 對話：按鈕顯示存檔的模型，展開有 Opus／Sonnet／Haiku／其他，目前那個打勾', async () => {
  const { api, page, done } = await open({ title: '一個很長很長的對話標題用來看會不會把右上角的按鈕擠掉' });
  try {
    await page.waitFor(`document.getElementById('mdlName').textContent === 'Opus 5.5'`, { what: '按鈕顯示 Opus 5.5' });
    await checkBar(page, 390);
    await shot(page, '1-手機-亮-收起');
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`, { what: '選單展開' });
    assert.equal(await page.eval(`getComputedStyle(document.getElementById('mdlMenu')).animationName`), 'mdlIn', '展開有小動畫');
    await sleep(250);
    const items = await page.eval(`[...document.querySelectorAll('#mdlMenu [data-mcmd]')].map(b => [b.dataset.mcmd, b.classList.contains('on')])`);
    assert.deepEqual(items, [['/model opus', true], ['/model sonnet', false], ['/model haiku', false], ['/model', false]]);
    const menu = await page.eval(rect('#mdlMenu'));
    assert.ok(menu.l >= 0 && menu.r <= 390, `選單在畫面內（${menu.l}～${menu.r}）`);
    await shot(page, '2-手機-亮-展開');

    // 點 Sonnet：送 /model sonnet、選單收起、按鈕字換成 Sonnet
    await mdlSub(page, 'model');
    await page.tap('#mdlMenu [data-mcmd="/model sonnet"]');
    await page.waitFor(`document.getElementById('mdlName').textContent === 'Sonnet'`, { what: '按鈕字換成 Sonnet' });
    const sent = api.state.calls.filter(c => c.path === '/api/cmd').map(c => c.body);
    assert.deepEqual(sent, [{ key: KEY, cmd: '/model sonnet' }]);
    await page.waitFor(`document.getElementById('mdlMenu').hidden`, { what: '選單收起（動畫跑完）' });
    assert.equal(await page.eval(`document.getElementById('mdlBtn').getAttribute('aria-expanded')`), 'false');
    // 指令選單裡的 Sonnet 也跟著打勾
    assert.equal(await page.eval(`(document.getElementById('cmdBtn').click(), document.querySelector('#modelRow [data-cmd="/model sonnet"]').classList.contains('on'))`), true);
    await page.eval(`cmdSheet(false)`);

    // 存檔裡出現新回覆（模型變了）→ 改照存檔顯示
    api.state.model = 'claude-sonnet-5-5'; api.state.modelName = 'Sonnet 5.5';
    api.state.items = [...api.state.items, { r: 'ai', t: '換好了', ts: new Date().toISOString() }];
    await page.waitFor(`document.getElementById('mdlName').textContent === 'Sonnet 5.5'`, { timeout: 8000, what: '下一則回覆後顯示 Sonnet 5.5' });

    // 點旁邊收起、Esc 收起
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await page.tap('#msgs');
    await page.waitFor(`document.getElementById('mdlMenu').hidden`, { what: '點旁邊收起' });
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await page.key('Escape', 'Escape', 27);
    await page.waitFor(`document.getElementById('mdlMenu').hidden`, { what: 'Esc 收起' });
    assert.deepEqual(page.errors, [], '頁面沒有錯誤');
  } finally { await done(); }
});

test('其他…：送 /model 並切到 CLI 畫面', async () => {
  const { api, page, done } = await open();
  try {
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
    await sleep(250);
    await mdlSub(page, 'model');
    await page.tap('#mdlMenu [data-mcmd="/model"]');
    await page.waitFor(`document.querySelector('#seg button[data-v="term"]').classList.contains('on')`, { what: '切到 CLI' });
    assert.deepEqual(api.state.calls.filter(c => c.path === '/api/cmd').map(c => c.body.cmd), ['/model']);
  } finally { await done(); }
});

test('Codex、Gemini 對話：讀不到模型清單時有「手動壓縮」和「切換模型…」，按鈕顯示「模型」', async () => {
  for (const kind of ['codex', 'gemini']) {
    const { api, page, done } = await open({ kind, model: undefined, modelName: undefined });
    try {
      await page.waitFor(`document.getElementById('mdlName').textContent === '模型'`, { what: kind + ' 顯示模型' });
      await page.tap('#mdlBtn');
      await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
      await sleep(250);
      const items = await page.eval(`[...document.querySelectorAll('#mdlMenu [data-mcmd]')].map(b => b.dataset.mcmd + '|' + b.textContent)`);
      assert.equal(items.length, 2, kind + ' 兩項');
      assert.match(items[0], /^\/compact\|手動壓縮/);
      assert.match(items[1], /^\/model\|.*切換模型/);
      if (kind === 'codex') await shot(page, '5-手機-Codex-展開');
      await mdlSub(page, 'model');
      await page.tap('#mdlMenu [data-mcmd="/model"]');
      await page.waitFor(`document.querySelector('#seg button[data-v="term"]').classList.contains('on')`, { what: '切到 CLI' });
      assert.deepEqual(api.state.calls.filter(c => c.path === '/api/cmd').map(c => c.body.cmd), ['/model']);
    } finally { await done(); }
  }
});

test('讀不到模型：按鈕顯示「模型」', async () => {
  const { page, done } = await open({ model: '', modelName: '' });
  try {
    await sleep(500);
    assert.equal(await page.eval(`document.getElementById('mdlName').textContent`), '模型');
  } finally { await done(); }
});

test('電腦 1440 寬、手機暗色：頂列放得下、選單在畫面內', async () => {
  for (const [name, o, w] of [['3-電腦-亮-展開', { width: 1440, height: 900, mobile: false }, 1440], ['4-手機-暗-展開', { dark: true }, 390], ['6-電腦-暗-展開', { width: 1440, height: 900, mobile: false, dark: true }, 1440]]) {
    const { page, done } = await open(o);
    try {
      await page.waitFor(`document.getElementById('mdlName').textContent === 'Opus 5.5'`);
      await checkBar(page, w);
      await page.tap('#mdlBtn');
      await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
      await sleep(250);
      const menu = await page.eval(rect('#mdlMenu'));
      assert.ok(menu.l >= 0 && menu.r <= w, `${name} 選單在畫面內`);
      if (o.dark) {
        const [bg, fg] = await page.eval(`(() => { const s = getComputedStyle(document.querySelector('#mdlMenu button')); return [getComputedStyle(document.getElementById('mdlMenu')).backgroundColor, s.color]; })()`);
        assert.equal(bg, 'rgb(0, 0, 0)', '暗色時選單用暗底（跟頂列同一個 --card）');
        assert.equal(fg, 'rgb(236, 236, 239)', '暗色時選單字是亮的');
      }
      await shot(page, name);
    } finally { await done(); }
  }
});
