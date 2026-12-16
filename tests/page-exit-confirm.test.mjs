// 一句 /exit 就把對話關掉（查不到是打字還是選到的）
// 做法：整句剛好是 /exit、/quit 先跳確認框；斜線指令另外記一筆 client.log（只記指令名稱）；斜線清單的搜尋框按 Enter 不會選到 exit。
// 真的 public/index.html＋假 API＋無頭 Chrome（電腦 1440）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, KEY } from './lib/fakeapi.mjs';
import { sleep, prodCaps } from './lib/instance.mjs';

let B, api, page;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  B = await launchChrome();
  const st = defaultState();
  st.list[0].title = 'CLI主管｜Duet匯報';
  st.cmds = { official: [{ name: 'exit', desc: 'Exit the REPL' }, { name: 'compact', desc: '壓縮' }], mine: [] };
  api = await startFakeApi(st);
  page = await B.newPage({ width: 1440, height: 900, mobile: false });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key="${KEY}"]')`, { what: '清單出現對話' });
  await page.eval(`localStorage.removeItem('bdrafts'); localStorage.setItem('bridge.enterSend', '1'); window.__asks = []; window.__ans = false; window.confirm = m => { window.__asks.push(m); return window.__ans; }`);
  await page.tap(`.item[data-key="${KEY}"]`);
  await page.waitFor(`!document.getElementById('composer').hidden`, { what: '輸入框在' });
});
after(async () => {
  await page?.close(); await api?.close(); await B?.close();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

const sends = () => api.state.calls.filter(c => c.path === '/api/send').map(c => c.body.text);
const logged = () => api.state.calls.filter(c => c.path === '/api/clientlog').flatMap(c => c.body?.events || []).filter(e => e.k === 'slash');
const type = t => page.eval(`(() => { const i = document.getElementById('input'); i.value = ${JSON.stringify(t)}; i.dispatchEvent(new Event('input')); i.focus(); })()`);
const flush = () => page.eval(`CLOGFLUSH()`);
async function sendBy(how) { if (how === 'enter') await page.key('Enter', 'Enter', 13); else await page.tap('#sendBtn'); await sleep(300); await flush(); await sleep(200); }

test('整句 /exit：先問「這會關掉這個對話，確定嗎？」，按取消就不送、字留著，記一筆取消', async () => {
  await type('/exit');
  await page.eval(`window.__ans = false`);
  await sendBy('enter');
  const asks = await page.eval(`window.__asks`);
  assert.equal(asks.length, 1);
  assert.match(asks[0], /^這會關掉這個對話，確定嗎？/);
  assert.match(asks[0], /CLI主管｜Duet匯報/, '確認框寫出是哪個對話');
  assert.deepEqual(sends(), [], '取消就不送');
  assert.equal(await page.eval(`document.getElementById('input').value`), '/exit', '字留在框裡');
  assert.deepEqual(logged().map(e => [e.cmd, e.by, !!e.cancel]), [['exit', 'enter', true]]);
});

test('整句 /quit（大小寫、前後空白）按確定才送；送出另外記一筆指令名稱和怎麼送的', async () => {
  await type('  /QUIT ');
  await page.eval(`window.__ans = true; window.__asks = []`);
  await sendBy('button');
  assert.equal((await page.eval(`window.__asks`)).length, 1);
  assert.deepEqual(sends(), ['/QUIT']);
  const l = logged().pop();
  assert.equal(l.cmd, 'quit'); assert.equal(l.by, 'button'); assert.ok(!l.cancel);
});

test('別的斜線指令、/exit 後面還有字、一般的話：不跳確認框；斜線指令只記名稱不記內容，一般的話不記', async () => {
  await page.eval(`window.__asks = []`);
  const n0 = logged().length;
  for (const t of ['/compact 只留重點', '/exit 先別關', '幫我看 /exit 是什麼']) { await type(t); await sendBy('enter'); }
  assert.deepEqual(await page.eval(`window.__asks`), [], '都不用問');
  assert.deepEqual(sends().slice(-3), ['/compact 只留重點', '/exit 先別關', '幫我看 /exit 是什麼']);
  const l = logged().slice(n0);
  assert.deepEqual(l.map(e => e.cmd), ['compact', 'exit'], '只有開頭是斜線的記，一般的話不記');
  assert.ok(!JSON.stringify(l).includes('只留重點') && !JSON.stringify(l).includes('先別關'), '不記指令後面的內容');
});

test('斜線清單：搜尋框打 exit 按 Enter 不會選到、也不會送出', async () => {
  await type('');
  const n0 = sends().length;
  await page.tap('#slashBtn');
  await page.waitFor(`[...document.querySelectorAll('#slashList [data-cmd]')].some(b => b.dataset.cmd === 'exit')`, { what: '清單有 exit' });
  await page.eval(`(() => { const q = document.getElementById('slashQ'); q.focus(); q.value = 'exit'; q.dispatchEvent(new Event('input')); })()`);
  await page.key('Enter', 'Enter', 13);
  await sleep(400);
  assert.equal(await page.eval(`document.getElementById('input').value`), '', '輸入框沒被填 /exit');
  assert.equal(sends().length, n0, '沒有送出');
  assert.deepEqual(page.errors, [], '頁面沒有錯誤');
});
