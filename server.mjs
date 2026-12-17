// BridgeCLI：讀取 CLI 對話存檔，並透過 tmux 操作同一台電腦上的對話。
import http from 'node:http';
import { headTitle, usageBreakdown, claudeQuotaError, resumeController, usageSender } from './lib/usage-extra.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const run = promisify(execFile);
const CENV = { env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }; // ps、lsof 一律英文語系，輸出才固定
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 存 JSON：先寫暫存檔再換名，寫到一半斷掉也不會壞。indent、newline、mode 照各檔原本的格式傳
function writeJSONAtomic(file, value, { indent, newline = '', mode } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, indent) + newline, { mode, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
// 讀 JSON；沒有檔或壞掉就回 fallback
function readJSON(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
const HOME = os.homedir();
const DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.resolve(process.env.BRIDGE_CONFIG || path.join(DIR, 'config.json'));
const DEFAULTS = {
  server: { port: 3100 },
  auth: { passwordEnv: 'BRIDGE_PASSWORD', passwordFile: null, tailscaleAllowedLogins: [], tailscaleLoginsFile: null },
  dataDir: '~/.bridgecli',
  tmux: { binary: 'tmux', socketName: 'bridgecli', additionalSockets: [], scanSocketDirectory: false, scanSocketPrefixes: ['bridgecli-run-'] },
  claude: {
    defaultAccountId: 'claude',
    accounts: [{ id: 'claude', label: 'Claude', command: 'claude', args: [], configDir: null }],
    chrome: 'auto',
    // 接回舊對話時 Claude 問「從摘要接著做／整段接回」：'summary'＝自動選摘要（預設）、'full'＝自動選整段、'off'＝不替你選
    resumeChoice: 'summary',
    // 換家、叫醒、重開機後接回的對話，原本開著遠端控制（/remote-control）的自動再打開一次；管理視窗（notify.managerTitle）一律打開。預設關
    autoRemoteControl: false,
  },
  codex: { enabled: 'auto', id: 'codex', command: 'codex', args: [], home: null },
  gemini: { enabled: 'auto', id: 'gemini', command: 'agy', args: [], brainDir: '~/.gemini/antigravity-cli/brain' },
  // Codex／Gemini 列的名字表（JSON：{ "對話編號" 或 "pid<程序編號>": "名字" }），可放好幾份、後面的蓋前面的。
  // 列的標題順序：網頁上改的 > 這些名字表 > Codex 自己記的（<CODEX_HOME>/session_index.jsonl 的 thread_name）> 第一句話
  cliTitleFiles: [],
  workspaces: [{ id: 'home', label: '家目錄', path: '~' }],
  workspaceRoot: '~',
  usage: { sources: [], auto: true },
  // 交接單：主視窗用 /handoff（bin/bridgecli-handoff new）寫單 → 網頁選誰接 → 寫結論 → 伺服器用 bridgecli-handoff send 傳回主視窗
  handoff: { tickets: { format: 'markdown-sidecar', directory: '~/.bridgecli/handoff', topicField: 'topic', fromField: 'from', resultSuffix: '.result.md', stateSuffix: '.state', takenSuffix: '.taken' }, toDesktop: [], fromDesktop: {} },
  push: { enabled: 'auto' },
  ui: { appName: 'BridgeCLI', hideTitlePrefixes: [], summaryStripPrefixes: [] },
  stt: { python: null, model: 'nvidia/nemotron-3.5-asr-streaming-0.6b', language: 'zh-CN', idleMinutes: 10 },
  // 以 base 帳號為準，把工具（MCP）和權限統一到其他帳號。預設關，要用的人在 config.json 打開
  unify: { tools: false, perm: false, base: null, skip: [] },
  // 主帳號（任何一家都可以：Claude、Codex、Gemini 的帳號代號）。開新對話預設用它、用量排第一、換家清單排第一、交接單不派給它。
  // null＝照舊（claude.defaultAccountId 那個 Claude 帳號）。網頁設定頁選的（存 dataDir/prefs.json）比這裡優先
  mainAccountId: null,
  // 試用模式：true＝只能動自己 tmux 開的對話，「接過來」「接續」「送字」碰到別的（正式）對話一律擋
  trial: false,
  // 角色機（選裝）：入門包放在 GitHub，設定頁可以一鍵開對話安裝
  role: { repository: 'https://github.com/sam85510/role-machine-starter', starterDir: '~/角色機入門包' },
  // 出錯自動通知管理視窗：managerTitle 填管理視窗標題裡的一段字（空的＝不通知）
  notify: { managerTitle: '' },
  // 自動到 GitHub 看 BridgeCLI 和角色機有沒有新版；網頁設定頁也能關
  updates: { check: true, intervalHours: 12, repository: 'https://github.com/sam85510/bridgecli' },
};
function readConfig() {
  let source;
  try { source = fs.readFileSync(CONFIG_FILE, 'utf8'); }
  catch (err) {
    if (err.code === 'ENOENT' && !process.env.BRIDGE_CONFIG) return DEFAULTS;
    throw new Error('無法讀取設定檔：' + CONFIG_FILE, { cause: err });
  }
  let input;
  try { input = JSON.parse(source); }
  catch { throw new Error('設定檔的 JSON 格式有誤：' + CONFIG_FILE); }
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(input)) throw new Error('設定檔最外層須為 JSON 物件');
  const config = { ...DEFAULTS, ...input };
  for (const [key, defaults] of Object.entries(DEFAULTS)) {
    if (!isObject(defaults) || !Object.hasOwn(input, key)) continue;
    if (!isObject(input[key])) throw new Error(`設定欄位 ${key} 須為物件`);
    config[key] = { ...defaults, ...input[key] };
  }
  return config;
}
const CFG = readConfig();
function localPath(value) {
  if (!value || typeof value !== 'string') return null;
  if (value === '~') return HOME;
  if (value.startsWith('~/')) return path.resolve(HOME, value.slice(2));
  return path.resolve(DIR, value);
}
function accessible(file, mode = fs.constants.R_OK) {
  try { fs.accessSync(file, mode); return true; } catch { return false; }
}
function usableDir(dir) {
  try { return fs.statSync(dir).isDirectory() && accessible(dir, fs.constants.R_OK | fs.constants.X_OK); } catch { return false; }
}
function executable(command) {
  if (!command || typeof command !== 'string') return null;
  const paths = command.includes('/') ? [localPath(command)]
    : (process.env.PATH || '').split(path.delimiter).map(dir => path.resolve(dir, command));
  return paths.find(file => {
    try { return fs.statSync(file).isFile() && accessible(file, fs.constants.X_OK); } catch { return false; }
  }) || null;
}
const PORT = Number(process.env.BRIDGE_PORT || CFG.server.port);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('伺服器連接埠須為 1 到 65535');
const BRIDGE_BIN = path.join(DIR, 'bin', 'bridgecli');
const DATA = localPath(CFG.dataDir);
// 重開用的程式先寫 data/restart-notice.json（幾點重開、為什麼），網頁頂端倒數；這次開機讀它判斷是「預告的重開」還是「當機重開」
const RESTART_F = path.join(DATA, 'restart-notice.json');
function restartNotice() { try { const j = JSON.parse(fs.readFileSync(RESTART_F, 'utf8')); return j && j.at > Date.now() - 3 * 60e3 ? j : null; } catch { return null; } }
const BOOT = (() => {
  const n = restartNotice(), b = { at: Date.now(), planned: !!n, reason: n?.reason || '' };
  if (!n && !process.env.BRIDGE_TEST) { // 沒預告＝當機或被人直接關掉：從 bridge.log 尾巴抓最後一個錯誤當原因
    try {
      const f = path.join(DIR, 'bridge.log'), st = fs.statSync(f), fd = fs.openSync(f, 'r'), len = Math.min(st.size, 8192), buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
      const err = buf.toString('utf8').split('\n').reverse().find(l => /Error|FATAL|heap out of memory|Killed/.test(l));
      b.reason = err ? '當機：' + err.trim().slice(0, 160) : '沒有預告就重開（可能被直接關掉，或電腦重開）';
    } catch { b.reason = '沒有預告就重開'; }
  }
  try { if (n) fs.rmSync(RESTART_F, { force: true }); } catch { }
  console.log('開機：' + (b.planned ? '預告的重開（' + b.reason + '）' : b.reason));
  return b;
})();
const UPLOADS = localPath(CFG.uploadDir) || path.join(DATA, 'uploads');
const LEGACY_UPLOADS = (CFG.legacyUploadDirs || []).map(localPath);
const ROOT = localPath(CFG.workspaceRoot);
const TMUX = executable(CFG.tmux.binary);
const SOCKDIR = path.resolve(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`);
const HOST = process.env.BRIDGE_TMUX || CFG.tmux.socketName;
if (!/^[a-zA-Z0-9_-]+$/.test(HOST)) throw new Error('tmux socket 名稱只允許英數、底線及連字號');
const SOCKET = path.join(SOCKDIR, HOST);
// 試用模式（config "trial": true；或 BRIDGE_TEST=trial 且不是 3100 埠）：只動自己 tmux（SOCKET）開過的對話
const TRIAL = CFG.trial === true || (process.env.BRIDGE_TEST === 'trial' && PORT !== 3100);
const TRIAL_F = path.join(DATA, 'trial-own.json');
const trialSaved = TRIAL ? readJSON(TRIAL_F, []) : [];
const TRIAL_OWN = new Set(Array.isArray(trialSaved) ? trialSaved.filter(x => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x)) : []);
const TRIAL_NO = '試用版只能動試用版自己開的對話，無法確認歸屬或仍在別處使用';
const trialPending = new Set();
const trialTargets = new WeakMap();
const trialStarting = new Set();
const trialSid = key => String(key).split(':')[1];

function trialMarkOwn(rows) {
  for (const x of rows) if (liveable(x) && x.trialOwn && !TRIAL_OWN.has(trialSid(x.key))) trialPending.add(trialSid(x.key));
  if (!trialPending.size) return true;
  const protect = new Set([...Object.keys(LIVE), ...WAKING.keys(), ...queue.keys()].map(trialSid));
  for (const x of rows) if (x.trialOwn) protect.add(trialSid(x.key));
  const ids = [...new Set([...TRIAL_OWN, ...trialPending])];
  const keep = ids.filter(id => protect.has(id) || trialPending.has(id));
  const spare = Math.max(0, 2000 - keep.length);
  const next = [...(spare ? ids.filter(id => !protect.has(id) && !trialPending.has(id)).slice(-spare) : []), ...keep];
  try { writeJSONAtomic(TRIAL_F, next); }
  catch (e) { console.warn('試用歸屬待重試', e.message); return false; }
  TRIAL_OWN.clear();
  for (const id of next) TRIAL_OWN.add(id);
  trialPending.clear();
  return true;
}

// 每次操作取新的活動快照。清單和巡查在同一批內共用，保留未去重、含桌面的登記。
async function trialActivity(provider) {
  const limit = listLimit(), kids = new Map();
  const [panes, ps] = await Promise.all([tmuxPanes(limit, true), psWithStart(kids, true)]);
  if (!ps.some(p => +p.pid === process.pid)) throw new Error(TRIAL_NO);
  if (provider === 'claude') {
    const files = await claudeSessionFiles(true, Object.keys(ACCTS), true);
    return files.map(({ acct, j }) => {
      const matches = panes.filter(t => descendants(kids, t.pid).has(j.pid));
      return { acct, sid: j.sessionId, j, t: matches.length === 1 && j.entrypoint !== 'claude-desktop' ? matches[0] : null };
    });
  }
  const gem = provider === 'gemini';
  const group = cliProcs(provider, panes, kids, ps);
  await fillProcs([group], limit, true);
  const entries = gem ? await geminiEntries(panes, kids, group, limit, true)
    : await codexEntries(panes, kids, group, limit, undefined, true);
  const rows = entries.map(e => ({ acct: e.a.id, sid: e.thread?.id || 'new-' + e.pid,
    [provider]: true, file: e.thread?.file || null, t: e.t, j: { status: 'live', pid: e.pid } }));
  // 無法對到窗格的 CLI 可能仍在使用存檔，不以歷史授權接回。
  rows.unknown = entries.some(e => !e.thread) || ps.some(p => (gem || !/app-server/.test(p.cmd)) && ofKind(provider).some(a =>
    cliProcess(p.cmd, a, gem ? 'agy' : 'codex')) && !entries.some(e => e.pid === +p.pid));
  return rows;
}
async function trialState(key, batch = new Map()) {
  try {
    if (typeof key !== 'string' || key.split(':').length !== 2) return null;
    const [acct, sid] = key.split(':'), a = ACCOUNTS[acct];
    if (!available(a)) return null;
    if (sid.startsWith('schedule-')) {
      const scheduled = await findScheduledSession(key);
      return scheduled?.t?.sock === SOCKET ? scheduled : null;
    }
    if (!sessionId.test(sid) && !/^new-\d+$/.test(sid)) return null;
    if (!batch.has(a.provider)) batch.set(a.provider, trialActivity(a.provider));
    const rows = await batch.get(a.provider);
    const hits = rows.filter(x => x.sid === sid || (x[a.provider] && 'new-' + x.j.pid === sid));
    if (!hits.length && rows.unknown) {
      (batch.uncertain ||= new Set()).add(key);
      return null;
    }
    if (!hits.length) return TRIAL_OWN.has(sid) ? { acct, sid, t: null, j: null, closed: true } : null;
    if (hits.length !== 1 || hits[0].acct !== acct || hits[0].t?.sock !== SOCKET) return null;
    return hits[0];
  } catch (e) { batch.failed = true; console.warn('試用歸屬查詢失敗', e.message); return null; }
}
function sameTrialPane(a, b) {
  return !!a && !!b && a.sock === SOCKET && b.sock === SOCKET && a.pid === b.pid && a.sess === b.sess && a.pane === b.pane;
}
async function trialRows(rows, batch = new Map()) {
  for (const x of rows) {
    const s = await trialState(x.key, batch);
    x.trialOwn = x[listPane] ? sameTrialPane(x[listPane], s?.t) && (!x[listPid] || !s.j?.pid || x[listPid] === s.j.pid) : !!s?.closed;
  }
}
async function trialTarget(key) {
  const s = await trialState(key);
  if (s?.t) trialTargets.set(s.t, { key, pid: s.j?.pid });
  return s;
}
async function recheckTrial(t) {
  const ref = trialTargets.get(t);
  if (!ref) throw new Error(TRIAL_NO);
  const s = await trialState(ref.key);
  if (!sameTrialPane(t, s?.t) || s.j?.pid !== ref.pid) throw new Error(TRIAL_NO);
}
// 清單可能還沒輪詢過，先確定接回所需的歸屬已寫入，再讓原對話離開。
async function trialBeforeExit(s) {
  await recheckTrial(s.t);
  if (!sessionId.test(s.sid)) throw new Error(TRIAL_NO);
  if (TRIAL_OWN.has(s.sid)) return;
  trialPending.add(s.sid);
  if (!trialMarkOwn([])) throw new Error(TRIAL_NO);
}
async function trialResume(key, acct, text, options) {
  const sid = trialSid(key);
  if (trialStarting.has(sid)) throw new Error(TRIAL_NO);
  trialStarting.add(sid);
  try {
    if (!(await trialState(key))?.closed || !(await trialState(acct + ':' + sid))?.closed) throw new Error(TRIAL_NO);
    return await newTask(acct, '', text, options);
  } finally { trialStarting.delete(sid); }
}
const LOGIN_PREFIX = 'bridgecli-login-';
const accountId = /^[a-zA-Z0-9_-]{1,40}$/;
const sessionId = /^[0-9a-f-]{36}$/;
const ACCOUNTS = Object.create(null);
const ACCTS = Object.create(null);
function register(provider, input, env = {}) {
  if (!accountId.test(input.id || '') || Object.hasOwn(ACCOUNTS, input.id)) throw new Error('帳號 ID 格式不符或重複');
  const args = input.args ?? [];
  if (!Array.isArray(args) || args.some(x => typeof x !== 'string')) throw new Error('帳號 args 須為字串陣列');
  const entry = { ...input, args, provider, cmd: executable(input.command), env };
  ACCOUNTS[entry.id] = entry;
  return entry;
}
function addClaudeEntry(a) {
  const configuredDir = a.configDir || process.env.CLAUDE_CONFIG_DIR;
  const cfg = localPath(configuredDir || '~/.claude');
  ACCTS[a.id] = register('claude', {
    ...a, cfg, label: String(a.label || a.id),
    loginFile: localPath(a.loginFile) || (configuredDir ? path.join(cfg, '.claude.json') : path.join(HOME, '.claude.json')),
  }, { CLAUDE_CONFIG_DIR: configuredDir ? cfg : null });
  return ACCTS[a.id];
}
for (const a of CFG.claude.accounts) addClaudeEntry(a);
const CODEX_HOME = localPath(CFG.codex.home || process.env.CODEX_HOME || '~/.codex');
const { accounts: _cxMore, ...CODEX_BASE } = CFG.codex, { accounts: _gmMore, ...GEMINI_BASE } = CFG.gemini;
const CODEX = register('codex', { label: 'Codex', ...CODEX_BASE, codexHome: CODEX_HOME }, { CODEX_HOME });
const GEMINI = register('gemini', { label: 'Gemini', ...GEMINI_BASE, ghome: null });
const GBRAIN = localPath(GEMINI.brainDir);
GEMINI.brain = GBRAIN;
// 第二個以後的 Codex／Gemini 帳號（config codex.accounts、gemini.accounts：[{ id, label, home }]）。指令、參數照第一個帳號。
// Codex：各帳號自己的 CODEX_HOME（登入、設定、對話都在裡面）。
// Gemini（agy）：資料一律放 $HOME/.gemini、權杖預設放鑰匙圈（名稱固定，跟 HOME 無關）→ 換 HOME＋權杖改存檔案，才不會蓋掉第一個帳號的登入。
const GEM_FILE_TOKEN = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE';
function addCodexEntry(x) {
  const home = localPath(x.home);
  if (!home) throw new Error('Codex 帳號 ' + x.id + ' 沒寫 home');
  return register('codex', { ...CODEX_BASE, deviceAuth: true, ...x, label: String(x.label || x.id), codexHome: home, extra: true }, { CODEX_HOME: home });
}
function addGeminiEntry(x) {
  const home = localPath(x.home);
  if (!home) throw new Error('Gemini 帳號 ' + x.id + ' 沒寫 home');
  const e = register('gemini', { ...GEMINI_BASE, mcpConfigFile: undefined, settingsFile: undefined, loginFile: undefined, ...x,
    label: String(x.label || x.id), ghome: home, extra: true }, { HOME: home, [GEM_FILE_TOKEN]: '1' });
  e.brain = path.join(home, '.gemini', 'antigravity-cli', 'brain');
  return e;
}
for (const x of Array.isArray(_cxMore) ? _cxMore : []) addCodexEntry(x);
for (const x of Array.isArray(_gmMore) ? _gmMore : []) addGeminiEntry(x);
const ofKind = k => Object.values(ACCOUNTS).filter(a => a.provider === k);
const codexHomeOf = a => a?.codexHome || CODEX_HOME;
const gemBase = a => a?.ghome || HOME; // Gemini 帳號的「家目錄」：第一個帳號＝真的家目錄
const gemBrain = a => a?.brain || GBRAIN;
const GEMINI_MCP_OF = a => a?.ghome ? path.join(a.ghome, '.gemini', 'config', 'mcp_config.json') : localPath(GEMINI.mcpConfigFile || '~/.gemini/config/mcp_config.json');
const gemSettingsOf = a => a?.ghome ? path.join(a.ghome, '.gemini', 'antigravity-cli', 'settings.json') : localPath(GEMINI.settingsFile || '~/.gemini/antigravity-cli/settings.json');
function available(a) {
  if (!a || a.enabled === false) return false;
  return a.provider === 'claude' ? !!a.cmd || usableDir(a.cfg) : !!a.cmd;
}
const canLaunch = a => !!(TMUX && available(a) && a.cmd);
const X = CODEX.id, G = GEMINI.id;
const defaultClaude = () => canLaunch(ACCTS[CFG.claude.defaultAccountId]) ? CFG.claude.defaultAccountId : Object.keys(ACCTS).find(id => canLaunch(ACCTS[id]));
// 主帳號可以選任何一家：設定頁選的（prefs.mainAccountId）＞ config mainAccountId；都沒選（或那個帳號現在不能開）＝照舊用 Claude 預設帳號
function mainSetId() {
  const p = prefs().mainAccountId, id = typeof p === 'string' && p ? p : CFG.mainAccountId;
  return typeof id === 'string' && Object.hasOwn(ACCOUNTS, id) && canLaunch(ACCOUNTS[id]) ? id : null;
}
const defaultAccount = () => mainSetId() || defaultClaude() || Object.keys(ACCOUNTS).find(id => canLaunch(ACCOUNTS[id]));
// 用量：選了主帳號就把它那列排第一（沒選照設定檔順序）
function mainFirst(rows) {
  const id = mainSetId(), lb = id && ACCOUNTS[id].label;
  return lb ? [...rows.filter(r => r.name === lb), ...rows.filter(r => r.name !== lb)] : rows;
}
const validKey = key => {
  const [id, sid, extra] = String(key || '').split(':');
  return available(ACCOUNTS[id]) && extra === undefined && /^[\w.-]{1,120}$/.test(sid || '');
};
const WORKSPACES = CFG.workspaces.map(w => ({ ...w, path: localPath(w.path) }));
const workspaces = () => WORKSPACES.filter(w => usableDir(w.path));
const defaultWorkspace = () => workspaces().find(w => w.id === CFG.defaultWorkspaceId) || workspaces()[0];
function sectionOf(cwd) {
  if (!cwd) return '';
  const matching = WORKSPACES.filter(w => cwd === w.path || cwd.startsWith(w.path + path.sep))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (matching && !matching.ungrouped && !CFG.ui.groupByFolder) return matching.label;
  const rel = path.relative(ROOT, cwd);
  if (!rel) return '';
  return rel && !rel.startsWith('..' + path.sep) && rel !== '..' ? rel.split(path.sep)[0] : path.basename(cwd);
}

const APP_NAME = String(CFG.ui.appName || 'BridgeCLI');
const SW = path.join(DIR, 'push', 'sw.js');
let push = null;
if (CFG.push.enabled !== false && accessible(SW)) {
  try {
    const module = await import(pathToFileURL(path.join(DIR, 'push', 'push.mjs')).href);
    await module.initPush(localPath(CFG.push.dataDir) || path.join(DATA, 'push'));
    push = module;
  } catch (err) { console.warn('推播停用：' + err.message); }
}

function readOptional(file) {
  if (!file) return '';
  try { return fs.readFileSync(file, 'utf8').trim(); }
  catch (err) { console.warn(`無法讀取設定指定的檔案：${file}（${err.code}）`); return ''; }
}
const pwFile = localPath(CFG.auth.passwordFile);
const loginFile = localPath(CFG.auth.tailscaleLoginsFile);
const PW = (pwFile ? readOptional(pwFile) : '') || (process.env[CFG.auth.passwordEnv] || '');
const TOKEN = PW ? crypto.createHash('sha256').update('bridgecli:' + PW).digest('hex') : '';
const allowedLogins = new Set([...CFG.auth.tailscaleAllowedLogins, ...readOptional(loginFile).split(/\r?\n/)].map(s => s.trim()).filter(Boolean));
function directLocal(req) {
  const h = req.headers;
  return req.socket.remoteAddress === '127.0.0.1' &&
    !Object.keys(h).some(k => k === 'forwarded' || k.startsWith('x-forwarded-') || k.startsWith('tailscale-')) &&
    /^(127\.0\.0\.1|localhost)(?::\d+)?$/i.test(h.host || '');
}
function sameSecret(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function authed(req) {
  if (directLocal(req)) return true;
  const h = req.headers;
  if (req.socket.remoteAddress === '127.0.0.1' && allowedLogins.has(h['tailscale-user-login'])) return true;
  const m = (h.cookie || '').match(/(?:^|;\s*)bt=([a-f0-9]{64})/);
  return !!TOKEN && !!m && sameSecret(m[1], TOKEN);
}

// ---------- tmux ----------
// 同一輪的畫面、存檔和外部查詢共用上限。依輸入順序收結果。
function listLimit() {
  let active = 0;
  const queue = [];
  return async fn => {
    if (active < 6) active++;
    else await new Promise(resolve => queue.push(resolve));
    try { return await fn(); }
    finally { if (queue.length) queue.shift()(); else active--; }
  };
}
async function socketPanes(sock, strict = false) {
  const { stdout } = await run(TMUX, ['-S', sock, 'list-panes', '-a', '-F', '#{session_name}|||#{pane_id}|||#{pane_pid}'], { timeout: 2000 });
  if (TRIAL && strict && !stdout.trim()) throw new Error(TRIAL_NO);
  return stdout.split('\n').flatMap(line => {
    const [sess, pane, pid] = line.split('|||');
    if (TRIAL && strict && line && (!sess || !/^%\d+$/.test(pane) || !/^\d+$/.test(pid) || +pid <= 1 || line.split('|||').length !== 3)) throw new Error(TRIAL_NO);
    if (!(+pid > 1) || [LOGIN_PREFIX, ...(CFG.tmux.hiddenSessionPrefixes || [])].some(prefix => sess.startsWith(prefix))) return [];
    return [{ sock, sess, pane, pid: +pid }];
  });
}
function trialMissing(e) {
  if (e.code !== 'ENOENT') throw e;
  return [];
}
async function tmuxPanes(limit = listLimit(), strict = false) {
  if (TRIAL && strict && !TMUX) throw new Error(TRIAL_NO);
  if (!TMUX) return [];
  const extra = CFG.tmux.additionalSockets.map(localPath);
  // 終端機用 bridgecli-run 開的對話各有自己的 tmux 伺服器（名字開頭 bridgecli-run-），手機也看得到
  const prefixes = Array.isArray(CFG.tmux.scanSocketPrefixes) ? CFG.tmux.scanSocketPrefixes.filter(x => typeof x === 'string' && x) : [];
  if (CFG.tmux.scanSocketDirectory || prefixes.length) {
    for (const name of (await fsp.readdir(SOCKDIR).catch(TRIAL && strict ? trialMissing : () => [])).sort())
      if (CFG.tmux.scanSocketDirectory || prefixes.some(x => name.startsWith(x))) extra.push(path.join(SOCKDIR, name));
  }
  const sockets = [...new Set([SOCKET, ...extra])];
  if (TRIAL && strict) return (await Promise.all(sockets.map(sock => limit(async () => {
    try { await fsp.lstat(sock); } catch (e) { return trialMissing(e); }
    return socketPanes(sock, true);
  })))).flat();
  const results = await Promise.all(sockets.map(sock => limit(() => socketPanes(sock)).catch(() => [])));
  const byPid = new Map();
  for (const t of results.flat()) if (!byPid.has(t.pid)) byPid.set(t.pid, t);
  return [...byPid.values()];
}
async function psChildren() {
  const { stdout } = await run('ps', ['-axo', 'pid=,ppid='], { maxBuffer: 8e6 });
  const kids = new Map();
  for (const l of stdout.split('\n')) {
    const [pid, ppid] = l.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  return kids;
}
function descendants(kids, pid) {
  const out = new Set([pid]), st = [pid]; // CLI 也可能直接取代 pane 程序
  while (st.length) { const p = st.pop(); for (const c of kids.get(p) || []) if (!out.has(c)) { out.add(c); st.push(c); } }
  return out;
}
const tm = (t, args, opt = {}) => {
  if (TRIAL && trialTargets.has(t) && ['send-keys', 'paste-buffer', 'resize-window'].includes(args[0]))
    return recheckTrial(t).then(() => run(TMUX, ['-S', t.sock, ...args], { timeout: 3000, ...opt }));
  return run(TMUX, ['-S', t.sock, ...args], { timeout: 3000, ...opt });
};
async function capture(t, lines = 40) {
  try { return (await tm(t, ['capture-pane', '-p', '-t', t.pane, '-S', String(-lines)])).stdout; } catch { return ''; }
}

// 一個 socket 一次抓完，保留原本兩種 -S 範圍。分隔失敗或窗格剛關閉就逐個讀。
async function listScreens(targets, limit) {
  const groups = new Map(), screens = new Map();
  for (const [t, long] of targets) {
    if (!groups.has(t.sock)) groups.set(t.sock, []);
    for (const lines of long ? [14, 40] : [14]) groups.get(t.sock).push({ t, lines });
    screens.set(t, {});
  }
  await Promise.all([...groups.values()].map(group => limit(async () => {
    if (group.length > 1) {
      const mark = crypto.randomBytes(16).toString('hex');
      const args = group.flatMap(({ t, lines }, i) => [
        ...(i ? [';', 'display-message', '-p', mark, ';'] : []),
        'capture-pane', '-p', '-t', t.pane, '-S', String(-lines),
      ]);
      try {
        const { stdout } = await tm(group[0].t, args, { maxBuffer: 16e6 });
        const parts = stdout.split(mark + '\n');
        if (parts.length === group.length) {
          group.forEach(({ t, lines }, i) => { screens.get(t)[lines] = parts[i]; });
          return;
        }
      } catch { }
    }
    for (const { t, lines } of group) screens.get(t)[lines] = await capture(t, lines);
  })));
  return screens;
}
// Claude 回完話，輸入框裡常有一句灰字的建議下一句（prompt suggestion）→ 網頁做成一顆按鈕，點了只填進輸入框、不送出。
// 這句只在畫面上（存檔、設定都沒有），所以讀「現在看得到」的畫面、帶顏色（capture-pane -e）：
// 找畫面最下面的輸入框（上一行是 ─ 框線、這行是「❯ 」），❯ 後面的字全部是灰字（ESC[2m）才算建議；
// 有一般顏色的字＝使用者自己在終端機打的，不算；剛開對話時的「Try "…"」是固定示範字，也不算。
// 實測 2.1.347：建議是「❯ 」＋ ESC[2m 字 ESC[0m；自己打的字沒有 ESC[2m；清掉自己打的字後建議會再出現。
const SUGGEST_SGR = /\x1b\[([0-9;]*)m/g;
function suggestDim(line, dim = false) { // 回傳 { text, plain, dim }：text＝灰字部分，plain＝有沒有一般顏色的字，dim＝這行結束時還是不是灰字（tmux 折行時下一行不會再寫一次灰字碼）
  let text = '', plain = false, last = 0;
  const eat = s => { for (const ch of s) { if (dim) text += ch; else if (/\S/.test(ch) && ch !== ' ') plain = true; else text += ch; } };
  for (const m of line.matchAll(SUGGEST_SGR)) {
    eat(line.slice(last, m.index)); last = m.index + m[0].length;
    for (const c of (m[1] || '0').split(';')) { if (c === '2') dim = true; else if (c === '0' || c === '' || c === '22') dim = false; }
  }
  eat(line.slice(last));
  return { text, plain, dim };
}
function promptSuggestion(scr) {
  const lines = String(scr || '').replace(/\r/g, '').split('\n'), bare = l => l.replace(SUGGEST_SGR, '');
  while (lines.length && !bare(lines[lines.length - 1]).trim()) lines.pop();
  let at = -1;
  for (let i = lines.length - 1; i >= Math.max(1, lines.length - 12); i--) if (/^\s*❯[  ]/.test(bare(lines[i])) || /^\s*❯$/.test(bare(lines[i]))) { at = i; break; }
  if (at < 1 || !/^\s*─/.test(bare(lines[at - 1]))) return '';
  const first = suggestDim(lines[at].slice(lines[at].indexOf('❯') + 1));
  if (first.plain) return '';
  let out = first.text, dim = first.dim;
  for (let i = at + 1; i < lines.length && !/^\s*─/.test(bare(lines[i])); i++) { // 太長折行：下一行也要全是灰字
    const x = suggestDim(lines[i], dim);
    if (x.plain) return '';
    if (!x.text.trim()) break;
    out += (/^\s/.test(bare(lines[i])) ? ' ' : '') + x.text; dim = x.dim;
  }
  out = out.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
  if (!out || /^Try "/.test(out) || out.length > 500) return '';
  return out;
}
// 只認終端機真的跳出選單的樣子；AI 回覆裡的「要不要…？」不算（誤判成等你）
const WAIT_RE = /[❯›]\s*1\.\s|^\s*>\s*1\.\s+Yes\b|Run this command\?|Requesting permission for|Esc to cancel|\(y\/n\)|^\s*[│|]?\s*(Do you want to|Would you like to|Allow [^\n]*\?)/m;
// Codex 有新版時一開就跳全螢幕更新提示（Update available …／› 1. Update now／2. Skip…），
// 這時貼字會被吃掉、Enter 還會選到 Update → 看到就按 Esc（＝Skip），絕不選 Update。
// 只看終端機「現在看得到」的畫面（Codex 用備用畫面，沒有捲動紀錄）；有輸入框（Ask Codex）就不是在問更新。
const CODEX_UPDATE_RE = /Update available\b[^\n]*\n[\s\S]{0,600}?Update now[\s\S]{0,300}?\bSkip\b/;
const codexUpdatePrompt = scr => CODEX_UPDATE_RE.test(scr) && !/Ask Codex/.test(scr);
async function skipCodexUpdate(t) {
  let pressed = false;
  for (let i = 0; i < 4; i++) {
    let vis = ''; try { vis = (await tm(t, ['capture-pane', '-p', '-t', t.pane])).stdout; } catch { return pressed; }
    if (!codexUpdatePrompt(vis)) return pressed;
    await tm(t, ['send-keys', '-t', t.pane, 'Escape']).catch(() => {});
    pressed = true;
    await sleep(700);
  }
  return pressed;
}
// 接回舊對話（-r）時，Claude 可能先問「Resuming the full session uses a lot of your usage limits」
// ❯ 1. Resume from summary (instant, recommended)／2. Resume full session as-is → 沒人選就一直停在這裡。
// 只認「現在看得到的畫面」最後一段：同時有「Resume from summary」這個編號選項、和寫著 full session 的編號選項才算；
// 選項下面如果已經是輸入框（❯ 空行、for shortcuts），那是對話內容裡引用到的字，不算。
const RESUME_CHOICE = (() => { const v = CFG.claude?.resumeChoice; return v === false || v === 'off' ? 'off' : v === 'full' ? 'full' : 'summary'; })();
const RESUME_OPT = /^[\s│|]*(?:[❯›>]\s*)?(\d)[.)]\s+(.+?)\s*[│|]?\s*$/;
function resumeChoiceMenu(scr) {
  const lines = String(scr || '').split('\n').filter(l => l.trim()).slice(-14);
  let sum = '', full = '', last = -1;
  lines.forEach((l, i) => {
    const m = l.match(RESUME_OPT);
    if (!m) return;
    if (/^Resume from summary\b/i.test(m[2])) { sum = m[1]; last = i; }
    else if (/\bfull session\b/i.test(m[2])) { full = m[1]; last = i; }
  });
  if (!sum || !full || sum === full) return null;
  if (!lines.some(l => /\bfull session\b/i.test(l)) || !lines.some(l => /Resume from summary/i.test(l))) return null;
  const after = lines.slice(last + 1);
  if (after.some(l => /^[\s│|]*[❯>]\s*[│|]?\s*$/.test(l) || /for shortcuts|bypass permissions|accept edits/i.test(l))) return null;
  return { summary: sum, full };
}
// 「This session belongs to another account」選單（退出／換登入／複製到目前帳號）：只認畫面最後一段、還沒變成輸入框的
function otherAcctScreen(scr) {
  const lines = String(scr || '').split('\n').filter(l => l.trim()).slice(-14);
  const i = lines.findIndex(l => /belongs to another account/i.test(l));
  if (i < 0) return false;
  const after = lines.slice(i + 1);
  if (after.some(l => /^[\s│|]*[❯>]\s*[│|]?\s*$/.test(l) || /for shortcuts|bypass permissions|accept edits/i.test(l))) return false;
  return after.some(l => /Change login|Copy to .+ and continue|Exit Claude Code/i.test(l));
}
// 看到就照設定按（預設選摘要）；按了數字還在就再按 Enter 確認。回傳選了哪個（'summary'／'full'），沒看到回 ''
async function answerResumeChoice(t, choice = RESUME_CHOICE) {
  if (choice === 'off') return '';
  let picked = '';
  for (let i = 0; i < 3; i++) {
    let vis = ''; try { vis = (await tm(t, ['capture-pane', '-p', '-t', t.pane])).stdout; } catch { return picked; }
    const menu = resumeChoiceMenu(vis);
    if (!menu) return picked;
    if (picked) await tm(t, ['send-keys', '-t', t.pane, 'Enter']).catch(() => {});
    else await tm(t, ['send-keys', '-t', t.pane, menu[choice]]).catch(() => {});
    picked = choice;
    await sleep(700);
  }
  return picked;
}
// 自動選過的對話：在 /api/msgs 對話裡插一行小字（存 dataDir/resume-notes.json，伺服器重開也還在）
const RESUME_NOTE_TEXT = { summary: '自動從摘要接回', full: '自動整段接回' };
function resumeNotesAll() { return readJSON(path.join(DATA, 'resume-notes.json'), {}); }
function resumeNoteAdd(key, choice) {
  const all = resumeNotesAll();
  (all[key] ||= []).push({ t: RESUME_NOTE_TEXT[choice] || RESUME_NOTE_TEXT.summary, ts: new Date().toISOString() });
  all[key] = all[key].slice(-5);
  const keys = Object.keys(all); for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete all[k];
  try { fs.mkdirSync(DATA, { recursive: true }); writeJSONAtomic(path.join(DATA, 'resume-notes.json'), all, { indent: 1 }); } catch (e) { console.error('接回小字存不進去', e.message); }
}
function withResumeNotes(key, items) {
  const notes = resumeNotesAll()[key];
  if (!notes?.length) return items;
  const out = items.slice(), first = items.length ? Date.parse(items[0].ts || '') : NaN;
  for (const n of notes) {
    const at = Date.parse(n.ts);
    if (!isNaN(first) && at < first) continue; // 太舊、已經捲出畫面範圍的不放
    let i = out.findIndex(x => Date.parse(x.ts || '') > at);
    if (i < 0) i = out.length;
    out.splice(i, 0, { r: 'note', t: n.t, ts: n.ts });
  }
  return out;
}
async function paste(t, text) {
  if (TRIAL && trialTargets.has(t)) await recheckTrial(t);
  const buf = 'bridge-' + crypto.randomBytes(4).toString('hex');
  await new Promise((res, rej) => {
    const p = spawn(TMUX, ['-S', t.sock, 'load-buffer', '-b', buf, '-']);
    p.on('error', rej);
    p.on('close', c => c === 0 ? res() : rej(new Error('load-buffer ' + c)));
    p.stdin.end(text);
  });
  await tm(t, ['paste-buffer', '-p', '-d', '-b', buf, '-t', t.pane]);
  await sleep(350);
  await tm(t, ['send-keys', '-t', t.pane, 'Enter']);
}

// ---------- 對話存檔 ----------
const slug = cwd => cwd.replace(/[^A-Za-z0-9]/g, '-');
const pathCache = new Map();
async function transcriptPath(acct, sid, cwd) {
  const k = acct + ':' + sid;
  if (pathCache.has(k)) return pathCache.get(k);
  const base = path.join(ACCTS[acct].cfg, 'projects');
  let p = path.join(base, slug(cwd || ''), sid + '.jsonl');
  if (!fs.existsSync(p)) {
    p = null;
    for (const d of await fsp.readdir(base).catch(() => [])) {
      const q = path.join(base, d, sid + '.jsonl');
      if (fs.existsSync(q)) { p = q; break; }
    }
  }
  if (p) pathCache.set(k, p);
  return p;
}
async function readTail(file, bytes) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    let s = buf.toString('utf8');
    if (start > 0) s = s.slice(s.indexOf('\n') + 1);
    return s;
  } finally { await fh.close(); }
}
// 同一個檔的尾巴：大小和修改時間都沒變就不再讀（清單每幾秒刷一次，記憶條和標題都要讀同一段）
const tailCache = new Map();
async function cachedTail(file, bytes) {
  const st = await fsp.stat(file), k = file + ':' + bytes, c = tailCache.get(k);
  if (c && c.mtime === st.mtimeMs && c.size === st.size) return c.text;
  const text = await readTail(file, bytes);
  tailCache.delete(k);
  tailCache.set(k, { mtime: st.mtimeMs, size: st.size, text });
  if (tailCache.size > 100) tailCache.delete(tailCache.keys().next().value); // 只留最近 100 份
  return text;
}
// 存檔文字裡某個字串欄位的值（"key":"…"）：預設拿最後一個，last=false 拿第一個；找不到回 undefined
function jsonStr(text, key, last = true) {
  const all = [...text.matchAll(new RegExp('"' + key + '":"((?:[^"\\\\]|\\\\.)*)"', 'g'))];
  const m = last ? all.pop() : all[0];
  return m ? JSON.parse('"' + m[1] + '"') : undefined;
}
// 對話右上角的模型按鈕：Claude 存檔最後一則 assistant 的 message.model（<synthetic> 這種不算）
// claude-opus-5-5 → Opus 5.5、claude-sonnet-4-5-20250929 → Sonnet 4.5、claude-3-5-haiku-20241022 → Haiku 3.5
function modelLabel(id) {
  const m = String(id || '').toLowerCase().replace(/\[.*?\]/g, '').replace(/-\d{8}$/, '');
  const fam = (m.match(/opus|sonnet|haiku|fable/) || [])[0];
  if (!fam) return '';
  const ver = (m.match(/\d+/g) || []).slice(0, 2).join('.');
  return fam[0].toUpperCase() + fam.slice(1) + (ver ? ' ' + ver : '');
}
async function lastModel(file) {
  let text = '';
  try { text = await cachedTail(file, 512 * 1024); } catch { return ''; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"assistant"') || !l.includes('"model"')) continue;
    try { const j = JSON.parse(l), m = j?.message?.model; if (j.type === 'assistant' && typeof m === 'string' && /^claude-/.test(m)) return m; } catch { }
  }
  return '';
}
// 思考深度（/effort）。Claude 存檔每則 assistant 頂層有 "effort":"high"（也有 perTurnEffort）；從最後往前找第一個
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// 自動壓縮設定（Claude）
// 壓縮時機（窗口）：在對話裡打 /autocompact <值>，正在跑的對話馬上吃到；CLI 自己存進 settings.json 的 modelSettings.<模型>.autoCompactWindow（這個帳號、這個模型的所有對話）
// 開／關：settings.json 頂層 autoCompactEnabled（CLI 只有 /config 能切、沒有指令），伺服器直接合併寫入；正在跑的對話也馬上吃到
// 只能在開對話時單獨設（--autocompact、DISABLE_AUTO_COMPACT），開著的對話沒辦法只改自己 → 畫面寫清楚會套用到哪些帳號
const COMPACT_WINDOWS = ['auto', '200k', '350k', '500k', '1m'];
async function lastEffort(file) {
  let text = '';
  try { text = await cachedTail(file, 512 * 1024); } catch { return ''; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"assistant"') || !l.includes('ffort"')) continue;
    try { const j = JSON.parse(l); if (j.type !== 'assistant') continue; const e = j.effort || j.perTurnEffort; if (EFFORTS.includes(e)) return e; } catch { }
  }
  return '';
}
const SKIP_RE = /^(<task-notification|<command-|<local-command|<cross-session|Base directory for this skill|This session is being continued|Another Claude session sent|Caveat:|\[Request interrupted|Stop hook feedback)/;
const TOOL_ZH = { Bash: '執行指令', Read: '讀檔', Edit: '改檔', Write: '寫檔', Agent: '派子助手', Task: '派子助手', WebSearch: '上網查', WebFetch: '看網頁', Skill: '讀技能', ToolSearch: '載入工具', Artifact: '發布網頁', ArtifactData: '讀寫頁面資料' };
// 外掛工具（瀏覽器、電腦操作、視窗管理…）原本顯示英文原名，改成中文
Object.assign(TOOL_ZH, { Grep: '搜檔案內容', Glob: '找檔案', TodoWrite: '更新待辦', AskUserQuestion: '問你', SendMessage: '傳訊息給別的視窗', ListAgents: '查有哪些視窗', Monitor: '等背景工作', TaskStop: '停背景工作', TaskOutput: '看背景工作', ReadNotifications: '讀通知', ScheduleWakeup: '排時間叫醒', CronCreate: '排定時工作', CronDelete: '刪定時工作', CronList: '看定時工作', SendUserFile: '傳檔給你', ArtifactComments: '看頁面留言', NotebookEdit: '改筆記本檔', EnterPlanMode: '進規劃模式', ExitPlanMode: '交規劃' });
const MCP_ZH = [
  [/Claude_Browser|claude-in-chrome/, '用瀏覽器', { navigate: '開網頁', computer: '操作網頁', browser_batch: '連續操作網頁', javascript_tool: '在網頁裡查資料', find: '找網頁上的東西', read_page: '讀網頁', get_page_text: '讀網頁文字', form_input: '填網頁欄位', screenshot: '截網頁畫面', tabs_create: '開新分頁', tabs_create_mcp: '開新分頁', tabs_close: '關分頁', tabs_close_mcp: '關分頁', tabs_context: '看分頁', tabs_context_mcp: '看分頁', resize_window: '調網頁大小', preview_start: '開網頁', read_console_messages: '看網頁錯誤', read_network_requests: '看網頁連線', select_browser: '換 Chrome', list_connected_browsers: '看接了哪些 Chrome', upload_image: '上傳圖片', file_upload: '上傳檔案' }],
  [/computer-use/, '操作電腦', { screenshot: '截電腦畫面', app_screenshot: '截 App 畫面', request_access: '要求操作 App', open_application: '開 App' }],
  [/ccd_session_mgmt|ccd_session$/, '管理視窗', { set_session_title: '改視窗標題', send_message: '傳訊息給別的視窗', list_sessions: '查視窗', get_session: '查視窗', start_session: '開新視窗', archive_session: '收起視窗', set_remote_control: '開關手機遠端' }],
  [/ccd_sidebar/, '整理側邊欄', {}],
  [/ccd_directory/, '換工作資料夾', {}],
  [/iOS_Simulator/, '操作 iPhone 模擬器', {}],
  [/scheduled-tasks/, '排程', {}],
  [/DaVinci/, '操作 DaVinci', {}],
  [/^e35464ba/, '生圖生片平台', {}],
  [/^03c7c1f5/, 'Gmail', {}],
  [/^d02bf85d/, 'Google 雲端硬碟', {}],
  [/^33a80efa/, 'Trello', {}],
  [/terminal$/, '終端機', {}],
];
function toolName(raw) {
  if (TOOL_ZH[raw]) return TOOL_ZH[raw];
  const m = /^mcp__(.+?)__(.+)$/.exec(raw || '');
  if (!m) return raw || '';
  const hit = MCP_ZH.find(([re]) => re.test(m[1]));
  if (!hit) return '用外掛工具';
  return hit[2][m[2]] || hit[1];
}
function toolDesc(b) {
  const i = b.input || {};
  let d = i.description || i.action_summary || i.query || i.file_path || '';
  if (!d && Array.isArray(i.actions)) d = i.actions.map(a => a?.input?.action_summary).filter(Boolean)[0] || '';
  if (!d && typeof i.url === 'string' && /^https?:/.test(i.url)) { try { d = new URL(i.url).host; } catch { } }
  const name = toolName(b.name);
  return d ? `${name}：${String(d).split('/').slice(-2).join('/').slice(0, 60)}` : name;
}
function clean(t) {
  return t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<pasted_content[^>]*>|<\/pasted_content[^>]*>/g, '').trim();
}
function parse(text) {
  const items = [];
  const files = new Set();
  items.files = files;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let j; try { j = JSON.parse(line.length > 200000 ? line.replace(/"data":"[A-Za-z0-9+\/=]{2000,}"/g, '"data":""') : line); } catch { continue; }
    if (j.isSidechain) continue;
    const ts = j.timestamp;
    // Claude 做事中途收到的話，
    // 紀錄裡不是一般的使用者訊息，而是 queued_command 附件 → 也當成「我說的」，排在它真正被讀到的位置
    if (j.type === 'attachment' && j.attachment?.type === 'queued_command' && (j.attachment.commandMode || 'prompt') === 'prompt') {
      const t = clean(String(j.attachment.prompt || ''));
      if (t && !SKIP_RE.test(t)) items.push({ r: 'me', t, ts });
      continue;
    }
    if (j.type === 'user') {
      if (j.isMeta || j.isCompactSummary || j.isVisibleInTranscriptOnly) continue; // 壓縮摘要不是使用者講的話
      const ct = j.message?.content;
      const texts = typeof ct === 'string' ? [ct] : Array.isArray(ct) ? ct.filter(b => b.type === 'text').map(b => b.text) : [];
      const t = clean(texts.join('\n'));
      if (!t || SKIP_RE.test(t) || /^[\s\S]{0,400}This session is being continued from a previous conversation/.test(t)) continue;
      items.push({ r: 'me', t, ts });
    } else if (j.type === 'assistant') {
      for (const b of j.message?.content || []) {
        if (b.type === 'text' && b.text.trim()) {
          const last = items[items.length - 1];
          if (last && last.r === 'ai' && last.mid === j.message.id) last.t += '\n\n' + b.text.trim();
          else items.push({ r: 'ai', t: b.text.trim(), ts, mid: j.message.id });
          if (claudeQuotaError(j, b.text)) items.at(-1).err = 'quota';
        } else if (b.type === 'tool_use') {
          if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(b.name) && b.input?.file_path) files.add(b.input.file_path);
          const last = items[items.length - 1];
          if (last && last.r === 'tool') { last.n++; last.d = toolDesc(b); last.ts = ts; }
          else items.push({ r: 'tool', n: 1, d: toolDesc(b), ts });
        }
      }
    }
  }
  return items;
}
const parseCache = new Map(); // file -> {mtime,size,bytes,items}
// 改了哪些檔：Claude 存檔很大，改檔紀錄常在 1MB 之前，所以另外掃最後 6MB，只找字串不整行解析
const filesCache = new Map();
async function changedFiles(file) {
  const st = await fsp.stat(file);
  const c = filesCache.get(file);
  if (c && c.size === st.size) return c.files;
  const txt = await readTail(file, 6 * 1024 * 1024);
  const out = new Set();
  const re = /"name":"(?:Edit|Write|MultiEdit|NotebookEdit)","input":\{/g;
  let m;
  while ((m = re.exec(txt))) {
    const seg = txt.slice(m.index, m.index + 600);
    const f = seg.match(/"file_path":"((?:[^"\\]|\\.)*)"/);
    if (f) { try { out.add(JSON.parse('"' + f[1] + '"')); } catch { } }
  }
  const files = [...out].slice(-50);
  filesCache.set(file, { size: st.size, files });
  return files;
}
// 對話的第一句（從檔頭讀，不受尾巴長度影響），當沒取名時的標題
// 只快取成功讀完的值，包括空標題和沒有用量的紀錄。
function fileValue(read) {
  const cache = new Map();
  return async file => {
    const { mtimeMs, size } = await fsp.stat(file);
    const c = cache.get(file);
    if (c && c.mtimeMs === mtimeMs && c.size === size) return c.value;
    const value = await read(file);
    cache.set(file, { mtimeMs, size, value });
    if (cache.size > 512) cache.delete(cache.keys().next().value);
    return value;
  };
}
const readFirstPrompt = fileValue(async file => {
  let v = '';
  const fh = await fsp.open(file, 'r');
  try { const buf = Buffer.alloc(256 * 1024); const { bytesRead } = await fh.read(buf, 0, buf.length, 0); const txt = buf.toString('utf8', 0, bytesRead); v = (parse(txt.slice(0, txt.lastIndexOf('\n') + 1)).find(i => i.r === 'me')?.t || '').replace(/\s+/g, ' ').slice(0, 40); }
  finally { await fh.close(); }
  return v;
});
async function firstPrompt(file) {
  return readFirstPrompt(file).catch(() => '');
}
// 讀存檔尾巴＋解析，檔案沒變（大小、修改時間）就用上次的結果；prefix 分開三種 CLI 的快取
const cachedItems = (prefix, parser) => async (file, bytes) => {
  const st = await fsp.stat(file);
  const k = prefix + file + ':' + bytes, c = parseCache.get(k);
  if (c && c.mtime === st.mtimeMs && c.size === st.size) return c.items;
  const items = parser(await readTail(file, bytes));
  parseCache.set(k, { mtime: st.mtimeMs, size: st.size, items });
  return items;
};
const messages = cachedItems('', parse);

// ---------- Codex ----------
// 互動式 Codex（codex-tui）的存檔由 app-server 常駐程式開著；用「資料夾＋開始時間」對回 tmux 裡的那個 codex。
const resumedCodex = new Map(); // tmux 視窗名 -> 重開的 Codex 對話編號（重開後還沒講話前，存檔對不上時用）
const rolloutPathCache = new Map();
const readRolloutMeta = fileValue(async file => {
  // 第一行很長（內含整份系統說明），只取開頭 16KB 用字串找欄位
  const fh = await fsp.open(file, 'r'); const buf = Buffer.alloc(16384);
  const { bytesRead } = await fh.read(buf, 0, buf.length, 0).finally(() => fh.close());
  const head = buf.toString('utf8', 0, bytesRead);
  const g = k => jsonStr(head, k, false) ?? '';
  const m = { id: g('id') || g('session_id'), cwd: g('cwd'), originator: g('originator'), ts: Date.parse(g('timestamp')) };
  return m.id ? m : null;
});
async function rolloutMeta(file) {
  return readRolloutMeta(file).catch(() => null);
}
// Codex 出錯（額度用完、模型不支援…）只寫在 task_complete 的 error 裡、終端機印「■ …」，聊天畫面原本看不到
// → 翻成一句中文，當成 AI 那邊的一則、標 err（網頁用紅字）
function codexErrText(msg) {
  const m = String(msg || '').replace(/\s+/g, ' ').trim();
  if (!m) return '';
  if (/hit your usage limit|usage limit/i.test(m)) {
    const when = (m.match(/try again (?:at|in) (.+?)\.?$/i) || [])[1];
    return '⚠ Codex 額度用完了，這句沒有回應。' + (when ? `要等到 ${when} 才能再用。` : '');
  }
  return '⚠ Codex 出錯：' + m.slice(0, 300);
}
// 存檔沒寫到時（例如舊版 Codex），從終端機畫面抓最後一個「■ …」錯誤（太長會折成好幾行，接到空行為止）
function codexScreenErr(scr) {
  const lines = String(scr || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^\s*■\s+(.*)$/);
    if (!m) continue;
    let t = m[1];
    for (let k = i + 1; k < lines.length && /\S/.test(lines[k]) && !/^\s*[›>■─╭│]/.test(lines[k]); k++) t += ' ' + lines[k].trim();
    return /error|limit|failed|unable|not supported|denied|exceeded|try again/i.test(t) ? codexErrText(t) : '';
  }
  return '';
}
const CODEX_TOOL = { CommandExecution: '執行指令', FileChange: '改檔', McpToolCall: '用工具', Extension: '上網查', ImageView: '看圖', WebSearch: '上網查', SubAgentActivity: '派子助手' };
function parseCodex(text) {
  const items = [];
  const files = new Set();
  items.files = files;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const p = j.payload || {};
    if (j.type === 'event_msg' && ((p.type === 'task_complete' && p.error?.message) || (p.type === 'error' && p.message))) {
      const t = codexErrText(p.error?.message || p.message);
      const prev = items[items.length - 1];
      if (t && !(prev?.err && prev.t === t)) items.push({ r: 'ai', t, ts: j.timestamp, err: /usage_limit|usage limit/i.test((p.error?.codex_error_info || '') + ' ' + (p.error?.message || p.message)) ? 'quota' : 'error' });
      continue;
    }
    if (j.type !== 'event_msg' || p.type !== 'item_completed' || !p.item) continue;
    const it = p.item, ts = j.timestamp;
    const txt = (it.content || []).map(c => c.text || '').join('\n').trim();
    if (it.type === 'UserMessage') { if (txt) items.push({ r: 'me', t: txt, ts }); }
    else if (it.type === 'AgentMessage') { if (txt) items.push({ r: 'ai', t: txt, ts }); }
    else if (CODEX_TOOL[it.type]) {
      let d = CODEX_TOOL[it.type];
      if (it.type === 'CommandExecution') { const pc = it.parsed_cmd?.[0]; d += '：' + String(pc?.name || pc?.cmd || (it.command || []).slice(-1)[0] || '').slice(0, 60); }
      if (it.type === 'FileChange') Object.keys(it.changes || {}).forEach(f => files.add(f));
      if (it.type === 'FileChange') d += '：' + Object.keys(it.changes || {}).map(f => f.split('/').pop()).join('、').slice(0, 60);
      if (it.type === 'McpToolCall') d += '：' + (it.tool || '');
      if (it.type === 'Extension' && it.query) d += '：' + String(it.query).slice(0, 60);
      const last = items[items.length - 1];
      if (last && last.r === 'tool') { last.n++; last.d = d; last.ts = ts; } else items.push({ r: 'tool', n: 1, d, ts });
    }
  }
  return items;
}
const codexMessages = cachedItems('X', parseCodex);
// lsof 會把中文印成 \xe5\xb7… ，轉回來
const unLsof = x => Buffer.from(x.replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
async function procCwds(pids) {
  const out = new Map();
  if (!pids.length) return out;
  // 有程序剛退出時 lsof 可能回非零，其他 pid 的輸出仍可用。
  const { stdout = '' } = await run('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], CENV).catch(e => e);
  let pid;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (pid && line.startsWith('n')) out.set(pid, unLsof(line.slice(1)));
  }
  return out;
}
function cliProcess(commandLine, entry, fallback) {
  const names = new Set([fallback, path.basename(entry.cmd || ''), ...(entry.processNames || [])]);
  const first = commandLine.split(/\s+/)[0];
  return names.has(path.basename(first)) || !!entry.cmd && commandLine.startsWith(entry.cmd + ' ');
}
// 每個程序的編號、開始時間、指令。Codex、Gemini 共用；清單刷新時只跑一次（ps 傳進來）
async function psWithStart(kids = new Map(), strict = false) {
  const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,lstart=,command='], { maxBuffer: 8e6, ...CENV });
  if (TRIAL && strict && !stdout.trim()) throw new Error(TRIAL_NO);
  return stdout.split('\n').flatMap(l => {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (TRIAL && strict && l.trim() && !m) throw new Error(TRIAL_NO);
    if (!m) return [];
    const parent = +m[2];
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(+m[1]);
    const row = m[3].match(/^(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/);
    if (TRIAL && strict && (!row || !Number.isFinite(Date.parse(row[1])))) throw new Error(TRIAL_NO);
    return row ? [{ pid: m[1], start: Date.parse(row[1]), cmd: row[2] }] : [];
  });
}
// 程序的環境變數（只讀得到自己開的程序）：多帳號時用 CODEX_HOME／HOME 分出是哪個帳號開的
async function procEnv(pids, keys) {
  const out = new Map();
  if (!pids.length) return out;
  const pick = (text, k) => (text.match(new RegExp('(?:^|[\\s\\0])' + k + '=(.*?)(?=\\s[A-Za-z_][A-Za-z0-9_]*=|\\0|$)')) || [])[1];
  if (process.platform === 'linux') {
    for (const pid of pids) { try { const t = await fsp.readFile(`/proc/${pid}/environ`, 'utf8'); out.set(+pid, Object.fromEntries(keys.map(k => [k, pick(t, k)]).filter(x => x[1] !== undefined))); } catch { } }
    return out;
  }
  try {
    const { stdout } = await run('ps', ['-E', '-ww', '-o', 'pid=,command=', '-p', pids.join(',')], { maxBuffer: 16e6, ...CENV });
    for (const line of stdout.split('\n')) {
      const m = line.match(/^\s*(\d+)\s(.*)$/);
      if (m) out.set(+m[1], Object.fromEntries(keys.map(k => [k, pick(m[2], k)]).filter(x => x[1] !== undefined)));
    }
  } catch { }
  return out;
}
const underDir = (f, dir) => !!dir && (f === dir || f.startsWith(dir + path.sep));
// 這個程序是哪個帳號開的：環境變數指到哪個帳號的資料夾；讀不到就算第一個帳號
function acctOfEnv(list, env, key, homeOf) {
  const v = env?.[key];
  if (v) for (const a of list) if (a.extra && path.resolve(v) === path.resolve(homeOf(a))) return a;
  return list.find(a => !a.extra) || list[0];
}
function cliProcs(kind, panes, kids, rows) {
  const accts = ofKind(kind).filter(available), daemons = [], procs = [];
  const tui = new Map(), codex = kind === 'codex';
  if (accts.length && panes.length) for (const p of rows) {
    if (!accts.some(a => cliProcess(p.cmd, a, codex ? 'codex' : 'agy'))) continue;
    if (codex && /app-server/.test(p.cmd)) { daemons.push(p.pid); continue; }
    if (!codex || !/\sexec(\s|$)/.test(p.cmd)) tui.set(+p.pid, { start: p.start, cmd: p.cmd });
  }
  for (const p of panes) {
    for (const d of descendants(kids, p.pid)) if (tui.has(d)) { procs.push({ pid: d, start: tui.get(d).start, cmd: tui.get(d).cmd, t: p }); break; }
  }
  return { accts, daemons, procs, key: codex ? 'CODEX_HOME' : 'HOME', home: codex ? codexHomeOf : gemBase };
}
async function fillProcs(groups, limit, strict = false) {
  const multi = groups.filter(g => g.accts.length > 1 && g.procs.length);
  const ids = gs => [...new Set(gs.flatMap(g => g.procs.map(p => p.pid)))];
  const [cwds, envs] = await Promise.all([
    limit(() => procCwds(ids(groups))),
    limit(() => procEnv(ids(multi), multi.map(g => g.key))),
  ]);
  for (const { accts, procs, key, home } of groups) for (const p of procs) {
    p.cwd = cwds.get(p.pid) || '';
    if (TRIAL && strict && (!p.cwd || (accts.length > 1 && !envs.has(p.pid)))) throw new Error(TRIAL_NO);
    p.a = acctOfEnv(accts, envs.get(p.pid), key, home);
  }
}
async function singleGroup(kind, panes, kids) {
  const group = cliProcs(kind, panes, kids, await psWithStart());
  await fillProcs([group], listLimit());
  return group;
}
async function codexEntries(panes, kids, group, limit = listLimit(), ready, strict = false) {
  const { accts, daemons, procs } = group || await singleGroup('codex', panes, kids);
  if (!procs.length) return [];
  // 存檔在哪個帳號的 sessions 底下＝哪個帳號的對話
  const roots = await Promise.all(accts.map(async a => {
    const r = path.join(codexHomeOf(a), 'sessions');
    return { a, root: r, real: await fsp.realpath(r).catch(e => { if (TRIAL && strict && e.code !== 'ENOENT') throw e; return ''; }) };
  }));
  let threads = [];
  if (daemons.length) {
    try {
      const { stdout: lo } = await limit(() => run('lsof', ['-p', daemons.join(','), '-Fn'], { maxBuffer: 8e6, ...CENV }));
      const files = [...new Set([...lo.matchAll(/^n(.*\/rollout-[^\n]*\.jsonl)$/gm)].map(m => unLsof(m[1])))];
      threads = (await Promise.all(files.map(f => limit(async () => {
        const own = roots.find(r => underDir(f, r.root) || underDir(f, r.real));
        if (!own) return null;
        const m = await rolloutMeta(f);
        if (TRIAL && strict && !m) throw new Error(TRIAL_NO);
        return m && m.originator === 'codex-tui' ? { ...m, file: f, acct: own.a.id } : null;
      })))).filter(Boolean);
    } catch (e) { if (TRIAL && strict && e.code !== 'ENOENT') throw e; }
  }
  // 常駐程序的存檔與互動程序的 cwd 可同時查，配對前才需要等兩邊完成。
  await ready;
  procs.sort((a, b) => a.start - b.start);
  const out = [];
  for (const [i, p] of procs.entries()) {
    const mine = threads.filter(th => th.acct === p.a.id);
    // 主機重開後 resumedCodex（記在記憶體）就沒了：從命令列「resume <編號>」認回來，不然清單把它當「新對話」、
    // 開機自動叫醒又再開一個（同一個對話被重複開了 11 份，電腦變很慢）
    const rid = resumedCodex.get(p.t.sess) || (/\bresume\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(p.cmd || '') || [])[1];
    if (rid) {
      const ck = p.a.id + ':' + rid;
      if (!rolloutPathCache.has(ck)) rolloutPathCache.set(ck, await findRollout(rid, p.a));
      const f = rolloutPathCache.get(ck);
      const later = mine.filter(th => th.cwd === p.cwd && th.ts >= p.start - 5000 && th.id !== rid).sort((a, b) => b.ts - a.ts)[0];
      if (later) { out.push({ ...p, thread: later }); continue; } // 重開後又開了新對話（/new）
      if (f) { out.push({ ...p, thread: { id: rid, file: f, cwd: p.cwd, ts: p.start } }); continue; }
    }
    const next = procs.slice(i + 1).find(q => q.cwd === p.cwd && q.a === p.a);
    const cand = mine.filter(th => th.cwd === p.cwd && th.ts >= p.start - 5000 && (!next || th.ts < next.start - 5000)).sort((a, b) => b.ts - a.ts)[0];
    out.push({ ...p, thread: cand || null });
  }
  return out;
}
async function codexList(panes, kids, group, screens, limit, ready) {
  const ents = await codexEntries(panes, kids, group, limit, ready);
  const shots = await screens;
  return Promise.all(ents.map(e => limit(async () => {
    let items = [];
    if (e.thread) try { items = await codexMessages(e.thread.file, 96 * 1024); } catch { }
    const scr = shots.get(e.t)[14];
    let lastTalk = lastTalkOf(items);
    const busy = BUSY_RE.test(scr);
    const section = sectionOf(e.cwd);
    // 存檔沒記到錯誤、畫面上有「■ …」：最後一句還是你講的（或還沒對話）時才用畫面那句
    if (!busy && (!lastTalk || lastTalk.r === 'me')) { const et = codexScreenErr(shots.get(e.t)[40]); if (et) lastTalk = { r: 'ai', t: et, err: /額度/.test(et) ? 'quota' : 'error' }; }
    return {
      [listPane]: e.t, [listPid]: e.pid, [listCwd]: e.cwd, key: e.thread ? `${e.a.id}:${e.thread.id}` : `${e.a.id}:new-${e.pid}`, acct: e.a.id, kind: 'codex', acctLabel: e.a.label,
      title: cliTitle('codex', e.a, e.thread?.id, e.pid, firstLine(items) || 'Codex 新對話'),
      section,
      status: WAIT_RE.test(scr) ? 'wait' : busy ? 'busy' : 'idle', canType: true, where: '終端機',
      last: lastLine(lastTalk), ...(lastTalk?.err ? { err: lastTalk.err } : {}),
      mtime: e.thread ? (await fsp.stat(e.thread.file)).mtimeMs : e.start,
      ctx: e.thread ? await codexCtx(e.thread.file) : null,
    };
  })));
}

// ---------- Gemini ----------
// 對話資料夾在第一句話送出時才建 → 用「建立時間落在這個 agy 開始之後、下一個 agy 開始之前」對回 tmux 裡的那個。
const GEM_BUSY = /esc to cancel/;
// 實測：額度用完時 Gemini 不寫進紀錄，只印在畫面上 → 從畫面抓出來翻成中文放進對話
function gQuota(scr) {
  const m = scr.match(/quota reached[^\n]*?Resets in (\d+)h(\d+)m/i);
  if (!m) return /quota reached/i.test(scr) ? 'Gemini 額度用完了，這句沒送出去。' : '';
  const h = +m[1];
  return `Gemini 額度用完了，這句沒送出去。約 ${h >= 24 ? Math.floor(h / 24) + ' 天 ' + (h % 24) + ' 小時' : h + ' 小時 ' + m[2] + ' 分'}後重置。`;
} // Gemini 在想時最下面那行；Claude 的權限框是大寫 Esc，不會撞
const resumedGemini = new Map(); // tmux 視窗名 -> 重開的對話編號
const gTrans = (id, a) => path.join(gemBrain(a), id, '.system_generated', 'logs', 'transcript.jsonl');
function gClean(c) {
  const m = String(c || '').match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  if (m) return m[1].trim();
  return String(c || '').replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/\1>/g, '').trim();
}
const GEM_TOOL = { read_file: '讀檔', write_to_file: '改檔', replace_file_content: '改檔', multi_replace_file_content: '改檔', run_command: '執行指令', list_dir: '看資料夾', grep_search: '搜尋', find_by_name: '找檔', search_web: '上網查', read_url_content: '上網查', view_file: '讀檔' };
function parseGemini(text) {
  const items = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    const ts = d.created_at;
    if (d.type === 'USER_INPUT') {
      let t = gClean(d.content);
      if (t.startsWith('請用繁體中文。請照順序做')) t = '（開場：叫 Gemini 讀規則和交接檔）';
      if (t) items.push({ r: 'me', t, ts });
    } else if (d.type === 'PLANNER_RESPONSE') {
      let calls = d.tool_calls;
      if (typeof calls === 'string') { try { calls = JSON.parse(calls); } catch { calls = []; } }
      for (const c of Array.isArray(calls) ? calls : []) {
        const nm = c?.name || ''; let dd = GEM_TOOL[nm] || '用工具：' + nm;
        let a = c?.args; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
        const tgt = String(a?.Path || a?.AbsolutePath || a?.TargetFile || a?.CommandLine || a?.Query || '').replace(/^"|"$/g, '');
        if (tgt) dd += '：' + tgt.split('/').pop().slice(0, 60);
        const last = items[items.length - 1];
        if (last && last.r === 'tool') { last.n++; last.d = dd; last.ts = ts; } else items.push({ r: 'tool', n: 1, d: dd, ts });
      }
      const t = String(d.content || '').trim();
      if (t) items.push({ r: 'ai', t, ts });
    }
  }
  return items;
}
const geminiMessages = cachedItems('G', parseGemini);
// 一個 Gemini 帳號的對話資料夾（a 沒給＝第一個帳號）
async function gBrains(since, a = GEMINI, limit = listLimit(), strict = false) {
  const dir = gemBrain(a);
  const ids = (await fsp.readdir(dir).catch(TRIAL && strict ? trialMissing : () => [])).filter(id => sessionId.test(id));
  const rows = await Promise.all(ids.map(id => limit(async () => {
    const st = await fsp.stat(path.join(dir, id)).catch(e => { if (TRIAL && strict) trialMissing(e); return null; });
    if (!st || st.birthtimeMs < since || !fs.existsSync(gTrans(id, a))) return null;
    return { id, born: st.birthtimeMs, file: gTrans(id, a), acct: a.id };
  })));
  return rows.filter(Boolean);
}
async function geminiEntries(panes, kids, group, limit = listLimit(), strict = false) {
  const { procs } = group || await singleGroup('gemini', panes, kids);
  if (!procs.length) return [];
  procs.sort((a, b) => a.start - b.start);
  const brains = new Map();
  for (const a of new Set(procs.map(p => p.a))) brains.set(a, await gBrains(procs.find(p => p.a === a).start - 5000, a, limit, strict));
  return procs.map((p, i) => {
    const next = procs.slice(i + 1).find(q => q.a === p.a);
    const cand = brains.get(p.a).filter(b => b.born >= p.start - 2000 && (!next || b.born < next.start - 2000)).sort((a, b) => b.born - a.born)[0];
    if (cand) return { ...p, thread: cand };
    const rid = resumedGemini.get(p.t.sess);
    if (rid && fs.existsSync(gTrans(rid, p.a))) return { ...p, thread: { id: rid, file: gTrans(rid, p.a) } };
    return { ...p, thread: null };
  });
}
async function geminiList(panes, kids, group, screens, limit) {
  const ents = await geminiEntries(panes, kids, group, limit);
  const shots = await screens;
  return Promise.all(ents.map(e => limit(async () => {
    let items = [];
    if (e.thread) try { items = await geminiMessages(e.thread.file, 200 * 1024); } catch { }
    const scr = shots.get(e.t)[14];
    const lastTalk = lastTalkOf(items);
    // 額度用完的字只在最後一句是使用者說的（或還沒對話）時才用得到，才檢查較長的畫面
    const qt = !lastTalk || lastTalk.r === 'me' ? gQuota(shots.get(e.t)[40]) : '';
    const row = {
      [listPane]: e.t, [listPid]: e.pid, [listCwd]: e.cwd, key: e.thread ? `${e.a.id}:${e.thread.id}` : `${e.a.id}:new-${e.pid}`, acct: e.a.id, kind: 'gemini', acctLabel: e.a.label,
      title: cliTitle('gemini', e.a, e.thread?.id, e.pid, firstLine(items) || 'Gemini 新對話'),
      section: sectionOf(e.cwd), canType: true, where: '終端機',
      mtime: e.thread ? (await fsp.stat(e.thread.file)).mtimeMs : e.start,
    };
    if (qt) return { ...row, status: 'idle', last: '⚠ ' + qt, err: 'quota' };
    return {
      ...row, status: WAIT_RE.test(scr) ? 'wait' : GEM_BUSY.test(scr) ? 'busy' : 'idle',
      last: lastLine(lastTalk),
    };
  })));
}

// ---------- 清單 ----------
const hasPrefix = (text, prefixes) => (prefixes || []).some(prefix => String(text || '').startsWith(prefix));
const hidden = j => (j.kind && j.kind !== 'interactive') ||
  hasPrefix(j.name, CFG.ui.hideTitlePrefixes) ||
  (j.nameSource === 'derived' && hasPrefix(j.name, CFG.ui.hideDerivedTitlePrefixes));
const listPane = Symbol('tmux pane');
const originalKey = Symbol('對話存檔代號');
const listPid = Symbol('CLI 程序'), listCwd = Symbol('工作資料夾'); // 記活對話（重開機後接回）用
const listRc = Symbol('遠端控制'); // 畫面上遠端控制有沒有開：true／false／null（看不到底下那行，不知道）
// 遠端控制（Claude 的 /remote-control）：開著時，輸入框底下那行（權限模式那行）最右邊會多一個「/rc」。
// 只看最後幾行的底列；對話內容裡引用到的字不算（接回的對話會把以前的訊息印在畫面上）。
function rcState(scr) {
  const tail = String(scr || '').split('\n').map(l => l.replace(/\s+$/, '')).filter(Boolean).slice(-4);
  if (tail.some(l => !/^\s*[❯>]/.test(l) && /(^|\s)\/rc$/.test(l))) return true;
  if (tail.some(l => /shift\+tab to cycle|for shortcuts/i.test(l))) return false;
  return null;
}
const autoRC = () => CFG.claude?.autoRemoteControl === true;
const isManagerTitle = t => !!CFG.notify?.managerTitle && String(t || '').includes(CFG.notify.managerTitle);
// 開好了：畫面上還沒開著才送一次 /remote-control（回傳有沒有送）
async function rcEnsure(t) {
  const scr = await capture(t, 14).catch(() => '');
  if (rcState(scr) === true) return false;
  await paste(t, '/remote-control');
  return true;
}
// 清單一列的字：最後一句（不算工具）、摘要成一行；第一句使用者的話當標題
const lastTalkOf = items => [...items].reverse().find(i => i.r !== 'tool');
const lastLine = talk => talk ? (talk.r === 'me' ? '你：' : '') + summary(talk.t, 80) : '';
const firstLine = items => items.find(i => i.r === 'me')?.t.replace(/\s+/g, ' ').slice(0, 40);
// 三種 CLI 各用哪個讀對話
const readerFor = (codex, gemini) => codex ? codexMessages : gemini ? geminiMessages : messages;
function summary(text, max) {
  let value = text;
  for (const prefix of CFG.ui.summaryStripPrefixes) {
    if (value.toLowerCase().startsWith(prefix.toLowerCase())) value = value.slice(prefix.length).trimStart();
  }
  return value.replace(/[*#`]/g, '').replace(/\s+/g, ' ').slice(0, max);
}
const customTitle = fileValue(async file => jsonStr(await cachedTail(file, 400 * 1024), 'customTitle') ?? '');
const claudeUsage = fileValue(async file => {
  const lines = (await cachedTail(file, 400 * 1024)).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]; if (!l.includes('"usage"') || !l.includes('"assistant"')) continue;
    let d; try { d = JSON.parse(l); } catch { continue; }
    const m = d.message || {}, u = m.usage; if (!u || d.isSidechain) continue;
    const used = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (!used) continue;
    const win = /haiku-4|claude-3/.test(m.model || '') ? 200000 : 1000000; // 現在的模型都是 100 萬（claude-api 參考表 2026-11）
    // 實際自動整理常比上限早（這台看到 23–37 萬就整理）：用這個對話上一次自動整理時的量當「快滿了」的線
    return { used, win };
  }
  return null;
});
async function claudeCtx(file) {
  // at 有獨立的五分鐘更新規則，est 依每一輪清單計算，不能寫回快取。
  const usage = await claudeUsage(file).catch(() => null);
  return usage && { ...usage, at: await lastCompact(file) };
}
const compactCache = new Map();
async function lastCompact(file) {
  try {
    const st = await fsp.stat(file), c = compactCache.get(file);
    if (c && (c.size === st.size || Date.now() - c.t < 5 * 60 * 1000)) return c.v;
    let v = 0;
    try { const { stdout } = await run('grep', ['-o', '"preTokens":[0-9]*', file], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 }); const m = stdout.trim().split('\n').pop().match(/(\d+)/); if (m) v = +m[1]; } catch { }
    compactCache.set(file, { size: st.size, t: Date.now(), v });
    return v;
  } catch { return 0; }
}
const codexFileUsage = fileValue(async file => {
  const lines = (await readTail(file, 200 * 1024)).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"token_count"')) continue;
    let d; try { d = JSON.parse(lines[i]); } catch { continue; }
    const info = d.payload && d.payload.info; if (!info || !info.last_token_usage) continue;
    return { used: info.last_token_usage.input_tokens + (info.last_token_usage.output_tokens || 0), win: info.model_context_window || 0 };
  }
  return null;
});
async function codexCtx(file) {
  const ctx = await codexFileUsage(file).catch(() => null);
  return ctx && { ...ctx };
}
const sessionJson = fileValue(async file => JSON.parse(await fsp.readFile(file, 'utf8')));
// 讀各帳號 sessions/*.json（正在跑的 Claude 對話）。alive＝只留程序還活著的
async function claudeSessionFiles(alive, ids = Object.keys(ACCTS), strict = false) {
  const out = [];
  for (const acct of ids) {
    const dir = path.join(ACCTS[acct].cfg, 'sessions');
    const files = (await fsp.readdir(dir).catch(TRIAL && strict ? trialMissing : () => [])).filter(f => f.endsWith('.json'));
    const limit = listLimit();
    const rows = await Promise.all(files.map(f => limit(async () => {
      const j = TRIAL && strict
        ? await fsp.readFile(path.join(dir, f), 'utf8').then(raw => {
          const data = JSON.parse(raw);
          if (!Number.isSafeInteger(data?.pid) || data.pid <= 1 || !data.sessionId) throw new Error(TRIAL_NO);
          return data;
        }, e => { trialMissing(e); return null; })
        : await sessionJson(path.join(dir, f)).catch(() => null);
      if (!j) return null;
      if (alive) try { process.kill(j.pid, 0); } catch (e) {
        if (TRIAL && strict && e.code !== 'ESRCH') throw e;
        return null;
      }
      return { acct, j: { ...j } };
    })));
    out.push(...rows.filter(Boolean));
  }
  return out;
}
// 手機、電腦一直輪詢清單，電腦忙時上一次還沒算完下一次又來，越疊越慢（23:08 疊到 300 個沒收的小程式）
// → 輪詢用的清單同時只算一份，後到的共用同一份結果（各拿自己的副本，互不影響）；動作後要最新的照舊直接呼叫 listSessions
let LIST_RUN = null, LIST_LAST = null; // LIST_LAST = { at, rows }：上一次算好的清單
// 清單要算 4–9 秒，手機一直停在讀取中 → 30 秒內算過的先直接給，背後同時重算一份（下次拿到新的）
function listRefresh() {
  LIST_RUN ||= listSessions().then(rows => { LIST_LAST = { at: Date.now(), rows }; return rows; }).finally(() => { LIST_RUN = null; });
  return LIST_RUN;
}
// 開機就先算一份，之後沒人看也每 15 秒更新一次，手機一打開就有清單、不用等
const LIST_CACHE = !process.env.BRIDGE_TEST; // 測試實例照舊每次現算（測試要馬上看到剛開的對話）
if (LIST_CACHE) { setTimeout(() => listRefresh().catch(() => {}), 3000); setInterval(() => listRefresh().catch(() => {}), 15e3).unref(); }
async function listShared() {
  const last = LIST_CACHE && LIST_LAST;
  if (last && Date.now() - last.at < 30e3) {
    if (Date.now() - last.at > 2e3) listRefresh().catch(() => {});
    return last.rows.map(x => ({ ...x }));
  }
  return (await listRefresh()).map(x => ({ ...x }));
}
async function listSessions() {
  const kids = new Map(), limit = listLimit();
  // 完整指令列太長或 ps 不支援 lstart 時，仍保留 Claude 的程序樹。
  const processes = psWithStart(kids).catch(async () => {
    for (const [pid, children] of await psChildren()) kids.set(pid, children);
    return [];
  });
  const [panes, rows, files] = await Promise.all([tmuxPanes(limit), processes, claudeSessionFiles(true)]);
  const sessions = files.filter(({ j }) => !hidden(j));
  const pidToPane = new Map();
  for (const p of panes) for (const d of descendants(kids, p.pid)) pidToPane.set(d, p);
  const codex = cliProcs('codex', panes, kids, rows);
  const gemini = cliProcs('gemini', panes, kids, rows);
  const targets = new Map();
  for (const { j } of sessions) if (pidToPane.has(j.pid)) targets.set(pidToPane.get(j.pid), false);
  for (const { t } of [...codex.procs, ...gemini.procs]) targets.set(t, true);
  const ready = fillProcs([codex, gemini], limit);
  const screens = listScreens(targets, limit);
  const codexRows = codexList(panes, kids, codex, screens, limit, ready).catch(e => { console.error('codex', e); return []; });
  const geminiRows = ready.then(() => geminiList(panes, kids, gemini, screens, limit)).catch(e => { console.error('gemini', e); return []; });
  const shots = await screens;
  const claudeRows = Promise.all(sessions.map(({ acct, j }) => limit(async () => {
    const t = pidToPane.get(j.pid) || null;
    const file = await transcriptPath(acct, j.sessionId, j.cwd);
    let last = '', firstMe = '', mtime = j.updatedAt || 0, ctx = null, named = '', ask = false;
    let quotaError = false;
    if (file) {
      ctx = await claudeCtx(file);
      // 對話自己改的名字（寫進紀錄的 customTitle）優先，CLI 自動取的「proj-38」這種不算
      try { named = await customTitle(file); } catch { }
      try {
        const items = await messages(file, 96 * 1024);
        const lastTalk = lastTalkOf(items);
        last = lastLine(lastTalk);
        quotaError = lastTalk?.err === 'quota' && lastTalk === items.at(-1);
        // AI 最後一則在問你（有「要你回了才能往下做」或結尾是問句）＝等你回
        ask = !!lastTalk && lastTalk.r !== 'me' && /要你回了才能往下做|[？?]\s*$/.test(String(lastTalk.t || '').trim().slice(-400));
        firstMe = (await firstPrompt(file)) || items.find(i => i.r === 'me')?.t.slice(0, 40) || '';
        mtime = Math.max(mtime, (await fsp.stat(file)).mtimeMs);
      } catch { }
    }
    let wait = false, rc = null;
    if (t) { const scr14 = shots.get(t)[14]; wait = WAIT_RE.test(scr14.split('\n').slice(-14).join('\n')); rc = rcState(scr14); }
    const section = sectionOf(j.cwd);
    return {
      [listPane]: t, [listPid]: j.pid, [listCwd]: j.cwd, [listRc]: rc, key: `${acct}:${j.sessionId}`, acct, kind: 'claude', acctLabel: ACCTS[acct].label,
      title: renameWant()[j.sessionId] || (j.name && !/^[\w.-]+-\d+$/.test(j.name) ? j.name : '') || named || firstMe.replace(/\s+/g, ' ') || j.name || '（還沒取名）', section,
      status: wait ? 'wait' : (j.status === 'busy' ? 'busy' : ask ? 'ask' : 'idle'),
      canType: !!t, where: t ? '終端機' : (j.entrypoint === 'claude-desktop' ? '桌面 App' : '其他'),
      last, mtime, ctx,
      ...(quotaError ? { err: 'quota' } : {}),
    };
  })));
  const [out, cx, gm] = await Promise.all([claudeRows, codexRows, geminiRows]);
  // 還沒自動整理過的對話：拿這台其他對話整理時的量（取中間值）當估計
  const ats = out.map(s => s.ctx && s.ctx.at).filter(Boolean).sort((a, b) => a - b);
  if (ats.length) { const est = ats[Math.floor(ats.length / 2)]; for (const s of out) if (s.ctx && !s.ctx.at) s.ctx.est = est; }
  // 同一個 sessionId 可能有兩筆（重開），留最新
  out.push(...cx, ...gm);
  const seen = new Map();
  for (const s of out) if (!seen.has(s.key) || seen.get(s.key).mtime < s.mtime) seen.set(s.key, s);
  keyMove(seen.values()); // 同一個對話換了編號：分區、置頂、名字、排隊的字跟著搬
  const ds = desktopSections();
  for (const s of seen.values()) {
    const sid = s.key.split(':')[1];
    const g = ds.assign.get(sid);
    if (g) s.section = g;
  }
  const w = webSecs();
  for (const s of seen.values()) {
    if (w.assign[s.key]) s.section = w.assign[s.key];
    else if (s.section) s.section = renamed(w, s.section);
    if (w.removed.includes(s.section)) s.section = '';
  }
  // 置頂：網頁上按過的優先（on/off），沒按過就看桌面 App 有沒有釘選
  const pn = webPinsSafe();
  for (const s of seen.values()) { const sid = s.key.split(':')[1]; s.pinned = s.key in pn ? !!pn[s.key] : ds.pins.has(sid); }
  // AI 自己用 bridgecli 標題 取的名字（沒有桌面 App 也能有 emoji 標題）
  // 對話延續：換家開的新對話補記 key；接續的那列沿用原標題、記前一段
  resolveChains([...seen.values()]);
  for (const s of seen.values()) { const l = CHAINS.links[s.key]; if (l) { s.prev = l.prev; s.swAt = l.at; if (l.title) s.title = l.title; } }
  const tt = webTitles();
  for (const s of seen.values()) if (tt[s.key]) s.title = tt[s.key];
  return addScheduledRows([...seen.values()], panes);
}
// 讀桌面 App 的分區（名稱、順序、每個視窗在哪區）。設定檔有變才重讀
const DESK_CFG = localPath(CFG.desktop?.configFile);
// 桌面 App 的視窗編號（local_…）跟終端機對話編號不一定一樣：讀 claude-code-sessions/*/*/local_<編號>.json 的 cliSessionId 對起來
const DESK_SES = localPath(CFG.desktop?.sessionsDir);
const cliOfLocal = new Map();
function cliIdsOf(localId) {
  if (cliOfLocal.has(localId)) return cliOfLocal.get(localId); // 只記對到的；沒對到下次再找
  const ids = [localId];
  try {
    for (const a of fs.readdirSync(DESK_SES)) for (const b of fs.readdirSync(path.join(DESK_SES, a))) {
      const f = path.join(DESK_SES, a, b, `local_${localId}.json`);
      if (!fs.existsSync(f)) continue;
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const k of [j.cliSessionId, j.lastAssistantCliSessionId]) if (k && !ids.includes(k)) ids.push(k);
    }
  } catch { }
  if (ids.length > 1) cliOfLocal.set(localId, ids); return ids;
}
let deskCache = { mtime: 0, order: [], assign: new Map(), pins: new Set() };
function desktopSections() {
  try {
    const st = fs.statSync(DESK_CFG);
    if (st.mtimeMs === deskCache.mtime) return deskCache;
    const ep = JSON.parse(fs.readFileSync(DESK_CFG, 'utf8')).preferences?.epitaxyPrefs || {};
    const secAll = ep['dframe-code-sections'] || {}, scAll = ep['dframe-group-scopes'] || {};
    const acct = Object.keys(secAll).sort((a, b) => Object.keys(scAll[b]?.assignments || {}).length - Object.keys(scAll[a]?.assignments || {}).length)[0];
    const secs = (secAll[acct]?.sections || []).filter(x => x.kind === 'manual' && x.name && x.shown !== false).sort((a, b) => a.order - b.order);
    const name = new Map(secs.map(x => [x.id, x.name]));
    const assign = new Map();
    for (const [k, v] of Object.entries(scAll[acct]?.assignments || {})) {
      const m = /^code:local_([0-9a-f-]{36})$/.exec(k);
      if (m && name.has(v)) assign.set(m[1], name.get(v));
    }
    const pins = new Set((ep['starred-local-code-sessions'] || []).flatMap(x => cliIdsOf(String(x).replace(/^local_/, ''))));
    deskCache = { mtime: st.mtimeMs, order: secs.map(x => x.name), assign, pins };
  } catch (e) { /* 沒裝桌面 App 或格式變了：照資料夾分 */ }
  return deskCache;
}
async function claudeResumeTargets(source, sid, cwd) {
  if (!usableDir(cwd)) return [];
  const ids = await Promise.all(Object.keys(ACCTS).map(async id =>
    canLaunch(ACCTS[id]) && await transcriptPath(id, sid, cwd) ? id : null));
  const preferred = CFG.history?.defaultResumeAccount || source;
  return ids.filter(Boolean).sort((a, b) => Number(b === preferred) - Number(a === preferred));
}
async function findRollout(id, a = CODEX) {
  if (!sessionId.test(id)) return null;
  try { const { stdout } = await run('find', [path.join(codexHomeOf(a), 'sessions'), '-name', `rollout-*${id}.jsonl`], { timeout: 5000 }); return stdout.split('\n')[0] || null; } catch { return null; }
}
// key -> {acct, j, tmux}
// 送字進對話：Claude 忙的時候也直接送，它會在做事中途讀到；Codex、Gemini 照舊排隊
// 它停在選單（要不要允許）時不能直接貼，Enter 會替你按下選項 → 先排隊，選完再送
// 新對話還在開（開新對話帶的第一句還沒送出）：手機這時打的字先排隊，第一句送完再送，不然兩句會黏成一句
const launching = t => /開啟中|在問|跳過 Codex|接回中/.test(pending.get(t?.sess)?.state || '');
async function deliver(key, text, checked) {
  const s = TRIAL ? checked || await trialTarget(key) : await findSession(key);
  if (!s?.t) return { error: '這個對話不能從這裡打字' };
  if (!launching(s.t)) await skipCodexUpdate(s.t); // 停在 Codex 更新提示：先按 Esc 跳過，字才送得進去
  const scr = await capture(s.t, 14);
  if ((queue.get(key) || []).length || launching(s.t) || WAIT_RE.test(scr) || ((s.codex || s.gemini) && (s.gemini ? GEM_BUSY : BUSY_RE).test(scr))) {
    if (TRIAL) await recheckTrial(s.t);
    const m = qPush(key, text);
    return { queued: m.id };
  }
  await paste(s.t, text);
  return { ok: true };
}
// 出錯自動通知管理視窗（設定 notify.managerTitle：標題含這段字、能打字的對話）；同一種錯一小時只通知一次
const NOTIFIED = new Map();
async function notifyManager(sig, text) {
  const want = CFG.notify?.managerTitle;
  if (!want || Date.now() - (NOTIFIED.get(sig) || 0) < 3600e3) return;
  NOTIFIED.set(sig, Date.now());
  try {
    // 有好幾個同名的：只通知最近用的那一個（跟開機接回挑同一個）
    const rows = (await listSessions()).filter(x => x.canType && (!TRIAL || x[listPane]?.sock === SOCKET) && String(x.title || '').includes(want));
    const best = (await pickManagers(rows.map(x => ({ key: x.key, cwd: x[listCwd] || '', seen: x.mtime || 0 }))))[0];
    const m = best && rows.find(x => x.key === best.key);
    if (!m) return console.log('通知管理視窗：找不到標題含「' + want + '」的對話');
    const target = TRIAL && await trialTarget(m.key);
    if (TRIAL && !sameTrialPane(m[listPane], target?.t)) return console.warn('沒有可通知的試用主管');
    const r = await deliver(m.key, '【BridgeCLI自動回報】' + text, target);
    console.log('通知管理視窗', m.key, JSON.stringify(r));
  } catch (e) { console.log('通知管理視窗失敗', e.message); }
}
// ---------- 檢查更新：BridgeCLI 本身、角色機入門包 ----------
// 用 git 裝的：比對本機 HEAD；不是 git（下載 zip）：第一次看到的版本當基準，按「更新好了」再換基準
const UPD_F = path.join(DATA, 'updates.json');
let UPD = { at: 0, list: [] };
function updOn() { const p = prefs().updateCheck; return p === undefined ? CFG.updates?.check !== false : !!p; }
function ghRepo(url) { const m = String(url || '').match(/github\.com[/:]([^/]+)\/([^/.#?]+)/); return m ? m[1] + '/' + m[2] : ''; }
async function gitHead(dir) {
  try { return (await run('git', ['-C', dir, 'rev-parse', 'HEAD'], { timeout: 5000 })).stdout.trim(); } catch { return ''; }
}
async function gitHas(dir, sha, head) {
  try { await run('git', ['-C', dir, 'merge-base', '--is-ancestor', sha, head], { timeout: 5000 }); return true; } catch { return false; }
}
function updTargets() {
  const t = [];
  const bridge = ghRepo(CFG.updates?.repository);
  if (bridge) t.push({ id: 'bridge', label: 'BridgeCLI', repo: bridge, dir: DIR,
    how: dir => `在終端機跑 git -C "${dir}" pull，再重開 BridgeCLI。` });
  const role = ghRepo(CFG.role?.repository);
  if (role && roleInstalled()) t.push({ id: 'role', label: '角色機', repo: role, dir: localPath(CFG.role.starterDir || '~/角色機入門包'),
    how: () => '在任一個 Claude 對話打「幫我更新角色機」，它會照入門包的說明更新。' });
  return t;
}
async function checkUpdates(force) {
  if (!updOn()) { UPD = { at: Date.now(), list: [] }; return UPD; }
  const every = Math.max(1, Number(CFG.updates?.intervalHours) || 12) * 3600e3;
  if (!force && Date.now() - UPD.at < every) return UPD;
  const seen = readJSON(UPD_F), list = [];
  for (const x of updTargets()) {
    try {
      const r = await fetch(`https://api.github.com/repos/${x.repo}/commits/HEAD`, { headers: { 'user-agent': 'BridgeCLI', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const j = await r.json(), sha = j.sha, when = j.commit?.committer?.date || '';
      if (!sha) continue;
      const head = fs.existsSync(path.join(x.dir, '.git')) ? await gitHead(x.dir) : '';
      let behind;
      if (head) behind = head !== sha && !(await gitHas(x.dir, sha, head));
      else { if (!seen[x.id]) { seen[x.id] = sha; fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(UPD_F, JSON.stringify(seen, null, 1)); } behind = seen[x.id] !== sha; }
      if (!behind) continue;
      const item = { id: x.id, label: x.label, sha: sha.slice(0, 7), when, msg: String(j.commit?.message || '').split('\n')[0].slice(0, 120), how: x.how(x.dir), git: !!head };
      list.push(item);
      notifyManager('upd:' + x.id + ':' + sha, `${x.label} 在 GitHub 有新版（${item.when.slice(0, 10)}：${item.msg}）。${item.how}`);
    } catch { }
  }
  UPD = { at: Date.now(), list };
  return UPD;
}
function updSeen(id) {
  const x = UPD.list.find(i => i.id === id); if (!x) return;
  const seen = readJSON(UPD_F);
  fetch(`https://api.github.com/repos/${updTargets().find(t => t.id === id)?.repo}/commits/HEAD`, { headers: { 'user-agent': 'BridgeCLI' }, signal: AbortSignal.timeout(8000) })
    .then(r => r.json()).then(j => { if (j.sha) { seen[id] = j.sha; fs.writeFileSync(UPD_F, JSON.stringify(seen, null, 1)); } }).catch(() => {});
  UPD.list = UPD.list.filter(i => i.id !== id);
}
async function trialMay(key) {
  if (!TRIAL) return true;
  const s = await findSession(key, true);
  return s?.t ? s.t.sock === SOCKET : !!s?.closed;
}
async function findSession(key, verifyTrial = false) {
  if (TRIAL && verifyTrial) return trialTarget(key);
  const [acct, sid] = String(key).split(':');
  if (!available(ACCOUNTS[acct])) return null;
  if (sid?.startsWith('schedule-')) return findScheduledSession(key);
  const ac = ACCOUNTS[acct];
  if (ac.provider === 'codex' || ac.provider === 'gemini') {
    const gem = ac.provider === 'gemini', flag = gem ? { gemini: true } : { codex: true };
    const [panes, kids] = await Promise.all([tmuxPanes(), psChildren()]);
    // new-<pid>：存檔還沒出現時的代號；存檔出現後照 pid 還找得到（排隊中的字才不會因為代號換了就丟掉）
    const e = (await (gem ? geminiEntries : codexEntries)(panes, kids)).find(e => e.a === ac && ((e.thread ? e.thread.id : 'new-' + e.pid) === sid || 'new-' + e.pid === sid));
    if (e) return { acct, sid, ...flag, file: e.thread?.file || null, t: e.t, j: { status: 'live' } };
    // 已經關掉的：找存檔只讀
    if (!gem) return { acct, sid, codex: true, file: await findRollout(sid, ac), t: null, j: null };
    if (!sessionId.test(sid || '')) return null;
    return { acct, sid, gemini: true, file: fs.existsSync(gTrans(sid, ac)) ? gTrans(sid, ac) : null, t: null, j: null };
  }
  if (!ACCTS[acct] || !sessionId.test(sid || '')) return null;
  const hit = (await claudeSessionFiles(true, [acct])).filter(({ j }) => j.sessionId === sid).pop()?.j;
  if (!hit) return { acct, sid, j: null, t: null };
  const [panes, kids] = await Promise.all([tmuxPanes(), psChildren()]);
  const t = panes.find(p => descendants(kids, p.pid).has(hit.pid)) || null;
  return { acct, sid, j: hit, t };
}

// ---------- 以前的對話（重開用） ----------
let oldCache = { at: 0, data: null };
// 幾個帳號的 projects 連到同一個資料夾（共用記憶）時，以前的對話只列一次、用對話編號去重
function projectsReal(a) {
  const p = path.join(a.cfg, 'projects');
  try { return fs.realpathSync(p); } catch { return p; }
}
function historyAccountIds() {
  if (CFG.history?.accountIds) return CFG.history.accountIds;
  const seen = new Set();
  return Object.keys(ACCTS).filter(id => {
    if (!available(ACCTS[id])) return false;
    const real = projectsReal(ACCTS[id]);
    if (seen.has(real)) return false;
    seen.add(real);
    return true;
  });
}
function dedupeClaude() {
  if (CFG.history?.dedupeClaudeBySession !== undefined) return !!CFG.history.dedupeClaudeBySession;
  const reals = Object.values(ACCTS).map(projectsReal);
  return new Set(reals).size < reals.length;
}
async function oldSessions(liveKeys) {
  const inactive = row => !liveKeys.has(dedupeClaude() && row.kind === 'claude' ? row.key.split(':')[1] : row.key);
  if (Date.now() - oldCache.at < (CFG.history?.cacheSeconds ?? 30) * 1e3 && oldCache.data) return oldCache.data.filter(inactive); // 舊對話清單快取幾秒（測試設 0）
  const out = [], cut = Date.now() - 7 * 86400e3;
  const ids = historyAccountIds();
  for (const acct of ids) {
    if (!ACCTS[acct]) continue;
    const base = path.join(ACCTS[acct].cfg, 'projects');
    for (const d of await fsp.readdir(base).catch(() => [])) {
      for (const f of await fsp.readdir(path.join(base, d)).catch(() => [])) {
        if (!f.endsWith('.jsonl')) continue;
        const p = path.join(base, d, f);
        const st = await fsp.stat(p).catch(() => null);
        if (!st?.isFile() || st.mtimeMs < cut || st.size < 2000) continue;
        out.push({ p, acct, sid: f.slice(0, -6), mtime: st.mtimeMs });
      }
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  const rows = [], seen = new Set();
  for (const o of out) {
    if (rows.length >= 60) break;
    const key = `${o.acct}:${o.sid}`;
    if (!sessionId.test(o.sid) || seen.has(key)) continue;
    seen.add(key);
    let tail = ''; try { tail = await readTail(o.p, 120 * 1024); } catch { continue; }
    let title = jsonStr(tail, 'customTitle') ?? jsonStr(tail, 'aiTitle') ?? '';
    const cwd = jsonStr(tail, 'cwd', false) ?? '';
    if (!cwd || hasPrefix(title, CFG.ui.hideTitlePrefixes) ||
        hasPrefix(title, CFG.history?.hideTitlePrefixes) ||
        (CFG.history?.hideCwdContains || []).some(value => cwd.includes(value))) continue;
    let items = parse(tail);
    // 送回桌面後尾巴會有 100 多 KB 的附件，對話被擠出 120KB 外 → 讀不到就多讀一點
    if (!items.some(i => i.r === 'me')) { try { tail = await readTail(o.p, 1024 * 1024); items = parse(tail); } catch { } }
    if (!items.some(i => i.r === 'me')) continue;
    if (!title) title = items.find(i => i.r === 'me').t.replace(/\s+/g, ' ').slice(0, 40);
    const last = [...items].reverse().find(i => i.r === 'ai');
    rows.push({ key, acct: o.acct, kind: 'claude', title, cwd, section: sectionOf(cwd), entry: jsonStr(tail, 'entrypoint') || '',
      mtime: o.mtime, last: last ? summary(last.t, 60) : '',
      resumeAccounts: await claudeResumeTargets(o.acct, o.sid, cwd) });
  }
  const tt = webTitles(); // Codex、Gemini 列：網頁上改的名字最優先
  // Codex：7 天內在終端機聊過的
  // 多帳號：每個 Codex 帳號各找自己的 sessions，代號前綴＝那個帳號
  for (const CX of ofKind('codex').filter(available)) try {
    const { stdout } = await run('find', [path.join(codexHomeOf(CX), 'sessions'), '-name', 'rollout-*.jsonl', '-mtime', '-7'], { timeout: 5000 });
    const fsx = stdout.split('\n').filter(Boolean);
    const metas = [];
    for (const f of fsx) { const m = await rolloutMeta(f); if (m && m.originator === 'codex-tui') metas.push({ ...m, file: f, mtime: (await fsp.stat(f)).mtimeMs }); }
    metas.sort((a, b) => b.mtime - a.mtime);
    for (const m of metas.slice(0, 20)) {
      const items = await codexMessages(m.file, 200 * 1024).catch(() => []);
      const me = items.find(i => i.r === 'me'); if (!me) continue;
      const last = [...items].reverse().find(i => i.r === 'ai');
      const section = sectionOf(m.cwd);
      rows.push({ key: `${CX.id}:${m.id}`, acct: CX.id, acctLabel: CX.label, kind: 'codex', entry: 'cli', title: tt[`${CX.id}:${m.id}`] || cliTitle('codex', CX, m.id, null, me.t.replace(/\s+/g, ' ').slice(0, 40)), cwd: m.cwd, section, mtime: m.mtime, resumeAccounts: canLaunch(CX) && usableDir(m.cwd) ? [CX.id] : [], last: last ? last.t.replace(/\s+/g, ' ').slice(0, 60) : '', ...(last?.err && last === items[items.length - 1] ? { err: last.err } : {}) });
    }
  } catch { }
  // Gemini 存檔缺工作目錄，續接使用設定的工作目錄。
  for (const GM of ofKind('gemini').filter(available)) try {
    const gs = [];
    for (const g of await gBrains(0, GM)) { const st = await fsp.stat(g.file).catch(() => null); if (st && st.mtimeMs >= cut) gs.push({ ...g, mtime: st.mtimeMs }); }
    gs.sort((a, b) => b.mtime - a.mtime);
    for (const g of gs.slice(0, 20)) {
      const items = await geminiMessages(g.file, 300 * 1024).catch(() => []);
      const me = items.find(i => i.r === 'me'); if (!me || hasPrefix(me.t, CFG.history?.geminiSkipPrefixes) || (CFG.history?.geminiSkipContains || []).some(x => me.t.slice(0, 40).includes(x))) continue;
      const last = [...items].reverse().find(i => i.r === 'ai');
      const cwd = localPath(GM.resumeCwd) || defaultWorkspace()?.path;
      rows.push({ key: `${GM.id}:${g.id}`, acct: GM.id, acctLabel: GM.label, kind: 'gemini', entry: 'cli', title: tt[`${GM.id}:${g.id}`] || cliTitle('gemini', GM, g.id, null, me.t.replace(/\s+/g, ' ').slice(0, 40)), cwd, section: '', mtime: g.mtime, resumeAccounts: canLaunch(GM) && usableDir(cwd) ? [GM.id] : [], last: last ? last.t.replace(/\s+/g, ' ').slice(0, 60) : '' });
    }
  } catch { }
  rows.sort((a, b) => b.mtime - a.mtime);
  oldCache = { at: Date.now(), data: rows };
  return rows.filter(inactive);
}

// ---------- 開新任務 ----------
async function folderSecs() {
  const source = CFG.ui.keepWorkspaceSections ? WORKSPACES : workspaces();
  return source.filter(w => !w.ungrouped).map(w => w.label);
}
// ---------- 網頁分區 ----------
// 存 data/sections.json：order 網頁上的順序、removed 刪掉的、rename 改名對照、assign 對話→分區
// 桌面 App 有的分區照樣會進來（接在後面），所以兩邊都用的人不會少東西
const SECF = path.join(DATA, 'sections.json');
function webSecs() {
  const d = readJSON(SECF);
  return { order: d.order || [], removed: d.removed || [], rename: d.rename || {}, assign: d.assign || {} };
}
// 同一個終端機對話換了 key（開新時暫用 new-<pid> → 真編號、Codex／Gemini 換 thread、Claude /clear）
// 以前分區、置頂、名字、排隊的字都掛在舊 key，換了就回到預設分區
const KEYSEEN = new Map(); // 帳號|程序|tmux 窗格 → 最後看到的 key
function keyMove(rows) {
  const list = [...rows], now = new Set(list.map(s => s.key));
  for (const s of list) {
    const pid = s[listPid]; if (!pid) continue;
    const id = `${s.acct}|${pid}|${s[listPane] || ''}`, old = KEYSEEN.get(id);
    KEYSEEN.set(id, s.key);
    if (old && old !== s.key && !now.has(old)) {
      try { moveKeyData(old, s.key); console.log('對話換編號，資料跟著搬', old, '→', s.key); } catch (e) { console.error('搬對話資料失敗', old, e.message); }
    }
  }
}
function moveKeyData(a, b) {
  const mv = o => { if (o && typeof o === 'object' && Object.hasOwn(o, a) && !Object.hasOwn(o, b)) { o[b] = o[a]; delete o[a]; return true; } return false; };
  const d = readJSON(SECF); if (mv(d.assign)) saveSecs(d);
  const p = webPinsSafe(); if (mv(p)) writeJSONAtomic(PINF, p, { indent: 1 });
  const t = readJSON(TITF); if (mv(t)) writeJSONAtomic(TITF, t, { indent: 1 });
  const m = msgPinsAll(); if (mv(m)) writeJSONAtomic(MPINF, m, { indent: 1 });
  const l = readJSON(LPINF, {}); if (mv(l.chats)) writeJSONAtomic(LPINF, l, { indent: 1 });
  if (queue.has(a)) { queue.set(b, [...(queue.get(b) || []), ...queue.get(a)]); queue.delete(a); saveQueue(); }
}
function saveSecs(d) { fs.mkdirSync(path.dirname(SECF), { recursive: true }); fs.writeFileSync(SECF, JSON.stringify(d, null, 1)); }
function renamed(d, n) { let x = n; for (let i = 0; i < 10 && d.rename[x]; i++) x = d.rename[x]; return x; }
async function secOrder(d = webSecs()) {
  const base = desktopSections().order.length ? [...desktopSections().order, ...await folderSecs()] : await folderSecs();
  const out = d.order.filter(n => !d.removed.includes(n));
  for (const n0 of base) { const n = renamed(d, n0); if (!out.includes(n) && !d.removed.includes(n)) out.push(n); }
  return out;
}
async function editSecs(b) {
  const d = webSecs(); d.order = await secOrder(d);
  const clean = x => String(x || '').replace(/[\/\n\r\t]/g, ' ').trim().slice(0, 24);
  const name = clean(b.name);
  if (b.op === 'add') {
    if (!name) throw new Error('分區名稱不能空著');
    if (d.order.includes(name)) throw new Error('已經有這個分區');
    d.removed = d.removed.filter(n => n !== name); d.order.push(name);
  } else if (b.op === 'del') {
    d.order = d.order.filter(n => n !== name); if (!d.removed.includes(name)) d.removed.push(name);
    for (const k of Object.keys(d.assign)) if (d.assign[k] === name) delete d.assign[k];
  } else if (b.op === 'ren') {
    const to = clean(b.to);
    if (!to) throw new Error('新名稱不能空著');
    if (d.order.includes(to)) throw new Error('已經有這個分區');
    d.order = d.order.map(n => n === name ? to : n); d.rename[name] = to; delete d.rename[to];
    for (const k of Object.keys(d.assign)) if (d.assign[k] === name) d.assign[k] = to;
  } else if (b.op === 'move') {
    const i = d.order.indexOf(name), j = i + (b.dir < 0 ? -1 : 1);
    if (i >= 0 && j >= 0 && j < d.order.length) [d.order[i], d.order[j]] = [d.order[j], d.order[i]];
  } else if (b.op === 'assign') {
    if (!validKey(b.key)) throw new Error('對話代號不對');
    if (name && !d.order.includes(name)) throw new Error('沒有這個分區');
    if (name) d.assign[b.key] = name; else delete d.assign[b.key];
  } else throw new Error('不知道要做什麼');
  saveSecs(d);
  return { order: d.order };
}
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
const taskPromptReady = (a, screen) => (a.provider === 'gemini' ? /for shortcuts|Type your message/i : /Ask Codex|for shortcuts/).test(screen);
function taskClaudeSession(a, pids) {
  for (const pid of pids) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(a.cfg, 'sessions', pid + '.json'), 'utf8'));
      if (j.pid === pid && sessionId.test(j.sessionId)) return j;
    } catch { }
  }
  return null;
}
const pending = new Map();
const pendWhat = new Map(); // tmux 名 -> 哪個帳號・交代開頭
const newInflight = new Map(); // 帳號+資料夾 -> 正在開／剛開完的那次（擋連按）
const shellQuote = x => "'" + String(x).replace(/'/g, "'\\''") + "'"; // 選用登入 shell 時，保持每個引數原樣。
const managedFile = path.join(DATA, 'tmux-sessions.json');
function managedSessions() {
  try { return JSON.parse(fs.readFileSync(managedFile, 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return {}; throw err; }
}
function saveManaged(sessions) {
  writeJSONAtomic(managedFile, sessions, { mode: 0o600 });
}
function ownSession({ sock, pane }) {
  return tm({ sock }, ['display-message', '-p', '-t', pane, '#{session_id}|#{session_created}|#{session_name}|#{pane_id}'])
    .then(({ stdout }) => stdout.trim());
}
// 不把可能含有私密參數的指令列寫入檔案。
async function trialProcess(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error(TRIAL_NO);
  const { stdout } = await run('ps', ['-ww', '-p', String(pid), '-o', 'pid=,lstart=,command='], { ...CENV, timeout: 2000 });
  const m = stdout.trim().match(/^(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+)$/);
  if (!m || +m[1] !== pid) throw new Error(TRIAL_NO);
  return { pid, start: m[2], command: crypto.createHash('sha256').update(m[3]).digest('hex') };
}
async function killManaged(t) {
  if (t.sock !== SOCKET) return;
  if (TRIAL && trialTargets.has(t)) await recheckTrial(t);
  const identity = await ownSession(t);
  const id = identity.split('|')[0];
  const saved = managedSessions()[id];
  if (TRIAL) {
    if (saved?.identity !== identity) return;
    const { stdout } = await tm(t, ['display-message', '-p', '-t', t.pane, '#{pane_pid}']);
    if (+stdout !== saved.pid) return;
    const now = await trialProcess(saved.pid);
    if (now.start !== saved.start || now.command !== saved.command) return;
  } else if (saved !== identity) return;
  await tm(t, ['kill-session', '-t', id]);
  const sessions = managedSessions();
  if (TRIAL ? JSON.stringify(sessions[id]) === JSON.stringify(saved) : sessions[id] === identity) {
    delete sessions[id];
    saveManaged(sessions);
  }
  return true;
}
// 終端機的電腦控制：這個帳號同意過（computerUseChoices 有 on），新資料夾開對話前也幫它在那個資料夾打開
// （Claude 的電腦控制是一個資料夾一個開關，BridgeCLI 會開到子資料夾，不先開就沒有）
function ensureComputerUse(a, cwd) {
  try {
    if (a.provider !== 'claude' || !ACCTS[a.id]) return;
    const file = ACCTS[a.id].loginFile;
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Object.values(j.computerUseChoices || {}).includes('on')) return;
    const dir = fs.realpathSync(cwd), proj = (j.projects ||= {})[dir] ||= {};
    const on = proj.enabledMcpServers ||= [];
    if (on.includes('computer-use')) return;
    on.push('computer-use');
    const tmp = file + '.bridge-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: fs.statSync(file).mode });
    fs.renameSync(tmp, file);
    console.log('電腦控制在這個資料夾打開', dir);
  } catch (e) { console.log('電腦控制沒打開', cwd, e.message); }
}
// Claude 的電腦控制一次只給一個對話，用過一次就鎖到那個對話結束。
// BridgeCLI 的對話會一直開著，所以：鎖住的對話這輪做完、停超過 2 分鐘（沒在做事、沒在等按允許），就幫它放開，別的對話就能用；
// 它自己下次要用時會再拿一次（被別人拿走就等對方做完）。
const TTYOFF = new Map(); // 每個打開的 CLI 畫面往上捲了幾行
let cuLockBusy = false;
async function cuLockTick() {
  if (cuLockBusy) return; cuLockBusy = true;
  try {
    let list = null;
    for (const [id, a] of Object.entries(ACCTS)) {
      const f = path.join(a.cfg, 'computer-use.lock');
      let lk; try { lk = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
      if (!lk?.sessionId) continue;
      try { process.kill(lk.pid, 0); } catch { continue; } // 對話已經沒了，Claude 自己會收回
      list ||= await listSessions();
      const x = list.find(y => y.key === id + ':' + lk.sessionId);
      if (!x || x.status === 'busy' || x.status === 'wait') continue;
      if (Date.now() - Math.max(x.mtime || 0, lk.acquiredAt || 0) < 120e3) continue;
      const again = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (again.sessionId !== lk.sessionId) continue;
      fs.unlinkSync(f);
      console.log('電腦控制鎖放開', id, (x.title || lk.sessionId).slice(0, 40));
    }
  } catch (e) { console.log('電腦控制鎖檢查', e.message); }
  finally { cuLockBusy = false; }
}
// BridgeCLI 被重開時，開到一半的對話沒人接著貼第一句、也不會回「好了」。
// 收到關閉訊號時，先等手上還在開的對話開完（最多 90 秒）再關。
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  if (stopping) process.exit(0);
  stopping = true;
  const opening = () => [...pending.values()].some(v => Date.now() - v.at < 120e3 && /開啟中|信任/.test(v.state || ''));
  for (let i = 0; i < 90 && opening(); i++) { if (i === 0) console.log('等開到一半的對話開完再關'); await sleep(1000); }
  process.exit(0);
});
// 伺服器若是從某個 Claude 對話裡啟動的，會繼承那個對話的身分（哪個帳號、哪個對話）。
// 開新對話時清掉，不然新加的帳號第一次開就被當成主要帳號。
const HOST_IDENTITY = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ACCOUNT_UUID',
  'CLAUDE_CODE_USER_EMAIL', 'CLAUDE_CODE_ORGANIZATION_UUID', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_PID',
  'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH', 'CLAUDE_CODE_SESSION_ATTENDED'];
const inheritedIdentity = () => Object.fromEntries(HOST_IDENTITY.filter(k => k in process.env).map(k => [k, null]));
// 網頁開的 Claude 對話要不要帶 --chrome（用 Claude in Chrome 控制瀏覽器）。
// claude.chrome（或帳號自己的 chrome）：true 一律帶、false 不帶、'auto' 裝了 Claude in Chrome 才帶。
const CHROME_HOSTS = ['Library/Application Support/Google/Chrome/NativeMessagingHosts', '.config/google-chrome/NativeMessagingHosts',
  '.config/chromium/NativeMessagingHosts'].map(dir => path.join(HOME, dir, 'com.anthropic.claude_code_browser_extension.json'));
function chromeArgs(a, args) {
  if (a.provider !== 'claude' || args.includes('-p') || args.includes('--print')) return [];
  const want = a.chrome ?? CFG.claude.chrome ?? 'auto';
  if (want === false || [...a.args, ...args].some(x => x === '--chrome' || x === '--no-chrome')) return [];
  return want === true || CHROME_HOSTS.some(file => accessible(file)) ? ['--chrome'] : [];
}
async function launchPane(a, name, cwd, args, options = {}) {
  if (!canLaunch(a)) throw new Error('這個帳號或 tmux 目前不能啟動');
  if (!usableDir(cwd)) throw new Error('讀不到這個工作目錄：' + (cwd || '尚未設定'));
  ensureComputerUse(a, cwd);
  if (a.provider === 'gemini' && a.ghome) { fs.mkdirSync(a.ghome, { recursive: true, mode: 0o700 }); gemLinkHome(a.ghome); } // 真家目錄新加的項目補連過去
  if (a.provider === 'codex' && a.extra) fs.mkdirSync(codexHomeOf(a), { recursive: true, mode: 0o700 });
  if (!options.argv && !options.login) args = withUnifyPerm(a, args);
  const argv = options.argv || [a.cmd, ...a.args, ...chromeArgs(a, args), ...args];
  const launchEnv = { ...inheritedIdentity(), ...a.env, ...options.env, BRIDGE_PORT: String(PORT), BRIDGE_CONFIG: CONFIG_FILE,
    PATH: [path.dirname(BRIDGE_BIN), process.env.PATH || ''].join(path.delimiter) };
  if (a.provider === 'gemini' && !options.login) {
    const limit = otherCompact(a);
    launchEnv.AGY_CLI_AUTO_COMPACT_OVERRIDE = limit === 'auto' ? null : String(limit);
  }
  // 讓未建立預設設定檔的 CLI 依原預設讀取。
  if (!process.env.BRIDGE_CONFIG) delete launchEnv.BRIDGE_CONFIG;
  if (CFG.tmux.sessionNameEnv) launchEnv[CFG.tmux.sessionNameEnv] = name;
  const unset = Object.entries(launchEnv).filter(([, value]) => value === null);
  const execArgv = unset.length ? ['/usr/bin/env', ...unset.flatMap(([key]) => ['-u', key]), ...argv] : argv;
  const shell = localPath(CFG.tmux.loginShell);
  const command = shell ? [shell, '-lc', 'exec ' + execArgv.map(shellQuote).join(' ')]
    : ['/bin/sh', '-c', 'exec "$@"', 'bridgecli', ...execArgv];
  const flags = Object.entries(launchEnv).filter(([, value]) => value !== null)
    .flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  // tmux 卡住（例如 macOS 跳出檔案存取權限視窗在等人按）時不要無限等：20 秒就回報原因
  let stdout;
  try {
    ({ stdout } = await run(TMUX, ['-u', '-L', HOST, 'new-session', '-d', '-P', '-F',
      '#{session_id}|#{session_created}|#{session_name}|#{pane_id}|#{pane_pid}',
      '-s', name, '-c', cwd, '-x', '120', '-y', '40', ...flags, ...command], { timeout: 20000 }));
  } catch (err) {
    if (err.killed || err.signal) throw new Error('電腦上的 tmux 20 秒沒回應。常見原因：Mac 跳出權限視窗（例如要存取「下載項目」資料夾）在等人按「允許」，請回到電腦上看一下');
    throw err;
  }
  const [id, created, session, pane, pid] = stdout.trim().split('|');
  const t = { sock: SOCKET, pane };
  if (id && !options.login) {
    try {
      const identity = [id, created, session, pane].join('|');
      const entry = TRIAL ? { identity, ...await trialProcess(Number(pid)) } : identity;
      const sessions = managedSessions();
      sessions[id] = entry;
      saveManaged(sessions);
    } catch (err) { console.error('無法記錄 tmux 工作階段：', err.message); }
  }
  if (!id || !pane || !(Number(pid) > 1)) throw new Error('tmux 未回傳有效的工作階段');
  return { t: { ...t, sessionId: id }, pid: Number(pid) };
}
// BridgeCLI 的標題要跟桌面一樣。claude 終端機自己記著開窗時的名字，會蓋掉紀錄裡改的名，
// 所以 AI 改名時另記「想改成什麼」（config claude.renameWantFile），這裡等對話閒下來替它打 /rename，正式改掉。
const RENAME_WANT = CFG.claude?.renameWantFile ? localPath(CFG.claude.renameWantFile) : '';
let renameCache = { at: 0, v: {} };
function renameWant() {
  if (!RENAME_WANT) return {};
  if (Date.now() - renameCache.at < 2000) return renameCache.v;
  let v = {}; try { v = JSON.parse(fs.readFileSync(RENAME_WANT, 'utf8')) || {}; } catch { }
  renameCache = { at: Date.now(), v }; return v;
}
function renameDone(sid) {
  try {
    const v = JSON.parse(fs.readFileSync(RENAME_WANT, 'utf8')) || {};
    delete v[sid];
    writeJSONAtomic(RENAME_WANT, v, { indent: 1 });
    renameCache.at = 0;
  } catch { }
}
const renameTried = new Map();
async function renameTick() {
  const want = renameWant();
  for (const [sid, title] of Object.entries(want)) {
    const hits = (await claudeSessionFiles(false)).filter(x => x.j.sessionId === sid);
    const hit = hits.filter(x => x.acct === hits[0]?.acct).pop(); // 第一個有這個對話的帳號，裡面最後一筆
    const acct = hit?.acct ?? null, j = hit?.j ?? null;
    const checked = TRIAL && j && await trialTarget(acct + ':' + sid);
    if (TRIAL && (!checked?.t || checked.j?.pid !== j.pid)) continue;
    if (!j) { if (Date.now() - (renameTried.get(sid) || 0) > 6 * 3600e3) renameDone(sid); continue; } // 對話不在跑了：留著給清單顯示，久了才清
    if (j.name === title) { renameDone(sid); continue; }
    if (Date.now() - (renameTried.get(sid) || 0) < 30000) continue;
    const s = TRIAL ? checked : await findSession(`${acct}:${sid}`).catch(() => null);
    if (!s?.t) continue;
    const scr = await capture(s.t, 14).catch(() => '');
    if (BUSY_RE.test(scr) || WAIT_RE.test(scr) || (queue.get(`${acct}:${sid}`) || []).length) continue;
    renameTried.set(sid, Date.now());
    await paste(s.t, '/rename ' + String(title).replace(/[\r\n]+/g, ' ').trim()).catch(e => console.warn('代打改名：' + e.message));
  }
}
// 開在哪個分區，就開在同名資料夾裡，新對話一開就知道是哪方面的事
// 「01M-客戶名」這種分區 → 01M…/客戶名 資料夾；找不到同名資料夾才退回總資料夾
function secDir(section) {
  const name = String(section || '');
  const m = name.match(/^(\d+[A-Z]?)-(.+)$/);
  const tries = [name];
  if (m) for (const d of fs.readdirSync(ROOT).filter(d => d.startsWith(m[1]) && d !== name)) tries.push(path.join(d, m[2]), d);
  for (const t of tries) { const d = path.join(ROOT, t); if (!t.includes('..') && usableDir(d)) return d; }
  return ROOT;
}
async function newTask(acct, section, text, opt = {}) {
  acct ||= defaultAccount();
  const a = ACCOUNTS[acct];
  if (!canLaunch(a)) throw new Error('這個帳號或 tmux 目前不能啟動');
  let cwd = opt.cwd;
  if (!cwd) {
    const workspace = workspaces().find(w => w.id === section || w.label === section);
    if (workspace) cwd = workspace.path;
    else {
      if (section && !(await secOrder()).includes(section)) throw new Error('找不到這個工作目錄或分區');
      cwd = section && usableDir(ROOT) ? secDir(section) : defaultWorkspace()?.path;
      if (section) opt.assignSec = section;
    }
  }
  // 家目錄：Claude 每次都要重按「信任這個資料夾」（只算這一次），一定卡 → 改開在預設工作資料夾
  if (cwd && path.resolve(cwd) === path.resolve(HOME)) cwd = defaultWorkspace()?.path || ROOT;
  const name = opt.scheduleName || `bridgecli-${acct}-${stamp()}-${crypto.randomBytes(3).toString('hex')}`;
  const { t, pid } = await launchPane(a, name, cwd, opt.args || [], opt);
  await tm(t, ['set-option', '-t', name, 'status', 'off']).catch(() => {});
  // 排程的首句由伺服器巡查送出，讓重啟或等待資料夾信任時仍能接續。
  if (opt.scheduleName) return { name, pane: t.pane };
  pending.set(name, { state: opt.label ? opt.label + '：開啟中' : '開啟中', at: Date.now() });
  pendT.set(name, t);
  pendWhat.set(name, a.label + (text ? '・' + String(text).replace(/\s+/g, ' ').slice(0, 12) + (String(text).length > 12 ? '…' : '') : ''));
  (async () => {
    try {
      let asking = 0, resumePick = '';
      const resuming = (opt.args || []).some(x => /^(-r|--resume|-c|--continue)(=|$)/.test(String(x)));
      for (let i = 0; i < 90 + asking; i++) {
        await sleep(1000);
        try { await run(TMUX, ['-S', t.sock, 'has-session', '-t', name]); } catch { throw new Error("can't find session"); }
        // Codex 一開就跳更新提示：自動按 Esc 跳過（不選 Update），不算在問人
        if (a.provider === 'codex' && await skipCodexUpdate(t)) { pending.set(name, { state: '跳過 Codex 更新提示', at: Date.now() }); continue; }
        // 接回舊對話：Claude 問要從摘要還是整段接回 → 照設定自動選（預設摘要），不算在問人
        if (a.provider === 'claude' && resuming) { const pick = await answerResumeChoice(t); if (pick) { resumePick = pick; pending.set(name, { state: RESUME_NOTE_TEXT[pick] + '中', at: Date.now() }); continue; } }
        const scr0 = await capture(t, 30);
        // 在問人（信任資料夾、要不要允許…）：網頁卡片上直接看畫面、按選項；等人按的時間不算逾時（最多等 30 分鐘）
        const askNow = /trust|信任/i.test(scr0) || WAIT_RE.test(scr0.split('\n').slice(-16).join('\n'));
        if (askNow && !(a.provider === 'claude' && /Esc to close/i.test(scr0) && !/trust|信任/i.test(scr0))) {
          if (asking < 1800) asking++;
          pending.set(name, { state: /trust|信任/i.test(scr0) ? '在問要不要信任這個資料夾，按「看畫面」選' : '在問你一件事，按「看畫面」回答', ask: true, at: Date.now() });
          continue;
        }
        if (a.provider !== 'claude') {
          if (i >= 3 && taskPromptReady(a, scr0)) {
            await sleep(800);
            if (text) await paste(t, text);
            pending.set(name, { state: '好了', at: Date.now() });
            return;
          }
          continue;
        }
        const kids = await psChildren();
        const ds = descendants(kids, pid);
        let found = null;
        for (const d of ds) if (fs.existsSync(path.join(ACCTS[acct].cfg, 'sessions', d + '.json'))) found = d;
        const scr = await capture(t, 30);
        // CLI 更新後偶爾先跳一頁新功能說明（底下寫 Enter to continue · Esc to close），不關掉就一直卡著
        if (!found && /Esc to close/i.test(scr) && !/trust|信任/i.test(scr)) { await tm(t, ['send-keys', '-t', t.pane, 'Escape']).catch(() => {}); continue; }
        // 停在「這段對話是別的帳號開的」：這是帳號登入的選擇，程式不替人選；標成在問人，不算開好
        if (otherAcctScreen(scr)) {
          const ri = (opt.args || []).findIndex(x => /^(-r|--resume)$/.test(String(x))), rsid = ri >= 0 ? String(opt.args[ri + 1] || '') : '';
          const own = !opt.ownerRetried && rsid ? await resumeAcctFor(acct, rsid, cwd).catch(() => '') : '';
          if (own) { // 關掉自己剛開的這個（沒按任何選項），改用開它的帳號重開；這邊的狀態跟著新開的那個走
            console.log('接回對話跳「別的帳號開的」，改用開它的帳號重開', rsid, acct, '→', own);
            pending.set(name, { state: (opt.label ? opt.label + '：' : '') + '改用開它的帳號（' + ACCOUNTS[own].label + '）重開中', at: Date.now() });
            await killManaged(t).catch(() => {});
            const r2 = await newTask(own, section, text, { ...opt, ownerRetried: true });
            for (let k = 0; k < 200; k++) {
              await sleep(1000);
              const p2 = pending.get(r2.name);
              if (p2 && (p2.state === '好了' || /開不起來|沒好|看畫面/.test(p2.state || ''))) { pending.set(name, { ...p2, at: Date.now() }); return; }
            }
            pending.set(name, { state: '改用開它的帳號重開，還沒好，按「看畫面」看它卡在哪', ask: true, at: Date.now() });
            return;
          }
          if (asking < 1800) asking++;
          pending.set(name, { state: '這段對話是別的帳號開的，Claude 在問要退出、換登入還是複製一份，按「看畫面」自己選', ask: true, at: Date.now() });
          continue;
        }
        if (found && i >= 2) {
          await sleep(1500);
          // 遠端控制：原本開著的（或管理視窗）接回後自動再打開；畫面上已經開著就不送。先開再送第一句，免得它忙起來
          if (opt.rc && autoRC()) { try { if (await rcEnsure(t)) await sleep(2500); } catch (e) { console.warn('自動開遠端控制：' + e.message); } }
          if (text) await paste(t, text);
          const j = JSON.parse(fs.readFileSync(path.join(ACCTS[acct].cfg, 'sessions', found + '.json'), 'utf8'));
          if (resumePick) resumeNoteAdd(`${acct}:${j.sessionId}`, resumePick);
          pending.set(name, { state: '好了', key: `${acct}:${j.sessionId}`, at: Date.now() });
          if (opt.assignSec) await editSecs({ op: 'assign', key: `${acct}:${j.sessionId}`, name: opt.assignSec }).catch(() => { });
          return;
        }
      }
      pending.set(name, { state: '開太久沒好，按「看畫面」看它卡在哪', ask: true, at: Date.now() });
      notifyManager('new:slow:' + name, `開新對話開了 90 秒還沒好（${pendWhat.get(name) || a.label}）。使用者打的字：${text ? '\n' + String(text).slice(0, 1500) : '（沒有）'}`);
    } catch (e) {
      const why = /can't find|no server/.test(e.message) ? '終端機視窗已結束，請在電腦查看 CLI 的啟動狀態' : e.message.slice(0, 120);
      pending.set(name, { state: '開不起來：' + why, at: Date.now() });
      notifyManager('new:fail:' + name, `開新對話失敗（${a.label}，資料夾 ${cwd}）：${why}。使用者打的字沒送出去，全文：${text ? '\n' + String(text).slice(0, 1500) : '（沒有）'}`);
    }
  })();
  return { name };
}

// 送回電腦桌面 App（網頁「送回電腦」和終端機裡的 `bridgecli 送回電腦` 共用）；delay＝先等 AI 回完這句
async function sendToDesktop(s, delay = 0) {
    const integration = desktopReturnFor(ACCOUNTS[s.acct]);
    if (!s.t || !integration) throw new Error('這個對話無法送回電腦');
    const name = 'handoff-' + crypto.randomBytes(6).toString('hex');
    const argv = integration.mode === 'prompt' ? null :
      integrationArgv(integration.argv, { '{sid}': s.sid, '{command}': ACCOUNTS[s.acct].cmd });
    if (integration.mode !== 'prompt' && (!argv || !sessionId.test(s.sid))) throw new Error('無法準備桌面接力');
    const status = state => pending.set(name, { state: '送回電腦：' + state, at: Date.now() });
    status('收起這邊中');
    if (TRIAL) await trialBeforeExit(s);
    forgetLive(`${s.acct}:${s.sid}`); // 送回桌面了，重開機後不在這邊接回
    (async () => {
      if (delay) await sleep(delay); // 先讓 AI 把這句回完，再請它離開
      if (TRIAL) await recheckTrial(s.t);
      await paste(s.t, integration.exitCommand || (s.codex || s.gemini ? '/quit' : '/exit'));
      if (integration.mode === 'prompt') {
        for (let i = 0; i < 20; i++) {
          await sleep(1000);
          if (!(await capture(s.t, 20)).includes(integration.prompt)) continue;
          await tm(s.t, ['send-keys', '-t', s.t.pane, integration.reply || 'y', 'Enter']);
          status('已交給電腦');
          return;
        }
        status('沒看到詢問，請看終端機');
        return;
      }
      await sleep(4000);
      await killManaged(s.t).catch(() => {});
      if (TRIAL && !(await trialState(s.acct + ':' + s.sid))?.closed) throw new Error(TRIAL_NO);
      const { stdout } = await run(argv[0], argv.slice(1), { timeout: 180000 });
      status((stdout.trim().split('\n').pop() || '送出了').slice(0, 100));
    })().catch(err => status(('失敗，' + err.message).slice(0, 100)));
    return { name };
}
async function closeTask(s, key, force = false) {
  if (!s?.t) throw new Error('這個對話不能從這裡收');
  if (TRIAL && !s.schedule) await recheckTrial(s.t);
  if (force) {
    if (!await killManaged(s.t)) throw new Error('無法確認是這裡開的終端機對話');
  } else {
    await paste(s.t, (s.codex || s.gemini) ? '/quit' : '/exit');
    if (!s.schedule) setTimeout(() => killManaged(s.t).catch(() => {}), 4000);
  }
  for (const m of queue.get(key) || []) qDone(key, m.id, 'dropped'); // 自己按收起：排隊的字不送了，網頁把字還回輸入框
  queue.delete(key); saveQueue();
  forgetLive(key); // 使用者自己收的：重開機後不用接回
}

// ---------- 重開機後接回 ----------
// 每輪巡查把BridgeCLI 管的活對話（能打字的終端機對話）記進 data/live-sessions.json：帳號、對話編號、資料夾、標題、啟動參數。
// 正常收掉（按收起、bridgecli 收、送回電腦）馬上拿掉；在終端機自己 /exit 的，伺服器還開著、不見超過 1 分鐘也拿掉。
// 伺服器開起來時，記著但已經不在的＝重開機前開著：管理視窗（notify.managerTitle）自動接回，
// 其他標「睡著」留在清單原位，打字送出或按「叫醒」才接回（開機時電腦很忙，不一次全部叫醒）。
const LIVEF = path.join(DATA, 'live-sessions.json');
const RESTORE = { managerDelayMs: 8000, goneMs: 60e3, keepDays: 7, scanEvery: 3, ...(CFG.restore || {}) };
let LIVE = readJSON(LIVEF, {});
if (!LIVE || typeof LIVE !== 'object' || Array.isArray(LIVE)) LIVE = {};
// 試用版：舊紀錄裡不是試用版自己開過的（以前巡查到正式 tmux 記進來的）不接回
if (TRIAL) for (const [k, e] of Object.entries(LIVE)) if (!e || e.sid !== trialSid(k) || e.acct !== k.split(':')[0] || !TRIAL_OWN.has(e.sid)) delete LIVE[k];
const WAKING = new Map(); // key -> { name, at }：叫醒中（還沒開好前，打的字先排隊）
let liveBooted = false, liveTick = 0;
function saveLive() {
  try { fs.mkdirSync(DATA, { recursive: true }); writeJSONAtomic(LIVEF, LIVE, { indent: 1 }); } catch (e) { console.error('活對話紀錄存不進去', e.message); }
}
function forgetLive(key) {
  WAKING.delete(key);
  if (LIVE[key]) { delete LIVE[key]; saveLive(); }
}
// 啟動參數只留這幾種（接回時照帶）；-r、-p、交代內容這些不留
const KEEP_FLAGS = { '--chrome': 0, '--no-chrome': 0, '--dangerously-skip-permissions': 0, '--permission-mode': 1, '--model': 1, '--add-dir': 1,
  '--dangerously-bypass-approvals-and-sandbox': 0, '--full-auto': 0, '--yolo': 0, '-m': 1 };
async function launchFlags(pid, a) {
  let cmd = '';
  try { cmd = (await run('ps', ['-o', 'command=', '-p', String(pid)], { timeout: 3000, ...CENV })).stdout.trim(); } catch { return []; }
  const tok = cmd.split(/\s+/), out = [], own = new Set(a?.args || []);
  for (let i = 1; i < tok.length; i++) {
    const t = tok[i], eq = t.indexOf('='), name = eq > 0 ? t.slice(0, eq) : t;
    if (!Object.hasOwn(KEEP_FLAGS, name)) continue;
    const pair = eq < 0 && KEEP_FLAGS[name] ? (tok[i + 1] && !tok[i + 1].startsWith('-') ? [t, tok[++i]] : null) : [t];
    if (pair && !own.has(name) && !out.includes(name)) out.push(...pair);
  }
  return out;
}
const liveable = x => x.canType && !x.scheduled && ['claude', 'codex', 'gemini'].includes(x.kind) && /^[0-9a-f-]{36}$/.test(String(x.key).split(':')[1] || '');
async function recordLive(all) {
  if (stopping) return; // 要關了（多半是關機）：不要把正在被關掉的對話當成「使用者收掉」
  const now = Date.now();
  // 試用版只記自己 tmux 裡的（看得到別的 tmux 也不記，重開機後才不會去接回正式的對話）
  const batch = new Map(), closed = new Set();
  if (TRIAL) {
    await trialRows(all, batch);
    for (const key of Object.keys(LIVE)) {
      if ((await trialState(key, batch))?.closed) closed.add(key);
    }
    if (batch.failed) return; // 活動狀態未知，整批保留到下輪再判斷
    if (!trialMarkOwn(all)) return;
  }
  const live = all.filter(x => liveable(x) && (!TRIAL || x.trialOwn)), liveKeys = new Set(live.map(x => x.key));
  for (const x of live) {
    const [acct, sid] = x.key.split(':'), old = LIVE[x.key], pid = x[listPid] || 0;
    const cwd = x[listCwd] || old?.cwd || '';
    LIVE[x.key] = {
      acct, sid, kind: x.kind, cwd, title: x.title, section: x.section || '', seen: now, since: old?.since || now, pid,
      ...(x.kind === 'claude' ? { rc: typeof x[listRc] === 'boolean' ? x[listRc] : !!old?.rc } : {}), // 遠端控制有沒有開（看不到底列時沿用上次的）
      args: old && old.pid === pid && Array.isArray(old.args) ? old.args : (pid ? await launchFlags(pid, ACCOUNTS[acct]) : []),
    };
  }
  for (const [key, e] of Object.entries(LIVE)) {
    if (liveKeys.has(key)) continue;
    if (TRIAL && batch.uncertain?.has(key)) continue;
    if (TRIAL && !closed.has(key)) {
      delete LIVE[key];
      continue;
    }
    if (!liveBooted) { if (!e.sleep) e.sleep = now; continue; } // 伺服器剛開、紀錄裡有但不在了＝重開機前開著
    if (e.sleep) { if (now - (e.seen || e.sleep) > RESTORE.keepDays * 86400e3 && !WAKING.has(key)) delete LIVE[key]; continue; }
    if (WAKING.has(key)) continue;
    // 開著的時候不見了＝在終端機自己收掉。一個都看不到時（tmux 整個沒了，多半是要關機）多等一陣子再算
    e.gone ||= now;
    if (now - e.gone > RESTORE.goneMs * (live.length ? 1 : 5)) delete LIVE[key];
  }
  if (!liveBooted) {
    liveBooted = true;
    if (Object.values(LIVE).some(e => e.sleep)) setTimeout(() => wakeManagers().catch(e => console.error('自動接回管理視窗', e.message)).then(() => wakeAllSleeping()).catch(e => console.error('自動叫醒', e.message)), RESTORE.managerDelayMs);
  }
  saveLive();
}
// 叫醒中的對話：開好了就讓排隊的字送進去；開不起來就記原因
function checkWaking(verified = null) {
  for (const [key, w] of WAKING) {
    const p = pending.get(w.name), e = LIVE[key];
    if (p?.state === '好了') {
      if (TRIAL && p.key && p.key !== key && verified?.get(w) !== p.key) continue;
      WAKING.delete(key);
      if (p.key && p.key !== key) { // 接回後換了對話編號：紀錄和排隊的字跟過去
        if (queue.has(key)) { for (const m of queue.get(key)) qDone(key, m.id, 'moved'); queue.set(p.key, [...(queue.get(p.key) || []), ...queue.get(key)]); queue.delete(key); saveQueue(); }
        delete LIVE[key]; saveLive();
      }
      continue;
    }
    const bad = p && /開不起來|沒好/.test(p.state || '');
    if (bad || Date.now() - w.at > 150e3) {
      WAKING.delete(key);
      if (e) { e.why = bad ? p.state.replace(/^叫醒：/, '') : '叫了 2 分半還沒好'; saveLive(); }
    }
  }
}
function acctLoggedIn(a) {
  if (a.provider === 'claude') return !a.loginFile || jsonHas(a.loginFile, 'oauthAccount');
  return otherLoggedIn(a);
}
// Codex、Gemini 有沒有登入：Codex 看自己 CODEX_HOME 的 auth.json；第一個 Gemini 看登入檔；
// 第二個以後的 Gemini 權杖存在它自己的資料夾（檔名 agy 沒公開）→ 跑 agy usage 看（有快取，背景跑，不卡畫面）
function otherLoggedIn(a) {
  if (a.provider === 'codex') return fs.existsSync(path.join(codexHomeOf(a), 'auth.json'));
  if (!a.ghome) return fs.existsSync(localPath(GEMINI.loginFile || '~/.gemini/oauth_creds.json'));
  const c = GEM_USAGE.get(a.id);
  if (!c?.at || Date.now() - c.at > (c.ok ? 5 * 60e3 : GEM_RECHECK())) agyUsage(a).catch(() => {});
  return !!c?.ok;
}
// agy usage：「Gemini Models	Weekly Limit Remaining	77%	<重置時間>」；沒登入會說 Please sign in
const GEM_USAGE = new Map(); // 帳號 id -> { at, ok, data }
const GEM_RECHECK = () => (Number(CFG.gemini.loginCheckSeconds) || 30) * 1000; // 還沒登入的多久再看一次
const GEM_RUNNING = new Map();
function agyBin(a) {
  return executable(a.agyCommand) || (path.basename(a.cmd || '') === 'agy' ? a.cmd : null) || executable('agy') || executable('~/.local/bin/agy');
}
function agyUsage(a, maxAge = 5 * 60e3) {
  const c = GEM_USAGE.get(a.id);
  if (c?.at && Date.now() - c.at < (c.ok ? maxAge : Math.min(maxAge, GEM_RECHECK()))) return Promise.resolve(c); // 還沒登入的 30 秒就再看一次（剛登好要快點變）
  if (GEM_RUNNING.has(a.id)) return GEM_RUNNING.get(a.id);
  const p = (async () => {
    const bin = agyBin(a);
    if (!bin) return { at: Date.now(), ok: false, data: null };
    const env = { ...process.env, ...a.env };
    for (const k of Object.keys(env)) if (env[k] === null) delete env[k];
    let text = '';
    try { const r = await run(bin, ['usage'], { env, cwd: gemBase(a), timeout: 20000, maxBuffer: 1e6 }); text = r.stdout + '\n' + r.stderr; }
    catch (e) { text = String(e.stdout || '') + '\n' + String(e.stderr || ''); }
    const m = text.match(/Weekly Limit Remaining\s+(\d+(?:\.\d+)?)%\s*(\S*)/i);
    const v = m ? { at: Date.now(), ok: true, data: { limits: [{ kind: 'seven_day', percentUsed: 100 - Number(m[1]), resetsAt: m[2] && !isNaN(Date.parse(m[2])) ? new Date(m[2]).toISOString() : null }], at: new Date().toISOString() } }
      : { at: Date.now(), ok: !/sign in|log ?in|not signed|unauthenticated/i.test(text) && !!GEM_USAGE.get(a.id)?.ok, data: null };
    GEM_USAGE.set(a.id, v);
    return v;
  })().finally(() => GEM_RUNNING.delete(a.id));
  GEM_RUNNING.set(a.id, p);
  return p;
}
// 叫不醒的原因（空字串＝可以叫）
async function sleepWhy(e) {
  const a = ACCOUNTS[e.acct];
  if (!a || !available(a)) return '這個帳號已經不在設定裡';
  if (!TMUX) return '電腦上找不到 tmux';
  if (!canLaunch(a)) return a.label + ' 的程式找不到，開不起來';
  if (!acctLoggedIn(a)) return a.label + ' 還沒登入';
  if (!usableDir(e.cwd)) return '資料夾不在了：' + tildify(e.cwd || '（沒記到）');
  if (a.provider === 'claude' && !await transcriptPath(e.acct, e.sid, e.cwd)) return '找不到這個對話的存檔';
  return '';
}
async function wakeSession(key, text = '', acct = '') {
  if (TRIAL) {
    const state = await trialState(key);
    if (!state || (!state.closed && !WAKING.has(key))) throw new Error(TRIAL_NO);
  }
  const e = LIVE[key];
  const w = WAKING.get(key);
  if (!w && !e?.sleep) throw new Error('這個對話不是睡著的');
  if (w) { // 已經在叫了：字先排隊，開好再送
    if (!text) return { name: w.name, waking: true };
    const m = qPush(key, text);
    return { queued: m.id, waking: true };
  }
  const who = acct && ACCTS[acct] && e.kind === 'claude' ? acct : e.acct;
  const why = await sleepWhy({ ...e, acct: who });
  if (why) { e.why = why; saveLive(); throw new Error(why); }
  const flags = Array.isArray(e.args) ? e.args : [];
  const args = e.kind === 'gemini' ? [...flags, '--conversation=' + e.sid] : e.kind === 'codex' ? [...flags, 'resume', e.sid] : [...flags, '-r', e.sid];
  // 前面還有排隊沒送的（伺服器重開前排的）：這句也排在後面，開好照順序送，不插隊
  let queued = '';
  if (!TRIAL && text && (queue.get(key) || []).length) { queued = qPush(key, text).id; text = ''; }
  const options = { cwd: e.cwd, args, label: '叫醒', rc: e.kind === 'claude' && (e.rc === true || isManagerTitle(e.title)) };
  const r = TRIAL ? await trialResume(key, who, '', options) : await newTask(who, '', text, options);
  if (TRIAL && text) queued = qPush(key, text).id;
  if (e.kind === 'gemini') resumedGemini.set(r.name, e.sid);
  if (e.kind === 'codex') resumedCodex.set(r.name, e.sid);
  WAKING.set(key, { name: r.name, at: Date.now() });
  delete e.why; saveLive();
  return { ...r, woke: true, ...(queued ? { queued } : {}) };
}
// ① Claude 2.1.347 起，接回「別的帳號開的」對話會先跳「This session belongs to another account」（退出／換登入／複製到目前帳號），沒人選就一直卡著。
//    幾個帳號的對話存檔可以放在同一個資料夾（projects 連到同一處），存檔裡 type: session-owner 記著是哪個帳號開的。
//    （不是每段都會跳：實測有的帳號接別人開的照常開，有的才跳，所以平常照原本的帳號接，不先換。）
//    真的跳了這個畫面：程式不替人選任何一項，只把自己剛開的這個視窗關掉，改用存檔記的那個帳號重開一次；
//    找不到開的人、那個帳號現在不能用、或換了還是跳，就停在那個畫面標成「在問人」，由人自己選。
function acctUuid(a) {
  try { return JSON.parse(fs.readFileSync(a.loginFile, 'utf8')).oauthAccount?.accountUuid || ''; } catch { return ''; }
}
function lastOwnerIn(text) {
  let uuid = '';
  for (const l of String(text || '').split('\n')) {
    if (!l.includes('"session-owner"')) continue;
    try { const d = JSON.parse(l); if (d.type === 'session-owner' && d.accountUuid) uuid = String(d.accountUuid); } catch { }
  }
  return uuid;
}
async function sessionOwnerUuid(file) {
  try {
    const tail = lastOwnerIn(await readTail(file, 512e3));
    if (tail) return tail;
    const st = await fsp.stat(file);
    return st.size > 512e3 && st.size < 80e6 ? lastOwnerIn(await fsp.readFile(file, 'utf8')) : '';
  } catch { return ''; }
}
async function ownerAcct(file) {
  const uuid = file ? await sessionOwnerUuid(file) : '';
  if (!uuid) return '';
  const hit = Object.values(ACCOUNTS).find(a => a.provider === 'claude' && available(a) && ACCTS[a.id] && acctUuid(a) === uuid);
  return hit?.id || '';
}
// 跳了「別的帳號開的」之後改用哪個帳號：存檔記的開的人能開、有登入才算，不然回空字串（不換）
async function resumeAcctFor(want, sid, cwd) {
  const f = ACCTS[want] && sessionId.test(sid || '') ? await transcriptPath(want, sid, cwd) : null;
  const own = await ownerAcct(f);
  if (!own || own === want) return '';
  const a = ACCOUNTS[own];
  if (!canLaunch(a) || !acctLoggedIn(a)) return '';
  return own;
}
// ② 標題含 managerTitle 的對話可能有好幾個（例如換過帳號的舊那個和新那個）。接回和通知都只挑「最近用的」那一個：
//    看對話存檔裡最後一句話的時間；讀不到就用最後看到的時間；一樣就照代號排，結果固定。
async function lastUsedAt(acct, sid, cwd) {
  try {
    if (!ACCTS[acct] || !sessionId.test(sid || '')) return 0;
    const f = await transcriptPath(acct, sid, cwd);
    if (!f) return 0;
    const lines = (await readTail(f, 512e3)).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!/"type":"(user|assistant)"/.test(lines[i])) continue;
      try { const t = Date.parse(JSON.parse(lines[i]).timestamp || ''); if (t) return t; } catch { }
    }
  } catch { }
  return 0;
}
async function pickManagers(cands) { // cands: [{ key, cwd, seen }] → 最近用的排最前面
  const scored = await Promise.all(cands.map(async c => {
    const [acct, sid] = String(c.key).split(':');
    return { ...c, used: (await lastUsedAt(acct, sid, c.cwd)) || c.seen || 0 };
  }));
  return scored.sort((a, b) => (b.used - a.used) || String(a.key).localeCompare(String(b.key)));
}
// 開機後自動接回管理視窗：已經有一個開著就不再開；有好幾個睡著的，只接最近用的那個（接不回來才換下一個）
async function wakeManagers() {
  const want = CFG.notify?.managerTitle;
  if (!want) return;
  const all = await listSessions();
  if (all.some(x => x.canType && String(x.title || '').includes(want))) return;
  const cand = (await pickManagers(Object.entries(LIVE).filter(([, e]) => e.sleep && String(e.title || '').includes(want))
    .map(([key, e]) => ({ key, cwd: e.cwd, seen: e.seen || e.sleep || 0 })))).map(c => [c.key]);
  for (const [key] of cand) {
    try { const r = await wakeSession(key); console.log('重開機後自動接回管理視窗', key, r.name); return; }
    catch (err) { console.log('管理視窗接不回來', key, err.message); }
  }
}
// 管理視窗接回後，其他睡著的每隔 wakeGapMs 叫醒一個（開機時電腦很忙，不一次全開）
// 設定 restore.autoWakeAll=false 就回到「睡著、打字才叫醒」
async function wakeAllSleeping() {
  if (RESTORE.autoWakeAll === false) return;
  const want = CFG.notify?.managerTitle;
  const keys = Object.entries(LIVE).filter(([, e]) => e.sleep && !e.why && !(want && String(e.title || '').includes(want)))
    .sort((a, b) => (b[1].seen || 0) - (a[1].seen || 0)).map(([k]) => k);
  for (const key of keys) {
    await new Promise(r => setTimeout(r, RESTORE.wakeGapMs ?? 15000));
    if (!LIVE[key]?.sleep || WAKING.has(key)) continue;
    try { const r = await wakeSession(key); console.log('重開機後自動叫醒', key, r.name); }
    catch (err) { console.log('自動叫醒失敗', key, err.message); }
  }
}
// 清單上的「睡著」列：留在原本的分區、照最後看到的時間排
function sleepRows(list) {
  const have = new Set(list.map(x => x.key)), sids = new Set(list.map(x => x.key.split(':')[1]));
  const pn = webPinsSafe(), tt = webTitles(), w = webSecs();
  return Object.entries(LIVE).filter(([k, e]) => e.sleep && !have.has(k) && !sids.has(e.sid)).map(([key, e]) => {
    const wk = WAKING.get(key);
    let section = w.assign[key] || e.section || '';
    if (w.removed.includes(section)) section = '';
    return {
      key, acct: e.acct, kind: e.kind, acctLabel: ACCOUNTS[e.acct]?.label || e.acct, title: tt[key] || e.title || '（還沒取名）', section,
      status: 'sleep', canType: true, where: '睡著', ctx: null, mtime: e.seen || e.sleep || 0, pinned: !!pn[key],
      last: wk ? '叫醒中…' : e.why ? '叫不醒：' + e.why : '重開機前開著，打字會自動叫醒',
      sleep: { since: e.sleep, why: e.why || '', waking: !!wk },
    };
  });
}

// ---------- AI 自己改名、自己歸分區（bridgecli 小工具打進來；角色機在沒有桌面 App 時用）----------
const TITF = path.join(DATA, 'titles.json');
const PINF = path.join(DATA, 'pins.json');
function webPins() { let t; try { t = fs.readFileSync(PINF, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } return JSON.parse(t); } // 壞掉就報錯、不當成空的（免得蓋掉）
function webPinsSafe() { try { return webPins(); } catch { return {}; } }
// ---------- 釘選訊息（手機、電腦同一份）----------
// data/msgpins.json：{ 對話key: [{ id, r, t, ts, at }] }；id＝網頁對訊息算的短雜湊，t＝釘選當下存的文字片段（訊息被捲出載入範圍也看得到）
const MPINF = path.join(DATA, 'msgpins.json');
const MPIN_ID = /^[0-9a-f]{6,16}$/;
function msgPinsAll() { return readJSON(MPINF, {}); }
function msgPinsOf(key) { const l = msgPinsAll()[key]; return Array.isArray(l) ? l : []; }
function msgPinSet(key, b) {
  const all = msgPinsAll(), id = String(b.id || '');
  if (!MPIN_ID.test(id)) throw new Error('訊息代號不對');
  let l = (Array.isArray(all[key]) ? all[key] : []).filter(p => p.id !== id);
  if (b.on) {
    if (l.length >= 100) throw new Error('一個對話最多釘 100 則');
    l.push({ id, r: b.r === 'me' ? 'me' : 'ai', t: String(b.t || '').replace(/\s+/g, ' ').trim().slice(0, 300), ts: String(b.ts || '').slice(0, 40), at: Date.now() });
  }
  if (l.length) all[key] = l; else delete all[key];
  writeJSONAtomic(MPINF, all, { indent: 1 });
  return l;
}
// ---------- 網頁連結收集＋釘選 ----------
// /api/links：從整份存檔（不只載入的那段）找對話裡出現過的網址（只看看得到的話：你講的、AI 回的），去重、最新的在上面
// 存檔只會往後加 → 記住掃到哪個位置，下次只讀新加的那段；檔變小（被重寫）才整份重掃。檔沒變就直接回上次的
const LINK_RE = /https?:\/\/[^\s<>"'`\\　-鿿＀-￯（）「」『』【】《》〈〉，。、；：！？]+/g;
const linkCache = new Map(); // file → { size, mtime, off, map: Map(url → link) }
function linkTrim(u) {
  u = u.replace(/[.,;:!?*_~'"\]}>]+$/, '');
  while (u.endsWith(')') && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) u = u.slice(0, -1);
  return u;
}
function linkNote(text, idx, title) {
  // 前後一句：網址所在那行，拿掉網址和 markdown 符號；那行只有網址就拿上一行
  const lines = text.split('\n');
  let pos = 0, li = 0;
  for (; li < lines.length; li++) { if (idx < pos + lines[li].length + 1) break; pos += lines[li].length + 1; }
  const tidy = l => String(l || '').replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1').replace(LINK_RE, ' ').replace(/[`*#>|_]+/g, ' ').replace(/^\s*[-•\d.]+\s+/, '').replace(/\s+/g, ' ').replace(/[：:（(\s]+$/, '').replace(/^[(（)）\[\]\s，,。、：:]+/, '').replace(/\(\s*\)|（\s*）/g, '').trim();
  let n = tidy(lines[li]);
  for (let k = li - 1; (n.length < 2 || n === title) && k >= 0 && k >= li - 2; k--) n = tidy(lines[k]) || n; // 那行只有網址（或只有連結標題）就拿上一行
  return n.slice(0, 80);
}
function linksFromItems(items, map) {
  for (const it of items) {
    if ((it.r !== 'me' && it.r !== 'ai') || !it.t) continue;
    const t = String(it.t), at = tsMsServer(it.ts);
    for (const m of t.matchAll(LINK_RE)) {
      const url = linkTrim(m[0]);
      let host = ''; try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) continue; host = u.host; } catch { continue; }
      if (!host || url.length > 2000) continue;
      // markdown 連結 [標題](網址) → 用標題
      const before = t.slice(Math.max(0, m.index - 200), m.index), md = before.match(/\[([^\]\n]{1,80})\]\($/);
      const title = md ? md[1].trim() : '';
      const old = map.get(url);
      if (old) { old.last = Math.max(old.last, at); old.n++; if (!old.title && title) old.title = title; map.delete(url); map.set(url, old); }
      else map.set(url, { url, host, title, note: linkNote(t, m.index, title), at, last: at, r: it.r, n: 1 });
    }
  }
  while (map.size > 3000) map.delete(map.keys().next().value);
}
function tsMsServer(v) { return typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v || '') || 0; }
async function linksOf(file, parser) {
  const st = await fsp.stat(file);
  let c = linkCache.get(file);
  if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.map;
  if (!c || st.size < c.off) c = { off: 0, map: new Map() };
  const fh = await fsp.open(file, 'r');
  try {
    const CH = 8 * 1024 * 1024;
    let off = c.off, rest = Buffer.alloc(0);
    while (off < st.size) {
      const len = Math.min(CH, st.size - off), buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, off); off += bytesRead;
      if (!bytesRead) break;
      const all = Buffer.concat([rest, buf.subarray(0, bytesRead)]), nl = all.lastIndexOf(10);
      if (nl < 0) { rest = all; continue; }
      linksFromItems(parser(all.subarray(0, nl + 1).toString('utf8')), c.map);
      rest = all.subarray(nl + 1);
    }
    c.off = off - rest.length; // 最後沒換行的半行留到下次
  } finally { await fh.close(); }
  c.size = st.size; c.mtime = st.mtimeMs;
  linkCache.set(file, c);
  if (linkCache.size > 60) linkCache.delete(linkCache.keys().next().value);
  return c.map;
}
// 釘選的網頁：data/linkpins.json { all: [ {url,title,host,at} ], chats: { 對話key: [ … ] } }；all＝全部對話共用（預設）
const LPINF = path.join(DATA, 'linkpins.json');
// 用量總覽的帳號順序：data/usage-order.json { order: [帳號名…] }，所有裝置共用
const UORDF = path.join(DATA, 'usage-order.json');
function usageOrder() { const j = readJSON(UORDF, {}); return Array.isArray(j.order) ? j.order : null; }
const URL_OK = u => typeof u === 'string' && u.length <= 2000 && /^https?:\/\/[^\s]+$/.test(u) && (() => { try { return !!new URL(u).host; } catch { return false; } })();
function linkPinsAll() { const j = readJSON(LPINF, {}); return { all: Array.isArray(j.all) ? j.all : [], chats: j.chats && typeof j.chats === 'object' ? j.chats : {} }; }
function linkPinsFor(key) {
  const j = linkPinsAll();
  return [...j.all.map(p => ({ ...p, scope: 'all' })), ...((key && Array.isArray(j.chats[key])) ? j.chats[key].map(p => ({ ...p, scope: 'chat' })) : [])].sort((a, b) => b.at - a.at);
}
function linkPinSet(b) {
  const url = String(b.url || '').trim();
  if (!URL_OK(url)) throw new Error('網址不對');
  const key = b.key ? String(b.key) : '';
  if (key && !validKey(key)) throw new Error('對話代號不對');
  const j = linkPinsAll();
  const rm = l => (Array.isArray(l) ? l : []).filter(p => p.url !== url);
  // 同一個網址只放一處：釘到共用就從這個對話拿掉，反過來也是
  j.all = rm(j.all); if (key) { j.chats[key] = rm(j.chats[key]); if (!j.chats[key].length) delete j.chats[key]; }
  if (b.on) {
    const p = { url, host: new URL(url).host, title: String(b.title || '').replace(/\s+/g, ' ').trim().slice(0, 120), at: Date.now() };
    if (key && b.scope === 'chat') { const l = j.chats[key] || []; if (l.length >= 100) throw new Error('一個對話最多釘 100 個網址'); l.push(p); j.chats[key] = l; }
    else { if (j.all.length >= 200) throw new Error('共用最多釘 200 個網址'); j.all.push(p); }
  }
  writeJSONAtomic(LPINF, j, { indent: 1 });
  return linkPinsFor(key);
}
// ---------- 通知欄的事件（剛做完、出錯了）----------
// 跟推播同一個判斷（在做→停下來）；/api/list 被讀時和推播巡查時都會看一次，誰先看到誰記。存 data/notes.json，重開不會掉
const NOTEF = path.join(DATA, 'notes.json');
const noteState = new Map();
let NOTES = readJSON(NOTEF, []); if (!Array.isArray(NOTES)) NOTES = [];
const ERR_RE = /^(⚠|API Error|Error\b|錯誤)|API Error|usage limit|rate.?limit|overloaded|limit reached|額度用完|Request timed out/i;
function noteEvents(list) {
  let changed = false;
  for (const x of list) {
    const prev = noteState.get(x.key);
    noteState.set(x.key, x.status);
    if (prev !== 'busy' || x.status === 'busy' || x.status === 'closing') continue;
    const last = String(x.last || '').replace(/\s+/g, ' ').trim();
    const err = ERR_RE.test(last);
    NOTES.push({ id: crypto.randomBytes(5).toString('hex'), k: err ? 'err' : 'done', key: x.key, title: String(x.title || '').slice(0, 80), who: x.kind === 'codex' ? 'Codex' : x.kind === 'gemini' ? 'Gemini' : (x.acctLabel || ''), text: last.slice(0, 120), at: Date.now() });
    changed = true;
  }
  if (!changed) return;
  const cut = Date.now() - 24 * 3600e3;
  NOTES = NOTES.filter(n => n.at > cut).slice(-60);
  try { writeJSONAtomic(NOTEF, NOTES); } catch (e) { console.error('通知紀錄存不進去', e.message); }
}
const notesRecent = () => { const cut = Date.now() - 24 * 3600e3; return NOTES.filter(n => n.at > cut); };
function webTitles() { return readJSON(TITF); }
// ---------- Codex／Gemini 列的名字 ----------
// 名字表、session_index.jsonl 都看檔案有沒有變才重讀；session_index 只往後讀新加的行，每個對話只留最新一筆
const titleFileCache = new Map();
function cliTitleMap() {
  const out = {};
  for (const f of (Array.isArray(CFG.cliTitleFiles) ? CFG.cliTitleFiles : []).map(localPath).filter(Boolean)) {
    let st; try { st = fs.statSync(f); } catch { titleFileCache.delete(f); continue; }
    let c = titleFileCache.get(f);
    if (!c || c.m !== st.mtimeMs || c.s !== st.size) {
      let v = {}; try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) v = j; } catch { }
      titleFileCache.set(f, c = { m: st.mtimeMs, s: st.size, v });
    }
    for (const [k, n] of Object.entries(c.v)) if (typeof n === 'string' && n.trim()) out[k] = n.trim();
  }
  return out;
}
const codexIndexCache = new Map(); // 檔案 → { ino, off, names: Map(對話編號 → { n, at }) }
function codexThreadNames(a) {
  const file = path.join(codexHomeOf(a), 'session_index.jsonl');
  let st; try { st = fs.statSync(file); } catch { codexIndexCache.delete(file); return null; }
  let c = codexIndexCache.get(file);
  if (!c || c.ino !== st.ino || st.size < c.off) c = { ino: st.ino, off: 0, names: new Map() }; // 換檔或被截短：從頭讀
  if (st.size > c.off) {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(st.size - c.off);
      const got = fs.readSync(fd, buf, 0, buf.length, c.off);
      const end = buf.subarray(0, got).lastIndexOf(10); // 只吃到最後一個換行，寫到一半的那行下次再讀
      if (end >= 0) {
        for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
          let j; try { j = JSON.parse(line); } catch { continue; }
          if (!j || typeof j.id !== 'string' || typeof j.thread_name !== 'string') continue;
          const at = Date.parse(j.updated_at) || 0, p = c.names.get(j.id);
          if (!p || at >= p.at) c.names.set(j.id, { n: j.thread_name.replace(/\s+/g, ' ').trim(), at });
        }
        c.off += end + 1;
      }
    } catch { } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { } }
  }
  codexIndexCache.set(file, c);
  return c.names;
}
// 網頁上改的名字由呼叫的地方最後再蓋（webTitles）；這裡管：名字表（對話編號、pid）> Codex 自己記的 > 原本的（第一句）
function cliTitle(kind, a, sid, pid, fallback) {
  const m = cliTitleMap();
  return (sid && m[sid]) || (pid && m['pid' + pid]) || (kind === 'codex' && sid && a && codexThreadNames(a)?.get(sid)?.n) || fallback;
}
function acctOfCfg(cfg, sid) {
  const matches = Object.values(ACCTS).filter(a => a.cfg === localPath(cfg));
  return matches.find(a => claudeSessionIn(a, sid))?.id || matches[0]?.id;
}
function claudeSessionIn(a, sid) {
  const dir = path.join(a.cfg, 'sessions');
  try {
    return fs.readdirSync(dir).some(f => {
      if (!f.endsWith('.json')) return false;
      try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).sessionId === sid; } catch { return false; }
    });
  } catch { return false; }
}
async function selfEdit(b) {
  if (b.op === 'get') { // 角色機檢查用：查這個對話在網頁上的標題、分區，和全部標題（算下一號）
    const sid = String(b.sid || ''); if (!sessionId.test(sid)) throw new Error('對話編號不對');
    const t = webTitles(), a = webSecs().assign, key = Object.keys(t).concat(Object.keys(a)).find(k => k.endsWith(':' + sid)) || '';
    const known = !!key || Object.values(ACCTS).some(a => claudeSessionIn(a, sid));
    return { ok: true, known, key, title: t[key] || '', section: a[key] || '', titles: Object.values(t) };
  }
  const sid = String(b.sid || ''), acct = acctOfCfg(b.cfg, sid);
  if (!acct || !sessionId.test(sid)) throw new Error('找不到是哪個對話（要在 Claude 終端機裡跑）');
  const key = `${acct}:${sid}`, v = String(b.value || '').replace(/[\r\n]/g, ' ').trim();
  const target = TRIAL && await trialTarget(key);
  if (TRIAL && !target?.t) throw new Error(TRIAL_NO);
  if (b.op === 'title') {
    if (!v) throw new Error('名稱不能空著');
    const t = webTitles(); t[key] = v.slice(0, 80);
    fs.mkdirSync(path.dirname(TITF), { recursive: true }); fs.writeFileSync(TITF, JSON.stringify(t, null, 1));
    return { ok: true, key, title: t[key] };
  }
  if (b.op === 'todesk') { // 終端機沒有電腦控制，要用時 AI 自己跑 `bridgecli 送回電腦`
    const s = TRIAL ? target : await findSession(key);
    if (!s?.t) throw new Error('這個對話不是 BridgeCLI 開的終端機，本來就在桌面');
    const r = await sendToDesktop(s, 5000);
    return { ok: true, key, ...r };
  }
  if (b.op === 'close') { // BridgeCLI 開的終端機對話自己打 /收，等它回完這句再收（跟網頁「收起對話」一樣）
    const s = TRIAL ? target : await findSession(key);
    if (!s?.t) throw new Error('這個對話不是 BridgeCLI 開的終端機，不能從這裡收');
    CLOSING.set(key, Date.now());
    setTimeout(() => closeTask(s, key).catch(e => console.log('bridgecli 收 失敗', key, e.message)), 5000);
    return { ok: true, key };
  }
  if (b.op === 'section') {
    if (v && !(await secOrder()).includes(v)) await editSecs({ op: 'add', name: v });
    if (TRIAL) await recheckTrial(target.t);
    await editSecs({ op: 'assign', key, name: v });
    return { ok: true, key, section: v };
  }
  throw new Error('不知道要做什麼');
}
// 角色機：裝了沒、要不要問
const PREF_F = path.join(DATA, 'prefs.json');
function prefs() { return readJSON(PREF_F); }
function setPref(k, v) { const p = prefs(); p[k] = v; fs.mkdirSync(path.dirname(PREF_F), { recursive: true }); fs.writeFileSync(PREF_F, JSON.stringify(p, null, 1)); }
function roleInstalled() {
  const cfg = localPath(CFG.role?.configDir) || ACCTS[defaultClaude() || Object.keys(ACCTS)[0]]?.cfg;
  if (!CFG.role?.repository || !cfg) return false;
  if (['角色機', ...(CFG.role.hooks || [])].some(hook => fs.existsSync(path.join(cfg, 'hooks', hook)))) return true;
  try { return /角色機/.test(fs.readFileSync(path.join(cfg, 'CLAUDE.md'), 'utf8')); } catch { return false; }
}

function jsonHas(file, key) {
  try { return !!JSON.parse(fs.readFileSync(file, 'utf8'))[key]; } catch { return false; }
}
function cliStatus() {
  return Object.values(ACCOUNTS).filter(available).map(a => {
    const loggedIn = a.provider === 'claude' ? jsonHas(a.loginFile, 'oauthAccount') : otherLoggedIn(a);
    return { id: a.id, label: a.label, kind: a.provider, installed: !!a.cmd, loggedIn, phoneOK: canLaunch(a) && (a.provider !== 'codex' || !!a.deviceAuth), localOK: canLaunch(a),
      ...(a.extra ? { extra: true, dir: tildify(a.codexHome || a.ghome) } : {}) };
  });
}
// ---------- 共用 Chrome（Playwright 擴充）----------
// 各帳號接同一個 Chrome 人員：不用每個帳號各自登入 Chrome 擴充。帳號可以個別關掉（關掉的只用自己原本的瀏覽器工具）。
const PW_EXT_ID = 'mmlmfjhmonkocbjadbfplnigmagldckm';
const CHROME_DATA = process.platform === 'darwin' ? path.join(HOME, 'Library/Application Support/Google/Chrome') : path.join(HOME, '.config/google-chrome');
function sharedCfg() {
  const sc = { enabled: false, profile: 'Default', name: 'shared-chrome', token: '', tokenFile: '', off: [], replace: {}, ...(CFG.browser?.shared || {}) };
  sc.tokenPath = sc.tokenFile ? localPath(sc.tokenFile) : path.join(DATA, 'playwright-token');
  sc.fixedToken = !!sc.token; // 設定檔直接寫死的不由按鈕管
  if (!sc.token) sc.token = readOptional(sc.tokenPath).trim();
  return sc;
}
// ---------- 免確認通行碼：程式自己從 Chrome 讀 Playwright 擴充的通行碼（不用使用者去 manage 頁複製）----------
// 擴充把通行碼放在自己的 localStorage「auth-token」；Chrome 存成 LevelDB（Local Storage/leveldb）。下面是只讀的極簡 LevelDB 讀法（含 snappy 解壓），只用 Node 內建。
// 通行碼不印到畫面、紀錄、回應；存檔只有本人讀得到（0600）。
function ldbVarint(b, o) { let r = 0, s = 0, c; do { c = b[o++]; r += (c & 0x7f) * 2 ** s; s += 7; } while (c & 0x80); return [r, o]; }
function ldbSnappy(src) {
  let [len, i] = ldbVarint(src, 0); const out = Buffer.alloc(len); let o = 0;
  while (i < src.length) {
    const t = src[i++], k = t & 3;
    if (k === 0) {
      let n = t >> 2;
      if (n >= 60) { const w = n - 59; n = 0; for (let j = 0; j < w; j++) n |= src[i++] << (8 * j); }
      n += 1; src.copy(out, o, i, i + n); i += n; o += n;
    } else {
      let n, off;
      if (k === 1) { n = ((t >> 2) & 7) + 4; off = ((t >> 5) << 8) | src[i++]; }
      else if (k === 2) { n = (t >> 2) + 1; off = src[i] | (src[i + 1] << 8); i += 2; }
      else { n = (t >> 2) + 1; off = src.readUInt32LE(i); i += 4; }
      for (let j = 0; j < n; j++, o++) out[o] = out[o - off];
    }
  }
  return out;
}
function* ldbBlock(blk) {
  const n = blk.readUInt32LE(blk.length - 4), end = blk.length - 4 - 4 * n;
  let o = 0, key = Buffer.alloc(0);
  while (o < end) {
    let sh, ns, vl; [sh, o] = ldbVarint(blk, o); [ns, o] = ldbVarint(blk, o); [vl, o] = ldbVarint(blk, o);
    key = Buffer.concat([key.subarray(0, sh), blk.subarray(o, o + ns)]); o += ns;
    yield [key, blk.subarray(o, o + vl)]; o += vl;
  }
}
function* ldbTable(buf) {
  const rd = (off, size) => buf[off + size] === 1 ? ldbSnappy(buf.subarray(off, off + size)) : buf.subarray(off, off + size);
  const foot = buf.subarray(buf.length - 48); let p = 0, x, io, is; [x, p] = ldbVarint(foot, p); [x, p] = ldbVarint(foot, p); [io, p] = ldbVarint(foot, p); [is, p] = ldbVarint(foot, p);
  for (const [, h] of ldbBlock(rd(io, is))) {
    let q = 0, bo, bs; [bo, q] = ldbVarint(h, q); [bs, q] = ldbVarint(h, q);
    for (const [ik, v] of ldbBlock(rd(bo, bs))) {
      const tr = ik.subarray(ik.length - 8);
      yield { key: ik.subarray(0, ik.length - 8), seq: Number(tr.readBigUInt64LE() >> 8n), del: tr[0] === 0, val: v };
    }
  }
}
function* ldbLog(buf) {
  let o = 0, parts = [];
  while (o + 7 <= buf.length) {
    const left = 32768 - (o % 32768);
    if (left < 7) { o += left; continue; }
    const len = buf.readUInt16LE(o + 4), type = buf[o + 6];
    if (type === 0 && len === 0) { o += left; continue; }
    const data = buf.subarray(o + 7, o + 7 + len); o += 7 + len;
    if (type === 1 || type === 2) parts = [data]; else parts.push(data);
    if (type !== 1 && type !== 4) continue;
    const b = Buffer.concat(parts); parts = [];
    if (b.length < 12) continue;
    let seq = Number(b.readBigUInt64LE(0)), q = 12;
    for (let c = 0, cnt = b.readUInt32LE(8); c < cnt && q < b.length; c++, seq++) {
      const t = b[q++]; let kl, vl; [kl, q] = ldbVarint(b, q); const key = b.subarray(q, q + kl); q += kl;
      if (t === 1) { [vl, q] = ldbVarint(b, q); yield { key, seq, del: false, val: b.subarray(q, q + vl) }; q += vl; }
      else yield { key, seq, del: true, val: null };
    }
  }
}
function chromeExtStorage(profile, extId, name) {
  const dir = path.join(CHROME_DATA, profile, 'Local Storage', 'leveldb');
  const want = Buffer.from(`_chrome-extension://${extId}\u0000\u0001${name}`, 'latin1');
  let best = null, files = [];
  try { files = fs.readdirSync(dir); } catch { return null; }
  for (const f of files) {
    if (!/\.(ldb|log)$/.test(f)) continue;
    try { const buf = fs.readFileSync(path.join(dir, f)); for (const e of (f.endsWith('.ldb') ? ldbTable(buf) : ldbLog(buf))) if (e.key.equals(want) && (!best || e.seq > best.seq)) best = e; }
    catch { /* 寫到一半或壞檔：略過這份 */ }
  }
  if (!best || best.del || !best.val?.length) return null;
  return best.val[0] === 1 ? best.val.subarray(1).toString('latin1') : best.val.subarray(1).toString('utf16le');
}
const pwChromeToken = () => { const t = chromeExtStorage(sharedCfg().profile, PW_EXT_ID, 'auth-token'); return /^[A-Za-z0-9_-]{20,200}$/.test(t || '') ? t : null; };
// 打開＝讀通行碼存檔（0600）＋之後每分鐘對一次（使用者在擴充按「重新產生」也會跟上）；關掉＝刪檔。回傳不含通行碼本身。
function setNoAsk(on) {
  const sc = sharedCfg();
  if (sc.fixedToken) return { ok: false, error: '設定檔裡直接寫了通行碼，請改設定檔' };
  if (!on) { setPref('sharedChromeNoAsk', false); try { fs.unlinkSync(sc.tokenPath); } catch { } return { ok: true }; }
  const t = pwChromeToken();
  if (!t) return { ok: false, error: `Chrome「${chromeProfileName(sc.profile)}」裡還沒有通行碼。先讓任一個 AI 用一次 Chrome（在 Chrome 按一次「允許」），再按一次這顆。` };
  fs.mkdirSync(path.dirname(sc.tokenPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(sc.tokenPath + '.tmp', t, { mode: 0o600 }); fs.renameSync(sc.tokenPath + '.tmp', sc.tokenPath); fs.chmodSync(sc.tokenPath, 0o600);
  setPref('sharedChromeNoAsk', true);
  return { ok: true };
}
function refreshNoAsk() {
  const sc = sharedCfg();
  if (sc.fixedToken || !prefs().sharedChromeNoAsk) return;
  const t = pwChromeToken();
  if (t && t !== sc.token) setNoAsk(true);
}
const chromeProfileName =dir => readJSON(path.join(CHROME_DATA, 'Local State')).profile?.info_cache?.[dir]?.name || dir;
const sharedReady = () => fs.existsSync(path.join(CHROME_DATA, sharedCfg().profile, 'Extensions', PW_EXT_ID));
function sharedOn(a) {
  const sc = sharedCfg();
  if (!sc.enabled || !a) return false;
  const off = new Set([...(sc.off || []), ...(prefs().sharedChromeOff || [])]);
  return !off.has(a.id);
}
function sharedServer(a) {
  const sc = sharedCfg();
  return { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--extension', '--background', '--profile-dir-name', sc.profile, '--session-name', `${a.label}（${APP_NAME}）`],
    env: sc.token ? { PLAYWRIGHT_MCP_EXTENSION_TOKEN: sc.token } : {} };
}
const claudeUserFile = a => a.loginFile;
function claudeMcp(a) { return readJSON(claudeUserFile(a)).mcpServers || {}; }
const GEMINI_MCP = a => GEMINI_MCP_OF(a); // 多帳號：每個 Gemini 帳號自己的工具設定檔
function tomlSections(text) {
  const out = {};
  let cur = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^\s*\[mcp_servers\.("?)([^"\].]+)\1(\.env)?\]\s*$/);
    if (h) { cur = h[3] ? null : (out[h[2]] = { enabled: true }); continue; }
    if (/^\s*\[/.test(line)) { cur = null; continue; }
    if (cur && /^\s*enabled\s*=\s*false/.test(line)) cur.enabled = false;
    const kv = cur && line.match(/^\s*(command|url)\s*=\s*"((?:[^"\\]|\\.)*)"/);
    if (kv) try { cur[kv[1]] = JSON.parse('"' + kv[2] + '"'); } catch { cur[kv[1]] = kv[2]; }
  }
  return out;
}
function tomlDrop(text, name) {
  const lines = text.split('\n'), keep = [];
  let skip = false;
  for (const line of lines) {
    const h = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (h) skip = h[1] === `mcp_servers.${name}` || h[1] === `mcp_servers.${name}.env` || h[1] === `mcp_servers."${name}"` || h[1] === `mcp_servers."${name}".env`;
    if (!skip) keep.push(line);
  }
  return keep.join('\n').replace(/\n{3,}/g, '\n\n');
}
const tq = s => JSON.stringify(String(s));
function tomlServer(name, srv) {
  let t = `\n[mcp_servers.${name}]\ncommand = ${tq(srv.command)}\nargs = [${srv.args.map(tq).join(', ')}]\n`;
  const env = Object.entries(srv.env || {});
  if (env.length) t += `\n[mcp_servers.${name}.env]\n` + env.map(([k, v]) => `${k} = ${tq(v)}`).join('\n') + '\n';
  return t;
}
function codexToml(a) { const f = path.join(codexHomeOf(a), 'config.toml'); return fs.existsSync(f) ? readOptional(f) : ''; } // 新加的帳號還沒有設定檔：當空的，不洗紀錄
// 每家現在接了哪些工具（照設定檔讀，不用開對話）
function toolsOf(a) {
  const sc = sharedCfg(), list = [];
  if (a.provider === 'claude') {
    for (const n of Object.keys(claudeMcp(a))) list.push(n);
    const wrapper = readOptional(a.cmd);
    if (a.args.includes('--chrome') || /--chrome\b/.test(wrapper) || chromeArgs(a, []).length) list.push('Claude in Chrome');
  } else if (a.provider === 'codex') {
    for (const [n, v] of Object.entries(tomlSections(codexToml(a)))) if (v.enabled) list.push(n);
  } else {
    for (const n of Object.keys(readJSON(GEMINI_MCP(a)).mcpServers || {})) list.push(n);
  }
  return [...new Set(list)].map(n => ({ name: n === sc.name ? '共用 Chrome' : n, shared: n === sc.name }));
}
const MODE_ZH = { default: '每次都問', acceptEdits: '改檔不問', plan: '只規劃不動手', bypassPermissions: '全部自動（不問）', auto: '自動判斷', dontAsk: '不問（只用允許清單）' };
const SB_ALL = '整台電腦都能動';
function permOf(a, live) {
  const wrapper = readOptional(a.cmd), extra = unifyPermArgs(a, a.args), flags = [...a.args, ...extra].join(' '), argv = [flags, wrapper].join(' ');
  if (a.provider === 'claude') {
    const s = readJSON(path.join(a.cfg, 'settings.json')), set = s.permissions || {};
    const flag = argv.match(/--permission-mode[ =](\w+)/)?.[1];
    const base = /--dangerously-skip-permissions/.test(argv) ? 'bypassPermissions' : flag || set.defaultMode || 'default';
    return { mode: live || MODE_ZH[base] || base, sandbox: s.sandbox?.enabled ? '終端機有沙盒' : SB_ALL, allow: (set.allow || []).length, deny: (set.deny || []).length };
  }
  if (a.provider === 'codex') {
    const top = codexToml(a).split(/\n\s*\[/)[0];
    const bypass = /--dangerously-bypass|--yolo/.test(argv);
    const ap = flags.match(/(?:^|\s)(?:-a|--ask-for-approval)[ =]([\w-]+)/)?.[1] || top.match(/^\s*approval_policy\s*=\s*"([^"]+)"/m)?.[1] || 'on-request';
    const sb = flags.match(/(?:^|\s)(?:-s|--sandbox)[ =]([\w-]+)/)?.[1] || top.match(/^\s*sandbox_mode\s*=\s*"([^"]+)"/m)?.[1] || 'workspace-write';
    const AP = { never: '全部自動（不問）', 'on-request': '要時才問', 'on-failure': '失敗才問', untrusted: '每次都問' };
    const SB = { 'danger-full-access': SB_ALL, 'workspace-write': '只能改工作資料夾', 'read-only': '只能讀' };
    return { mode: bypass ? '全部自動（不問）' : AP[ap] || ap, sandbox: bypass ? SB_ALL : SB[sb] || sb };
  }
  const set = readJSON(geminiSettingsFile(a));
  const over = flags.match(/--settings[ =](\{[^}]*\})/)?.[1];
  let sandbox = !!set.enableTerminalSandbox;
  if (over) try { const o = JSON.parse(over); if ('enableTerminalSandbox' in o) sandbox = !!o.enableTerminalSandbox; } catch { }
  if (/(?:^|\s)--sandbox(?:\s|$)/.test(flags)) sandbox = true;
  const GM = { 'accept-edits': '改檔不問', auto: '自動判斷', plan: '只規劃不動手' };
  const m = argv.match(/--mode[ =]([\w-]+)/)?.[1];
  return { mode: /--dangerously-skip-permissions/.test(argv) ? '全部自動（不問）' : (GM[m] || m || '每次都問'),
    sandbox: sandbox ? '終端機有沙盒' : SB_ALL, allow: (set.permissions?.allow || []).length };
}
function acctInfo(a, live) {
  const st = cliStatus().find(x => x.id === a.id) || {};
  return { id: a.id, label: a.label, kind: a.provider, loggedIn: !!st.loggedIn, canLaunch: canLaunch(a), perm: permOf(a, live), tools: toolsOf(a),
    shared: { on: sharedOn(a), ready: sharedReady() } };
}
// 把共用 Chrome 寫進（或拿掉）每家自己的設定檔；只有內容不同時才動，動之前留一份 .bak
let sharedBusy = false;
const syncSharedChrome = () => withCfgLock(syncSharedChrome0);
async function syncSharedChrome0() {
  if (sharedBusy) return [];
  sharedBusy = true;
  const done = [];
  try {
    try { refreshNoAsk(); } catch { }
    const sc = sharedCfg(), ready = sharedReady();
    for (const a of Object.values(ACCOUNTS).filter(available)) {
      const want = sharedOn(a) && ready, srv = sharedServer(a);
      try {
        if (a.provider === 'claude') {
          const cur = claudeMcp(a)[sc.name];
          const same = cur && JSON.stringify(cur.args) === JSON.stringify(srv.args) && JSON.stringify(cur.env || {}) === JSON.stringify(srv.env);
          if (want === !!cur && (!want || same)) continue;
          const bin = executable(a.loginCommand || 'claude');
          if (!bin) continue;
          const env = { ...process.env, ...a.env, ...a.loginEnv };
          for (const k of Object.keys(env)) if (env[k] === null) delete env[k];
          if (cur) await run(bin, ['mcp', 'remove', '-s', 'user', sc.name], { env, timeout: 30000 }).catch(() => {});
          if (want) await run(bin, ['mcp', 'add-json', '-s', 'user', sc.name, JSON.stringify({ type: 'stdio', ...srv })], { env, timeout: 30000 });
        } else if (a.provider === 'codex') {
          const file = path.join(codexHomeOf(a), 'config.toml'), old = codexToml(a);
          let text = tomlDrop(old, sc.name);
          if (want) { for (const n of sc.replace?.codex || []) text = tomlDrop(text, n); text = text.replace(/\s*$/, '\n') + tomlServer(sc.name, srv); }
          if (text.trim() === old.trim()) continue;
          await fsp.writeFile(file + '.bak-' + APP_NAME, old, { mode: 0o600 });
          await fsp.writeFile(file + '.tmp', text, { mode: 0o600 }); await fsp.rename(file + '.tmp', file);
        } else {
          const file = GEMINI_MCP(a), old = readJSON(file), j = { ...old, mcpServers: { ...(old.mcpServers || {}) } };
          if (want) j.mcpServers[sc.name] = srv; else delete j.mcpServers[sc.name];
          if (JSON.stringify(j) === JSON.stringify(old)) continue;
          if (fs.existsSync(file)) await fsp.copyFile(file, file + '.bak-' + APP_NAME);
          await fsp.mkdir(path.dirname(file), { recursive: true });
          await fsp.writeFile(file + '.tmp', JSON.stringify(j, null, 4), { mode: 0o600 }); await fsp.rename(file + '.tmp', file);
        }
        done.push(`${a.label}：${want ? '接上' : '拿掉'}共用 Chrome`);
      } catch (e) { done.push(`${a.label}：沒改成（${String(e.message).slice(0, 80)}）`); }
    }
  } finally { sharedBusy = false; }
  if (done.length) console.log('共用 Chrome', done.join('；'));
  return done;
}

// ---------- 統一工具＋權限 ----------
// 以 unify.base（預設是主要的 Claude 帳號）為準：
// ・工具：base 使用者範圍的 MCP，補進其他帳號（其他 Claude 帳號、Codex、Gemini）自己的設定檔；同名（不分大小寫、底線、空白）或同指令的算同一個不重加；
//   要登入的（帶權杖的標頭／環境變數、OAuth、遠端網址）照搬設定、權杖不搬，記進「要各自登入一次」。只加不刪，改之前留 .bak-時間。
// ・權限：開新對話／叫醒／換家（都走 launchPane）時，替別家帶上跟 base 一樣的權限旗標（已經自己帶權限旗標的不動，例如排程指定的模式）。
const UNIFY = () => ({ tools: false, perm: false, base: null, skip: [], ...(CFG.unify || {}) });
const UNIFY_F = path.join(DATA, 'unify.json');
function geminiSettingsFile(a) { return gemSettingsOf(a); }
function unifyBase() {
  const m = mainSetId(); // 沒寫 base 時：主帳號是 Claude 就以它為準（工具、權限的格式只有 Claude 能當基準）
  const id = UNIFY().base || (m && ACCTS[m] ? m : Object.keys(ACCTS)[0]), a = ACCOUNTS[id];
  return a && available(a) && a.provider === 'claude' ? a : null;
}
function claudeModeKey(a) {
  const argv = [...a.args, readOptional(a.cmd)].join(' ');
  if (/--dangerously-skip-permissions/.test(argv)) return 'bypassPermissions';
  return argv.match(/--permission-mode[ =](\w+)/)?.[1] || readJSON(path.join(a.cfg, 'settings.json')).permissions?.defaultMode || 'default';
}
// 各家旗標（--help：codex-cli 0.177.3、agy 1.5.30）
const CODEX_PERM = {
  bypassPermissions: ['--dangerously-bypass-approvals-and-sandbox'],
  dontAsk: ['-a', 'never', '-s', 'danger-full-access'],
  acceptEdits: ['-a', 'on-request', '-s', 'danger-full-access'],
  auto: ['-a', 'on-request', '-s', 'danger-full-access'],
  default: ['-a', 'untrusted', '-s', 'danger-full-access'],
  plan: ['-a', 'on-request', '-s', 'read-only'],
};
const GEM_PERM = { bypassPermissions: ['--dangerously-skip-permissions'], acceptEdits: ['--mode', 'accept-edits'], auto: ['--mode', 'auto'], plan: ['--mode', 'plan'], dontAsk: [], default: [] };
// 這個帳號開起來時要補哪些權限旗標（args＝這次本來要帶的參數）
function unifyPermArgs(a, args = []) {
  const u = UNIFY();
  if (!u.perm || !a) return [];
  const base = unifyBase();
  if (!base || base === a || (u.skip || []).includes(a.id)) return [];
  const mode = claudeModeKey(base);
  const has = (...f) => args.some(x => f.some(y => x === y || String(x).startsWith(y + '=')));
  if (a.provider === 'claude') {
    if (has('--permission-mode', '--dangerously-skip-permissions') || claudeModeKey(a) === mode) return [];
    return ['--permission-mode', mode];
  }
  if (a.provider === 'codex') {
    if (has('--dangerously-bypass-approvals-and-sandbox', '--yolo', '--full-auto', '-a', '--ask-for-approval', '-s', '--sandbox')) return [];
    return [...(CODEX_PERM[mode] || [])];
  }
  const out = [];
  if (!has('--dangerously-skip-permissions', '--mode')) out.push(...(GEM_PERM[mode] || []));
  // 終端機沙盒：只關這一次對話（--settings 不存檔），不改 Gemini 自己的設定檔
  if (mode !== 'plan' && !has('--settings', '--sandbox') && readJSON(geminiSettingsFile(a)).enableTerminalSandbox) out.push('--settings', JSON.stringify({ enableTerminalSandbox: false }));
  return out;
}
function withUnifyPerm(a, args) {
  const add = unifyPermArgs(a, args);
  if (!add.length) return args;
  const i = a.provider === 'codex' ? args.indexOf('resume') : -1; // codex resume <編號>：旗標放在 resume 後面
  return i >= 0 ? [...args.slice(0, i + 1), ...add, ...args.slice(i + 1)] : [...add, ...args];
}
const canonTool = n => String(n).toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]/g, '');
const NATIVE_TOOLS = new Set(['Claude in Chrome', 'node_repl', 'computer-use']); // 各家程式自帶、搬不過去的
const SECRET_RE = /token|secret|api[-_]?key|auth|passw|bearer|cookie|credential/i;
// 每個帳號現在有的工具（含停用的，避免 Codex 同名表格重複）：名字＋指令／網址
function toolSigs(a) {
  if (a.provider === 'claude') return Object.entries(claudeMcp(a)).map(([n, v]) => ({ name: n, cmd: v.command || v.url || '' }));
  if (a.provider === 'codex') return Object.entries(tomlSections(codexToml(a))).map(([n, v]) => ({ name: n, cmd: v.command || v.url || '' }));
  return Object.entries(readJSON(GEMINI_MCP(a)).mcpServers || {}).map(([n, v]) => ({ name: n, cmd: v.command || v.serverUrl || v.url || '' }));
}
const sameTool = (h, n, spec) => canonTool(h.name) === canonTool(n) || (!!h.cmd && h.cmd === (spec.command || spec.url));
// 拿掉權杖：標頭、環境變數、參數裡像密碼的值都不搬（環境變數的值是檔案路徑的照搬，例：OAuth 用戶端設定檔）
function unifySpec(spec) {
  const dropped = [], env = {}, headers = {}, args = [];
  for (const [k, v] of Object.entries(spec.env || {})) { if (SECRET_RE.test(k) && !/^(\/|~\/)/.test(String(v))) dropped.push(k); else env[k] = String(v); }
  for (const [k, v] of Object.entries(spec.headers || {})) { if (SECRET_RE.test(k) || /^bearer\s/i.test(String(v))) dropped.push(k); else headers[k] = String(v); }
  const src = spec.args || [];
  for (let i = 0; i < src.length; i++) {
    const x = String(src[i]);
    if (/^--?[\w-]*(token|secret|api-?key|password)[\w-]*=/i.test(x)) { dropped.push(x.split('=')[0]); continue; }
    if (/^--?[\w-]*(token|secret|api-?key|password)[\w-]*$/i.test(x)) { dropped.push(x); i++; continue; }
    args.push(x);
  }
  const url = spec.url || '';
  const needLogin = dropped.length > 0 || Object.keys(spec.env || {}).some(k => /oauth/i.test(k)) || (!!url && !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(url));
  const claude = JSON.parse(JSON.stringify(spec));
  if (spec.env) claude.env = env; if (spec.headers) claude.headers = headers; if (spec.args) claude.args = args;
  return { claude, command: spec.command || '', args, env, url, headers, dropped, needLogin };
}
const tomlKey = n => /^[A-Za-z0-9_-]+$/.test(n) ? n : tq(n);
function tomlTool(name, c) {
  const k = tomlKey(name);
  let t = `\n[mcp_servers.${k}]\n`;
  if (c.url) t += `url = ${tq(c.url)}\n`; else t += `command = ${tq(c.command)}\nargs = [${c.args.map(tq).join(', ')}]\n`;
  const env = Object.entries(c.env), hd = Object.entries(c.headers);
  if (env.length) t += `\n[mcp_servers.${k}.env]\n` + env.map(([x, v]) => `${tomlKey(x)} = ${tq(v)}`).join('\n') + '\n';
  if (hd.length) t += `\n[mcp_servers.${k}.http_headers]\n` + hd.map(([x, v]) => `${tomlKey(x)} = ${tq(v)}`).join('\n') + '\n';
  return t;
}
const bakStamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
async function bakFile(file) {
  if (!fs.existsSync(file)) return '';
  const b = file + '.bak-' + bakStamp();
  await fsp.copyFile(file, b);
  return b;
}
// 把要加的工具寫進這個帳號的設定檔；回傳 { file, bak }
async function writeTools(a, add) {
  if (a.provider === 'claude') {
    const file = claudeUserFile(a);
    if (!fs.existsSync(file)) throw new Error('沒有設定檔（還沒登入過）');
    const bak = await bakFile(file);
    const j = readJSON(file, null); // 寫之前再讀一次最新的，別的程式剛改的不蓋掉
    if (!j) throw new Error('設定檔讀不懂，沒改');
    j.mcpServers = { ...(j.mcpServers || {}) };
    for (const [n, , c] of add) j.mcpServers[n] = c.claude;
    writeJSONAtomic(file, j, { indent: 2, mode: 0o600 });
    return { file, bak };
  }
  if (a.provider === 'codex') {
    const file = path.join(codexHomeOf(a), 'config.toml'), bak = await bakFile(file);
    const text = codexToml(a).replace(/\s*$/, '\n') + add.map(([n, , c]) => tomlTool(n, c)).join('');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file + '.tmp', text, { mode: 0o600 }); await fsp.rename(file + '.tmp', file);
    return { file, bak };
  }
  const file = GEMINI_MCP(a), bak = await bakFile(file), old = readJSON(file), j = { ...old, mcpServers: { ...(old.mcpServers || {}) } };
  for (const [n, , c] of add) j.mcpServers[n] = c.url ? { serverUrl: c.url, ...(Object.keys(c.headers).length ? { headers: c.headers } : {}) }
    : { command: c.command, args: c.args, ...(Object.keys(c.env).length ? { env: c.env } : {}) };
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file + '.tmp', JSON.stringify(j, null, 4), { mode: 0o600 }); await fsp.rename(file + '.tmp', file);
  return { file, bak };
}
// base 有、這個帳號還沒有的工具
function unifyMissing(a, base = unifyBase()) {
  const u = UNIFY(), skip = new Set(u.skip || []);
  if (!base || a === base || skip.has(a.id)) return [];
  const have = toolSigs(a), sc = sharedCfg().name;
  return Object.entries(claudeMcp(base)).filter(([n, spec]) => n !== sc && !skip.has(n) && !have.some(h => sameTool(h, n, spec))
    && !(a.provider === 'codex' && /[."[\]]/.test(n)));
}
// 設定檔一次只讓一件事改（共用 Chrome 每分鐘也會改同一批檔）
let cfgChain = Promise.resolve();
const withCfgLock = fn => { const p = cfgChain.then(fn, fn); cfgChain = p.catch(() => {}); return p; };
function unifyState() { const j = readJSON(UNIFY_F); return { at: j.at || 0, results: j.results || [], needLogin: j.needLogin || {} }; }
async function unifyTools() {
  const base = unifyBase();
  if (!base) return { ok: false, error: '找不到基準帳號（unify.base 要是可用的 Claude 帳號）' };
  const st = unifyState(), results = [];
  for (const a of Object.values(ACCOUNTS).filter(available)) {
    if (a === base) continue;
    const r = { id: a.id, label: a.label, added: [], needLogin: [] };
    if ((UNIFY().skip || []).includes(a.id)) { r.skipped = true; results.push(r); continue; }
    const add = unifyMissing(a, base).map(([n, spec]) => [n, spec, unifySpec(spec)]);
    if (add.length) {
      try {
        Object.assign(r, await writeTools(a, add));
        r.added = add.map(x => x[0]); r.needLogin = add.filter(x => x[2].needLogin).map(x => x[0]);
        st.needLogin[a.id] = [...new Set([...(st.needLogin[a.id] || []), ...r.needLogin])];
      } catch (e) { r.error = String(e.message).slice(0, 120); }
    }
    results.push(r);
  }
  const out = { at: Date.now(), base: base.id, results, needLogin: st.needLogin };
  try { writeJSONAtomic(UNIFY_F, out, { indent: 1 }); } catch (e) { console.error('unify.json 寫不進去', e.message); }
  const said = results.filter(r => r.added.length || r.error).map(r => `${r.label}：${r.error ? '沒改成（' + r.error + '）' : '加了 ' + r.added.join('、')}`);
  if (said.length) console.log('統一工具', said.join('；'));
  return { ok: !results.some(r => r.error), ...out };
}
const runUnify = () => withCfgLock(unifyTools);
function unifyView() {
  const u = UNIFY(), base = unifyBase(), st = unifyState();
  return {
    enabled: { tools: !!u.tools, perm: !!u.perm }, base: base?.id || null, baseMode: base ? (MODE_ZH[claudeModeKey(base)] || claudeModeKey(base)) : null, skip: u.skip || [],
    accounts: Object.values(ACCOUNTS).filter(available).map(a => ({
      id: a.id, label: a.label, kind: a.provider, base: a === base, skipped: (u.skip || []).includes(a.id),
      perm: permOf(a), launchFlags: unifyPermArgs(a, []), tools: toolsOf(a).map(t => t.name),
      missing: unifyMissing(a, base).map(([n]) => n), needLogin: st.needLogin[a.id] || [],
    })),
    last: st.at ? { at: st.at, results: st.results } : null,
  };
}

// ---------- 換家：把這個對話交給另一家（或另一個帳號）接著做 ----------
async function switchPreview(key, to) {
  const s = await findSession(key);
  if (!s) throw new Error('對話代號不對');
  const from = ACCOUNTS[s.acct], target = ACCOUNTS[to];
  if (!target || !available(target)) throw new Error('找不到要換過去的帳號');
  let live = '';
  if (s.t && from.provider === 'claude') { try { live = modeOf(await capture(s.t, 14)) || ''; } catch { } }
  const a = acctInfo(from, live), b = acctInfo(target);
  const notes = [];
  if (to === s.acct) notes.push({ bad: true, t: '同一個帳號，不用換' });
  if (!b.loggedIn) notes.push({ bad: true, t: `${b.label} 還沒登入，換過去開不起來` });
  if (!b.canLaunch) notes.push({ bad: true, t: `${b.label} 目前不能從這裡開` });
  if (a.perm.mode !== b.perm.mode) notes.push({ t: `權限：${a.perm.mode} → ${b.perm.mode}` });
  if ((a.perm.sandbox || '') !== (b.perm.sandbox || '') && b.perm.sandbox) notes.push({ t: `能動的範圍：${a.perm.sandbox || '照權限模式'} → ${b.perm.sandbox}` });
  // 統一：同名不同寫法（davinci_resolve＝DaVinci Resolve）算同一個；統一工具開著時，各家自帶搬不過去的不列
  const nat = UNIFY().tools ? NATIVE_TOOLS : new Set();
  const an = new Map(a.tools.filter(x => !nat.has(x.name)).map(x => [canonTool(x.name), x.name])), bn = new Map(b.tools.filter(x => !nat.has(x.name)).map(x => [canonTool(x.name), x.name]));
  const lost = [...an].filter(([k]) => !bn.has(k)).map(x => x[1]), gain = [...bn].filter(([k]) => !an.has(k)).map(x => x[1]);
  if (lost.length) notes.push({ t: '換過去就沒有：' + lost.join('、') });
  if (gain.length) notes.push({ t: '換過去多了：' + gain.join('、') });
  const login = (unifyState().needLogin[target.id] || []).filter(n => b.tools.some(x => canonTool(x.name) === canonTool(n)));
  if (login.length) notes.push({ t: `要在 ${b.label} 各自登入一次：` + login.join('、') });
  if (b.shared.on && !b.shared.ready) notes.push({ t: `共用 Chrome 還沒接好（Chrome「${chromeProfileName(sharedCfg().profile)}」還沒裝 Playwright 擴充），瀏覽器先用它自己的` });
  if (!b.shared.on && sharedCfg().enabled) notes.push({ t: `${b.label} 設成不共用 Chrome` });
  return { from: a, to: b, notes, ok: !notes.some(n => n.bad) };
}
const SWITCH_DIR = path.join(DATA, 'switch');
// ---------- 對話延續：換家時把「到目前為止的全部」帶過去；新舊兩段串成一條 ----------
// data/chains.json：links＝新 key → { prev 前一段 key, at, from, to, title, ticket }；pending＝還沒拿到新 key 的（tmux 視窗名 → 同上）
const CHAINF = path.join(DATA, 'chains.json');
const SWITCH_LIMIT = Math.max(20000, Number(CFG.switch?.maxChars) || 150000); // 新那家一次讀得下的保守上限（字元）
const SWITCH_OLD_AI = Number(CFG.switch?.olderAiChars) || 300; // 太長時更早的 AI 回覆每則留幾字
const SWITCH_OLD_ME = 3000; // 太長時更早的使用者的話每則最多留幾字（貼一大段紀錄的那種）
let CHAINS = (() => { try { const j = JSON.parse(fs.readFileSync(CHAINF, 'utf8')); return { links: j.links || {}, pending: j.pending || {} }; } catch (e) { if (e.code !== 'ENOENT') console.error('chains.json 讀不到，先當空的（不覆蓋，備份一份）', e.message); if (e.code !== 'ENOENT') try { fs.copyFileSync(CHAINF, CHAINF + '.壞-' + Date.now()); } catch { } return { links: {}, pending: {} }; } })();
function saveChains() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(CHAINF + '.tmp', JSON.stringify(CHAINS, null, 1));
  fs.renameSync(CHAINF + '.tmp', CHAINF);
}
// 從最早那段到 key 的整條（最早的在前）
function chainOf(key) {
  const out = [key], seen = new Set([key]);
  for (let k = key, i = 0; i < 50; i++) {
    const l = CHAINS.links[k]; if (!l || seen.has(l.prev)) break;
    out.unshift(l.prev); seen.add(l.prev); k = l.prev;
  }
  return out;
}
// 換過去的新對話開好、拿到代號後補記（Claude 開好就有；Codex、Gemini 要等第一句寫進存檔）
function resolveChains(rows) {
  const names = Object.keys(CHAINS.pending); if (!names.length) return;
  let changed = false;
  for (const name of names) {
    const e = CHAINS.pending[name];
    const row = rows.find(r => r[listPane]?.sess === name && !/:new-/.test(r.key));
    if (row) {
      CHAINS.links[row.key] = e; delete CHAINS.pending[name]; changed = true;
      const p = pending.get(name); if (p && !p.key) pending.set(name, { ...p, key: row.key });
    } else if (Date.now() - e.at > 86400e3) { delete CHAINS.pending[name]; changed = true; }
  }
  if (changed) try { saveChains(); } catch (err) { console.error('chains.json 寫不進去', err.message); }
}
// 清單收合：有接續的新段在場，前面那幾段就不另外列（回傳 前段 key → 收進哪一列）
function foldedInto(keys) {
  const anc = new Set();
  for (const k of keys) for (const p of chainOf(k).slice(0, -1)) anc.add(p);
  const out = new Map();
  for (const k of keys) if (!anc.has(k)) for (const p of chainOf(k).slice(0, -1)) if (!out.has(p)) out.set(p, k);
  return out;
}
const SW_OPEN_RE = /^請用繁體中文。這個對話是從〈/;
const isSwitchPrompt = (m, l) => m.r === 'me' && (SW_OPEN_RE.test(m.t) || (l?.ticket && m.t.includes(l.ticket)));
const hm = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
async function segFile(s) { return (s.codex || s.gemini) ? s.file : await transcriptPath(s.acct, s.sid, s.j?.cwd); }
// 讀一段的全部對話（整個存檔，最多 48MB），只留使用者和 AI 講的話
async function segItems(key, bytes = 48 * 1024 * 1024) {
  const s = await findSession(key).catch(() => null);
  if (!s) return { s: null, items: [] };
  const file = await segFile(s).catch(() => null);
  if (!file) return { s, items: [] };
  const size = (await fsp.stat(file).catch(() => ({ size: 0 }))).size;
  const parser = s.codex ? parseCodex : s.gemini ? parseGemini : parse;
  const items = parser(await readTail(file, Math.min(size, bytes)));
  return { s, items, cut: size > bytes };
}
// 整條鏈轉成新那家讀得懂的純文字；太長就「最近的全文＋更早的摘要」
async function chainTranscript(key) {
  const keys = chainOf(key), segs = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], l = CHAINS.links[k], { s, items, cut } = await segItems(k);
    const label = ACCOUNTS[k.split(':')[0]]?.label || k.split(':')[0];
    segs.push({ key: k, label, l, cut, alive: !!s?.t, items: items.filter(m => (m.r === 'me' || m.r === 'ai') && !isSwitchPrompt(m, l)) });
  }
  const who = CFG.delegation?.userLabel || '使用者';
  const ent = [];
  segs.forEach((g, i) => {
    ent.push({ head: true, t: `\n===== 第 ${i + 1} 段：在 ${g.label}${g.l ? `（${hm(g.l.at)} 從 ${g.l.from} 換過來）` : ''} =====${g.cut ? '\n（這段存檔太大，最前面一部分沒讀到）' : ''}\n` });
    for (const m of g.items) {
      const ts = m.ts ? hm(tsMsServer(m.ts)) : '';
      const name = m.r === 'me' ? `【${who}】` : `【AI（${g.label}）】`;
      const body = String(m.t).replace(/\n{3,}/g, '\n\n').trim();
      const full = `${name}${ts ? ' ' + ts : ''}\n${body}\n`;
      const short = m.r === 'me'
        ? `${name}${ts ? ' ' + ts : ''}\n${body.length > SWITCH_OLD_ME ? body.slice(0, SWITCH_OLD_ME) + '…（後面略）' : body}\n`
        : `${name}${ts ? ' ' + ts : ''}\n${body.length > SWITCH_OLD_AI ? body.slice(0, SWITCH_OLD_AI) + '…（後面略）' : body}\n`;
      ent.push({ r: m.r, t: body, full, short });
    }
  });
  const msgs = ent.filter(e => !e.head);
  const total = ent.reduce((n, e) => n + (e.head ? e.t.length : e.full.length), 0);
  let text, mode = 'full', dropped = 0;
  if (total <= SWITCH_LIMIT) text = ent.map(e => e.head ? e.t : e.full).join('\n');
  else {
    mode = 'summary';
    // 從最後往前收全文，佔上限六成；再往前收摘要，直到上限
    const out = new Array(ent.length).fill(null);
    let used = 0, i = ent.length - 1;
    const recentCap = SWITCH_LIMIT * 0.6;
    for (; i >= 0; i--) {
      const e = ent[i], t = e.head ? e.t : e.full;
      if (used + t.length > recentCap && used > 0) break;
      out[i] = used + t.length > recentCap ? '…（前面略）' + t.slice(-(recentCap - 20)) : t; used += out[i].length;
    }
    for (; i >= 0; i--) {
      const e = ent[i], t = e.head ? e.t : e.short;
      if (used + t.length > SWITCH_LIMIT - 400) { dropped = ent.slice(0, i + 1).filter(x => !x.head).length; break; }
      out[i] = t; used += t.length;
    }
    const firstFull = out.findIndex((x, j) => x !== null && !ent[j].head && x === ent[j].full);
    text = (dropped ? `（最早的 ${dropped} 則太舊、放不下，略過）\n` : '')
      + out.map((x, j) => x === null ? null : (j === firstFull && j > 0 ? '\n----- 以下是最近的對話全文 -----\n' : '') + x).filter(x => x !== null).join('\n');
  }
  const lastMe = [...msgs].reverse().find(m => m.r === 'me'), lastAi = [...msgs].reverse().find(m => m.r === 'ai');
  return { text, mode, dropped, count: msgs.length, firstMe: msgs.find(m => m.r === 'me')?.t || '', segs: segs.map(g => ({ key: g.key, label: g.label })), lastMe: lastMe?.t || '', lastAi: lastAi?.t || '' };
}
async function switchTask(b, target) {
  const p = await switchPreview(b.key, String(b.to || ''));
  if (!p.ok) throw new Error(p.notes.filter(n => n.bad).map(n => n.t).join('；'));
  const s = TRIAL ? target : await findSession(b.key);
  const list = await listSessions();
  const me = list.find(x => x.key === b.key);
  const cwd = [s.j?.cwd, me?.cwd, me?.[listCwd], defaultWorkspace()?.path].find(usableDir);
  if (!cwd) throw new Error('讀不到工作目錄');
  const ch = await chainTranscript(b.key);
  // 標題：一路沿用最早那段的（關掉的對話不在清單裡，就用 AI 取的名、第一句）
  const title = CHAINS.links[b.key]?.title || webTitles()[b.key] || me?.title || ch.firstMe.replace(/\s+/g, ' ').slice(0, 40) || '原本那個對話';
  let body = ch.count ? ch.text : '';
  if (!body && s.t) { try { body = '（終端機畫面）\n' + (await capture(s.t, 80)).replace(/\s+$/, '').slice(-4000); } catch { } }
  if (!body) throw new Error('讀不到這個對話的內容，換不過去');
  await fsp.mkdir(SWITCH_DIR, { recursive: true });
  const f = path.join(SWITCH_DIR, `${stamp()} ${crypto.randomBytes(3).toString('hex')} ${p.from.label}到${p.to.label}.md`);
  const more = String(b.note || '').trim();
  const who = CFG.delegation?.userLabel || '使用者';
  const route = [...ch.segs.map(g => g.label), p.to.label].join(' → ');
  const diffs = p.notes.map(n => n.t);
  const cut = s => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > 300 ? s.slice(0, 300) + '…' : s; };
  await fsp.writeFile(f, `# 換家接手：${title}

這個對話先後在 ${route}。${who}手動換到 ${p.to.label} 接著做。

## 換過來之後跟原本不一樣的地方
${diffs.map(t => '- ' + t).join('\n') || '- 沒有差別'}
${more ? `\n## 換過來時交代的話\n${more}\n` : ''}
## 從哪裡接著做
- ${who}最後說的：${cut(ch.lastMe) || '（沒有）'}
- AI 最後回的：${cut(ch.lastAi) || '（沒有）'}

## 到目前為止的全部對話（共 ${ch.count} 則，照時間）
${ch.mode === 'summary' ? `全文太長（超過約 ${Math.round(SWITCH_LIMIT / 10000)} 萬字），最近的是全文；更早的只留${who}講的話全文、AI 每則前 ${SWITCH_OLD_AI} 字。\n` : ''}${body}
`);
  const one = s => String(s || '').replace(/\s+/g, ' ').trim();
  const prompt = `請用繁體中文。這個對話是從〈${one(title).slice(0, 40)}〉換到你這邊接著做的（先後在 ${route}）。到目前為止的全部對話（共 ${ch.count} 則${ch.mode === 'summary' ? '，較早的是摘要' : ''}）放在這個檔：${f}，請整份讀完（長就分段讀）。換過來後跟原本不同：${diffs.length ? diffs.join('；') : '權限和工具都一樣'}。${more ? '換過來時交代：' + one(more).slice(0, 300) + '。' : ''}${ch.lastMe ? `${who}最後說的是「${one(ch.lastMe).slice(0, 120)}」。` : ''}讀完用兩三句跟${who}說你接到哪、下一步要做什麼，等他說好再動手。`;
  if (TRIAL) {
    if (s.t) await recheckTrial(s.t);
    else if (!(await trialState(b.key))?.closed) throw new Error(TRIAL_NO);
  }
  const r = await newTask(p.to.id, '', prompt, { cwd, label: '換家', rc: LIVE[b.key]?.rc === true || me?.[listRc] === true || isManagerTitle(title) || isManagerTitle(me?.title) });
  CHAINS.pending[r.name] = { prev: b.key, at: Date.now(), from: p.from.label, to: p.to.label, title, ticket: f };
  try { saveChains(); } catch (err) { console.error('chains.json 寫不進去', err.message); }
  return { ...r, ticket: f, mode: ch.mode, count: ch.count };
}
// 畫面：前面幾段（接在同一個視窗上面顯示）
async function chainSegs(key) {
  const keys = chainOf(key); if (keys.length < 2) return [];
  const out = [];
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i], l = CHAINS.links[k], next = CHAINS.links[keys[i + 1]];
    const { s, items } = await segItems(k, 3000 * 1024).catch(() => ({ s: null, items: [] }));
    const acct = k.split(':')[0];
    out.push({ key: k, acct, acctLabel: ACCOUNTS[acct]?.label || acct, kind: ACCOUNTS[acct]?.provider || 'claude', alive: !!s?.t,
      items: items.slice(-300).map(({ mid, ...m }) => isSwitchPrompt(m, l) ? { r: 'sw', t: '', ts: m.ts } : m),
      sw: next ? { at: next.at, from: next.from, to: next.to } : null });
  }
  return out;
}
const loginPanes = new Map();
async function loginStart(id, local) {
  const a = ACCOUNTS[id];
  if (!canLaunch(a) || (a.provider === 'codex' && !local && !a.deviceAuth)) throw new Error('這個帳號目前無法從網頁登入');
  const name = `${LOGIN_PREFIX}${id}-${crypto.randomBytes(6).toString('hex')}`;
  const command = a.loginCommand ? executable(a.loginCommand) : a.cmd;
  if (!command) throw new Error('找不到登入指令');
  // 多帳號：Codex 第二個以後用 --device-auth（畫面給網址＋代碼，手機也登得了）；Gemini 跑 agy login（帶自己的 HOME、權杖存檔案）
  const loginArgs = a.loginArgs || (a.provider === 'codex' ? [...a.args, 'login', ...(a.deviceAuth ? ['--device-auth'] : [])]
    : a.provider === 'gemini' && a.extra ? [...a.args, 'login'] : a.args);
  if (a.provider === 'gemini') GEM_USAGE.delete(a.id); // 登完要重看
  const { t } = await launchPane(a, name, defaultWorkspace()?.path,
    [], { argv: [command, ...loginArgs], login: true,
      env: { ...(a.provider === 'gemini' ? { NO_BROWSER: 'true' } : {}), ...a.loginEnv } });
  loginPanes.set(name, t);
  if (a.provider === 'claude') (async () => {
    for (let i = 0; i < 15; i++) {
      await sleep(1000);
      const sc = await capture(t, 30);
      if (/for shortcuts|\? for/.test(sc)) { await paste(t, '/login'); return; }
      if (/login|Select login|theme/i.test(sc)) return;
    }
  })().catch(() => {});
  return { name };
}
function loginT(name) {
  const t = loginPanes.get(name);
  if (!t) throw new Error('登入用的終端機已結束');
  return t;
}
// 加一個 Claude 帳號：開新的設定資料夾；要共用就把記憶、規則、技能連回第一個帳號那份。登入資料和額度各自一份。
const SHARE_ALWAYS = ['projects', 'agents', 'commands', 'skills']; // 主要帳號沒有就先開空資料夾，之後主要帳號加的東西兩邊都看得到
const SHARE_IF_THERE = ['CLAUDE.md', 'settings.json', 'hooks', 'plugins', 'output-styles', 'rules'];
const mainClaude = () => Object.values(ACCTS)[0];
const canAddAccount = () => CFG.claude.allowAddAccount !== false && !!TMUX && !!mainClaude();
const tildify = p => p.startsWith(HOME + path.sep) ? '~/' + path.relative(HOME, p) : p;
function addClaudeAccount(b) {
  if (!canAddAccount()) throw new Error('這台沒有開放從網頁加帳號');
  const label = String(b.label || '').replace(/[\u0000-\u001f\u007f<>"'`]/g, '').trim().slice(0, 20);
  if (!label) throw new Error('請幫新帳號取個名字');
  if (Object.values(ACCOUNTS).some(a => a.label === label)) throw new Error('已經有叫「' + label + '」的帳號');
  const main = mainClaude(), share = b.share !== false;
  if (share && !usableDir(main.cfg)) throw new Error('找不到「' + main.label + '」的設定資料夾。請先用它登入、聊一句，再來加帳號');
  const command = executable('claude') ? 'claude' : (main.loginCommand || main.command);
  if (!executable(command)) throw new Error('找不到 claude 指令，請先安裝 Claude Code');
  const parent = localPath(CFG.claude.newAccountParent || '~');
  if (!usableDir(parent) || !accessible(parent, fs.constants.W_OK)) throw new Error('沒辦法在 ' + parent + ' 開資料夾');
  if (!accessible(path.dirname(CONFIG_FILE), fs.constants.W_OK) || (fs.existsSync(CONFIG_FILE) && !accessible(CONFIG_FILE, fs.constants.W_OK)))
    throw new Error('設定檔不能寫：' + CONFIG_FILE);
  let raw = {};
  if (fs.existsSync(CONFIG_FILE)) raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const taken = p => { try { fs.lstatSync(p); return true; } catch { return false; } };
  let n = 2;
  while (ACCOUNTS['claude' + n] || taken(path.join(parent, '.claude-' + n))) n++;
  const id = 'claude' + n, dir = path.join(parent, '.claude-' + n);
  fs.mkdirSync(dir, { mode: 0o700 });
  const linked = [];
  try {
    if (share) for (const item of [...SHARE_ALWAYS, ...SHARE_IF_THERE]) {
      const target = path.join(main.cfg, item);
      if (!fs.existsSync(target)) {
        if (!SHARE_ALWAYS.includes(item)) continue;
        fs.mkdirSync(target, { recursive: true });
      }
      fs.symlinkSync(fs.realpathSync(target), path.join(dir, item));
      linked.push(item);
    }
    const entry = { id, label, command, args: [], configDir: tildify(dir) };
    const accounts = Array.isArray(raw.claude?.accounts) ? raw.claude.accounts : JSON.parse(JSON.stringify(CFG.claude.accounts));
    raw.claude = { ...(raw.claude || {}), accounts: [...accounts, entry] };
    if (fs.existsSync(CONFIG_FILE)) fs.copyFileSync(CONFIG_FILE, CONFIG_FILE + '.bak-加帳號前');
    writeJSONAtomic(CONFIG_FILE, raw, { indent: 2, newline: '\n', mode: 0o600 });
    CFG.claude.accounts = [...CFG.claude.accounts, entry];
    addClaudeEntry(entry);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true }); // 只刪剛開的資料夾；裡面的連結刪掉不會動到主要帳號
    throw e;
  }
  oldCache.at = 0;
  return { id, label, dir: tildify(dir), shared: share ? main.label : null, linked };
}
// ---------- 多帳號：Codex、Gemini 也能加第二、第三個帳號 ----------
// 每個帳號一個資料夾（accountsDir，預設 ~/.bridgecli/accounts/<id>/）：各自登入、各自用量、各自對話。指令照第一個帳號。
const ACCOUNTS_DIR = () => localPath(CFG.accountsDir || '~/.bridgecli/accounts');
const ADD_KINDS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
function canAddKind(kind) {
  if (kind === 'claude') return canAddAccount();
  const main = kind === 'codex' ? CODEX : kind === 'gemini' ? GEMINI : null;
  return !!(main && TMUX && main.enabled !== false && main.cmd && CFG[kind]?.allowAddAccount !== false);
}
const addKinds = () => Object.keys(ADD_KINDS).filter(canAddKind).map(kind => ({ kind, label: ADD_KINDS[kind] }));
// Gemini 帳號資料夾當 agy 的家目錄：真家目錄最上層每一項（.gemini 除外）都連過去，對話裡 ~/Downloads… 照樣通。
// 真家目錄後來新加的項目，開對話前補連（已經有的不動，不會蓋掉帳號自己的檔）
function gemLinkHome(dir) {
  const own = path.resolve(dir), made = [];
  let names = [];
  try { names = fs.readdirSync(HOME); } catch { return made; }
  for (const n of names) {
    if (n === '.gemini') continue;
    const src = path.join(HOME, n);
    if (own === src || own.startsWith(src + path.sep)) continue; // 帳號資料夾本身在這一項底下：不連，免得繞圈
    const dst = path.join(own, n);
    try { fs.lstatSync(dst); continue; } catch { }
    try { fs.symlinkSync(src, dst); made.push(n); } catch { }
  }
  return made;
}
function addOtherAccount(b, kind) {
  if (!canAddKind(kind)) throw new Error('這台沒辦法從網頁加 ' + (ADD_KINDS[kind] || kind) + ' 帳號（還沒裝，或設定關掉了）');
  const label = String(b.label || '').replace(/[\u0000-\u001f\u007f<>"'`]/g, '').trim().slice(0, 20);
  if (!label) throw new Error('請幫新帳號取個名字');
  if (Object.values(ACCOUNTS).some(a => a.label === label)) throw new Error('已經有叫「' + label + '」的帳號');
  if (!accessible(path.dirname(CONFIG_FILE), fs.constants.W_OK) || (fs.existsSync(CONFIG_FILE) && !accessible(CONFIG_FILE, fs.constants.W_OK)))
    throw new Error('設定檔不能寫：' + CONFIG_FILE);
  const parent = ACCOUNTS_DIR();
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const taken = p => { try { fs.lstatSync(p); return true; } catch { return false; } };
  let n = 2;
  while (ACCOUNTS[kind + n] || taken(path.join(parent, kind + n))) n++;
  const id = kind + n, dir = path.join(parent, id);
  fs.mkdirSync(dir, { mode: 0o700 });
  let linked = [];
  try {
    if (kind === 'gemini') linked = gemLinkHome(dir);
    let raw = {};
    if (fs.existsSync(CONFIG_FILE)) raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const entry = { id, label, home: tildify(dir) };
    const list = Array.isArray(raw[kind]?.accounts) ? raw[kind].accounts : [];
    raw[kind] = { ...(raw[kind] || {}), accounts: [...list, entry] };
    if (fs.existsSync(CONFIG_FILE)) fs.copyFileSync(CONFIG_FILE, CONFIG_FILE + '.bak-加帳號前');
    writeJSONAtomic(CONFIG_FILE, raw, { indent: 2, newline: '\n', mode: 0o600 });
    CFG[kind].accounts = [...(Array.isArray(CFG[kind].accounts) ? CFG[kind].accounts : []), entry];
    (kind === 'codex' ? addCodexEntry : addGeminiEntry)(entry);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true }); // 只刪剛開的資料夾；裡面的連結刪掉不會動到真家目錄
    throw e;
  }
  oldCache.at = 0; usageCache.at = 0;
  return { id, label, kind, dir: tildify(dir), linked: linked.length };
}
function addAccount(b) {
  const kind = b.kind || 'claude';
  if (!Object.hasOwn(ADD_KINDS, kind)) throw new Error('不知道要加哪一家');
  return kind === 'claude' ? addClaudeAccount(b) : addOtherAccount(b, kind);
}

// ---------- HTTP ----------
// 讀檔串流出錯（例如系統暫時讀不到、錯誤碼 -11）以前沒人接，整個伺服器會當掉重開 → 接住，只斷這一個要求
function pipeSafe(st, res) { st.on('error', e => { console.log('讀檔出錯（已接住）', e.code || e.message); res.destroy(); }); return st.pipe(res); }
function send(res, code, obj, headers = {}) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': typeof obj === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
}
async function body(req) {
  // 以前一塊一塊轉成字再接（s += c），中文剛好被切在兩塊中間就變亂碼 → 先把位元組收齊，最後一次轉成字
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 800_000) throw new Error('太長'); chunks.push(c); } // 20 萬字 × 最多 4 位元組
  const s = Buffer.concat(chunks).toString('utf8');
  if (s.length > 200_000) throw new Error('太長');
  return s ? JSON.parse(s) : {};
}
// ---------- 自動壓縮設定（Claude） ----------
// 讀寫的是這個帳號的 settings.json（照符號連結找到真的那份）；好幾個帳號連到同一份時，回傳共用的帳號名稱給畫面寫清楚
function compactAcct(key) {
  const acct = String(key || '').split(':')[0], a = ACCOUNTS[acct];
  if (!available(a)) throw new Error('找不到這個對話的帳號');
  if (a.provider !== 'claude') throw new Error('這家沒有自動壓縮設定');
  return a;
}
const realFile = f => { try { return fs.realpathSync(f); } catch { return path.resolve(f); } };
function compactInfo(b) {
  const a = compactAcct(b.key), file = realFile(path.join(a.cfg, 'settings.json')), s = readJSON(file);
  const model = String(b.model || '').replace(/\[.*$/, '').trim();
  const w = (model && s.modelSettings?.[model]?.autoCompactWindow) ?? s.autoCompactWindow ?? 'auto';
  const shared = Object.values(ACCOUNTS).filter(x => available(x) && x.provider === 'claude' && x.cfg && realFile(path.join(x.cfg, 'settings.json')) === file).map(x => x.label || x.id);
  return { ok: true, enabled: s.autoCompactEnabled !== false, window: w === 'auto' || !Number(w) ? 'auto' : Number(w), model, shared, windows: COMPACT_WINDOWS };
}
// 開／關：合併寫入（只動 autoCompactEnabled 一個欄位，其他照原樣）；寫之前留一份備份在 dataDir/settings-backup（最多留 20 份）
const compactSet = b => withCfgLock(async () => {
  if (typeof b.enabled !== 'boolean') throw new Error('要說開還是關');
  const a = compactAcct(b.key), file = realFile(path.join(a.cfg, 'settings.json'));
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  let s = {};
  if (raw.trim()) { try { s = JSON.parse(raw); } catch { throw new Error('設定檔讀不懂，沒有改：' + file); } }
  if ((s.autoCompactEnabled !== false) === b.enabled) return compactInfo(b);
  if (raw) {
    const bk = path.join(DATA, 'settings-backup');
    fs.mkdirSync(bk, { recursive: true });
    fs.writeFileSync(path.join(bk, `settings-${stamp()}-${crypto.randomBytes(2).toString('hex')}.json`), raw, { mode: 0o600 });
    const old = fs.readdirSync(bk).filter(f => /^settings-.*\.json$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - 20))) { try { fs.unlinkSync(path.join(bk, f)); } catch { } }
  }
  if (b.enabled) delete s.autoCompactEnabled; else s.autoCompactEnabled = false; // 開＝拿掉這個欄位（回到預設開）
  let mode; try { mode = fs.statSync(file).mode & 0o777; } catch { }
  writeJSONAtomic(file, s, { indent: 2, newline: raw.endsWith('\n') ? '\n' : '', mode });
  if (mode !== undefined) try { fs.chmodSync(file, mode); } catch { }
  return compactInfo(b);
});
const b_key = u => u.searchParams.get('key');
const pendT = new Map();
const KEYS = { '1': '1', '2': '2', '3': '3', esc: 'Escape', enter: 'Enter', up: 'Up', down: 'Down', tab: 'Tab', btab: 'BTab' };
// 連點「允許」會多允許一件（第二下按到下一個權限，或變成下一句開頭多一個「1」）
// → 網頁讀選項時一起拿「這一題的指紋」，按的時候帶回來；伺服器送鍵前重抓畫面比指紋，不一樣（換題了、已經沒在問）就不送。
// 指紋＝最下面那組選項＋上面同一框裡的字（指令、檔名、問句），游標 ❯ 在哪不算；選項下面的狀態列也不算（會跳動）
function askSig(scr) {
  const lines = String(scr || '').replace(/\s+$/, '').split('\n').slice(-30);
  if (!WAIT_RE.test(lines.slice(-16).join('\n'))) return '';
  const opt = l => /^[\s│|]*[❯>›]?\s*\d[.)]\s+\S/.test(l);
  let last = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (opt(lines[i]) || /^\s*[❯›]\s+\S/.test(lines[i])) { last = i; break; }
  if (last < 0) last = lines.length - 1;
  let first = last;
  while (first > 0 && last - first < 14 && !/^\s*[╭┌]|^\s*[─━]{10,}/.test(lines[first - 1])) first--;
  const body = lines.slice(first, last + 1).map(l => l.replace(/[❯›]/g, ' ').replace(/^(\s*[│|]?\s*)>(\s)/, '$1 $2').replace(/[│|╭╮╰╯┌┐└┘─━]/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return body.length ? crypto.createHash('sha1').update(body.join('\n')).digest('hex').slice(0, 16) : '';
}
const KEYLOCK = new Map(), ANSWERED = new Map(); // 同一個對話的按鍵一個一個來；剛答過的那一題（指紋、時間）
// 試用版：帳號的可選清單可快取，對話的目前狀態則每次重新辨識。
const modelCache = new WeakMap();
const modelToken = v => typeof v === 'string' && /^[A-Za-z0-9._-]+$/.test(v);
function modelList(raw, keys, command) {
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error(command + ' 回傳的 JSON 無法解析'); }
  for (const obj of [data, data?.data, data?.result, data?.response, data?.command?.data]) {
    if (Array.isArray(obj)) return obj;
    for (const k of keys) if (Array.isArray(obj?.[k])) return obj[k];
  }
  throw new Error(command + ' 找不到可用清單');
}
function parseOtherModels(kind, raw, effortRaw) {
  const cx = kind === 'codex', command = cx ? 'codex debug models' : 'agy /model';
  // 實測：agy 的清單要用 `agy models`（純文字：代號<Tab>名稱），`-p /model` 只回目前那個
  const agyText = !cx && !/^\s*[\[{]/.test(raw) ? raw.split('\n').map(l => l.split('\t')[0].trim()).filter(modelToken) : null;
  const list = agyText || modelList(raw, ['models', 'available_models', 'availableModels', 'options'], command);
  const levels = xs => [...new Set(xs.map(x => typeof x === 'string' ? x : x?.effort ?? x?.level ?? x?.value ?? x?.id ?? x?.name).filter(modelToken))];
  const common = cx ? [] : levels(modelList(effortRaw, ['available', 'efforts', 'levels', 'effort_levels', 'available_efforts', 'availableEfforts', 'options'], 'agy /effort'));
  if (!cx && !common.length) throw new Error('agy /effort 沒有有效的思考深度');
  const models = [];
  for (const m of list) {
    if (!m || (cx && m.visibility !== 'list')) continue;
    const slug = cx ? m.slug : typeof m === 'string' ? m : m.slug ?? m.id ?? m.model ?? m.value ?? m.alias ?? m.name;
    if (!modelToken(slug)) continue;
    const own = m.supported_reasoning_levels ?? m.supported_efforts ?? m.efforts ?? m.effort_levels;
    const supported = Array.isArray(own) ? levels(own).filter(v => cx || common.includes(v)) : cx ? [] : common;
    const def = m.default_reasoning_level ?? m.default_effort;
    models.push({ slug, supported_reasoning_levels: supported, default_reasoning_level: supported.includes(def) ? def : null });
  }
  if (!models.length) throw new Error(command + ' 沒有可列出的有效模型代號');
  return models;
}
async function otherModels(a) {
  const hit = modelCache.get(a);
  if (hit && hit.until > Date.now()) return hit.promise;
  const cx = a.provider === 'codex', bin = cx ? a.cmd : agyBin(a);
  if (!bin) throw new Error('找不到 ' + (cx ? 'codex' : 'agy'));
  const env = { ...process.env, ...a.env, ...(cx ? { CODEX_HOME: codexHomeOf(a) } : { HOME: gemBase(a) }) };
  async function query(cmd) {
    try {
      const args = cx ? ['debug', 'models'] : cmd === '/model' ? ['models'] : ['-p', cmd, '--output-format', 'json'];
      return (await run(bin, args, { env, timeout: 20000, maxBuffer: 16 * 1024 * 1024 })).stdout;
    } catch (e) { throw new Error((cx ? 'codex debug models' : 'agy ' + cmd) + (e.killed ? ' 超過 20 秒' : ' 查詢失敗，請確認帳號已登入')); }
  }
  const promise = Promise.all(cx ? [query()] : [query('/model'), query('/effort')])
    .then(args => parseOtherModels(a.provider, ...args));
  modelCache.set(a, { promise, until: Date.now() + 600000 });
  try { return await promise; } catch (e) { modelCache.delete(a); throw e; }
}
function otherStatus(models, screen) {
  for (const line of screen.trimEnd().split('\n').slice(-4).reverse()) {
    const words = line.toLowerCase().match(/[a-z0-9._-]+/g) || [];
    const model = models.find(m => words.includes(m.slug.toLowerCase()));
    if (model) return { model: model.slug, effort: model.supported_reasoning_levels.find(v => words.includes(v.toLowerCase())) || '' };
  }
  return {};
}
async function otherCommand(a, cmd, screen) {
  const cx = a.provider === 'codex';
  if (['/model', '/compact', cx ? '/status' : '/context'].includes(cmd)) return true;
  if (typeof cmd !== 'string') return false;
  const prefix = cx ? '/model --reasoning=' : '/effort ';
  const effort = cmd.startsWith(prefix);
  if (!effort && !cmd.startsWith('/model ')) return false;
  const arg = cmd.slice(effort ? prefix.length : 7);
  if (!modelToken(arg)) return false;
  const models = await otherModels(a);
  if (!effort) return models.some(m => m.slug === arg);
  const cur = otherStatus(models, await screen()).model;
  return models.some(m => (!cur || m.slug === cur) && m.supported_reasoning_levels.includes(arg));
}

const otherWindows = ['auto', 200000, 350000, 500000];
function codexLimit(raw, value) {
  // 只看第一個 TOML 表格之前的根鍵，保留其他行、縮排、行尾註解及換行格式。
  // 多行字串可能包含看似表格或設定的文字，定位時遮住字串，寫回仍用原文。
  const masked = raw.replace(/#[^\r\n]*|"""(?:\\[\s\S]|(?!""")[\s\S])*"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'/g,
    s => s.startsWith('#') ? s : 'x'.repeat(s.length));
  const table = masked.search(/^[ \t]*\[/m);
  const head = table < 0 ? raw : raw.slice(0, table);
  const key = 'model_auto_compact_token_limit';
  const re = /^([ \t]*model_auto_compact_token_limit[ \t]*=[ \t]*)([0-9_]+)([ \t]*(?:#[^\r\n]*)?)(\r?\n|$)/m;
  const start = masked.slice(0, head.length).search(/^[ \t]*model_auto_compact_token_limit[ \t]*=/m);
  const match = start < 0 ? null : re.exec(head.slice(start));
  if (start >= 0 && match?.index !== 0) throw new Error('無法辨識 Codex 壓縮設定，未修改');
  if (value === undefined) return match ? Number(match[2].replaceAll('_', '')) : 'auto';
  if (!otherWindows.includes(value)) throw new Error('壓縮時機不正確');
  if (match) {
    const line = value === 'auto' ? '' : match[1] + value + match[3] + match[4];
    return raw.slice(0, start) + line + raw.slice(start + match[0].length);
  }
  return value === 'auto' ? raw : key + ' = ' + value + (raw.includes('\r\n') ? '\r\n' : '\n') + raw;
}
function otherCompact(a, value) {
  if (value !== undefined && !otherWindows.includes(value)) throw new Error('壓縮時機不正確');
  const cx = a.provider === 'codex';
  const file = cx ? realFile(path.join(codexHomeOf(a), 'config.toml')) : path.join(DATA, 'agy-compact.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!cx) {
    const settings = raw === undefined ? {} : JSON.parse(raw);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('agy 壓縮設定格式錯誤');
    if (value !== undefined) {
      if (value === 'auto') delete settings[a.id];
      else Object.defineProperty(settings, a.id, { value, enumerable: true, configurable: true });
      writeJSONAtomic(file, settings, { indent: 2, mode: 0o600 });
    }
    return Object.hasOwn(settings, a.id) && otherWindows.includes(settings[a.id]) ? settings[a.id] : 'auto';
  }
  if (value === undefined) return codexLimit(raw ?? '');
  const next = codexLimit(raw ?? '', value);
  if (next !== (raw ?? '')) {
    const id = stamp() + '-' + crypto.randomBytes(6).toString('hex');
    if (raw !== undefined) {
      const dir = path.join(DATA, 'settings-backup');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, 'codex-' + a.id + '-' + id + '.toml'), raw, { flag: 'wx', mode: 0o600 });
    }
    const tmp = file + '.' + id + '.tmp';
    fs.writeFileSync(tmp, next, { flag: 'wx', mode: raw === undefined ? 0o600 : fs.statSync(file).mode & 0o777 });
    fs.renameSync(tmp, file);
  }
  return value;
}

const CMDS = new Set(['/model opus', '/model sonnet', '/model haiku', '/model', '/compact', '/clear', '/usage', '/status', '/context', ...EFFORTS.map(e => '/effort ' + e),
  ...COMPACT_WINDOWS.map(w => '/autocompact ' + w)]); // 加 /effort 五級、/autocompact（壓縮時機）
// 現在的權限模式：讀終端機最下面那行
function modeOf(scr) {
  const m = scr.match(/(bypass permissions|accept edits|plan mode|auto mode|auto-accept edits|manual mode)\s+on/i);
  if (m) return { 'bypass permissions': '全部自動（不問）', 'accept edits': '改檔不問', 'auto-accept edits': '改檔不問', 'plan mode': '只規劃不動手', 'auto mode': '自動判斷', 'manual mode': '每次都問' }[m[1].toLowerCase()] || m[1];
  return /for shortcuts|Ask Codex|❯/.test(scr) ? '每次都問' : '';
}
// ---------- 用量 ----------
let usageCache = { at: 0, data: null };
// 沒在設定檔寫用量來源時自己找：Claude 用 bin/bridgecli-statusline 存的檔（每個帳號一個），Codex 讀它自己的紀錄
const usageKey = dir => crypto.createHash('sha1').update(dir).digest('hex').slice(0, 12);
function autoUsageSources() {
  if (CFG.usage.auto === false) return [];
  const out = Object.values(ACCTS).filter(available).map(a => {
    let dir = a.cfg; try { dir = fs.realpathSync(a.cfg); } catch { }
    return { label: a.label, file: path.join(DATA, 'usage', 'claude-' + usageKey(dir) + '.json') };
  });
  if (available(CODEX)) out.push({ label: CODEX.label || 'Codex', codex: true });
  return out;
}
// 第二個以後的 Codex／Gemini 帳號：設定檔有沒有寫用量來源都自己算（Codex 讀自己的紀錄、Gemini 跑 agy usage）
const extraUsageSources = () => Object.values(ACCOUNTS).filter(a => a.extra && available(a) && a.provider !== 'claude')
  .map(a => a.provider === 'codex' ? { label: a.label, codex: a.id } : { label: a.label, agy: a.id });
function codexUsage(a = CODEX) {
  const root = path.join(codexHomeOf(a), 'sessions');
  const files = [];
  const walk = (dir, depth) => {
    let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      const full = path.join(dir, d.name);
      if (d.isDirectory() && depth < 3) walk(full, depth + 1);
      else if (d.isFile() && d.name.endsWith('.jsonl')) { try { files.push([fs.statSync(full).mtimeMs, full]); } catch { } }
    }
  };
  walk(root, 0);
  for (const [, file] of files.sort((x, y) => y[0] - x[0]).slice(0, 5)) {
    let best = null;
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.includes('"rate_limits"')) continue;
      try { const d = JSON.parse(line), rl = d.payload?.rate_limits || d.rate_limits; if (rl?.primary) best = { at: d.timestamp || '', rl }; } catch { }
    }
    if (!best) continue;
    const limits = ['primary', 'secondary'].map(k => best.rl[k]).filter(Boolean).map(w => ({
      kind: (w.window_minutes || 0) >= 10000 ? 'seven_day' : 'five_hour', percentUsed: w.used_percent || 0,
      resetsAt: w.resets_at ? new Date(w.resets_at * 1000).toISOString() : null }));
    return { limits, at: best.at };
  }
  return null;
}
const usageSources = () => [...(CFG.usage.sources.length ? CFG.usage.sources : autoUsageSources()), ...(CFG.usage.extra === false ? [] : extraUsageSources())].filter(source => source.codex || source.agy ||
  (source.file ? accessible(localPath(source.file)) : !!executable(source.argv?.[0])) &&
  (source.requires || []).every(file => accessible(localPath(file))));
async function usage() {
  if (Date.now() - usageCache.at < 60e3 && usageCache.data) return mainFirst(usageCache.data);
  const rows = await Promise.all(usageSources().map(async source => {
    try {
      if (source.codex) return [source.label, codexUsage(ACCOUNTS[source.codex] || CODEX)];
      if (source.agy) return [source.label, ACCOUNTS[source.agy] ? (await agyUsage(ACCOUNTS[source.agy])).data : null];
      let raw;
      if (source.file) raw = await fsp.readFile(localPath(source.file), 'utf8');
      else {
        const [command, ...args] = source.argv;
        const result = await run(executable(command), args.map(arg => arg.startsWith('~/') ? localPath(arg) : arg), { timeout: 8000 });
        raw = result.stdout.trim().split('\n').pop();
      }
      return [source.label, JSON.parse(raw)];
    } catch { return [source.label, null]; }
  }));
  const data = rows.filter(([, d]) => Array.isArray(d?.limits) && d.limits.length).map(([name, d]) => {
    const w = d.limits.find(l => l.kind === 'seven_day'), h = d.limits.find(l => l.kind === 'five_hour');
    return { name, week: w ? Math.round(w.percentUsed) : null, weekReset: w?.resetsAt || null, five: h ? Math.round(h.percentUsed) : null, fiveReset: h?.resetsAt || null, at: d.at };
  });
  usageCache = { at: Date.now(), data };
  return mainFirst(data);
}

// ---------- 用量明細（哪個時段用最多、各帳號、各模型、用在哪個資料夾） ----------
// Claude／Codex／Gemini 各一塊：三家單位不同，不加總。不算「省了多少錢」。
// 份量（加權用量）＝輸入（沒快取的）＋輸出＋寫入快取＋讀取快取×0.1（讀快取很便宜，打一折）。
// 讀各家存在這台電腦的紀錄檔：每個檔記住讀到哪（offset），下次只讀新加的那段；整份結果快取 3 分鐘（config usage.detailCacheSeconds）。
// 大檔只讀最後 UD_MAX_FILE 位元組；一次最多看 UD_MAX_FILES 個檔；讀一陣子就讓出一下，不卡住別的要求。
const UD_TTL = (Number(CFG.usage.detailCacheSeconds) || 180) * 1000,
  UD_MAX_FILE = 256 * 1024 * 1024, UD_MAX_FILES = 20000, UD_KEEP_H = 366 * 24;
const udFiles = new Map(); // 檔案 → { size, mtime, offset, st（讀到一半的狀態）, recs: [[id, 小時, 帳號, 模型, 資料夾, 份量]] }
const udCache = new Map(); // 天數 → { at, data }
const udJobs = new Map();
let udChain = Promise.resolve();
const UD_OTHER = '別的視窗派的';
const UD_TMP = /^(\/private)?\/tmp\/|^(\/private)?\/var\/folders\/|\/scratchpad\//;
function udFolder(cwd) {
  if (!cwd || typeof cwd !== 'string') return '（不明）';
  const under = (base, p) => { const r = path.relative(base, p); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : null; };
  if (ROOT && cwd === ROOT) return '（工作區最上層）';
  const r = ROOT && under(ROOT, cwd);
  if (r) return r.split(path.sep)[0];
  if (UD_TMP.test(cwd.replace(/\/?$/, '/'))) return UD_OTHER;
  if (cwd === HOME) return '（家目錄）';
  const h = under(HOME, cwd);
  if (h) return '~/' + h.split(path.sep)[0];
  return path.basename(cwd) || cwd;
}
// 別的視窗派的工作（暫存資料夾、對不到資料夾）：用第一句交代粗分
function udKind(text) {
  const s = String(text || '');
  if (/審|稿|review|校對|檢查/i.test(s)) return '審稿';
  if (/查|搜尋|研究|資料|search|research/i.test(s)) return '查資料';
  return '其他';
}
const udYield = () => new Promise(r => setImmediate(r));
// 從 start 讀到 end，只把含關鍵字的完整行解成字串交給 onLine；回傳最後一個完整行之後的位置
async function udRead(file, start, end, skipFirst, kws, onLine) {
  let base = start, rest = null, n = 0, first = skipFirst;
  if (end <= start) return start;
  for await (const chunk of fs.createReadStream(file, { start, end: end - 1, highWaterMark: 1 << 20 })) {
    const buf = rest ? Buffer.concat([rest, chunk]) : chunk;
    let from = 0, i;
    while ((i = buf.indexOf(10, from)) !== -1) {
      if (first) first = false;
      else if (i > from) {
        const line = buf.subarray(from, i);
        if (kws.some(k => line.includes(k))) onLine(line.toString('utf8'));
      }
      from = i + 1;
    }
    base += from; rest = from < buf.length ? buf.subarray(from) : null;
    if (++n % 4 === 0) await udYield();
  }
  return base;
}
async function udScan(file, kws, parse, init) {
  let st; try { st = await fsp.stat(file); } catch { return null; }
  let c = udFiles.get(file);
  if (c && c.size === st.size && c.mtime === st.mtimeMs) return c;
  if (!c || st.size < c.offset) c = { offset: 0, st: {}, recs: [] };
  let start = c.offset, skip = false;
  if (st.size - start > UD_MAX_FILE) { start = st.size - UD_MAX_FILE; skip = true; }
  try { c.offset = await udRead(file, start, st.size, skip, kws, line => parse(line, c, init)); } catch { return udFiles.get(file) || null; }
  c.size = st.size; c.mtime = st.mtimeMs;
  const old = Math.floor(Date.now() / 3600e3) - UD_KEEP_H;
  if (c.recs.length && c.recs[0][1] < old) c.recs = c.recs.filter(r => r[1] >= old);
  udFiles.set(file, c);
  return c;
}
// 找出某資料夾底下（最多 depth 層）最近 cut 之後改過的 .jsonl
async function udWalk(dir, depth, cut, out, match = n => n.endsWith('.jsonl')) {
  let names; try { names = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of names) {
    if (out.length >= UD_MAX_FILES) break;
    const full = path.join(dir, d.name);
    if (d.isDirectory()) { if (depth > 0) await udWalk(full, depth - 1, cut, out, match); }
    else if (match(d.name)) { try { const st = await fsp.stat(full); if (st.isFile() && st.mtimeMs >= cut) out.push(full); } catch { } }
  }
  return out;
}
const udNum = v => Number(v) || 0;
// Claude：assistant 那行的 message.usage；session-owner 那行之後的用量算給那個帳號
function udClaudeLine(line, c) {
  let x; try { x = JSON.parse(line); } catch { return; }
  if (x.type === 'session-owner') { if (x.accountUuid) c.st.owner = String(x.accountUuid); return; }
  const m = x.message, u = m?.usage;
  if (x.type !== 'assistant' || !u || !x.timestamp || m.model === '<synthetic>') return;
  const t = Date.parse(x.timestamp); if (!t) return;
  const w = udNum(u.input_tokens) + udNum(u.output_tokens) + udNum(u.cache_creation_input_tokens) + udNum(u.cache_read_input_tokens) * 0.1;
  if (w > 0) c.recs.push([m.id || x.uuid || null, Math.floor(t / 3600e3), c.st.owner || '', String(m.model || '?'), udFolder(x.cwd), w]);
}
// Codex：token_count 的 last_token_usage（input_tokens 內含 cached_input_tokens）；同一個總數重複出現只算一次
function udCodexLine(line, c, acct) {
  let x; try { x = JSON.parse(line); } catch { return; }
  const p = x.payload || {};
  if (x.type === 'session_meta') { if (p.cwd) c.st.cwd = p.cwd; return; }
  if (x.type === 'turn_context') { if (p.model) c.st.model = p.model; if (p.cwd && !c.st.cwd) c.st.cwd = p.cwd; return; }
  if (x.type !== 'event_msg' || p.type !== 'token_count') return;
  const u = p.info?.last_token_usage; if (!u) return;
  const tot = p.info?.total_token_usage?.total_tokens;
  if (tot != null && tot === c.st.tot) return;
  c.st.tot = tot;
  const t = Date.parse(x.timestamp); if (!t) return;
  const cached = udNum(u.cached_input_tokens), w = Math.max(0, udNum(u.input_tokens) - cached) + udNum(u.output_tokens) + udNum(u.cache_write_input_tokens) + cached * 0.1;
  if (w > 0) c.recs.push([null, Math.floor(t / 3600e3), acct, String(c.st.model || '?'), udFolder(c.st.cwd), w]);
}
// Gemini（agy）：transcript_full.jsonl 每行的 input_tokens／output_tokens／cache_read_tokens；第一句交代留著分類
function udGemLine(line, c, acct) {
  let x; try { x = JSON.parse(line); } catch { return; }
  if (x.type === 'USER_INPUT') { if (c.st.first == null) c.st.first = String(x.content || '').replace(/<\/?USER_REQUEST>/g, '').slice(0, 400); return; }
  if (x.input_tokens == null) return;
  const t = Date.parse(x.created_at); if (!t) return;
  const inp = udNum(x.input_tokens), cr = udNum(x.cache_read_tokens), w = Math.max(0, inp - cr) + udNum(x.output_tokens) + cr * 0.1;
  if (w > 0) c.recs.push([null, Math.floor(t / 3600e3), acct, String(x.model || '?'), null, w]);
}
// 把一堆紀錄整理成畫面要的：週幾×小時、每天各帳號、各帳號／模型／資料夾占比
function udBuild(rows, days, series) {
  const now = new Date(), heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
  const dayList = Array.from({ length: days }, (_, i) => { const d = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + i); return { d: `${d.getMonth() + 1}/${d.getDate()}`, wd: '日一二三四五六'[d.getDay()], v: {} }; });
  const acc = new Map(), mod = new Map(), fol = new Map();
  const add = (m, k, w) => m.set(k, (m.get(k) || 0) + w);
  let total = 0;
  for (const r of rows) {
    const t = new Date(r.h * 3600e3);
    if (t < day0) continue;
    const di = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - day0) / 864e5);
    if (di < 0 || di >= days) continue;
    heat[(t.getDay() + 6) % 7][t.getHours()] += r.w;
    dayList[di].v[r.acct] = (dayList[di].v[r.acct] || 0) + r.w;
    add(acc, r.acct, r.w); add(mod, r.model, r.w); add(fol, r.folder, r.w); total += r.w;
  }
  let peak = null;
  heat.forEach((row, d) => row.forEach((w, h) => { if (w > 0 && (!peak || w > peak.w)) peak = { d, h, w }; }));
  const top = (m, n) => { const l = [...m].sort((a, b) => b[1] - a[1]).map(([name, w]) => ({ name, w })); if (l.length <= n) return l; const rest = l.slice(n - 1).reduce((s, x) => s + x.w, 0); return [...l.slice(0, n - 1), { name: '其他', w: rest, rest: true }]; };
  const seen = [...acc.keys()];
  return { total, heat, peak, days: dayList, series: [...series.filter(s => seen.includes(s)), ...seen.filter(s => !series.includes(s))], accts: top(acc, 8), models: top(mod, 8), folders: top(fol, 12) };
}
async function udClaude(cut) {
  const accts = Object.values(ACCTS).filter(a => a.enabled !== false && a.cfg);
  const byUuid = new Map(); for (const a of accts) { const u = acctUuid(a); if (u && !byUuid.has(u)) byUuid.set(u, a.label); }
  const dirs = new Map(); // 真正的 projects 資料夾 → 預設算給誰（副帳的 projects 常連到主帳同一份，只讀一次）
  for (const a of accts) { const p = path.join(a.cfg, 'projects'); let real; try { real = fs.realpathSync(p); } catch { continue; } if (!dirs.has(real)) dirs.set(real, a.label); }
  const rows = [], seen = new Set(), files = new Map();
  for (const [dir, def] of dirs) {
    for (const f of await udWalk(dir, 3, cut, [])) {
      const c = await udScan(f, [Buffer.from('"usage"'), Buffer.from('"session-owner"')], udClaudeLine);
      if (!c) continue;
      files.set(path.basename(f, '.jsonl'), [f]);
      for (const [id, h, owner, model, folder, w] of c.recs) {
        if (id) { if (seen.has(id)) continue; seen.add(id); } // 同一則回覆會分好幾行寫、接回的對話也可能抄一份，照訊息編號只算一次
        rows.push({ h, acct: (owner && byUuid.get(owner)) || def, model, folder, w, sid: path.basename(f, '.jsonl') });
      }
    }
  }
  return { rows, files, series: accts.map(a => a.label) };
}
async function udCodex(cut) {
  const rows = [], homes = new Set(), labels = [], files = new Map();
  for (const a of ofKind('codex')) {
    if (a.enabled === false) continue;
    const s = path.join(codexHomeOf(a), 'sessions'); let real; try { real = fs.realpathSync(s); } catch { continue; }
    if (homes.has(real)) continue; homes.add(real); labels.push(a.label);
    for (const f of await udWalk(real, 4, cut, [])) {
      const c = await udScan(f, [Buffer.from('"token_count"'), Buffer.from('"session_meta"'), Buffer.from('"turn_context"')], udCodexLine, a.label);
      const sid = path.basename(f,'.jsonl').match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)?.[0]
        || crypto.createHash('sha256').update(f).digest('hex');
      files.set(sid, [f]);
      if (c) for (const [, h, acct, model, folder, w] of c.recs) rows.push({ h, acct, model, folder, w, sid });
    }
  }
  return { rows, files, series: labels };
}
async function udGemini(cut) {
  const rows = [], brains = new Set(), labels = [], files = new Map();
  for (const a of ofKind('gemini')) {
    if (a.enabled === false) continue;
    const brain = gemBrain(a); let real; try { real = fs.realpathSync(brain); } catch { continue; }
    if (brains.has(real)) continue; brains.add(real); labels.push(a.label);
    // 對話編號 → 在哪個資料夾開的（agy 自己的 history.jsonl）
    const ws = new Map();
    try {
      const hf = path.join(path.dirname(brain), 'history.jsonl'), st = await fsp.stat(hf);
      for (const l of (await readTail(hf, Math.min(st.size, 20e6))).split('\n')) { if (!l.includes('conversationId')) continue; try { const d = JSON.parse(l); if (d.conversationId && d.workspace) ws.set(d.conversationId, d.workspace); } catch { } }
    } catch { }
    let ids; try { ids = await fsp.readdir(real); } catch { continue; }
    for (const id of ids.slice(0, UD_MAX_FILES)) {
      const f = path.join(real, id, '.system_generated', 'logs', 'transcript_full.jsonl');
      try { if ((await fsp.stat(f)).mtimeMs < cut) continue; } catch { continue; }
      const c = await udScan(f, [Buffer.from('"input_tokens"'), Buffer.from('"USER_INPUT"')], udGemLine, a.label);
      if (!c) continue;
      files.set(id, [f, ws.get(id) || '']);
      let folder = ws.has(id) ? udFolder(ws.get(id)) : UD_OTHER;
      if (folder === UD_OTHER) folder = UD_OTHER + '・' + udKind(c.st.first);
      for (const [, h, acct, model, , w] of c.recs) rows.push({ h, acct, model, folder, w, sid: id });
    }
  }
  return { rows, files, series: labels };
}
// 沒標題的對話取名：只讀紀錄檔開頭 256KB，取過就記著
const udNames = new Map();
async function udName(file, dir) {
  if (udNames.has(file)) return udNames.get(file);
  let name = '';
  try {
    const fh = await fsp.open(file, 'r');
    try { const buf = Buffer.alloc(256 * 1024), { bytesRead } = await fh.read(buf, 0, buf.length, 0); name = headTitle(buf.toString('utf8', 0, bytesRead), dir); } finally { await fh.close(); }
  } catch { }
  if (name) udNames.set(file, name);
  return name;
}
async function udFillNames(rows, files) {
  const names = new Map();
  for (const r of rows) {
    if (!r.title.startsWith('歷史對話 ')) continue;
    if (!names.has(r.id)) { const f = files.get(r.id.slice(r.acct.length + 1)); names.set(r.id, f ? await udName(...f) : ''); }
    if (names.get(r.id)) r.title = names.get(r.id);
  }
}
async function udCompute(days) {
  const cut = Date.now() - 366 * 864e5;
  const sessions = await listShared().catch(() => []);
  const out = [];
  const parts = [
    ['claude', 'Claude', udClaude, Object.keys(ACCTS).length > 0, ''],
    ['codex', 'Codex', udCodex, ofKind('codex').some(a => a.enabled !== false && usableDir(path.join(codexHomeOf(a), 'sessions'))), ''],
    ['gemini', 'Gemini', udGemini, ofKind('gemini').some(a => a.enabled !== false && usableDir(gemBrain(a))), '這台電腦上的紀錄，可能比額度頁算的少'],
  ];
  for (const [id, label, fn, on, note] of parts) {
    if (!on) continue;
    try {
      const { rows, series, files } = await fn(cut), more = usageBreakdown(rows, days, Date.now(), sessions, id);
      await udFillNames(more.rows, files);
      out.push({ id, label, note, ...udBuild(rows, days, series), ...more });
    }
    catch (e) { out.push({ id, label, note, error: '讀不到紀錄：' + e.message, ...udBuild([], days, []) }); }
  }
  return { days, at: Date.now(), providers: out };
}
function udStart(days) {
  if (!udJobs.has(days)) {
    const job = udChain = udChain.catch(() => {}).then(() => udCompute(days))
      .then(data => { udCache.set(days, { at: Date.now(), data }); return data; })
      .finally(() => udJobs.delete(days));
    udJobs.set(days, job);
  }
  return udJobs.get(days);
}
// 有算好的（3 分鐘內）直接給；舊的先給舊的、背景重算；第一次算最多等 waitMs，算不完回 pending 讓網頁等一下再問
async function usageDetail(days, waitMs = 15000) {
  const c = udCache.get(days);
  if (c && Date.now() - c.at < UD_TTL) return c.data;
  const job = udStart(days);
  if (c) return c.data;
  const r = await Promise.race([job.catch(() => null), sleep(waitMs).then(() => null)]);
  return r || { pending: true, days };
}

// ---------- 排隊訊息 ----------
const queue = new Map(); // key -> [{id, text, at}]
// 排隊的字以前只放在記憶體，伺服器重開就不見；對話關掉時巡查也會直接丟掉，畫面還寫「已送出」
// → 排隊的字存進 data/queue.json，重開後讀回來；對話關掉時留著，接回／叫醒開好後補送。
// QDONE 記「排隊的字最後怎麼了」（送出 sent／收回 unqueued／丟掉 dropped），給網頁分辨：送出的才寫「已送出」，其他的把字還回輸入框
const QUEUEF = path.join(DATA, 'queue.json');
const QDONE = new Map(); // key -> [{ id, how, at }]
{
  const d = readJSON(QUEUEF, {});
  for (const [k, arr] of Object.entries(d.q || {})) { const ok = Array.isArray(arr) ? arr.filter(m => m && m.id && typeof m.text === 'string') : []; if (ok.length) queue.set(k, ok); }
  for (const [k, arr] of Object.entries(d.done || {})) if (Array.isArray(arr)) QDONE.set(k, arr);
}
function saveQueue() {
  const now = Date.now(), done = {};
  for (const [k, arr] of QDONE) { const keep = arr.filter(x => now - x.at < 10 * 60e3); if (keep.length) done[k] = keep; else QDONE.delete(k); }
  try { writeJSONAtomic(QUEUEF, { q: Object.fromEntries([...queue].filter(([, a]) => a.length)), done }); } catch (e) { console.error('排隊的字存不進去', e.message); }
}
function qDone(key, id, how) {
  if (!QDONE.has(key)) QDONE.set(key, []);
  QDONE.get(key).push({ id, how, at: Date.now() });
}
function qPush(key, text) {
  const m = { id: crypto.randomBytes(4).toString('hex'), text, at: Date.now() };
  if (!queue.has(key)) queue.set(key, []);
  queue.get(key).push(m);
  saveQueue();
  return m;
}
const CLOSING = new Map(); // key -> 按關閉的時間（清單標「關閉中」）
const BUSY_RE = /esc to interrupt|Working \(/i;
const usageSend = usageSender({
  list: listSessions, allowed: trialMay, find: findSession, screen: capture, paste,
  paneOf: row => row[listPane],
  blocked: (key,t,scr) => launching(t) || WAKING.has(key) || queue.get(key)?.length ||
    WAIT_RE.test(scr) || BUSY_RE.test(scr) || GEM_BUSY.test(scr) || otherAcctScreen(scr) ||
    /要你回了才能往下做|等待(?:使用者|你)(?:回答|允許|確認)/.test(scr)
});
const resumeFile = path.join(DATA,'usage-resume.json');
const usageResume = resumeController({
  read: () => readJSON(resumeFile, { enabled: true }),
  write: state => writeJSONAtomic(resumeFile,state,{mode:0o600}),
  list: listShared, usage, send: usageSend
});
if (!process.env.BRIDGE_TEST) {
  setInterval(() => usageResume.tick().catch(e => console.warn('額度接續',e.message)),60000).unref();
}

// ---------- 頁面管理 ----------
const ARTIFACT_INDEX = path.join(DATA, 'artifacts-index.json');
const ARTIFACT_STATE = path.join(DATA, 'artifacts.json');
const ARTIFACT_DEFAULT_CAT = '未分類';
const ARTIFACT_SCAN_INTERVAL = 15_000;
let artifactFiles;
let artifactRecords = new Map();
let artifactScanning = false;
let artifactScanAfter = 0;

function artifactLink(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let link;
  try { link = new URL(value.trim()); } catch { return null; }
  if (link.origin !== 'https://claude.ai' || link.username || link.password) return null;
  const m = link.pathname.match(/^\/(?:code\/)?artifact\/([a-zA-Z0-9_-]{1,120})\/?$/);
  return m ? { id: m[1], url: link.href } : null;
}
function artifactTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
}
async function artifactFileTitle(file, cwd) {
  if (!file || (!path.isAbsolute(file) && !cwd)) return '';
  let handle;
  try {
    handle = await fsp.open(path.resolve(cwd || '/', file), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    if (!(await handle.stat()).isFile()) return '';
    const buffer = Buffer.alloc(128 * 1024);
    const { bytesRead } = await handle.read(buffer);
    const title = buffer.toString('utf8', 0, bytesRead).match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title\s*>/i)?.[1] || '';
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return artifactTitle(title.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, key) => {
      key = key.toLowerCase();
      if (!key.startsWith('#')) return entities[key];
      const point = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
    }));
  } catch { return ''; }
  finally { await handle?.close(); }
}
async function artifactDirEntries(dir) {
  try { return await fsp.readdir(dir, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []; throw e; }
}
async function* artifactLogs() {
  const seenProjects = new Set();
  for (const cfg of new Set(Object.values(ACCTS).map(a => a.cfg))) {
    const projects = path.join(cfg, 'projects');
    let real = projects; try { real = fs.realpathSync(projects); } catch { }
    if (seenProjects.has(real)) continue; // 其他帳號的 projects 可能是連到主要帳號同一個資料夾
    seenProjects.add(real);
    for (const project of await artifactDirEntries(projects)) {
      if (!project.isDirectory()) continue;
      const dir = path.join(projects, project.name);
      for (const entry of await artifactDirEntries(dir)) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          yield { file: path.join(dir, entry.name), session: path.basename(entry.name, '.jsonl') };
        } else if (entry.isDirectory()) {
          const subdir = path.join(dir, entry.name, 'subagents');
          for (const sub of await artifactDirEntries(subdir)) {
            if (!sub.isFile() || !sub.name.endsWith('.jsonl')) continue;
            yield { file: path.join(subdir, sub.name), session: entry.name };
          }
        }
      }
    }
  }
}
// 快速版：只讓 grep 挑出發布結果那幾行來讀；結果文字本身就有本機路徑和網址
async function grepArtifactLog(file, session, snapshot) {
  const publications = Object.create(null);
  for (const line of await artifactLines(file, snapshot.size)) {
    if (!line.startsWith('{') || !line.includes('"type":"user"')) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const blocks = event?.message?.content;
    if (event?.type !== 'user' || !Array.isArray(blocks)) continue;
    for (const b of blocks) {
      if (b?.type !== 'tool_result' || b.is_error) continue;
      const message = typeof b.content === 'string' ? b.content : Array.isArray(b.content)
        ? b.content.map(x => typeof x === 'string' ? x : x?.text || '').join('\n') : '';
      const m = message.match(/^\s*Published\s+([\s\S]*?)\s+at\s+(https:\/\/[^\s)]+)(?=\s|\)|$)/);
      const link = artifactLink(m?.[2]);
      if (!link) continue;
      const file_path = path.isAbsolute(m[1]) ? m[1] : '';
      const cwd = typeof event.cwd === 'string' && path.isAbsolute(event.cwd) ? event.cwd : '';
      publications[b.tool_use_id || link.id + ':' + event.timestamp] = {
        ...link, at: Date.parse(event.timestamp) || snapshot.mtimeMs, cwd, file_path,
        session: typeof event.sessionId === 'string' && event.sessionId || session,
        title: await artifactFileTitle(file_path, cwd) ||
          artifactTitle(path.basename(file_path, path.extname(file_path))) || link.id,
      };
    }
  }
  return publications;
}
function indexArtifactFiles(files) {
  const records = new Map();
  for (const file of Object.values(files)) {
    for (const [toolId, entry] of Object.entries(file.publications)) {
      const previous = records.get(entry.id);
      const tools = previous?.tools || new Set();
      tools.add(toolId);
      if (!previous || entry.at >= previous.at) records.set(entry.id, { ...entry, tools });
    }
  }
  for (const [id, { tools, ...entry }] of records) records.set(id, { ...entry, count: tools.size });
  return records;
}
function loadArtifactIndex() {
  if (artifactFiles) return;
  try {
    const index = JSON.parse(fs.readFileSync(ARTIFACT_INDEX, 'utf8'));
    if (index.version === 1) {
      artifactRecords = indexArtifactFiles(index.files);
      artifactFiles = index.files;
      return;
    }
  } catch (e) { if (e.code !== 'ENOENT') console.warn('頁面索引將重建：' + e.message); }
  artifactFiles = Object.create(null);
}
function writeArtifactJSON(file, value) {
  writeJSONAtomic(file, value, { newline: '\n', mode: 0o600 });
}
const sameArtifactLog = (previous, stat) => previous?.mtime === stat.mtimeMs && previous.size === stat.size;
const ARTIFACT_NEEDLE = Buffer.from('Published /');
// 用 Node 直接在檔案位元組裡找「Published /」，比系統 grep 快很多（26GB 約 30 秒）；找到就回每一行
async function artifactLines(file, size) {
  const lines = [];
  const fh = await fsp.open(file, 'r');
  try {
    const chunk = 4 << 20;
    let pos = 0, carry = Buffer.alloc(0);
    while (pos < size) {
      const buf = Buffer.allocUnsafe(Math.min(chunk, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      let data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const lastNl = data.lastIndexOf(10);
      const done = pos >= size;
      const usable = done ? data : data.subarray(0, lastNl + 1);
      carry = done ? Buffer.alloc(0) : Buffer.from(data.subarray(lastNl + 1));
      if (lastNl < 0 && !done) { carry = Buffer.from(data); continue; }
      let at = usable.indexOf(ARTIFACT_NEEDLE);
      while (at >= 0) {
        const start = usable.lastIndexOf(10, at) + 1;
        let end = usable.indexOf(10, at); if (end < 0) end = usable.length;
        lines.push(usable.toString('utf8', start, end));
        at = usable.indexOf(ARTIFACT_NEEDLE, end);
      }
    }
  } finally { await fh.close(); }
  return lines;
}
async function scanArtifacts() {
  const files = Object.create(null);
  let changed = false;
  const todo = [];
  for await (const { file, session } of artifactLogs()) {
    const previous = artifactFiles[file];
    if (previous) files[file] = previous;
    try {
      const stat = await fsp.stat(file);
      if (sameArtifactLog(previous, stat)) continue;
      todo.push({ file, session, stat });
    } catch (e) { if (e.code !== 'ENOENT') console.warn('略過暫時讀不到的頁面紀錄：' + e.message); }
  }
  for (const { file, session, stat } of todo) {
    try {
      const publications = stat.size ? await grepArtifactLog(file, session, stat) : {};
      const snapshot = { mtime: stat.mtimeMs, size: stat.size, publications };
      if (!sameArtifactLog(snapshot, await fsp.stat(file))) continue;
      files[file] = snapshot;
      changed = true;
    } catch (e) { if (e.code !== 'ENOENT') console.warn('略過暫時讀不到的頁面紀錄：' + e.message); }
  }
  if (!changed && Object.keys(files).length === Object.keys(artifactFiles).length) return;
  const records = indexArtifactFiles(files);
  writeArtifactJSON(ARTIFACT_INDEX, { version: 1, files });
  artifactFiles = files;
  artifactRecords = records;
}
function startArtifactScan() {
  loadArtifactIndex();
  if (Object.hasOwn(process.env, 'BRIDGE_TEST') || artifactScanning || Date.now() < artifactScanAfter) return;
  artifactScanning = true;
  setImmediate(async () => {
    try { await scanArtifacts(); }
    catch (e) { console.error('頁面掃描失敗：' + e.message); }
    finally {
      artifactScanning = false;
      artifactScanAfter = Date.now() + ARTIFACT_SCAN_INTERVAL;
    }
  });
}
function readArtifactState() {
  let state;
  try { state = JSON.parse(fs.readFileSync(ARTIFACT_STATE, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  return {
    pins: state?.pins || [], cats: Object.assign(Object.create(null), state?.cats),
    catOrder: state?.catOrder || [], hidden: state?.hidden || [],
    titles: Object.assign(Object.create(null), state?.titles), manual: state?.manual || [],
  };
}
const artifactRealCache = new Map();
function artifactSectionOf(p) {
  if (!p || !path.isAbsolute(p)) return '';
  let real = artifactRealCache.get(p);
  if (real === undefined) {
    // 舊資料夾名是捷徑，先轉成真的位置再看在哪個分區
    let probe = p, rest = '';
    real = '';
    for (let i = 0; i < 12 && probe && probe !== path.dirname(probe); i++) {
      try { real = path.join(fs.realpathSync(probe), rest); break; }
      catch { rest = path.join(path.basename(probe), rest); probe = path.dirname(probe); }
    }
    artifactRealCache.set(p, real);
  }
  const root = ROOT || HOME;
  let rootReal = root; try { rootReal = fs.realpathSync(root); } catch { }
  const rel = path.relative(rootReal, real);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return '';
  const top = rel.split(path.sep)[0];
  try { return fs.statSync(path.join(rootReal, top)).isDirectory() ? top : ''; } catch { return ''; }
}
// config.json 的 artifacts.categoryRules：[{ "path": "~/某資料夾", "cat": "分類名" }]，工作根目錄以外的地方要歸哪類
const ARTIFACT_RULES = (Array.isArray(CFG.artifacts?.categoryRules) ? CFG.artifacts.categoryRules : [])
  .filter(r => r && typeof r.path === 'string' && typeof r.cat === 'string' && r.cat.trim())
  .map(r => ({ path: localPath(r.path), cat: r.cat.trim() }))
  .sort((a, b) => b.path.length - a.path.length);
function artifactRuleOf(p) {
  if (!p) return '';
  return ARTIFACT_RULES.find(r => p === r.path || p.startsWith(r.path + path.sep))?.cat || '';
}
function defaultArtifactCat(cwd, file_path) {
  return artifactSectionOf(file_path) || artifactRuleOf(file_path) ||
    artifactSectionOf(cwd) || artifactRuleOf(cwd) || ARTIFACT_DEFAULT_CAT;
}
function artifactLocalFile(entry) {
  const f = entry?.file_path;
  if (!f || (!path.isAbsolute(f) && !entry.cwd)) return '';
  const full = path.resolve(entry.cwd || '/', f);
  if (!/\.html?$/i.test(full)) return '';
  try { return fs.statSync(full).isFile() ? full : ''; } catch { return ''; }
}
// 用到 Claude 資料庫、留言這類功能的頁面離開 claude.ai 就空白，這種還是到 Claude 開
const artifactStaticCache = new Map();
function artifactStaticFile(entry) {
  const full = artifactLocalFile(entry);
  if (!full) return '';
  let st;
  try { st = fs.statSync(full); } catch { return ''; }
  const hit = artifactStaticCache.get(full);
  if (hit && hit.mtime === st.mtimeMs) return hit.ok ? full : '';
  let ok = false;
  try { ok = st.size < 16e6 && !/window\.claude|claude\.use\(/.test(fs.readFileSync(full, 'utf8')); } catch { }
  artifactStaticCache.set(full, { mtime: st.mtimeMs, ok });
  return ok ? full : '';
}
const VIEW_TYPES = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
// 在BridgeCLI 裡直接看頁面：只給發布紀錄裡、電腦上還在的那份檔，用沙盒擋住它碰BridgeCLI 本身
async function serveArtifactView(req, res, u) {
  const m = u.pathname.match(/^\/api\/view\/([a-zA-Z0-9_-]{1,120})(\/.*)?$/);
  if (!m) return send(res, 404, { error: 'not found' });
  if (m[2] === undefined) { res.writeHead(302, { location: u.pathname + '/' }); return res.end(); }
  loadArtifactIndex();
  const main = artifactStaticFile(artifactRecords.get(m[1]));
  if (!main) return send(res, 404, { error: '電腦上找不到這頁的檔案' });
  let rel;
  try { rel = decodeURIComponent(m[2].slice(1)); } catch { return send(res, 400, { error: 'bad path' }); }
  const dir = path.dirname(main);
  const file = rel ? path.resolve(dir, rel) : main;
  if (file !== main && (!file.startsWith(dir + path.sep) || file.split(path.sep).some(part => part.startsWith('.')))) return send(res, 403, { error: 'forbidden' });
  const type = VIEW_TYPES[path.extname(file).toLowerCase()];
  if (!type) return send(res, 403, { error: 'forbidden' });
  // 頁面開著時網頁每 10 秒用 HEAD 問一次版本（檔案修改時間＋大小），換了就自己重新載入
  let st;
  try { st = await fsp.stat(main); } catch { return send(res, 404, { error: 'not found' }); }
  const ver = `${Math.round(st.mtimeMs)}-${st.size}`;
  if (req.method === 'HEAD') { res.writeHead(200, { 'cache-control': 'no-store', 'x-view-ver': ver }); return res.end(); }
  let buf;
  try { buf = await fsp.readFile(file); } catch { return send(res, 404, { error: 'not found' }); }
  if (file === main && !/<html[\s>]/i.test(buf.toString('utf8', 0, 4096))) {
    buf = Buffer.concat([Buffer.from('<!doctype html><html><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body>'), buf, Buffer.from('</body></html>')]);
  }
  res.writeHead(200, {
    'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-view-ver': ver,
    'content-security-policy': 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads',
  });
  res.end(buf);
}
function artifactView(state) {
  const all = new Map(artifactRecords);
  for (const entry of state.manual) {
    const link = artifactLink(entry.url);
    if (!link) continue;
    const indexed = all.get(link.id);
    if (!indexed) all.set(link.id, { ...link, title: entry.title || link.id, at: entry.at, count: 0 });
    else if (entry.title) all.set(link.id, { ...indexed, title: entry.title });
  }
  const pins = new Set(state.pins), hidden = new Set(state.hidden);
  const list = [...all.values()].map(entry => ({
    id: entry.id, url: entry.url, title: state.titles[entry.id] || entry.title,
    cat: state.cats[entry.id] || defaultArtifactCat(entry.cwd, entry.file_path),
    pinned: pins.has(entry.id), hidden: hidden.has(entry.id),
    at: entry.at, count: entry.count, folder: entry.cwd ? path.basename(entry.cwd) : '',
    local: !!artifactStaticFile(entry),
  })).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at || a.title.localeCompare(b.title, 'zh-Hant'));
  const cats = [...new Set([...state.catOrder, ...list.map(entry => entry.cat).sort((a, b) => a.localeCompare(b, 'zh-Hant'))])];
  return { list, cats, scanning: artifactScanning };
}
class ArtifactInputError extends Error {}
function artifactText(value, label, limit) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ArtifactInputError(label + '請填 1 到 ' + limit + ' 字');
  }
  return value.trim();
}
function updateArtifactState(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ArtifactInputError('頁面資料格式有誤');
  loadArtifactIndex();
  const state = readArtifactState();
  const { list, cats } = artifactView(state);
  const { op, id } = b;
  const toggle = (values, on) => on ? [...new Set([...values, id])] : values.filter(value => value !== id);
  const category = value => cats.includes(value) ? value : artifactText(value, '分類名稱', 120);
  const existingCat = value => {
    const name = category(value);
    if (!cats.includes(name)) throw new ArtifactInputError('找不到這個分類');
    return name;
  };
  if (['pin', 'unpin', 'setCat', 'rename', 'hide', 'unhide'].includes(op) && !list.some(entry => entry.id === id)) {
    throw new ArtifactInputError('找不到這個頁面');
  }
  switch (op) {
    case 'pin': case 'unpin': state.pins = toggle(state.pins, op === 'pin'); break;
    case 'hide': case 'unhide': state.hidden = toggle(state.hidden, op === 'hide'); break;
    case 'setCat': {
      const cat = category(b.cat);
      state.cats[id] = cat;
      if (!cats.includes(cat)) state.catOrder = [...cats, cat];
      break;
    }
    case 'rename': state.titles[id] = artifactText(b.title, '頁面名稱', 240); break;
    case 'addManual': {
      const link = artifactLink(b.url);
      if (!link) throw new ArtifactInputError('請填 Claude 頁面網址');
      const title = b.title === undefined || b.title === '' ? '' : artifactText(b.title, '頁面名稱', 240);
      if (!list.some(entry => entry.id === link.id)) state.manual.push({ url: link.url, title, at: Date.now() });
      else if (title) state.titles[link.id] = title;
      break;
    }
    case 'renameCat': {
      const from = existingCat(b.from), to = category(b.to);
      if (from === to) break;
      if (cats.includes(to)) throw new ArtifactInputError('這個分類名稱已在使用');
      state.catOrder = cats.map(cat => cat === from ? to : cat);
      for (const id of Object.keys(state.cats)) if (state.cats[id] === from) state.cats[id] = to;
      for (const entry of list) if (entry.cat === from) state.cats[entry.id] = to;
      break;
    }
    case 'deleteCat': {
      const cat = existingCat(b.cat);
      state.catOrder = state.catOrder.filter(name => name !== cat);
      for (const id of Object.keys(state.cats)) if (state.cats[id] === cat) delete state.cats[id];
      break;
    }
    case 'orderCat': {
      if (!Array.isArray(b.order) || b.order.some(cat => !cats.includes(cat))) throw new ArtifactInputError('分類順序格式有誤');
      state.catOrder = [...new Set([...b.order, ...cats])];
      break;
    }
    default: throw new ArtifactInputError('這個方式不能操作頁面');
  }
  writeArtifactJSON(ARTIFACT_STATE, state);
  return artifactView(state);
}

// ---------- 排程 ----------
const SCHEDULE_FILE = path.join(DATA, 'schedules.json');
const SCHEDULE_GROUP = '排程';
const SCHEDULE_PERIOD = 30_000;
const SCHEDULE_IDLE = 120_000;
const SCHEDULE_TIMEOUT = 30 * 60_000;
const SCHEDULE_MODES = {
  default: '跟開新對話一樣', manual: '每次都問', acceptEdits: '改檔不問',
  plan: '只規劃不動手', bypassPermissions: '全部自動（不問）',
};
const SCHEDULE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SCHEDULE_WAIT = /^\s*(?:[│|]\s*)?(?:Do you trust\b|Trust this (?:folder|workspace)\b|Enter to (?:select|confirm)\b|Press Enter to continue\b)/im;
const scheduleLaunching = new Set();
const scheduleIdle = new Map();
const scheduleClosing = new Set();

function readSchedules() {
  let raw;
  try { raw = fs.readFileSync(SCHEDULE_FILE, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { schedules: [], active: [] }; throw e; }
  const state = JSON.parse(raw);
  if (!Array.isArray(state?.schedules) || !Array.isArray(state?.active)) throw new Error('排程紀錄格式有誤');
  return state;
}
function writeSchedules(state) {
  writeJSONAtomic(SCHEDULE_FILE, state, { indent: 2, newline: '\n', mode: 0o600 });
}
class ScheduleInputError extends Error {}
function scheduleInput(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ScheduleInputError('排程資料格式有誤');
  return b;
}
function scheduleById(state, id) {
  const s = typeof id === 'string' && SCHEDULE_ID.test(id) && state.schedules.find(x => x.id === id);
  if (!s) throw new ScheduleInputError('找不到這筆排程');
  return s;
}
function scheduleText(value, max, label, invalid) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || invalid.test(value)) {
    throw new ScheduleInputError(label + '請填 1 到 ' + max + ' 字，並檢查是否有不支援的字元');
  }
  return value.trim();
}
function scheduleDate(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  const at = new Date(y, m - 1, d, h, min);
  return at.getFullYear() === y && at.getMonth() === m - 1 && at.getDate() === d ? +at : null;
}
function scheduleRule(rule) {
  if (!rule || typeof rule.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.time)) {
    throw new ScheduleInputError('請填正確的時間（24 小時制）');
  }
  const { type, time, weekday, date } = rule;
  if (type === 'daily') return { type, time };
  if (type === 'weekly' && Number.isInteger(weekday) && weekday >= 0 && weekday <= 6) return { type, time, weekday };
  if (type === 'once' && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && scheduleDate(date, time) !== null) return { type, time, date };
  throw new ScheduleInputError('請選正確的日期或星期');
}
function scheduleSlot(rule, now, direction) {
  if (rule.type === 'once') {
    const at = scheduleDate(rule.date, rule.time);
    return at !== null && (direction > 0 ? at > now : at <= now) ? at : null;
  }
  const day = new Date(now), [h, min] = rule.time.split(':').map(Number);
  for (let i = 0; i <= 7; i++) {
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate() + direction * i, h, min);
    if (rule.type === 'weekly' && at.getDay() !== rule.weekday) continue;
    if (direction > 0 ? +at > now : +at <= now) return +at;
  }
  return null;
}
function scheduleView(s, now) {
  const nextAt = s.enabled ? scheduleSlot(s.rule, Math.max(now, s.lastSlotAt || 0), 1) : null;
  return { ...s, nextAt };
}
function saveSchedule(b) {
  scheduleInput(b);
  const state = readSchedules(), now = Date.now();
  const old = b.id === undefined ? null : scheduleById(state, b.id);
  const field = (key, fallback) => Object.hasOwn(b, key) ? b[key] : old?.[key] ?? fallback;
  const name = scheduleText(field('name'), 80, '名稱', /[\x00-\x1f\x7f-\x9f]/);
  // 避免終端機控制字元、CLI 斜線指令和直接進入 shell 指令模式。
  const text = scheduleText(field('text'), 8000, '要做的事', /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]/).replace(/\r\n?/g, '\n');
  if (/^[!/]/.test(text)) throw new ScheduleInputError('請用文字交代要做的事，開頭不能是 / 或 !');
  const acct = field('acct', defaultAccount());
  const section = field('section', defaultWorkspace()?.id);
  const mode = field('mode', 'default');
  if (typeof acct !== 'string' || !Object.hasOwn(ACCOUNTS, acct) || (!canLaunch(ACCOUNTS[acct]) && old?.acct !== acct)) {
    throw new ScheduleInputError('請選可啟動的帳號');
  }
  if (typeof section !== 'string' || !WORKSPACES.some(w => w.id === section && (usableDir(w.path) || old?.section === section))) {
    throw new ScheduleInputError('請從設定清單選工作資料夾');
  }
  if (typeof mode !== 'string' || !Object.hasOwn(SCHEDULE_MODES, mode) || (mode !== 'default' && ACCOUNTS[acct].provider !== 'claude')) {
    throw new ScheduleInputError('這個帳號無法使用選擇的權限模式');
  }
  const rule = scheduleRule(field('rule')), enabled = field('enabled', true);
  if (typeof enabled !== 'boolean') throw new ScheduleInputError('排程開關格式有誤');
  const timingChanged = !old || old.enabled !== enabled || JSON.stringify(old.rule) !== JSON.stringify(rule);
  const s = {
    ...(old || { id: crypto.randomUUID(), lastRunAt: null, lastResult: '' }),
    name, text, acct, section, mode, rule, enabled,
    ...(timingChanged ? { eligibleSince: now, lastSlotAt: null } : {}),
  };
  if (old) state.schedules[state.schedules.indexOf(old)] = s;
  else state.schedules.push(s);
  writeSchedules(state);
  return scheduleView(s, now);
}
function deleteSchedule(b) {
  const state = readSchedules(), s = scheduleById(state, scheduleInput(b).id);
  state.schedules.splice(state.schedules.indexOf(s), 1);
  // 已開的對話仍由排程管理，等回答或正常收起。
  writeSchedules(state);
}
function recordSchedule(s, status, result, at = Date.now()) {
  if (!s) return;
  s.lastStatus = status;
  s.lastResult = result;
  s.lastResultAt = at;
  s.history = [...(s.history || []).slice(-19), { at, status, result }];
}
const scheduledName = id => 'bridgecli-schedule-' + id;
const scheduledKey = r => r.acct + ':schedule-' + r.token;
const scheduledTitle = r => '排程・' + r.name;
const schedulePane = (r, panes) => panes.find(p => p.sock === SOCKET && p.sess === scheduledName(r.token) && (!r.pane || p.pane === r.pane));
function scheduledWait(scr) { return WAIT_RE.test(scr) || SCHEDULE_WAIT.test(scr); }
async function scheduledScreen(t) {
  const { stdout } = await tm(t, ['capture-pane', '-p', '-t', t.pane]);
  return stdout.trimEnd().split('\n').slice(-18).join('\n');
}
async function ownSchedulePanes() {
  if (!TMUX) return [];
  try { return await socketPanes(SOCKET); }
  catch (e) {
    if (/no server running|No such file or directory/i.test(e.stderr || '')) return [];
    throw e;
  }
}
async function scheduledSession(r, t, kids) {
  const a = ACCOUNTS[r.acct], acct = r.acct;
  const base = { acct, t, schedule: true, sid: r.sid, j: null };
  if (a?.provider === 'codex' || a?.provider === 'gemini') {
    const codex = a.provider === 'codex';
    const [entry] = await (codex ? codexEntries : geminiEntries)([t], kids);
    return { ...base, codex, gemini: !codex, ready: !!entry, sid: entry?.thread?.id || r.sid, file: entry?.thread?.file || r.file };
  }
  const j = a ? taskClaudeSession(a, descendants(kids, t.pid)) : null;
  return { ...base, j, ready: !!j, sid: j?.sessionId || r.sid };
}
async function findScheduledSession(key) {
  const r = readSchedules().active.find(x => scheduledKey(x) === key);
  if (!r) return null;
  const t = schedulePane(r, await ownSchedulePanes());
  if (!t) return null;
  return scheduledSession(r, t, await psChildren());
}
async function addScheduledRows(rows, panes) {
  let active;
  try { active = readSchedules().active; } catch { return rows; }
  if (!active.length) return rows;
  const byPane = new Map();
  for (const r of active) {
    const t = schedulePane(r, panes);
    if (t) byPane.set(t.pane, { r, t });
  }
  const regular = rows.filter(row => row[listPane]?.sock !== SOCKET || !byPane.has(row[listPane].pane));
  const limit = listLimit();
  const scheduled = await Promise.all([...byPane.values()].map(({ r, t }) => limit(async () => {
    const a = ACCOUNTS[r.acct], row = rows.find(x => x[listPane]?.sock === SOCKET && x[listPane].pane === t.pane);
    const scr = await scheduledScreen(t).catch(() => '');
    const busy = row?.status === 'busy' || r.phase === 'starting' || (a?.provider === 'gemini' ? GEM_BUSY : BUSY_RE).test(scr);
    const status = scheduledWait(scr) ? 'wait' : busy ? 'busy' : row?.status || 'idle';
    return {
      acct: r.acct, kind: a?.provider || 'claude', acctLabel: a?.label || r.acct,
      mtime: r.startedAt, last: '', canType: true, where: '終端機', ...row,
      [originalKey]: row?.key || (r.sid ? r.acct + ':' + r.sid : null),
      key: scheduledKey(r), title: scheduledTitle(r), section: SCHEDULE_GROUP, status, scheduled: true, pinned: false,
    };
  })));
  return [...regular, ...scheduled];
}
// 重讀排程紀錄→找這次執行→交給 fn 改→有找到才存回
function updateActiveRun(token, fn) {
  const state = readSchedules(), current = state.active.find(x => x.token === token);
  if (current) { fn(current, state); writeSchedules(state); }
  return current;
}
function recordScheduleEnd(state, r, status, result) {
  recordSchedule(state.schedules.find(s => s.id === r.id), status, result);
}
function finishScheduledRun(r, status, result) {
  const state = readSchedules();
  const current = state.active.find(x => x.token === r.token);
  if (!current) return;
  state.active = state.active.filter(x => x.token !== r.token);
  if (!current.closing) recordScheduleEnd(state, current, status, result);
  writeSchedules(state);
  scheduleIdle.delete(r.token);
}
async function startSchedule(id, slotAt = null, missed = false) {
  const state = readSchedules(), s = scheduleById(state, id);
  const now = Date.now();
  if (slotAt !== null) {
    if (!s.enabled || slotAt <= (s.lastSlotAt || 0) || slotAt <= s.eligibleSince) return;
    s.lastSlotAt = slotAt;
    if (s.rule.type === 'once') s.enabled = false;
  }
  if (missed || state.active.some(r => r.id === s.id)) {
    const status = missed ? '錯過' : '略過';
    recordSchedule(s, status, missed ? '錯過，未補跑' : '略過，上一次的對話還開著');
    writeSchedules(state);
    return { status };
  }
  const a = ACCOUNTS[s.acct], w = workspaces().find(w => w.id === s.section);
  if (!canLaunch(a) || !w) {
    recordSchedule(s, '開啟失敗', '帳號或工作資料夾目前無法使用');
    writeSchedules(state);
    return { status: '開啟失敗' };
  }
  const r = { id: s.id, token: crypto.randomUUID(), name: s.name, text: s.text, acct: s.acct, cwd: w.path, startedAt: now, phase: 'starting' };
  s.lastRunAt = now;
  recordSchedule(s, '開啟中', '正在開啟終端機對話', now);
  state.active.push(r);
  writeSchedules(state);
  scheduleLaunching.add(r.token);
  try {
    const permission = s.mode === 'manual' ? 'default' : s.mode;
    const args = s.mode === 'default' ? [] : ['--permission-mode', permission];
    const { pane } = await newTask(s.acct, s.section, s.text, { cwd: w.path, args, scheduleName: scheduledName(r.token) });
    updateActiveRun(r.token, current => { current.pane = pane; });
    return { status: '開啟中', key: scheduledKey(r) };
  } catch (e) {
    // tmux 可能在啟動逾時後才完成，先交給巡查確認 pane 是否留下。
    console.error('排程開啟失敗', r.token, e.message);
    updateActiveRun(r.token, (current, latest) => recordScheduleEnd(latest, current, '開啟失敗', '終端機未回報啟動成功'));
    return { status: '開啟失敗' };
  } finally {
    scheduleLaunching.delete(r.token);
  }
}
async function checkSchedules(startedAt) {
  const now = Date.now();
  const due = readSchedules().schedules.flatMap(s => {
    if (!s.enabled) return [];
    const at = scheduleSlot(s.rule, now, -1);
    return at !== null && at > Math.max(s.eligibleSince, s.lastSlotAt || 0) ? [{ id: s.id, at }] : [];
  });
  await Promise.all(due.map(({ id, at }) => startSchedule(id, at, at < startedAt || now - at >= 2 * SCHEDULE_PERIOD)));
}
async function scheduledReply(r, s) {
  const sid = s?.sid || r.sid;
  const file = s?.file || r.file || (ACCTS[r.acct] && sid ? await transcriptPath(r.acct, sid, s?.j?.cwd || r.cwd) : null);
  if (!file) return '';
  const read = readerFor(ACCOUNTS[r.acct]?.provider === 'codex', ACCOUNTS[r.acct]?.provider === 'gemini');
  const items = await read(file, 900 * 1024);
  return Array.from(items.findLast(x => x.r === 'ai')?.t.trim() || '').slice(0, 300).join('');
}
async function closeScheduledRun(r, s, timedOut, manual = false) {
  if (scheduleClosing.has(r.token)) return;
  scheduleClosing.add(r.token);
  try {
    const idleSince = scheduleIdle.get(r.token);
    const reply = await scheduledReply(r, s).catch(() => '');
    if (!manual) {
      const scr = await scheduledScreen(s.t);
      const busy = (s.gemini ? GEM_BUSY : BUSY_RE).test(scr);
      if (scheduledWait(scr) || (!timedOut && (busy || !idleSince || scheduleIdle.get(r.token) !== idleSince))) {
        scheduleIdle.delete(r.token);
        return;
      }
    }
    const state = readSchedules(), current = state.active.find(x => x.token === r.token);
    if (!current || (current.closing && !manual)) return;
    const status = timedOut ? '逾時收掉' : manual ? '已收起' : r.phase === 'sending' && !reply ? '送出失敗' : '已完成';
    const result = reply || (status === '已完成' ? '已收起，沒有 AI 回覆' : status);
    recordScheduleEnd(state, current, status, result);
    current.closing = Date.now();
    writeSchedules(state);
    const key = scheduledKey(r);
    try { await closeTask(s, key, timedOut); }
    catch (e) {
      updateActiveRun(r.token, (live, latest) => {
        delete live.closing;
        recordScheduleEnd(latest, live, '收起失敗', '終端機還開著，稍後再試');
      });
      throw e;
    }
  } finally {
    scheduleClosing.delete(r.token);
  }
}
async function watchScheduledRun(r, t, kids, now) {
  if (scheduleLaunching.has(r.token) || scheduleClosing.has(r.token)) return;
  if (!t) {
    const reply = await scheduledReply(r, null).catch(() => '');
    finishScheduledRun(r, r.phase === 'starting' ? '開啟失敗' : '終端機已結束', reply || (r.phase === 'starting' ? '終端機未啟動或已關閉' : '終端機已結束，沒有 AI 回覆'));
    return;
  }
  const s = await scheduledSession(r, t, kids), scr = await scheduledScreen(t);
  const wait = scheduledWait(scr), busy = s.j?.status === 'busy' || (s.gemini ? GEM_BUSY : BUSY_RE).test(scr);
  if (r.sid !== s.sid || r.file !== s.file) {
    const state = readSchedules(), current = state.active.find(x => x.token === r.token);
    if (!current) return;
    current.sid = s.sid;
    current.file = s.file;
    writeSchedules(state);
  }
  if (wait) { scheduleIdle.delete(r.token); return; }
  if (r.closing && now - r.closing < 10_000) return;
  if (r.closing) {
    await closeTask(s, scheduledKey(r), true);
    return;
  }
  if (now - r.startedAt >= SCHEDULE_TIMEOUT) {
    await closeScheduledRun(r, s, true);
    return;
  }
  if (r.phase === 'starting') {
    if (s.codex && await skipCodexUpdate(t)) return; // 更新提示按掉，下一輪再看好了沒
    const ready = s.ready && (s.codex || s.gemini ? taskPromptReady(ACCOUNTS[r.acct], scr) : /^\s*❯(?:[^\S\n]|$)/m.test(scr));
    if (!ready || busy) return;
    const state = readSchedules(), current = state.active.find(x => x.token === r.token);
    if (!current || current.closing || scheduleClosing.has(r.token)) return;
    // 先記下開始送出。重啟撞到送字途中時，保留對話但不重送首句。
    current.phase = 'sending';
    writeSchedules(state);
    let sent = false;
    try { await paste(t, r.text); sent = true; }
    finally {
      updateActiveRun(r.token, (live, latest) => {
        live.phase = sent ? 'sent' : 'sending';
        recordScheduleEnd(latest, live, sent ? '已送出' : '送出失敗', sent ? '已送出交代，等待結果' : '首句送出失敗');
      });
    }
    return;
  }
  if (busy || !s.ready || queue.get(scheduledKey(r))?.length) { scheduleIdle.delete(r.token); return; }
  const idleSince = scheduleIdle.get(r.token) || now;
  scheduleIdle.set(r.token, idleSince);
  if (now - idleSince >= SCHEDULE_IDLE) await closeScheduledRun(r, s, false);
}
async function watchScheduledRuns() {
  const { active } = readSchedules();
  if (!active.length) return;
  const [panes, kids] = await Promise.all([ownSchedulePanes(), psChildren()]);
  const now = Date.now();
  await Promise.all(active.map(r => watchScheduledRun(r, schedulePane(r, panes), kids, now)
    .catch(e => console.error('排程對話巡查', r.token, e.message))));
}
function touchSchedule(key) {
  const token = String(key || '').split(':schedule-')[1];
  if (token) scheduleIdle.delete(token);
}

async function flushQueues() {
  for (const [key, arr] of queue) {
    if (!arr.length) { queue.delete(key); saveQueue(); continue; }
    if (WAKING.has(key)) continue; // 叫醒中：開好了才送
    const s = TRIAL ? await trialTarget(key) : await findSession(key).catch(() => null);
    // 對話關掉了（或重開機後還睡著）：字留著，接回／叫醒開好再送（以前這裡直接丟掉）
    if (!s?.t) continue;
    if (launching(s.t)) continue; // 開新對話的第一句還沒送完
    await skipCodexUpdate(s.t);
    const scr = await capture(s.t, 14);
    const busyBlocks = s.codex || s.gemini || s.schedule; // Claude 忙的時候也能插話，只要不是停在選單
    if ((busyBlocks && (s.gemini ? GEM_BUSY : BUSY_RE).test(scr)) || (s.schedule ? scheduledWait(scr) : WAIT_RE.test(scr))) continue;
    if (TRIAL && (queue.get(key) !== arr || !arr.length)) continue;
    const m = arr.shift();
    try { await paste(s.t, m.text); qDone(key, m.id, 'sent'); }
    catch (e) { arr.unshift(m); console.error('排隊送出失敗', e.message); } // 沒送進去：放回最前面，下一輪再送
    saveQueue();
  }
}

// ---------- 分出去做 ----------
// 分出去的結果寫回檔案，再排進原對話的訊息隊列。
const SPAWN_DIR = localPath(CFG.delegation?.directory) || path.join(DATA, 'delegated');
async function recentContext(s) {
  try {
    const file = (s.codex || s.gemini) ? s.file : await transcriptPath(s.acct, s.sid, s.j?.cwd);
    if (!file) return '';
    const all = await readerFor(s.codex, s.gemini)(file, 600 * 1024);
    const lines = all.filter(m => m.r === 'me' || m.r === 'ai').slice(-12).map(m => (m.r === 'me' ? (CFG.delegation?.userLabel || '使用者') + '：' : 'AI：') + String(m.t).replace(/\n{3,}/g, '\n\n').slice(0, 700));
    let out = lines.join('\n\n');
    if (out.length > 6000) out = '…' + out.slice(-6000);
    return out;
  } catch { return ''; }
}
async function spawnTask(b, target) {
  const s = TRIAL ? target : await findSession(b.key);
  if (!s?.t) throw new Error('這個對話不在網頁這邊開著，分不出去');
  const task = String(b.task || '').trim();
  if (!task) throw new Error('要寫分出去做什麼');
  const who = String(b.who || defaultAccount() || '');
  if (!canLaunch(ACCOUNTS[who])) throw new Error('這個帳號或 tmux 目前不能啟動');
  const list = await listSessions();
  const me = list.find(x => x.key === b.key);
  const title = me?.title || '原本那個對話';
  const cwd = [s.j?.cwd, me?.cwd, localPath(CFG.delegation?.cwd), defaultWorkspace()?.path].find(usableDir);
  if (!cwd) throw new Error('讀不到工作目錄');
  await fsp.mkdir(SPAWN_DIR, { recursive: true });
  const short = task.replace(/[\/\\:\n*?"<>|\[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24);
  const f = path.join(SPAWN_DIR, `${stamp()} ${crypto.randomBytes(3).toString('hex')} ${short}.md`);
  let ctx = await recentContext(s);
  // 對話剛開、存檔還沒寫好時讀不到 → 改抓終端機畫面最後一段
  if (!ctx) { try { ctx = '（終端機畫面）\n' + (await capture(s.t, 80)).replace(/\s+$/, '').slice(-4000); } catch { } }
  await fsp.writeFile(f, `# 分出去做：${task}

從手機網頁〈${title}〉那個對話分出來的。做完結論會自動送回那個對話。

## 要做的事
${task}

## 原本那個對話最近在聊什麼（背景，照著理解前因後果）
${ctx || '（讀不到，照上面要做的事理解）'}

## 做完怎麼交
做完把結論寫成這個檔（整份覆蓋）：
${f}.結論.md
內容：做了什麼、結果、檔案放哪（寫完整路徑）、還沒定或要${CFG.delegation?.userLabel || '使用者'}決定的，1000 字內；長的另存檔，這裡只寫路徑。
寫好就會自動送回原本那個對話，不用自己傳。之後再改結論，覆蓋同一個檔會再送一次。
如果${CFG.delegation?.userLabel || '使用者'}在這個對話裡跟你討論，他說「寫交接」或「寫結論」時，也照這段把結論寫進同一個檔。
`);
  await fsp.writeFile(f + '.json', JSON.stringify({ parent: b.key, parentTitle: title, task, who, cwd, at: Date.now(), sentAt: 0 }, null, 1));
  const instructions = localPath(CFG.delegation?.instructions);
  const preface = instructions ? `先讀規則 ${instructions}，再讀` : '請讀';
  const prompt = `請用繁體中文。${preface}這張單：${f}，照單子做。背景寫在單子裡。做完請照單子最後一段，把結論寫成 ${f}.結論.md（會自動送回原本的對話）。`;
  if (TRIAL) await recheckTrial(s.t);
  const r = await newTask(who, '', prompt, { cwd, label: '分出去做' });
  return { ...r, ticket: f };
}
async function checkSpawns() {
  let names = [];
  try { names = (await fsp.readdir(SPAWN_DIR)).filter(n => n.endsWith('.md.json')); } catch { return; }
  for (const n of names) {
    const jf = path.join(SPAWN_DIR, n), f = jf.slice(0, -5), out = f + '.結論.md';
    let j, st;
    try { st = await fsp.stat(out); } catch { continue; }
    if (Date.now() - st.mtimeMs < 4000) continue; // 還在寫
    try { j = JSON.parse(await fsp.readFile(jf, 'utf8')); } catch { continue; }
    if (j.sentAt >= st.mtimeMs) continue;
    const ps = TRIAL ? await trialTarget(j.parent) : await findSession(j.parent).catch(() => null);
    if (TRIAL && !ps?.t) continue; // 結論留在原檔，等母對話回到試用版再試
    j.sentAt = st.mtimeMs;
    if (!ps?.t) { j.state = '原本那個對話已經關了，結論留在檔案'; }
    else {
      const txt = (await fsp.readFile(out, 'utf8')).trim();
      const msg = `（你這邊分出去做的〈${j.task.slice(0, 40)}〉做完了，下面是它交回來的結論。看完用一兩句跟${CFG.delegation?.userLabel || '使用者'}講重點，再接著原本的事。）\n\n${txt.slice(0, 3000)}${txt.length > 3000 ? '\n…（太長截斷）' : ''}\n\n全文：${out}`;
      if (TRIAL) await recheckTrial(ps.t);
      qPush(j.parent, msg);
      j.state = '已排進原本那個對話';
      console.log('分出去做 結論送回', j.parent, n);
    }
    await fsp.writeFile(jf, JSON.stringify(j, null, 1));
  }
}

// ---------- 推播：終端機裡的對話做完、或在等你按 ----------
// Mac App 設成「只跳 BridgeCLI」時，App 每 30 秒來報一次（POST /api/push/mute），
// 這段時間不送給「這台 Mac 的瀏覽器」（從本機 127.0.0.1 訂的，或 App 認出來的）。App 沒來報 90 秒就自動恢復。
const MAC_MUTE = { until: 0 };
const macMuted = () => Date.now() < MAC_MUTE.until;
const onThisMac = sub => sub?.local === true || sub?.mac === true;
const pushAll = payload => push.sendToAll(payload, { skip: sub => macMuted() && onThisMac(sub) });
// 供應商 CLI 版本：每天查新版、版本變了自己測一次（cli-versions.mjs）
const { createCliVersions } = await import(pathToFileURL(path.join(DIR, 'cli-versions.mjs')).href);
const CLIVER = createCliVersions({ cfg: CFG, dataDir: DATA, localPath, accounts: () => Object.values(ACCOUNTS).filter(a => available(a) && a.cmd),
  notify: (sig, text) => notifyManager(sig, text), push: p => pushAll(p) });
// ---------- 問題回報（lib/bugreport.mjs）＋電腦效能（lib/perf.mjs） ----------
const BUG = await import(pathToFileURL(path.join(DIR, 'lib', 'bugreport.mjs')).href);
const PERF = await import(pathToFileURL(path.join(DIR, 'lib', 'perf.mjs')).href);
// 對話清單每次算多久（/api/list 本來就有人在拉，記下來給效能面板、看門狗用，不另外多打一次）
const LISTMS = { at: 0, ms: null, ok: true, rows: [] };
function noteListTime(ms, rows) {
  LISTMS.at = Date.now(); LISTMS.ms = Math.round(ms); LISTMS.ok = true;
  LISTMS.rows = rows.filter(x => x[listPid]).map(x => ({ key: x.key, title: x.title, pid: x[listPid], kind: x.kind, acctLabel: x.acctLabel, where: x.where, status: x.status }));
}
const pingUrl = () => `http://127.0.0.1:${PORT}/api/caps`;
// 回報資料夾的環境：存到自己的 dataDir（試用版＝data-trial）。
// 看的狀況：正式版看自己（3100、bridgehost／bridgeweb、bridge.log）；試用模式沒有自己的對話主機，所以也看正式那一套（tmux 只用 ls、伺服器只 GET，都是唯讀）
const bugOpts = () => TRIAL ? { root: DIR, dataDir: DATA, bridgeLog: path.resolve(DIR, '..', 'bridge.log'), liveSessions: path.resolve(DIR, '..', 'data', 'live-sessions.json') } : ({
  root: DIR, dataDir: DATA, port: PORT,
  bridgeLog: path.join(DIR, 'bridge.log'),
  sockets: [HOST, 'bridgeweb'],
  // 不另打 /api/list：最近 90 秒內有人拉過就用那次的時間，沒有才 GET /api/caps 看伺服器有沒有反應
  fetchList: async () => Date.now() - LISTMS.at < 90e3 ? { ok: LISTMS.ok, status: 200, ms: LISTMS.ms ?? 0, from: 'list' } : { ...(await PERF.snapshot({ pingUrl: pingUrl(), disks: [] }).then(s => s.server).catch(() => null) || { ok: false, ms: 0 }), status: 0, from: 'caps' },
});
const bugEnv = () => BUG.makeEnv(bugOpts());
let BUG_LAST = 0;
async function readBodyMax(req, max) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw Object.assign(new Error('太大了（截圖請小於 8MB）'), { code: 413 }); chunks.push(c); }
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}
async function bugReport(req) {
  if (Date.now() - BUG_LAST < 5000) throw Object.assign(new Error('剛剛才送過，等幾秒再送'), { code: 429 });
  const b = await readBodyMax(req, 12 << 20);
  const note = String(b.note || '').trim().slice(0, 2000);
  let png = null;
  if (b.shot) {
    const m = String(b.shot).match(/^(?:data:image\/png;base64,)?([A-Za-z0-9+/=\s]+)$/);
    png = m ? Buffer.from(m[1], 'base64') : null;
    if (!png || png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) throw Object.assign(new Error('截圖格式不對（要 PNG）'), { code: 400 });
  }
  if (!note && !png) throw Object.assign(new Error('打一句話或附一張截圖'), { code: 400 });
  BUG_LAST = Date.now();
  const env = bugEnv();
  const r = await BUG.collect({ note: TRIAL ? `（從試用版送出）${note}` : note, screenshotPng: png, source: b.source === 'mac' ? 'mac' : 'web' }, { env });
  await BUG.deliver(r.dir, r.summary, { env });
  return { ok: true, dir: path.basename(r.dir) };
}
// 效能：打開面板才算，10 秒內重複拿同一份；歷史每 60 秒記一筆（正式、試用都記，測試實例不開計時器）
const PERF_HIST = new PERF.History(path.join(DATA, 'perf-history.jsonl'));
const PERF_DISKS = Array.isArray(CFG.perf?.disks) ? CFG.perf.disks.map(localPath).filter(Boolean) : PERF.DEFAULT_DISKS;
const perfServer = s => s ? { ...s, listMs: Date.now() - LISTMS.at < 5 * 60e3 ? LISTMS.ms : null } : s;
let PERF_CACHE = { at: 0, p: null }, PERF_ALERTS = { at: 0, list: [] };
async function perfData() {
  if (PERF_CACHE.p && Date.now() - PERF_CACHE.at < 10e3) return PERF_CACHE.p;
  PERF_CACHE = { at: Date.now(), p: (async () => {
    let rows = LISTMS.rows;
    if (Date.now() - LISTMS.at > 30e3) { const t0 = performance.now(); const l = await listShared(); noteListTime(performance.now() - t0, l); rows = LISTMS.rows; }
    const snap = await PERF.snapshot({ sessions: rows, disks: PERF_DISKS, pingUrl: pingUrl() });
    snap.server = perfServer(snap.server);
    snap.self = { rssMB: Math.round(process.memoryUsage().rss / 1048576), pid: process.pid };
    const alerts = PERF.alerts(snap);
    PERF_ALERTS = { at: Date.now(), list: alerts };
    PERF_HIST.maybeAppend(snap);
    return { at: Date.now(), snapshot: snap, alerts, history: PERF_HIST.recent(24) };
  })().catch(e => { PERF_CACHE = { at: 0, p: null }; throw e; }) };
  return PERF_CACHE.p;
}
const SYSNOW = process.env.BRIDGE_TEST === '1' ? { get: () => null } : (await import(pathToFileURL(path.join(DIR, 'lib', 'sysnow.mjs')).href)).startSysNow({ perf: PERF, disks: PERF_DISKS }); // 電腦現在的數字
async function perfTick() { // 背景：不算每個對話（不跑 ps），只看記憶體、硬碟、伺服器
  const snap = await PERF.snapshot({ disks: PERF_DISKS, pingUrl: pingUrl() });
  snap.server = perfServer(snap.server);
  PERF_ALERTS = { at: Date.now(), list: PERF.alerts(snap) };
  return snap;
}
const appOnly = req => directLocal(req) && req.headers['x-bridgecli-app'] === '1';
const lastState = new Map();
let watchReady = false;
async function watch() {
  try {
    // 記活對話（重開機後接回）。第一輪馬上記，之後每幾輪記一次
    const scan = !liveBooted || liveTick++ % RESTORE.scanEvery === 0;
    const all = push || scan ? await listSessions() : [];
    if (scan) await recordLive(all).catch(e => console.error('記活對話', e.message));

    const list = push ? all.filter(x => x.canType) : [];
    if (list.length) noteEvents(list);
    for (const x of list) {
      const prev = lastState.get(x.key);
      lastState.set(x.key, x.status);
      if (prev === x.status || ((!watchReady || !prev) && !(x.scheduled && x.status === 'wait'))) continue;
      let body = null;
      if (x.status === 'wait') body = '在等你決定（要不要允許）';
      else if (prev === 'busy' && (x.status === 'idle' || x.status === 'ask')) body = (x.status === 'ask' ? '在問你：' : '做完了：') + (x.last || '').slice(0, 60);
      if (body) {
        const who = x.kind === 'codex' ? 'Codex' : x.kind === 'gemini' ? 'Gemini' : x.acctLabel;
        pushAll({ title: `${who}｜${x.title}`.slice(0, 60), body, key: x.key, url: '/#' + encodeURIComponent(x.key) })
          .then(r => console.log('推播', x.key, x.status, r.map(y => y.status).join(','))).catch(e => console.error('推播失敗', e.message));
      }
    }
    for (const key of lastState.keys()) {
      if (key.includes(':schedule-') && !list.some(x => x.key === key)) lastState.delete(key);
    }
    watchReady = true;
    await checkSpawns().catch(e => console.error('分出去做', e.message));
    await checkTickets().catch(e => console.error('交接單', e.message));
    if (TRIAL) {
      const verified = new Map();
      for (const [key, w] of WAKING) {
        const p = pending.get(w.name);
        if (p?.state !== '好了' || !p.key || p.key === key) continue;
        const dest = await trialTarget(p.key);
        if (dest?.t?.sess === w.name) verified.set(w, p.key);
      }
      checkWaking(verified);
    } else checkWaking();
    await flushQueues();
  } catch (e) { console.error('watch', e.message); }
  await watchScheduledRuns().catch(e => console.error('排程巡查', e.message));
  setTimeout(watch, 5000);
}

// 指令清單：官方內建（寫死、白話）＋自己做的（讀 ~/.claude/commands、skills），60 秒快取
const OFFICIAL_CMDS = {
  claude: 'compact 整理成摘要，釋放記憶|clear 清空重來（舊對話留著）|context 看記憶用了多少|usage 看額度用量|model 換模型|effort 調思考深度|plan 先出計畫、不動手|rename 幫對話改名|btw 插話問一句，不打斷它|recap 用一句話回顧這段|copy 複製上一則回覆|export 把對話存成檔案|resume 接回舊對話|rewind 倒回前面某一步|goal 設一個做完才停的目標|tasks 看背景在跑的工作|status 看版本、帳號、模型|skills 列出可用技能|memory 編輯規則和記憶檔|permissions 看或改權限規則|mcp 管理外接工具|hooks 看自動檢查設定|help 看全部指令',
  codex: 'model 換模型|permissions 改權限|compact 整理成摘要，釋放記憶|new 開新對話|resume 接回舊對話|fork 從這裡分岔一個新對話|review 請它審程式改動|status 看帳號和額度|init 幫資料夾寫說明檔|mcp 管理外接工具|skills 列出可用技能',
  gemini: 'help 看全部指令|clear 清空重來|compact 整理成摘要|model 換模型|resume 接回舊對話|copy 複製上一則|mcp 管理外接工具|settings 設定|theme 換主題',
};
for (const k of Object.keys(OFFICIAL_CMDS)) OFFICIAL_CMDS[k] = OFFICIAL_CMDS[k].split('|').map(x => { const i = x.indexOf(' '); return { name: x.slice(0, i), desc: x.slice(i + 1) }; });
function cmdFront(txt) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(txt);
  const fm = {};
  if (m) {
    const lines = m[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const k = /^([\w-]+):\s*(.*)$/.exec(lines[i]); if (!k) continue;
      let v = k[2].trim();
      if (/^[>|][+-]?$/.test(v) || v === '') { // 多行寫法（> 或 |）：收後面縮排的行
        const buf = []; while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) buf.push(lines[++i].trim());
        v = buf.join(' ');
      }
      fm[k[1]] = v.replace(/^["']|["']$/g, '');
    }
  }
  return { fm, rest: m ? txt.slice(m[0].length) : txt };
}
const myCmdCache = new Map();
async function myCmds(acct) {
  const cfg = ACCTS[acct]?.cfg;
  if (!cfg) return [];
  const cached = myCmdCache.get(cfg);
  if (cached && Date.now() - cached.at < 60e3) return cached.list;
  const out = new Map();
  const cut = s => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > 40 ? s.slice(0, 40) + '…' : s; };
  const cdir = path.join(cfg, 'commands');
  try {
    for (const f of await fsp.readdir(cdir)) {
      if (!f.endsWith('.md') || f.includes('.bak')) continue;
      try {
        const { fm, rest } = cmdFront(await fsp.readFile(path.join(cdir, f), 'utf8'));
        const first = rest.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#')) || '';
        out.set(f.slice(0, -3), cut(fm.description || first));
      } catch {}
    }
  } catch {}
  const sdir = path.join(cfg, 'skills');
  try {
    for (const d of await fsp.readdir(sdir)) {
      try {
        const { fm } = cmdFront(await fsp.readFile(path.join(sdir, d, 'SKILL.md'), 'utf8'));
        if (String(fm['user-invocable'] || '').toLowerCase() === 'false') continue;
        const name = fm.name || d;
        if (out.has(name)) continue;
        out.set(name, cut(fm.description));
      } catch {}
    }
  } catch {}
  const list = [...out].map(([name, desc]) => ({ name, desc })).sort((a, b) => a.name.localeCompare(b.name));
  myCmdCache.set(cfg, { at: Date.now(), list });
  return list;
}

// Integrations are opt-in. Their commands come from the local configuration.
function integrationArgv(template, values = {}) {
  if (!Array.isArray(template) || !template.length) return null;
  const argv = template.map(arg => Object.hasOwn(values, arg) ? values[arg] : arg.startsWith('~/') ? localPath(arg) : arg);
  const command = executable(argv[0]);
  return command ? [command, ...argv.slice(1)] : null;
}
const TICKETS = CFG.handoff.tickets;
// 沒寫 launchArgv＝內建做法：伺服器自己開對話、自己把結論傳回主視窗（別人電腦用這個）
const TICKET_BUILTIN = !!TICKETS && !TICKETS.launchArgv;
if (TICKET_BUILTIN && TICKETS.format === 'markdown-sidecar' && localPath(TICKETS.directory)) { try { fs.mkdirSync(localPath(TICKETS.directory), { recursive: true }); } catch { } }
const ticketDir = () => TICKETS?.format === 'markdown-sidecar' && usableDir(localPath(TICKETS.directory)) ? localPath(TICKETS.directory) : null;
function ticketAccounts() {
  if (!ticketDir()) return [];
  const main = mainSetId(); // 交接單是主視窗交給別人接：選了主帳號，它就不在接單名單裡
  return (TICKETS.accounts || Object.keys(ACCOUNTS)).filter(id => id !== main &&
    canLaunch(ACCOUNTS[id]) && (TICKET_BUILTIN || integrationArgv(TICKETS.launchArgv, { '{command}': ACCOUNTS[id].cmd })));
}
function desktopReturnFor(a) {
  if (!available(a)) return null;
  const list = Array.isArray(CFG.handoff.toDesktop) ? CFG.handoff.toDesktop : [CFG.handoff.toDesktop];
  return list.find(entry => entry?.provider === a.provider &&
    (entry.mode === 'prompt' ? a.cmd && entry.prompt && (entry.requires || []).every(file => accessible(localPath(file)))
      : integrationArgv(entry.argv, { '{command}': a.cmd }) && (entry.requires || []).every(file => accessible(localPath(file))))) || null;
}
function ticketPrompt(file) {
  const out = file + (TICKETS.resultSuffix || '.result.md');
  const user = CFG.delegation?.userLabel || '使用者';
  return `請用${CFG.delegation?.language || '使用者用的語言'}回答。先讀這張交接單：${file} ，這是${user}從主視窗交過來的工作。讀完用三句話講你懂的重點，再照單子做；要討論的就等${user}說話。
${user}說「寫交接」「寫結論」或 write handoff 時（或單子上的事自己做完了），把結論（定了什麼、${user}的原話、還沒定的、改了哪些檔、下一步，1000 字內，長的另存檔只寫路徑）整份寫進 ${out} 。寫好 BridgeCLI 會自動傳回主視窗，不用自己傳；之後再改結論，覆蓋同一個檔會再傳一次。`;
}
// 內建交接單：結論檔寫好（4 秒沒再動）就跑 bridgecli-handoff send 傳回主視窗；同一版只送一次
const ticketSending = new Set();
async function checkTickets() {
  const dir = TICKET_BUILTIN && ticketDir();
  if (!dir) return;
  const rs = TICKETS.resultSuffix || '.result.md';
  let names = [];
  try { names = (await fsp.readdir(dir)).filter(n => n.endsWith('.md' + rs)); } catch { return; }
  for (const n of names) {
    const out = path.join(dir, n), file = out.slice(0, -rs.length), mark = file + '.sent';
    if (ticketSending.has(file)) continue;
    let st, sent = 0;
    try { st = await fsp.stat(out); } catch { continue; }
    // 空檔（還沒寫字）、剛動過（還在寫）、沒有單子資料的都先不送
    if (!st.size || Date.now() - st.mtimeMs < 4000 || !accessible(file + '.json')) continue;
    try { sent = Number(await fsp.readFile(mark, 'utf8')) || 0; } catch { }
    if (sent >= st.mtimeMs) continue;
    await fsp.writeFile(mark, String(st.mtimeMs));
    ticketSending.add(file);
    const env = { ...process.env, BRIDGECLI_HANDOFF_DIR: dir, BRIDGECLI_HANDOFF_RESULT_SUFFIX: rs, BRIDGECLI_HANDOFF_STATE_SUFFIX: TICKETS.stateSuffix || '.state' };
    execFile(path.join(DIR, 'bin', 'bridgecli-handoff'), ['send', file], { env, timeout: 6 * 60e3 }, (e, so, se) => {
      ticketSending.delete(file);
      console.log('交接單 結論送回', path.basename(file), (so || se || e?.message || '').trim().slice(-160));
    });
  }
}
// 桌面 App 裡開著這個對話的那支程式（--resume=<對話代號>）停掉；之後在桌面點那個對話會自己接著原本內容重開
async function stopDesktopCopy(sid) {
  if (!sessionId.test(sid || '')) return 0;
  let out = '';
  try { ({ stdout: out } = await run('ps', ['-axo', 'pid=,command='], { maxBuffer: 16 << 20 })); } catch { return 0; }
  const pids = out.split('\n').map(l => l.trim().match(/^(\d+)\s+(.*)$/)).filter(m => m &&
    /^\/\S.*\/Application Support\/Claude\/claude-code\/[^/ ]+\/[^/ ]+\/claude\.app\/Contents\/MacOS\/claude --/.test(m[2]) && m[2].split(' ').some(w => w === '--resume=' + sid || w === '--session-id=' + sid))
    .map(m => +m[1]);
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch { } }
  for (let i = 0; i < 30 && pids.some(alive); i++) await sleep(100);
  for (const pid of pids) if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { } }
  if (pids.length) console.log('接過來前停掉桌面那份', sid, pids.join(','));
  return pids.length;
  function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
}
function fromDesktopFor(a) {
  if (!canLaunch(a)) return null;
  const entry = CFG.handoff.fromDesktop[a.provider] ||
    (a.provider === 'codex' ? CFG.handoff.desktopToCodex : null);
  if (a.provider === 'claude') return entry ? { resume: true } : null;
  return integrationArgv(entry?.argv, { '{command}': a.cmd }) ? entry : null;
}
// ---------- 語音輸入：手機錄音 → 電腦上的模型轉字 ----------
// 模型常駐一支程式，閒置太久自己關掉省記憶體
// 語音輸入可以在網頁選手機內建或電腦模型；模型放在外接碟、碟沒接時要講清楚是外接碟的事
function sttModelDir() {
  if (CFG.stt?.modelDir) return localPath(CFG.stt.modelDir);
  if (/paraformer/i.test(String(CFG.stt?.model || ''))) return process.env.MODELSCOPE_CACHE || path.join(HOME, '.cache', 'modelscope');
  return process.env.HF_HOME || path.join(HOME, '.cache', 'huggingface');
}
// 放在外接碟上（/Volumes/ 底下，或連結指到碟上）卻讀不到 → 碟沒接
function offDrive(p) {
  if (/^\/Volumes\//.test(p)) return true;
  try { return fs.lstatSync(p).isSymbolicLink() && /^\/Volumes\//.test(fs.readlinkSync(p)); } catch { return false; }
}
function sttState() {
  if (!CFG.stt?.python) return { setup: false, ready: false, why: '' };
  const py = localPath(CFG.stt.python);
  if (!accessible(py)) return { setup: true, ready: false, why: offDrive(py) ? 'drive' : 'python' };
  const dir = sttModelDir();
  let linked = false; try { linked = fs.lstatSync(dir).isSymbolicLink(); } catch { }
  if ((linked || CFG.stt.modelDir) && !usableDir(dir)) return { setup: true, ready: false, why: offDrive(dir) || linked ? 'drive' : 'model' };
  return { setup: true, ready: true, why: '' };
}
const STT_WHY = { drive: '語音模型放在外接碟，外接碟沒接', python: '電腦上的語音程式找不到', model: '電腦上的語音模型找不到' };
function sttPython() { return sttState().ready ? localPath(CFG.stt.python) : ''; }
let sttProc = null, sttIdle = 0, sttSeq = 0;
const sttWait = new Map();
function sttWorker() {
  if (sttProc) return sttProc;
  const p = spawn(sttPython(), [path.join(DIR, 'stt', /whisper/i.test(String(CFG.stt.model)) ? 'worker_whisper.py' : /paraformer/i.test(String(CFG.stt.model)) ? 'worker_paraformer.py' : 'worker.py'), String(CFG.stt.model), String(CFG.stt.language)], { stdio: ['pipe', 'pipe', 'ignore'] });
  p.ready = new Promise((ok, bad) => { p.onReady = ok; p.onFail = bad; });
  p.ready.catch(() => {}); // 預熱時沒人等結果，模型開不起來也不能把整個伺服器拖倒
  let buf = '';
  p.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.ready) { p.onReady(); continue; }
      const w = sttWait.get(m.id); if (!w) continue;
      sttWait.delete(m.id); m.error ? w.bad(new Error(m.error)) : w.ok(m.text || '');
    }
  });
  p.on('exit', () => {
    if (sttProc === p) sttProc = null;
    p.onFail(new Error('語音模型沒開起來'));
    for (const [id, w] of sttWait) { sttWait.delete(id); w.bad(new Error('語音模型中途停了')); }
  });
  p.on('error', () => {});
  sttProc = p;
  return p;
}
async function sttRun(file) {
  clearTimeout(sttIdle);
  const p = sttWorker();
  // 模型載入最多等 2 分鐘（外接碟上的模型第一次約 33 秒），卡住就關掉重來，不讓手機一直轉圈
  let readyTimer;
  await Promise.race([p.ready, new Promise((_, bad) => { readyTimer = setTimeout(() => { p.kill(); bad(new Error('語音模型載入太久')); }, (Number(CFG.stt.readySeconds) || 120) * 1000); })])
    .finally(() => clearTimeout(readyTimer));
  const id = String(++sttSeq);
  const text = await new Promise((ok, bad) => {
    sttWait.set(id, { ok, bad });
    p.stdin.write(JSON.stringify({ id, path: file }) + '\n');
    setTimeout(() => { if (sttWait.delete(id)) bad(new Error('辨識太久')); }, 180000);
  });
  sttIdle = setTimeout(() => { if (!sttWait.size) sttProc?.kill(); }, (Number(CFG.stt.idleMinutes) || 10) * 60000);
  return text;
}
function capabilities() {
  const ticketIds = ticketAccounts();
  return {
    appName: APP_NAME,
    accounts: Object.values(ACCOUNTS).filter(available).map(a => ({
      id: a.id, label: a.label, provider: a.provider, canLaunch: canLaunch(a),
      toDesktop: !!desktopReturnFor(a), fromDesktop: !!fromDesktopFor(a),
    })),
    defaultAccountId: defaultAccount() || null,
    mainAccountId: defaultAccount() || null, mainSet: !!mainSetId(), baseAccountId: defaultClaude() || null, // 主帳號（設定頁）：mainSet＝有特別選過；baseAccountId＝沒選時的預設
    trial: TRIAL,
    bugreport: true, perf: true, // 回報問題、電腦效能
    defaultWorkspaceId: defaultWorkspace()?.id || null,
    workspaces: workspaces().map(({ id, label }) => ({ id, label })),
    scheduleModes: SCHEDULE_MODES,
    artifacts: true,
    stt: !!sttPython(),
    sttInfo: sttState(),
    usage: usageSources().length > 0,
    usageDetail: true, // 用量明細（點用量圓環 → 明細）
    tickets: ticketDir() ? { accountIds: ticketIds, defaultAccountId: ticketIds.includes(TICKETS.defaultAccountId)
      ? TICKETS.defaultAccountId : ticketIds[0] || null, help: TICKETS.help || (TICKET_BUILTIN ? '聊完說「寫交接」，結論會自動傳回主視窗。' : '') } : null,
    push: !!push,
    pushTest: !!push && CFG.push.testMode === 'broadcast',
    quickModelChoices: !!CFG.ui.quickModelChoices,
    role: !!CFG.role?.repository,
    star: /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(CFG.updates?.repository || '') ? CFG.updates.repository : null, // 開好第一個對話後，網頁邀請一次按星星
    setup: { wizard: setupCfg().wizard !== false, done: !!setupDone() },
  };
}
// ---------- 第一次打開的引導設定----------
// GET /api/setup：一項一項回狀態和白話原因；POST /api/setup/tailscale：使用者按確認後才接 tailscale serve；POST /api/setup/done：記完成或跳過
// 設定檔 setup.wizard=false 可整個關掉；setup.tailscale 可指定 tailscale 指令位置
const SETUP_F = path.join(DATA, 'setup.json');
const setupCfg = () => ({ wizard: true, tailscale: null, ...(CFG.setup || {}) });
const setupDone = () => readJSON(SETUP_F, null)?.done ? readJSON(SETUP_F) : null;
function setupMark(how) { const v = { done: new Date().toISOString(), how }; writeJSONAtomic(SETUP_F, v, { indent: 1 }); return v; }
const TS_APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
function tailscaleBin() {
  const c = setupCfg().tailscale;
  if (c) return executable(c);
  return executable('tailscale') || (process.platform === 'darwin' && accessible(TS_APP, fs.constants.X_OK) ? TS_APP : null);
}
// 跑 tailscale：失敗也拿得到輸出（例如沒登入時有的版本會回非 0）
async function tsRun(bin, args, timeout = 6000) {
  try { const { stdout, stderr } = await run(bin, args, { timeout, maxBuffer: 4e6 }); return { ok: true, out: stdout, err: stderr }; }
  catch (e) { return { ok: false, out: e.stdout || '', err: String(e.stderr || e.message || ''), timedOut: !!e.killed }; }
}
const tsJSON = text => { try { return JSON.parse(text); } catch { return null; } };
// serve 設定裡有沒有一條指到本伺服器的連接埠；有就回手機要開的網址
function servedUrl(serve) {
  for (const [hostport, web] of Object.entries(serve?.Web || {})) {
    for (const h of Object.values(web?.Handlers || {})) {
      const m = String(h?.Proxy || '').match(/^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost):(\d+)\/?$/i);
      if (m && Number(m[1]) === PORT) return 'https://' + hostport.replace(/:443$/, '');
    }
  }
  return null;
}
async function tailscaleState() {
  const bin = tailscaleBin();
  if (!bin) return { installed: false, loggedIn: false, served: false, url: null };
  const st = await tsRun(bin, ['status', '--json']);
  const j = tsJSON(st.out);
  if (!j) return { installed: true, running: false, loggedIn: false, served: false, url: null, detail: (st.err || '').trim().slice(0, 200) };
  const loggedIn = j.BackendState === 'Running';
  const self = j.Self || {};
  const login = j.User?.[self.UserID]?.LoginName || '';
  const host = String(self.DNSName || '').replace(/\.$/, '');
  let serve = null, url = null;
  if (loggedIn) { serve = tsJSON((await tsRun(bin, ['serve', 'status', '--json'])).out) || {}; url = servedUrl(serve); }
  return { installed: true, running: true, loggedIn, state: j.BackendState || '', host, login, served: !!url, url, serve };
}
async function setupReport() {
  const items = [];
  const add = (group, id, ok, title, msg, extra = {}) => items.push({ group, id, ok: ok === true, level: ok === true ? 'ok' : ok === 'warn' ? 'warn' : 'todo', title, msg, ...extra });
  // 1 電腦環境
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  add('computer', 'node', nodeMajor >= 20 ? true : nodeMajor >= 18 ? 'warn' : false, 'Node 版本 ' + process.versions.node,
    nodeMajor >= 20 ? '版本夠新。' : nodeMajor >= 18 ? '能跑，但建議更新到 20 以上，少踩怪問題。' : '版本太舊，請到 nodejs.org 裝 20 以上的版本。', { link: nodeMajor >= 20 ? null : 'https://nodejs.org/' });
  let tmuxVer = '';
  if (TMUX) { try { tmuxVer = (await run(TMUX, ['-V'], { timeout: 3000 })).stdout.trim(); } catch { } }
  add('computer', 'tmux', !!TMUX, 'tmux' + (tmuxVer ? '（' + tmuxVer.replace(/^tmux\s*/, '') + '）' : ''),
    TMUX ? '有裝。手機開的對話靠它在電腦上跑。' : '沒裝。手機開不了新對話。Mac 在終端機打 brew install tmux 就能裝。', { cmd: TMUX ? null : 'brew install tmux' });
  // 2 AI 帳號
  const clis = Object.values(ACCOUNTS).filter(a => a.enabled !== false).map(a => {
    const loggedIn = a.provider === 'claude' ? jsonHas(a.loginFile, 'oauthAccount') : otherLoggedIn(a);
    return { id: a.id, label: a.label, kind: a.provider, command: a.command, installed: !!a.cmd, loggedIn: !!a.cmd && loggedIn };
  });
  for (const c of clis) {
    const name = c.kind === 'claude' ? 'Claude' : c.kind === 'codex' ? 'Codex' : 'Gemini（agy）';
    add('ai', 'cli:' + c.id, c.installed && c.loggedIn ? true : c.installed ? false : 'warn', c.label + (c.label === name ? '' : '（' + name + '）'),
      !c.installed ? `沒裝「${c.command}」。不用這家可以不管；要用就先裝好再按重新檢查。`
        : !c.loggedIn ? '有裝，還沒登入。按「去登入」照畫面做，或在終端機打 ' + path.basename(String(c.command)) + ' 登入一次。'
          : '有裝、已登入。', { cli: c, login: c.installed && !c.loggedIn });
  }
  const anyAI = clis.some(c => c.installed && c.loggedIn);
  // 只有一個帳號時上面那項就講清楚了，不重複講
  if (!anyAI && clis.length !== 1) add('ai', 'anyai', false, '至少要一個 AI 能用', clis.some(c => c.installed) ? '有裝但都還沒登入，至少登入一個。' : '一個 AI 指令都沒找到，先裝 Claude Code（claude）。', { link: clis.some(c => c.installed) ? null : 'https://docs.claude.com/en/docs/claude-code/setup' });
  // 3 工作資料夾
  const ws = workspaces(), bad = WORKSPACES.filter(w => !usableDir(w.path));
  add('folder', 'workspace', ws.length ? (bad.length ? 'warn' : true) : false, '工作資料夾',
    ws.length ? `讀得到 ${ws.length} 個：${ws.slice(0, 3).map(w => w.label).join('、')}${ws.length > 3 ? ' 等' : ''}。` + (bad.length ? `另外 ${bad.map(w => w.label).join('、')} 讀不到。` : '')
      : '設定檔裡的工作資料夾都讀不到。請在 config.json 的 workspaces 填一個存在的資料夾。', { folders: ws.map(w => ({ label: w.label, path: w.path })), missing: bad.map(w => ({ label: w.label, path: w.path })) });
  // 4 手機連線（Tailscale）
  const ts = await tailscaleState();
  add('phone', 'ts:installed', ts.installed, 'Tailscale 有裝',
    ts.installed ? '有裝。' : '沒裝。手機要從外面連回這台電腦要靠它：電腦和手機都裝 Tailscale App，用同一個帳號登入。', { link: ts.installed ? null : 'https://tailscale.com/download' });
  if (ts.installed) add('phone', 'ts:login', ts.loggedIn, 'Tailscale 登入',
    ts.loggedIn ? '已登入' + (ts.login ? '（' + ts.login + '）' : '') + '。'
      : ts.running === false ? 'Tailscale 沒開。打開 Tailscale App，登入後按重新檢查。' : '還沒登入。點選單列的 Tailscale 圖示登入，登好按重新檢查。');
  if (ts.loggedIn) add('phone', 'ts:serve', ts.served, '手機網址',
    ts.served ? '接好了：手機開 ' + ts.url : '還沒把這個伺服器接上 Tailscale。按「幫我接上」就會設好（只在這台電腦按得了）。', { action: ts.served ? null : 'tailscale' });
  // 5 安全和通知
  const logins = [...allowedLogins];
  add('safety', 'password', PW ? true : logins.length ? true : false, '手機登入方式',
    PW ? '有設密碼，手機第一次打開輸入一次就好。'
      : logins.length ? `沒設密碼，用 Tailscale 帳號認人（${logins.slice(0, 2).join('、')}${logins.length > 2 ? ' 等' : ''}）。`
        : '沒設密碼，也沒有允許的 Tailscale 帳號，手機打開會被擋。請在 config.json 的 auth 設 passwordFile，或把你的 Tailscale 帳號加進 tailscaleAllowedLogins。',
    { hint: !PW && !logins.length && ts.login ? ts.login : null });
  add('safety', 'push', push ? true : 'warn', '手機通知',
    push ? '可以用。手機要用 https 網址打開、加到主畫面，再按清單上的鈴鐺。'
      : CFG.push.enabled === false ? '設定檔把通知關了（push.enabled=false）。不影響其他功能。' : '通知模組沒載入，收不到做完的通知。不影響其他功能。');
  const core = ['node', 'tmux', 'workspace', 'password'].every(id => items.find(i => i.id === id)?.level !== 'todo') && anyAI && ts.served;
  return { items, core, anyAI, tailscale: { installed: ts.installed, loggedIn: ts.loggedIn, served: ts.served, url: ts.url, host: ts.host || null, login: ts.login || null }, phoneUrl: ts.url || null, port: PORT };
}
async function setupStatus() {
  const r = await setupReport(), cfg = setupCfg();
  let done = setupDone();
  // 偵測到已經設好（例如本來就在用的電腦）：直接當完成，不跳引導
  if (!done && cfg.wizard !== false && r.core) done = setupMark('auto');
  return { wizard: cfg.wizard !== false, done, show: cfg.wizard !== false && !done, ...r };
}
// 接 tailscale serve：只在這台電腦直接按（directLocal）、body 要 confirm:true
async function setupTailscale() {
  const bin = tailscaleBin();
  if (!bin) return { ok: false, need: 'install', msg: '這台電腦沒裝 Tailscale。到 tailscale.com/download 下載裝好、登入，再按一次。', link: 'https://tailscale.com/download' };
  const ts = await tailscaleState();
  if (!ts.running) return { ok: false, need: 'open', msg: 'Tailscale 沒開。打開 Tailscale App 再按一次。' };
  if (!ts.loggedIn) return { ok: false, need: 'login', msg: 'Tailscale 還沒登入。點選單列的 Tailscale 圖示登入（手機也用同一個帳號），再按一次。' };
  if (ts.served) return { ok: true, already: true, url: ts.url, msg: '本來就接好了。' };
  // 443 被別的程式用了就換 8443、10000，不蓋掉別人的設定
  const used = new Set([...Object.keys(ts.serve?.TCP || {}), ...Object.keys(ts.serve?.Web || {}).map(k => k.split(':').pop())]);
  const httpsPort = [443, 8443, 10000].find(p => !used.has(String(p)));
  if (!httpsPort) return { ok: false, need: 'port', msg: 'Tailscale 的 443、8443、10000 都被別的程式用了，請手動在終端機設定。' };
  const r = await tsRun(bin, ['serve', '--bg', `--https=${httpsPort}`, `http://localhost:${PORT}`], 20000);
  const text = (r.out + '\n' + r.err).trim();
  const after = await tailscaleState();
  if (after.served) return { ok: true, url: after.url, msg: '接好了。' };
  const link = text.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0] || null;
  if (link) return { ok: false, need: 'enable', link, msg: '你的 Tailscale 還沒打開 HTTPS 功能。點下面的連結按「Enable」，回來再按一次。' };
  return { ok: false, need: 'error', msg: 'Tailscale 沒接成功：' + (text.split('\n').pop() || '沒有回應').slice(0, 200) };
}
const escapeHTML = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/manifest.json') {
      const manifest = JSON.parse(await fsp.readFile(path.join(DIR, 'public', 'manifest.json'), 'utf8'));
      res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ...manifest, name: APP_NAME, short_name: APP_NAME }));
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      const html = await fsp.readFile(path.join(DIR, 'public', 'index.html'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(html.replaceAll('__BRIDGE_APP_NAME__', () => escapeHTML(APP_NAME)));
    }
    const i18n = u.pathname.match(/^\/i18n\/(en|translate)\.js$/); // 英文介面的對照表和換字程式
    if (i18n) { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }); return pipeSafe(fs.createReadStream(path.join(DIR, 'public', 'i18n', i18n[1] + '.js')), res); }
    const ic = u.pathname.match(/^\/icons\/(icon-(?:32|180|192|512)\.png)$/);
    if (ic) { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }); return pipeSafe(fs.createReadStream(path.join(DIR, 'public', 'icons', ic[1])), res); }
    if (u.pathname === '/apple-touch-icon.png' || u.pathname === '/apple-touch-icon-precomposed.png') { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }); return pipeSafe(fs.createReadStream(path.join(DIR, 'public', 'icons', 'icon-180.png')), res); }
    if (u.pathname === '/sw.js' && push) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
      return pipeSafe(fs.createReadStream(SW), res);
    }
    if (u.pathname === '/api/login' && req.method === 'POST') {
      const b = await body(req);
      if (!PW) return send(res, 403, { error: '密碼登入未啟用' });
      const ok = typeof b.pw === 'string' && sameSecret(b.pw, PW);
      if (!ok) { await sleep(800); return send(res, 401, { error: '密碼不對' }); }
      return send(res, 200, { ok: true }, { 'set-cookie': `bt=${TOKEN}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${90 * 86400}` });
    }
    if (!u.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    if (!authed(req)) return send(res, 401, { error: PW ? '要密碼' : '只開放本機或已授權連線', passwordLogin: !!PW });
    if (u.pathname === '/api/clientlog' && req.method === 'POST') {
      // 手機端的錯誤和語音事件記在電腦上，當掉時查得到
      let b; try { b = await body(req); } catch { return send(res, 400, { error: 'bad' }); }
      const lines = (Array.isArray(b?.events) ? b.events : []).slice(0, 50).map(ev => JSON.stringify({ t: new Date().toISOString(), ua: String(req.headers['user-agent'] || '').slice(0, 120), ...(typeof ev === 'object' && ev ? ev : { msg: String(ev) }) }).slice(0, 2000));
      const f = path.join(DATA, 'client.log');
      try { if (fs.existsSync(f) && fs.statSync(f).size > 2e6) fs.renameSync(f, f + '.1'); } catch { }
      if (lines.length) fs.appendFileSync(f, lines.join('\n') + '\n');
      for (const ev of (Array.isArray(b?.events) ? b.events : []).slice(0, 50))
        // Safari 收別的網域程式出錯只給「Script error.」、沒位置，查不到也修不了 → 照樣記進 client.log，不叫管理視窗
        // ResizeObserver loop 是瀏覽器無害警告（版面量完又改大小），只記不叫
        if (ev && ev.k === 'error' && !/^ResizeObserver loop/.test(String(ev.msg || '')) && !(/^Script error\.?$/.test(String(ev.msg || '')) && !String(ev.src || '').replace(/[:0\s]/g, ''))) notifyManager('client:' + String(ev.msg).slice(0, 80) + ev.src, `網頁出錯：${String(ev.msg).slice(0, 300)}（位置 ${ev.src || '?'}）。裝置：${/iPhone|iPad|Android/.exec(req.headers['user-agent'] || '')?.[0] || '電腦'}。完整紀錄在交接程式的 data/client.log。請找交接程式的工程師修。`);
      return send(res, 200, { ok: true });
    }
    if (u.pathname.startsWith('/api/view/') && (req.method === 'GET' || req.method === 'HEAD')) return serveArtifactView(req, res, u);
    if (req.method === 'POST' && !['/api/upload', '/api/stt'].includes(u.pathname) && !(req.headers['content-type'] || '').includes('application/json')) return send(res, 415, { error: 'json only' });

    if (u.pathname === '/api/caps') return send(res, 200, capabilities());
    if (u.pathname === '/api/bugreport' && req.method === 'POST') { // 回報問題：一句話＋可選截圖，收一包狀況存 data/bug-reports，寫進 inbox.jsonl
      try { return send(res, 200, await bugReport(req)); } catch (e) { return send(res, e.code || 500, { error: e instanceof SyntaxError ? '資料讀不懂' : String(e.message || e) }, e.code === 413 ? { connection: 'close' } : {}); } // 太大的沒讀完：回完就關這條連線，不讓下一個要求接著用
    }
    if (u.pathname === '/api/sys' && req.method === 'GET') return send(res, 200, { sys: SYSNOW.get() });
    if (u.pathname === '/api/perf' && req.method === 'GET') return send(res, 200, await perfData()); // 電腦效能面板
    if (u.pathname === '/api/cliver') return send(res, 200, req.method === 'POST' ? await CLIVER.handle(await body(req)) : CLIVER.state());
    if (u.pathname === '/api/setup' && req.method === 'GET') return send(res, 200, await setupStatus());
    if (u.pathname === '/api/setup/done' && req.method === 'POST') { const b = await body(req); return send(res, 200, { done: setupMark(b.skip ? 'skip' : 'finish') }); }
    if (u.pathname === '/api/setup/tailscale' && req.method === 'POST') {
      // 會改這台電腦的 Tailscale 設定：只准在電腦上直接按，手機或轉發進來的一律擋
      if (!directLocal(req)) return send(res, 403, { ok: false, msg: '這一步只能在電腦上按（會改這台電腦的 Tailscale 設定）。' });
      const b = await body(req);
      if (b.confirm !== true) return send(res, 400, { ok: false, msg: '要先按確認。' });
      return send(res, 200, await setupTailscale());
    }
    if (u.pathname === '/api/artifacts' || u.pathname === '/api/artifacts/state') {
      if (!directLocal(req) && req.headers['x-local'] !== '1') return send(res, 403, { error: '請從 BridgeCLI 網頁管理頁面' });
      if (req.method === 'GET' && u.pathname === '/api/artifacts') {
        startArtifactScan();
        return send(res, 200, artifactView(readArtifactState()));
      }
      if (req.method !== 'POST' || u.pathname !== '/api/artifacts/state') return send(res, 405, { error: '這個方式不能操作頁面' });
      let b;
      try { b = await body(req); } catch { return send(res, 400, { error: '頁面資料格式有誤或太長' }); }
      try { return send(res, 200, updateArtifactState(b)); }
      catch (e) {
        if (e instanceof ArtifactInputError) return send(res, 400, { error: e.message });
        throw e;
      }
    }
    if (['/api/schedules', '/api/schedules/delete', '/api/schedules/run'].includes(u.pathname)) {
      if (!directLocal(req) && req.headers['x-local'] !== '1') return send(res, 403, { error: '請從 BridgeCLI 網頁操作排程' });
      if (req.method === 'GET' && u.pathname === '/api/schedules') {
        const now = Date.now();
        return send(res, 200, {
          list: readSchedules().schedules.map(s => scheduleView(s, now)),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
      }
      if (req.method !== 'POST') return send(res, 405, { error: '這個方式不能操作排程' });
      let b;
      try { b = scheduleInput(await body(req)); }
      catch (e) { return send(res, 400, { error: e instanceof ScheduleInputError ? e.message : '排程資料格式有誤或太長' }); }
      try {
        if (u.pathname === '/api/schedules') return send(res, 200, { schedule: saveSchedule(b) });
        if (u.pathname === '/api/schedules/run') return send(res, 200, await startSchedule(b.id));
        deleteSchedule(b);
        return send(res, 200, { ok: true });
      } catch (e) {
        if (e instanceof ScheduleInputError) return send(res, 400, { error: e.message });
        throw e;
      }
    }
    if (u.pathname === '/api/dirimgs') {
      // 回覆裡寫到資料夾（例 open "…/資料夾"）：列出裡面的圖，網頁直接排小圖。範圍跟 /api/file 一樣
      let d = String(u.searchParams.get('p') || '');
      if (!d.startsWith('/')) return send(res, 400, { error: '位置不對' });
      try { d = fs.realpathSync(d); } catch { return send(res, 404, { error: '找不到這個資料夾' }); }
      const roots = [HOME, ...WORKSPACES.map(w => w.path), ...(CFG.fileRoots || []).map(localPath)];
      if (!roots.some(r => d.startsWith(r + path.sep)) || d.split(path.sep).some(seg => seg.startsWith('.'))) return send(res, 403, { error: '這個位置不開放' });
      let names = [];
      try { names = (await fsp.readdir(d)).filter(n => !n.startsWith('.') && /\.(png|jpe?g|gif|webp|heic)$/i.test(n)); } catch { return send(res, 404, { error: '找不到這個資料夾' }); }
      const st = await Promise.all(names.map(async n => [n, (await fsp.stat(path.join(d, n)).catch(() => null))?.mtimeMs || 0]));
      return send(res, 200, { dir: d, list: st.sort((x, y) => y[1] - x[1]).slice(0, 24).map(x => x[0]) });
    }
    if (u.pathname === '/api/file') {
      // 對話裡提到的圖片、影片、網頁、PDF，手機直接點開看。只給看得懂的檔案類型；隱藏資料夾不給（上傳區例外）
      const TYPES = { shortcut: 'application/octet-stream', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', pdf: 'application/pdf', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', srt: 'text/plain; charset=utf-8', json: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8' };
      let f = String(u.searchParams.get('p') || '');
      const ext = (f.split('.').pop() || '').toLowerCase();
      if (!f.startsWith('/') || !TYPES[ext]) return send(res, 400, { error: '這種檔案不能開' });
      try { f = fs.realpathSync(f); } catch { return send(res, 404, { error: '找不到這個檔（可能搬走或刪了）' }); }
      const secrets = [CONFIG_FILE, ...(fs.readdirSync(DIR).filter(n => /^config\..+\.json$/.test(n)).map(n => path.join(DIR, n))), SCHEDULE_FILE, pwFile, loginFile].flatMap(file => {
        if (!file) return [];
        try { return [fs.realpathSync(file)]; } catch { return []; }
      });
      // Mac 磁碟不分大小寫：CONFIG.JSON 也是同一個檔，比對一律轉小寫
      if (secrets.some(x => x.toLowerCase() === f.toLowerCase())) return send(res, 403, { error: '這個檔案不開放' });
      const roots = [HOME, ...WORKSPACES.map(w => w.path), ...(CFG.fileRoots || []).map(localPath)];
      const okRoot = [UPLOADS, ...LEGACY_UPLOADS].some(dir => f.startsWith(dir + path.sep)) ||
        (roots.some(dir => f.startsWith(dir + path.sep)) && !f.split(path.sep).some(seg => seg.startsWith('.')));
      if (!okRoot) return send(res, 403, { error: '這個位置的檔不開放' });
      let st; try { st = await fsp.stat(f); } catch { return send(res, 404, { error: '找不到這個檔' }); }
      if (!st.isFile()) return send(res, 400, { error: '不是檔案' });
      const h = { 'content-type': TYPES[ext], 'cache-control': 'private, max-age=60', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', 'content-disposition': ext === 'shortcut' ? `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(f))}` : 'inline' };
      // 網頁、svg 關在沙盒裡跑，碰不到這個程式
      if (/html?|svg/.test(ext)) h['content-security-policy'] = 'sandbox allow-scripts allow-popups';
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      if (m && st.size) {
        let a = m[1] === '' ? Math.max(0, st.size - Number(m[2])) : Number(m[1]);
        let b = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
        if (a > b || a >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
        res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 });
        return pipeSafe(fs.createReadStream(f, { start: a, end: b }), res);
      }
      res.writeHead(200, { ...h, 'content-length': st.size });
      return pipeSafe(fs.createReadStream(f), res);
    }
    if (u.pathname === '/api/list') {
      const listT0 = performance.now();
      const list = await listShared();
      noteListTime(performance.now() - listT0, list); // 效能面板、看門狗用
      for (const [k, at] of CLOSING) if (Date.now() - at > 90e3 || !list.some(x => x.key === k)) CLOSING.delete(k);
      for (const x of list) if (CLOSING.has(x.key)) x.status = 'closing';
      const pend = [...pending.entries()].filter(([, v]) => v.ask || Date.now() - v.at < 10 * 60e3).map(([name, v]) => ({ name, what: pendWhat.get(name) || '', ...v }));
      noteEvents(list);
      list.push(...sleepRows(list));
      if (TRIAL) { await trialRows(list); trialMarkOwn(list); } // 試用版：網頁把正式對話的「接過來」「接回」做成灰的
      // 對話延續：前面那段收進接續的那列，不重複列兩次（還開著的放 folded，網頁能從接續那列點回去）
      const fold = foldedInto(list.map(x => x.key));
      const folded = list.filter(x => fold.has(x.key)).map(x => ({ ...x, foldedInto: fold.get(x.key) }));
      const shown = list.filter(x => !fold.has(x.key));
      return send(res, 200, { list: shown, folded, pending: pend, notes: notesRecent(), lpins: linkPinsFor(''), now: Date.now(), order: await secOrder(), perfAlerts: Date.now() - PERF_ALERTS.at < 5 * 60e3 ? PERF_ALERTS.list : [], boot: BOOT, restart: restartNotice(), sys: SYSNOW.get() });
    }
    if (u.pathname === '/api/sections') return send(res, 200, { sections: await secOrder() });
    if (u.pathname === '/api/main' && req.method === 'POST') { // 設定頁選主帳號：id 空的＝回到預設（照設定檔）
      const id = String((await body(req)).id || '');
      if (id && !(Object.hasOwn(ACCOUNTS, id) && canLaunch(ACCOUNTS[id]))) return send(res, 400, { error: '這個帳號現在不能開對話，不能當主帳號' });
      setPref('mainAccountId', id || null);
      return send(res, 200, { mainAccountId: defaultAccount() || null, mainSet: !!mainSetId() });
    }
    if (u.pathname === '/api/cmds') {
      const kind = ['claude', 'codex', 'gemini'].includes(u.searchParams.get('kind')) ? u.searchParams.get('kind') : 'claude';
      return send(res, 200, { official: OFFICIAL_CMDS[kind], mine: kind === 'claude' ? await myCmds(u.searchParams.get('acct') || defaultClaude() || Object.keys(ACCTS)[0]) : [] });
    }
    if (u.pathname === '/api/clis') {
      const kinds = addKinds();
      // 第二個以後的 Gemini：登入狀態要跑 agy usage 才知道，這裡等它（有快取；剛按完登入的會重看）
      await Promise.all(ofKind('gemini').filter(a => a.extra && available(a)).map(a => agyUsage(a).catch(() => {}))); return send(res, 200, { list: await cliStatus(), role: { installed: roleInstalled(), asked: prefs().roleAsk || '' }, add: kinds.length ? { main: canAddAccount() ? mainClaude().label : '', kinds } : null }); }
    if (u.pathname === '/api/clis/add' && req.method === 'POST') { try { return send(res, 200, addAccount(await body(req))); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (u.pathname === '/api/self' && req.method === 'POST') { try { return send(res, 200, await selfEdit(await body(req))); } catch (e) { return send(res, TRIAL && e.message === TRIAL_NO ? 403 : 400, { error: e.message }); } }
    if (u.pathname === '/api/updates') {
      if (req.method === 'POST') {
        const b = await body(req);
        if (b.op === 'toggle') setPref('updateCheck', !!b.on);
        if (b.op === 'seen') updSeen(String(b.id || ''));
        if (b.op === 'toggle' || b.op === 'check') await checkUpdates(true);
      } else checkUpdates(false).catch(() => {});
      return send(res, 200, { on: updOn(), list: UPD.list, at: UPD.at });
    }
    if (u.pathname === '/api/role' && req.method === 'POST') {
      const b = await body(req);
      if (!CFG.role?.repository) return send(res, 404, { error: '未啟用角色機整合' });
      if (b.op === 'skip') { setPref('roleAsk', 'no'); return send(res, 200, { ok: true }); }
      const who = String(b.name || '').replace(/[\r\n"]/g, ' ').trim().slice(0, 20) || '老闆';
      const prompt = `幫我裝角色機，叫我${who}。\n安裝包在 ${CFG.role.repository} ，照 README「給 Claude 的安裝步驟」做；zip 下載網址 ${CFG.role.repository}/archive/refs/heads/main.zip（用 curl 下載到暫存資料夾，再照步驟用 ditto 解壓）。\n先用白話講會改什麼，我說好才裝。\n這台電腦是用 BridgeCLI 網頁在用 Claude，沒有開桌面 App：選裝的「主線符號」請裝；要改視窗標題時跑 \`bridgecli 標題 "<名稱>"\`，要把視窗放進分區時跑 \`bridgecli 分區 "<分區名>"\`，這兩個指令已經裝好了。`;
      const acct = ACCTS[b.acct] ? b.acct : defaultClaude();
      if (!canLaunch(ACCTS[acct])) return send(res, 400, { error: '請先設定可啟動的 Claude 帳號' });
      try {
        const result = await newTask(acct, '', prompt, { cwd: HOME, label: '裝角色機' });
        setPref('roleAsk', 'yes');
        return send(res, 200, result);
      } catch (err) { return send(res, 400, { error: err.message }); }
    }
    if (u.pathname.startsWith('/api/clilogin')) {
      try {
        if (u.pathname === '/api/clilogin' && req.method === 'POST') return send(res, 200, await loginStart((await body(req)).id, directLocal(req)));
        if (u.pathname === '/api/clilogin/screen') {
          const t = loginT(u.searchParams.get('name'));
          try { await tm(t, ['has-session', '-t', t.sessionId]); }
          catch { loginPanes.delete(u.searchParams.get('name')); return send(res, 200, { text: '', alive: false }); }
          return send(res, 200, { text: await capture(t, 45), alive: true });
        }
        if (u.pathname === '/api/clilogin/key' && req.method === 'POST') {
          const b = await body(req), t = loginT(b.name);
          if (typeof b.text === 'string' && b.text) await paste(t, b.text.slice(0, 4000));
          else if (KEYS[b.k]) await tm(t, ['send-keys', '-t', t.pane, KEYS[b.k]]);
          return send(res, 200, { ok: true });
        }
        if (u.pathname === '/api/clilogin/end' && req.method === 'POST') {
          const { name } = await body(req);
          const t = loginT(name);
          await tm(t, ['kill-session', '-t', t.sessionId]).catch(() => {});
          loginPanes.delete(name);
          for (const id of GEM_USAGE.keys()) if (String(name).startsWith(LOGIN_PREFIX + id + '-')) GEM_USAGE.delete(id); // 登完重看登入狀態
          return send(res, 200, { ok: true });
        }
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (u.pathname === '/api/secs' && req.method === 'POST') { try { return send(res, 200, await editSecs(await body(req))); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (u.pathname === '/api/usage') return send(res, 200, { usage: await usage(), order: usageOrder(), autoResume: usageResume.enabled });
    if (u.pathname === '/api/usage-resume' && req.method === 'POST') {
      const b = await body(req);
      if (typeof b?.enabled !== 'boolean') return send(res, 400, { error: '設定格式不對' });
      usageResume.set(b.enabled);
      return send(res, 200, { enabled: usageResume.enabled });
    }
    if (u.pathname === '/api/usage-order' && req.method === 'POST') { // 用量總覽拖好的順序：手機電腦共用
      const b = await body(req), order = Array.isArray(b.order) ? b.order.filter(n => typeof n === 'string' && n.length <= 80).slice(0, 50) : null;
      if (!order) return send(res, 400, { error: '順序格式不對' });
      writeJSONAtomic(UORDF, { order, at: Date.now() }); return send(res, 200, { ok: true, order });
    }
    if (u.pathname === '/api/usage-detail') {
      const n = Number(u.searchParams.get('days'));
      return send(res, 200, await usageDetail([7, 30, 90].includes(n) ? n : 7));
    }
    if (u.pathname === '/api/stt/warm' && req.method === 'POST') { if (sttPython()) { clearTimeout(sttIdle); sttWorker(); sttIdle = setTimeout(() => { if (!sttWait.size) sttProc?.kill(); }, (Number(CFG.stt.idleMinutes) || 10) * 60000); } return send(res, 200, { ok: !!sttPython() }); }
    if (u.pathname === '/api/stt' && req.method === 'POST') {
      if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, { error: '不收外站' });
      { const st = sttState(); if (!st.ready) return send(res, 503, { error: STT_WHY[st.why] || '這台電腦沒設定語音模型', code: 'offline', why: st.why }); }
      const ext = /mp4|m4a|aac/.test(req.headers['content-type'] || '') ? '.m4a' : /ogg/.test(req.headers['content-type'] || '') ? '.ogg' : '.webm';
      const dir = path.join(DATA, 'stt');
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      const dest = path.join(dir, `${stamp()}-${crypto.randomBytes(3).toString('hex')}${ext}`);
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > 30e6) return send(res, 413, { error: '錄音太長' }); chunks.push(c); }
      await fsp.writeFile(dest, Buffer.concat(chunks), { mode: 0o600 });
      try { return send(res, 200, { text: await sttRun(dest) }); }
      catch (err) { const st = sttState(); if (!st.ready) return send(res, 503, { error: STT_WHY[st.why] || String(err.message || err), code: 'offline', why: st.why }); return send(res, 500, { error: String(err.message || err) }); }
      finally { fsp.unlink(dest).catch(() => {}); }
    }
    if (u.pathname === '/api/upload' && req.method === 'POST') {
      // 上傳不是 JSON，改擋跨站：一定要同站送來（Sec-Fetch-Site）
      if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, { error: '不收外站' });
      const name = String(u.searchParams.get('name') || 'file').replace(/[\/\\:\0]/g, '_').slice(-80);
      const dir = UPLOADS;
      await fsp.mkdir(dir, { recursive: true });
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > 30e6) return send(res, 413, { error: '檔案太大（上限 30MB）' }); chunks.push(c); }
      // 檔名只到秒，同一秒傳兩個同名檔，後一個蓋掉前一個 → 已經有就在時間後面加 -2、-3…，不蓋掉
      const buf = Buffer.concat(chunks), st = stamp();
      let dest;
      for (let i = 1; ; i++) {
        dest = path.join(dir, `${st}${i > 1 ? '-' + i : ''}-${name}`);
        try { await fsp.writeFile(dest, buf, { flag: 'wx' }); break; }
        catch (e) { if (e.code !== 'EEXIST' || i > 999) throw e; }
      }
      return send(res, 200, { path: dest });
    }
    if (u.pathname === '/api/old') {
      const ls = await listSessions();
      const live = new Set(ls.map(x => {
        const key = x[originalKey] || x.key;
        return dedupeClaude() && x.kind === 'claude' ? key.split(':')[1] : key;
      }));
      // 重開機前開著的另外一組放最上面，下面的清單就不重複列
      const sleep = sleepRows(ls).map(x => ({ key: x.key, acct: x.acct, kind: x.kind, title: x.title, section: x.section, mtime: x.mtime, last: x.last, why: x.sleep.why, waking: x.sleep.waking, entry: 'cli', resumeAccounts: [x.acct] }));
      for (const x of sleep) { live.add(x.key); live.add(x.key.split(':')[1]); }
      // 對話延續：換過家的，只列最新那段、沿用原標題
      const old = await oldSessions(live);
      const fold = foldedInto([...ls.map(x => x.key), ...sleep.map(x => x.key), ...old.map(x => x.key)]);
      const keep = old.filter(x => !fold.has(x.key)).map(x => CHAINS.links[x.key]?.title ? { ...x, title: CHAINS.links[x.key].title, prev: CHAINS.links[x.key].prev } : x);
      if (TRIAL) await trialRows([...keep, ...sleep]);
      return send(res, 200, { list: keep, sleep: sleep.filter(x => !fold.has(x.key)) });
    }
    if (u.pathname === '/api/tickets') {
      const dir = ticketDir();
      if (!dir) return send(res, 404, { error: '未啟用交接單' });
      const names = (await fsp.readdir(dir).catch(() => [])).filter(n => n.endsWith('.md.json')).sort().reverse().slice(0, 30);
      const list = [];
      for (const n of names) {
        const f = path.join(dir, n.slice(0, -5));
        let meta = {}, head = '', state = '';
        try { meta = JSON.parse(await fsp.readFile(f + '.json', 'utf8')); } catch {}
        try { head = (await fsp.readFile(f, 'utf8')).replace(/\s+/g, ' ').slice(0, 140); } catch {}
        try { state = (await fsp.readFile(f + (TICKETS.stateSuffix || '.state'), 'utf8')).trim().slice(0, 80); } catch {}
        const done = accessible(f + (TICKETS.resultSuffix || '.result.md'));
        // 按過「確定」開去聊了、還沒寫結論 → 接手中（不再排在「還沒聊」）
        let taken = null;
        if (!done) try { taken = JSON.parse(await fsp.readFile(f + (TICKETS.takenSuffix || '.taken'), 'utf8')); } catch {}
        const mtime = (await fsp.stat(f + '.json').catch(() => null))?.mtimeMs || 0;
        const id = n.slice(0, -8);
        list.push({ id, topic: meta[TICKETS.topicField || 'topic'] || id, from: meta[TICKETS.fromField || 'from'] || '', head, done, state, mtime, taken: taken ? { who: ACCOUNTS[taken.acct]?.label || taken.acct || '', at: taken.at || 0 } : null });
      }
      return send(res, 200, { list });
    }
    if (u.pathname === '/api/ticket' && req.method === 'POST') {
      const dir = ticketDir();
      if (!dir) return send(res, 404, { error: '未啟用交接單' });
      const b = await body(req);
      const id = String(b.id || '');
      if (!id || id.length > 200 || /[/\\\r\n\0]/.test(id)) return send(res, 400, { error: '單子代號不對' });
      const file = path.join(dir, id + '.md');
      let meta;
      try { meta = JSON.parse(await fsp.readFile(file + '.json', 'utf8')); }
      catch { return send(res, 400, { error: '找不到這張交接單' }); }
      const ids = ticketAccounts();
      const who = b.acct || (ids.includes(TICKETS.defaultAccountId) ? TICKETS.defaultAccountId : ids[0]);
      if (!ids.includes(who)) return send(res, 400, { error: '這個帳號無法接單' });
      const argv = TICKET_BUILTIN ? null : integrationArgv(TICKETS.launchArgv, { '{command}': ACCOUNTS[who].cmd, '{id}': id, '{file}': file });
      if (!argv && !TICKET_BUILTIN) return send(res, 400, { error: '找不到接單工具' });
      // 家目錄 Claude 每次都要重按「信任這個資料夾」（只算這一次），開了會卡住 → 改用交接單預設資料夾
      const cwd = [localPath(meta[TICKETS.cwdField || 'cwd']), localPath(TICKETS.cwd), defaultWorkspace()?.path].find(d => usableDir(d) && path.resolve(d) !== path.resolve(HOME));
      const r = TICKET_BUILTIN ? await newTask(who, '', ticketPrompt(file), { cwd, label: '接交接單' }) : await newTask(who, '', '', { cwd, argv, label: '接交接單' });
      await fsp.writeFile(file + (TICKETS.takenSuffix || '.taken'), JSON.stringify({ acct: who, at: Date.now() })).catch(() => {});
      return send(res, 200, r);
    }
    if (u.pathname === '/api/resume' && req.method === 'POST') {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target?.closed) return send(res, 403, { error: TRIAL_NO });
      if (LIVE[b.key]?.sleep) { try { return send(res, 200, await wakeSession(b.key, '', String(b.acct || ''))); } catch (e) { return send(res, 400, { error: e.message }); } }
      const [source, sid] = String(b.key).split(':');
      if (!sessionId.test(sid || '')) return send(res, 400, { error: '對話代號不對' });
      let row = (await oldSessions(new Set())).find(x => x.key === b.key);
      // 幾個帳號共用對話存檔時，舊對話清單只列第一個帳號；
      // 第二、第三個帳號開的對話 /exit 後按「接回」送來的是那個帳號的代號 → 清單對不到，一直說「清單過期」。
      // 對不到時直接用那個帳號找存檔（共用的也找得到），照存檔裡的資料夾接回；帳號照網頁送來的（＝原本開它的那個）
      if (!row && ACCTS[source] && ACCOUNTS[source]?.provider === 'claude') {
        const f = await transcriptPath(source, sid);
        let cwd = '';
        if (f) try { cwd = jsonStr(await readTail(f, 1024 * 1024), 'cwd', false) || ''; } catch { }
        if (!cwd) cwd = LIVE[b.key]?.cwd || '';
        if (f && cwd) row = { key: b.key, kind: 'claude', cwd };
      }
      if (!row) return send(res, 400, { error: '清單過期了，重新整理再按一次' });
      const targets = row.kind === 'claude' ? await claudeResumeTargets(source, sid, row.cwd) : row.resumeAccounts;
      const acct = b.acct || targets[0];
      if (!targets.includes(acct)) return send(res, 400, { error: '這個帳號無法續接這份對話' });
      const kind = row.kind; // 看是哪一家（多帳號時代號前綴不只 X、G）
      const args = kind === 'gemini' ? ['--conversation=' + sid] : kind === 'codex' ? ['resume', sid] : ['-r', sid];
      const options = { cwd: row.cwd, args, label: '重開對話' };
      const result = TRIAL ? await trialResume(b.key, acct, '', options) : await newTask(acct, '', '', options);
      if (kind === 'gemini') resumedGemini.set(result.name, sid);
      if (kind === 'codex') resumedCodex.set(result.name, sid);
      // 關掉前排隊沒送出的字（這個對話、或同一段對話用別的帳號代號排的）跟著接回：開好後自動補送
      for (const k of new Set([b.key, ...queue.keys()])) if (k.split(':')[1] === sid && (queue.get(k) || []).length) WAKING.set(k, { name: result.name, at: Date.now() });
      return send(res, 200, result);
    }
    if (u.pathname === '/api/links') {
      // 這個對話出現過的網址（整份存檔），最多 100 個，最新的在上面；順便帶釘選的
      const key = u.searchParams.get('key') || '';
      if (!validKey(key)) return send(res, 400, { error: '對話代號不對' });
      const s = await findSession(key);
      if (!s) return send(res, 400, { error: '對話代號不對' });
      const file = (s.codex || s.gemini) ? s.file : await transcriptPath(s.acct, s.sid, s.j?.cwd);
      let links = [];
      if (file) {
        try { const map = await linksOf(file, s.codex ? parseCodex : s.gemini ? parseGemini : parse); links = [...map.values()].sort((a, b) => b.last - a.last).slice(0, 100); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
      return send(res, 200, { links, pins: linkPinsFor(key) });
    }
    if (u.pathname === '/api/linkpins') {
      // 釘選網頁。GET ?key= 讀（共用＋這個對話的）；POST { key?, url, title?, on, scope? }：有 key 且 scope:'chat' 只釘這個對話，否則共用
      if (req.method === 'POST') {
        const b = await body(req);
        try { return send(res, 200, { ok: true, pins: linkPinSet(b) }); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      const key = u.searchParams.get('key') || '';
      if (key && !validKey(key)) return send(res, 400, { error: '對話代號不對' });
      return send(res, 200, { pins: linkPinsFor(key) });
    }
    if (u.pathname === '/api/msgpins') {
      // 釘選訊息。GET ?key= 讀；POST { key, id, r, t, ts, on } 釘或取消
      if (req.method === 'POST') {
        const b = await body(req), key = String(b.key || '');
        if (!validKey(key)) return send(res, 400, { error: '對話代號不對' });
        try { return send(res, 200, { ok: true, pins: msgPinSet(key, b) }); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      const key = u.searchParams.get('key') || '';
      if (!validKey(key)) return send(res, 400, { error: '對話代號不對' });
      return send(res, 200, { pins: msgPinsOf(key) });
    }
    if (u.pathname === '/api/pin' && req.method === 'POST') {
      // 置頂：存 data/pins.json（只改網頁，不動桌面 App 的設定檔）
      const b = await body(req); const key = String(b.key || '');
      if (!validKey(key)) return send(res, 400, { error: '對話代號不對' });
      let pn; try { pn = webPins(); } catch { return send(res, 500, { error: '置頂紀錄檔壞了，先不動它' }); }
      pn[key] = !!b.on;
      writeJSONAtomic(PINF, pn, { indent: 1 });
      return send(res, 200, { ok: true, pinned: !!b.on });
    }
    if (u.pathname === '/api/rename' && req.method === 'POST') {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      const s = TRIAL ? target : await findSession(b.key);
      const nm = String(b.name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 80);
      if (!s?.t || !nm) return send(res, 400, { error: '改不了' });
      if (s.codex || s.gemini) return send(res, 400, { error: (s.gemini ? 'Gemini' : 'Codex') + ' 對話沒有名字可以改' });
      await paste(s.t, '/rename ' + nm);
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/wake' && req.method === 'POST') {
      // 叫醒重開機前開著的對話
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      try { return send(res, 200, await wakeSession(String(b.key || ''))); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (u.pathname === '/api/close' && req.method === 'POST') {
      // 收起：正常結束（Claude /exit、Codex /quit），4 秒後還在就把那個 tmux 視窗關掉
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      if (LIVE[b.key]?.sleep && !WAKING.has(b.key)) { forgetLive(b.key); return send(res, 200, { ok: true }); } // 睡著的：不叫醒了，從清單拿掉
      const s = TRIAL ? target : await findSession(b.key);
      if (!s?.t) return send(res, 400, { error: '這個對話不能從這裡收' });
      CLOSING.set(b.key, Date.now()); // 關視窗要停幾秒，清單先標「關閉中」，重新整理也看得到
      if (s.schedule) {
        const r = readSchedules().active.find(x => scheduledKey(x) === b.key);
        if (r) await closeScheduledRun(r, s, false, true);
      } else await closeTask(s, b.key);
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/unqueue' && req.method === 'POST') {
      const b = await body(req);
      if (TRIAL && !(await trialTarget(b.key))) return send(res, 403, { error: TRIAL_NO });
      const arr = queue.get(b.key) || [];
      const i = arr.findIndex(m => m.id === b.id);
      if (i < 0) return send(res, 400, { error: '已經送出去了，收不回來' });
      arr.splice(i, 1); qDone(b.key, b.id, 'unqueued'); saveQueue();
      return send(res, 200, { ok: true });
    }
    // 設定改了（例如電腦控制剛打開）要重開才吃得到。只給本機用：閒著的終端機對話先離開，再在同一個資料夾接著同一段對話。
    if (u.pathname === '/api/reload' && req.method === 'POST' && directLocal(req)) {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      const s = TRIAL ? target : await findSession(b.key);
      if (!s?.t || !ACCTS[s.acct] || !s.j?.cwd) return send(res, 400, { error: '這個對話不是 BridgeCLI 開的終端機' });
      const row = (await listSessions()).find(x => x.key === b.key);
      if (!row || row.status === 'busy' || row.status === 'wait') return send(res, 400, { error: '對話正在做事，等它做完再重開' });
      if (TRIAL) await trialBeforeExit(s);
      await paste(s.t, '/exit');
      await sleep(5000);
      await killManaged(s.t).catch(() => {});
      const options = { cwd: s.j.cwd, args: ['-r', s.sid], label: '重開載入設定' };
      return send(res, 200, TRIAL ? await trialResume(b.key, s.acct, '', options) : await newTask(s.acct, '', '', options));
    }
    if (u.pathname === '/api/handoff' && req.method === 'POST') {
      const b = await body(req);
      const s = await findSession(b.key, TRIAL);
      if (TRIAL && !s?.t) return send(res, 403, { error: TRIAL_NO });
      if (!s) return send(res, 400, { error: '找不到這個對話' });
      if (TRIAL && (b.to !== 'desktop' || s.t?.sock !== SOCKET)) return send(res, 403, { error: TRIAL_NO }); // 試用版不把桌面 App（正式）的對話接過來
      if (b.to === 'desktop') {
        try { return send(res, 200, await sendToDesktop(s)); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (s.t || s.j?.entrypoint !== 'claude-desktop' || !ACCTS[s.acct]) return send(res, 400, { error: '這個對話無法從桌面接過來' });
      const cwd = s.j.cwd, a = ACCOUNTS[b.to];
      const integration = fromDesktopFor(a);
      if (!integration) return send(res, 400, { error: '這個帳號無法從桌面接過來' });
      if (integration.resume) {
        if (!(await claudeResumeTargets(s.acct, s.sid, cwd)).includes(a.id)) return send(res, 400, { error: '這個帳號找不到對話存檔' });
        // 接過來前先把桌面 App 那份停掉，不然兩份同時開著同一個對話
        await stopDesktopCopy(s.sid);
        return send(res, 200, await newTask(a.id, '', '', { cwd, args: ['-r', s.sid], label: '在這裡續聊' }));
      }
      const argv = integrationArgv(integration.argv, { '{command}': a.cmd, '{title}': s.j.name || '', '{sid}': s.sid });
      if (!argv) return send(res, 400, { error: '找不到桌面接力工具' });
      return send(res, 200, await newTask(a.id, '', '', { cwd, argv, env: integration.env, label: '交給 ' + a.label }));
    }
    if (u.pathname.startsWith('/api/push/') && !push) return send(res, 404, { error: '未啟用推播' });
    if (u.pathname === '/api/push/key') return send(res, 200, { key: push.publicKey() });
    // 訂閱時記下裝置（User-Agent、是不是本機直連），Mac App 才認得出「這台 Mac 的瀏覽器」
    if (u.pathname === '/api/push/sub' && req.method === 'POST') { push.addSubscription({ ...(await body(req)), ua: String(req.headers['user-agent'] || '').slice(0, 300), local: directLocal(req), at: Date.now() }); return send(res, 200, { ok: true }); }
    // 只給這台 Mac 的 BridgeCLI App 用（本機直連＋自訂標頭，網頁跨站送不出這個標頭）
    if (u.pathname === '/api/push/devices') {
      if (!appOnly(req)) return send(res, 403, { error: '只給 BridgeCLI Mac App 用' });
      return send(res, 200, { muted: macMuted(), until: MAC_MUTE.until, list: push.listSubscriptions().map(s => {
        const host = (() => { try { return new URL(s.endpoint).host; } catch { return ''; } })();
        return { id: push.deviceId(s.endpoint), host, token: /push\.apple\.com$/.test(host) ? '' : String(s.endpoint).split('/').pop().slice(0, 200),
          local: s.local === true, mac: s.mac === true, ua: s.ua || '', at: s.at || 0 };
      }) });
    }
    if (u.pathname === '/api/push/mute' && req.method === 'POST') {
      if (!appOnly(req)) return send(res, 403, { error: '只給 BridgeCLI Mac App 用' });
      const b = await body(req);
      const ttl = Math.min(600, Math.max(10, Number(b.ttl) || 90));
      MAC_MUTE.until = b.on === true ? Date.now() + ttl * 1000 : 0;
      const ids = Array.isArray(b.mac) ? b.mac.filter(x => typeof x === 'string' && /^[0-9a-f]{16}$/.test(x)).slice(0, 50) : [];
      const marked = ids.length ? push.markDevices(ids, { mac: true }) : 0;
      return send(res, 200, { muted: macMuted(), until: MAC_MUTE.until, marked, mac: push.listSubscriptions().filter(onThisMac).length });
    }
    // 測試推播只送給按鈴鐺的那一台：網頁帶自己的訂閱 endpoint，伺服器只送那一筆（以前會發給所有裝置）
    if (u.pathname === '/api/push/test' && req.method === 'POST' && CFG.push.testMode === 'broadcast') {
      const ep = String((await body(req)).endpoint || '');
      if (!ep) return send(res, 400, { error: '缺少這台裝置的通知訂閱，請先打開通知' });
      if (!push.listSubscriptions().some(s => s.endpoint === ep)) return send(res, 404, { error: '這台裝置還沒登記通知，請重新打開通知' });
      const r = await push.sendToAll({ title: APP_NAME, body: '通知打開了，之後做完或要你決定會跳這種通知', key: 'test', url: '/' }, { skip: s => s.endpoint !== ep || (macMuted() && onThisMac(s)) }); // Mac App 設「只跳 BridgeCLI」時，這台 Mac 的瀏覽器照樣不跳
      return send(res, 200, { results: r.filter(x => x.endpoint === ep).map(x => x.status) });
    }
    if (u.pathname === '/api/models' && req.method === 'GET') {
      const kind = u.searchParams.get('kind'), a = ACCOUNTS[u.searchParams.get('acct') || ''];
      if (!['codex', 'gemini'].includes(kind) || !available(a) || a.provider !== kind)
        return send(res, 400, { error: '帳號與 CLI 不符或尚未安裝' });
      try {
        const models = await otherModels(a);
        const key = u.searchParams.get('key');
        const s = key?.startsWith(a.id + ':') ? await findSession(key).catch(() => null) : null;
        const current = s?.t && s.t.sock === SOCKET ? otherStatus(models, await capture(s.t, 8)) : {};
        return send(res, 200, { models, ...current });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (u.pathname === '/api/compact') { // 自動壓縮：GET 看現在的設定，POST 開／關
      const key = req.method === 'POST' ? null : u.searchParams.get('key');
      const b = req.method === 'POST' ? await body(req) : { key, model: u.searchParams.get('model') };
      if (req.method === 'POST' && b.now === true) {
        if (typeof b.key !== 'string' || !(await trialMay(b.key))) return send(res,403,{error:TRIAL_NO});
        if (!(await usageSend(b.key,'/compact'))) return send(res,409,{error:'對話忙碌、等你回答或已關閉，未送出壓縮指令'});
        return send(res,200,{submitted:true});
      }
      const a = ACCOUNTS[String(b.key || '').split(':')[0]];
      if (a && ['codex', 'gemini'].includes(a.provider)) {
        if (!available(a)) return send(res, 400, { error: '找不到帳號' });
        const write = req.method === 'POST';
        if (write && !(await trialMay(b.key))) return send(res, 403, { error: TRIAL_NO });
        if (write && (!otherWindows.includes(b.window) || 'enabled' in b)) return send(res, 400, { error: '請選壓縮時機' });
        try {
          const window = write ? await withCfgLock(() => otherCompact(a, b.window)) : otherCompact(a);
          return send(res, 200, { ok: true, window, windows: otherWindows });
        } catch (e) { return send(res, 400, { error: e.message }); }
      }
      try { return send(res, 200, req.method === 'POST' ? await compactSet(b) : compactInfo(b)); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (u.pathname === '/api/cmd' && req.method === 'POST') {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      const s = TRIAL ? target : await findSession(b.key);
      if (s?.t && (s.codex || s.gemini)) {
        try {
          if (!(await otherCommand(ACCOUNTS[s.acct], b.cmd, () => capture(s.t, 8))))
            return send(res, 400, { error: '這個指令、模型或思考深度不在可用清單內' });
        } catch (e) { return send(res, 400, { error: e.message }); }
      } else {
        if (!s?.t || !CMDS.has(b.cmd)) return send(res, 400, { error: '不能送這個指令' });
        if (b.cmd.startsWith('/model ') && (!CFG.ui.quickModelChoices || s.codex || s.gemini)) return send(res, 400, { error: '請使用 CLI 的模型選單' });
        if (b.cmd.startsWith('/effort ') && (s.codex || s.gemini)) return send(res, 400, { error: '這家沒有 /effort，請用 CLI 的模型選單' });
        if (b.cmd.startsWith('/autocompact ') && (s.codex || s.gemini)) return send(res, 400, { error: '這家沒有自動壓縮設定' });
      }
      touchSchedule(b.key);
      await paste(s.t, b.cmd);
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/msgs') {
      const s = await findSession(u.searchParams.get('key'));
      if (!s) return send(res, 400, { error: '對話代號不對' });
      const file = (s.codex || s.gemini) ? s.file : await transcriptPath(s.acct, s.sid, s.j?.cwd);
      if (!file && s.t) { const sc = await capture(s.t, 18), et = s.codex && !BUSY_RE.test(sc) ? codexScreenErr(await capture(s.t, 40)) : ''; return send(res, 200, { items: et ? [{ r: 'ai', t: et, ts: new Date().toISOString(), err: /額度/.test(et) ? 'quota' : 'error' }] : [], alive: true, canType: true, wait: s.schedule ? scheduledWait(sc) : WAIT_RE.test(sc), status: 'idle', mode: modeOf(sc), title: '' }); }
      if (!file) return send(res, 404, { error: '找不到對話存檔' });
      // 截圖多的對話，一張截圖就佔好幾百 KB，
      // 只讀尾巴 900KB 會只剩最後一兩則 → 讀到的對話太少就讀多一點（最多 48MB）
      const rd = readerFor(s.codex, s.gemini);
      let bytes = (s.codex || s.gemini ? 3000 : 900) * 1024, all = await rd(file, bytes);
      const fsz = (await fsp.stat(file)).size;
      while (all.filter(x => x.r === 'me' || x.r === 'ai').length < 60 && bytes < fsz && bytes < 48 * 1024 * 1024) { bytes *= 4; all = await rd(file, bytes); }
      const files = s.codex ? [...(all.files || [])].slice(-50) : s.gemini ? [] : await changedFiles(file);
      const lk = CHAINS.links[b_key(u)];
      const items = withResumeNotes(b_key(u), all.slice(-150).map(({ mid, ...x }) => lk && isSwitchPrompt(x, lk) ? { ...x, sw: 1 } : x));
      if (s.gemini && s.t) { const qt = gQuota(await capture(s.t, 40)); if (qt && items.length && items[items.length - 1].r === 'me') items.push({ r: 'ai', t: '⚠ ' + qt, ts: new Date().toISOString(), err: 'quota' }); }
      // Codex：存檔沒記到錯誤、畫面上有「■ …」（額度用完等）→ 一樣放進對話、紅字
      if (s.codex && s.t && items.length && items[items.length - 1].r === 'me') { const sc = await capture(s.t, 40), et = BUSY_RE.test(sc) ? '' : codexScreenErr(sc); if (et) items.push({ r: 'ai', t: et, ts: new Date().toISOString(), err: /額度/.test(et) ? 'quota' : 'error' }); }
      let wait = false;
      let scr = '';
      if (s.t) { scr = await capture(s.t, s.schedule ? 18 : 14); wait = s.schedule ? scheduledWait(scr) : WAIT_RE.test(scr); }
      const status = s.gemini ? (s.t ? (GEM_BUSY.test(scr) ? 'busy' : 'idle') : 'gone') : s.codex ? (s.t ? (BUSY_RE.test(scr) ? 'busy' : 'idle') : 'gone') : (s.j?.status || 'gone');
      // 建議下一句：只有 Claude、在終端機裡、沒在跑、沒在問人、沒有排隊時才讀（Codex、Gemini 沒有這種建議）
      let suggest = '';
      if (s.t && !s.codex && !s.gemini && status !== 'busy' && !wait && !BUSY_RE.test(scr) && !(queue.get(b_key(u)) || []).length)
        try { suggest = promptSuggestion((await tm(s.t, ['capture-pane', '-p', '-e', '-t', s.t.pane])).stdout); } catch { }
      const handoffTargets = [];
      if (!s.t && s.j?.entrypoint === 'claude-desktop' && usableDir(s.j.cwd)) {
        const targets = Object.values(ACCOUNTS).filter(a => fromDesktopFor(a));
        const resume = targets.some(a => a.provider === 'claude') ? await claudeResumeTargets(s.acct, s.sid, s.j.cwd) : [];
        for (const a of targets) if (a.provider !== 'claude' || resume.includes(a.id)) handoffTargets.push(a.id);
      }
      const model = (s.codex || s.gemini) ? '' : await lastModel(file);
      const effort = (s.codex || s.gemini) ? '' : await lastEffort(file);
      const zz = !s.t && LIVE[b_key(u)]?.sleep; // 睡著的：可以打字（送出會叫醒）
      return send(res, 200, { items, files, handoffTargets, model, modelName: modelLabel(model), effort, queue: (queue.get(b_key(u)) || []).map(({ id, text }) => ({ id, text })), qdone: (QDONE.get(b_key(u)) || []).map(({ id, how }) => ({ id, how })), pins: msgPinsOf(b_key(u)), alive: !!s.j || !!(s.schedule && s.t), canType: !!s.t || !!zz, wait, status: zz ? 'sleep' : status, mode: s.t ? modeOf(scr) : '', title: s.schedule ? '' : s.j?.name || '', prev: lk?.prev || '', suggest });
    }
    // CLI 分頁換成真終端機
    // 畫面：一直把 tmux 現在的畫面（含顏色、游標位置）推給網頁；按鍵：網頁每按一個鍵就原封不動送進 tmux
    if (u.pathname === '/api/tty') {
      const s = await findSession(u.searchParams.get('key'));
      if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      res.write(': ok\n\n');
      let last = '', alive = true, idle = 0;
      const cid = String(u.searchParams.get('cid') || '').slice(0, 40);
      req.on('close', () => { alive = false; TTYOFF.delete(cid); });
      while (alive) {
        try {
          const pos = await tm(s.t, ['display-message', '-p', '-t', s.t.pane, '#{cursor_x},#{cursor_y},#{pane_width},#{pane_height},#{cursor_flag},#{history_size}']);
          const [x, y, w, h, cur, hist] = pos.stdout.trim().split(',').map(Number);
          // 往上捲（看之前的畫面）：off＝往上幾行，最多到 tmux 留著的最舊那行
          const off = Math.min(TTYOFF.get(cid) || 0, hist || 0);
          const scr = await tm(s.t, ['capture-pane', '-p', '-e', '-N', '-t', s.t.pane, ...(off ? ['-S', String(-off), '-E', String(h - 1 - off)] : [])]);
          const msg = JSON.stringify({ s: scr.stdout.replace(/\n$/, ''), x, y, w, h, cur: off ? 0 : cur, off, hist });
          if (msg !== last) { last = msg; idle = 0; res.write('data: ' + msg + '\n\n'); }
          else if (++idle % 75 === 0) res.write(': ping\n\n');
        } catch { res.write('event: gone\ndata: {}\n\n'); break; }
        await sleep(idle > 25 ? 600 : 150);
      }
      return res.end();
    }
    if (u.pathname === '/api/tty/scroll' && req.method === 'POST') {
      const b = await body(req);
      const cid = String(b.cid || '').slice(0, 40);
      if (cid) TTYOFF.set(cid, Math.max(0, Math.min(10000, Math.round(Number(b.off) || 0))));
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/tty/in' && req.method === 'POST') {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      const s = TRIAL ? target : await findSession(b.key);
      if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
      const d = String(b.d || '');
      if (!d || d.length > 8192) return send(res, 400, { error: '沒有字或太長' });
      touchSchedule(b.key);
      const hex = [...Buffer.from(d, 'utf8')].map(n => n.toString(16).padStart(2, '0'));
      for (let i = 0; i < hex.length; i += 512) await tm(s.t, ['send-keys', '-t', s.t.pane, '-H', ...hex.slice(i, i + 512)]);
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/tty/size' && req.method === 'POST') {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      const s = TRIAL ? target : await findSession(b.key);
      if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
      const cols = Math.max(30, Math.min(300, Number(b.cols) || 0)), rows = Math.max(10, Math.min(120, Number(b.rows) || 0));
      await tm(s.t, ['resize-window', '-t', s.t.pane, '-x', String(cols), '-y', String(rows)]).catch(e => { if (TRIAL) throw e; });
      return send(res, 200, { ok: true, cols, rows });
    }
    if (u.pathname === '/api/screen') {
      const s = await findSession(u.searchParams.get('key'));
      if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
      const text = await capture(s.t, 300);
      return send(res, 200, { text, ask: askSig(text) });
    }
    // 對話裡程式碼區塊的「執行」：直接在電腦上跑（不經過對話），回傳輸出
    if (u.pathname === '/api/run' && req.method === 'POST') {
      const b = await body(req);
      const code = String(b.code || '').replace(/\r\n/g, '\n').trim();
      if (!code || code.length > 20000) return send(res, 400, { error: '沒有指令' });
      let cwd = os.homedir();
      try { const c = String(b.cwd || '').replace(/^~(?=\/|$)/, os.homedir()); if (c && fs.statSync(c).isDirectory()) cwd = c; } catch {}
      const sh = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh';
      const out = await new Promise(resolve => {
        let o = '', done = false;
        const p = spawn(sh, ['-lc', code], { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
        const add = d => { if (o.length < 8000) o += d; };
        p.stdout.on('data', add); p.stderr.on('data', add);
        const fin = (exit, extra = '') => { if (done) return; done = true; clearTimeout(to); resolve({ exit, out: (o + extra).slice(0, 8000) }); };
        const to = setTimeout(() => { try { p.kill('SIGTERM'); } catch {} fin(null, '\n（跑超過 60 秒，先停掉）'); }, 60000);
        p.on('error', e => fin(null, e.message)); p.on('close', c => fin(c));
      });
      return send(res, 200, { ok: true, cwd, ...out });
    }
    if (u.pathname === '/api/send' && req.method === 'POST') {
      const b = await body(req);
      const text = String(b.text || '').replace(/\r\n/g, '\n').trim();
      if (!text) return send(res, 400, { error: '沒有字' });
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      // 睡著的對話（重開機前開著）：先叫醒，開好再把字送進去
      if (WAKING.has(b.key) || (LIVE[b.key]?.sleep && !(TRIAL ? target : await findSession(b.key))?.t)) {
        try { return send(res, 200, await wakeSession(b.key, text)); } catch (e) { return send(res, 400, { error: '叫不醒：' + e.message }); }
      }
      if (!(TRIAL ? target : await findSession(b.key))?.t) return send(res, 400, { error: '這個對話不能從這裡打字' });
      touchSchedule(b.key);
      const r = await deliver(b.key, text, target);
      return send(res, r.error ? 400 : 200, r);
    }
    if (u.pathname === '/api/pend/screen') {
      const t = pendT.get(String(u.searchParams.get('name') || ''));
      if (!t) return send(res, 404, { error: '這個視窗已經不在了' });
      try { return send(res, 200, { text: (await capture(t, 40)).replace(/\s+$/, '') }); } catch { return send(res, 404, { error: '這個視窗已經不在了' }); }
    }
    if (u.pathname === '/api/pend/key' && req.method === 'POST') {
      const b = await body(req), name = String(b.name || ''), t = pendT.get(name);
      if (!t) return send(res, 404, { error: '這個視窗已經不在了' });
      if (b.k === 'kill') { await tm(t, ['kill-session', '-t', name]).catch(() => {}); pendT.delete(name); pending.delete(name); return send(res, 200, { ok: true }); }
      if (!KEYS[b.k]) return send(res, 400, { error: '不能按' });
      await tm(t, ['send-keys', '-t', t.pane, KEYS[b.k]]);
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/key' && req.method === 'POST') {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      const s = TRIAL ? target : await findSession(b.key);
      if (!s?.t || !KEYS[b.k]) return send(res, 400, { error: '不能按' });
      touchSchedule(b.key);
      if (typeof b.ask !== 'string' || !b.ask) { await tm(s.t, ['send-keys', '-t', s.t.pane, KEYS[b.k]]); return send(res, 200, { ok: true }); }
      // 帶了指紋（回答它在問的那一題）：同一個對話一次只處理一下，比過指紋才送
      const k = String(b.key), prev = KEYLOCK.get(k) || Promise.resolve();
      const job = prev.then(async () => {
        const last = ANSWERED.get(k);
        if (last && last.sig === b.ask && Date.now() - last.at < 4000) return { code: 409, error: '剛剛已經回答過這一題了，等畫面更新再按' };
        const now = askSig(await capture(s.t, 300));
        if (!now) return { code: 409, error: '它已經沒在問了' };
        if (now !== b.ask) return { code: 409, error: '它問的已經換成別的了，先看清楚再按' };
        await tm(s.t, ['send-keys', '-t', s.t.pane, KEYS[b.k]]);
        if (/^\d$/.test(b.k) || b.k === 'enter') ANSWERED.set(k, { sig: b.ask, at: Date.now() });
        return { code: 200 };
      });
      const tail = job.catch(() => {});
      KEYLOCK.set(k, tail);
      const r = await job.finally(() => { if (KEYLOCK.get(k) === tail) KEYLOCK.delete(k); });
      return r.code === 200 ? send(res, 200, { ok: true }) : send(res, r.code, { error: r.error, changed: true });
    }
    if (u.pathname === '/api/chain') return send(res, 200, { segs: await chainSegs(String(u.searchParams.get('key') || '')) });
    if (u.pathname === '/api/switch/preview') return send(res, 200, await switchPreview(u.searchParams.get('key'), String(u.searchParams.get('to') || '')));
    if (u.pathname === '/api/switch' && req.method === 'POST') {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target) return send(res, 403, { error: TRIAL_NO });
      return send(res, 200, await switchTask(b, target));
    }
    if (u.pathname === '/api/unify') { // 統一工具＋權限
      if (req.method === 'POST') {
        if (!directLocal(req)) return send(res, 403, { error: '這一步只能在電腦上按（會改各家的設定檔）' });
        const b = await body(req);
        if (b.confirm !== true) return send(res, 400, { error: '要帶 confirm: true' });
        const r = await runUnify();
        return send(res, r.ok ? 200 : 500, { ...r, view: unifyView() });
      }
      return send(res, 200, unifyView());
    }
    if (u.pathname === '/api/shared') {
      if (req.method === 'POST') {
        const b = await body(req), a = ACCOUNTS[String(b.id || '')];
        if (b.id && !a) return send(res, 400, { error: '找不到這個帳號' });
        if (a) { const off = new Set(prefs().sharedChromeOff || []); if (b.on) off.delete(a.id); else off.add(a.id); setPref('sharedChromeOff', [...off]); }
        if (typeof b.noAsk === 'boolean') { const r = setNoAsk(b.noAsk); if (!r.ok) return send(res, 400, { error: r.error }); }
        await syncSharedChrome();
      }
      const sc = sharedCfg();
      return send(res, 200, { enabled: !!sc.enabled, profile: chromeProfileName(sc.profile), ready: sharedReady(), token: !!sc.token, noAsk: !!sc.token, fixedToken: sc.fixedToken,
        list: Object.values(ACCOUNTS).filter(available).map(a => ({ id: a.id, label: a.label, kind: a.provider, on: sharedOn(a), tools: toolsOf(a).map(t => t.name) })) });
    }
    if (u.pathname === '/api/spawn' && req.method === 'POST') {
      const b = await body(req);
      const target = TRIAL && await trialTarget(b.key);
      if (TRIAL && !target?.t) return send(res, 403, { error: TRIAL_NO });
      return send(res, 200, await spawnTask(b, target));
    }
    if (u.pathname === '/api/new' && req.method === 'POST') {
      const b = await body(req);
      const acct = String(b.acct || '') || defaultAccount(), section = String(b.section || '');
      // 連按防重複：同帳號、同資料夾、同一句，還在開或剛開完 10 秒內再送，回同一個結果，不再開第二個
      // 以前不看字，10 秒內開第二件不同的事會直接帶回第一件、第二件的字不見 → 字不同就另開
      // 上一次已經開失敗了（開不起來）就不算重複，馬上可以重開
      const text = String(b.text || '').trim();
      for (const [k, j] of newInflight) if (j.done && Date.now() - j.done > 60e3) newInflight.delete(k); // 字放進代號後會越積越多，舊的清掉
      const dupKey = acct + '\n' + section + '\n' + text, prev = newInflight.get(dupKey);
      const prevFailed = prev?.r?.name && /開不起來|沒好|失敗/.test(pending.get(prev.r.name)?.state || '');
      if (prev && !prevFailed && (!prev.done || Date.now() - prev.done < 10000)) return send(res, 200, { ...(await prev.p), dup: true });
      const job = { p: newTask(acct, section, text), done: 0, r: null };
      newInflight.set(dupKey, job);
      job.p.then(r => { job.r = r; job.done = Date.now(); }, () => { if (newInflight.get(dupKey) === job) newInflight.delete(dupKey); });
      return send(res, 200, await job.p);
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(new Date().toISOString(), e);
    send(res, TRIAL && e.message === TRIAL_NO ? 403 : 500, { error: String(e.message || e) });
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`${APP_NAME} 在 http://127.0.0.1:${PORT}`);
  if (/^https:\/\/github\.com\//.test(CFG.updates?.repository || '')) console.log(`用得順手的話，歡迎到 ${CFG.updates.repository} 按顆星星 ⭐`);
  watch();
  if (UNIFY().tools) runUnify().catch(e => console.warn('統一工具：' + e.message)); // 開機同步一次
  // 效能歷史：每 60 秒記一筆（正式、試用都記；測試實例 BRIDGE_TEST=1 不記）
  if (process.env.BRIDGE_TEST !== '1') { PERF_HIST.start(perfTick); perfTick().then(s => PERF_HIST.maybeAppend(s)).catch(() => {}); }
  // 看門狗：只在正式跑（試用、測試不跑），30 秒看一次，有事只存一包、不推播
  if (!TRIAL && !Object.hasOwn(process.env, 'BRIDGE_TEST')) {
    const wd = new BUG.Watchdog({ ...bugOpts(), interval: 30e3 });
    wd.onReport = r => BUG.deliver(r.dir, r.summary, { env: wd.env }).catch(() => {});
    wd.start();
  }
  if (!Object.hasOwn(process.env, 'BRIDGE_TEST')) {
    const startedAt = Date.now();
    const tick = () => checkSchedules(startedAt).catch(e => console.error('排程檢查', e.message));
    tick();
    setInterval(tick, SCHEDULE_PERIOD);
    setInterval(cuLockTick, 30e3);
    if (sharedCfg().enabled) { syncSharedChrome().catch(e => console.warn('共用 Chrome：' + e.message)); setInterval(() => syncSharedChrome().catch(() => {}), 60e3); }
    if (RENAME_WANT) setInterval(() => renameTick().catch(e => console.warn('代打改名：' + e.message)), 8000);
    CLIVER.start();
  }
});
