// 供應商 CLI（Claude Code、Codex、Gemini）
// ① 每天查有沒有新版，網頁待辦列顯示「有新版」＋怎麼升（不自動升）
// ② 每小時看裝著的版本；版本變了（不管是誰升的，三家都會自己在背景升）就派一件小工作測一次：
//    叫得到、回得出字才算過；沒過就通知管理視窗＋推播，網頁跳紅條「先別用」
// 設定（config.json 可不寫）：versions: { check: true, claude|codex|gemini: { bin, npm, how } }
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const LABEL = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' };
const NAMES = { claude: ['claude'], codex: ['codex'], gemini: ['agy', 'gemini'] };
const NPM = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex', gemini: '' };
const HOW = {
  claude: '沒有 Claude 對話在跑時，在終端機打 claude update',
  codex: '沒有 Codex 對話在跑時，在終端機打 npm i -g @openai/codex@latest',
  gemini: '沒有 Gemini 對話在跑時，在終端機打 agy update',
};
const PROMPT = 'This is an automatic health check. Reply with exactly: OK';
const SEMVER = /\d+\.\d+\.\d+(?:[-.][\w.]+)?/;
const HOUR = 3600e3;
// 回答整段（去掉前後空白和結尾標點）等於 OK 才算過；「NOT OK」、「OK, but…」、錯誤訊息裡夾一個 OK 都不算
export const isOkReply = out => /^(`{1,3}|\*\*|\*|_)?ok\1[.。!！]?$/i.test(String(out ?? '').trim()); // 只收 OK（可帶一個句點），或成對包起來的 `OK`、**OK**

export function createCliVersions({ cfg = {}, dataDir, accounts, notify = () => {}, push = () => {}, localPath = p => p, log = console }) {
  const conf = cfg.versions || {};
  const on = () => conf.check !== false;
  const F = path.join(dataDir, 'cli-versions.json');
  let S = read();
  const testing = new Set();
  let lastInstalled = 0, timer = null;

  function read() { try { const j = JSON.parse(fs.readFileSync(F, 'utf8')); return j && typeof j === 'object' && j.kinds ? j : { kinds: {} }; } catch { return { kinds: {} }; } }
  function save() { try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(F + '.tmp', JSON.stringify(S, null, 1)); fs.renameSync(F + '.tmp', F); } catch (e) { log.warn('供應商版本：存檔失敗', e.message); } }
  const k = kind => (S.kinds[kind] ||= {});

  // 每一家挑一個能用的帳號（版本是跟著執行檔走，測一個帳號就夠）
  function kindsInUse() {
    const out = {};
    for (const a of accounts()) if (LABEL[a.provider] && !out[a.provider]) out[a.provider] = a;
    return out;
  }
  function envOf(a) {
    const env = { ...process.env, SAM_NO_TMUX: '1', NO_COLOR: '1' };
    for (const [key, v] of Object.entries(a?.env || {})) { if (v == null) delete env[key]; else env[key] = String(v); }
    return env;
  }
  function candidates(kind, a) {
    const c = [];
    if (conf[kind]?.bin) c.push(localPath(conf[kind].bin));
    if (a?.cmd) c.push(a.cmd);
    for (const n of NAMES[kind]) c.push(n);
    return [...new Set(c.filter(Boolean))];
  }
  // 找得到版本號的那個執行檔（有的外殼 --version 不會往下傳，就換下一個）
  async function installed(kind, a) {
    for (const bin of candidates(kind, a)) {
      try {
        const r = await run(bin, ['--version'], { timeout: 15000, env: envOf(a) });
        const m = String(r.stdout + ' ' + r.stderr).match(SEMVER);
        if (m) return { bin, version: m[0] };
      } catch { }
    }
    return null;
  }
  async function latest(kind) {
    const pkg = conf[kind]?.npm ?? NPM[kind];
    if (!pkg) return null;
    try {
      const r = await fetch(`https://registry.npmjs.org/${pkg.replace('/', '%2F')}/latest`, { headers: { 'user-agent': 'BridgeCLI' }, signal: AbortSignal.timeout(10000) });
      if (!r.ok) return null;
      const v = (await r.json()).version;
      return typeof v === 'string' && SEMVER.test(v) ? v : null;
    } catch { return null; }
  }
  const newer = (a, b) => { // a 比 b 新？
    const pa = String(a).match(/\d+/g)?.map(Number) || [], pb = String(b).match(/\d+/g)?.map(Number) || [];
    for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
    return false;
  };

  function testArgs(kind) {
    if (kind === 'codex') return ['exec', '--skip-git-repo-check', PROMPT];
    return ['-p', PROMPT];
  }
  const QUOTA = /quota|RESOURCE_EXHAUSTED|\b429\b|rate.?limit|usage limit|limit reached|out of credits|hit your limit/i;
  async function tryOnce(kind, a, bin, dir) {
    try {
      const p = run(bin, testArgs(kind), { timeout: 180e3, cwd: dir, env: envOf(a), maxBuffer: 4 << 20 });
      p.child.stdin?.end(); // Codex exec 看到 stdin 沒關會一直等著讀
      const r = await p;
      if (isOkReply(r.stdout)) return { ok: true, msg: '' };
      const out = String(r.stdout || r.stderr).trim();
      return { ok: false, quota: QUOTA.test(out), msg: '有回應，但沒照指示回 OK：' + out.slice(-160) };
    } catch (e) {
      const err = String(e.stderr || e.stdout || e.message || e).trim();
      return { ok: false, quota: QUOTA.test(err), msg: e.killed ? '超過 3 分鐘沒回應' : err.split('\n').slice(-3).join(' ').slice(0, 200) };
    }
  }
  async function selfTest(kind, why = '') {
    const list = accounts().filter(a => a.provider === kind), x = k(kind);
    if (!list.length || !x.bin || testing.has(kind)) return x.test;
    testing.add(kind);
    const t0 = Date.now(), dir = path.join(dataDir, 'cli-test');
    let res = { ok: false, msg: '沒有帳號可以測' };
    try {
      fs.mkdirSync(dir, { recursive: true });
      // 額度用完不算新版壞掉：換同一家下一個帳號；全部都沒額度＝這次不算，之後每小時再試
      for (const a of list) { res = await tryOnce(kind, a, x.bin, dir); if (res.ok || !res.quota) break; }
    } finally { testing.delete(kind); }
    const skip = !res.ok && !!res.quota;
    x.test = { ok: res.ok, skip, at: Date.now(), secs: Math.round((Date.now() - t0) / 1000), version: x.version, msg: res.msg, why };
    save();
    if (!res.ok && !skip) {
      const text = `${LABEL[kind]} 升到 ${x.version} 後自動測試沒過（${res.msg || '沒回應'}）。手機叫它可能會叫不到，請查 BridgeCLI 認不認得新版畫面。`;
      notify('cliver:' + kind + ':' + x.version, text);
      try { push({ title: `${LABEL[kind]} 新版測試沒過`, body: `升到 ${x.version} 後叫不到，先別用`, key: 'cliver-' + kind, url: '/' }); } catch { }
    }
    log.log('供應商版本：', LABEL[kind], x.version, res.ok ? '測過可以用' : skip ? '沒額度，晚點再測' : '測試沒過 ' + res.msg, `${x.test.secs} 秒`);
    return x.test;
  }

  // 看裝著的版本（每小時）；變了就測
  async function checkInstalled() {
    lastInstalled = Date.now();
    const use = kindsInUse();
    for (const [kind, a] of Object.entries(use)) {
      const got = await installed(kind, a);
      if (!got) continue;
      const x = k(kind), before = x.version;
      x.bin = got.bin; x.version = got.version; x.seenAt = Date.now();
      if (x.test?.skip && x.test.version === got.version && Date.now() - x.test.at > HOUR) selfTest(kind, '上次沒額度，再測').catch(() => {});
      if (before && before !== got.version) {
        x.prev = before; x.changedAt = Date.now();
        save();
        selfTest(kind, `${before} → ${got.version}`).catch(() => {});
      }
    }
    save();
  }
  // 查網路上最新版（每天）
  async function checkLatest(force) {
    if (!force && Date.now() - (S.latestAt || 0) < 24 * HOUR) return;
    S.latestAt = Date.now();
    for (const kind of Object.keys(kindsInUse())) {
      const v = await latest(kind);
      if (v) k(kind).latest = v;
    }
    save();
  }
  async function tick(force) {
    if (!on()) return;
    try { await checkInstalled(); await checkLatest(force); } catch (e) { log.warn('供應商版本：', e.message); }
  }

  // 網頁待辦列要顯示的
  function items() {
    if (!on()) return [];
    const out = [];
    for (const kind of Object.keys(kindsInUse())) {
      const x = S.kinds[kind];
      if (!x?.version) continue;
      const t = x.test;
      if (testing.has(kind)) out.push({ id: 'test:' + kind, kind, type: 'testing', label: LABEL[kind], text: `${LABEL[kind]} 換成 ${x.version}，正在自己測一次` });
      else if (t && t.version === x.version && t.skip) {
        if (x.seen?.skip !== x.version) out.push({ id: 'skip:' + kind + ':' + x.version, kind, type: 'deferred', label: LABEL[kind], text: `${LABEL[kind]} 換成 ${x.version}，額度用完還沒測，額度回來會自己測` });
      }
      else if (t && t.version === x.version && !t.ok) out.push({ id: 'fail:' + kind + ':' + x.version, kind, type: 'fail', label: LABEL[kind], text: `${LABEL[kind]} ${x.version} 測試沒過，先別用`, how: t.msg });
      else if (t && t.version === x.version && t.ok && Date.now() - t.at < 24 * HOUR && x.seen?.ok !== x.version) out.push({ id: 'ok:' + kind + ':' + x.version, kind, type: 'ok', label: LABEL[kind], text: `${LABEL[kind]} 升到 ${x.version}，測過可以用` });
      if (x.latest && newer(x.latest, x.version) && x.seen?.latest !== x.latest) out.push({ id: 'new:' + kind + ':' + x.latest, kind, type: 'new', label: LABEL[kind], text: `${LABEL[kind]} 有新版 ${x.latest}（現在 ${x.version}）`, how: conf[kind]?.how || HOW[kind] });
    }
    return out;
  }
  function state() {
    if (Date.now() - lastInstalled > HOUR) tick(false).catch(() => {});
    return { on: on(), list: items(), kinds: Object.fromEntries(Object.entries(S.kinds).map(([kk, x]) => [kk, { label: LABEL[kk], version: x.version, latest: x.latest || null, test: x.test || null, testing: testing.has(kk) }])) };
  }
  function seen(id) {
    const [type, kind, v] = String(id || '').split(':'), x = S.kinds[kind];
    if (!x) return;
    x.seen ||= {};
    if (type === 'new') x.seen.latest = v;
    if (type === 'ok') x.seen.ok = v;
    if (type === 'skip' && v === x.version) x.seen.skip = v;
    save();
  }
  async function handle(b = {}) {
    if (b.op === 'seen') seen(b.id);
    if (b.op === 'test' && LABEL[b.kind]) { await checkInstalled(); await selfTest(b.kind, '手動重測'); }
    if (b.op === 'check') await tick(true);
    return state();
  }
  function start() {
    if (timer || !on()) return;
    setTimeout(() => tick(false), 60e3).unref?.();
    timer = setInterval(() => tick(false), HOUR);
    timer.unref?.();
  }
  return { start, tick, state, handle, selfTest, items, _S: () => S, _newer: newer };
}
