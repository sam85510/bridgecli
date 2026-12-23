// 共編連結的畫面（真的測試實例＋無頭 Chrome，假 AI）：設定打開 → 頁面裡出現共編鈕 → 複製 → 拿連結的人點一塊、打字、改好、復原 → 主人關掉
// SHOT_DIR=資料夾 會存截圖
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, sleep } from './lib/instance.mjs';
import { launchChrome, CHROME } from './lib/cdp.mjs';

const SHOT = process.env.SHOT_DIR || '', skip = !fs.existsSync(CHROME) && '沒有 Chrome';
let chrome, I, file;
const HTML = '<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>報告</title></head><body style="font:20px system-ui;padding:24px"><h1>舊標題</h1><p>第一段</p></body></html>';
before(async () => {
  assert.equal(await prodCaps(), 200);
  if (skip) return;
  chrome = await launchChrome();
  I = await startInstance({ config: ({ dirs }) => ({
    setup: { wizard: false, tailscale: path.join(dirs.tmp, 'tailscale') },
    claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: path.join(dirs.tmp, 'claude'), args: [], configDir: dirs.cfg }] },
  }), env: ({ dirs }) => {
    fs.writeFileSync(path.join(dirs.tmp, 'tailscale'), `#!${process.execPath}\nconst a=process.argv.slice(2);console.log(JSON.stringify(a[0]==='serve'?{Web:{'mac.tail1.ts.net:443':{Handlers:{'/':{Proxy:'http://127.0.0.1:'+process.env.BRIDGE_PORT}}}}}:{BackendState:'Running',Self:{DNSName:'mac.tail1.ts.net.'}}))`, { mode: 0o755 });
    fs.writeFileSync(path.join(dirs.tmp, 'claude'), `#!${process.execPath}\nconst fs=require('fs');if(process.argv.includes('--restricted'))setTimeout(()=>{fs.writeFileSync('page.html',fs.readFileSync('page.html','utf8').replace('舊','新'));console.log(JSON.stringify({result:'標題改好了'}))},600)`, { mode: 0o755 });
    return {};
  } });
  file = path.join(I.dirs.ws, 'report.html');
  fs.writeFileSync(path.join(I.dirs.data, 'artifacts-index.json'), JSON.stringify({ version: 1, files: { x: { mtime: 1, size: 1, publications: Object.fromEntries(['demoen', 'demozh'].map(id => [id, { id, url: 'https://claude.ai/artifact/' + id, title: '報告', at: Date.now(), cwd: I.dirs.ws, file_path: file }])) } } }));
});
after(async () => { await chrome?.close(); await I?.stop(); assert.equal(await prodCaps(), 200); });
async function shot(page, name) {
  if (!SHOT) return;
  await sleep(350); fs.mkdirSync(SHOT, { recursive: true });
  fs.writeFileSync(path.join(SHOT, name + '.png'), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
}
for (const [w, h, mobile, lang] of [[390, 844, true, 'en'], [1440, 900, false, 'zh']]) test(`開、給、改、復原、關（${w}，${lang}）`, { skip }, async () => {
  const en = lang === 'en', tag = `${w}-${lang}`;
  fs.writeFileSync(file, HTML);
  const p = await chrome.newPage({ width: w, height: h, mobile });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('blang','${lang}')}catch{};try{Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{top.__copied=t}}})}catch{}` });
  await p.goto(`http://127.0.0.1:${I.port}/`);
  await p.waitFor(`!document.querySelector('#shareRow').hidden && !document.querySelector('#optShare').checked`, { what: '設定有這一列、預設關' });
  await p.eval(`document.querySelector('#artifactBtn').click()`);
  await p.waitFor(`!!document.querySelector('.art-link[data-view="demo${lang}"]')`);
  const openPage = () => p.eval(`document.querySelector('.art-link[data-view="demo${lang}"]').click()`);
  await openPage();
  await p.waitFor(`document.querySelector('#artifactFrame').getAttribute('src').startsWith('/api/view/')`);
  assert.equal(await p.eval(`document.querySelector('#artifactShare').hidden`), true, '關著時沒有共編鈕');
  assert.ok(!(await p.eval(`document.querySelector('#artifactFrame').getAttribute('sandbox')`)).includes('same-origin'));
  await p.eval(`document.querySelector('#artifactViewBack').click()`); await sleep(400);
  await p.eval(`document.querySelector('#artifactDone').click()`); await sleep(400);
  await p.eval(`(()=>{const x=document.querySelector('#optShare');x.click()})()`);
  await p.waitFor(`PAGESHARE===true && document.querySelector('#optShare').checked`);
  if (SHOT) { await p.eval(`(()=>{const s=document.querySelector('#optShare').closest('.sheet,.scrim,[id$=Sheet]');document.querySelectorAll('[data-vsec="more"]').forEach(b=>b.tagName==='BUTTON'&&b.click());s&&s.classList.add('show')})()`); await shot(p, tag + '-1-設定'); await p.goto(`http://127.0.0.1:${I.port}/`); await p.waitFor('PAGESHARE===true'); }
  await p.eval(`document.querySelector('#artifactBtn').click()`);
  await p.waitFor(`!!document.querySelector('.art-link[data-view="demo${lang}"]')`);
  await openPage();
  await p.waitFor(`document.querySelector('#artifactFrame').contentDocument?.querySelector('#fab')`, { what: '主人那邊有修改鈕' });
  await p.eval(`document.querySelector('#artifactShare').click()`);
  await p.waitFor(`!!window.__copied`, { what: '連結已複製' });
  assert.match(await p.eval(`document.querySelector('#toast').textContent`), en ? /Edit link copied/ : /共編連結已複製/);
  await shot(p, tag + '-2-主人');
  const link = new URL(await p.eval('__copied'));

  const g = await chrome.newPage({ width: w, height: h, mobile }), errs = [];
  await g.send('Network.enable'); await g.send('Network.setExtraHTTPHeaders', { headers: { 'tailscale-user-login': 'friend@example.org', 'tailscale-user-name': 'Friend' } });
  await g.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('blang','${lang}')}catch{};window.__e=[];addEventListener('error',e=>__e.push(e.message));addEventListener('securitypolicyviolation',e=>__e.push('CSP '+e.violatedDirective+' '+e.blockedURI))` });
  await g.goto(`http://127.0.0.1:${I.port}${link.pathname}`);
  await g.waitFor(`document.querySelector('#fab')`);
  assert.equal(await g.eval(`document.querySelector('#fab').textContent.trim()`), en ? 'Edit' : '修改');
  assert.equal(await g.eval(`(()=>{try{return document.querySelector('#pg').contentDocument}catch{return null}})()`), null, '頁面跟外框隔開');
  await g.eval(`document.querySelector('#fab').click()`); await sleep(250);
  assert.match(await g.eval(`document.querySelector('.cost').textContent`), en ? /owner's AI quota/ : /主人的 AI 額度/);
  if (en) assert.doesNotMatch(await g.eval(`document.querySelector('#sheet').textContent + [...document.querySelectorAll('#sheet [aria-label],#sheet [title],#sheet [placeholder]')].map(e=>e.ariaLabel+e.title+(e.placeholder||'')).join('')`), /[\u4e00-\u9fff]/, '英文介面沒有漏掉的中文');
  await shot(g, tag + '-3-別人');
  // 選位置：真的在頁面上點標題
  await g.eval(`document.querySelector('#pickBtn').click()`); await sleep(300);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await g.send('Input.dispatchMouseEvent', { type, x: 70, y: 60, button: 'left', clickCount: 1 });
  await g.waitFor(`document.querySelector('#pick').classList.contains('has')`, { what: '點到標題' });
  assert.match(await g.eval(`document.querySelector('#pickText').textContent`), /舊標題/);
  await g.eval(`document.querySelector('#txt').value='<b>標題</b>改新';document.querySelector('#go').click()`);
  await g.waitFor(`!!document.querySelector('.tag.s-done')`, { timeout: 12000, what: '改好了' });
  assert.match(fs.readFileSync(file, 'utf8'), /新標題/);
  assert.equal(await g.eval(`document.querySelectorAll('.it .t b').length`), 0, '打的標籤當文字顯示');
  await shot(g, tag + '-4-改好');
  const box = await g.eval(`(()=>{const r=document.querySelector('#sheet').getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:innerWidth,h:innerHeight,sw:document.documentElement.scrollWidth}})()`);
  assert.ok(box.l >= 0 && box.t >= 0 && box.r <= box.w && box.b <= box.h && box.sw <= box.w, JSON.stringify(box));
  await g.eval(`document.querySelector('.it .undo').click()`);
  await g.waitFor(`!!document.querySelector('.tag.s-undo')`); assert.match(fs.readFileSync(file, 'utf8'), /舊標題/);
  assert.deepEqual(await g.eval('__e'), []);
  // 主人在外框裡關掉這一頁
  await p.waitFor(`!document.querySelector('#artifactFrame').contentDocument.querySelector('#share').hidden`, { timeout: 12000, what: '主人看得到關閉共編' });
  await p.eval(`document.querySelector('#artifactFrame').contentDocument.querySelector('#unshare').click()`);
  await sleep(500); await g.goto(`http://127.0.0.1:${I.port}${link.pathname}`);
  assert.match(await g.eval('document.body.textContent'), /沒有開放共編|not shared/);
  await I.post('/api/page-share', { on: false });
  await g.close(); await p.close();
});
