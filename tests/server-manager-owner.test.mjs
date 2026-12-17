// 管理視窗一直被關起來、重開後卡住
// 起因：① 用帳號二接回帳號一開的對話（存檔 session-owner 記帳號一），Claude 2.1.347 起會跳
//        「This session belongs to another account」，程式不會選、一直卡著；每次伺服器重開都再接一次、再卡一次。
//       ② 另外還有一個同名的管理視窗（換家過去的新那個），開機接回和出錯通知挑錯的那個。
// 做法：一、直接拿 server.mjs 裡的偵測函式餵假畫面、假存檔；二、測試實例＋兩個測試帳號（T、U，存檔資料夾共用，U 會跳那個畫面）：
//       記錄裡有兩個睡著的 CLI主管，新的那個記在 U 但存檔寫 T 開的 → 開機只接回新的那個；用 U 開跳了畫面 → 沒按任何鍵、關掉改用 T 重開。
//       另一個一般對話記在 T、存檔寫 U 開的（T 不會跳）→ 照原本的 T 接，不換帳號。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, waitFor, BRIDGE } from './lib/instance.mjs';

const SRC = fs.readFileSync(path.join(BRIDGE, 'lib/core/terminal.mjs'), 'utf8') + '\n' +
  fs.readFileSync(path.join(BRIDGE, 'lib/providers/workspace.mjs'), 'utf8');
const cut = (a, b) => SRC.slice(SRC.indexOf(a), SRC.indexOf(b));
const otherAcctScreen = new Function(cut('function otherAcctScreen', '// 看到就照設定按') + '\nreturn otherAcctScreen;')();
const lastOwnerIn = new Function(cut('function lastOwnerIn', 'async function sessionOwnerUuid') + '\nreturn lastOwnerIn;')();

// 實際卡住的那個畫面（tmux 擷取，帳號字樣換掉）
const STUCK = [
  '⏺ hi ', '  剛剛你在 iPhone 上用交接網頁的時候……', '✻ Baked for 1m 38s · done Tuesday 8:23 AM', '─'.repeat(80),
  '  This session belongs to another account', '  Started as    another account', '  Logged in as  someone@example.com',
  '  ❯ Exit Claude Code', '    Change login', '    Copy to someone@example.com and continue', '  enter to confirm · esc to exit',
  '─'.repeat(60) + ' 🏠 CLI主管｜Duet匯報 ─',
].join('\n');

test('偵測：卡住的「別的帳號開的」畫面要認得', () => {
  assert.equal(otherAcctScreen(STUCK), true);
});
test('偵測不該認：對話內容引用那段字、下面已經是輸入框', () => {
  const quoted = '⏺ 上次卡在：\n  This session belongs to another account\n  ❯ Exit Claude Code\n    Change login\n' + '─'.repeat(40) + '\n❯ \n' + '─'.repeat(40) + '\n  ⏵⏵ bypass permissions on (shift+tab to cycle)';
  assert.equal(otherAcctScreen(quoted), false);
});
test('偵測不該認：一般畫面、空畫面、只有標題沒有選項', () => {
  assert.equal(otherAcctScreen('ready\n> '), false);
  assert.equal(otherAcctScreen(''), false);
  assert.equal(otherAcctScreen(undefined), false);
  assert.equal(otherAcctScreen('This session belongs to another account'), false);
});
test('存檔：取最後一筆 session-owner 的帳號；壞掉的行、別種紀錄不算', () => {
  const t = [
    JSON.stringify({ type: 'session-owner', accountUuid: 'aaa', sessionId: 's' }),
    '{壞掉的行 "session-owner"',
    JSON.stringify({ type: 'bridge-session', ownerAccountUuid: 'zzz' }),
    JSON.stringify({ type: 'user', message: { content: '我提到 "session-owner" 這個字' } }),
    JSON.stringify({ type: 'session-owner', accountUuid: 'bbb', sessionId: 's' }),
  ].join('\n');
  assert.equal(lastOwnerIn(t), 'bbb');
  assert.equal(lastOwnerIn(''), '');
});

// ---------- 二、整套 ----------
const OLD = crypto.randomUUID(), NEW = crypto.randomUUID(), PLAIN = crypto.randomUUID();
let I, log;
const evs = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
function transcript(dirs, sid, owner, when, title = 'CLI主管 測試') {
  const cwd = dirs.ws, proj = path.join(dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date(when).toISOString(), pad = '這是一段很長的對話內容。'.repeat(80);
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), [
    { type: 'session-owner', accountUuid: owner, sessionId: sid },
    { type: 'user', sessionId: sid, cwd, entrypoint: 'cli', message: { role: 'user', content: 'CLI主管：' + pad }, timestamp: ts },
    { type: 'assistant', sessionId: sid, cwd, entrypoint: 'cli', message: { role: 'assistant', content: [{ type: 'text', text: '好的，' + pad }] }, timestamp: ts },
    { type: 'custom-title', customTitle: title, sessionId: sid },
    { type: 'session-owner', accountUuid: owner, sessionId: sid }, // 接回時 Claude 會在後面再補一筆（存檔修改時間跟著變，不能拿來比誰最近用）
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
}

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({
    config: ({ dirs }) => {
      const cfgU = path.join(dirs.tmp, 'claude-cfg-u');
      fs.mkdirSync(path.join(cfgU, 'sessions'), { recursive: true });
      fs.symlinkSync(path.join(dirs.cfg, 'projects'), path.join(cfgU, 'projects')); // 跟正式機一樣：存檔資料夾共用
      fs.writeFileSync(path.join(dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'uuid-T' } }));
      fs.writeFileSync(path.join(cfgU, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'uuid-U' } }));
      fs.writeFileSync(path.join(cfgU, 'strict'), ''); // U 接別人開的會跳畫面；T 不會（跟正式機一樣不對稱）
      transcript(dirs, PLAIN, 'uuid-U', Date.now() - 3600e3, '一般對話');
      transcript(dirs, OLD, 'uuid-T', Date.now() - 2 * 86400e3); // 舊的：兩天前講過話
      transcript(dirs, NEW, 'uuid-T', Date.now() - 60e3); // 新的：一分鐘前講過話；記在 U，但其實是 T 開的
      const seen = Date.now() - 30e3;
      fs.writeFileSync(path.join(dirs.data, 'live-sessions.json'), JSON.stringify({
        ['T:' + OLD]: { acct: 'T', sid: OLD, kind: 'claude', cwd: dirs.ws, title: 'CLI主管 測試', seen: seen + 5000, since: seen, pid: 0, args: [] }, // 最後看到的時間反而比較新
        ['U:' + NEW]: { acct: 'U', sid: NEW, kind: 'claude', cwd: dirs.ws, title: 'CLI主管 測試', seen, since: seen, pid: 0, args: [] },
        ['T:' + PLAIN]: { acct: 'T', sid: PLAIN, kind: 'claude', cwd: dirs.ws, title: '一般對話', seen, since: seen, pid: 0, args: [] },
      }));
      const cmd = path.join(BRIDGE, 'tests', 'fake', 'claude-owner.mjs');
      return {
        claude: { chrome: false, defaultAccountId: 'T', accounts: [
          { id: 'T', label: '測試帳', command: cmd, args: [], configDir: dirs.cfg },
          { id: 'U', label: '測試帳二', command: cmd, args: [], configDir: cfgU },
        ] },
        history: { accountIds: ['T', 'U'] },
        notify: { managerTitle: 'CLI主管' }, restore: { managerDelayMs: 500, goneMs: 3000, scanEvery: 1, wakeGapMs: 500 },
      };
    },
    env: ({ dirs }) => ({ FAKE_CLI_LOG: path.join(dirs.tmp, 'cli-log.jsonl') }),
  });
  log = path.join(I.dirs.tmp, 'cli-log.jsonl');
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

const cfgOf = x => path.basename(x.cfg || '');
test('開機：兩個睡著的同名管理視窗只接回最近講過話的那個；用 U 開跳了「別的帳號開的」→ 沒按任何鍵、改用開它的 T 重開', async () => {
  await waitFor(async () => ((await I.get('/api/list')).json?.list || []).some(x => x.key === 'T:' + NEW && x.canType), { timeout: 30000, what: '新的那個改用 T 接回、可以打字' });
  const st = evs().filter(x => x.ev === 'owner-start' && x.sid !== PLAIN);
  assert.ok(st.every(x => x.sid === NEW), '只接回最近講過話的那個，舊的不叫：' + JSON.stringify(st));
  assert.deepEqual(st.map(cfgOf), ['claude-cfg-u', 'claude-cfg'], '先照記錄用 U 開（跳了畫面），再改用 T 開');
  assert.deepEqual(evs().filter(x => x.ev === 'owner-key'), [], '卡住的畫面一個鍵都沒按');
  const list = (await I.get('/api/list')).json.list;
  const old = list.find(x => x.key === 'T:' + OLD);
  assert.ok(old && old.status === 'sleep', '舊的那個留著睡，不叫醒');
  assert.match(I.log(), /改用開它的帳號重開/);
  assert.equal(I.tmux('ls').trim().split('\n').length, 2, '跳畫面的那個視窗關掉了，只剩管理視窗和一般對話：' + I.tmux('ls'));
});

test('一般對話記在 T、存檔是 U 開的，但 T 接不會跳畫面 → 照原本的 T 接，不換帳號', async () => {
  await waitFor(async () => ((await I.get('/api/list')).json?.list || []).some(x => x.key === 'T:' + PLAIN && x.canType), { timeout: 30000, what: '一般對話用 T 接回' });
  const st = evs().filter(x => x.ev === 'owner-start' && x.sid === PLAIN);
  assert.deepEqual(st.map(cfgOf), ['claude-cfg'], '只用 T 開一次');
});
