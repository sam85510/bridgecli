// 檢查：換家、共用 Chrome（12/11）
// 1. 換家前的比對：權限、工具不同要列出來；沒登入的帳號擋下
// 2. 換過去：開新對話，交接單帶到前面的對話內容
// 3. 共用 Chrome：每個帳號可以關掉；Chrome 人員還沒裝擴充時不動任何設定檔
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, waitFor, FAKE } from './lib/instance.mjs';

let I, cfgU;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({ config: ({ dirs }) => {
    cfgU = path.join(dirs.tmp, 'cfg-u');
    fs.mkdirSync(cfgU, { recursive: true });
    fs.writeFileSync(path.join(dirs.cfg, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }));
    fs.writeFileSync(path.join(dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 }, mcpServers: { 工具甲: { command: 'x' } } }));
    fs.writeFileSync(path.join(cfgU, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
    fs.writeFileSync(path.join(cfgU, '.claude.json'), JSON.stringify({ mcpServers: { 工具乙: { command: 'y' } } }));
    return {
      claude: { chrome: false, defaultAccountId: 'T', accounts: [
        { id: 'T', label: '測試帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: dirs.cfg },
        { id: 'U', label: '測試帳二', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: cfgU }] },
      browser: { shared: { enabled: true, profile: 'Profile-不存在-' + crypto.randomBytes(3).toString('hex') } },
    };
  } });
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

function transcript(sid) {
  const cwd = I.dirs.ws, proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date().toISOString();
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), [
    { type: 'user', sessionId: sid, cwd, message: { role: 'user', content: '幫我把第三段改短' }, timestamp: ts },
    { type: 'assistant', sessionId: sid, cwd, message: { role: 'assistant', content: [{ type: 'text', text: '第三段改好了，剩結尾。' }] }, timestamp: ts },
  ].map(l => JSON.stringify(l)).join('\n') + '\n');
}

test('換家比對：沒登入擋下、權限和工具差異列出來', async () => {
  const sid = crypto.randomUUID();
  transcript(sid);
  let r = await I.get(`/api/switch/preview?key=T:${sid}&to=U`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, false, '帳二還沒登入，不能換');
  assert.ok(r.json.notes.some(n => n.bad && /還沒登入/.test(n.t)));
  const j = JSON.parse(fs.readFileSync(path.join(cfgU, '.claude.json'), 'utf8'));
  j.oauthAccount = { a: 1 };
  fs.writeFileSync(path.join(cfgU, '.claude.json'), JSON.stringify(j));
  r = await I.get(`/api/switch/preview?key=T:${sid}&to=U`);
  assert.equal(r.json.ok, true, JSON.stringify(r.json.notes));
  const t = r.json.notes.map(n => n.t).join('\n');
  assert.match(t, /權限：改檔不問 → 只規劃不動手/);
  assert.match(t, /換過去就沒有：工具甲/);
  assert.match(t, /換過去多了：工具乙/);
  assert.match(t, /還沒接好/, 'Chrome 人員沒裝擴充要講');
  r = await I.post('/api/switch', { key: `T:${sid}`, to: 'T' });
  assert.equal(r.status, 500, '同一個帳號不換');
});

test('換過去：開新對話、交接單有前面的對話', async () => {
  const sid = crypto.randomUUID();
  transcript(sid);
  const r = await I.post('/api/switch', { key: `T:${sid}`, to: 'U', note: '接著改結尾' });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.name, '有開新對話');
  const ticket = fs.readFileSync(r.json.ticket, 'utf8');
  assert.match(ticket, /第三段改好了/);
  assert.match(ticket, /接著改結尾/);
  assert.match(ticket, /換過去就沒有：工具甲/);
  await waitFor(() => I.tmux('list-sessions', '-F', '#{session_name}').includes(r.json.name), { timeout: 10000, what: '新對話的終端機開了' });
});

test('共用 Chrome：可以一個帳號關掉；擴充沒裝時不動設定檔', async () => {
  const before = fs.readFileSync(path.join(cfgU, '.claude.json'), 'utf8');
  let r = await I.get('/api/shared');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.enabled, true);
  assert.equal(r.json.ready, false);
  assert.deepEqual(r.json.list.map(x => [x.id, x.on]), [['T', true], ['U', true]]);
  r = await I.post('/api/shared', { id: 'U', on: false });
  assert.deepEqual(r.json.list.map(x => [x.id, x.on]), [['T', true], ['U', false]]);
  r = await I.post('/api/shared', { id: 'U', on: true });
  assert.equal(r.json.list.find(x => x.id === 'U').on, true);
  assert.equal(fs.readFileSync(path.join(cfgU, '.claude.json'), 'utf8'), before, '擴充沒裝，帳號設定檔不能動');
  r = await I.post('/api/shared', { id: 'nope', on: false });
  assert.equal(r.status, 400);
});

test('交接單寫的資料夾是家目錄：改開在預設資料夾，不卡在「信任這個資料夾」', async () => {
  const tk = path.join(I.dirs.tmp, 'tickets');
  fs.mkdirSync(tk, { recursive: true });
  const J = await startInstance({ config: ({ dirs }) => ({
    claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: dirs.cfg }] },
    handoff: { tickets: { format: 'markdown-sidecar', directory: tk, cwd: dirs.ws, launchArgv: ['{command}', '交接', '{id}'], accounts: ['T'], defaultAccountId: 'T' } },
  }) });
  try {
    fs.writeFileSync(path.join(tk, '單一.md'), '# 單一');
    fs.writeFileSync(path.join(tk, '單一.md.json'), JSON.stringify({ cwd: process.env.HOME }));
    const r = await J.post('/api/ticket', { id: '單一', acct: 'T' });
    assert.equal(r.status, 200, r.text);
    const cwd = J.tmux('display-message', '-p', '-t', r.json.name, '#{pane_current_path}').trim();
    assert.equal(fs.realpathSync(cwd), fs.realpathSync(J.dirs.ws));
  } finally { await J.stop(); }
});

test('開新對話卡在「信任這個資料夾」：網頁卡片看得到畫面、按 1 就開好', async () => {
  const sid = crypto.randomUUID();
  const J = await startInstance({ config: ({ dirs }) => {
    const sh = path.join(dirs.tmp, 'trust-cli.sh');
    fs.writeFileSync(sh, `#!/bin/sh\nFAKE_TRUST=1 FAKE_SESSION_DIR='${path.join(dirs.cfg, 'sessions')}' FAKE_SID=${sid} '${process.execPath}' '${path.join(FAKE, 'cli.mjs')}' "$@"\n`, { mode: 0o755 });
    return { claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: sh, args: [], configDir: dirs.cfg }] } };
  } });
  try {
    const r = await J.post('/api/new', { acct: 'T', section: 'ws', text: '' });
    assert.equal(r.status, 200, r.text);
    const name = r.json.name;
    const p = await waitFor(async () => (await J.get('/api/list')).json.pending.find(x => x.name === name && x.ask), { timeout: 10000, what: '卡片顯示在問人' });
    assert.match(p.state, /信任/);
    const sc = await J.get('/api/pend/screen?name=' + encodeURIComponent(name));
    assert.match(sc.json.text, /trust this folder/);
    assert.equal((await J.post('/api/pend/key', { name, k: '1' })).status, 200);
    await waitFor(async () => (await J.get('/api/list')).json.pending.find(x => x.name === name && x.state === '好了'), { timeout: 10000, what: '按 1 之後開好' });
    const home = await J.post('/api/new', { acct: 'T', section: '', text: '' });
    assert.equal(home.status, 200);
  } finally { await J.stop(); }
});

test('交接（開子視窗）：子對話寫結論，自動送回原本的對話', async () => {
  const sid = crypto.randomUUID();
  const J = await startInstance({ config: ({ dirs }) => {
    const sh = path.join(dirs.tmp, 'reg-cli.sh');
    fs.writeFileSync(sh, `#!/bin/sh\nFAKE_CLI_LOG='${path.join(dirs.tmp, 'reg-cli.log')}' FAKE_SESSION_DIR='${path.join(dirs.cfg, 'sessions')}' FAKE_SID=${sid} '${process.execPath}' '${path.join(FAKE, 'cli.mjs')}' "$@"\n`, { mode: 0o755 });
    return { claude: { chrome: false, defaultAccountId: 'T', accounts: [
      { id: 'T', label: '測試帳', command: sh, args: [], configDir: dirs.cfg },
      { id: 'U', label: '測試帳二', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: path.join(dirs.tmp, 'cfg-u2') }] } };
  } });
  try {
    const r = await J.post('/api/new', { acct: 'T', section: 'ws', text: '' });
    assert.equal(r.status, 200, r.text);
    const key = `T:${sid}`;
    await waitFor(async () => (await J.get('/api/list')).json.list.some(x => x.key === key && x.canType), { timeout: 15000, what: '主對話開好' });
    const s = await J.post('/api/spawn', { key, task: '查一下第三段的資料', who: 'U' });
    assert.equal(s.status, 200, s.text);
    const ticket = fs.readFileSync(s.json.ticket, 'utf8');
    assert.match(ticket, /寫交接/, '交接單要寫明使用者說「寫交接」時寫結論');
    assert.match(ticket, /\.結論\.md/);
    fs.writeFileSync(s.json.ticket + '.結論.md', '結論：第三段資料查到了，出處在 A 報告。交接碼xyz123');
    const log = path.join(J.dirs.tmp, 'reg-cli.log');
    await waitFor(() => fs.existsSync(log) && /交接碼xyz123/.test(fs.readFileSync(log, 'utf8')), { timeout: 30000, what: '結論送進主對話（主對話收到那段字）' });
  } finally { await J.stop(); }
});
