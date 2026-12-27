// 切對話、送出、草稿撞在一起的問題（題號是內部測試報告的編號）
// 共同毛病：等伺服器回應回來才看「現在開的是哪個對話」，或兩個東西撞在一起。每題照報告的重現步驟寫一項。
// 真的 public/index.html＋假 API＋無頭 Chrome。各對話的畫面、延遲用頁面裡包一層 fetch 模擬（不改共用的 fakeapi）。
// 驗證測試抓得到舊 bug：BRIDGE_TEST_INDEX=<修之前的 index.html> node --test tests/page-switch-race.test.mjs（除了標「對照」的那項，要全部失敗）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, KEY } from './lib/fakeapi.mjs';
import { sleep, prodCaps } from './lib/instance.mjs';

let B;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  B = await launchChrome();
});
after(async () => {
  await B?.close();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

const A = KEY, KB = 'T:22222222-2222-3333-4444-555555555555', KC = 'T:33333333-2222-3333-4444-555555555555';
const NEWK = 'T:44444444-2222-3333-4444-555555555555';
const SCR_A = ' Do you want to make this edit to 筆記.txt?\n ❯ 1. Yes\n   2. Yes, allow all edits during this session\n   3. No, and tell Claude what to do differently\n';
const SCR_B = ' Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do differently\n';
const SCR_MENU = ' Allow computer control?\n ❯ Allow\n   Allow for this session\n   Deny\n';

// 頁面裡包一層 fetch：/api/screen 依對話回不同畫面；window.__DELAY[路徑前綴+key] 可讓某個對話的某個要求慢一點
const HOOK = `(() => {
  window.__SCREEN = {}; window.__DELAY = {}; window.__UPLOAD = 0;
  const real = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const url = new URL(String(u), location.href), key = url.searchParams.get('key') || '';
    const d = window.__DELAY[url.pathname + ':' + key] ?? window.__DELAY[url.pathname];
    if (d) await new Promise(r => setTimeout(r, d));
    if (url.pathname === '/api/screen') return new Response(JSON.stringify({ text: window.__SCREEN[key] ?? 'ready\\n> ' }), { headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/api/upload') { window.__UPLOAD++; return new Response(JSON.stringify({ path: '/tmp/up/' + url.searchParams.get('name') }), { headers: { 'content-type': 'application/json' } }); }
    return real(u, o);
  };
})();`;

function state() {
  const st = defaultState();
  const row = st.list[0];
  st.caps.accounts.push({ id: 'U', label: '帳U', provider: 'codex', canLaunch: true, toDesktop: false, fromDesktop: false });
  st.list = [
    { ...row, key: A, title: '甲對話', status: 'wait' },
    { ...row, key: KB, title: '乙對話', status: 'wait', mtime: Date.now() - 1000 },
    { ...row, key: KC, title: '丙閒著', status: 'idle', mtime: Date.now() - 2000 },
  ];
  st.itemsBy = { [A]: [{ r: 'ai', t: '甲的訊息', ts: new Date(Date.now() - 60000).toISOString() }], [KB]: [{ r: 'ai', t: '乙的訊息', ts: new Date(Date.now() - 60000).toISOString() }], [KC]: [{ r: 'ai', t: '丙的訊息', ts: new Date(Date.now() - 60000).toISOString() }] };
  st.msgsBy = { [A]: { wait: true, status: 'wait' }, [KB]: { wait: true, status: 'wait' } };
  st.switchPreview = { ok: true, notes: [], from: { label: '測試帳', loggedIn: true, perm: { mode: '每次都問' }, tools: [], shared: { on: false } }, to: { label: '帳U', loggedIn: true, perm: { mode: '每次都問' }, tools: [], shared: { on: false } } };
  return st;
}
async function open({ width = 390, height = 844, mobile = true, st = state(), api } = {}) {
  api ||= await startFakeApi(st);
  const page = await B.newPage({ width, height, mobile });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK });
  await page.goto(api.url);
  await page.eval(`window.__SCREEN[${JSON.stringify(A)}] = ${JSON.stringify(SCR_A)}; window.__SCREEN[${JSON.stringify(KB)}] = ${JSON.stringify(SCR_B)};`);
  await page.waitFor(`!!document.querySelector('.item[data-key="${KC}"]')`, { what: '清單出現三個對話' });
  return { api, page, async done() { await page.close(); await api.close(); } };
}
const go = (page, k) => page.eval(`openChat(${JSON.stringify(k)})`);
const back = page => page.eval(`closeChat()`);
const waitQ = page => page.eval(`document.getElementById('wait').hidden ? '' : document.getElementById('waitQ').textContent + '|' + document.getElementById('waitOpts').textContent`);
const typeIn = (page, t) => page.eval(`(() => { const i = document.getElementById('input'); i.value = ${JSON.stringify(t)}; i.dispatchEvent(new Event('input')); })()`);

test('第 1 題：甲、乙都在等你按，開甲→返回→開乙，「允許」框要換成乙在問的（rm -rf），不能還是甲的', async () => {
  const { page, done } = await open();
  try {
    await go(page, A);
    await page.waitFor(`/筆記\\.txt/.test(document.getElementById('waitQ').textContent) && !document.getElementById('wait').hidden`, { what: '甲的問題出現' });
    await back(page);
    await go(page, KB);
    await page.waitFor(`/乙的訊息/.test(document.getElementById('msgs').textContent)`, { what: '乙打開' });
    const seen = [];
    for (let i = 0; i < 30; i++) { seen.push(await waitQ(page)); await sleep(100); }
    assert.ok(!seen.some(s => /筆記\.txt/.test(s)), '開乙之後不能再看到甲的「要改筆記.txt 嗎」：' + seen.find(s => /筆記/.test(s)));
    assert.match(seen.at(-1), /要繼續嗎/, '最後看到的是乙在問的');
  } finally { await done(); }
});

test('第 1 題：從等你按的甲切到閒著的丙，讀取中也不能露出甲的允許按鈕', async () => {
  const { page, done } = await open();
  try {
    await go(page, A);
    await page.waitFor(`/筆記\\.txt/.test(document.getElementById('waitQ').textContent) && !document.getElementById('wait').hidden`, { what: '甲的問題出現' });
    await page.eval(`window.__DELAY['/api/msgs:${KC}'] = 1500`);
    await back(page);
    await go(page, KC);
    assert.equal(await page.eval(`document.getElementById('wait').hidden`), true, '一換對話就收掉允許框');
  } finally { await done(); }
});

test('第 2 題：甲的選項慢 2 秒，開甲→丙→乙，甲晚回來的選項不能蓋掉乙的', async () => {
  const { page, done } = await open();
  try {
    await page.eval(`window.__DELAY['/api/screen:${A}'] = 2000`);
    await go(page, A);
    await page.waitFor(`!document.getElementById('wait').hidden`, { what: '甲的允許框出現（選項還在讀）' });
    await go(page, KC); await sleep(150);
    await go(page, KB);
    await page.waitFor(`/要繼續嗎/.test(document.getElementById('waitQ').textContent)`, { what: '乙的問題出現' });
    await sleep(2500);
    const q = await waitQ(page);
    assert.doesNotMatch(q, /筆記\.txt/, '甲的選項晚回來不能蓋到乙：' + q);
    assert.match(q, /要繼續嗎/);
  } finally { await done(); }
});

test('第 1 題：按允許時送出去的一定是畫面上那個對話；換對話途中留下的舊按鈕按了不送', async () => {
  const { api, page, done } = await open();
  try {
    await go(page, A);
    await page.waitFor(`/筆記\\.txt/.test(document.getElementById('waitQ').textContent) && !document.getElementById('wait').hidden`, { what: '甲的問題出現' });
    // 模擬「舊按鈕還在，CUR 已經換成乙」：直接把 CUR 換掉再按
    await page.eval(`CUR = LIST.find(x => x.key === ${JSON.stringify(KB)})`);
    await page.eval(`document.querySelector('#waitOpts button[data-k="1"]').click()`);
    await sleep(500);
    const keys = api.state.calls.filter(c => c.path === '/api/key');
    assert.ok(!keys.some(c => c.body?.key === KB), '乙沒在看這組按鈕，不能送給乙：' + JSON.stringify(keys.map(c => c.body)));
  } finally { await done(); }
});

test('第 3 題：按過「⋯」再開別的對話，要照常打開、沒有錯誤，頂列圖釘不變成「取消置頂」', async () => {
  const { page, done } = await open();
  try {
    await go(page, A);
    await page.waitFor(`/甲的訊息/.test(document.getElementById('msgs').textContent)`, { what: '甲打開' });
    await page.eval(`document.getElementById('cmdBtn').click()`);
    await sleep(200);
    await page.eval(`cmdSheet(false)`);
    await back(page);
    await go(page, KB);
    await page.waitFor(`/乙的訊息/.test(document.getElementById('msgs').textContent)`, { timeout: 5000, what: '乙照常打開（不能卡在讀取中）' });
    assert.deepEqual(page.errors, [], '頁面沒有錯誤');
    assert.ok(await page.eval(`!!document.querySelector('#chat #pinN')`), '頂列圖釘的數字還在');
    assert.doesNotMatch(await page.eval(`document.querySelector('#chat .bar').textContent`), /取消置頂/, '頂列不出現「取消置頂」');
  } finally { await done(); }
});

test('第 10 題：在甲上傳中切到乙，附件留在甲，不跑到乙', async () => {
  const { page, done } = await open();
  try {
    await page.eval(`window.__DELAY['/api/upload'] = 1200`);
    await go(page, A);
    await page.waitFor(`/甲的訊息/.test(document.getElementById('msgs').textContent)`, { what: '甲打開' });
    await page.eval(`attFiles([new File(['甲的檔'], '甲的檔.txt', { type: 'text/plain' })]); 0`);
    await sleep(200);
    await go(page, KB);
    await page.waitFor(`window.__UPLOAD === 1`, { what: '上傳完成' });
    await sleep(300);
    assert.equal(await page.eval(`ATT.length`), 0, '乙的框裡沒有甲的附件');
    assert.equal(await page.eval(`document.getElementById('chips').hidden`), true);
    await go(page, A);
    await sleep(200);
    assert.deepEqual(await page.eval(`ATT.map(a => a.name)`), ['甲的檔.txt'], '回到甲附件在');
  } finally { await done(); }
});

test('第 11 題：開新對話後去別的對話打字，開好時不自動跳走，打的字留在原本的對話', async () => {
  const { api, page, done } = await open();
  try {
    await page.eval(`NEWJOB = { name: 'n1', at: Date.now() }`);
    await go(page, KB);
    await page.waitFor(`/乙的訊息/.test(document.getElementById('msgs').textContent)`, { what: '乙打開' });
    await page.eval(`document.getElementById('input').focus()`);
    await typeIn(page, '我在乙打到一半');
    api.state.list = [...api.state.list, { ...api.state.list[2], key: NEWK, title: '新開的', mtime: Date.now() }];
    api.state.pending = [{ name: 'n1', what: '測試帳', state: '好了', key: NEWK, at: Date.now() }];
    await page.eval(`refresh()`);
    await sleep(1200);
    assert.equal(await page.eval(`CUR.key`), KB, '正在打字時不跳到新對話');
    assert.equal(await page.eval(`document.getElementById('input').value`), '我在乙打到一半');
    assert.equal(await page.eval(`document.getElementById('newbar').hidden`), false, '上面提示新對話開好了');
    assert.ok(await page.eval(`!!document.querySelector('#newbar button[data-nbgo]:not([hidden])')`), '有一顆可以進去的按鈕');
    await page.eval(`document.querySelector('#newbar button[data-nbgo]').click()`);
    await page.waitFor(`CUR && CUR.key === ${JSON.stringify(NEWK)}`, { what: '按了才進新對話' });
    await go(page, KB); await sleep(200);
    assert.equal(await page.eval(`document.getElementById('input').value`), '我在乙打到一半', '乙的草稿還在');
  } finally { await done(); }
});

test('第 11 題（對照）：沒在打字時，開好照舊直接進去', async () => {
  const { api, page, done } = await open();
  try {
    await page.eval(`NEWJOB = { name: 'n1', at: Date.now() }`);
    api.state.list = [...api.state.list, { ...api.state.list[2], key: NEWK, title: '新開的', mtime: Date.now() }];
    api.state.pending = [{ name: 'n1', what: '測試帳', state: '好了', key: NEWK, at: Date.now() }];
    await page.eval(`refresh()`);
    await page.waitFor(`CUR && CUR.key === ${JSON.stringify(NEWK)}`, { what: '直接進新對話' });
  } finally { await done(); }
});

test('第 12 題：送出還沒回應時接著打的下一句不會被清掉，草稿也有存', async () => {
  const { api, page, done } = await open();
  try {
    api.state.delay['/api/send'] = 1500;
    await go(page, KC);
    await page.waitFor(`/丙的訊息/.test(document.getElementById('msgs').textContent)`, { what: '丙打開' });
    await typeIn(page, '第一句');
    await page.eval(`sendMsg(); 0`);
    await sleep(300);
    await typeIn(page, '第二句');
    await page.waitFor(`!inFlight.size`, { timeout: 4000, what: '送出回來' });
    await sleep(200);
    assert.equal(await page.eval(`document.getElementById('input').value`), '第二句', '下一句留著');
    assert.equal(await page.eval(`JSON.parse(localStorage.getItem('bdrafts') || '{}')[${JSON.stringify(KC)}]?.t`), '第二句', '草稿有存');
    assert.equal(api.state.calls.filter(c => c.path === '/api/send').at(-1)?.body?.text, '第一句');
  } finally { await done(); }
});

test('第 12 題：按送出馬上清空，接著打的那句不會跟送出的混在一起', async () => {
  const { api, page, done } = await open();
  try {
    api.state.delay['/api/send'] = 1500;
    await go(page, KC);
    await page.waitFor(`/丙的訊息/.test(document.getElementById('msgs').textContent)`, { what: '丙打開' });
    await typeIn(page, '第一句');
    await page.eval(`sendMsg(); 0`);
    await sleep(300);
    // 按送出的當下框就清空了，接著打的從空的框開始
    assert.equal(await page.eval(`document.getElementById('input').value`), '');
    await typeIn(page, '第二句');
    await page.waitFor(`!inFlight.size`, { timeout: 4000, what: '送出回來' });
    assert.equal(await page.eval(`document.getElementById('input').value`), '第二句');
  } finally { await done(); }
});

test('第 14 題：開新對話停在「信任資料夾」，上面直接有「看畫面」；按叉關掉不會又跳回來', async () => {
  const { api, page, done } = await open();
  try {
    await page.eval(`NEWJOB = { name: 'n2', at: Date.now() }`);
    api.state.pending = [{ name: 'n2', what: '測試帳', state: '在問要不要信任這個資料夾，按「看畫面」選', ask: true, at: Date.now() }];
    await page.eval(`refresh()`);
    await sleep(400);
    const t = await page.eval(`document.getElementById('newbar').textContent`);
    assert.doesNotMatch(t, /十幾秒是正常的/, '不能只說等 AI 啟動：' + t);
    assert.match(t, /信任/);
    assert.ok(await page.eval(`(() => { const b = document.querySelector('#newbar button[data-nbgo]'); return !!b && !b.hidden && /看畫面/.test(b.textContent); })()`), '有「看畫面」');
    await page.eval(`document.getElementById('nbX').click()`);
    await sleep(100);
    await page.eval(`refresh()`); await sleep(400);
    assert.equal(await page.eval(`document.getElementById('newbar').hidden`), true, '按叉關掉後不再跳回來');
    // 清單上那條也要有「看畫面」（原本被藏起來）
    assert.ok(await page.eval(`!!document.querySelector('#pend button[data-pend="n2"]')`), '清單上方有「看畫面」');
    await page.eval(`document.querySelector('#pend button[data-pend="n2"]').click()`);
    await page.waitFor(`document.getElementById('pendSheet').classList.contains('show')`, { what: '打開畫面' });
  } finally { await done(); }
});

test('第 16 題：手機返回鍵先關最上面那層：對話裡開「⋯」按返回只關指令區、對話留著', async () => {
  const { page, done } = await open();
  try {
    await go(page, A);
    await page.waitFor(`/甲的訊息/.test(document.getElementById('msgs').textContent)`, { what: '甲打開' });
    await page.eval(`document.getElementById('cmdBtn').click()`);
    await sleep(200);
    await page.eval(`history.back()`); await sleep(400);
    assert.equal(await page.eval(`document.getElementById('cmdSheet').classList.contains('show')`), false, '指令區關了');
    assert.equal(await page.eval(`CUR && CUR.key`), A, '對話還開著');
    await page.eval(`history.back()`); await sleep(400);
    assert.equal(await page.eval(`CUR`), null, '再按一次返回才回清單');
  } finally { await done(); }
});

test('第 16 題：清單上開「新增」打字後按返回，只關面板、不離開網頁', async () => {
  const { page, done } = await open();
  try {
    await page.eval(`document.getElementById('plus').click()`); await sleep(300);
    assert.equal(await page.eval(`document.getElementById('sheet').classList.contains('show')`), true);
    await page.eval(`document.getElementById('newText').value = '要做的事'`);
    await page.eval(`history.back()`); await sleep(500);
    assert.equal(await page.eval(`location.protocol + (document.getElementById('sheet') ? 'ok' : '')`), 'http:ok', '還在 BridgeCLI');
    assert.equal(await page.eval(`document.getElementById('sheet').classList.contains('show')`), false, '面板關了');
    assert.equal(await page.eval(`document.getElementById('newText').value`), '要做的事', '字還在');
  } finally { await done(); }
});

test('第 17 題：「開子視窗」小框開著按 ⌥↓ 換對話，確定後還是從開框那個對話開', async () => {
  const { api, page, done } = await open({ width: 1440, height: 900, mobile: false });
  try {
    await go(page, A);
    await page.waitFor(`/甲的訊息/.test(document.getElementById('msgs').textContent)`, { what: '甲打開' });
    await page.eval(`spawnSheet(true)`);
    await page.eval(`hkMove(1)`); await sleep(300);
    assert.notEqual(await page.eval(`CUR.key`), A, '⌥↓ 換到別的對話了（重現條件）');
    await page.eval(`document.getElementById('spawnText').value = '子任務'; document.getElementById('goSpawn').click()`);
    await sleep(500);
    const c = api.state.calls.find(x => x.path === '/api/spawn');
    assert.equal(c?.body?.key, A, '從開框時那個（甲）開');
  } finally { await done(); }
});

test('第 17 題：「換家」小框開著按 ⌥↓ 換對話，確定後換的還是開框那個對話', async () => {
  const { api, page, done } = await open({ width: 1440, height: 900, mobile: false });
  try {
    await go(page, A);
    await page.waitFor(`/甲的訊息/.test(document.getElementById('msgs').textContent)`, { what: '甲打開' });
    await page.eval(`switchSheet(true)`);
    await page.waitFor(`!document.getElementById('goSwitch').disabled`, { what: '換家可以按' });
    await page.eval(`hkMove(1)`); await sleep(300);
    assert.notEqual(await page.eval(`CUR.key`), A);
    await page.eval(`document.getElementById('goSwitch').click()`);
    await sleep(500);
    const c = api.state.calls.find(x => x.path === '/api/switch');
    assert.equal(c?.body?.key, A, '換的是甲');
  } finally { await done(); }
});

test('第 18 題：在甲切權限模式，途中開乙，整串按鍵都送給甲', async () => {
  const { api, page, done } = await open({ width: 1440, height: 900, mobile: false });
  try {
    api.state.msgsBy[A] = { mode: '每次都問' }; api.state.msgsBy[KB] = { mode: '每次都問' };
    await go(page, A);
    await page.waitFor(`/甲的訊息/.test(document.getElementById('msgs').textContent)`, { what: '甲打開' });
    await page.eval(`setMode('只規劃不動手'); 0`);
    await sleep(1000);
    await go(page, KB);
    await sleep(6500);
    const keys = api.state.calls.filter(c => c.path === '/api/key').map(c => c.body?.key);
    assert.ok(keys.length >= 2, '有送切換鍵');
    assert.ok(keys.every(k => k === A), '全部送給甲：甲 ' + keys.filter(k => k === A).length + '、別的 ' + keys.filter(k => k !== A).length);
  } finally { await done(); }
});

test('第 18 題：沒編號的選單（移幾格再確定），途中開乙，按鍵都送給原本那個', async () => {
  const { api, page, done } = await open({ width: 1440, height: 900, mobile: false });
  try {
    api.state.delay['/api/key'] = 300;
    await page.eval(`window.__SCREEN[${JSON.stringify(A)}] = ${JSON.stringify(SCR_MENU)}`);
    await go(page, A);
    await page.waitFor(`!!document.querySelector('#waitOpts button[data-mv="2"]')`, { what: '沒編號選單的按鈕' });
    await page.eval(`document.querySelector('#waitOpts button[data-mv="2"]').click()`);
    await sleep(150);
    await go(page, KB);
    await sleep(1500);
    const keys = api.state.calls.filter(c => c.path === '/api/key').map(c => c.body);
    assert.equal(keys.length, 3, '下、下、確定');
    assert.ok(keys.every(k => k.key === A), '都送給甲：' + JSON.stringify(keys));
  } finally { await done(); }
});

test('第 19 題：換家後，打到一半的字跟著搬到新的對話', async () => {
  const { api, page, done } = await open();
  try {
    await go(page, KC);
    await page.waitFor(`/丙的訊息/.test(document.getElementById('msgs').textContent)`, { what: '丙打開' });
    await typeIn(page, '換家前打到一半');
    await page.eval(`swStart({ name: 'sw1', from: ${JSON.stringify(KC)}, to: '帳U' })`);
    api.state.list = [...api.state.list, { ...api.state.list[2], key: NEWK, title: '丙閒著', mtime: Date.now() }];
    api.state.pending = [{ name: 'sw1', what: '帳U', state: '好了', key: NEWK, at: Date.now() }];
    await page.waitFor(`CUR && CUR.key === ${JSON.stringify(NEWK)}`, { timeout: 6000, what: '進到新的對話' });
    await sleep(200);
    assert.equal(await page.eval(`document.getElementById('input').value`), '換家前打到一半');
  } finally { await done(); }
});

test('第 20 題：開兩個分頁各打各的，重整其中一個，草稿不互相蓋掉', async () => {
  const api = await startFakeApi(state());
  const p1 = await open({ api }), p2 = await open({ api });
  try {
    await go(p1.page, A); await sleep(300);
    await go(p2.page, KB); await sleep(300);
    await typeIn(p1.page, '分頁一在甲');
    await typeIn(p2.page, '分頁二在乙');
    await p1.page.goto(api.url);
    await p1.page.waitFor(`!!document.querySelector('.item[data-key="${A}"]')`, { what: '分頁一重整好' });
    await go(p1.page, A); await sleep(300);
    assert.equal(await p1.page.eval(`document.getElementById('input').value`), '分頁一在甲', '甲的草稿還在');
    await go(p1.page, KB); await sleep(300);
    assert.equal(await p1.page.eval(`document.getElementById('input').value`), '分頁二在乙', '乙的草稿也在');
  } finally { await p1.page.close(); await p2.page.close(); await api.close(); }
});

test('第 1、2 題補充（跟 Mac 膠囊同一套）：第一項是「以後都不問」的選項時，不給「這次允許」大顆藍鈕，照原文列出來', async () => {
  const { page, done } = await open();
  try {
    const once = ['Yes', 'Yes (y)', 'yes.', 'Allow', 'Allow once', 'Yes, allow once', 'Yes, proceed', 'Proceed', 'Approve'];
    const risky = ['Yes, and auto-accept edits', 'Yes, and bypass permissions', "Yes, and don't ask again for this command", 'Allow always', 'Always allow', 'Yes, allow all edits during this session'];
    assert.deepEqual(await page.eval(`${JSON.stringify(once)}.filter(t => waitLabel(t) !== '好，這次允許')`), [], '這幾種才算單純允許這一次');
    assert.deepEqual(await page.eval(`${JSON.stringify(risky)}.filter(t => (typeof waitOnce === 'function' && waitOnce(t)) || waitLabel(t) === '好，這次允許' || waitLabel(t) === '好，允許')`), [], '這幾種不能寫成允許這一次');
    const PLAN = ' Would you like to proceed?\n ❯ 1. Yes, and auto-accept edits\n   2. Yes, and manually approve edits\n   3. No, keep planning\n';
    await page.eval(`window.__SCREEN[${JSON.stringify(A)}] = ${JSON.stringify(PLAN)}`);
    await go(page, A);
    await page.waitFor(`!!document.querySelector('#waitOpts button[data-k="1"]')`, { what: '選項出現' });
    const b1 = await page.eval(`(() => { const b = document.querySelector('#waitOpts button[data-k="1"]'); return { y: b.classList.contains('y'), t: b.textContent }; })()`);
    assert.equal(b1.y, false, '第一項不是單純允許：不當主要按鈕');
    assert.match(b1.t, /auto-accept edits/, '照原文寫出來：' + b1.t);
    assert.doesNotMatch(await page.eval(`document.getElementById('waitOpts').textContent`), /這次允許/);
    // 對照：單純 Yes 照舊是「好，這次允許」主要按鈕
    await page.eval(`window.__SCREEN[${JSON.stringify(KB)}] = ' Do you want to proceed?\\n ❯ 1. Yes (y)\\n   2. No\\n'`);
    await go(page, KB);
    await page.waitFor(`/這次允許/.test(document.getElementById('waitOpts').textContent)`, { what: '乙的單純 Yes' });
    assert.equal(await page.eval(`document.querySelector('#waitOpts button[data-k="1"]').classList.contains('y')`), true);
  } finally { await done(); }
});

test('換家先取得新編號，仍須等人完成登入才接回', async () => {
  const {page,done}=await open();
  try {
    await go(page,KC);
    const result=await page.eval(`(() => {
      const from=CUR.key, key=${JSON.stringify(NEWK)}, name='ask-1';
      LIST.push({...CUR,key,prev:from,swName:name});
      SWJOB={from,name,to:'帳U',at:Date.now()};
      swTick([{name,key,state:'登入',ask:true}]);
      const waiting=CUR.key===from && PENDNAME===name;
      swTick([{name,key,state:'開啟中'}]);
      const stayed=CUR.key===from;
      swTick([{name,key,state:'好了'}]);
      return [waiting,stayed,CUR.key===key,!PENDNAME];
    })()`);
    assert.deepEqual(result,[true,true,true,true]);
  } finally { await done(); }
});
