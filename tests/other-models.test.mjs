import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Script } from 'node:vm';

// 不載入伺服器入口。只擷取獨立函式，指令和檔案操作一律注入替身。
const server = readFileSync(new URL('../lib/core/sessions.mjs', import.meta.url), 'utf8') + '\n' +
  readFileSync(new URL('../lib/tasks/usage.mjs', import.meta.url), 'utf8');
const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
function section(source, start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i);
  assert.ok(i >= 0 && j > i, start);
  return source.slice(i, j);
}
const helpers = section(server, 'const modelCache = new WeakMap()', 'const CMDS =');
const cx = { provider: 'codex', id: 'c', cmd: 'codex', home: '/fake/c' };
const ag = { provider: 'gemini', id: 'g', cmd: 'agy', home: '/fake/g' };
const codex = JSON.stringify({ models: [
  { slug: 'gpt-5.5', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }, { effort: 'low' }], default_reasoning_level: 'high' },
  { slug: 'gpt-6', visibility: 'list', supported_reasoning_levels: ['high', 'ultra', 'persistent'] },
  { slug: 'hidden', visibility: 'hide' }, { slug: 'bad arg', visibility: 'list' }
] });
// 實測格式：`agy models` 回純文字（代號<Tab>名稱），`agy -p /effort` 的清單在 command.data.available
const agy = 'Fetching available models...\ngem-1\tGem 1 (High)\ngem_2\tGem 2\nbad arg\tBad\n';
const effort = JSON.stringify({ command: { name: 'effort', data: { available: ['high', { level: 'max' }, 'low', 'x;bad'] } } });
function fixture() {
  const calls = [], files = new Map(), clock = { time: 0 };
  const fs = {
    readFileSync(file) { if (!files.has(file)) throw Object.assign(new Error(), { code: 'ENOENT' }); return files.get(file); },
    writeFileSync(file, data) { files.set(file, data); },
    renameSync(tmp, file) { files.set(file, files.get(tmp)); files.delete(tmp); },
    statSync: () => ({ mode: 0o600 }), mkdirSync() {}
  };
  const deps = {
    fs, path, DATA: '/fake/data', process: { env: {} }, Date: { now: () => clock.time },
    agyBin: a => a.cmd, codexHomeOf: a => a.home, gemBase: a => a.home, realFile: x => x,
    stamp: () => 'date', crypto: { randomBytes: () => 'random' },
    writeJSONAtomic: (file, value) => files.set(file, JSON.stringify(value)),
    run: async (bin, args, opts) => {
      calls.push({ bin, args, opts });
      return { stdout: bin === 'codex' ? codex : args[0] === 'models' ? agy : effort };
    }
  };
  const api = Function(...Object.keys(deps), helpers + '\nreturn { parseOtherModels, otherModels, otherCommand, otherStatus, codexLimit, otherCompact }')(...Object.values(deps));
  return { ...api, calls, files, clock, fs };
}

test('帳號、查詢參數、快取期限及 Codex 可見模型', async () => {
  const f = fixture();
  const [models] = await Promise.all([f.otherModels(cx), f.otherModels(cx)]);
  assert.deepEqual(models.map(m => m.slug), ['gpt-5.5', 'gpt-6']);
  assert.equal(models[0].default_reasoning_level, 'high');
  assert.deepEqual(models[0].supported_reasoning_levels, ['high', 'low']);
  assert.deepEqual(f.calls[0].args, ['debug', 'models']);
  assert.equal(f.calls[0].opts.env.CODEX_HOME, cx.home);
  f.clock.time = 599999;
  await f.otherModels(cx);
  assert.equal(f.calls.length, 1);
  f.clock.time++;
  await f.otherModels(cx);
  assert.equal(f.calls.length, 2);
  const g = await f.otherModels(ag);
  assert.deepEqual(g[0].supported_reasoning_levels, ['high', 'max', 'low']);
  assert.deepEqual(g[1].supported_reasoning_levels, ['high', 'max', 'low']);
  assert.deepEqual(f.calls.slice(2).map(c => c.args), [['models'], ['-p', '/effort', '--output-format', 'json']]);
  await f.otherModels({ ...ag, id: 'g2', home: '/fake/g2' });
  assert.deepEqual(f.calls.slice(2).map(c => c.opts.env.HOME), [ag.home, ag.home, '/fake/g2', '/fake/g2']);
  assert.ok(f.calls.every(c => c.opts.timeout === 20000));
});

test('解析失敗清楚指出查詢來源', () => {
  const { parseOtherModels: parse } = fixture();
  assert.throws(() => parse('codex', 'oops'), /codex debug models/);
  assert.throws(() => parse('gemini', '{}', effort), /agy \/model/);
  assert.throws(() => parse('gemini', agy, 'oops'), /agy \/effort/);
  assert.throws(() => parse('gemini', agy, '[]'), /agy \/effort/);
});

test('白名單依供應商、模型和深度分開，拒絕多餘文字', async () => {
  const { otherCommand: allow } = fixture();
  for (const [a, status, valid, invalid] of [
    [cx, 'Model: gpt-5.5 (reasoning high, summaries auto)', ['/model gpt-6', '/model --reasoning=low', '/status'],
      ['/model hidden', '/model --reasoning=ultra', '/effort high', '/context', '/model gem-1']],
    [ag, 'gem-1 high', ['/model gem_2', '/effort high', '/context'],
      ['/model --reasoning=high', '/effort ultra', '/status', '/model gpt-6']]
  ]) {
    for (const cmd of [...valid, '/model', '/compact']) assert.equal(await allow(a, cmd, () => status), true, cmd);
    for (const cmd of [...invalid, '/model unknown', '/model gpt-6 high', '/model gem_2 ask', '/effort high\n', '/effort high now',
      '/model --reasoning=low extra', '/compact now', '/autocompact 200k', '/model ../x;', '/model  gem_2', '/model gem_2\nhi', null])
      assert.equal(await allow(a, cmd, () => status), false, cmd);
  }
});

test('TOML 保留註解、換行和表格內同名鍵，寫前備份', () => {
  const { codexLimit: edit, otherCompact, files } = fixture();
  const key = 'model_auto_compact_token_limit';
  const base = '# hi\r\n', tail = '[profile]\r\n' + key + ' = 900';
  const raw = base + key + '  = 200_000 # abc\r\n' + tail;
  assert.equal(edit(raw), 200000);
  assert.equal(edit(raw, 350000), raw.replace('200_000', '350000'));
  assert.equal(edit(raw, 'auto'), base + tail);
  assert.equal(edit(tail, 500000), key + ' = 500000\r\n' + tail);
  assert.equal(edit(tail, 'auto'), tail);
  const prompt = 'instructions = """\n' + key + ' = 123\n[example]\n"""\n';
  assert.equal(edit(prompt + raw, 'auto'), prompt + base + tail);
  assert.equal(edit(prompt), 'auto');
  assert.throws(() => edit(raw, 1));
  const file = cx.home + '/config.toml';
  files.set(file, raw);
  otherCompact(cx, 350000);
  assert.equal(files.get(file), raw.replace('200_000', '350000'));
  assert.equal(files.get('/fake/data/settings-backup/codex-c-date-random.toml'), raw);
  assert.equal(otherCompact(cx), 350000);
});

test('備份失敗不改 Codex 原檔', () => {
  const f = fixture(), file = cx.home + '/config.toml';
  f.files.set(file, 'model = "gpt-6"\n');
  const save = f.fs.writeFileSync;
  f.fs.writeFileSync = (name, raw) => {
    if (name.includes('/settings-backup/')) throw new Error('backup failed');
    save(name, raw);
  };
  assert.throws(() => f.otherCompact(cx, 200000), /backup failed/);
  assert.equal(f.files.get(file), 'model = "gpt-6"\n');
});

test('agy 門檻分帳號保存及還原預設', () => {
  const { otherCompact: set } = fixture();
  const env = Function('TRIAL', 'a', 'options', 'otherCompact', 'const launchEnv = {};\n' +
    section(server, "if (a.provider === 'gemini' && !options.login)", '// 讓未建立預設設定檔') +
    'return launchEnv.AGY_CLI_AUTO_COMPACT_OVERRIDE;');
  set(ag, 500000);
  assert.equal(env(true, ag, {}, set), '500000');
  assert.equal(env(true, ag, { resume: true }, set), '500000');
  assert.equal(env(false, ag, {}, set), '500000'); // 正式版也開（不再限試用）
  assert.equal(env(true, { provider: 'claude' }, {}, set), undefined);
  assert.equal(set(ag), 500000);
  assert.equal(set({ ...ag, id: 'g2' }), 'auto');
  assert.throws(() => set(ag, 'off'));
  set(ag, 'auto');
  assert.equal(env(true, ag, {}, set), null);
  assert.equal(set(ag), 'auto');
});

test('網頁程式語法與選單項目、勾選和讀取失敗退路', async () => {
  for (const [, js] of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(js);
  const f = fixture();
  for (const a of [cx, ag]) {
    const render = Function('CUR', 'MODEL', 'EFFORT', 'esc', 'icon', 'cmpLabel',
      section(page, 'const EFF = ', 'let EFFORT =') + section(page, 'function otherRows(', 'function mdlFill()') + 'return otherRows;')
      ({ kind: a.provider }, {}, '', String, () => '', String);
    const models = await f.otherModels(a);
    const state = { catalog: { models, ...f.otherStatus(models, models[1].slug + ' high') }, compact: { windows: ['auto', 200000], window: 'auto' } };
    const draw = s => render(s, (cmd, label, note, on) => cmd + ':' + on, k => k, (k, l, n, body) => body);
    const { root, subs } = draw(state);
    assert.match(root, /\/compact/);
    assert.ok(subs.includes('/model ' + models[1].slug + ':true'));
    assert.ok(subs.includes((a === cx ? '/model --reasoning=' : '/effort ') + 'high:true'));
    assert.match(subs, /重開這個對話後生效/);
    assert.doesNotMatch(subs, /data-cmpon/);
    assert.match(draw({ error: '失敗' }).subs, /\/model:false/);
  }
});
