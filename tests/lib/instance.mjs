// 起一份「測試用」的交接伺服器（第二實例），測完收乾淨。
// 絕不碰正式機：另一個 port、另一個 tmux socket、暫存資料夾當 dataDir、關推播、不掃 tmux 資料夾、假語音 worker。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
try { os.setPriority(0, 19); } catch { } // 平行跑（不經 index.js）也降到最低優先，不跟正式伺服器 搶
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { OWN, own } from './run-guard.mjs';

export const TESTS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const BRIDGE = path.dirname(TESTS);
export const FAKE = path.join(TESTS, 'fake');
export const PROD_PORT = 3100;
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function freePort() {
  return new Promise((ok, bad) => {
    const s = net.createServer();
    s.unref();
    s.on('error', bad);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
}
export function tmuxBin() {
  for (const p of ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux']) if (fs.existsSync(p)) return p;
  try { return execFileSync('/usr/bin/which', ['tmux']).toString().trim(); } catch { return 'tmux'; }
}
// 假程式要能執行
for (const f of ['ps', 'cli.mjs', 'stt-worker.mjs']) { try { fs.chmodSync(path.join(FAKE, f), 0o755); } catch { } }

// 送一個 HTTP 要求（用 http.request，才能自己設 Host、Sec-Fetch-Site 這些標頭）
export function req(port, method, pathname, { headers = {}, body, timeout = 15000 } = {}) {
  return new Promise((ok, bad) => {
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const h = { ...headers };
    if (data && !Object.keys(h).some(k => k.toLowerCase() === 'content-type') && !Buffer.isBuffer(body) && typeof body !== 'string') h['content-type'] = 'application/json';
    if (data) h['content-length'] = data.length;
    const r = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks), text = buf.toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { }
        ok({ status: res.statusCode, headers: res.headers, text, json, buf });
      });
    });
    r.on('error', bad);
    r.setTimeout(timeout, () => r.destroy(new Error('逾時 ' + timeout + 'ms：' + method + ' ' + pathname)));
    if (data) r.write(data);
    r.end();
  });
}
// 正式機 3100 只用 GET 看一眼，確認它還活著
// 第一次看時 3100 沒在跑（例如別台電腦剛下載、還沒開正式的），就不檢查正式機，一律回 200
let prodSeen;
export async function prodCaps() {
  let status;
  try { status = (await req(PROD_PORT, 'GET', '/api/caps', { headers: { 'x-local': '1' }, timeout: 5000 })).status; }
  catch (e) { status = 'down:' + e.message; }
  if (prodSeen === undefined) prodSeen = status === 200;
  return prodSeen ? status : 200;
}

/**
 * 起測試實例。回傳 { port, url, dirs, files, env, stop(), get(), post() ... }
 * opts.fakePs=true：PATH 前面放假 ps（從桌面接過來測試用）
 */
// 整套測試被中途砍掉（Ctrl-C、alarm、被叫停）時 after() 不會跑，開的伺服器、測試 tmux 會一直留著吃記憶體。
// 程序結束前（含收到下面這幾個訊號）同步把還開著的全關掉；正常跑完時這裡是空的、什麼都不做。
const LIVE = new Set();
process.on('exit', () => {
  for (const i of LIVE) {
    try { i.child?.kill('SIGKILL'); } catch { }
    if (!i.noTmux) try { execFileSync(tmuxBin(), ['-L', i.host, 'kill-server'], { stdio: 'ignore', timeout: 3000 }); } catch { }
    for (const pid of i.extra) { try { process.kill(pid, 'SIGKILL'); } catch { } }
  }
  LIVE.clear();
});
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGALRM', 142]]) process.on(sig, () => process.exit(code));

export async function startInstance(opts = {}) {
  const port = opts.port || await freePort();
  const id = crypto.randomBytes(4).toString('hex');
  // 暫存（家目錄外）：dataDir、工作區、帳號設定、家目錄外的檔
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridgetest-')));
  // 家目錄內（tests/_run-xxx）：設定檔、密碼檔、/api/file 要用的正常檔、隱藏夾、符號連結
  const run = path.join(TESTS, '_run-' + id);
  fs.mkdirSync(run, { recursive: true });
  const dirs = {
    tmp, run,
    data: path.join(tmp, 'data'),
    ws: path.join(tmp, 'ws'),
    cfg: path.join(tmp, 'claude-cfg'),
    outside: path.join(tmp, 'outside'),
    legacy: path.join(tmp, '.legacy-uploads'),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(dirs.cfg, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(dirs.cfg, 'projects'), { recursive: true });
  const host = 'bridgetest-' + id;
  if (!opts.noTmux) OWN.hosts.add(host); // 收尾檢查用：這輪開過哪些測試 tmux
  const files = {
    config: path.join(run, 'config.json'),
    pw: path.join(run, '密碼.txt'),
    sttCtrl: path.join(tmp, 'stt-ctrl.txt'),
    sttLog: path.join(tmp, 'stt-log.jsonl'),
    psMap: path.join(tmp, 'ps-map.json'),
  };
  const password = 'test-' + crypto.randomBytes(6).toString('hex');
  fs.writeFileSync(files.pw, password + '\n');
  fs.writeFileSync(files.psMap, '{}');
  const config = {
    server: { port },
    auth: { passwordEnv: 'BRIDGE_TEST_PASSWORD_UNUSED', passwordFile: files.pw, tailscaleAllowedLogins: ['tester@example.com'], tailscaleLoginsFile: null },
    dataDir: dirs.data,
    legacyUploadDirs: [dirs.legacy],
    fileRoots: [],
    tmux: { binary: opts.noTmux ? null : tmuxBin(), socketName: host, scanSocketDirectory: false, scanSocketPrefixes: [], loginShell: '', hiddenSessionPrefixes: [] },
    claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: path.join(FAKE, 'cli.mjs'), args: [], configDir: dirs.cfg }] },
    codex: { enabled: false, id: 'X', command: '/nonexistent/codex' },
    gemini: { enabled: false, id: 'G', command: '/nonexistent/gemini' },
    workspaceRoot: dirs.ws,
    defaultWorkspaceId: 'ws',
    workspaces: [{ id: 'ws', label: 'ws', path: dirs.ws }],
    usage: { sources: [], auto: false },
    handoff: { tickets: null, toDesktop: [], fromDesktop: { claude: true } },
    history: { accountIds: ['T'] },
    delegation: { directory: path.join(dirs.data, 'delegated') },
    push: { enabled: false },
    ui: { appName: '測試交接' },
    stt: { python: path.join(FAKE, 'stt-worker.mjs'), model: 'fake', modelDir: tmp, language: 'zh', idleMinutes: 0.03, readySeconds: opts.sttReadySeconds ?? 2 }, // modelDir：不看這台真的模型資料夾（可能在外接碟）
    ...(typeof opts.config === 'function' ? opts.config({ dirs, host }) : opts.config || {}),
  };
  fs.writeFileSync(files.config, JSON.stringify(config, null, 1));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('BRIDGE_') || k === 'TMUX' || k === 'TMUX_PANE') delete env[k];
  Object.assign(env, {
    BRIDGE_TEST: '1', BRIDGE_PORT: String(port), BRIDGE_CONFIG: files.config, BRIDGE_TMUX: host,
    FAKE_STT_CTRL: files.sttCtrl, FAKE_STT_LOG: files.sttLog,
  });
  if (opts.env) Object.assign(env, typeof opts.env === 'function' ? opts.env({ dirs, host }) : opts.env); // 例：假 tailscale 放 PATH 前面
  if (opts.fakePs) { env.PATH = FAKE + path.delimiter + env.PATH; env.FAKE_PS_MAP = files.psMap; }
  let child, out = '', exited;
  // 開伺服器程序（Side：拆出來，restart() 用同一份設定、同一個 dataDir 再開一次＝模擬重開機）
  async function boot() {
    // opts.serverFile／BRIDGE_TEST_SERVER：改測另一份 server.mjs
    const file = path.resolve(opts.serverFile || process.env.BRIDGE_TEST_SERVER || path.join(BRIDGE, 'server.mjs')); // 相對路徑照跑測試的資料夾算（伺服器的 cwd 是 _run-xxx）
    child = spawn(process.execPath, [file], { cwd: run, env, stdio: ['ignore', 'pipe', 'pipe'] });
    own(child.pid, file); // 收尾檢查只收這輪登記的程序（收之前再比一次命令列含這個檔名）
    const mark = out.length;
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    exited = new Promise(r => child.on('exit', (code, sig) => r({ code, sig })));
    const started = Date.now();
    while (!out.slice(mark).includes(`127.0.0.1:${port}`)) {
      if (child.exitCode !== null) { cleanupDirs(); throw new Error('測試實例沒開起來：\n' + out); }
      if (Date.now() - started > 15000) { child.kill('SIGKILL'); cleanupDirs(); throw new Error('測試實例 15 秒沒開起來：\n' + out); }
      await sleep(50);
    }
  }
  await boot();
  function cleanupDirs() {
    for (const d of [run, tmp]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { } }
  }
  const extraKill = new Set();
  const inst = {
    port, host, dirs, files, password, config, env, noTmux: opts.noTmux,
    get child() { return child; }, get exited() { return exited; },
    token: crypto.createHash('sha256').update('bridgecli:' + password).digest('hex'),
    log: () => out,
    alive: () => child.exitCode === null && child.signalCode === null,
    req: (method, p, o) => req(port, method, p, o),
    get: (p, o) => req(port, 'GET', p, o),
    post: (p, body, o = {}) => req(port, 'POST', p, { ...o, body }),
    tmux: (...args) => {
      if (opts.noTmux) throw new Error('此測試未啟用 tmux');
      return execFileSync(tmuxBin(), ['-L', host, ...args], { env, timeout: 5000 }).toString();
    },
    track: pid => extraKill.add(pid), extra: extraKill,
    // 模擬重開機：伺服器直接被殺（不走正常關閉）、測試 tmux 整個關掉（裡面的對話全停），再用同一份設定和資料夾開回來
    // keepTmux＝只有伺服器被殺，終端機裡的對話還在；before＝關掉後、開回來前要做的事
    async reboot({ keepTmux = false, before } = {}) {
      if (inst.alive()) { child.kill('SIGKILL'); await Promise.race([exited, sleep(3000)]); }
      await before?.();
      if (!opts.noTmux && !keepTmux) try { execFileSync(tmuxBin(), ['-L', host, 'kill-server'], { stdio: 'ignore', timeout: 5000 }); } catch { }
      await sleep(500);
      await boot();
    },
    async stop() {
      if (inst.alive()) { child.kill('SIGTERM'); await Promise.race([exited, sleep(3000)]); if (inst.alive()) child.kill('SIGKILL'); }
      if (!opts.noTmux) try { execFileSync(tmuxBin(), ['-L', host, 'kill-server'], { stdio: 'ignore', timeout: 5000 }); } catch { }
      // tmux 關掉後有時會留下空的 socket 檔，只刪這份測試自己的
      if (!opts.noTmux) try { fs.unlinkSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, host)); } catch { }
      for (const pid of extraKill) { try { process.kill(pid, 'SIGKILL'); } catch { } }
      cleanupDirs();
      LIVE.delete(inst);
    },
  };
  LIVE.add(inst);
  return inst;
}

// 等某件事成立（每 intervalMs 看一次）
export async function waitFor(fn, { timeout = 10000, interval = 100, what = '條件' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error(`等 ${timeout}ms 還沒等到：${what}（最後一次：${last instanceof Error ? last.message : JSON.stringify(last)}）`);
}
