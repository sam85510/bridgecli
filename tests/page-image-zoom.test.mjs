// 對話裡的圖點開後可以放大、拖著看、還原
import { test } from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { launchChrome } from './lib/cdp.mjs'; import { startFakeApi, defaultState, KEY } from './lib/fakeapi.mjs'; import { sleep } from './lib/instance.mjs';
const svg = c => ({ type: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="2200" height="1240"><rect width="2200" height="1240" fill="${c}"/><text x="1500" y="700" font-size="60">小字</text></svg>` });
test('兩指撐開放大、拖著看不會拖出去、點兩下放大還原、放大時不會誤關，還原後點旁邊黑色照樣關掉', async () => {
  const st = defaultState(); st.files['/Users/test/A.svg'] = svg('#cde'); st.files['/Users/test/B.svg'] = svg('#edc'); st.items = [{ r: 'ai', t: '/Users/test/A.svg\n/Users/test/B.svg', ts: new Date().toISOString() }];
  const api = await startFakeApi(st), B = await launchChrome(), p = await B.newPage({ width: 390, height: 844, mobile: true });
  const t = (type, pts) => p.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const box = () => p.eval(`(() => { const r = document.querySelector('#mediaBody img').getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), z: ZM.z, name: document.querySelector('#mediaBody img').alt, open: !document.querySelector('#mediaView').hidden }; })()`);
  const drag = async (x0, y0, x1, y1) => { await t('touchStart', [[x0, y0]]); for (let i = 1; i <= 8; i++) { await t('touchMove', [[x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8]]); await sleep(16); } await t('touchEnd', []); await sleep(320); };
  const dbl = async (x, y) => { for (let i = 0; i < 2; i++) { await t('touchStart', [[x, y]]); await sleep(30); await t('touchEnd', []); await sleep(60); } await sleep(420); };
  try {
    await p.goto(api.url); await p.waitFor(`!!document.querySelector('.item[data-key]')`); await p.eval(`openChat(${JSON.stringify(KEY)})`); await p.waitFor(`document.querySelectorAll('#msgs .fimg.ok').length === 2`); await sleep(300);
    await p.tap('#msgs a.fimgl'); await p.waitFor(`document.querySelector('#mediaBody img')?.naturalWidth === 2200`); await sleep(400);
    await t('touchStart', [[170, 440], [220, 440]]); for (let i = 1; i <= 10; i++) { await t('touchMove', [[170 - i * 7, 440], [220 + i * 7, 440]]); await sleep(16); } await t('touchEnd', []); await sleep(300);
    let b = await box(); assert.ok(b.open && b.z > 3 && b.z < 4.5, '兩指放大 ' + JSON.stringify(b));
    await drag(60, 440, 360, 440); await drag(60, 440, 360, 440); await drag(60, 440, 360, 440); b = await box(); assert.ok(b.open && b.l <= 0 && b.l > -3 && b.name === 'A.svg', '拖到左邊界就停、不會換張 ' + JSON.stringify(b));
    for (let i = 0; i < 6; i++) await drag(350, 440, 30, 440); b = await box(); assert.ok(b.r >= 390 && b.r < 393, '拖到右邊界就停 ' + JSON.stringify(b));
    await drag(200, 300, 200, 600); assert.ok((await box()).open, '放大時往下拖不會關掉');
    await dbl(200, 440); b = await box(); assert.ok(b.open && b.z === 1, '點兩下還原 ' + JSON.stringify(b));
    await dbl(300, 440); b = await box(); assert.ok(b.open && b.z >= 2.5, '點兩下放大 ' + JSON.stringify(b)); assert.ok(await p.eval(`(() => { const r = document.querySelector('#mediaClose').getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('#mediaClose'); })()`), '放大時關閉鈕不能被圖蓋住'); await dbl(200, 440);
    await sleep(400); b = await box(); assert.ok(b.z === 1, '還原 ' + JSON.stringify(b));
    if (process.env.ZOOM_SHOTS) { fs.mkdirSync(process.env.ZOOM_SHOTS, { recursive: true }); const { data } = await p.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(process.env.ZOOM_SHOTS + '/zoom.png', Buffer.from(data, 'base64')); }
    assert.deepEqual(await p.eval(`(() => { const e = document.querySelector('#mediaBody img'), w = (dy, m) => { e.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: dy, deltaMode: m, clientX: 200, clientY: 440 })); return ZM.z; }; const up = w(-1, 1), back = w(1, 1); return [up > 1, back]; })()`), [true, 1], '一格一行的滾輪來回要縮得回來');
    await sleep(500); // 剛滾完那一下的點按會被擋，免得誤關
    await p.eval(`(() => { const e = document.querySelector('#mediaBody img'); e.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 460 })); })()`); await sleep(300); assert.ok((await box()).open, '點圖本身不關');
    await p.eval(`(() => { const e = document.querySelector('#mediaBody img'); e.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 780 })); })()`);
    await p.waitFor(`document.querySelector('#mediaView').hidden`, { what: '點圖旁邊的黑色關掉' });
    await p.tap('#msgs a.fimgl'); await p.waitFor(`!document.querySelector('#mediaView').hidden`); assert.equal(await p.eval('ZM.z'), 1, '重開是原本大小'); assert.deepEqual(p.errors, []);
  } finally { await p.close(); await api.close(); await B.close(); }
});
