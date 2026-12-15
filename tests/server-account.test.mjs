// 檢查 6：加 Claude 帳號、共用記憶
// 只在測試實例測：新帳號資料夾開在暫存區（claude.newAccountParent），不碰家目錄、不碰正式機。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { startInstance, prodCaps, FAKE } from './lib/instance.mjs';

let I, parent, main, box;
const real = p => fs.realpathSync(p);
const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  // 主帳設定資料夾、新帳號要開的地方，都放這份測試自己的暫存區
  box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-acct-')));
  main = path.join(box, 'main-cfg'); parent = path.join(box, 'home');
  for (const d of [main, parent, path.join(main, 'sessions'), path.join(main, 'projects'), path.join(main, 'hooks')]) fs.mkdirSync(d, { recursive: true });
  // 主帳已經有：規則檔、設定、hooks；agents/commands/skills 故意沒有
  fs.writeFileSync(path.join(main, 'CLAUDE.md'), '# 我的規則\n');
  fs.writeFileSync(path.join(main, 'settings.json'), '{"x":1}\n');
  // 模擬「伺服器是從某個 Claude 對話裡啟動的」：帶著那個對話的身分
  process.env.CLAUDECODE = '1';
  process.env.CLAUDE_CODE_ACCOUNT_UUID = 'host-account-should-not-leak';
  I = await startInstance({ config: {
    history: {}, // 不指定 accountIds，測自動去重
    claude: { defaultAccountId: 'T', newAccountParent: parent,
      accounts: [{ id: 'T', label: '測試帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: main }] },
  } });
});
after(async () => {
  await I?.stop();
  if (box) fs.rmSync(box, { recursive: true, force: true });
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('設定頁看得到「加帳號」，寫的是主帳名字', async () => {
  const r = await I.get('/api/clis');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.add, { main: '測試帳', kinds: [{ kind: 'claude', label: 'Claude' }] }); // Codex、Gemini 在這份測試是關的，不列
});

test('加一個共用記憶的帳號：資料夾、連結、設定檔都對', async () => {
    const cfgNow = JSON.parse(fs.readFileSync(I.files.config, 'utf8'));
  const r = await I.post('/api/clis/add', { label: '帳2' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.id, 'claude2');
  assert.equal(r.json.shared, '測試帳');
  const dir = path.join(parent, '.claude-2');
  assert.ok(fs.statSync(dir).isDirectory());
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700, '新資料夾只有自己能讀');
  for (const item of ['projects', 'agents', 'commands', 'skills', 'CLAUDE.md', 'settings.json', 'hooks']) {
    assert.ok(isLink(path.join(dir, item)), item + ' 要是連結');
    assert.equal(real(path.join(dir, item)), real(path.join(main, item)), item + ' 要連到主帳那份');
  }
  for (const item of ['plugins', 'output-styles', 'rules']) assert.ok(!fs.existsSync(path.join(dir, item)), '主帳沒有的 ' + item + ' 不連');
  for (const item of ['agents', 'commands', 'skills']) assert.ok(fs.statSync(path.join(main, item)).isDirectory(), '主帳沒有的 ' + item + ' 要先開空資料夾');
  assert.ok(!fs.existsSync(path.join(dir, '.claude.json')), '登入資料不共用');
  assert.ok(!fs.existsSync(path.join(dir, 'sessions')), '開著的對話登記不共用');
  // 透過新帳號寫記憶，主帳讀得到
  fs.mkdirSync(path.join(dir, 'projects', 'p1', 'memory'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'projects', 'p1', 'memory', 'm.md'), '記得這件事');
  assert.equal(fs.readFileSync(path.join(main, 'projects', 'p1', 'memory', 'm.md'), 'utf8'), '記得這件事');
  // 設定檔：主帳那筆不動、多一筆、有備份
  const after = JSON.parse(fs.readFileSync(I.files.config, 'utf8'));
  assert.deepEqual(after.claude.accounts[0], cfgNow.claude.accounts[0]);
  assert.equal(after.claude.accounts.length, 2);
  assert.equal(after.claude.accounts[1].id, 'claude2');
  assert.equal(after.claude.accounts[1].configDir, dir);
  assert.equal(after.server.port, cfgNow.server.port, '其他設定不動');
  assert.ok(fs.existsSync(I.files.config + '.bak-加帳號前'));
  // 不用重開就看得到
  const caps = await I.get('/api/caps');
  assert.ok(caps.json.accounts.some(a => a.id === 'claude2' && a.label === '帳2'));
  const clis = await I.get('/api/clis');
  const row = clis.json.list.find(x => x.id === 'claude2');
  assert.ok(row && row.loggedIn === false, '新帳號顯示還沒登入');
});

test('同名、空名字、怪字元擋下；不共用的帳號沒有連結', async () => {
  assert.equal((await I.post('/api/clis/add', { label: '帳2' })).status, 400);
  assert.equal((await I.post('/api/clis/add', { label: '   ' })).status, 400);
  const r = await I.post('/api/clis/add', { label: '<b>帳3</b>', share: false });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.label, 'b帳3/b', '角括號和引號拿掉');
  assert.equal(r.json.shared, null);
  const dir = path.join(parent, '.claude-3');
  assert.deepEqual(fs.readdirSync(dir), [], '不共用就是空資料夾');
});

test('以前的對話：共用記憶的帳號只列一次', async () => {
  const sid = crypto.randomUUID();
  const cwd = I.dirs.ws;
  const proj = path.join(main, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const pad = '這是一段很長的對話內容。'.repeat(80);
  const lines = [
    { type: 'user', sessionId: sid, cwd, message: { role: 'user', content: '幫我整理資料 ' + pad }, timestamp: new Date().toISOString() },
    { type: 'assistant', sessionId: sid, cwd, message: { role: 'assistant', content: [{ type: 'text', text: '好的，整理好了。' }] }, timestamp: new Date().toISOString() },
  ];
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  const r = await I.get('/api/old');
  assert.equal(r.status, 200);
  const rows = r.json.list.filter(x => x.key.endsWith(':' + sid));
  assert.equal(rows.length, 1, '同一份對話不能因為三個帳號共用而出現兩三次：' + JSON.stringify(rows.map(x => x.key)));
  assert.ok(rows[0].resumeAccounts.includes('claude2'), '可以換新帳號接著聊');
});

test('設定檔不能寫：回錯誤、不留半套資料夾', async () => {
  fs.chmodSync(I.files.config, 0o444);
  try {
    const before = fs.readdirSync(parent);
    const r = await I.post('/api/clis/add', { label: '帳4' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /設定檔不能寫/);
    assert.deepEqual(fs.readdirSync(parent), before, '不留下新資料夾');
  } finally { fs.chmodSync(I.files.config, 0o600); }
});

test('開新帳號的終端機不帶伺服器那個對話的身分', async () => {
  const r = await I.post('/api/clilogin', { id: 'claude2' });
  assert.equal(r.status, 200, r.text);
  const pids = I.tmux('list-panes', '-a', '-F', '#{session_name} #{pane_pid}').trim().split('\n')
    .filter(l => l.startsWith('bridgecli-login-claude2-')).map(l => +l.split(' ')[1]);
  assert.equal(pids.length, 1, '登入用終端機要開起來');
  const { execFileSync } = await import('node:child_process');
  let env = '';
  for (let i = 0; i < 30 && !/CLAUDE_CONFIG_DIR=/.test(env); i++) {
    env = execFileSync('/bin/ps', ['eww', '-o', 'command=', '-p', String(pids[0])]).toString();
    if (!/CLAUDE_CONFIG_DIR=/.test(env)) await new Promise(r => setTimeout(r, 100));
  }
  assert.match(env, new RegExp('CLAUDE_CONFIG_DIR=' + path.join(parent, '.claude-2').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '用新帳號自己的資料夾');
  assert.doesNotMatch(env, /CLAUDE_CODE_ACCOUNT_UUID=/, '不能帶主帳身分');
  assert.doesNotMatch(env, /\bCLAUDECODE=/, '不能被當成在別的對話裡面');
  await I.post('/api/clilogin/end', { name: r.json.name });
});
