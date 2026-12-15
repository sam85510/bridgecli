// 檢查：統一工具＋權限
// 全部用假 HOME、假設定檔（暫存資料夾），不碰這台真的 ~/.claude.json、~/.codex、~/.gemini、其他帳號
// 1. 開機自動同步：主帳的工具補進其他帳號；同名不同寫法不重加；權杖不搬；skip 的不搬；改之前留 .bak
// 2. GET /api/unify 看得到各帳號權限、工具、要補的旗標；POST 只收本機、要 confirm，再按一次不重複加
// 3. 開新對話時帶上統一的權限旗標（Claude、Codex、Gemini 各自的旗標）
// 4. 換家預覽：統一後只列真的還不一樣的（要各自登入的工具）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, waitFor, FAKE } from './lib/instance.mjs';

const SECRET = 'SECRET-' + crypto.randomBytes(4).toString('hex');
const RESOLVE = '/Applications/假的/ResolveMCP';
function setup(unify) {
  const P = {};
  const config = ({ dirs }) => {
    const t = dirs.tmp;
    Object.assign(P, { home: path.join(t, 'home'), cfgA: dirs.cfg, cfgB: path.join(t, 'cfg-b'), codex: path.join(t, 'codex-home'),
      gmcp: path.join(t, 'gem', 'mcp_config.json'), gset: path.join(t, 'gem', 'settings.json'), glogin: path.join(t, 'gem', 'oauth.json'), logs: path.join(t, 'logs') });
    for (const d of [P.home, P.cfgB, P.codex, path.dirname(P.gmcp), P.logs]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(P.cfgA, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }));
    fs.writeFileSync(path.join(P.cfgA, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 }, mcpServers: {
      'DaVinci Resolve': { command: RESOLVE },
      'metapilot-native': { type: 'http', url: 'http://127.0.0.1:19501/mcp', headers: { Authorization: 'Bearer ' + SECRET } },
      gsc: { type: 'stdio', command: '/opt/homebrew/bin/uvx', args: ['gsc-mcp', '--api-key', SECRET], env: { GSC_OAUTH_CLIENT_SECRETS_FILE: '/x/client.json', GSC_TOKEN: SECRET } },
      '跳過工具': { command: '/bin/echo' },
    } }, null, 2));
    fs.writeFileSync(path.join(P.cfgB, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }));
    fs.writeFileSync(path.join(P.cfgB, '.claude.json'), JSON.stringify({ oauthAccount: { b: 1 }, keep: '別動我', mcpServers: { 自己的: { command: '/bin/true' } } }, null, 2));
    fs.writeFileSync(path.join(P.codex, 'config.toml'), 'model = "x"\napproval_policy = "on-request"\nsandbox_mode = "workspace-write"\n\n[mcp_servers.davinci_resolve]\ncommand = "/別的路徑/ResolveMCP"\n\n[mcp_servers.computer-use]\ncommand = "./x"\nenabled = false\n');
    fs.writeFileSync(path.join(P.codex, 'auth.json'), '{}');
    fs.writeFileSync(P.gmcp, JSON.stringify({ mcpServers: { 'DaVinci Resolve': { command: RESOLVE, args: [] } } }, null, 4));
    fs.writeFileSync(P.gset, JSON.stringify({ enableTerminalSandbox: true }));
    fs.writeFileSync(P.glogin, '{}');
    const wrap = id => { const f = path.join(t, `cli-${id}.sh`); fs.writeFileSync(f, `#!/bin/sh\nFAKE_CLI_LOG='${path.join(P.logs, id + '.jsonl')}' exec '${process.execPath}' '${path.join(FAKE, 'cli.mjs')}' "$@"\n`, { mode: 0o755 }); return f; };
    return {
      claude: { chrome: false, defaultAccountId: 'A', accounts: [
        { id: 'A', label: '主帳', command: wrap('A'), args: [], configDir: P.cfgA },
        { id: 'B', label: '工作帳', command: wrap('B'), args: [], configDir: P.cfgB }] },
      codex: { enabled: true, id: 'X', label: 'Codex', command: wrap('X'), home: P.codex },
      gemini: { enabled: true, id: 'G', label: 'Gemini', command: wrap('G'), mcpConfigFile: P.gmcp, settingsFile: P.gset, loginFile: P.glogin, brainDir: path.join(t, 'gem', 'brain') },
      ...(unify ? { unify } : {}),
    };
  };
  return { P, config, env: () => ({ HOME: P.home }) };
}

let I, P, I0, P0;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  const s = setup({ tools: true, perm: true, base: 'A', skip: ['跳過工具'] });
  I = await startInstance({ config: s.config, env: s.env }); P = s.P;
  const s0 = setup(null);
  I0 = await startInstance({ config: s0.config, env: s0.env }); P0 = s0.P;
});
after(async () => {
  await I?.stop(); await I0?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

const baks = f => fs.readdirSync(path.dirname(f)).filter(n => n.startsWith(path.basename(f) + '.bak-'));
const read = f => fs.readFileSync(f, 'utf8');

test('開機自動同步：補進其他帳號、不重加、權杖不搬、skip 不搬、留 .bak', async () => {
  await waitFor(() => fs.existsSync(path.join(I.dirs.data, 'unify.json')), { what: '開機同步寫 unify.json' });
  const fb = path.join(P.cfgB, '.claude.json'), fx = path.join(P.codex, 'config.toml');
  // 工作帳
  const b = JSON.parse(read(fb));
  assert.equal(b.keep, '別動我'); assert.ok(b.mcpServers.自己的, '原本的工具留著');
  assert.equal(b.mcpServers['DaVinci Resolve'].command, RESOLVE);
  assert.equal(b.mcpServers['metapilot-native'].url, 'http://127.0.0.1:19501/mcp');
  assert.deepEqual(b.mcpServers['metapilot-native'].headers, {}, '權杖標頭不搬');
  assert.deepEqual(b.mcpServers.gsc.env, { GSC_OAUTH_CLIENT_SECRETS_FILE: '/x/client.json' }, '路徑照搬、權杖不搬');
  assert.deepEqual(b.mcpServers.gsc.args, ['gsc-mcp'], '參數裡的金鑰不搬');
  assert.ok(!b.mcpServers['跳過工具'], 'skip 的不搬');
  // Codex：davinci_resolve 算同一個，不重加
  const x = read(fx);
  assert.equal((x.match(/ResolveMCP/g) || []).length, 1, 'DaVinci Resolve 不重加：\n' + x);
  assert.match(x, /\[mcp_servers\.metapilot-native\]\nurl = "http:\/\/127\.0\.0\.1:19501\/mcp"/);
  assert.match(x, /\[mcp_servers\.gsc\]\ncommand = "\/opt\/homebrew\/bin\/uvx"/);
  assert.match(x, /\[mcp_servers\.gsc\.env\]\nGSC_OAUTH_CLIENT_SECRETS_FILE = "\/x\/client\.json"/);
  assert.equal((x.match(/\[mcp_servers\.computer-use\]/g) || []).length, 1);
  // Gemini
  const g = JSON.parse(read(P.gmcp)).mcpServers;
  assert.equal(Object.keys(g).filter(n => /davinci/i.test(n)).length, 1);
  assert.equal(g['metapilot-native'].serverUrl, 'http://127.0.0.1:19501/mcp');
  assert.deepEqual(g.gsc.env, { GSC_OAUTH_CLIENT_SECRETS_FILE: '/x/client.json' });
  // 權杖哪裡都沒有
  for (const f of [fb, fx, P.gmcp, path.join(I.dirs.data, 'unify.json')]) assert.ok(!read(f).includes(SECRET), '權杖跑進 ' + f);
  // .bak 跟改之前一樣
  for (const f of [fb, fx, P.gmcp]) assert.equal(baks(f).length, 1, f + ' 要有一份 .bak');
  assert.match(read(path.join(path.dirname(fb), baks(fb)[0])), /別動我/);
  assert.ok(!read(path.join(path.dirname(fb), baks(fb)[0])).includes('metapilot'), '.bak 是改之前那份');
  // 主帳自己沒被動、沒有 .bak
  assert.equal(baks(path.join(P.cfgA, '.claude.json')).length, 0);
  // 沒開統一的那台：什麼都沒改
  assert.equal(JSON.parse(read(path.join(P0.cfgB, '.claude.json'))).mcpServers['DaVinci Resolve'], undefined);
  assert.ok(!fs.existsSync(path.join(I0.dirs.data, 'unify.json')));
});

test('GET /api/unify：權限、旗標、工具、要各自登入的', async () => {
  const r = await I.get('/api/unify');
  assert.equal(r.status, 200, r.text);
  const v = r.json, by = id => v.accounts.find(a => a.id === id);
  assert.equal(v.base, 'A'); assert.equal(v.baseMode, '全部自動（不問）');
  assert.deepEqual(by('B').launchFlags, ['--permission-mode', 'bypassPermissions']);
  assert.deepEqual(by('X').launchFlags, ['--dangerously-bypass-approvals-and-sandbox']);
  assert.deepEqual(by('G').launchFlags, ['--dangerously-skip-permissions', '--settings', '{"enableTerminalSandbox":false}']);
  assert.deepEqual(by('A').launchFlags, []);
  for (const id of ['A', 'B', 'X', 'G']) {
    assert.equal(by(id).perm.mode, '全部自動（不問）', id);
    assert.equal(by(id).perm.sandbox, '整台電腦都能動', id);
    assert.deepEqual(by(id).missing, [], id + ' 還缺：' + by(id).missing);
  }
  assert.deepEqual(by('X').needLogin.sort(), ['gsc', 'metapilot-native']);
  assert.ok(v.last?.at > 0);
  // 沒開統一的那台：照舊（Codex 要時才問、只能改工作資料夾；Gemini 有沙盒）
  const v0 = (await I0.get('/api/unify')).json, by0 = id => v0.accounts.find(a => a.id === id);
  assert.deepEqual(v0.enabled, { tools: false, perm: false });
  assert.equal(by0('X').perm.mode, '要時才問'); assert.equal(by0('X').perm.sandbox, '只能改工作資料夾');
  assert.equal(by0('G').perm.sandbox, '終端機有沙盒');
  assert.deepEqual(by0('X').launchFlags, []);
});

test('POST /api/unify：只收本機、要 confirm、再按不重加', async () => {
  let r = await I.post('/api/unify', { confirm: true }, { headers: { 'x-forwarded-for': '1.2.3.4', cookie: 'bt=' + I.token } });
  assert.equal(r.status, 403, '手機（遠端）不能按');
  r = await I.post('/api/unify', {});
  assert.equal(r.status, 400);
  const fb = path.join(P.cfgB, '.claude.json'), before = read(fb);
  r = await I.post('/api/unify', { confirm: true });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.results.every(x => !x.added.length), JSON.stringify(r.json.results));
  assert.equal(read(fb), before);
  assert.equal(baks(fb).length, 1, '沒改就不多留 .bak');
  // 主帳新加一個工具 → 按一次就補過去
  const fa = path.join(P.cfgA, '.claude.json'), a = JSON.parse(read(fa));
  a.mcpServers.新工具 = { command: '/bin/date' }; fs.writeFileSync(fa, JSON.stringify(a));
  r = await I.post('/api/unify', { confirm: true });
  assert.deepEqual(r.json.results.map(x => [x.id, x.added]).sort(), [['B', ['新工具']], ['G', ['新工具']], ['X', ['新工具']]]);
  assert.match(read(path.join(P.codex, 'config.toml')), /\[mcp_servers\."新工具"\]\ncommand = "\/bin\/date"/);
});

test('開新對話帶統一的權限旗標', async () => {
  for (const [id, want] of [['X', ['--dangerously-bypass-approvals-and-sandbox']], ['G', ['--dangerously-skip-permissions', '--settings', '{"enableTerminalSandbox":false}']], ['B', ['--permission-mode', 'bypassPermissions']]]) {
    const r = await I.post('/api/new', { acct: id, section: 'ws' });
    assert.equal(r.status, 200, r.text);
    const log = path.join(P.logs, id + '.jsonl');
    const start = await waitFor(() => fs.existsSync(log) && read(log).split('\n').filter(Boolean).map(l => JSON.parse(l)).find(e => e.ev === 'start'), { what: id + ' 開起來' });
    for (const f of want) assert.ok(start.argv.includes(f), `${id} 少了 ${f}：${JSON.stringify(start.argv)}`);
  }
  // 沒開統一的那台：不加旗標
  await I0.post('/api/new', { acct: 'X', section: 'ws' });
  const log0 = path.join(P0.logs, 'X.jsonl');
  const s0 = await waitFor(() => fs.existsSync(log0) && read(log0).split('\n').filter(Boolean).map(l => JSON.parse(l)).find(e => e.ev === 'start'), { what: '沒統一的 Codex 開起來' });
  assert.deepEqual(s0.argv, []);
});

function transcript(inst, sid) {
  const cwd = inst.dirs.ws, proj = path.join(inst.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date().toISOString();
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), [
    { type: 'user', sessionId: sid, cwd, message: { role: 'user', content: '測試' }, timestamp: ts },
    { type: 'assistant', sessionId: sid, cwd, message: { role: 'assistant', content: [{ type: 'text', text: '好' }] }, timestamp: ts },
  ].map(l => JSON.stringify(l)).join('\n') + '\n');
}
test('換家預覽：統一後只列真的還不一樣的', async () => {
  const sid = crypto.randomUUID();
  transcript(I, sid); transcript(I0, sid);
  const on = await I.get(`/api/switch/preview?key=A:${sid}&to=X`), off = await I0.get(`/api/switch/preview?key=A:${sid}&to=X`);
  assert.equal(on.status, 200, on.text); assert.equal(off.status, 200, off.text);
  const t1 = on.json.notes.map(n => n.t), t0 = off.json.notes.map(n => n.t);
  assert.ok(t0.some(t => /^權限：/.test(t)) && t0.some(t => /^能動的範圍/.test(t)) && t0.some(t => /^換過去就沒有/.test(t)), '沒統一時有差：' + t0.join(' / '));
  assert.ok(!t1.some(t => /^權限：|^能動的範圍/.test(t)), '統一後不該再列權限：' + t1.join(' / '));
  assert.deepEqual(t1.filter(t => /^換過去就沒有/.test(t)), ['換過去就沒有：跳過工具'], '只剩 skip 掉的那個真的沒有：' + t1.join(' / '));
  assert.ok(t0.find(t => /^換過去就沒有/.test(t)).split('、').length > 1);
  assert.ok(t1.some(t => /^要在 Codex 各自登入一次：/.test(t) && /metapilot-native/.test(t) && /gsc/.test(t)), t1.join(' / '));
  assert.ok(t1.length < t0.length + 1, `統一後 ${t1.length} 條、沒統一 ${t0.length} 條`);
});
