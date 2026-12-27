// 執行環境、帳號登記、存取控制及 HTTP 格式
import { assetServer } from '../static-assets.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 在啟動時接上稍後才建立的服務，避免模組循環載入。
let LIVE, WAKING, claudeSessionFiles, cliProcess, cliProcs, codexEntries, descendants, fillProcs,
  findScheduledSession, geminiEntries, isBorn, listLimit, listPane, listPid, liveable, newId, newTask, prefs,
  psWithStart, queue, tmuxPanes;
export function connectRuntime(services) {
  ({
    LIVE, WAKING, claudeSessionFiles, cliProcess, cliProcs, codexEntries, descendants, fillProcs,
    findScheduledSession, geminiEntries, isBorn, listLimit, listPane, listPid, liveable, newId, newTask, prefs,
    psWithStart, queue, tmuxPanes
  } = services);
}

const serveAsset = assetServer();
const run = promisify(execFile);
const CENV = { env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }; // ps、lsof 一律英文語系，輸出才固定
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 存 JSON：先寫暫存檔再換名，寫到一半斷掉也不會壞。indent、newline、mode 照各檔原本的格式傳
// sync：連斷電都不能掉的才開（每次多幾毫秒）。換名前先把內容寫進硬碟，換名後再存資料夾
function writeJSONAtomic(file, value, { indent, newline = '', mode, sync = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, indent) + newline, { mode, flag: 'wx' });
    if (sync) toDisk(tmp, '檔案');
    fs.renameSync(tmp, file);
    if (sync) try { toDisk(path.dirname(file), '資料夾'); } catch (e) { diskNote('資料夾', e); } // Windows 不能這樣存資料夾；檔案已經換好名，不能因此說沒收下
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
// 沒存進硬碟＝斷電可能掉，主機紀錄要看得到。每次存都會遇到，同一種只記一次；不寫訊息內容
const diskNoted = new Set();
function diskNote(what, e) {
  const k = what + (e.code || e.message);
  if (diskNoted.has(k)) return;
  diskNoted.add(k); console.warn(`排隊紀錄的${what}沒存進硬碟（${e.code || e.message}），突然斷電可能漏掉最後幾句`);
}
function toDisk(p, what) {
  const fd = fs.openSync(p, 'r');
  try { fs.fsyncSync(fd); }
  catch (e) { if (!['EINVAL', 'ENOTSUP', 'ENOSYS'].includes(e.code)) throw e; diskNote(what, e); } // 有些網路碟沒有這個功能
  finally { fs.closeSync(fd); }
}
// 讀 JSON；沒有檔或壞掉就回 fallback
function readJSON(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
const HOME = os.homedir();
const DIR = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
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

// 安全重開正式.sh 先寫 data/restart-notice.json（幾點重開、為什麼），網頁頂端倒數；這次開機讀它判斷是「預告的重開」還是「當機重開」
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
  const rows = entries.map(e => ({ acct: e.a.id, sid: e.thread?.id || newId(e), born: e,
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
    if (!sessionId.test(sid) && !/^new-\d+(-\d+)?$/.test(sid)) return null;
    if (!batch.has(a.provider)) batch.set(a.provider, trialActivity(a.provider));
    const rows = await batch.get(a.provider);
    const hits = rows.filter(x => x.sid === sid || (x[a.provider] && isBorn(sid, x.born)));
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
const drafts = Object.create(null);
function register(provider, input, env = {}, registry = ACCOUNTS) {
  if (!accountId.test(input.id || '') || Object.hasOwn(ACCOUNTS, input.id)) throw new Error('帳號 ID 格式不符或重複');
  const args = input.args ?? [];
  if (!Array.isArray(args) || args.some(x => typeof x !== 'string')) throw new Error('帳號 args 須為字串陣列');
  const entry = { ...input, args, provider, cmd: executable(input.command), env };
  registry[entry.id] = entry;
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
function addCodexEntry(x, registry) {
  const home = localPath(x.home);
  if (!home) throw new Error('Codex 帳號 ' + x.id + ' 沒寫 home');
  return register('codex', { ...CODEX_BASE, deviceAuth: true, ...x, label: String(x.label || x.id), codexHome: home, extra: true }, { CODEX_HOME: home }, registry);
}
function addGeminiEntry(x, registry) {
  const home = localPath(x.home);
  if (!home) throw new Error('Gemini 帳號 ' + x.id + ' 沒寫 home');
  const e = register('gemini', { ...GEMINI_BASE, mcpConfigFile: undefined, settingsFile: undefined, loginFile: undefined, ...x,
    label: String(x.label || x.id), ghome: home, extra: true }, { HOME: home, [GEM_FILE_TOKEN]: '1' }, registry);
  e.brain = path.join(home, '.gemini', 'antigravity-cli', 'brain');
  return e;
}
for (const x of Array.isArray(_cxMore) ? _cxMore : []) addCodexEntry(x);
for (const x of Array.isArray(_gmMore) ? _gmMore : []) addGeminiEntry(x);
for (const x of CFG.setupAccounts || []) if (['codex','gemini'].includes(x.kind) && !ACCOUNTS[x.id]) stageAccount(x.kind,x);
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
// 帳號標頭只認從本機或 Tailscale 網址進來的：別的網站把網域指到 127.0.0.1、自己加標頭，也不算登入
const OWN_HOST = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$|^[a-z0-9.-]+\.ts\.net\.?(?::\d+)?$/i;
function authed(req) {
  if (directLocal(req)) return true;
  const h = req.headers;
  if (req.socket.remoteAddress === '127.0.0.1' && OWN_HOST.test(h.host || '') && allowedLogins.has(h['tailscale-user-login'])) return true;
  const m = (h.cookie || '').match(/(?:^|;\s*)bt=([a-f0-9]{64})/);
  return !!TOKEN && !!m && sameSecret(m[1], TOKEN);
}

// 設定中只在登入頁可見。正式 accounts 給派工腳本直接讀，驗完才能寫進去。
function stageAccount(kind, entry) {
  return (kind === 'codex' ? addCodexEntry : addGeminiEntry)(entry, drafts);
}
// ---------- HTTP ----------

function pipeSafe(st, res) { res.once?.('close',()=>st.destroy()); st.on('error', e => { console.log('讀檔出錯（已接住）', e.code || e.message); res.destroy(); }); return st.pipe(res); }
function send(res, code, obj, headers = {}) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': typeof obj === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
}
async function body(req) {

  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 800_000) throw new Error('太長'); chunks.push(c); } // 20 萬字 × 最多 4 位元組
  const s = Buffer.concat(chunks).toString('utf8');
  if (s.length > 200_000) throw new Error('太長');
  return s ? JSON.parse(s) : {};
}

export {
  ACCOUNTS, ACCTS, APP_NAME, BOOT, BRIDGE_BIN, CENV, CFG, CODEX, CODEX_HOME, CONFIG_FILE, DATA,
  DIR, GEMINI, GEMINI_MCP_OF, HOME, HOST, LEGACY_UPLOADS, LOGIN_PREFIX, PORT, PW, ROOT, SOCKDIR,
  SOCKET, SW, TMUX, TOKEN, TRIAL, TRIAL_NO, TRIAL_OWN, UPLOADS, WORKSPACES, accessible,
  addClaudeEntry, allowedLogins, authed, available, body, canLaunch, codexHomeOf, defaultAccount,
  defaultClaude, defaultWorkspace, directLocal, drafts, executable, gemBase, gemBrain,
  gemSettingsOf, localPath, loginFile, mainFirst, mainSetId, ofKind, pipeSafe, push, pwFile,
  readJSON, readOptional, recheckTrial, restartNotice, run, sameSecret, sameTrialPane, sectionOf,
  send, serveAsset, sessionId, sleep, stageAccount, trialBeforeExit, trialMarkOwn, trialResume,
  trialRows, trialSid, trialState, trialTarget, trialTargets, usableDir, validKey, workspaces,
  writeJSONAtomic
};
