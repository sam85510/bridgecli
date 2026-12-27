// 整套走一次：開新對話時工作資料夾讀不到。舊版會照樣開，tmux 進不去就換到別的資料夾，AI 在錯的專案開工。
// 只看假 claude 有沒有被啟動、在哪裡啟動，不連任何 AI。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startInstance, prodCaps, sleep, waitFor, tmuxBin, FAKE } from './lib/instance.mjs';

let I, log, mark;
const starts = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(x => x.ev === 'start'); } catch { return []; } };
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({
    config: ({ dirs, host }) => {
      for (const d of ['ok', 'denied-ws', 'vanish']) fs.mkdirSync(path.join(dirs.tmp, d));
      return {
        tmux: { binary: path.join(FAKE, 'tmux-vanish.sh'), socketName: host, scanSocketDirectory: false, scanSocketPrefixes: [], loginShell: '', hiddenSessionPrefixes: [] },
        workspaces: ['ok', 'denied-ws', 'vanish'].map(id => ({ id, label: id, path: path.join(dirs.tmp, id) })), defaultWorkspaceId: 'ok',
      };
    },
    env: ({ dirs }) => ({
      FAKE_CLI_LOG: path.join(dirs.tmp, 'log.jsonl'), FAKE_DENY_DIR: 'denied-ws', NODE_OPTIONS: '--import=' + pathToFileURL(path.join(FAKE, 'deny-dir.mjs')).href,
      FAKE_REAL_TMUX: tmuxBin(), FAKE_VANISH_MARK: path.join(dirs.tmp, 'vanish-mark'),
    }),
  });
  log = path.join(I.dirs.tmp, 'log.jsonl'); mark = path.join(I.dirs.tmp, 'vanish-mark');
});
after(async () => { await I?.stop(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

test('系統拒絕讀取：馬上說原因，不開終端機', async () => {
  const r = await I.post('/api/new', { acct: 'T', section: 'denied-ws', text: '不能在別處執行' });
  assert.notEqual(r.status, 200, r.text);
  assert.match(r.json.error, /不讓 BridgeCLI 讀工作資料夾.*denied-ws/);
  await sleep(1000);
  assert.equal(starts().length, 0, '不能有任何 CLI 被啟動');
});
test('tmux 要進去時資料夾已經進不去：CLI 不啟動，狀態寫明是哪個資料夾', async () => {
  fs.writeFileSync(mark, path.join(I.dirs.tmp, 'vanish'));
  const r = await I.post('/api/new', { acct: 'T', section: 'vanish', text: '不能在別處執行' });
  assert.equal(r.status, 200, r.text);
  const p = await waitFor(async () => (await I.get('/api/list')).json.pending.find(x => x.name === r.json.name && /開不起來/.test(x.state)), { timeout: 15000, what: '回報開不起來' });
  assert.match(p.state, /工作資料夾.*vanish.*進不去/);
  assert.equal(starts().length, 0, '不能在別的資料夾啟動 CLI');
});
test('正常的資料夾照常開，而且就在那個資料夾', async () => {
  const r = await I.post('/api/new', { acct: 'T', section: 'ok', text: '' });
  assert.equal(r.status, 200, r.text);
  const s = (await waitFor(() => starts().length && starts(), { timeout: 10000, what: '假 claude 啟動' }))[0];
  assert.equal(I.tmux('display-message', '-p', '-t', r.json.name, '#{pane_current_path}').trim(), path.join(I.dirs.tmp, 'ok'));
  assert.ok(s.pid);
});
