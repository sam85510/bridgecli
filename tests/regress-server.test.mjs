import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { EventEmitter } from 'node:events';

const httpDir = new URL('../lib/http/', import.meta.url);
const server = [readFileSync(new URL('../lib/core/runtime.mjs', import.meta.url), 'utf8') + '\n' +
  readFileSync(new URL('../lib/core/sessions.mjs', import.meta.url), 'utf8') + '\n' +
  readFileSync(new URL('../lib/tasks/usage.mjs', import.meta.url), 'utf8') + '\n' +
  readFileSync(new URL('../server.mjs', import.meta.url), 'utf8'),
  ...readdirSync(httpDir).filter(f=>f.endsWith('.mjs')).map(f=>readFileSync(new URL(f,httpDir),'utf8'))].join('\n');
function section(start, end) {
  const i = server.indexOf(start), j = server.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, start);
  return server.slice(i, j);
}

// 讀檔失敗沒接住會讓整個服務退出，只有用量統計的非 HTTP 逐段讀取例外。
test('所有回應串流都經 pipeSafe，錯誤只關掉當次回應', () => {
  const helper = section('function pipeSafe(', '\n');
  const rest = server.replace(helper, '');
  const usageReader = section('async function udRead(', 'async function udScan(');
  const usageStart = rest.indexOf(usageReader);
  assert.doesNotMatch(rest, /\.pipe\s*\(\s*res\b/);
  const reads = [...rest.matchAll(/\bfs\s*\.\s*createReadStream\s*\(/g)];
  let responses = 0;
  for (const { index } of reads) {
    const before = rest.slice(Math.max(0, index - 100), index);
    if (index >= usageStart && index < usageStart + usageReader.length &&
        /for\s+await\s*\(const chunk of\s*$/.test(before)) continue;
    assert.match(before, /\bpipeSafe\s*\(\s*$/);
    responses++;
  }
  assert.ok(responses > 0);

  const pipeSafe = Function('console', helper + '\nreturn pipeSafe')({ log() {} });
  let destroyed = false, piped = false;
  const res = { destroy() { destroyed = true; } };
  const stream = new EventEmitter();
  stream.pipe = target => {
    assert.equal(target, res);
    piped = true;
    stream.emit('error', new Error('讀取中斷'));
  };
  pipeSafe(stream, res);
  assert.ok(piped && destroyed);
});

function fixture(testMode = false) {
  const clock = { ms: 0 }, runs = [], timers = [];
  const deps = {
    Date: { now: () => clock.ms },
    process: { env: testMode ? { BRIDGE_TEST: '1' } : {} },
    listSessions() {
      return new Promise((resolve, reject) => runs.push({ resolve, reject }));
    },
    setTimeout(fn, ms) { timers.push({ fn, ms, repeat: false }); },
    setInterval(fn, ms) { timers.push({ fn, ms, repeat: true }); return { unref() {} }; }
  };
  const code = section('let LIST_RUN', 'async function listSessions(');
  const list = Function(...Object.keys(deps), code + '\nreturn listShared')(...Object.values(deps));
  return { clock, runs, list, timers };
}

// 同時輪詢會重複掃描，且某次回應加上的狀態和列可能污染其他回應。
test('同時查詢只計算一次，每人取得獨立陣列和資料列', async () => {
  const { list, runs } = fixture();
  const pending = [list(), list(), list()];
  assert.equal(runs.length, 1);
  runs[0].resolve([{ key: 'a' }]);
  const [a, b, c] = await Promise.all(pending);
  a.push({});
  a[0].key = 'b';
  assert.deepEqual(b, [{ key: 'a' }]);
  assert.deepEqual(c, b);
  const cached = await list();
  cached[0].key = 'c';
  cached.push({});
  assert.deepEqual(await list(), [{ key: 'a' }]);
  assert.equal(runs.length, 1);
});

// 過早重算會拖慢手機，過期後還沿用舊清單又會漏掉新對話。
test('2 秒內沿用，超過 2 秒先回再更新，滿 30 秒等待新結果', async () => {
  const { clock, runs, list } = fixture();
  const first = list();
  runs[0].resolve([{ key: 'a' }]);
  await first;
  for (const ms of [2000, 2001, 29999]) {
    clock.ms = ms;
    assert.deepEqual(await list(), [{ key: 'a' }]);
    assert.equal(runs.length, ms === 2000 ? 1 : 2);
  }
  clock.ms = 30000;
  const expired = list();
  assert.equal(runs.length, 2);
  runs[1].resolve([{ key: 'b' }]);
  assert.deepEqual(await expired, [{ key: 'b' }]);
  assert.deepEqual(await list(), [{ key: 'b' }]);
  clock.ms += 30001;
  const fresh = list();
  assert.equal(runs.length, 3);
  runs[2].resolve([{ key: 'c' }]);
  assert.deepEqual(await fresh, [{ key: 'c' }]);
});

// 背景更新完成後若沒替換快取，手機會一直看到舊狀態。
test('背景更新完成後，下一次輪詢立即取得新清單', async () => {
  const { clock, runs, list } = fixture();
  const first = list();
  runs[0].resolve([{ key: 'a' }]);
  await first;
  clock.ms = 2001;
  assert.deepEqual(await list(), [{ key: 'a' }]);
  runs[1].resolve([{ key: 'b' }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await list(), [{ key: 'b' }]);
  assert.equal(runs.length, 2);
});

// 測試實例若吃快取，剛建立的對話會在下一次查詢消失。
test('BRIDGE_TEST 每次重算且不啟動背景計時器', async () => {
  const { list, runs, timers } = fixture(true);
  assert.deepEqual(timers, []);
  for (const key of [0, 1]) {
    const p = list();
    assert.equal(runs.length, key + 1);
    runs[key].resolve([{ key }]);
    assert.deepEqual(await p, [{ key }]);
  }
});

// 開機沒有預先算清單，第一支手機打開時得等完整掃描。
test('開機 3 秒預算，之後每 15 秒更新', async () => {
  const { timers, runs, list } = fixture();
  for (const [i, ms] of [3000, 15000].entries()) {
    const timer = timers.find(t => t.ms === ms && t.repeat === Boolean(i));
    assert.ok(timer);
    const task = timer.fn();
    assert.equal(runs.length, i + 1);
    runs[i].resolve([{ key: i }]);
    await task;
    assert.deepEqual(await list(), [{ key: i }]);
  }
});

// 清單或效能面板繞過共用入口，輪詢就會再次疊加。
test('清單與效能面板都透過 listShared 查詢', () => {
  for (const block of [section('async function handleList(', '\n  });'), section('async function perfData()', '\n}')]) {
    assert.match(block, /await\s+listShared\(\)/);
    assert.doesNotMatch(block, /\blistSessions\s*\(/);
  }
});

// 一次掃描失敗若沒清掉共用工作，之後所有手機都拿不到清單。
test('共用查詢失敗後可以重試', async () => {
  const { list, runs } = fixture();
  const pending = list();
  runs[0].reject(new Error('掃描失敗'));
  await assert.rejects(pending, /掃描失敗/);
  const retry = list();
  assert.equal(runs.length, 2);
  runs[1].resolve([]);
  assert.deepEqual(await retry, []);
});

// 舊歸屬紀錄可能讓試用版誤操作已經由正式版接手的對話。
test('目前連線的歸屬優先於歷史名單', async () => {
  const code = section('async function trialMay(', '\n}') + '\n}\nreturn trialMay';
  const may = Function('TRIAL', 'SOCKET', 'findSession', 'trialOwn', code)(
    true, 'own', async key => ({ t: { sock: key } }), key => key === 'foreign');
  assert.equal(await may('foreign'), false);
  assert.equal(await may('own'), true);
});

// 試用版若只查交接方向，會把正式版開著的對話送回桌面。
test('送回桌面前確認來源屬於試用版', async () => {
  const body = section('async function handleHandoff(', "if (b.to === 'desktop')").split('\n').slice(1).join('\n');
  const check = Function('findSession', 'body', 'send', 'TRIAL', 'SOCKET', 'TRIAL_NO', 'req', 'res',
    'return (async () => {' + body + '\nreturn 200; })()');
  for (const sock of ['own', 'foreign']) {
    const result = await check(async () => ({ t: { sock } }), async () => ({ key: 'k', to: 'desktop' }),
      (_, status) => status, true, 'own', '禁止');
    assert.equal(result, sock === 'own' ? 200 : 403);
  }
});

const parser = section('const modelToken =', 'async function otherModels(');
const commands = section('function otherStatus(', 'const otherWindows =');

// agy 回純文字及巢狀深度清單，當成一般 JSON 會讓選單空白。
test('agy 略過 Fetching，讀取 Tab 前代號與 command.data.available', () => {
  const parse = Function(parser + '\nreturn parseOtherModels')();
  const models = parse('gemini', 'Fetching available models...\na-1\tAlpha High\nb_2\tBeta\n',
    JSON.stringify({ command: { data: { available: ['low', { level: 'high' }] } } }));
  assert.deepEqual(models.map(m => m.slug), ['a-1', 'b_2']);
  for (const m of models) assert.deepEqual(m.supported_reasoning_levels, ['low', 'high']);
});

for (const provider of ['codex', 'gemini']) {
  // 白名單只比對開頭會放過附加文字、換行或其他模型專用的深度。
  test(provider + ' 僅接受完整指令、已列模型與當前模型支援的深度', async () => {
    const models = [
      { slug: 'alpha', supported_reasoning_levels: ['low'] },
      { slug: 'beta', supported_reasoning_levels: ['high'] }
    ];
    const command = Function('otherModels', parser + commands + '\nreturn otherCommand')(async () => models);
    const effort = provider === 'codex' ? '/model --reasoning=' : '/effort ';
    const allowed = cmd => command({ provider }, cmd, async () => 'model: alpha');
    for (const cmd of ['/model', '/compact', '/model beta', effort + 'low', provider === 'codex' ? '/status' : '/context']) {
      assert.equal(await allowed(cmd), true, cmd);
      for (const suffix of [' extra', '\n', '\r\n/compact', '\n/model alpha']) {
        assert.equal(await allowed(cmd + suffix), false, JSON.stringify(cmd + suffix));
      }
    }
    for (const cmd of ['/model unknown', effort + 'unknown', effort + 'high',
      provider === 'codex' ? '/effort low' : '/model --reasoning=low']) {
      assert.equal(await allowed(cmd), false, cmd);
    }
  });
}

// 預設監測清單夾帶私人外接碟名稱，換一台電腦仍會查詢不存在的磁碟。
// 正式版這台本來就多看外接碟；要擋的是公開版（推 GitHub 的那份）不能寫死私人碟名。沒有公開版資料夾就看自己這份
test('效能監測 DEFAULT_DISKS 只允許根目錄（公開版）', () => {
  const pubUrl = new URL('../公開版/工作區_1206/lib/perf.mjs', import.meta.url);
  const perf = readFileSync(existsSync(pubUrl) ? pubUrl : new URL('../lib/perf.mjs', import.meta.url), 'utf8');
  const value = perf.match(/export\s+const\s+DEFAULT_DISKS\s*=\s*([^;]+)/)?.[1];
  assert.ok(value);
  assert.ok(/^\[\s*(['"])\/\1\s*,?\s*\]\s*$/.test(value), 'DEFAULT_DISKS 應只含根目錄 /');
});
