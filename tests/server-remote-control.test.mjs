// 遠端控制自動再打開（claude.autoRemoteControl）
// 起因：管理視窗重開後被 claude -r 接回，遠端控制（/remote-control）沒開，要手動送才開。
// 做法：伺服器看畫面底列有沒有「/rc」，記進 live-sessions.json；換家、叫醒、重開機後接回時，原本開著的（或管理視窗）開好後送一次 /remote-control，
//       畫面上已經開著就不送；設定關掉就都不送。用假 claude（fake/claude-rc.mjs）＋測試自己的 tmux。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, sleep, waitFor, FAKE } from './lib/instance.mjs';

const RC = path.join(FAKE, 'claude-rc.mjs');
const S = { mgr: crypto.randomUUID(), on: crypto.randomUUID(), on2: crypto.randomUUID(), off: crypto.randomUUID() };
const K = Object.fromEntries(Object.entries(S).map(([k, v]) => [k, 'T:' + v]));
function transcript(I, sid, cwd, title) {
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date().toISOString(), pad = '這是一段很長的對話內容。'.repeat(80);
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), [
    { type: 'user', sessionId: sid, cwd, entrypoint: 'cli', message: { role: 'user', content: title + '：' + pad }, timestamp: ts },
    { type: 'assistant', sessionId: sid, cwd, entrypoint: 'cli', message: { role: 'assistant', content: [{ type: 'text', text: '好的，' + pad }] }, timestamp: ts },
    { type: 'custom-title', customTitle: title, sessionId: sid },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
}
function openFake(I, log, name, sid, title, rcOn) {
  I.tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '30', '-c', I.dirs.ws,
    '-e', `FAKE_CLI_LOG=${log}`, '-e', `FAKE_SESSION_DIR=${path.join(I.dirs.cfg, 'sessions')}`, '-e', `FAKE_SID=${sid}`, '-e', `FAKE_NAME=${title}`, '-e', `FAKE_RC=${rcOn ? 1 : 0}`,
    process.execPath, RC);
}
const evs = log => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const liveFile = I => { try { return JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'live-sessions.json'), 'utf8')); } catch { return {}; } };
// 某個程序（pid）收到的每一行
const linesOf = (log, pid) => evs(log).filter(x => x.ev === 'line' && x.pid === pid).map(x => x.text);
// 用 -r <sid> 接回、最新那個程序
const resumedPid = (log, sid, after = 0) => evs(log).filter(x => x.ev === 'start' && x.argv.includes('-r') && x.sid === sid && x.at > after).pop()?.pid;
async function boot(auto) {
  const I = await startInstance({
    config: ({ dirs }) => {
      const cfgU = path.join(dirs.tmp, 'claude-u');
      fs.mkdirSync(path.join(cfgU, 'projects'), { recursive: true });
      fs.writeFileSync(path.join(dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-t' } }));
      fs.writeFileSync(path.join(cfgU, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-u' } }));
      return {
        claude: { chrome: false, defaultAccountId: 'T', autoRemoteControl: auto, accounts: [
          { id: 'T', label: '測試帳', command: RC, args: [], configDir: dirs.cfg },
          { id: 'U', label: '乙帳', command: RC, args: [], configDir: cfgU }] },
        notify: { managerTitle: 'CLI主管' },
        restore: { managerDelayMs: 300, goneMs: 3000, scanEvery: 1, autoWakeAll: true, wakeGapMs: 300 },
      };
    },
    env: ({ dirs }) => ({ FAKE_CLI_LOG: path.join(dirs.tmp, 'rc-log.jsonl'), FAKE_RC_FILE: path.join(dirs.tmp, 'rc-on.txt') }),
  });
  const log = path.join(I.dirs.tmp, 'rc-log.jsonl');
  return { I, log, rcFile: path.join(I.dirs.tmp, 'rc-on.txt') };
}

let A;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); A = await boot(true); });
after(async () => { await A?.I.stop(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

test('畫面底列有 /rc 才記成開著（對話內容引用到的字不算）', async () => {
  const { I, log } = A;
  transcript(I, S.mgr, I.dirs.ws, 'CLI主管 測試');
  transcript(I, S.on, I.dirs.ws, '甲 開著遠端控制');
  transcript(I, S.on2, I.dirs.ws, '乙 開著、接回時也已經開著');
  transcript(I, S.off, I.dirs.ws, '丙 沒開');
  openFake(I, log, 'mgr', S.mgr, 'CLI主管 測試', false);
  openFake(I, log, 'on', S.on, '甲 開著遠端控制', true);
  openFake(I, log, 'on2', S.on2, '乙 開著、接回時也已經開著', true);
  openFake(I, log, 'off', S.off, '丙 沒開', false);
  await waitFor(() => { const f = liveFile(I); return Object.values(K).every(k => typeof f[k]?.rc === 'boolean'); }, { timeout: 15000, what: '4 個都記到遠端控制' });
  const f = liveFile(I);
  assert.deepEqual([f[K.mgr].rc, f[K.on].rc, f[K.on2].rc, f[K.off].rc], [false, true, true, false]);
});

test('換家：原本開著的，新的那個開好後先送 /remote-control 再送交代', async () => {
  const { I, log } = A;
  const t0 = Date.now();
  const r = await I.post('/api/switch', { key: K.on, to: 'U' });
  assert.equal(r.status, 200, r.text);
  const pid = await waitFor(() => evs(log).find(x => x.ev === 'start' && x.at > t0 && !x.argv.includes('-r'))?.pid, { timeout: 15000, what: '換家開了新的' });
  await waitFor(() => linesOf(log, pid).length >= 2, { timeout: 20000, what: '新的收到兩行' });
  const ls = linesOf(log, pid);
  assert.equal(ls[0], '/remote-control', '第一行是 /remote-control：' + JSON.stringify(ls));
  assert.match(ls[1], /換到你這邊接著做/);
  assert.equal(ls.filter(l => l === '/remote-control').length, 1, '只送一次');
});

test('重開機後接回：管理視窗一律打開、原本開著的打開、已經開著的不送、沒開的不送', async () => {
  const { I, log, rcFile } = A;
  fs.writeFileSync(rcFile, S.on2); // 乙接回時一開就是開著的
  const t0 = Date.now();
  await I.reboot();
  for (const k of ['mgr', 'on', 'on2', 'off']) await waitFor(() => resumedPid(log, S[k], t0), { timeout: 30000, what: k + ' 接回' });
  await sleep(6000); // 開好後送鍵要幾秒
  const got = Object.fromEntries(['mgr', 'on', 'on2', 'off'].map(k => [k, linesOf(log, resumedPid(log, S[k], t0)).filter(l => l === '/remote-control').length]));
  assert.deepEqual(got, { mgr: 1, on: 1, on2: 0, off: 0 });
  // 接回後記成開著
  await waitFor(() => { const f = liveFile(I); return f[K.mgr]?.rc === true && f[K.on]?.rc === true && f[K.on2]?.rc === true && f[K.off]?.rc === false && !f[K.mgr].sleep; }, { timeout: 15000, what: '接回後狀態' });
});

test('設定 autoRemoteControl 關掉：管理視窗、原本開著的都不送', async () => {
  const B = await boot(false);
  try {
    const { I, log } = B;
    transcript(I, S.mgr, I.dirs.ws, 'CLI主管 測試');
    transcript(I, S.on, I.dirs.ws, '甲 開著遠端控制');
    openFake(I, log, 'mgr', S.mgr, 'CLI主管 測試', false);
    openFake(I, log, 'on', S.on, '甲 開著遠端控制', true);
    await waitFor(() => liveFile(I)[K.on]?.rc === true && liveFile(I)[K.mgr], { timeout: 15000, what: '記到' });
    const t0 = Date.now();
    await I.reboot();
    for (const k of ['mgr', 'on']) await waitFor(() => resumedPid(log, S[k], t0), { timeout: 30000, what: k + ' 接回' });
    await sleep(6000);
    for (const k of ['mgr', 'on']) assert.deepEqual(linesOf(log, resumedPid(log, S[k], t0)).filter(l => l === '/remote-control'), [], k + ' 不送');
  } finally { await B.I.stop(); }
});
