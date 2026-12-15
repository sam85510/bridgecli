// 檢查 16：重開機後接回的畫面
// 真的 public/index.html＋假 API＋無頭 Chrome；手機 390、電腦 1440、暗色
// 清單上「睡著」標記、留在原分區；點進去有說明＋叫醒鈕；打字送出跳「叫醒中」；
// 新增 → 舊對話：「重開機前開著的」一組在最上面，篩選「BridgeCLI 開的」（預設）／「全部」
// 想留截圖：RESTORE_SHOTS=<資料夾> node --test tests/page-restore.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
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
const ZZ = 'T:' + crypto.randomUUID(), BAD = 'T:' + crypto.randomUUID();
function state() {
  const st = defaultState();
  const zz = { key: ZZ, acct: 'T', kind: 'claude', acctLabel: '測試帳', title: '改銷售頁文案', section: 'ws', status: 'sleep', canType: true, where: '睡著', last: '重開機前開著，打字會自動叫醒', mtime: t0 - 3 * 60000, ctx: null, pinned: false, sleep: { since: t0 - 60000, why: '', waking: false } };
  const bad = { ...zz, key: BAD, title: '整理客戶資料', last: '叫不醒：資料夾不在了：~/客戶/舊', sleep: { since: t0 - 60000, why: '資料夾不在了：~/客戶/舊', waking: false } };
  st.list = [st.list[0], zz, bad];
  st.old = {
    sleep: [{ key: ZZ, acct: 'T', kind: 'claude', title: '改銷售頁文案', section: 'ws', mtime: t0 - 3 * 60000, last: '重開機前開著，打字會自動叫醒', why: '', waking: false, entry: 'cli', resumeAccounts: ['T'] },
      { key: BAD, acct: 'T', kind: 'claude', title: '整理客戶資料', section: 'ws', mtime: t0 - 3 * 60000, last: '', why: '資料夾不在了：~/客戶/舊', waking: false, entry: 'cli', resumeAccounts: ['T'] }],
    list: [
      { key: 'T:' + crypto.randomUUID(), acct: 'T', kind: 'claude', title: '終端機開過的對話', section: 'ws', mtime: t0 - 3600e3, last: '做完了', entry: 'cli', resumeAccounts: ['T'] },
      ...Array.from({ length: 6 }, (_, i) => ({ key: 'T:' + crypto.randomUUID(), acct: 'T', kind: 'claude', title: '桌面 App 的對話 ' + (i + 1), section: 'ws', mtime: t0 - (i + 2) * 3600e3, last: '', entry: 'claude-desktop', resumeAccounts: ['T'] })),
    ],
  };
  st.onSend = body => body.key === ZZ ? { ok: true, woke: true, name: 'x' } : { ok: true };
  return st;
}
async function open({ width = 390, height = 844, mobile = true, dark = false } = {}) {
  const api = await startFakeApi(state());
  const page = await B.newPage({ width, height, mobile });
  if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key="${ZZ}"]')`, { what: '清單出現睡著的對話' });
  return { api, page, async done() { await page.close(); await api.close(); } };
}
async function shot(page, name) {
  const dir = process.env.RESTORE_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
const noPageScroll = `document.documentElement.scrollHeight <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth`;

for (const v of [{ name: '手機 390', width: 390, height: 844, mobile: true }, { name: '電腦 1440', width: 1440, height: 900, mobile: false, dark: true }]) {
  test(`${v.name}：清單標睡著；點進去有說明和叫醒鈕；打字送出跳叫醒中`, async () => {
    const { api, page, done } = await open(v);
    try {
      const chip = await page.eval(`document.querySelector('.item[data-key="${ZZ}"] .chip.st')?.textContent`);
      assert.equal(chip, '睡著', '清單上標睡著');
      assert.equal(await page.eval(`document.querySelector('.item[data-key="${ZZ}"]').classList.contains('slp')`), true, '睡著的列淡一點');
      await shot(page, `${v.width}-1-清單`);
      await page.tap(`.item[data-key="${ZZ}"]`);
      await page.waitFor(`!document.getElementById('sleepBar').hidden`, { what: '說明條出現' });
      assert.match(await page.eval(`document.getElementById('sleepMsg').textContent`), /重開機前開著，打字會自動叫醒/);
      await sleep(450); // 手機對話頁滑進來的動畫跑完再量
      assert.equal(await page.eval(`document.getElementById('composer').hidden`), false, '輸入框還在（打字會叫醒）');
      assert.equal(await page.eval(`document.querySelector('#seg button[data-v="term"]').classList.contains('dis')`), true, 'CLI 分頁先不能點');
      const wb = await page.eval(`(() => { const r = document.getElementById('wakeBtn').getBoundingClientRect(); return { w: r.width, h: r.height, r: r.right }; })()`);
      assert.ok(wb.h >= 40 && wb.r <= innerWidthOf(v), `叫醒鈕夠大、在畫面內（${JSON.stringify(wb)}）`);
      await shot(page, `${v.width}-2-睡著的對話`);
      // 打字送出
      await page.eval(`(() => { const i = document.getElementById('input'); i.value = '醒來看一下'; i.dispatchEvent(new Event('input')); })()`);
      await page.tap('#sendBtn');
      await page.waitFor(`/叫醒中/.test(document.getElementById('sleepMsg').textContent)`, { what: '說明條改成叫醒中' });
      const send = api.state.calls.find(c => c.path === '/api/send');
      assert.equal(send.body.key, ZZ);
      assert.equal(send.body.text, '醒來看一下');
      assert.match(await page.eval(`document.getElementById('sleepMsg').textContent`), /叫醒中/);
      await shot(page, `${v.width}-3-打字叫醒`);
      // 叫不醒的那個：顯示原因、按鈕改「再試一次」
      await page.eval(`openChat(${JSON.stringify(BAD)})`);
      await page.waitFor(`/叫不醒：資料夾不在了/.test(document.getElementById('sleepMsg').textContent)`, { what: '叫不醒的原因' });
      assert.equal(await page.eval(`document.getElementById('wakeBtn').textContent`), '再試一次');
      assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉');
      assert.deepEqual(page.errors, [], '頁面沒有錯誤');
    } finally { await done(); }
  });

  test(`${v.name}：舊對話清單：重開機前開著的在最上面；篩選預設BridgeCLI 開的，按全部才出現桌面 App 的`, async () => {
    const { api, page, done } = await open(v);
    try {
      await page.eval(`localStorage.removeItem('boldf')`);
      await page.eval(`document.getElementById('plus').click()`);
      await sleep(400); // 抽屜滑上來的動畫
      await page.tap('#wayTabs button[data-w="old"]');
      await page.waitFor(`document.querySelectorAll('#oldList .olditem').length > 0`, { what: '舊對話清單出現' });
      const grp = await page.eval(`[...document.querySelectorAll('#oldList .oldgrp')].map(x => x.textContent)`);
      assert.deepEqual(grp, ['重開機前開著的 2', '7 天內關掉的']);
      const first = await page.eval(`document.querySelector('#oldList > :nth-child(2)').dataset.k`);
      assert.equal(first, ZZ, '睡著的排最上面');
      assert.match(await page.eval(`document.querySelector('#oldList .olditem.slp .why')?.textContent || ''`), /叫不醒：資料夾不在了/);
      assert.equal(await page.eval(`document.querySelector('#oldF .tg.on').dataset.of`), 'cli', '預設BridgeCLI 開的');
      const titles = () => page.eval(`[...document.querySelectorAll('#oldList .olditem:not(.slp) b')].map(b => b.textContent)`);
      assert.deepEqual(await titles(), ['終端機開過的對話'], '桌面 App 的不出現');
      await shot(page, `${v.width}-4-舊對話-BridgeCLI 開的`);
      await page.tap('#oldF .tg[data-of="all"]');
      await page.waitFor(`document.querySelectorAll('#oldList .olditem:not(.slp)').length === 7`, { what: '全部 7 筆' });
      assert.equal(await page.eval(`localStorage.getItem('boldf')`), 'all', '記住選的篩選');
      await shot(page, `${v.width}-5-舊對話-全部`);
      // 點睡著的 → 重開這個對話 → 走 /api/resume
      await page.tap('#oldF .tg[data-of="cli"]');
      await page.tap(`#oldList .olditem[data-k="${ZZ}"]`);
      await page.tap('#goOld');
      await sleep(300);
      const r = api.state.calls.find(c => c.path === '/api/resume');
      assert.equal(r?.body?.key, ZZ, '叫醒走重開對話');
      assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉');
      assert.deepEqual(page.errors, [], '頁面沒有錯誤');
    } finally { await done(); }
  });
}
function innerWidthOf(v) { return v.width + 0.5; }
