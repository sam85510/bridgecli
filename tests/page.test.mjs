// 檢查 6～11：手機頁面（真的 public/index.html＋假 API＋無頭 Chrome，手機寬 375）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, KEY, PNG, PDF } from './lib/fakeapi.mjs';
import { sleep, prodCaps } from './lib/instance.mjs';

let B, tmp;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgetest-page-'));
  const wav = path.join(tmp, 'speech.wav');
  fs.writeFileSync(wav, makeWav());
  // 假麥克風只在 TEST_MIC=1 時開（這台 Mac 的無頭 Chrome 拿不到麥克風，getUserMedia 會一直等；也免得跳系統麥克風權限）
  B = await launchChrome({ extraArgs: process.env.TEST_MIC === '1' ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`] : [] });
});
after(async () => {
  await B?.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

// 開好一頁：假 API＋打開那個對話
async function openChatPage(state = defaultState(), { before: hook } = {}) {
  const api = await startFakeApi(state);
  const page = await B.newPage();
  if (hook) await hook(page, api);
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
  await page.eval(`openChat(${JSON.stringify(KEY)})`);
  await page.waitFor(`document.getElementById('app').classList.contains('chatting') && !!document.querySelector('#msgs .bub')`, { what: '對話打開、訊息出現' });
  return { api, page, async done() { await page.close(); await api.close(); } };
}
// 頁面裡每 4 毫秒看一次「那句的泡泡在不在」，記下消失的空檔
const probe = text => `(() => {
  const P = window.__p = { text: ${JSON.stringify(text)}, gaps: [], samples: 0, clearOk: null, stop: false, seen: false };
  const has = () => [...document.querySelectorAll('#msgs .bub.me')].some(b => b.textContent.includes(P.text));
  P.has = has;
  const inp = document.getElementById('input');
  const d = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  Object.defineProperty(inp, 'value', { configurable: true, get() { return d.get.call(this); }, set(v) {
    if (v === '' && P.clearOk === null && d.get.call(this).includes(P.text)) P.clearOk = has(); // 清空的那一瞬間泡泡在不在
    d.set.call(this, v); } });
  let gap = 0;
  (function tick() {
    if (P.stop) { if (gap) P.gaps.push('到最後都沒有'); return; }
    const h = has(); P.samples++;
    if (h) { if (gap) { P.gaps.push(Math.round(performance.now() - gap) + 'ms'); gap = 0; } P.seen = true; }
    else if (P.seen && !gap) gap = performance.now();
    setTimeout(tick, 4);
  })();
  return true;
})()`;
const stopProbe = `(() => { __p.stop = true; return new Promise(r => setTimeout(() => r({ gaps: __p.gaps, samples: __p.samples, clearOk: __p.clearOk, seen: __p.seen,
  count: [...document.querySelectorAll('#msgs .bub.me')].filter(b => b.textContent.includes(__p.text)).length }), 20)); })()`;

test('6. 送出訊息：輸入框清空的同一瞬間泡泡已在畫面上，之後也不會閃掉', async () => {
  const st = defaultState();
  const text = '測試送出的一句話';
  st.delay['/api/send'] = 150;
  st.onSend = (body, s) => { setTimeout(() => s.items = [...s.items, { r: 'me', t: body.text, ts: new Date().toISOString() }], 2000); return { ok: true }; };
  const { page, done } = await openChatPage(st);
  try {
    await page.eval(probe(text));
    await page.eval(`document.getElementById('input').focus()`);
    await page.send('Input.insertText', { text });
    await page.tap('#sendBtn');
    await sleep(5500); // 送出 → 紀錄 2 秒後才寫進去 → 再輪詢兩次
    const r = await page.eval(stopProbe);
    assert.equal(r.clearOk, true, '輸入框清空時泡泡還沒畫上去');
    assert.deepEqual(r.gaps, [], '泡泡中途消失過：' + r.gaps.join(', '));
    assert.equal(r.count, 1, '紀錄出現後畫面上應該只剩一個泡泡，現在 ' + r.count);
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('7. 排隊訊息送出（排隊清單那筆消失、紀錄還沒出現）時，泡泡不會消失一下', async () => {
  const st = defaultState();
  const text = '排隊中的那句話';
  st.queue = [{ id: 'q1', text }];
  st.status = 'busy';
  const { page, done } = await openChatPage(st);
  try {
    await page.waitFor(`[...document.querySelectorAll('#msgs .bub.me.queued')].some(b => b.textContent.includes(${JSON.stringify(text)}))`, { what: '排隊泡泡' });
    await page.eval(probe(text));
    st.queue = []; // 伺服器送進終端機了，排隊清單變空
    await sleep(4000); // 頁面每 2.5 秒輪詢：至少一次看到「排隊沒了、紀錄也還沒有」
    st.items = [...st.items, { r: 'me', t: text, ts: new Date().toISOString() }];
    st.status = 'idle';
    await sleep(3500);
    const r = await page.eval(stopProbe);
    assert.ok(r.seen && r.samples > 100, '取樣不足');
    assert.deepEqual(r.gaps, [], '泡泡中途消失過：' + r.gaps.join(', '));
    assert.equal(r.count, 1, '最後應該只剩紀錄裡那一個泡泡，現在 ' + r.count);
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('8. 點訊息裡的圖片／影片／錄音／PDF／網頁／文字檔 → 疊層有叉叉；叉叉、Esc、返回都能關；返回先關疊層不離開對話', async () => {
  const st = defaultState();
  const F = {
    '/Users/test/相片.png': { type: 'image/png', body: PNG, el: 'img' },
    '/Users/test/影片.mp4': { type: 'video/mp4', body: Buffer.alloc(64), el: 'video' },
    '/Users/test/錄音.m4a': { type: 'audio/mp4', body: Buffer.alloc(64), el: 'audio' },
    '/Users/test/文件.pdf': { type: 'application/pdf', body: PDF, el: 'iframe' },
    '/Users/test/網頁.html': { type: 'text/html; charset=utf-8', body: Buffer.from('<h1>網頁</h1>'), el: 'iframe' },
    '/Users/test/筆記.txt': { type: 'text/plain; charset=utf-8', body: Buffer.from('文字檔內容第一行\n第二行'), el: 'pre' },
  };
  st.files = F;
  st.items = [{ r: 'ai', t: '做好了：\n' + Object.keys(F).join('\n'), ts: new Date().toISOString() }];
  const { page, done } = await openChatPage(st);
  const problems = [];
  try {
    await page.waitFor(`document.querySelectorAll('#msgs a.flink, #msgs a.fimgl').length >= ${Object.keys(F).length}`, { what: '訊息裡的檔案連結' });
    const isOpen = `!document.getElementById('mediaView').hidden`;
    const chatting = `document.getElementById('app').classList.contains('chatting') && CUR !== null`;
    for (const [p, f] of Object.entries(F)) {
      const name = p.split('/').pop();
      for (const how of ['叉叉', 'Esc', '返回鍵', ...(f.el === 'img' ? ['點旁邊'] : [])]) {
        const tag = `${name}／${how}`;
        await page.eval(`[...document.querySelectorAll('#msgs a.flink, #msgs a.fimgl')].find(a => (a.textContent + (a.title || '')).includes(${JSON.stringify(name)})).click()`);
        try { await page.waitFor(isOpen, { timeout: 3000 }); } catch { problems.push(tag + '：沒出疊層'); continue; }
        const info = await page.eval(`(() => { const c = document.getElementById('mediaClose').getBoundingClientRect(); const b = document.getElementById('mediaBody');
          return { close: c.width > 20 && c.height > 20 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight, el: !!b.querySelector(${JSON.stringify(f.el)}), name: document.getElementById('mediaName').textContent }; })()`);
        if (!info.close) problems.push(tag + '：叉叉不在畫面上');
        if (!info.el) problems.push(tag + '：疊層裡沒有 ' + f.el);
        if (info.name !== name) problems.push(tag + '：檔名顯示 ' + info.name);
        if (f.el === 'pre') {
          try { await page.waitFor(`document.querySelector('#mediaBody pre')?.textContent === ${JSON.stringify(f.body.toString())}`, { timeout: 3000 }); }
          catch { problems.push(tag + '：文字檔內容沒讀進來'); }
        }
        if (how === '叉叉') await page.tap('#mediaClose');
        else if (how === 'Esc') await page.key('Escape', 'Escape', 27);
        else if (how === '返回鍵') await page.eval(`history.back()`);
        else await page.eval(`document.getElementById('mediaView').click()`);
        try { await page.waitFor(`document.getElementById('mediaView').hidden`, { timeout: 3000 }); } catch { problems.push(tag + '：關不掉'); continue; }
        await sleep(150);
        if (!(await page.eval(chatting))) { problems.push(tag + '：關疊層時連對話也離開了'); await page.eval(`openChat(${JSON.stringify(KEY)})`); await sleep(300); }
        if (await page.eval(`!!history.state?.media`)) problems.push(tag + '：關掉後瀏覽紀錄還留著疊層那一頁');
      }
    }
    // 返回鍵：第一次只關疊層，第二次才離開對話
    await page.eval(`[...document.querySelectorAll('#msgs a.flink')][0].click()`);
    await page.waitFor(isOpen);
    await page.eval(`history.back()`);
    await page.waitFor(`document.getElementById('mediaView').hidden`);
    await sleep(200);
    if (!(await page.eval(chatting))) problems.push('第一次返回就離開對話了');
    await page.eval(`history.back()`);
    try { await page.waitFor(`!document.getElementById('app').classList.contains('chatting')`, { timeout: 3000 }); } catch { problems.push('第二次返回沒回到清單'); }
    assert.deepEqual(problems, []);
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('9. 輸入框最多 3 行：打很多字高度不超過 98px、可以捲', async () => {
  const { page, done } = await openChatPage();
  try {
    await page.eval(`document.getElementById('input').focus()`);
    await page.send('Input.insertText', { text: '第一行' });
    const h1 = await page.eval(`document.getElementById('input').getBoundingClientRect().height`);
    await page.send('Input.insertText', { text: '\n第二行' });
    const h2 = await page.eval(`document.getElementById('input').getBoundingClientRect().height`);
    await page.send('Input.insertText', { text: '\n第三行\n第四行\n第五行\n第六行\n' + '很長的一段字'.repeat(30) });
    const r = await page.eval(`(() => { const i = document.getElementById('input'); return { h: i.getBoundingClientRect().height, sh: i.scrollHeight, ch: i.clientHeight, ov: getComputedStyle(i).overflowY }; })()`);
    assert.ok(h2 > h1, `兩行要比一行高（${h1} → ${h2}）`);
    assert.ok(r.h <= 98.5, `高度 ${r.h}px 超過 98px`);
    assert.ok(r.sh > r.ch + 10, '字多的時候框裡要能捲');
    assert.match(r.ov, /auto|scroll/);
  } finally { await done(); }
});

test('10. visualViewport：可見區變矮、被推上去時，--vvh／--vvt 跟著改，輸入框貼在可見區底部（真 iPhone 鍵盤仍要真機）', async () => {
  const { page, done } = await openChatPage();
  try {
    const vars = `(() => { const s = document.documentElement.style; const c = document.getElementById('composer').getBoundingClientRect(); return { h: s.getPropertyValue('--vvh'), t: s.getPropertyValue('--vvt'), bottom: Math.round(c.bottom), vh: Math.round(visualViewport.height) }; })()`;
    const a = await page.eval(vars);
    assert.equal(a.h, '812px');
    // 模擬鍵盤跳出來：可見區從 812 變 480（真的觸發 visualViewport resize）
    await page.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 480, deviceScaleFactor: 2, mobile: true });
    await page.waitFor(`document.documentElement.style.getPropertyValue('--vvh') === '480px'`, { what: '--vvh 變 480px' });
    // 模擬畫面被推上去 300：假造 offsetTop，發 scroll 事件
    await page.eval(`Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, get: () => 300 }); visualViewport.dispatchEvent(new Event('scroll')); true`);
    const b = await page.eval(vars);
    assert.equal(b.t, '300px');
    assert.ok(Math.abs(b.bottom - (300 + 480)) <= 2, `輸入框底部應在 780 左右，現在 ${b.bottom}`);
    await page.eval(`delete visualViewport.offsetTop; visualViewport.dispatchEvent(new Event('scroll')); true`);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    await page.waitFor(`document.documentElement.style.getPropertyValue('--vvh') === '812px' && document.documentElement.style.getPropertyValue('--vvt') === '0px'`, { what: '鍵盤收起後回原樣' });
  } finally { await done(); }
});

test('11. 語音切段：餵一段有停頓的聲音，切成多段送 /api/stt，字一段段接進輸入框', async t => {
  if (process.env.TEST_MIC !== '1') return t.skip('仍需真機（要試無頭假麥克風：TEST_MIC=1 node --test tests/page.test.mjs）');
  const st = defaultState();
  st.caps = { ...st.caps, stt: true };
  const { page, api, done } = await openChatPage(st, {
    before: async (pg, a) => {
      await pg.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('bridge.mic', '1'); } catch {}` });
      await B.cdp.send('Browser.grantPermissions', { origin: a.url.replace(/\/$/, ''), permissions: ['audioCapture'] }).catch(() => { });
    },
  });
  try {
    await page.waitFor(`!document.getElementById('micBtn').hidden`, { what: '麥克風按鈕出現' });
    await page.tap('#micBtn');
    try { await page.waitFor(`RECS?.state === 'rec'`, { timeout: 4000 }); }
    catch { await page.eval(`RECS && recEnd('cancel'); true`).catch(() => { }); return t.skip('仍需真機：無頭 Chrome 拿不到麥克風（getUserMedia 一直沒回）'); }
    await sleep(9000);
    const mid = api.state.sttCount;
    await page.tap('#micBtn'); // 按停
    await sleep(2500);
    const val = await page.eval(`document.getElementById('input').value`);
    if (api.state.sttCount === 0) return t.skip('仍需真機：假麥克風聲音沒被聽到（無頭 Chrome 的收音和 iPhone 不同）');
    assert.ok(mid >= 2, `錄 9 秒（約 4 句、中間有停頓）只切出 ${mid} 段`);
    assert.match(val, /段1/);
    assert.match(val, /段2/);
    assert.ok(api.state.calls.filter(c => c.path === '/api/stt').every(c => c.size >= 1500), '每段都要有聲音資料');
  } finally { await done(); }
});

// 一段「講話 0.9 秒、停 1.3 秒」重複 4 次的 16kHz 單聲道 wav（像講話的混音，不是單一音，免得被降噪吃掉）
function makeWav() {
  const rate = 16000, parts = [];
  for (let k = 0; k < 4; k++) { parts.push(['tone', 0.9]); parts.push(['quiet', 1.3]); }
  const n = parts.reduce((s, [, d]) => s + Math.round(d * rate), 0);
  const data = Buffer.alloc(n * 2);
  let i = 0;
  for (const [kind, dur] of parts) {
    const m = Math.round(dur * rate);
    for (let j = 0; j < m; j++, i++) {
      const tt = j / rate;
      const v = kind === 'tone' ? (0.35 * Math.sin(2 * Math.PI * 180 * tt) + 0.25 * Math.sin(2 * Math.PI * 420 * tt + Math.sin(2 * Math.PI * 3 * tt)) + 0.15 * Math.sin(2 * Math.PI * 950 * tt)) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * tt)) : 0;
      data.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), i * 2);
    }
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
