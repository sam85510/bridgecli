// 檢查：對話延續的畫面
// 在原視窗按換家 → 同一個視窗畫分隔線「從這裡換成 X（時間）」→ 新那家開好直接進去，上面接著原本那段（淡一點）、下面是新的；
// 清單只留一列（標題沿用）；換過三次一路往上看得到；手機 390、電腦 1440、亮暗色；整頁不往下拉
// 真的 public/index.html＋假 API＋無頭 Chrome。想留截圖：CONT_SHOTS=<資料夾> node --test tests/page-continue.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

const t0 = Date.now();
const iso = m => new Date(t0 - m * 60000).toISOString();
const K2 = 'X:aaaaaaaa-0000-0000-0000-000000000002', K3 = 'T:aaaaaaaa-0000-0000-0000-000000000003', K4 = 'X:aaaaaaaa-0000-0000-0000-000000000004';
const TITLE = '銷售頁第三段改短';
const row = (key, acct, kind, label, extra = {}) => ({ key, acct, kind, acctLabel: label, title: TITLE, section: 'ws', status: 'idle', canType: true, where: '終端機', last: '', mtime: t0, ctx: null, pinned: false, ...extra });
function seg(n, from) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ r: 'me', t: `${from}：第 ${i + 1} 個問題，幫我看這段`, ts: iso(90 - i * 4) });
    out.push({ r: 'ai', t: `${from} 第 ${i + 1} 則回覆。` + '這是比較長的說明文字，'.repeat(i % 3 + 2), ts: iso(89 - i * 4) });
  }
  return out;
}
function state() {
  const st = defaultState();
  st.caps.accounts.push({ id: 'X', label: 'Codex', provider: 'codex', canLaunch: true, toDesktop: false, fromDesktop: false });
  st.list = [row(KEY, 'T', 'claude', '測試帳'),
    row('T:bbbbbbbb-0000-0000-0000-000000000001', 'T', 'claude', '測試帳', { title: '整理會議紀錄', mtime: t0 - 600000 }),
    row('T:bbbbbbbb-0000-0000-0000-000000000002', 'T', 'claude', '測試帳', { title: '出 T12 成片', mtime: t0 - 900000 })];
  st.items = seg(8, '帳一');
  st.switchPreview = { ok: true, notes: [{ t: '權限：改檔不問 → 照 Codex 沙盒' }], from: { label: '測試帳', loggedIn: true, perm: { mode: '改檔不問' }, tools: [], shared: { on: false } }, to: { label: 'Codex', loggedIn: true, perm: { mode: '照 Codex 沙盒' }, tools: [], shared: { on: false } } };
  return st;
}
// 換好之後的樣子：K2（Codex）接在 K1 後面
function switched(st, at) {
  st.list = [row(K2, 'X', 'codex', 'Codex', { prev: KEY }), ...st.list.slice(1)];
  st.folded = [{ ...row(KEY, 'T', 'claude', '測試帳'), foldedInto: K2 }];
  st.prevOf[K2] = KEY;
  st.itemsBy[K2] = [{ r: 'me', t: '請用繁體中文。這個對話是從〈' + TITLE + '〉換到你這邊接著做的…', ts: new Date(at).toISOString(), sw: 1 },
    { r: 'ai', t: '我接到了：第三段已改短，下一步改結尾。新段記號', ts: new Date(at + 20000).toISOString() }];
  st.chains[K2] = [{ key: KEY, acct: 'T', acctLabel: '測試帳', kind: 'claude', alive: true, items: seg(8, '帳一'), sw: { at, from: '測試帳', to: 'Codex' } }];
  st.pending = [{ name: 'sw-1', what: 'Codex', state: '好了', key: K2, at }];
}

async function open({ width = 390, height = 844, mobile = true, dark = false, st = state() } = {}) {
  const api = await startFakeApi(st);
  const page = await B.newPage({ width, height, mobile });
  if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
  return { api, page, async done() { await page.close(); await api.close(); } };
}
async function shot(page, name) {
  const dir = process.env.CONT_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await sleep(350); // 等動畫
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
const noPageScroll = `document.documentElement.scrollHeight <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth`;
const visible = sel => `(() => { const b = document.getElementById('msgs').getBoundingClientRect(), e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.bottom > b.top && r.top < b.bottom && r.height > 0; })()`;
const rowsShown = `[...document.querySelectorAll('#items .item[data-key]')].map(e => e.dataset.key)`;

for (const [tag, width, height, mobile] of [['手機', 390, 844, true], ['電腦', 1440, 900, false]]) {
  for (const dark of [false, true]) {
    const name = `${tag}-${dark ? '暗' : '亮'}`;
    test(`${name}：原視窗按換家 → 分隔線、開好直接進新對話；上面原本那段淡一點；清單只留一列`, async () => {
      const st = state();
      let at = 0;
      st.onSwitch = (body, s) => { at = Date.now(); s.pending = [{ name: 'sw-1', what: 'Codex・換家', state: '換家：開啟中', at }]; return { name: 'sw-1' }; };
      const { api, page, done } = await open({ width, height, mobile, dark, st });
      try {
        await page.eval(`openChat(${JSON.stringify(KEY)})`);
        await page.waitFor(`document.querySelectorAll('#msgs .bub[data-mid]').length === 16`, { what: '原本那段 16 則' });
        await page.eval(`switchSheet(true)`);
        await page.waitFor(`!document.getElementById('goSwitch').disabled`, { what: '比對好、可以按換過去' });
        await shot(page, `${name}-1-換家確認`);
    await sleep(450); // 面板滑上來的動畫跑完再按
    await page.tap('#goSwitch');
        await page.waitFor(`/從這裡換成 Codex（\\d+\\/\\d+ \\d\\d:\\d\\d）/.test(document.querySelector('#msgs .swline')?.textContent || '')`, { what: '同一個視窗出現分隔線' });
        assert.match(await page.eval(`document.querySelector('#msgs .swwait').textContent`), /正在開 Codex/);
        assert.equal(await page.eval(visible('#msgs .swline')), true, '分隔線捲到看得到');
        assert.equal(api.state.calls.find(c => c.path === '/api/switch').body.to, 'X');
        assert.equal(await page.eval(`[...document.querySelectorAll('#pend .pend')].some(e => /換家/.test(e.textContent))`), false, '上面不另外跳一條開啟中');
        await shot(page, `${name}-2-換家中分隔線`);
        // 新那家開好：伺服器回 key → 直接進去
        switched(api.state, at);
        await page.waitFor(`CUR && CUR.key === ${JSON.stringify(K2)} && !!document.querySelector('#msgs .chainseg') && /新段記號/.test(document.getElementById('msgs').textContent)`, { timeout: 10000, what: '直接進到新對話，上面接著原本那段' });
        const segTxt = await page.eval(`document.querySelector('#msgs .chainseg').textContent`);
        assert.match(segTxt, /原本在 測試帳・還開著/);
        assert.match(segTxt, /帳一 第 8 則回覆/);
        assert.match(await page.eval(`document.querySelector('#msgs .swline').textContent`), /從這裡換成 Codex/);
        assert.equal(await page.eval(`document.querySelectorAll('#msgs .swline').length`), 1);
        assert.match(await page.eval(`document.querySelector('#msgs .swfold').textContent`), /已把前面的對話交給 Codex/, '交接訊息收成一行');
        assert.ok(!(await page.eval(`document.getElementById('msgs').textContent`)).includes('請用繁體中文。這個對話是從'), '交接訊息全文不攤開');
        await sleep(400); // 第一次出現的淡入動畫跑完
        const op = Number(await page.eval(`getComputedStyle(document.querySelector('#msgs .chainseg .bub.ai')).opacity`));
        assert.ok(op > 0.4 && op < 0.8, '原本那段淡一點（' + op + '）');
        // 順序：原本那段 → 分隔線 → 新的
        assert.equal(await page.eval(`(() => { const m = document.getElementById('msgs'), a = m.querySelector('.chainseg'), b = m.querySelector('.swline'), c = [...m.querySelectorAll('.bub.ai')].pop(); return !!(a.compareDocumentPosition(b) & 4) && !!(b.compareDocumentPosition(c) & 4) && /新段記號/.test(c.textContent); })()`), true);
        assert.equal(await page.eval(visible('#msgs .bub.ai:last-child, #msgs .bub.ai:last-of-type')), true, '一進去看得到新的');
        await shot(page, `${name}-3-換好進新對話`);
        // 往上捲看得到原本那段
        await page.eval(`document.getElementById('msgs').scrollTop = 0`);
        await sleep(100);
        assert.equal(await page.eval(visible('#msgs .chainseg .seghead')), true, '往上捲看得到原本那段');
        await shot(page, `${name}-4-往上看原本那段`);
        assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉，只有對話區自己捲');
        await page.waitFor("!document.getElementById('latestMsg').hidden");
        await page.tap('#latestMsg');
        await page.waitFor("document.getElementById('latestMsg').hidden");
        assert.ok(await page.eval("(()=>{const b=document.getElementById('msgs');return b.scrollHeight-b.scrollTop-b.clientHeight<2})()"));
        // 清單只留一列、標題沿用
        await page.waitFor(`${rowsShown}.length === 3`, { what: '清單三列' });
        const shown = await page.eval(rowsShown);
        assert.ok(shown.includes(K2) && !shown.includes(KEY), '原本那列收進新的那列');
        assert.equal(await page.eval(`document.querySelector('#items .item[data-key="${K2}"]').textContent.includes(${JSON.stringify(TITLE)})`), true, '新的那列標題沿用');
        // 原本那段還開著：點「打開那段」進得去
        await page.eval(`document.getElementById('msgs').scrollTop = 0`);
        await page.tap('#msgs [data-openseg]');
        await page.waitFor(`CUR && CUR.key === ${JSON.stringify(KEY)}`, { what: '打開原本那段' });
        assert.deepEqual(page.errors, [], '頁面沒有錯誤');
      } finally { await done(); }
    });
  }
}

test('換了三次：一路往上看得到四段、三條分隔線順序對；開不起來時分隔線下寫原因', async () => {
  for (const [tag, width, height, mobile, dark] of [['手機-亮', 390, 844, true, false], ['電腦-暗', 1440, 900, false, true], ['手機-暗', 390, 844, true, true], ['電腦-亮', 1440, 900, false, false]]) {
    const st = state();
    const at = [t0 - 3 * 3600e3, t0 - 2 * 3600e3, t0 - 3600e3];
    st.list = [row(K4, 'X', 'codex', 'Codex', { prev: K3 }), ...st.list.slice(1)];
    st.prevOf[K4] = K3;
    st.itemsBy[K4] = [{ r: 'me', t: '請用繁體中文。這個對話是從〈…〉', ts: iso(30), sw: 1 }, { r: 'ai', t: '第四段：接好了。', ts: iso(29) }];
    st.chains[K4] = [
      { key: KEY, acctLabel: '測試帳', alive: false, items: seg(3, '段一'), sw: { at: at[0], from: '測試帳', to: 'Codex' } },
      { key: K2, acctLabel: 'Codex', alive: false, items: [{ r: 'sw', t: '' }, ...seg(2, '段二')], sw: { at: at[1], from: 'Codex', to: '測試帳' } },
      { key: K3, acctLabel: '測試帳', alive: true, items: [{ r: 'sw', t: '' }, ...seg(2, '段三')], sw: { at: at[2], from: '測試帳', to: 'Codex' } },
    ];
    st.folded = [{ ...row(K3, 'T', 'claude', '測試帳'), foldedInto: K4 }];
    const { page, done } = await open({ width, height, mobile, dark, st });
    try {
      await page.eval(`openChat(${JSON.stringify(K4)})`);
      await page.waitFor(`document.querySelectorAll('#msgs .chainseg').length === 3`, { what: '三段前面的' });
      const lines = await page.eval(`[...document.querySelectorAll('#msgs .swline')].map(e => e.textContent)`);
      assert.equal(lines.length, 3);
      assert.match(lines[0], /換成 Codex/); assert.match(lines[1], /換成 測試帳/); assert.match(lines[2], /換成 Codex/);
      const txt = await page.eval(`document.getElementById('msgs').textContent`);
      assert.ok(txt.indexOf('段一') < txt.indexOf('段二') && txt.indexOf('段二') < txt.indexOf('段三') && txt.indexOf('段三') < txt.indexOf('第四段'), '照時間排');
      assert.equal(await page.eval(`document.querySelectorAll('#msgs [data-openseg]').length`), 1, '只有還開著的那段有「打開那段」');
      assert.deepEqual(await page.eval(`[...document.querySelectorAll('#msgs .seghead')].map(e => e.textContent.split(/[・ ]/)[0])`), ['原本在', '接著在', '接著在']);
      assert.equal(await page.eval(`getComputedStyle(document.querySelector('#msgs .seghead')).opacity`), '1', '段落標頭不淡，按鈕看得清楚');
      await page.eval(`document.getElementById('msgs').scrollTop = 0`);
      await shot(page, `三次-${tag}-最上面`);
      await page.eval(`(() => { const m = document.getElementById('msgs'), l = m.querySelectorAll('.swline')[1]; m.scrollTop += l.getBoundingClientRect().top - m.getBoundingClientRect().top - 120; })()`);
      await shot(page, `三次-${tag}-中間分隔線`);
      assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉');
      assert.deepEqual(page.errors, []);
    } finally { await done(); }
  }
  // 開不起來
  const st = state();
  st.onSwitch = (body, s) => { s.pending = [{ name: 'sw-9', what: 'Codex', state: '開不起來：終端機視窗已結束', at: Date.now() }]; return { name: 'sw-9' }; };
  const { page, done } = await open({ st });
  try {
    await page.eval(`openChat(${JSON.stringify(KEY)})`);
    await page.waitFor(`document.querySelectorAll('#msgs .bub[data-mid]').length === 16`, { what: '原本那段' });
    await page.eval(`switchSheet(true)`);
    await page.waitFor(`!document.getElementById('goSwitch').disabled`, { what: '可以按' });
    await sleep(450); // 面板滑上來的動畫跑完再按
    await page.tap('#goSwitch');
    await page.waitFor(`/沒換成：開不起來/.test(document.querySelector('#msgs .swwait.bad')?.textContent || '')`, { timeout: 8000, what: '分隔線下寫沒換成的原因' });
    assert.equal(await page.eval(`CUR.key`), KEY, '還留在原本那段');
    await shot(page, '換家失敗-手機-亮');
  } finally { await done(); }
});

test('換家中重新整理、新通知與舊編號都回到同一間，保留草稿、附件和閱讀位置',async()=>{
  const {api,page,done}=await open({width:375});
  try {
    await page.eval('openChat('+JSON.stringify(KEY)+')');
    await page.waitFor("recentChats.has(CUR?.key)");
    await page.eval(`(()=>{ input.value="draft"; ATT=[{path:"/tmp/a.txt",name:"a.txt"}]; draftSave(); $('#msgs').scrollTop=0; window.orig=$('#chat'); window.depth=history.length; })()`);
    switched(api.state, Date.now());
    Object.assign(api.state.list[0],{room:KEY,roomKeys:[K2,KEY],swName:'sw-1'});
    api.state.pending=[]; api.state.folded=[];
    await page.eval('refresh()');
    await page.waitFor("CUR?.key==="+JSON.stringify(K2)+" && /新段記號/.test($('#msgs').textContent)");
    assert.deepEqual(await page.eval("[orig===$('#chat'), history.length===depth,history.state.chat,input.value,ATT[0]?.path,$('#msgs').scrollTop]"),[true,true,KEY,'draft','/tmp/a.txt',0]);
    await page.send('Page.reload');
    await sleep(500);
    await page.waitFor("CUR?.key==="+JSON.stringify(K2)+" && /新段記號/.test($('#msgs').textContent)");
    assert.deepEqual(await page.eval("[input.value,ATT[0]?.path]"),['draft','/tmp/a.txt']);
    await page.eval("closeChat();openChat("+JSON.stringify(KEY)+")");
    assert.equal(await page.eval('CUR.key'),K2);
  } finally { await done(); }
});
