// 多帳號：Codex、Gemini 也能加第二、第三個帳號（各自資料夾、各自登入、各自用量、各自對話）
// 只在測試實例測：假家目錄（HOME 指到暫存區）、假 codex／假 agy（fake/multi-cli.mjs），不碰真的 ~/.codex、~/.gemini、鑰匙圈、正式機。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startInstance, prodCaps, waitFor, FAKE } from './lib/instance.mjs';

let I, box, home, accts, log, codexMain, gemMain;
const C1 = '01b00000-0000-7000-8000-0000000000c1'; // 第一個 Codex 帳號的舊對話
const C2 = '01b00000-0000-7000-8000-0000000000c2'; // 第二個 Codex 帳號的舊對話
const G1 = 'aaaaaaaa-0000-4000-8000-0000000000a1'; // 第一個 Gemini 帳號
const G2 = 'aaaaaaaa-0000-4000-8000-0000000000a2'; // 第二個 Gemini 帳號
const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const logs = () => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
function rollout(codexHome, id, text, { rate } = {}) {
  const day = path.join(codexHome, 'sessions', '2026', '12', '15');
  fs.mkdirSync(day, { recursive: true });
  const ts = new Date().toISOString();
  const L = [
    { timestamp: ts, type: 'session_meta', payload: { id, timestamp: ts, cwd: I.dirs.ws, originator: 'codex-tui' } },
    { timestamp: ts, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }] } } },
    { timestamp: ts, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'text', text: '好的：' + text }] } } },
  ];
  if (rate) L.push({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: rate[0], window_minutes: 300 }, secondary: { used_percent: rate[1], window_minutes: 10080 } } } });
  fs.writeFileSync(path.join(day, `rollout-2026-12-15T10-00-00-${id}.jsonl`), L.map(x => JSON.stringify(x)).join('\n') + '\n');
}
function brain(brainDir, id, text) {
  const d = path.join(brainDir, id, '.system_generated', 'logs');
  fs.mkdirSync(d, { recursive: true });
  const ts = new Date().toISOString();
  fs.writeFileSync(path.join(d, 'transcript.jsonl'), [{ type: 'USER_INPUT', content: `<USER_REQUEST>${text}</USER_REQUEST>`, created_at: ts }, { type: 'PLANNER_RESPONSE', content: '收到：' + text, created_at: ts }].map(x => JSON.stringify(x)).join('\n') + '\n');
}

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-multi-')));
  home = path.join(box, 'home'); accts = path.join(box, 'accounts'); log = path.join(box, 'multi.log');
  codexMain = path.join(box, 'codex-main'); gemMain = path.join(home, '.gemini');
  // 假家目錄：幾個一般項目＋第一個 Gemini 帳號的 .gemini（不能被連進新帳號）
  for (const d of [path.join(home, 'Downloads'), path.join(home, 'Library'), path.join(gemMain, 'antigravity-cli', 'brain'), codexMain, path.join(box, 'bin')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, '.zshrc'), '# 假的\n');
  fs.writeFileSync(path.join(gemMain, 'oauth_creds.json'), '{}'); // 第一個 Gemini 已登入
  // 假執行檔：用 node 的別名跑，ps 上看得出是哪一家（fakecodex／fakeagy），才不會跟測試的 claude（也是 node）混在一起
  const node = fs.realpathSync(process.execPath);
  for (const k of ['codex', 'agy']) {
    fs.symlinkSync(node, path.join(box, 'bin', 'fake' + k));
    fs.writeFileSync(path.join(box, 'bin', k + 'cmd'), `#!/bin/sh\nexec ${JSON.stringify(path.join(box, 'bin', 'fake' + k))} ${JSON.stringify(path.join(FAKE, 'multi-cli.mjs'))} ${k} "$@"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(codexMain,'config.toml'),'[tui]\ntheme = "dali"\n[projects."/work"]\ntrust_level = "trusted"\n[secrets]\nkey="private"');
  fs.writeFileSync(path.join(codexMain,'AGENTS.md'),'rules');
  fs.writeFileSync(path.join(gemMain,'GEMINI.md'),'rules');
  fs.writeFileSync(path.join(gemMain,'antigravity-cli/settings.json'),JSON.stringify({colorScheme:'solarized light',trustedWorkspaces:['/work'],permissions:{allow:['private']}}));
  fs.mkdirSync(path.join(home,process.platform==='darwin'?'Library/Application Support/Google/Chrome':'.config/google-chrome','Default/Extensions/mmlmfjhmonkocbjadbfplnigmagldckm'),{recursive:true});
  fs.writeFileSync(path.join(box,'bin/npx'),`#!${node}
require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 if(!id)return;
 const result = id===1 ? {protocolVersion:'2025-06-18'} :
   method==='tools/call' && params.name==='browser_tabs' && params.arguments.action==='list' && !process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN && !require('fs').existsSync(__dirname+'/deny') ? {content:[{text:'### Open tabs'}]} : {isError:true};
 console.log(JSON.stringify({id,result}));
});`,{mode:0o755});
  I = await startInstance({
    config: ({ dirs }) => ({
      accountsDir: accts, browser:{shared:{enabled:true,token:'private'}},
      codex: { enabled: true, id: 'X', label: 'Codex', command: path.join(box, 'bin', 'codexcmd'), home: codexMain, processNames: ['fakecodex'] },
      gemini: { enabled: true, id: 'G', label: 'Gemini', command: path.join(box, 'bin', 'agycmd'), agyCommand: path.join(box, 'bin', 'agycmd'), processNames: ['fakeagy'],
        brainDir: path.join(gemMain, 'antigravity-cli', 'brain'), loginFile: path.join(gemMain, 'oauth_creds.json'), resumeCwd: dirs.ws, loginCheckSeconds: 1 },
      history: { accountIds: ['T'] },
    }),
    env: { PATH:path.join(box,"bin")+":"+process.env.PATH, HOME: home, FAKE_MULTI_LOG: log },
  });
});
after(async () => {
  await I?.stop();
  if (box) fs.rmSync(box, { recursive: true, force: true });
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('a. 加帳號那區列得出三家（Claude／Codex／Gemini）', async () => {
  const r = (await I.get('/api/clis')).json;
  assert.deepEqual(r.add.kinds.map(k => k.kind), ['claude', 'codex', 'gemini']);
});

test('b. 加 Codex 第二帳號：config 多一筆、先備份、資料夾建好、/api/clis 列出來、登入看自己的 auth.json', async () => {
  const r = await I.post('/api/clis/add', { kind: 'codex', label: 'Codex二' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.id, 'codex2');
  const dir = path.join(accts, 'codex2');
  assert.ok(fs.statSync(dir).isDirectory(), '帳號資料夾要建好');
  const cfg = JSON.parse(fs.readFileSync(I.files.config, 'utf8'));
  assert.equal(cfg.codex.accounts,undefined);
  assert.deepEqual(cfg.setupAccounts, [{ kind:"codex", id: 'codex2', label: 'Codex二', home: dir }]);
  assert.equal(cfg.codex.id, 'X', '原本那個 Codex 的 id 不變');
  assert.equal(cfg.codex.home, codexMain, '原本那個 Codex 的資料位置不變');
  assert.ok(fs.existsSync(I.files.config + '.bak-加帳號前'), '寫設定前要先備份');
  let list = (await I.get('/api/clis')).json.list;
  assert.equal(list.find(x => x.id === 'codex2')?.loggedIn, false, '新帳號還沒登入');
  assert.equal(list.find(x => x.id === 'X')?.loggedIn, false, '原本那個也還沒登入');
  assert.equal(list.find(x => x.id === 'codex2')?.phoneOK, true, '新帳號用 --device-auth，手機也能登');
  // 網頁按「登入」：跑 codex login --device-auth，帶自己的 CODEX_HOME
  const lg = await I.post('/api/clilogin', { id: 'codex2' });
  assert.equal(lg.status, 200, lg.text);
  await waitFor(() => fs.existsSync(path.join(dir, 'auth.json')), { what: '假 codex login 寫好 auth.json' });
  const ev = logs().find(x => x.kind === 'codex' && x.ev === 'login');
  assert.deepEqual(ev.argv, ['login', '--device-auth']);
  assert.equal(ev.codexHome, dir, '登入帶的是新帳號自己的 CODEX_HOME');
  await waitFor(async()=> (await I.get('/api/clilogin/screen?name='+lg.json.name)).json.phase==='done',{interval:800,timeout:18000,what:'試開對話及 Chrome'});
  await I.post('/api/clilogin/end', { name: lg.json.name });
  list = (await I.get('/api/clis')).json.list;
  assert.equal(list.find(x => x.id === 'codex2').loggedIn, true, '新帳號登入了');
  assert.equal(list.find(x => x.id === 'X').loggedIn, false, '原本那個不受影響（看自己的 auth.json）');
  assert.ok(!fs.existsSync(path.join(codexMain, 'auth.json')));
  const toml=fs.readFileSync(path.join(dir,'config.toml'),'utf8');
  assert.match(toml,/dali/); assert.match(toml,/trusted/); assert.match(toml,/default_tools_approval_mode = "prompt"/);
  assert.doesNotMatch(toml,/private/); assert.ok(isLink(path.join(dir,'AGENTS.md')));
  const caps = (await I.get('/api/caps')).json;
  assert.ok(caps.accounts.some(a => a.id === 'codex2' && a.provider === 'codex' && a.canLaunch), '換家／開新對話選得到它');
});

test('c. 加 Gemini 第二帳號：家目錄項目連過去（.gemini 除外）、登入只寫自己資料夾、不碰鑰匙圈', async () => {
  const r = await I.post('/api/clis/add', { kind: 'gemini', label: 'Gemini二' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.id, 'gemini2');
  const dir = path.join(accts, 'gemini2');
  for (const n of ['Downloads', 'Library', '.zshrc']) assert.ok(isLink(path.join(dir, n)) && fs.realpathSync(path.join(dir, n)) === fs.realpathSync(path.join(home, n)), n + ' 要連到真家目錄');
  assert.ok(!fs.existsSync(path.join(dir, '.gemini')) || !isLink(path.join(dir, '.gemini')), '.gemini 不能連到第一個帳號的');
  assert.ok(isLink(path.join(dir,'.gemini/GEMINI.md')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'.gemini/antigravity-cli/settings.json'))),{colorScheme:'solarized light',trustedWorkspaces:['/work']});
  assert.ok(!fs.existsSync(path.join(dir,'.gemini/oauth_creds.json')));
  const cfg = JSON.parse(fs.readFileSync(I.files.config, 'utf8'));
  assert.equal(cfg.gemini.accounts,undefined);
  assert.deepEqual(cfg.setupAccounts, [{ kind:"gemini", id: 'gemini2', label: 'Gemini二', home: dir }]);
  assert.equal(cfg.gemini.id, 'G');
  // 還沒登入：agy usage 說 Please sign in
  await waitFor(async () => (await I.get('/api/clis')).json.list.find(x => x.id === 'gemini2')?.loggedIn === false && logs().some(x => x.ev === 'usage' && x.home === dir), { what: '新 Gemini 帳號看起來還沒登入' });
  assert.equal((await I.get('/api/clis')).json.list.find(x => x.id === 'G').loggedIn, true, '原本那個 Gemini 照樣已登入');
  const u = logs().find(x => x.ev === 'usage' && x.home === dir);
  assert.equal(u.fileToken, '1', '看用量也要帶「權杖存檔案」');
  // 真家目錄後來新加的項目：開對話／登入前補連
  fs.mkdirSync(path.join(home, 'NewFolder'));
  const lg = await I.post('/api/clilogin', { id: 'gemini2' });
  assert.equal(lg.status, 200, lg.text);
  await waitFor(() => fs.existsSync(path.join(dir, '.gemini', 'fake-token')), { what: '假 agy login 把權杖寫進帳號自己的資料夾' });
  assert.ok(isLink(path.join(dir, 'NewFolder')), '新加的項目也連過去');
  const ev = logs().find(x => x.kind === 'agy' && x.ev === 'login');
  assert.equal(ev.home, dir, 'agy login 的 HOME 是帳號資料夾');
  assert.equal(ev.fileToken, '1', 'agy login 帶 AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1');
  assert.ok(!fs.existsSync(path.join(dir, '.gemini', 'KEYCHAIN-HIT')), '不能走鑰匙圈（會蓋掉第一個帳號）');
  assert.ok(!fs.existsSync(path.join(gemMain, 'fake-token')) && !fs.existsSync(path.join(gemMain, 'KEYCHAIN-HIT')), '第一個帳號的 .gemini 沒被動到');
  await waitFor(async()=> (await I.get('/api/clilogin/screen?name='+lg.json.name)).json.phase==='done',{interval:800,timeout:18000,what:'試開對話及 Chrome'});
  await I.post('/api/clilogin/end', { name: lg.json.name });
  await waitFor(async () => (await I.get('/api/clis')).json.list.find(x => x.id === 'gemini2')?.loggedIn === true, { what: '新 Gemini 帳號登入了' });
});

test('d. 舊對話清單分得出帳號；續開帶對的 CODEX_HOME／HOME；正在跑的也分得出', async () => {
  rollout(codexMain, C1, '第一個帳號的 Codex 對話');
  rollout(path.join(accts, 'codex2'), C2, '第二個帳號的 Codex 對話', { rate: [12, 34] });
  brain(path.join(gemMain, 'antigravity-cli', 'brain'), G1, '第一個帳號的 Gemini 對話');
  brain(path.join(accts, 'gemini2', '.gemini', 'antigravity-cli', 'brain'), G2, '第二個帳號的 Gemini 對話');
  await I.post('/api/clis/add', { kind: 'codex', label: '清快取用' }).catch(() => {}); // 加帳號會清舊對話快取；這筆是第三個 Codex 帳號
  const old = (await I.get('/api/old')).json.list;
  const row = k => old.find(x => x.key === k);
  assert.equal(row('X:' + C1)?.acct, 'X', '第一個 Codex 的代號前綴照舊是 X：' + JSON.stringify(old.map(x => x.key)));
  assert.equal(row('codex2:' + C2)?.acct, 'codex2');
  assert.deepEqual(row('codex2:' + C2).resumeAccounts, ['codex2']);
  assert.equal(row('G:' + G1)?.acct, 'G');
  assert.equal(row('gemini2:' + G2)?.acct, 'gemini2');
  assert.ok(!row('X:' + C2) && !row('G:' + G2), '第二個帳號的對話不能掛到第一個帳號名下');
  // 看內容（只讀）
  const m = (await I.get('/api/msgs?key=' + encodeURIComponent('codex2:' + C2))).json;
  assert.equal(m.items[0].t, '第二個帳號的 Codex 對話');
  const gm = (await I.get('/api/msgs?key=' + encodeURIComponent('gemini2:' + G2))).json;
  assert.equal(gm.items[0].t, '第二個帳號的 Gemini 對話');
  // 續開
  for (const k of ['X:' + C1, 'codex2:' + C2, 'gemini2:' + G2]) { const r = await I.post('/api/resume', { key: k }); assert.equal(r.status, 200, k + ' ' + r.text); }
  const st = await waitFor(() => { const s = logs().filter(x => x.ev === 'start' && x.argv.length); return s.length >= 3 && s; }, { what: '三個續開的都開起來' });
  const c2 = st.find(x => x.kind === 'codex' && x.argv.includes(C2)), c1 = st.find(x => x.kind === 'codex' && x.argv.includes(C1)), g2 = st.find(x => x.kind === 'agy');
  assert.deepEqual(c2.argv, ['resume', C2]); assert.equal(c2.codexHome, path.join(accts, 'codex2'), '第二個 Codex 帶自己的 CODEX_HOME');
  assert.equal(c1.codexHome, codexMain, '第一個 Codex 帶原本的 CODEX_HOME');
  assert.deepEqual(g2.argv, ['--conversation=' + G2]); assert.equal(g2.home, path.join(accts, 'gemini2')); assert.equal(g2.fileToken, '1');
  // 正在跑的：清單上各掛在自己的帳號（看程序的 CODEX_HOME／HOME 判斷）
  const live = await waitFor(async () => {
    const l = (await I.get('/api/list')).json.list || [];
    return ['X:' + C1, 'codex2:' + C2, 'gemini2:' + G2].every(k => l.some(x => x.key === k)) && l;
  }, { timeout: 15000, what: '三個正在跑的對話都出現在清單、各掛自己的帳號' });
  assert.equal(live.find(x => x.key === 'codex2:' + C2).acct, 'codex2');
  assert.equal(live.find(x => x.key === 'codex2:' + C2).acctLabel, 'Codex二');
  assert.equal(live.find(x => x.key === 'gemini2:' + G2).acct, 'gemini2');
  // 打字送得進對的那個
  const d = await I.post('/api/send', { key: 'codex2:' + C2, text: '第二帳號打字' });
  assert.equal(d.status, 200, d.text);
  const line = await waitFor(() => logs().find(x => x.ev === 'line' && x.text === '第二帳號打字'), { what: '字送進第二個 Codex' });
  assert.equal(line.codexHome, path.join(accts, 'codex2'));
});

test('e. 用量：新帳號自己算（Codex 讀自己的紀錄、Gemini 跑 agy usage）', async () => {
  const u = await waitFor(async () => { const x = (await I.get('/api/usage')).json.usage || []; return x.some(r => r.name === 'Codex二') && x.some(r => r.name === 'Gemini二') && x; }, { timeout: 70000, interval: 2000, what: '用量列出新帳號' });
  const c = u.find(r => r.name === 'Codex二'), g = u.find(r => r.name === 'Gemini二');
  assert.equal(c.five, 12); assert.equal(c.week, 34);
  assert.equal(g.week, 39, 'Gemini 剩 61% ＝ 用了 39%');
});

test('拒絕共用 Chrome 不放行，重開可接續。第三帳自己選擇資料設定',async()=>{
  const ref=path.join(accts,'gemini2/.gemini/antigravity-cli');
  fs.writeFileSync(path.join(ref,'telemetry_force_disabled'),'');
  fs.mkdirSync(path.join(ref,'cache'),{recursive:true});
  fs.writeFileSync(path.join(ref,'cache/onboarding.json'),'{"onboardingComplete":true}');
  const id=(await I.post('/api/clis/add',{kind:'gemini',label:'Gemini三'})).json.id;
  assert.equal(id,'gemini3');
  const dest=path.join(accts,id,'.gemini/antigravity-cli');
  assert.ok(!fs.existsSync(path.join(dest,'telemetry_force_disabled')));
  assert.ok(!fs.existsSync(path.join(dest,'cache/onboarding.json')));
  fs.writeFileSync(path.join(box,'bin/deny'),'');
  const {name}=(await I.post('/api/clilogin',{id})).json;
  await waitFor(async()=> (await I.get('/api/clilogin/screen?name='+name)).json.phase==='error',{timeout:12000});
  await I.reboot();
  assert.ok(!(await I.get('/api/caps')).json.accounts.some(x=>x.id===id));
  assert.ok((await I.get('/api/clis')).json.list.some(x=>x.id===id && x.setup));
});

test('新對話遇到條款、配色及登入時立刻顯示，沒有操作不送第一句',async()=>{
  const prompts=['Choose a color scheme','Terms of Service – Collect interaction data','Sign in with Google'];
  for(const [i,prompt] of prompts.entries()){
    fs.writeFileSync(path.join(accts,'gemini2/.gemini/fake-screen'),prompt);
    const text='勿提前送出'+i;
    const result=await I.post('/api/new',{acct:'gemini2',text});
    const name=result.json.name;
    assert.ok(name,result.text);
    await waitFor(async()=> (await I.get('/api/list')).json.pending.some(x=>x.name===name && x.ask && x.setup),{interval:500,timeout:8500,what:prompt});
    const screen=(await I.get('/api/pend/screen?name='+name)).json.text;
    assert.ok(screen.includes(prompt));
    assert.ok(!logs().some(x=>x.text===text || x.ev==='unexpected'));
    await I.post('/api/pend/key',{name,k:'kill'});
  }
});
