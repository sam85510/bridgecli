// 接回舊對話時 Claude 問「從摘要接著做／整段接回」，接回程式不會選、對話就卡住
// 做法：看到這個選單（同時有 Resume from summary 和 full session 的編號選項）就照設定選，預設選摘要；對話裡插一行小字「自動從摘要接回」。
// 一、偵測：直接拿 server.mjs 裡那段偵測函式，餵假畫面文字（會認的、不該認的都有）
// 二、整套：用假 claude（fake/claude-resume.mjs）走 /api/resume，看它真的按了哪個、字有沒有貼進選單、小字有沒有出來；設定 off／full 也各測一次
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, waitFor, sleep, FAKE, BRIDGE } from './lib/instance.mjs';

// ---------- 一、偵測（假畫面文字） ----------
const SRC = fs.readFileSync(path.join(BRIDGE, 'lib/core/terminal.mjs'), 'utf8');
const seg = SRC.slice(SRC.indexOf('const RESUME_OPT'), SRC.indexOf('// 看到就照設定按'));
const resumeChoiceMenu = new Function(seg + '\nreturn resumeChoiceMenu;')();

const box = (lines, cur = 0) => ['╭' + '─'.repeat(40) + '╮', ...lines.head.map(h => '│ ' + h), '│',
  ...lines.opts.map((t, i) => '│ ' + (i === cur ? '❯ ' : '  ') + (i + 1) + '. ' + t), '╰' + '─'.repeat(40) + '╯', '   Enter to confirm · Esc to cancel'].join('\n');
const NEWER = box({ head: ['Resuming the full session uses a lot of your usage limits. We recommend resuming from a summary.'], opts: ['Resume from summary (instant, recommended)', 'Resume full session as-is', "Don't ask me again"] });

test('偵測：較新版本的畫面要認得，摘要＝1、整段＝2', () => {
  assert.deepEqual(resumeChoiceMenu(NEWER), { summary: '1', full: '2' });
});
test('偵測：2.1.191 的字、上面有一長串對話內容也認得', () => {
  const scr = '⏺ 前面的對話內容\n'.repeat(30) + box({ head: ['This session is 2h old and 300k tokens.', 'Resuming the full session will consume a substantial portion of your usage limits.'], opts: ['Resume from summary (recommended)', 'Resume full session as-is', "Don't ask me again"] });
  assert.deepEqual(resumeChoiceMenu(scr), { summary: '1', full: '2' });
});
test('偵測：順序顛倒時照字認（摘要＝2、整段＝1），游標在哪都一樣', () => {
  const scr = box({ head: ['Resuming the full session uses a lot of your usage limits.'], opts: ['Resume full session as-is', 'Resume from summary (instant, recommended)'] }, 1);
  assert.deepEqual(resumeChoiceMenu(scr), { summary: '2', full: '1' });
});
test('偵測：沒有邊框、> 當游標也認得', () => {
  const scr = 'Resuming the full session uses a lot of your usage limits\n> 1. Resume from summary (instant, recommended)\n  2. Resume full session as-is\n';
  assert.deepEqual(resumeChoiceMenu(scr), { summary: '1', full: '2' });
});
test('偵測不該認：只有 Resume from summary、沒有 full session', () => {
  assert.equal(resumeChoiceMenu('❯ 1. Resume from summary (instant, recommended)\n  2. Cancel\n'), null);
});
test('偵測不該認：只有 full session、沒有 Resume from summary', () => {
  assert.equal(resumeChoiceMenu('Resuming the full session uses a lot of your usage limits\n❯ 1. Yes\n  2. No\n'), null);
});
test('偵測不該認：信任資料夾、允許指令、Codex 更新這些別的選單', () => {
  for (const scr of [
    'Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit\nEnter to confirm · Esc to cancel',
    'Bash command\n  rm -rf build\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don\'t ask again\n  3. No\nEsc to cancel',
    'Update available! 0.2 -> 0.3\n› 1. Update now\n  2. Skip\n  3. Skip until next version',
  ]) assert.equal(resumeChoiceMenu(scr), null, scr);
});
test('偵測不該認：對話內容引用了那段選單字，下面已經是輸入框', () => {
  const quoted = '⏺ 上次卡住的畫面是這樣：\n  Resuming the full session uses a lot of your usage limits\n  ❯ 1. Resume from summary (instant, recommended)\n    2. Resume full session as-is\n' + '─'.repeat(40) + '\n❯ \n' + '─'.repeat(40) + '\n  ? for shortcuts';
  assert.equal(resumeChoiceMenu(quoted), null);
  const quoted2 = quoted.replace('❯ \n', '> \n').replace('  ? for shortcuts', '  ⏵⏵ bypass permissions on (shift+tab to cycle)');
  assert.equal(resumeChoiceMenu(quoted2), null);
});
test('偵測不該認：選單早就捲上去、畫面最後十幾行已經是別的東西', () => {
  const scr = NEWER + '\n' + Array.from({ length: 20 }, (_, i) => '⏺ 後來的第 ' + i + ' 行').join('\n');
  assert.equal(resumeChoiceMenu(scr), null);
});
test('偵測不該認：空畫面、亂碼', () => {
  assert.equal(resumeChoiceMenu(''), null);
  assert.equal(resumeChoiceMenu(undefined), null);
  assert.equal(resumeChoiceMenu('1. full session\n2. full session'), null);
});

// ---------- 二、整套（假 claude、測試實例） ----------
const SIDS = Array.from({ length: 8 }, () => crypto.randomUUID());
let I, J, log, ctrl, logJ, ctrlJ;
const evs = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
function transcript(inst, sid, title) {
  const cwd = inst.dirs.ws, proj = path.join(inst.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date(Date.now() - 60e3).toISOString(), pad = '這是一段很長的對話內容。'.repeat(80);
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), [
    { type: 'user', sessionId: sid, cwd, entrypoint: 'cli', message: { role: 'user', content: title + '：' + pad }, timestamp: ts },
    { type: 'assistant', sessionId: sid, cwd, entrypoint: 'cli', message: { role: 'assistant', content: [{ type: 'text', text: '好的，' + pad }] }, timestamp: ts },
    { type: 'custom-title', customTitle: title, sessionId: sid },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
}
async function inst(resumeChoice) {
  const x = await startInstance({
    config: ({ dirs }) => {
      fs.writeFileSync(path.join(dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 } }));
      return { claude: { chrome: false, defaultAccountId: 'T', ...(resumeChoice ? { resumeChoice } : {}), accounts: [{ id: 'T', label: '測試帳', command: path.join(FAKE, 'claude-resume.mjs'), args: [], configDir: dirs.cfg }] } };
    },
    env: ({ dirs }) => ({ FAKE_CLI_LOG: path.join(dirs.tmp, 'cli-log.jsonl'), FAKE_RESUME_CTRL: path.join(dirs.tmp, 'resume-ctrl.txt') }),
  });
  return x;
}
async function resume(x, sid, style, ctl) {
  fs.writeFileSync(ctl, style);
  const r = await x.post('/api/resume', { key: 'T:' + sid, acct: 'T' });
  assert.equal(r.status, 200, r.text);
  return r.json.name;
}
const pend = async (x, name) => ((await x.get('/api/list')).json?.pending || []).find(p => p.name === name);

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  fs.chmodSync(path.join(FAKE, 'claude-resume.mjs'), 0o755);
  I = await inst(null); // 沒寫設定＝預設選摘要
  log = path.join(I.dirs.tmp, 'cli-log.jsonl'); ctrl = path.join(I.dirs.tmp, 'resume-ctrl.txt');
  ['甲 較新版本', '乙 2.1.191 數字只移游標', '丙 順序顛倒', '丁 引用到選單字', '戊 別的選單'].forEach((t, i) => transcript(I, SIDS[i], t));
});
after(async () => {
  await I?.stop(); await J?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('整套：接回時跳較新版本的選單 → 自動按 1 選摘要、開好、對話裡多一行「自動從摘要接回」、之後打字照常送', async () => {
  const name = await resume(I, SIDS[0], 'sam', ctrl);
  const p = await waitFor(async () => { const x = await pend(I, name); return x?.state === '好了' && x; }, { timeout: 25000, what: '接回開好' });
  assert.equal(p.key, 'T:' + SIDS[0]);
  const picks = evs(log).filter(e => e.ev === 'pick');
  assert.deepEqual(picks.map(e => e.choice), ['summary'], JSON.stringify(evs(log)));
  assert.ok(!evs(log).some(e => e.ev === 'key' && /[a-z一-鿿]/i.test(JSON.parse(e.key))), '選單上只能按數字或 Enter，不能貼字進去');
  const m = (await I.get('/api/msgs?key=' + encodeURIComponent(p.key))).json;
  const notes = m.items.filter(x => x.r === 'note');
  assert.equal(notes.length, 1, JSON.stringify(m.items.slice(-3)));
  assert.equal(notes[0].t, '自動從摘要接回');
  assert.equal(m.items.at(-1).r, 'note', '小字放在接回那時（舊內容之後）');
  const s = await I.post('/api/send', { key: p.key, text: '接回後第一句' });
  assert.equal(s.status, 200, s.text);
  await waitFor(() => evs(log).some(e => e.ev === 'line' && e.text === '接回後第一句'), { timeout: 10000, what: '假 claude 收到字' });
  assert.ok(fs.existsSync(path.join(I.dirs.data, 'resume-notes.json')), '小字存進 dataDir，伺服器重開也還在');
});

test('整套：數字只移游標的版本 → 補按 Enter，還是選摘要', async () => {
  const before = evs(log).length;
  const name = await resume(I, SIDS[1], 'v191-focus', ctrl);
  const p = await waitFor(async () => { const x = await pend(I, name); return x?.state === '好了' && x; }, { timeout: 25000, what: '接回開好' });
  const mine = evs(log).slice(before);
  assert.deepEqual(mine.filter(e => e.ev === 'pick').map(e => e.choice), ['summary'], JSON.stringify(mine));
  const m = (await I.get('/api/msgs?key=' + encodeURIComponent(p.key))).json;
  assert.ok(m.items.some(x => x.r === 'note' && x.t === '自動從摘要接回'));
  assert.ok(mine.some(e => e.ev === 'key' && JSON.parse(e.key).includes('\r')), '要補按 Enter：' + JSON.stringify(mine));
});

test('整套：順序顛倒 → 照字按 2（摘要），不是死按 1', async () => {
  const before = evs(log).length;
  const name = await resume(I, SIDS[2], 'swapped', ctrl);
  await waitFor(async () => (await pend(I, name))?.state === '好了', { timeout: 25000, what: '接回開好' });
  const mine = evs(log).slice(before);
  assert.deepEqual(mine.filter(e => e.ev === 'pick').map(e => e.choice), ['summary'], JSON.stringify(mine));
});

test('整套：畫面只是引用到選單字（下面是輸入框）→ 一個鍵都不按', async () => {
  const before = evs(log).length;
  const name = await resume(I, SIDS[3], 'quote', ctrl);
  await sleep(6000);
  const mine = evs(log).slice(before);
  assert.ok(mine.some(e => e.ev === 'start'), '假 claude 有開起來');
  assert.ok(!mine.some(e => e.ev === 'raw' && /^[123]/.test(e.d)), '不能按數字：' + JSON.stringify(mine));
  const p = await pend(I, name);
  assert.ok(!/接回中/.test(p?.state || ''), '不能說在自動接回：' + JSON.stringify(p));
  const m = (await I.get('/api/msgs?key=' + encodeURIComponent('T:' + SIDS[3]))).json;
  assert.ok(!(m.items || []).some(x => x.r === 'note'), '沒選就不能有小字');
});

test('整套：別的選單（要不要繼續）→ 不替人按，網頁上顯示在問你', async () => {
  const before = evs(log).length;
  const name = await resume(I, SIDS[4], 'other', ctrl);
  const p = await waitFor(async () => { const x = await pend(I, name); return x?.ask && x; }, { timeout: 15000, what: '標成在問人' });
  assert.match(p.state, /在問你/);
  await sleep(2000);
  assert.ok(!evs(log).slice(before).some(e => e.ev === 'pick' || e.ev === 'key'), '不能替人按：' + JSON.stringify(evs(log).slice(before)));
});

test('設定 resumeChoice: "off" → 不替你選，網頁上顯示在問你；"full" → 選整段、小字寫「自動整段接回」', async () => {
  await I.stop(); I = null;
  J = await inst('off');
  logJ = path.join(J.dirs.tmp, 'cli-log.jsonl'); ctrlJ = path.join(J.dirs.tmp, 'resume-ctrl.txt');
  transcript(J, SIDS[5], '己 設定關掉');
  const name = await resume(J, SIDS[5], 'sam', ctrlJ);
  const p = await waitFor(async () => { const x = await pend(J, name); return x?.ask && x; }, { timeout: 15000, what: '標成在問人' });
  assert.match(p.state, /在問你/);
  await sleep(2000);
  assert.ok(!evs(logJ).some(e => e.ev === 'pick' || e.ev === 'key'), '關掉時不能按：' + JSON.stringify(evs(logJ)));
  await J.stop();
  J = await inst('full');
  logJ = path.join(J.dirs.tmp, 'cli-log.jsonl'); ctrlJ = path.join(J.dirs.tmp, 'resume-ctrl.txt');
  transcript(J, SIDS[6], '庚 選整段');
  const n2 = await resume(J, SIDS[6], 'sam', ctrlJ);
  const p2 = await waitFor(async () => { const x = await pend(J, n2); return x?.state === '好了' && x; }, { timeout: 25000, what: '接回開好' });
  assert.deepEqual(evs(logJ).filter(e => e.ev === 'pick').map(e => e.choice), ['full']);
  const m = (await J.get('/api/msgs?key=' + encodeURIComponent(p2.key))).json;
  assert.ok(m.items.some(x => x.r === 'note' && x.t === '自動整段接回'), JSON.stringify(m.items.slice(-2)));
});
