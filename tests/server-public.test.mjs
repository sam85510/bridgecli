// 檢查：公開版補的 4 項
// 1. 終端機用 bin/bridgecli-run 開的對話，手機清單看得到、能打字
// 2. 網頁開的 Claude 對話：claude.chrome=true 會帶 --chrome，false 不帶
// 3. 用量條：沒寫來源時，自己讀 bridgecli-statusline 存的檔（Claude）和 Codex 的紀錄
// 4. 開機自動開：bridgecli-service.mjs --print 產生的設定檔格式對（不真的裝）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { startInstance, prodCaps, sleep, waitFor, FAKE, BRIDGE, tmuxBin } from './lib/instance.mjs';
import { OWN } from './lib/run-guard.mjs';

const ALL = [];
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); });
after(async () => {
  for (const x of ALL) await x.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('bridgecli-run 開的對話出現在清單、可以打字', async () => {
  const prefix = 'bridgetestrun-' + crypto.randomBytes(3).toString('hex') + '-';
  const I = await startInstance({ config: ({ host }) => ({ tmux: { binary: tmuxBin(), socketName: host, scanSocketDirectory: false, scanSocketPrefixes: [prefix], loginShell: '', hiddenSessionPrefixes: [] } }) });
  ALL.push(I);
  const sid = crypto.randomUUID(), cwd = I.dirs.ws;
  const proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), '');
  const env = { ...process.env, BRIDGECLI_RUN_PREFIX: prefix, BRIDGECLI_TMUX: tmuxBin(), TERM: 'xterm-256color',
    FAKE_SESSION_DIR: path.join(I.dirs.cfg, 'sessions'), FAKE_SID: sid, FAKE_CLI_CTRL: path.join(I.dirs.tmp, 'ctrl') };
  delete env.TMUX; delete env.TMUX_PANE;
  // 用 python 的 pty 給它一個假終端機（bridgecli-run 只有在終端機裡才包 tmux）
  const p = spawn('python3', ['-c', 'import pty,sys; pty.spawn(sys.argv[1:])', path.join(BRIDGE, 'bin', 'bridgecli-run'), process.execPath, path.join(FAKE, 'cli.mjs')], { cwd, env, stdio: ['pipe', 'ignore', 'ignore'] });
  const sockDir = path.resolve(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`);
  try {
    await waitFor(() => fs.readdirSync(sockDir).some(n => n.startsWith(prefix)), { timeout: 10000, what: '開了 bridgecli-run 的 tmux' });
    for (const n of fs.readdirSync(sockDir).filter(n => n.startsWith(prefix))) OWN.hosts.add(n); // 收尾檢查：這個 tmux 是這輪開的
    await waitFor(async () => (await I.get('/api/list')).json?.list?.some(x => x.key === 'T:' + sid && x.canType), { timeout: 15000, what: '清單看得到、能打字' });
  } finally {
    for (const n of fs.readdirSync(sockDir).filter(n => n.startsWith(prefix))) {
      try { execFileSync(tmuxBin(), ['-L', n, 'kill-server'], { stdio: 'ignore', timeout: 5000 }); } catch { }
    }
    p.kill();
    await sleep(500);
    for (const n of fs.readdirSync(sockDir).filter(n => n.startsWith(prefix))) try { fs.unlinkSync(path.join(sockDir, n)); } catch { }
  }
});

test('claude.chrome：true 帶 --chrome、false 不帶', async () => {
  for (const chrome of [true, false]) {
    const I = await startInstance({ config: ({ dirs }) => ({ claude: { chrome, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: dirs.cfg }] } }) });
    ALL.push(I);
    const r = await I.post('/api/new', { acct: 'T', section: 'ws', text: '' });
    assert.equal(r.status, 200, r.text);
    const pids = I.tmux('list-panes', '-a', '-F', '#{pane_pid}').trim().split('\n').filter(Boolean);
    assert.ok(pids.length, '有開出對話');
    const args = pids.map(pid => execFileSync('ps', ['-o', 'args=', '-p', pid]).toString()).join('\n');
    assert.match(args, /cli\.mjs/);
    if (chrome) assert.match(args, /--chrome/); else assert.doesNotMatch(args, /--chrome/);
  }
});

test('用量條：沒寫來源時讀 statusline 存的檔和 Codex 紀錄', async () => {
  const I0 = await startInstance(); ALL.push(I0);
  const codexHome = path.join(I0.dirs.tmp, 'codex-home');
  const day = path.join(codexHome, 'sessions', '2026', '12', '11');
  fs.mkdirSync(day, { recursive: true });
  const reset = Math.floor(Date.now() / 1000) + 3600;
  fs.writeFileSync(path.join(day, 'rollout.jsonl'), JSON.stringify({ timestamp: '2026-12-11T00:00:00Z', type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: reset }, secondary: { used_percent: 34, window_minutes: 10080, resets_at: reset } } } }) + '\n');
  const I = await startInstance({ config: { usage: { sources: [], auto: true }, codex: { enabled: true, id: 'X', command: path.join(FAKE, 'cli.mjs'), home: codexHome } } });
  ALL.push(I);
  // 模擬 Claude Code 把狀態列資料丟給 bridgecli-statusline
  const cfgDir = fs.realpathSync(I.dirs.cfg);
  const out = execFileSync(process.execPath, [path.join(BRIDGE, 'bin', 'bridgecli-statusline.mjs')], {
    input: JSON.stringify({ model: { display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 41.6, resets_at: reset }, seven_day: { used_percentage: 7, resets_at: reset } } }),
    env: { ...process.env, CLAUDE_CONFIG_DIR: cfgDir, BRIDGE_CONFIG: I.files.config } }).toString();
  assert.match(out, /5h 42%/);
  const caps = (await I.get('/api/caps')).json;
  assert.equal(caps.usage, true);
  const u = (await I.get('/api/usage')).json.usage;
  const claude = u.find(x => x.name === '測試帳'), codex = u.find(x => x.name === 'Codex');
  assert.ok(claude, JSON.stringify(u));
  assert.equal(claude.five, 42); assert.equal(claude.week, 7);
  assert.ok(codex, JSON.stringify(u));
  assert.equal(codex.five, 12); assert.equal(codex.week, 34);
});

test('開機自動開：--print 產生的設定檔格式對，不寫任何檔', async () => {
  const home = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'bridgesvc-'));
  try {
    const out = execFileSync(process.execPath, [path.join(BRIDGE, 'bin', 'bridgecli-service.mjs'), 'install', '--print'], { env: { ...process.env, BRIDGECLI_SERVICE_HOME: home } }).toString();
    assert.match(out, /server\.mjs/);
    if (process.platform === 'darwin') {
      const f = path.join(home, 'x.plist');
      fs.writeFileSync(f, out.split('\n').slice(1).join('\n'));
      execFileSync('/usr/bin/plutil', ['-lint', f]);
      assert.match(out, /<key>KeepAlive<\/key><true\/>/);
    } else assert.match(out, /Restart=always/);
    assert.deepEqual(fs.readdirSync(home).filter(n => n !== 'x.plist'), [], '--print 不能寫檔');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
