// Codex 兩個問題
// a. Codex 有新版時一開就跳全螢幕更新提示，開新對話帶的第一句送不出去 → 伺服器看到就按 Esc 跳過、照常送；手機打字遇到也一樣；絕不選 Update
// b. Codex 額度用完只寫在存檔的 task_complete.error、終端機印「■ …」，聊天畫面看不到 → 放進對話、標 err（網頁紅字），清單那列也看得出來
// 用假 Codex（fake/codex-update.mjs），不連任何 AI。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, sleep, waitFor, FAKE } from './lib/instance.mjs';

let I, log, ctrl, codexHome;
const evs = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const lines = () => evs().filter(x => x.ev === 'line').map(x => x.text);
const ROLL_ID = '01a2794b-8710-7f43-8038-bd08eba65aa7';
const LIMIT = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 19th, 2026 9:14 PM.';

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  fs.chmodSync(path.join(FAKE, 'codex-update.mjs'), 0o755);
  I = await startInstance({
    config: ({ dirs }) => ({ codex: { enabled: true, id: 'X', command: path.join(FAKE, 'codex-update.mjs'), home: path.join(dirs.tmp, 'codex-home'), processNames: ['node'] } }),
    env: ({ dirs }) => ({ FAKE_CODEX_RECEIPTS: '1', FAKE_CODEX_LOG: path.join(dirs.tmp, 'codex-log.jsonl'), FAKE_CODEX_CTRL: path.join(dirs.tmp, 'codex-ctrl.txt') }),
  });
  log = path.join(I.dirs.tmp, 'codex-log.jsonl'); ctrl = path.join(I.dirs.tmp, 'codex-ctrl.txt');
  codexHome = path.join(I.dirs.tmp, 'codex-home');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'auth.json'), '{}');
  fs.writeFileSync(ctrl, '');
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

let key;
test('a. 開新對話遇到 Codex 更新提示：按 Esc 跳過、第一句照常送出，不選 Update', async () => {
  // 固定在開啟中直到第二句排入，避免慢速查詢讓測試錯過這個狀態。
  fs.writeFileSync(ctrl, 'starting');
  const r = await I.post('/api/new', { acct: 'X', text: '第一句：只回收到' });
  assert.equal(r.status, 200, r.text);
  // 還在開（第一句還沒送）時手機就打字：要排隊、第一句送完才送，兩句不能黏在一起
  const row = await waitFor(async () => (await I.get('/api/list')).json?.list?.find(x => x.kind === 'codex' && x.canType), { timeout: 10000, what: 'Codex 對話出現在清單' });
  key = row.key;
  assert.ok(!lines().length, '這時第一句還沒送');
  const early = await I.post('/api/send', { key, text: '搶先打的字' });
  assert.equal(early.status, 200, early.text);
  fs.writeFileSync(ctrl, 'ready');
  assert.ok(early.json.queued, '開啟中打的字要排隊：' + early.text);
  await waitFor(() => lines().includes('搶先打的字'), { timeout: 25000, what: '假 Codex 收到搶先打的字' });
  const e = evs();
  assert.ok(e.some(x => x.ev === 'esc'), '要按過 Esc 跳過更新提示');
  assert.ok(!e.some(x => x.ev === 'update'), '不准選 Update：' + JSON.stringify(e));
  assert.ok(!e.some(x => x.ev === 'pasted-into-update'), '字不能貼進更新提示');
  assert.deepEqual(lines(), ['第一句：只回收到', '搶先打的字'], '第一句先送、各送一次、不黏在一起');
});

test('a. 手機打字時又跳更新提示：先按 Esc 再送，不選 Update', async () => {
  assert.ok(key, '上一項要先開好');
  fs.writeFileSync(ctrl, 'update');
  await waitFor(() => /Update now/.test(I.tmux('capture-pane', '-p', '-t', lastSess())), { timeout: 5000, what: '假 Codex 再跳更新提示' });
  await sleep(400);
  const r = await I.post('/api/send', { key, text: '第二句' });
  assert.equal(r.status, 200, r.text);
  await waitFor(() => lines().includes('第二句'), { timeout: 15000, what: '假 Codex 收到第二句' });
  const e = evs();
  assert.equal(e.filter(x => x.ev === 'esc').length, 2, '第二次更新提示也按 Esc');
  assert.deepEqual(lines().slice(-1), ['第二句']);
  assert.ok(!e.some(x => x.ev === 'update' || x.ev === 'pasted-into-update'), JSON.stringify(e));
  assert.ok(!e.some(x => x.ev === 'esc-in-chat'), '已經在輸入框時不能亂按 Esc（會打斷 Codex）');
});

test('b. 畫面上的「■ 額度用完」：清單那列和聊天畫面看得到，標 err', async () => {
  fs.writeFileSync(ctrl, 'limit');
  const r = await I.post('/api/send', { key, text: '第三句' });
  assert.equal(r.status, 200, r.text);
  await waitFor(() => lines().includes('第三句'), { timeout: 15000, what: '假 Codex 收到第三句' });
  const row = await waitFor(async () => (await I.get('/api/list')).json?.list?.find(x => x.key === key && x.err), { timeout: 10000, what: '清單那列標出錯' });
  assert.equal(row.err, 'quota');
  assert.match(row.last, /^⚠ Codex 額度用完了/);
  const m = (await I.get('/api/msgs?key=' + encodeURIComponent(key))).json;
  const last = m.items[m.items.length - 1];
  assert.equal(last.err, 'quota', JSON.stringify(m.items));
  assert.match(last.t, /額度用完了.*Dec 19th, 2026 9:14 PM/);
});

test('b. 存檔裡 task_complete 的 error：/api/msgs 有一則 err、舊對話清單 last 也看得到', async () => {
  const day = path.join(codexHome, 'sessions', '2026', '12', '15');
  fs.mkdirSync(day, { recursive: true });
  const cwd = I.dirs.ws;
  const L = [
    { timestamp: '2026-12-15T10:42:02.000Z', type: 'session_meta', payload: { id: ROLL_ID, timestamp: '2026-12-15T10:42:02.000Z', cwd, originator: 'codex-tui' } },
    { timestamp: '2026-12-15T10:42:03.000Z', type: 'event_msg', payload: { type: 'task_started' } },
    { timestamp: '2026-12-15T10:42:03.500Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: '只回兩個字：收到' }] } } },
    { timestamp: '2026-12-15T10:42:05.718Z', type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: { limit_id: 'premium' } } },
    { timestamp: '2026-12-15T10:42:05.723Z', type: 'event_msg', payload: { type: 'task_complete', last_agent_message: null, error: { message: LIMIT, codex_error_info: 'usage_limit_exceeded' } } },
  ];
  fs.writeFileSync(path.join(day, `rollout-2026-12-15T18-42-02-${ROLL_ID}.jsonl`), L.map(x => JSON.stringify(x)).join('\n') + '\n');
  const m = await I.get('/api/msgs?key=' + encodeURIComponent('X:' + ROLL_ID));
  assert.equal(m.status, 200, m.text);
  const items = m.json.items;
  assert.equal(items.length, 2, JSON.stringify(items));
  assert.equal(items[0].r, 'me');
  assert.equal(items[1].r, 'ai'); assert.equal(items[1].err, 'quota');
  assert.equal(items[1].t, '⚠ Codex 額度用完了，這句沒有回應。要等到 Dec 19th, 2026 9:14 PM 才能再用。');
  const old = (await I.get('/api/old')).json;
  const row = old.list.find(x => x.key === 'X:' + ROLL_ID);
  assert.ok(row, '舊對話清單要有這段：' + JSON.stringify(old));
  assert.equal(row.err, 'quota'); assert.match(row.last, /額度用完了/);
});

test('b. 其他錯誤（模型不支援）也顯示，標 error；同一句不重複', async () => {
  const id = '01a2794b-0000-7000-8000-000000000001';
  const day = path.join(codexHome, 'sessions', '2026', '12', '15');
  const msg = "The 'gpt-x' model is not supported when using Codex with a ChatGPT account.";
  const L = [
    { timestamp: '2026-12-15T10:00:00.000Z', type: 'session_meta', payload: { id, timestamp: '2026-12-15T10:00:00.000Z', cwd: I.dirs.ws, originator: 'codex-tui' } },
    { timestamp: '2026-12-15T10:00:01.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: '嗨' }] } } },
    { timestamp: '2026-12-15T10:00:02.000Z', type: 'event_msg', payload: { type: 'error', message: msg } },
    { timestamp: '2026-12-15T10:00:02.100Z', type: 'event_msg', payload: { type: 'task_complete', error: { message: msg } } },
  ];
  fs.writeFileSync(path.join(day, `rollout-2026-12-15T18-00-00-${id}.jsonl`), L.map(x => JSON.stringify(x)).join('\n') + '\n');
  const items = (await I.get('/api/msgs?key=' + encodeURIComponent('X:' + id))).json.items;
  assert.equal(items.length, 2, JSON.stringify(items));
  assert.equal(items[1].err, 'error');
  assert.equal(items[1].t, '⚠ Codex 出錯：' + msg);
});

function lastSess() {
  return I.tmux('list-panes', '-a', '-F', '#{session_name}').trim().split('\n').filter(n => n.startsWith('bridgecli-X-')).pop() || '';
}

test('更新選單在貼字後才出現，跳過後保留原文，第一次 Enter 被忽略也只送一次',async()=>{
  fs.writeFileSync(ctrl,'late');
  const text='測試 Update available 0.177.3→0.179.0 / 1.Update now 2.Skip';
  const r=await I.post('/api/new',{acct:'X',text});
  assert.equal(r.status,200,r.text);
  await waitFor(async()=> (await I.get('/api/list')).json.pending.some(x=>x.name===r.json.name && x.state==='好了'),{timeout:25000,what:'確認已送出'});
  assert.equal(lines().filter(x=>x===text).length,1);
  assert.equal(evs().filter(x=>x.ev==='ignored').length,1);
  assert.ok(!evs().some(x=>['update','esc-in-chat','pasted-into-update'].includes(x.ev)));
});

test('新視窗已回到空白輸入框，收到本次 UserMessage 才顯示好了',async()=>{
  fs.writeFileSync(ctrl,'hold-receipt');
  const text='驗證收件只一次';
  const r=await I.post('/api/new',{acct:'X',text});
  assert.equal(r.status,200);
  const pending=async()=> (await I.get('/api/list')).json.pending.find(x=>x.name===r.json.name);
  await waitFor(()=>lines().includes(text),{timeout:16000,what:'貼字及 Enter'});
  await sleep(1200);
  const p=await pending();
  assert.equal(p.first,true);
  assert.ok(!p.ask);
  assert.match(p.state,/確認 Codex/);
  fs.writeFileSync(ctrl,'receipt');
  const done=await waitFor(async()=>{const x=await pending();return x?.state==='好了' && x;},{timeout:15000,what:'相符收件'});
  assert.ok(done.key.startsWith('X:') && !done.key.includes(':new-'));
  assert.equal(lines().filter(x=>x===text).length,1);
});

const pidOf = name => Number(I.tmux('display-message', '-p', '-t', name, '#{pane_pid}').trim());
test('兩個 Codex 同時開在同一個資料夾：各自的列對到各自的視窗，字不會送錯', async () => {
  fs.writeFileSync(ctrl, 'slow-file'); // 兩個都開了，對話檔才陸續出現：只看時間會配反
  const names = [];
  for (const text of ['甲視窗的第一句', '乙視窗的第一句']) {
    const r = await I.post('/api/new', { acct: 'X', text });
    assert.equal(r.status, 200, r.text);
    names.push(r.json.name);
    await waitFor(() => evs().some(x => x.ev === 'start' && x.pid === pidOf(r.json.name)), { timeout: 10000, what: '假 Codex 啟動' });
    await sleep(1100); // ps 的開始時間只到秒
  }
  const jobs = await waitFor(async () => {
    const p = (await I.get('/api/list')).json.pending.filter(x => names.includes(x.name) && x.state === '好了' && x.key && !x.key.includes(':new-'));
    return p.length === 2 && p;
  }, { timeout: 40000, what: '兩個都確認收件' });
  const key = n => jobs.find(x => x.name === n).key;
  assert.notEqual(key(names[0]), key(names[1]));
  for (const [n, t] of [[names[0], '給甲的話'], [names[1], '給乙的話']]) {
    const r = await I.post('/api/send', { key: key(n), text: t });
    assert.equal(r.status, 200, r.text);
    const got = await waitFor(() => evs().find(x => x.ev === 'line' && x.text === t), { timeout: 15000, what: t });
    assert.equal(got.pid, pidOf(n), t + '：要進對的視窗');
  }
});

test('對不到收件紀錄：請人核對、擋住後面的話、不自己重送；人在終端機接手後才放行', async () => {
  fs.writeFileSync(ctrl, 'hold-receipt');
  const text = '一直沒有收件紀錄的第一句';
  const r = await I.post('/api/new', { acct: 'X', text });
  assert.equal(r.status, 200, r.text);
  const pend = async () => (await I.get('/api/list')).json.pending.find(x => x.name === r.json.name);
  const p = await waitFor(async () => { const x = await pend(); return x?.review && x; }, { timeout: 90000, what: '標成待核對' });
  assert.match(p.state, /還沒收到 Codex 的收件紀錄/);
  assert.equal(lines().filter(x => x === text).length, 1, '不能自己重送');
  const key = (await I.get('/api/list')).json.list.find(x => x.startKey?.startsWith('X:new-' + pidOf(r.json.name) + '-'))?.key;
  assert.ok(key, '找得到這個視窗的那一列');
  const q = await I.post('/api/send', { key, text: '後面排隊的話' });
  assert.ok(q.json.queued, '還沒核對前要排隊：' + q.text);
  await sleep(3500);
  assert.ok(!lines().includes('後面排隊的話'));
  fs.writeFileSync(ctrl, '');
  I.tmux('send-keys', '-t', r.json.name, '-l', '人在終端機自己打的'); I.tmux('send-keys', '-t', r.json.name, 'Enter');
  await waitFor(() => lines().includes('後面排隊的話'), { timeout: 25000, what: '接手後排隊的話送出' });
  assert.equal(lines().filter(x => x === '後面排隊的話').length, 1);
});

test('對話換成正式編號後，手機才用舊編號重送：放進現在這個對話、只送一次，看得到有沒有收到', async () => {
  fs.writeFileSync(ctrl, 'slow-file'); // 對話檔晚 3 秒才出現：清單先用暫時編號
  const r = await I.post('/api/new', { acct: 'X', text: '換編號的第一句' });
  assert.equal(r.status, 200, r.text);
  const list = async () => (await I.get('/api/list')).json.list;
  const old = (await waitFor(async () => (await list()).find(x => x.key.startsWith('X:new-' + pidOf(r.json.name) + '-')), { timeout: 8000, every: 100, what: '先看到暫時編號' })).key;
  const now = await waitFor(async () => (await list()).find(x => x.startKey === old && x.key !== old), { timeout: 15000, what: '換成正式編號' });
  fs.writeFileSync(ctrl, '');
  await waitFor(() => lines().includes('換編號的第一句'), { timeout: 25000, what: '第一句送出' });
  const body = { key: old, text: '換編號後才重送', clientId: 'c'.repeat(32) };
  assert.equal((await I.post('/api/send', body)).json.queued, body.clientId);
  assert.equal((await I.post('/api/send', body)).json.duplicate, true);
  await waitFor(() => lines().includes(body.text), { timeout: 25000, what: '送進去' });
  await waitFor(async () => (await I.get('/api/msgs?key=' + encodeURIComponent(now.key))).json.qdone.some(x => x.id === body.clientId), { timeout: 5000, what: '新編號看得到結果' });
  assert.equal((await I.post('/api/send', body)).json.duplicate, true);
  assert.equal(lines().filter(x => x === body.text).length, 1);
});
