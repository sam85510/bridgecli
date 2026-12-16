// 用量明細 /api/usage-detail：用假紀錄檔（暫存資料夾）算，對數字。
// Claude：兩個帳號的 projects 連到同一份（只讀一次）、同一則回覆分好幾行寫只算一次、session-owner 之後算給那個帳號、沒寫的算給第一個帳號、
//         份量＝輸入＋輸出＋寫入快取＋讀取快取×0.1、資料夾取工作區下第一層、暫存資料夾算「別的視窗派的」、7 天外的不算（30 天才算）
// Codex：last_token_usage（input 內含 cached）、同一個總數重複只算一次、session_meta 的 cwd 當資料夾、turn_context 的模型
// Gemini：transcript_full.jsonl 的 token、history.jsonl 對資料夾、對不到用第一句分類
// 檔案長大後只讀新加的那段；快取 3 分鐘內同一份
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, FAKE } from './lib/instance.mjs';

let I, cfgB, codexHome, brain;
const UA = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', UB = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const H = 3600e3;
// 時間取整點前後，避免跨小時：回「n 小時前、那小時的第 10 分」
const NOW = Date.now(); // 時間一律從同一刻算，跑到整點也不會差一小時
const at = hoursAgo => { const t = Math.floor(NOW / H) * H - hoursAgo * H + 10 * 60e3; return new Date(Math.min(t, NOW - 1000)).toISOString(); };
const wl = (f, rows) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
const asst = (id, ts, cwd, u, model = 'claude-opus-5-5') => ({ type: 'assistant', timestamp: ts, cwd, entrypoint: 'cli', message: { id, model, usage: u } });
let projFile, wsA, wsB;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({
    config: ({ dirs }) => {
      cfgB = path.join(dirs.tmp, 'claude-b');
      codexHome = path.join(dirs.tmp, 'codex-home');
      brain = path.join(dirs.tmp, 'gem', 'antigravity-cli', 'brain');
      fs.mkdirSync(cfgB, { recursive: true });
      fs.symlinkSync(path.join(dirs.cfg, 'projects'), path.join(cfgB, 'projects')); // 副帳的 projects 連到主帳同一份
      fs.writeFileSync(path.join(dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: UA } }));
      fs.writeFileSync(path.join(cfgB, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: UB } }));
      fs.mkdirSync(path.join(codexHome, 'sessions'), { recursive: true });
      fs.mkdirSync(brain, { recursive: true });
      return {
        claude: { chrome: false, defaultAccountId: 'T', accounts: [
          { id: 'T', label: '甲帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: dirs.cfg },
          { id: 'U', label: '乙帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: cfgB }] },
        codex: { enabled: 'auto', id: 'X', label: 'Codex', command: '/nonexistent/codex', home: codexHome },
        gemini: { enabled: 'auto', id: 'G', label: 'Gemini', command: '/nonexistent/agy', brainDir: brain },
        usage: { sources: [], auto: false, detailCacheSeconds: 2 }, // 快取改 2 秒，才測得到「過期後只讀新加的」
      };
    },
  });
  wsA = path.join(I.dirs.ws, '甲資料夾', 'sub'); wsB = path.join(I.dirs.ws, '乙資料夾');
  // Claude：甲帳開的對話（沒有 owner 行）＋中途換成乙帳
  projFile = path.join(I.dirs.cfg, 'projects', '-ws', '11111111-0000-4000-8000-000000000001.jsonl');
  wl(projFile, [
    { type: 'user', timestamp: at(2), message: { content: 'hi' } },
    asst('m1', at(2), wsA, { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 1000 }), // 260
    asst('m1', at(2), wsA, { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 1000 }), // 同一則第二行：不算
    { type: 'session-owner', accountUuid: UB, sessionId: 'x' },
    asst('m2', at(5), wsB, { input_tokens: 500, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, 'claude-haiku-5-5'), // 500 乙帳
    asst('m3', at(3), '/private/tmp/claude-501/x/scratchpad/job', { input_tokens: 240, output_tokens: 0 }), // 240 乙帳、別的視窗派的
    asst('old', at(24 * 10), wsA, { input_tokens: 9000, output_tokens: 0 }), // 10 天前：7 天不算、30 天算
    asst('syn', at(1), wsA, { input_tokens: 7, output_tokens: 7 }, '<synthetic>'), // 不算
  ]);
  // Codex
  const cf = path.join(codexHome, 'sessions', '2026', '12', '16', 'rollout-x.jsonl');
  const tc = (ts, inp, cached, out, tot) => ({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: tot }, last_token_usage: { input_tokens: inp, cached_input_tokens: cached, output_tokens: out } } } });
  wl(cf, [
    { timestamp: at(4), type: 'session_meta', payload: { cwd: wsB } },
    { timestamp: at(4), type: 'turn_context', payload: { model: 'gpt-test', cwd: wsB } },
    { timestamp: at(4), type: 'event_msg', payload: { type: 'token_count', info: null } },
    tc(at(4), 1000, 800, 100, 1100), // 200 + 100 + 80 = 380
    tc(at(4), 1000, 800, 100, 1100), // 重複：不算
    tc(at(3), 300, 0, 20, 1420), // 320
  ]);
  // Gemini：一段對得到資料夾、一段對不到（第一句是審稿）
  const g = (id, rows) => wl(path.join(brain, id, '.system_generated', 'logs', 'transcript_full.jsonl'), rows);
  g('conv-1', [{ type: 'USER_INPUT', content: '<USER_REQUEST>幫我寫</USER_REQUEST>', created_at: at(6) }, { type: 'PLANNER_RESPONSE', model: 'gem-a', input_tokens: '1000', cache_read_tokens: '500', output_tokens: '50', created_at: at(6) }]); // 500+50+50=600
  g('conv-2', [{ type: 'USER_INPUT', content: '<USER_REQUEST>你是外部審稿人，審這份</USER_REQUEST>', created_at: at(2) }, { type: 'PLANNER_RESPONSE', model: 'gem-b', input_tokens: '200', cache_read_tokens: '0', output_tokens: '200', created_at: at(2) }]); // 400
  fs.writeFileSync(path.join(path.dirname(brain), 'history.jsonl'), JSON.stringify({ display: 'x', conversationId: 'conv-1', workspace: wsA }) + '\n');
});
after(async () => { await I?.stop(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

async function detail(days = 7) {
  for (let i = 0; i < 40; i++) {
    const r = await I.get('/api/usage-detail?days=' + days, { headers: { 'x-local': '1' }, timeout: 30000 });
    assert.equal(r.status, 200);
    if (!r.json.pending) return r.json;
    await new Promise(s => setTimeout(s, 250));
  }
  throw new Error('一直在算');
}
const near = (a, b) => Math.abs(a - b) < 1e-6;
const obj = l => Object.fromEntries(l.map(x => [x.name, Math.round(x.w * 10) / 10]));

test('caps 有 usageDetail', async () => {
  assert.equal((await I.get('/api/caps', { headers: { 'x-local': '1' } })).json.usageDetail, true);
});

test('Claude：去重、分帳號、加權、資料夾、7 天／30 天', async () => {
  const d = await detail(7);
  assert.deepEqual(d.providers.map(p => p.id), ['claude', 'codex', 'gemini']);
  const c = d.providers[0];
  assert.ok(near(c.total, 1000), 'Claude 總量 260+500+240：' + c.total);
  assert.deepEqual(obj(c.accts), { 乙帳: 740, 甲帳: 260 });
  assert.deepEqual(obj(c.models), { 'claude-opus-5-5': 500, 'claude-haiku-5-5': 500 });
  assert.deepEqual(obj(c.folders), { 乙資料夾: 500, 甲資料夾: 260, 別的視窗派的: 240 });
  assert.deepEqual(c.series, ['甲帳', '乙帳']);
  assert.equal(c.days.length, 7);
  assert.ok(near(c.days.reduce((s, x) => s + Object.values(x.v).reduce((a, b) => a + b, 0), 0), 1000), '每天加起來等於總量');
  // 尖峰：5 小時前那小時（500）
  const t = new Date(at(5));
  assert.deepEqual([c.peak.d, c.peak.h], [(t.getDay() + 6) % 7, t.getHours()]);
  assert.ok(near(c.heat.flat().reduce((a, b) => a + b, 0), 1000));
  const d30 = await detail(30);
  assert.ok(near(d30.providers[0].total, 10000), '30 天含 10 天前那則：' + d30.providers[0].total);
  assert.equal(d30.providers[0].days.length, 30);
});

test('Codex：未快取＝input−cached、重複總數不算、資料夾、模型', async () => {
  const x = (await detail(7)).providers.find(p => p.id === 'codex');
  assert.ok(near(x.total, 700), 'Codex 380+320：' + x.total);
  assert.deepEqual(obj(x.folders), { 乙資料夾: 700 });
  assert.deepEqual(obj(x.models), { 'gpt-test': 700 });
  assert.deepEqual(obj(x.accts), { Codex: 700 });
});

test('Gemini：token、history 對資料夾、對不到用第一句分類、有註明', async () => {
  const g = (await detail(7)).providers.find(p => p.id === 'gemini');
  assert.ok(near(g.total, 1000), 'Gemini 600+400：' + g.total);
  assert.deepEqual(obj(g.folders), { 甲資料夾: 600, '別的視窗派的・審稿': 400 });
  assert.deepEqual(obj(g.models), { 'gem-a': 600, 'gem-b': 400 });
  assert.match(g.note, /可能比額度頁算的少/);
});

test('快取期間給同一份；過期後先給舊的、背景重算，檔案長大只讀新加的那段', async () => {
  const a = await detail(7);
  wl(projFile, [asst('m9', at(1), wsA, { input_tokens: 1000, output_tokens: 0 })]);
  const b = await detail(7);
  assert.equal(b.at, a.at, '快取期間給同一份');
  await new Promise(s => setTimeout(s, 2200));
  const c = await detail(7);
  assert.equal(c.at, a.at, '過期第一次先給舊的');
  let d;
  for (let i = 0; i < 40; i++) { d = await detail(7); if (d.at !== a.at) break; await new Promise(s => setTimeout(s, 100)); }
  assert.ok(near(d.providers[0].total, 2000), '重算後多了新加的 1000：' + d.providers[0].total);
  assert.deepEqual(obj(d.providers[0].accts), { 乙帳: 1740, 甲帳: 260 }, '新加的接在 owner 行之後，還是算乙帳');
});
