// 檢查：從主視窗交接（12/13）
// 內建做法（設定沒寫 launchArgv）：
// 1. bridgecli-handoff new 寫的單，/api/tickets 列得到（題目、主視窗名字）
// 2. /api/ticket 開出新對話，第一句交代裡有單子路徑和結論檔路徑；單子標成接手中
// 3. 結論檔寫好 → 伺服器自己跑 bridgecli-handoff send（用假的 claude，不連 AI）→ 狀態寫「Delivered」；同一版只送一次；改了結論再送一次
// 4. 空的結論檔、沒有單子資料的結論檔不送
// 5. 主視窗關了：不叫 claude，結論留在檔案、狀態寫清楚
// 自訂做法（設定有 launchArgv）：
// 6. 照舊用設定的指令開，伺服器不貼交代、不自己送結論
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { startInstance, prodCaps, sleep, waitFor, FAKE, BRIDGE } from './lib/instance.mjs';

const HANDOFF = path.join(BRIDGE, 'bin', 'bridgecli-handoff');
const jsonl = f => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

let B, C;              // B＝內建做法，C＝自訂做法（有 launchArgv）
let dirB, dirC, sendLog, cliLogB, cliLogC, mainSid, mainTranscript;
const saved = {};
const SEND_ENV = ['BRIDGECLI_HANDOFF_CLAUDE', 'FAKE_SEND_LOG', 'FAKE_SEND_TRANSCRIPT', 'FAKE_SEND_MODE'];

// 假 claude 外殼：帶好登記檔位置，newTask 才認得「對話開好了」再貼第一句
function wrapper(dirs, name, log) {
  const sh = path.join(dirs.tmp, name);
  fs.writeFileSync(sh, `#!/bin/sh\nFAKE_CLI_LOG='${log}' FAKE_SESSION_DIR='${path.join(dirs.cfg, 'sessions')}' FAKE_SID=${crypto.randomUUID()} '${process.execPath}' '${path.join(FAKE, 'cli.mjs')}' "$@"\n`, { mode: 0o755 });
  return sh;
}

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  fs.chmodSync(path.join(FAKE, 'claude-send.mjs'), 0o755);
  for (const k of SEND_ENV) saved[k] = process.env[k];
  mainSid = crypto.randomUUID();
  B = await startInstance({ config: ({ dirs }) => {
    dirB = path.join(dirs.tmp, 'handoff');           // 不先建：內建做法伺服器要自己建
    sendLog = path.join(dirs.tmp, 'send-log.jsonl');
    cliLogB = path.join(dirs.tmp, 'cli-log.jsonl');
    // 假的主視窗：登記檔（程序＝這份測試自己，一定活著）＋對話檔
    fs.writeFileSync(path.join(dirs.cfg, 'sessions', 'main.json'), JSON.stringify({ pid: process.pid, sessionId: mainSid, cwd: dirs.ws, name: '主視窗測試', status: 'idle', kind: 'interactive', startedAt: Date.now(), updatedAt: Date.now() }));
    const proj = path.join(dirs.cfg, 'projects', dirs.ws.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(proj, { recursive: true });
    mainTranscript = path.join(proj, mainSid + '.jsonl');
    fs.writeFileSync(mainTranscript, '');
    // 伺服器跑 send 時用假的 claude（環境變數跟著伺服器帶下去）
    Object.assign(process.env, { BRIDGECLI_HANDOFF_CLAUDE: path.join(FAKE, 'claude-send.mjs'), FAKE_SEND_LOG: sendLog, FAKE_SEND_TRANSCRIPT: mainTranscript });
    delete process.env.FAKE_SEND_MODE;
    return {
      claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: wrapper(dirs, 'claude-b', cliLogB), args: [], configDir: dirs.cfg }] },
      handoff: { tickets: { format: 'markdown-sidecar', directory: dirB }, toDesktop: [], fromDesktop: {} },
    };
  } });
  C = await startInstance({ config: ({ dirs }) => {
    dirC = path.join(dirs.tmp, '交接單');
    fs.mkdirSync(dirC, { recursive: true });
    cliLogC = path.join(dirs.tmp, 'cli-log.jsonl');
    return {
      claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: wrapper(dirs, 'claude-c', cliLogC), args: [], configDir: dirs.cfg }] },
      handoff: { tickets: { format: 'markdown-sidecar', directory: dirC, launchArgv: ['{command}', '交接', '{id}'], topicField: '題目', fromField: '主視窗', resultSuffix: '.結論.md', stateSuffix: '.狀態', takenSuffix: '.接手' }, toDesktop: [], fromDesktop: {} },
    };
  } });
});
after(async () => {
  for (const k of SEND_ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  await B?.stop();
  await C?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

// 像主視窗的 /handoff 那樣寫一張單
function newTicket(topic, text, sid = mainSid) {
  const before = new Set(fs.readdirSync(dirB));
  const out = execFileSync(HANDOFF, ['new', topic], { input: text, env: { ...process.env, BRIDGECLI_HANDOFF_DIR: dirB, CLAUDE_CODE_SESSION_ID: sid, CLAUDE_CONFIG_DIR: B.dirs.cfg }, cwd: B.dirs.ws }).toString();
  const name = fs.readdirSync(dirB).find(n => !before.has(n) && n.endsWith('.md'));
  assert.ok(name, '有寫出單子：' + out);
  return { id: name.slice(0, -3), file: path.join(dirB, name) };
}

test('內建做法：寫單 → 列得到 → 接單開對話 → 寫結論自動傳回主視窗', async () => {
  assert.ok(fs.statSync(dirB).isDirectory(), '交接單資料夾伺服器自己建好');
  let r = await B.get('/api/caps');
  assert.deepEqual(r.json.tickets?.accountIds, ['T'], '內建做法：能開的帳號都能接單');

  const t = newTicket('改結尾 討論', '請接著討論第三段結尾怎麼改。\n使用者原話：「短一點」');
  const meta = JSON.parse(read(t.file + '.json'));
  assert.equal(meta.sid, mainSid);
  assert.equal(meta.from, '主視窗測試');
  assert.equal(fs.realpathSync(meta.cwd), B.dirs.ws);

  r = await B.get('/api/tickets');
  assert.equal(r.status, 200, r.text);
  let row = r.json.list.find(x => x.id === t.id);
  assert.ok(row, '清單裡有這張單');
  assert.equal(row.topic, '改結尾 討論');
  assert.equal(row.from, '主視窗測試');
  assert.match(row.head, /第三段結尾/);
  assert.equal(row.done, false);
  assert.equal(row.taken, null);

  // 4. 空的結論檔、沒有單子資料的結論檔：不送
  const empty = newTicket('空結論', '這張的結論檔是空的');
  fs.writeFileSync(empty.file + '.result.md', '');
  fs.writeFileSync(path.join(dirB, '孤兒.md.result.md'), '沒有單子的結論');

  // 2. 接單
  r = await B.post('/api/ticket', { id: '../' + t.id });
  assert.equal(r.status, 400, '單子代號不能帶路徑');
  r = await B.post('/api/ticket', { id: t.id, acct: 'T' });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.name, '有開新對話');
  const line = await waitFor(() => jsonl(cliLogB).find(x => x.ev === 'line' && x.text.includes(t.file)), { timeout: 20000, what: '新對話收到帶單子路徑的交代' });
  assert.ok(line);
  await waitFor(() => jsonl(cliLogB).some(x => x.ev === 'line' && x.text.includes(t.file + '.result.md')), { timeout: 5000, what: '交代裡有結論要寫去哪' });
  assert.deepEqual(jsonl(cliLogB).find(x => x.ev === 'start').argv, [], '內建做法不帶額外參數開');
  row = (await B.get('/api/tickets')).json.list.find(x => x.id === t.id);
  assert.equal(row.taken?.who, '測試帳', '單子標成接手中');

  // 3. 寫結論 → 自動送
  assert.equal(jsonl(sendLog).length, 0, '還沒寫結論前不會送');
  fs.writeFileSync(t.file + '.result.md', '結論：結尾改成一句話。\n使用者原話：「就這樣」');
  await waitFor(() => /^Delivered/.test(read(t.file + '.state')), { timeout: 30000, what: '狀態寫已傳到主視窗' });
  let sends = jsonl(sendLog);
  assert.equal(sends.length, 1, '只叫一次 claude');
  assert.ok(sends[0].argv.includes('-p'));
  assert.equal(sends[0].argv[sends[0].argv.indexOf('--allowedTools') + 1], 'ToolSearch,ListAgents,SendMessage', '只給找視窗、傳訊息的工具');
  assert.match(sends[0].input, /"主視窗測試"/, '照主視窗名字找');
  assert.match(sends[0].input, /結尾改成一句話/);
  assert.ok(sends[0].input.includes(t.file + '.result.md'), '附全文路徑');
  assert.equal(fs.realpathSync(sends[0].configDir), B.dirs.cfg, '用主視窗那個帳號傳');
  assert.match(read(mainTranscript), /結尾改成一句話/, '主視窗對話檔收到');
  assert.ok(Number(read(t.file + '.sent')) > 0, '記下送過的版本');
  row = (await B.get('/api/tickets')).json.list.find(x => x.id === t.id);
  assert.equal(row.done, true);
  assert.match(row.state, /^Delivered/);

  // 同一版不重送
  await sleep(11000);
  assert.equal(jsonl(sendLog).length, 1, '再巡兩輪也不重送');
  assert.equal(read(empty.file + '.state'), '', '空的結論檔不送');
  assert.equal(read(empty.file + '.sent'), '');
  assert.equal(read(path.join(dirB, '孤兒.md.sent')), '', '沒有單子資料的結論檔不送');

  // 改了結論 → 再送一次
  fs.writeFileSync(t.file + '.result.md', '結論第二版：結尾整段刪掉。');
  await waitFor(() => jsonl(sendLog).length === 2, { timeout: 30000, what: '改過的結論再送一次' });
  assert.match(jsonl(sendLog)[1].input, /結尾整段刪掉/);
});

test('內建做法：主視窗關了 → 不叫 claude，結論留在檔案', async () => {
  const n = jsonl(sendLog).length;
  const t = newTicket('主視窗已關', '這張的主視窗不在了', crypto.randomUUID());
  assert.equal(JSON.parse(read(t.file + '.json')).from, '');
  fs.writeFileSync(t.file + '.result.md', '結論：沒人收');
  await waitFor(() => /Main window is closed/.test(read(t.file + '.state')), { timeout: 30000, what: '狀態寫主視窗關了' });
  assert.ok(read(t.file + '.state').includes(t.file + '.result.md'), '狀態裡講結論留在哪');
  assert.equal(jsonl(sendLog).length, n, '沒有叫 claude');
  assert.equal(read(t.file + '.result.md'), '結論：沒人收');
});

test('bridgecli-handoff send：找不到主視窗、空結論、沒帶對話代號', () => {
  const t = newTicket('找不到', '主視窗改名了');
  fs.writeFileSync(t.file + '.result.md', '結論：傳不到');
  const env = { ...process.env, BRIDGECLI_HANDOFF_DIR: dirB, FAKE_SEND_MODE: 'no' };
  const out = execFileSync(HANDOFF, ['send', t.file], { env }).toString();
  assert.match(out, /was not found; conclusion kept in/);
  assert.match(read(t.file + '.state'), /was not found/);
  fs.writeFileSync(t.file + '.sent', '9999999999999'); // 伺服器不要再送這張
  const e = newTicket('空的', '結論是空的');
  fs.writeFileSync(e.file + '.result.md', '  \n');
  assert.throws(() => execFileSync(HANDOFF, ['send', e.file], { env, stdio: 'pipe' }), /Conclusion is empty/);
  const noSid = { ...process.env, BRIDGECLI_HANDOFF_DIR: dirB };
  delete noSid.CLAUDE_CODE_SESSION_ID;
  assert.throws(() => execFileSync(HANDOFF, ['new', 'x'], { env: noSid, input: 'x', stdio: 'pipe' }), /CLAUDE_CODE_SESSION_ID/);
});

test('自訂做法（有 launchArgv）：照舊用設定的指令開，不貼交代、不自己送結論', async () => {
  const id = '1213-測試單', file = path.join(dirC, id + '.md');
  fs.writeFileSync(file, '舊流程的單子');
  fs.writeFileSync(file + '.json', JSON.stringify({ 題目: '舊流程', 主視窗: '主視窗甲', sid: mainSid, configDir: B.dirs.cfg }));
  let r = await C.get('/api/tickets');
  const row = r.json.list.find(x => x.id === id);
  assert.equal(row?.topic, '舊流程');
  assert.equal(row.from, '主視窗甲');
  const n = jsonl(sendLog).length;
  r = await C.post('/api/ticket', { id, acct: 'T' });
  assert.equal(r.status, 200, r.text);
  const start = await waitFor(() => jsonl(cliLogC).find(x => x.ev === 'start'), { timeout: 15000, what: '用設定的指令開起來' });
  assert.deepEqual(start.argv, ['交接', id], '參數照 launchArgv');
  assert.ok(fs.existsSync(file + '.接手'), '接手記號照設定的檔名');
  fs.writeFileSync(file + '.結論.md', '舊流程的結論');
  fs.writeFileSync(file + '.result.md', '就算有這個檔也不送');
  await sleep(12000); // 巡兩輪以上
  assert.equal(jsonl(cliLogC).filter(x => x.ev === 'line').length, 0, '伺服器不貼交代（由設定的指令自己處理）');
  assert.equal(jsonl(sendLog).length, n, '伺服器不自己送結論');
  for (const s of ['.sent', '.state', '.狀態']) assert.ok(!fs.existsSync(file + s), '不寫 ' + s);
  assert.equal((await C.get('/api/tickets')).json.list.find(x => x.id === id).done, true);
});
