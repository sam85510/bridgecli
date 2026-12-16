// 網頁：設定「其他」裡的「回報問題」「電腦狀況」，主畫面上方的電腦警報
// 電腦 1440：電腦狀況一個畫面裝完（不往下拉）；手機 390：一次一塊，用分頁切
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, PNG } from './lib/fakeapi.mjs';
import { prodCaps, BRIDGE } from './lib/instance.mjs';

const PROD = path.join(BRIDGE, 'public', 'index.html');
const INDEX = process.env.BRIDGE_TEST_INDEX || PROD;
const HTML = fs.readFileSync(INDEX, 'utf8').replaceAll('__BRIDGE_APP_NAME__', '測試交接');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

const NOW = Date.now();
function perfData() {
  const history = [];
  for (let i = 24 * 60; i >= 0; i -= 2) { if (i > 300 && i < 420) continue; history.push({ t: NOW - i * 60e3, memLevel: i < 60 ? 'yellow' : 'green', freePct: 40 + Math.round(10 * Math.sin(i / 90)), serverMs: 20 + (i % 37), listMs: 900 }); }
  return {
    at: NOW,
    snapshot: {
      mem: { level: 'yellow', pressure: 2, freePct: 22, usedGB: 12.5, totalGB: 16, swapUsedGB: 11.7, swapTotalGB: 13 },
      disks: [{ path: '/', freeGB: 26, totalGB: 460, usedPct: 94, level: 'yellow' }, { path: '/Volumes/Backup', freeGB: 1200, totalGB: 4000, usedPct: 70, level: 'green' }],
      server: { ms: 42, ok: true, listMs: 1300 },
      self: { rssMB: 210, pid: 1 },
      sessions: [
        { key: 'A:3', title: '剪接 小對話', acctLabel: 'Personal', where: '終端機', rssMB: 300, cpu: 1.2, procs: 4 },
        { key: 'A:1', title: '最大的對話 跑很多 MCP', acctLabel: 'Work', where: '桌面 App', rssMB: 2300, cpu: 35, procs: 30 },
        { key: 'A:2', title: 'Codex 改程式', acctLabel: 'Codex', where: '終端機', rssMB: 1100, cpu: 8, procs: 12 },
        { key: 'A:4', title: '關掉了', acctLabel: 'Work', where: '其他', rssMB: 0, cpu: 0, procs: 0 },
      ].sort((a, b) => b.rssMB - a.rssMB),
    },
    alerts: [{ type: 'disk', level: 'red', path: '/', message: '內建硬碟只剩 26GB' }],
    history,
  };
}
async function open(w, h, mobile) {
  const st = defaultState(); st.caps.perf = true; st.caps.bugreport = true; st.html = HTML; st.perf = perfData();
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: w, height: h, mobile });
  await page.goto(api.url);
  await page.eval(`localStorage.removeItem('bpfdis')`);
  await page.waitFor(`document.querySelectorAll('#items .item').length > 0`, { what: '清單出來' });
  return { st, api, page };
}
async function settingsOther(page) {
  await page.eval(`document.getElementById('viewBtn').click()`);
  await page.waitFor(`document.getElementById('viewSheet').classList.contains('show')`, { what: '設定打開' });
  await page.eval(`document.querySelector('#vNav [data-vsec="more"]').click()`);
  await page.waitFor(`!document.getElementById('bpRow').hidden && document.getElementById('bpRow').offsetHeight > 0`, { what: '其他裡有回報問題、電腦狀況' });
}
const fontPx = (page, sel) => page.eval(`parseFloat(getComputedStyle(document.querySelector(${JSON.stringify(sel)})).fontSize)`);

for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) {
  test(`回報問題：打一句話＋附截圖送出，toast 收到了，面板關掉（寬 ${w}）`, async () => {
    const { st, api, page } = await open(w, h, mobile);
    try {
      await settingsOther(page);
      await page.eval(`document.getElementById('bugOpenBtn').click()`);
      await page.waitFor(`document.getElementById('bugSheet').classList.contains('show')`, { what: '回報問題打開' });
      assert.ok(await fontPx(page, '#bugNote') >= 16); assert.ok(await fontPx(page, '#bugSend') >= 16); assert.ok(await fontPx(page, '#bugHint') >= 16);
      // 空的送不出去
      await page.eval(`document.getElementById('bugSend').click()`);
      await page.waitFor(`document.getElementById('bugErr').textContent.includes('打一句話')`, { what: '空的有提醒' });
      assert.equal(st.calls.filter(c => c.path === '/api/bugreport').length, 0);
      await page.eval(`document.getElementById('bugNote').value = '清單一直轉圈圈'`);
      const b64 = PNG.toString('base64');
      if (mobile) { // 手機：從相簿選（檔案選擇框）
        await page.eval(`(() => { const dt = new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob('${b64}'), c => c.charCodeAt(0))], 'a.png', { type: 'image/png' })); const i = document.getElementById('bugFile'); i.files = dt.files; i.dispatchEvent(new Event('change')); })()`);
      } else { // 電腦：直接貼上剪貼簿的圖
        await page.eval(`(() => { const dt = new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob('${b64}'), c => c.charCodeAt(0))], 'a.png', { type: 'image/png' })); document.getElementById('bugNote').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true })); })()`);
      }
      await page.waitFor(`document.getElementById('bugThumb').classList.contains('on') && document.getElementById('bugImg').naturalWidth > 0`, { what: '截圖縮圖出來' });
      assert.equal(await page.eval(`document.getElementById('bugPick').textContent`), '換一張截圖');
      st.delay['/api/bugreport'] = 400;
      await page.eval(`document.getElementById('bugSend').click()`);
      await page.waitFor(`document.getElementById('bugSend').disabled && document.getElementById('bugSend').textContent.includes('整理')`, { what: '送出中' });
      await page.waitFor(`!document.getElementById('bugSheet').classList.contains('show')`, { what: '送完關掉' });
      assert.match(await page.eval(`document.getElementById('toast').textContent`), /收到了，已交給工程師/);
      const c = st.calls.filter(x => x.path === '/api/bugreport');
      assert.equal(c.length, 1); assert.equal(c[0].body.note, '清單一直轉圈圈'); assert.match(c[0].body.shot, /^data:image\/png;base64,/);
      // 再打開是空的；伺服器回錯時講出來、不關
      await settingsOther(page); await page.eval(`document.getElementById('bugOpenBtn').click()`);
      await page.waitFor(`document.getElementById('bugSheet').classList.contains('show')`);
      assert.equal(await page.eval(`document.getElementById('bugNote').value + document.getElementById('bugThumb').className`), 'bugthumb');
      st.onBug = () => ({ error: '剛剛才送過，等幾秒再送', code: 429 });
      await page.eval(`document.getElementById('bugNote').value = '再一次'; document.getElementById('bugSend').click()`);
      await page.waitFor(`document.getElementById('bugErr').textContent.includes('等幾秒')`, { what: '錯誤講出來' });
      assert.ok(await page.eval(`document.getElementById('bugSheet').classList.contains('show') && !document.getElementById('bugSend').disabled`));
      // ‹ 設定 回到設定
      await page.eval(`document.querySelector('#bugSheet [data-bugback]').click()`);
      await page.waitFor(`document.getElementById('viewSheet').classList.contains('show') && !document.getElementById('bugSheet').classList.contains('show')`, { what: '回到設定' });
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); await api.close(); }
  });

  test(`電腦狀況：記憶體燈號、硬碟、反應時間、每個對話由大到小、24 小時曲線、警報（寬 ${w}）`, async () => {
    const { st, api, page } = await open(w, h, mobile);
    try {
      await settingsOther(page);
      await page.eval(`document.getElementById('pfOpenBtn').click()`);
      await page.waitFor(`document.getElementById('perfSheet').classList.contains('show') && document.querySelectorAll('#pfSess .pfsrow').length === 3`, { what: '電腦狀況打開、有 3 個對話' });
      await sleep(500);
      assert.deepEqual(await page.eval(`[...document.querySelectorAll('#pfSess .pfsrow .t')].map(e => e.textContent)`), ['最大的對話 跑很多 MCP', 'Codex 改程式', '剪接 小對話'], '由大到小、0 的不列');
      assert.deepEqual(await page.eval(`[...document.querySelectorAll('#pfSess .pfsrow .m')].map(e => e.textContent)`), ['2.2 GB', '1.1 GB', '300 MB']);
      assert.match(await page.eval(`document.querySelector('[data-sec="sess"] h3').textContent`), /共 3\.6 GB/);
      assert.match(await page.eval(`document.getElementById('pfAlerts').textContent`), /內建硬碟只剩 26GB/);
      assert.match(await page.eval(`document.getElementById('pfMem').textContent`), /偏緊/);
      assert.ok(await page.eval(`document.querySelector('#pfMem .pfbig').classList.contains('pf-yellow')`));
      assert.match(await page.eval(`document.getElementById('pfDisk').textContent`), /內建硬碟.*剩 26 GB.*Backup.*剩 1200 GB/s);
      assert.match(await page.eval(`document.getElementById('pfSrv').textContent`), /42\s*毫秒.*對話清單 1\.3 秒/s);
      for (const sel of ['#pfSess .pfsrow .t', '#pfMem .pfline', '#pfSecs button', '#pfAlerts span']) assert.ok(await fontPx(page, sel) >= 16, sel + ' 字 16px 以上');
      const vis = () => page.eval(`[...document.querySelectorAll('#pfGrid > .pfcard')].filter(e => e.offsetParent && e.offsetHeight > 0).map(e => e.dataset.sec)`);
      if (!mobile) {
        assert.deepEqual((await vis()).sort(), ['disk', 'hist', 'mem', 'sess', 'srv'], '電腦一次全看到');
        assert.ok(await page.eval(`(() => { const s = document.getElementById('perfSheet'); return s.scrollHeight <= s.clientHeight + 1 && document.documentElement.scrollHeight <= innerHeight + 1; })()`), '一個畫面裝完');
        assert.equal(await page.eval(`getComputedStyle(document.getElementById('pfSecs')).display`), 'none');
      } else {
        assert.deepEqual(await vis(), ['mem'], '手機一次一塊');
        for (const s of ['sess', 'disk', 'srv', 'hist']) {
          await page.eval(`document.querySelector('#pfSecs [data-pf="${s}"]').click()`);
          await sleep(150);
          assert.deepEqual(await vis(), [s], '切到 ' + s);
        }
        assert.ok(await page.eval(`document.getElementById('perfSheet').scrollHeight <= document.getElementById('perfSheet').clientHeight + 1`), '面板本身不往下拉');
      }
      // 24 小時曲線：兩張圖，中間沒記到的那段斷開（每張 2 段＝面積＋線各 2 條）
      await page.waitFor(`document.querySelectorAll('#pfHist svg').length === 2`, { what: '兩張曲線' });
      assert.equal(await page.eval(`document.querySelectorAll('#pfC1 svg path[stroke]').length`), 2, '缺資料那段斷開');
      assert.ok(await page.eval(`document.querySelectorAll('#pfC1 svg circle').length`) > 0, '偏緊的點標出來');
      assert.ok(await page.eval(`document.querySelectorAll('#pfC1 svg text').length`) >= 6, '有刻度');
      // 摸曲線看數字
      const p = await page.eval(`(() => { const r = document.querySelector('#pfC2 svg').getBoundingClientRect(); return { x: r.right - 20, y: r.top + r.height / 2 }; })()`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      await page.waitFor(`document.querySelector('#pfC2 .tip').classList.contains('on')`, { what: '摸曲線出數字' });
      assert.match(await page.eval(`document.querySelector('#pfC2 .tip').textContent`), /毫秒/);
      // 每 15 秒自己更新；關掉就停
      const n0 = st.calls.filter(c => c.path === '/api/perf').length;
      await page.eval(`document.querySelector('#perfSheet [data-close]').click()`);
      await page.waitFor(`!document.getElementById('perfSheet').classList.contains('show')`);
      assert.equal(await page.eval(`(clearTimeout(PF.timer), 'ok')`), 'ok');
      assert.equal(st.calls.filter(c => c.path === '/api/perf').length, n0);
      // 沒資料（剛開始記）時有說明，不是空白
      st.perf = { ...perfData(), history: [] };
      await settingsOther(page); await page.eval(`document.getElementById('pfOpenBtn').click()`);
      if (mobile) await page.eval(`document.querySelector('#pfSecs [data-pf="hist"]').click()`);
      await page.waitFor(`document.getElementById('pfHist').textContent.includes('剛開始記錄')`, { what: '沒曲線時有說明' });
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); await api.close(); }
  });
}

test('主畫面警報：清單帶 perfAlerts 就在上方顯示，點了開電腦狀況，按叉叉先不提醒', async () => {
  const { st, api, page } = await open(390, 844, true);
  try {
    assert.ok(await page.eval(`document.getElementById('pfStrip').hidden`), '沒警報不顯示');
    st.perfAlerts = [{ type: 'mem', level: 'red', message: '記憶體快滿了，電腦會變慢' }];
    await page.waitFor(`!document.getElementById('pfStrip').hidden`, { timeout: 12000, what: '警報出現' });
    assert.match(await page.eval(`document.getElementById('pfStrip').textContent`), /電腦：記憶體快滿了/);
    assert.ok(await page.eval(`document.getElementById('pfStrip').classList.contains('red')`));
    await page.eval(`document.querySelector('#pfStrip .tx').click()`);
    await page.waitFor(`document.getElementById('perfSheet').classList.contains('show')`, { what: '點警報開電腦狀況' });
    await page.eval(`document.querySelector('#perfSheet [data-close]').click()`);
    await page.eval(`document.querySelector('#pfStrip [data-pfx]').click()`);
    assert.ok(await page.eval(`document.getElementById('pfStrip').hidden`));
    await sleep(5000); // 清單再刷新一次，同樣的警報還是不出現
    assert.ok(await page.eval(`document.getElementById('pfStrip').hidden`), '叉掉後 30 分鐘內不再出現');
    st.perfAlerts = [{ type: 'server', level: 'red', message: '伺服器反應很慢' }];
    await page.waitFor(`!document.getElementById('pfStrip').hidden`, { timeout: 12000, what: '換一種警報會再出現' });
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.close(); }
});
