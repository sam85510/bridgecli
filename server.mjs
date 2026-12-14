// BridgeCLI：讀取 CLI 對話存檔，並透過 tmux 操作同一台電腦上的對話。
import http from 'node:http';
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
  },
  codex: { enabled: 'auto', id: 'codex', command: 'codex', args: [], home: null },
  gemini: { enabled: 'auto', id: 'gemini', command: 'agy', args: [], brainDir: '~/.gemini/antigravity-cli/brain' },
  workspaces: [{ id: 'home', label: '家目錄', path: '~' }],
  workspaceRoot: '~',
  usage: { sources: [], auto: true },
  // 交接單：主視窗用 /handoff（bin/bridgecli-handoff new）寫單 → 網頁選誰接 → 寫結論 → 伺服器用 bridgecli-handoff send 傳回主視窗
  handoff: { tickets: { format: 'markdown-sidecar', directory: '~/.bridgecli/handoff', topicField: 'topic', fromField: 'from', resultSuffix: '.result.md', stateSuffix: '.state', takenSuffix: '.taken' }, toDesktop: [], fromDesktop: {} },
  push: { enabled: 'auto' },
  ui: { appName: 'BridgeCLI', hideTitlePrefixes: [], summaryStripPrefixes: [] },
  stt: { python: null, model: 'nvidia/nemotron-3.5-asr-streaming-0.6b', language: 'zh-CN', idleMinutes: 10 },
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
const UPLOADS = localPath(CFG.uploadDir) || path.join(DATA, 'uploads');
const LEGACY_UPLOADS = (CFG.legacyUploadDirs || []).map(localPath);
const ROOT = localPath(CFG.workspaceRoot);
const TMUX = executable(CFG.tmux.binary);
const SOCKDIR = path.resolve(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`);
const HOST = process.env.BRIDGE_TMUX || CFG.tmux.socketName;
if (!/^[a-zA-Z0-9_-]+$/.test(HOST)) throw new Error('tmux socket 名稱只允許英數、底線及連字號');
const SOCKET = path.join(SOCKDIR, HOST);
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
const CODEX = register('codex', { label: 'Codex', ...CFG.codex }, { CODEX_HOME });
const GEMINI = register('gemini', { label: 'Gemini', ...CFG.gemini });
const GBRAIN = localPath(GEMINI.brainDir);
function available(a) {
  if (!a || a.enabled === false) return false;
  return a.provider === 'claude' ? !!a.cmd || usableDir(a.cfg) : !!a.cmd;
}
const canLaunch = a => !!(TMUX && available(a) && a.cmd);
const X = CODEX.id, G = GEMINI.id;
const defaultClaude = () => canLaunch(ACCTS[CFG.claude.defaultAccountId]) ? CFG.claude.defaultAccountId : Object.keys(ACCTS).find(id => canLaunch(ACCTS[id]));
const defaultAccount = () => defaultClaude() || Object.keys(ACCOUNTS).find(id => canLaunch(ACCOUNTS[id]));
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
async function socketPanes(sock) {
  const { stdout } = await run(TMUX, ['-S', sock, 'list-panes', '-a', '-F', '#{session_name}|||#{pane_id}|||#{pane_pid}'], { timeout: 2000 });
  return stdout.split('\n').flatMap(line => {
    const [sess, pane, pid] = line.split('|||');
    if (!(+pid > 1) || [LOGIN_PREFIX, ...(CFG.tmux.hiddenSessionPrefixes || [])].some(prefix => sess.startsWith(prefix))) return [];
    return [{ sock, sess, pane, pid: +pid }];
  });
}
async function tmuxPanes() {
  if (!TMUX) return [];
  const extra = CFG.tmux.additionalSockets.map(localPath);
  // 終端機用 bridgecli-run 開的對話各有自己的 tmux 伺服器（名字開頭 bridgecli-run-），手機也看得到
  const prefixes = Array.isArray(CFG.tmux.scanSocketPrefixes) ? CFG.tmux.scanSocketPrefixes.filter(x => typeof x === 'string' && x) : [];
  if (CFG.tmux.scanSocketDirectory || prefixes.length) {
    for (const name of (await fsp.readdir(SOCKDIR).catch(() => [])).sort())
      if (CFG.tmux.scanSocketDirectory || prefixes.some(x => name.startsWith(x))) extra.push(path.join(SOCKDIR, name));
  }
  const sockets = [...new Set([SOCKET, ...extra])];
  const results = await Promise.all(sockets.map(sock => socketPanes(sock).catch(() => [])));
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
const tm = (t, args, opt = {}) => run(TMUX, ['-S', t.sock, ...args], { timeout: 3000, ...opt });
async function capture(t, lines = 40) {
  try { return (await tm(t, ['capture-pane', '-p', '-t', t.pane, '-S', String(-lines)])).stdout; } catch { return ''; }
}
// 只認終端機真的跳出選單的樣子；AI 回覆裡的「要不要…？」不算（12/7 誤判成等你）
const WAIT_RE = /[❯›]\s*1\.\s|^\s*>\s*1\.\s+Yes\b|Run this command\?|Requesting permission for|Esc to cancel|\(y\/n\)|^\s*[│|]?\s*(Do you want to|Would you like to|Allow [^\n]*\?)/m;
async function paste(t, text) {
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
const firstCache = new Map();
async function firstPrompt(file) {
  if (firstCache.has(file)) return firstCache.get(file);
  let v = '';
  try {
    const fh = await fsp.open(file, 'r');
    try { const buf = Buffer.alloc(256 * 1024); const { bytesRead } = await fh.read(buf, 0, buf.length, 0); const txt = buf.toString('utf8', 0, bytesRead); v = (parse(txt.slice(0, txt.lastIndexOf('\n') + 1)).find(i => i.r === 'me')?.t || '').replace(/\s+/g, ' ').slice(0, 40); }
    finally { await fh.close(); }
  } catch { }
  if (v) firstCache.set(file, v);
  return v;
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
const metaCache = new Map();
async function rolloutMeta(file) {
  if (metaCache.has(file)) return metaCache.get(file);
  try {
    // 第一行很長（內含整份系統說明），只取開頭 16KB 用字串找欄位
    const fh = await fsp.open(file, 'r'); const buf = Buffer.alloc(16384);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0); await fh.close();
    const head = buf.toString('utf8', 0, bytesRead);
    const g = k => jsonStr(head, k, false) ?? '';
    const m = { id: g('id') || g('session_id'), cwd: g('cwd'), originator: g('originator'), ts: Date.parse(g('timestamp')) };
    if (!m.id) return null;
    metaCache.set(file, m); return m;
  } catch { return null; }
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
async function procCwd(pid) {
  try { const { stdout } = await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], CENV); return unLsof((stdout.match(/^n(.*)$/m) || [])[1] || ''); } catch { return ''; }
}
function cliProcess(commandLine, entry, fallback) {
  const names = new Set([fallback, path.basename(entry.cmd || ''), ...(entry.processNames || [])]);
  const first = commandLine.split(/\s+/)[0];
  return names.has(path.basename(first)) || !!entry.cmd && commandLine.startsWith(entry.cmd + ' ');
}
// 每個程序的編號、開始時間、指令。Codex、Gemini 共用；清單刷新時只跑一次（ps 傳進來）
async function psWithStart() {
  const { stdout } = await run('ps', ['-axo', 'pid=,lstart=,command='], { maxBuffer: 8e6, ...CENV }); // 常駐 tmux 是中文語系，日期要英文才解析得了
  return stdout.split('\n').flatMap(l => {
    const m = l.match(/^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/);
    return m ? [{ pid: m[1], start: Date.parse(m[2]), cmd: m[3] }] : [];
  });
}
async function codexEntries(panes, kids, ps = psWithStart) {
  if (!available(CODEX) || !panes.length) return [];
  const tui = new Map(), daemons = [];
  for (const p of await ps()) {
    if (!cliProcess(p.cmd, CODEX, 'codex')) continue;
    if (/app-server/.test(p.cmd)) { daemons.push(p.pid); continue; }
    if (!/\sexec(\s|$)/.test(p.cmd)) tui.set(+p.pid, p.start);
  }
  const procs = [];
  for (const p of panes) {
    for (const d of descendants(kids, p.pid)) if (tui.has(d)) { procs.push({ pid: d, start: tui.get(d), t: p }); break; }
  }
  if (!procs.length) return [];
  let threads = [];
  if (daemons.length) {
    try {
      const { stdout: lo } = await run('lsof', ['-p', daemons.join(','), '-Fn'], { maxBuffer: 8e6, ...CENV });
      const files = [...new Set([...lo.matchAll(/^n(.*\/rollout-[^\n]*\.jsonl)$/gm)].map(m => unLsof(m[1])))];
      const root = path.join(CODEX_HOME, 'sessions') + path.sep;
      const realRoot = await fsp.realpath(path.join(CODEX_HOME, 'sessions')).catch(() => '');
      for (const f of files) {
        if (!f.startsWith(root) && (!realRoot || !f.startsWith(realRoot + path.sep))) continue;
        const m = await rolloutMeta(f);
        if (m && m.originator === 'codex-tui') threads.push({ ...m, file: f });
      }
    } catch { }
  }
  for (const p of procs) p.cwd = await procCwd(p.pid);
  procs.sort((a, b) => a.start - b.start);
  const out = [];
  for (const [i, p] of procs.entries()) {
    const rid = resumedCodex.get(p.t.sess);
    if (rid) {
      if (!rolloutPathCache.has(rid)) rolloutPathCache.set(rid, await findRollout(rid));
      const f = rolloutPathCache.get(rid);
      const later = threads.filter(th => th.cwd === p.cwd && th.ts >= p.start - 5000 && th.id !== rid).sort((a, b) => b.ts - a.ts)[0];
      if (later) { out.push({ ...p, thread: later }); continue; } // 重開後又開了新對話（/new）
      if (f) { out.push({ ...p, thread: { id: rid, file: f, cwd: p.cwd, ts: p.start } }); continue; }
    }
    const next = procs.slice(i + 1).find(q => q.cwd === p.cwd);
    const cand = threads.filter(th => th.cwd === p.cwd && th.ts >= p.start - 5000 && (!next || th.ts < next.start - 5000)).sort((a, b) => b.ts - a.ts)[0];
    out.push({ ...p, thread: cand || null });
  }
  return out;
}
async function codexList(panes, kids, ps) {
  const ents = await codexEntries(panes, kids, ps);
  return Promise.all(ents.map(async e => {
    let items = [];
    if (e.thread) try { items = await codexMessages(e.thread.file, 96 * 1024); } catch { }
    const scr = await capture(e.t, 14);
    const lastTalk = lastTalkOf(items);
    const busy = BUSY_RE.test(scr);
    const section = sectionOf(e.cwd);
    return {
      [listPane]: e.t, key: e.thread ? `${X}:${e.thread.id}` : `${X}:new-${e.pid}`, acct: X, kind: 'codex', acctLabel: CODEX.label,
      title: firstLine(items) || 'Codex 新對話',
      section,
      status: WAIT_RE.test(scr) ? 'wait' : busy ? 'busy' : 'idle', canType: true, where: '終端機',
      last: lastLine(lastTalk),
      mtime: e.thread ? (await fsp.stat(e.thread.file)).mtimeMs : e.start,
      ctx: e.thread ? await codexCtx(e.thread.file) : null,
    };
  }));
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
const gTrans = id => path.join(GBRAIN, id, '.system_generated', 'logs', 'transcript.jsonl');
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
async function gBrains(since) {
  const out = [];
  for (const id of await fsp.readdir(GBRAIN).catch(() => [])) {
    if (!sessionId.test(id)) continue;
    let st; try { st = await fsp.stat(path.join(GBRAIN, id)); } catch { continue; }
    if (st.birthtimeMs < since) continue;
    if (!fs.existsSync(gTrans(id))) continue;
    out.push({ id, born: st.birthtimeMs, file: gTrans(id) });
  }
  return out;
}
async function geminiEntries(panes, kids, ps = psWithStart) {
  if (!available(GEMINI) || !panes.length) return [];
  const agy = new Map();
  for (const p of await ps()) if (cliProcess(p.cmd, GEMINI, 'agy')) agy.set(+p.pid, p.start);
  const procs = [];
  for (const p of panes) for (const d of descendants(kids, p.pid)) if (agy.has(d)) { procs.push({ pid: d, start: agy.get(d), t: p }); break; }
  if (!procs.length) return [];
  procs.sort((a, b) => a.start - b.start);
  const brains = await gBrains(procs[0].start - 5000);
  for (const p of procs) p.cwd = await procCwd(p.pid);
  return procs.map((p, i) => {
    const next = procs[i + 1];
    const cand = brains.filter(b => b.born >= p.start - 2000 && (!next || b.born < next.start - 2000)).sort((a, b) => b.born - a.born)[0];
    if (cand) return { ...p, thread: cand };
    const rid = resumedGemini.get(p.t.sess);
    if (rid && fs.existsSync(gTrans(rid))) return { ...p, thread: { id: rid, file: gTrans(rid) } };
    return { ...p, thread: null };
  });
}
async function geminiList(panes, kids, ps) {
  const ents = await geminiEntries(panes, kids, ps);
  return Promise.all(ents.map(async e => {
    let items = [];
    if (e.thread) try { items = await geminiMessages(e.thread.file, 200 * 1024); } catch { }
    const scr = await capture(e.t, 14);
    const lastTalk = lastTalkOf(items);
    // 額度用完的字只在最後一句是使用者說的（或還沒對話）時才用得到，才多抓一次畫面
    const qt = !lastTalk || lastTalk.r === 'me' ? gQuota(await capture(e.t, 40)) : '';
    const row = {
      [listPane]: e.t, key: e.thread ? `${G}:${e.thread.id}` : `${G}:new-${e.pid}`, acct: G, kind: 'gemini', acctLabel: GEMINI.label,
      title: firstLine(items) || 'Gemini 新對話',
      section: sectionOf(e.cwd), canType: true, where: '終端機',
      mtime: e.thread ? (await fsp.stat(e.thread.file)).mtimeMs : e.start,
    };
    if (qt) return { ...row, status: 'idle', last: '⚠ ' + qt };
    return {
      ...row, status: WAIT_RE.test(scr) ? 'wait' : GEM_BUSY.test(scr) ? 'busy' : 'idle',
      last: lastLine(lastTalk),
    };
  }));
}

// ---------- 清單 ----------
const hasPrefix = (text, prefixes) => (prefixes || []).some(prefix => String(text || '').startsWith(prefix));
const hidden = j => (j.kind && j.kind !== 'interactive') ||
  hasPrefix(j.name, CFG.ui.hideTitlePrefixes) ||
  (j.nameSource === 'derived' && hasPrefix(j.name, CFG.ui.hideDerivedTitlePrefixes));
const listPane = Symbol('tmux pane');
const originalKey = Symbol('對話存檔代號');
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
async function claudeCtx(file) {
  try {
    const lines = (await cachedTail(file, 400 * 1024)).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i]; if (!l.includes('"usage"') || !l.includes('"assistant"')) continue;
      let d; try { d = JSON.parse(l); } catch { continue; }
      const m = d.message || {}, u = m.usage; if (!u || d.isSidechain) continue;
      const used = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      if (!used) continue;
      const win = /haiku-4|claude-3/.test(m.model || '') ? 200000 : 1000000; // 現在的模型都是 100 萬（claude-api 參考表 2026-11）
      // 實際自動整理常比上限早（這台看到 23–37 萬就整理）：用這個對話上一次自動整理時的量當「快滿了」的線
      return { used, win, at: await lastCompact(file) };
    }
  } catch { }
  return null;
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
async function codexCtx(file) {
  try {
    const lines = (await readTail(file, 200 * 1024)).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"token_count"')) continue;
      let d; try { d = JSON.parse(lines[i]); } catch { continue; }
      const info = d.payload && d.payload.info; if (!info || !info.last_token_usage) continue;
      return { used: info.last_token_usage.input_tokens + (info.last_token_usage.output_tokens || 0), win: info.model_context_window || 0 };
    }
  } catch { }
  return null;
}
// 讀各帳號 sessions/*.json（正在跑的 Claude 對話）。alive＝只留程序還活著的
async function claudeSessionFiles(alive, ids = Object.keys(ACCTS)) {
  const out = [];
  for (const acct of ids) {
    const dir = path.join(ACCTS[acct].cfg, 'sessions');
    for (const f of await fsp.readdir(dir).catch(() => [])) {
      if (!f.endsWith('.json')) continue;
      let j; try { j = JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8')); } catch { continue; }
      if (!j) continue;
      if (alive) try { process.kill(j.pid, 0); } catch { continue; }
      out.push({ acct, j });
    }
  }
  return out;
}
async function listSessions() {
  const [panes, kids] = await Promise.all([tmuxPanes(), psChildren()]);
  const sessions = (await claudeSessionFiles(true)).filter(({ j }) => !hidden(j));
  const pidToPane = new Map();
  for (const p of panes) for (const d of descendants(kids, p.pid)) pidToPane.set(d, p);
  const out = await Promise.all(sessions.map(async ({ acct, j }) => {
    const t = pidToPane.get(j.pid) || null;
    const file = await transcriptPath(acct, j.sessionId, j.cwd);
    let last = '', firstMe = '', mtime = j.updatedAt || 0, ctx = null, named = '', ask = false;
    if (file) {
      ctx = await claudeCtx(file);
      // 對話自己改的名字（寫進紀錄的 customTitle）優先，CLI 自動取的「proj-38」這種不算
      try { named = jsonStr(await cachedTail(file, 400 * 1024), 'customTitle') ?? ''; } catch { }
      try {
        const items = await messages(file, 96 * 1024);
        const lastTalk = lastTalkOf(items);
        last = lastLine(lastTalk);
        // AI 最後一則在問你（有「要你回了才能往下做」或結尾是問句）＝等你回
        ask = !!lastTalk && lastTalk.r !== 'me' && /要你回了才能往下做|[？?]\s*$/.test(String(lastTalk.t || '').trim().slice(-400));
        firstMe = (await firstPrompt(file)) || items.find(i => i.r === 'me')?.t.slice(0, 40) || '';
        mtime = Math.max(mtime, (await fsp.stat(file)).mtimeMs);
      } catch { }
    }
    let wait = false;
    if (t) wait = WAIT_RE.test((await capture(t, 14)).split('\n').slice(-14).join('\n'));
    const section = sectionOf(j.cwd);
    return {
      [listPane]: t, key: `${acct}:${j.sessionId}`, acct, kind: 'claude', acctLabel: ACCTS[acct].label,
      title: renameWant()[j.sessionId] || (j.name && !/^[\w.-]+-\d+$/.test(j.name) ? j.name : '') || named || firstMe.replace(/\s+/g, ' ') || j.name || '（還沒取名）', section,
      status: wait ? 'wait' : (j.status === 'busy' ? 'busy' : ask ? 'ask' : 'idle'),
      canType: !!t, where: t ? '終端機' : (j.entrypoint === 'claude-desktop' ? '桌面 App' : '其他'),
      last, mtime, ctx,
    };
  }));
  // 還沒自動整理過的對話：拿這台其他對話整理時的量（取中間值）當估計
  const ats = out.map(s => s.ctx && s.ctx.at).filter(Boolean).sort((a, b) => a - b);
  if (ats.length) { const est = ats[Math.floor(ats.length / 2)]; for (const s of out) if (s.ctx && !s.ctx.at) s.ctx.est = est; }
  // 同一個 sessionId 可能有兩筆（重開），留最新
  let psRows = null; // Codex、Gemini 共用同一次 ps；失敗就不留，下一個自己再跑
  const ps = () => psRows ||= psWithStart().catch(e => { psRows = null; throw e; });
  out.push(...await codexList(panes, kids, ps).catch(e => { console.error('codex', e); return []; }));
  out.push(...await geminiList(panes, kids, ps).catch(e => { console.error('gemini', e); return []; }));
  const seen = new Map();
  for (const s of out) if (!seen.has(s.key) || seen.get(s.key).mtime < s.mtime) seen.set(s.key, s);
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
async function findRollout(id) {
  if (!sessionId.test(id)) return null;
  try { const { stdout } = await run('find', [path.join(CODEX_HOME, 'sessions'), '-name', `rollout-*${id}.jsonl`], { timeout: 5000 }); return stdout.split('\n')[0] || null; } catch { return null; }
}
// key -> {acct, j, tmux}
// 送字進對話：Claude 忙的時候也直接送，它會在做事中途讀到；Codex、Gemini 照舊排隊
// 它停在選單（要不要允許）時不能直接貼，Enter 會替你按下選項 → 先排隊，選完再送
async function deliver(key, text) {
  const s = await findSession(key);
  if (!s?.t) return { error: '這個對話不能從這裡打字' };
  const scr = await capture(s.t, 14);
  if ((queue.get(key) || []).length || WAIT_RE.test(scr) || ((s.codex || s.gemini) && (s.gemini ? GEM_BUSY : BUSY_RE).test(scr))) {
    const m = { id: crypto.randomBytes(4).toString('hex'), text, at: Date.now() };
    if (!queue.has(key)) queue.set(key, []);
    queue.get(key).push(m);
    return { queued: m.id };
  }
  await paste(s.t, text);
  return { ok: true };
}
// 出錯自動通知管理視窗（notify.managerTitle：標題含這段字、能打字的對話）；同一件事一小時只通知一次
const NOTIFIED = new Map();
async function notifyManager(sig, text) {
  const want = CFG.notify?.managerTitle;
  if (!want || Date.now() - (NOTIFIED.get(sig) || 0) < 3600e3) return;
  NOTIFIED.set(sig, Date.now());
  try {
    const m = (await listSessions()).find(x => x.canType && String(x.title || '').includes(want));
    if (!m) return console.log('通知管理視窗：找不到標題含「' + want + '」的對話');
    const r = await deliver(m.key, '【BridgeCLI 自動回報】' + text);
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
async function findSession(key) {
  const [acct, sid] = String(key).split(':');
  if (!available(ACCOUNTS[acct])) return null;
  if (sid?.startsWith('schedule-')) return findScheduledSession(key);
  if (acct === X || acct === G) {
    const gem = acct === G, flag = gem ? { gemini: true } : { codex: true };
    const [panes, kids] = await Promise.all([tmuxPanes(), psChildren()]);
    const e = (await (gem ? geminiEntries : codexEntries)(panes, kids)).find(e => (e.thread ? e.thread.id : 'new-' + e.pid) === sid);
    if (e) return { acct, sid, ...flag, file: e.thread?.file || null, t: e.t, j: { status: 'live' } };
    // 已經關掉的：找存檔只讀
    if (!gem) return { acct, sid, codex: true, file: await findRollout(sid), t: null, j: null };
    if (!sessionId.test(sid || '')) return null;
    return { acct, sid, gemini: true, file: fs.existsSync(gTrans(sid)) ? gTrans(sid) : null, t: null, j: null };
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
  if (Date.now() - oldCache.at < 30e3 && oldCache.data) return oldCache.data.filter(inactive);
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
    rows.push({ key, acct: o.acct, kind: 'claude', title, cwd, section: sectionOf(cwd),
      mtime: o.mtime, last: last ? summary(last.t, 60) : '',
      resumeAccounts: await claudeResumeTargets(o.acct, o.sid, cwd) });
  }
  // Codex：7 天內在終端機聊過的
  if (available(CODEX)) try {
    const { stdout } = await run('find', [path.join(CODEX_HOME, 'sessions'), '-name', 'rollout-*.jsonl', '-mtime', '-7'], { timeout: 5000 });
    const fsx = stdout.split('\n').filter(Boolean);
    const metas = [];
    for (const f of fsx) { const m = await rolloutMeta(f); if (m && m.originator === 'codex-tui') metas.push({ ...m, file: f, mtime: (await fsp.stat(f)).mtimeMs }); }
    metas.sort((a, b) => b.mtime - a.mtime);
    for (const m of metas.slice(0, 20)) {
      const items = await codexMessages(m.file, 200 * 1024).catch(() => []);
      const me = items.find(i => i.r === 'me'); if (!me) continue;
      const last = [...items].reverse().find(i => i.r === 'ai');
      const section = sectionOf(m.cwd);
      rows.push({ key: `${X}:${m.id}`, kind: 'codex', title: me.t.replace(/\s+/g, ' ').slice(0, 40), cwd: m.cwd, section, mtime: m.mtime, resumeAccounts: canLaunch(CODEX) && usableDir(m.cwd) ? [X] : [], last: last ? last.t.replace(/\s+/g, ' ').slice(0, 60) : '' });
    }
  } catch { }
  // Gemini 存檔缺工作目錄，續接使用設定的工作目錄。
  if (available(GEMINI)) try {
    const gs = [];
    for (const g of await gBrains(0)) { const st = await fsp.stat(g.file).catch(() => null); if (st && st.mtimeMs >= cut) gs.push({ ...g, mtime: st.mtimeMs }); }
    gs.sort((a, b) => b.mtime - a.mtime);
    for (const g of gs.slice(0, 20)) {
      const items = await geminiMessages(g.file, 300 * 1024).catch(() => []);
      const me = items.find(i => i.r === 'me'); if (!me || hasPrefix(me.t, CFG.history?.geminiSkipPrefixes) || (CFG.history?.geminiSkipContains || []).some(x => me.t.slice(0, 40).includes(x))) continue;
      const last = [...items].reverse().find(i => i.r === 'ai');
      const cwd = localPath(GEMINI.resumeCwd) || defaultWorkspace()?.path;
      rows.push({ key: `${G}:${g.id}`, kind: 'gemini', title: me.t.replace(/\s+/g, ' ').slice(0, 40), cwd, section: '', mtime: g.mtime, resumeAccounts: canLaunch(GEMINI) && usableDir(cwd) ? [G] : [], last: last ? last.t.replace(/\s+/g, ' ').slice(0, 60) : '' });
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
async function killManaged(t) {
  if (t.sock !== SOCKET) return;
  const identity = await ownSession(t);
  const id = identity.split('|')[0];
  if (managedSessions()[id] !== identity) return;
  await tm(t, ['kill-session', '-t', id]);
  const sessions = managedSessions();
  if (sessions[id] === identity) {
    delete sessions[id];
    saveManaged(sessions);
  }
  return true;
}
// 終端機的電腦控制：這個帳號同意過（computerUseChoices 有 on），新資料夾開對話前也幫它在那個資料夾打開
// （Claude 的電腦控制是一個資料夾一個開關，交接網頁會開到客戶子資料夾，不先開就沒有）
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
// 交接網頁的對話會一直開著，所以：鎖住的對話這輪做完、停超過 2 分鐘（沒在做事、沒在等按允許），就幫它放開，別的對話就能用；
// 它自己下次要用時會再拿一次（被別人拿走就等對方做完）。
const TTYOFF = new Map(); // 每個打開的 CLI 畫面往上捲了幾行（12/9）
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
// 交接程式被重開時，開到一半的對話沒人接著貼第一句、也不會回「好了」。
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
// 開新對話時清掉，不然新加的帳號第一次開就被當成主帳。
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
  const argv = options.argv || [a.cmd, ...a.args, ...chromeArgs(a, args), ...args];
  const launchEnv = { ...inheritedIdentity(), ...a.env, ...options.env, BRIDGE_PORT: String(PORT), BRIDGE_CONFIG: CONFIG_FILE,
    PATH: [path.dirname(BRIDGE_BIN), process.env.PATH || ''].join(path.delimiter) };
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
      const sessions = managedSessions();
      sessions[id] = [id, created, session, pane].join('|');
      saveManaged(sessions);
    } catch (err) { console.error('無法記錄 tmux 工作階段：', err.message); }
  }
  if (!id || !pane || !(Number(pid) > 1)) throw new Error('tmux 未回傳有效的工作階段');
  return { t: { ...t, sessionId: id }, pid: Number(pid) };
}
// 交接網頁的標題要跟桌面一樣。claude 終端機自己記著開窗時的名字，會蓋掉紀錄裡改的名，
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
    if (!j) { if (Date.now() - (renameTried.get(sid) || 0) > 6 * 3600e3) renameDone(sid); continue; } // 對話不在跑了：留著給清單顯示，久了才清
    if (j.name === title) { renameDone(sid); continue; }
    if (Date.now() - (renameTried.get(sid) || 0) < 30000) continue;
    const s = await findSession(`${acct}:${sid}`).catch(() => null);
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
      let asking = 0;
      for (let i = 0; i < 90 + asking; i++) {
        await sleep(1000);
        try { await run(TMUX, ['-S', t.sock, 'has-session', '-t', name]); } catch { throw new Error("can't find session"); }
        const scr0 = await capture(t, 30);
        // 在問人（信任資料夾、要不要允許…）：網頁卡片上直接看畫面、按選項；等人按的時間不算逾時（最多等 30 分鐘）
        const askNow = /trust|信任/i.test(scr0) || WAIT_RE.test(scr0.split('\n').slice(-16).join('\n'));
        if (askNow && !(acct !== X && acct !== G && /Esc to close/i.test(scr0) && !/trust|信任/i.test(scr0))) {
          if (asking < 1800) asking++;
          pending.set(name, { state: /trust|信任/i.test(scr0) ? '在問要不要信任這個資料夾，按「看畫面」選' : '在問你一件事，按「看畫面」回答', ask: true, at: Date.now() });
          continue;
        }
        if (acct === X || acct === G) {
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
        if (found && i >= 2) {
          await sleep(1500);
          if (text) await paste(t, text);
          const j = JSON.parse(fs.readFileSync(path.join(ACCTS[acct].cfg, 'sessions', found + '.json'), 'utf8'));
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
    (async () => {
      if (delay) await sleep(delay); // 先讓 AI 把這句回完，再請它離開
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
      const { stdout } = await run(argv[0], argv.slice(1), { timeout: 180000 });
      status((stdout.trim().split('\n').pop() || '送出了').slice(0, 100));
    })().catch(err => status(('失敗，' + err.message).slice(0, 100)));
    return { name };
}
async function closeTask(s, key, force = false) {
  if (!s?.t) throw new Error('這個對話不能從這裡收');
  if (force) {
    if (!await killManaged(s.t)) throw new Error('無法確認是這裡開的終端機對話');
  } else {
    await paste(s.t, (s.codex || s.gemini) ? '/quit' : '/exit');
    if (!s.schedule) setTimeout(() => killManaged(s.t).catch(() => {}), 4000);
  }
  queue.delete(key);
}

// ---------- AI 自己改名、自己歸分區（bridgecli 小工具打進來；角色機在沒有桌面 App 時用）----------
const TITF = path.join(DATA, 'titles.json');
const PINF = path.join(DATA, 'pins.json');
function webPins() { let t; try { t = fs.readFileSync(PINF, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } return JSON.parse(t); } // 壞掉就報錯、不當成空的（免得蓋掉）
function webPinsSafe() { try { return webPins(); } catch { return {}; } }
function webTitles() { return readJSON(TITF); }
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
  if (b.op === 'title') {
    if (!v) throw new Error('名稱不能空著');
    const t = webTitles(); t[key] = v.slice(0, 80);
    fs.mkdirSync(path.dirname(TITF), { recursive: true }); fs.writeFileSync(TITF, JSON.stringify(t, null, 1));
    return { ok: true, key, title: t[key] };
  }
  if (b.op === 'todesk') { // 12/9：終端機沒有電腦控制，要用時 AI 自己跑 `bridgecli 送回電腦`
    const s = await findSession(key);
    if (!s?.t) throw new Error('這個對話不是交接網頁開的終端機，本來就在桌面');
    const r = await sendToDesktop(s, 5000);
    return { ok: true, key, ...r };
  }
  if (b.op === 'close') { // 12/9：交接網頁開的終端機對話自己打 /收，等它回完這句再收（跟網頁「收起對話」一樣）
    const s = await findSession(key);
    if (!s?.t) throw new Error('這個對話不是交接網頁開的終端機，不能從這裡收');
    CLOSING.set(key, Date.now());
    setTimeout(() => closeTask(s, key).catch(e => console.log('bridgecli 收 失敗', key, e.message)), 5000);
    return { ok: true, key };
  }
  if (b.op === 'section') {
    if (v && !(await secOrder()).includes(v)) await editSecs({ op: 'add', name: v });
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
    const loggedIn = a.provider === 'claude' ? jsonHas(a.loginFile, 'oauthAccount')
      : fs.existsSync(a.provider === 'codex' ? path.join(CODEX_HOME, 'auth.json') : localPath(GEMINI.loginFile || '~/.gemini/oauth_creds.json'));
    return { id: a.id, label: a.label, kind: a.provider, installed: !!a.cmd, loggedIn, phoneOK: canLaunch(a) && a.provider !== 'codex', localOK: canLaunch(a) };
  });
}
// ---------- 共用 Chrome（Playwright 擴充）----------
// 各帳號接同一個 Chrome 人員：不用每個帳號各自登入 Chrome 擴充。帳號可以個別關掉（關掉的只用自己原本的瀏覽器工具）。
const PW_EXT_ID = 'mmlmfjhmonkocbjadbfplnigmagldckm';
const CHROME_DATA = process.platform === 'darwin' ? path.join(HOME, 'Library/Application Support/Google/Chrome') : path.join(HOME, '.config/google-chrome');
function sharedCfg() {
  const sc = { enabled: false, profile: 'Default', name: 'shared-chrome', token: '', tokenFile: '', off: [], replace: {}, ...(CFG.browser?.shared || {}) };
  if (!sc.token && sc.tokenFile) sc.token = readOptional(localPath(sc.tokenFile)).trim();
  return sc;
}
const chromeProfileName = dir => readJSON(path.join(CHROME_DATA, 'Local State')).profile?.info_cache?.[dir]?.name || dir;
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
const GEMINI_MCP = () => localPath(GEMINI.mcpConfigFile || '~/.gemini/config/mcp_config.json');
function tomlSections(text) {
  const out = {};
  let cur = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^\s*\[mcp_servers\.("?)([^"\].]+)\1(\.env)?\]\s*$/);
    if (h) { cur = h[3] ? null : (out[h[2]] = { enabled: true }); continue; }
    if (/^\s*\[/.test(line)) { cur = null; continue; }
    if (cur && /^\s*enabled\s*=\s*false/.test(line)) cur.enabled = false;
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
function codexToml() { return readOptional(path.join(CODEX_HOME, 'config.toml')); }
// 每家現在接了哪些工具（照設定檔讀，不用開對話）
function toolsOf(a) {
  const sc = sharedCfg(), list = [];
  if (a.provider === 'claude') {
    for (const n of Object.keys(claudeMcp(a))) list.push(n);
    const wrapper = readOptional(a.cmd);
    if (a.args.includes('--chrome') || /--chrome\b/.test(wrapper) || chromeArgs(a, []).length) list.push('Claude in Chrome');
  } else if (a.provider === 'codex') {
    for (const [n, v] of Object.entries(tomlSections(codexToml()))) if (v.enabled) list.push(n);
  } else {
    for (const n of Object.keys(readJSON(GEMINI_MCP()).mcpServers || {})) list.push(n);
  }
  return [...new Set(list)].map(n => ({ name: n === sc.name ? '共用 Chrome' : n, shared: n === sc.name }));
}
const MODE_ZH = { default: '每次都問', acceptEdits: '改檔不問', plan: '只規劃不動手', bypassPermissions: '全部自動（不問）', auto: '自動判斷', dontAsk: '不問（只用允許清單）' };
function permOf(a, live) {
  const wrapper = readOptional(a.cmd), argv = [...a.args, wrapper].join(' ');
  if (a.provider === 'claude') {
    const set = readJSON(path.join(a.cfg, 'settings.json')).permissions || {};
    const flag = argv.match(/--permission-mode[ =](\w+)/)?.[1];
    const base = /--dangerously-skip-permissions/.test(argv) ? 'bypassPermissions' : flag || set.defaultMode || 'default';
    return { mode: live || MODE_ZH[base] || base, allow: (set.allow || []).length, deny: (set.deny || []).length };
  }
  if (a.provider === 'codex') {
    const top = codexToml().split(/\n\s*\[/)[0];
    const ap = top.match(/^\s*approval_policy\s*=\s*"([^"]+)"/m)?.[1] || 'on-request';
    const sb = top.match(/^\s*sandbox_mode\s*=\s*"([^"]+)"/m)?.[1] || 'workspace-write';
    const AP = { never: '全部自動（不問）', 'on-request': '要時才問', 'on-failure': '失敗才問', untrusted: '每次都問' };
    const SB = { 'danger-full-access': '整台電腦都能動', 'workspace-write': '只能改工作資料夾', 'read-only': '只能讀' };
    return { mode: /--dangerously-bypass|--yolo/.test(argv) ? '全部自動（不問）' : AP[ap] || ap, sandbox: SB[sb] || sb };
  }
  const set = readJSON(localPath('~/.gemini/antigravity-cli/settings.json'));
  return { mode: /--dangerously-skip-permissions/.test(argv) ? '全部自動（不問）' : (argv.match(/--mode[ =]([\w-]+)/)?.[1] || '每次都問'),
    sandbox: set.enableTerminalSandbox ? '終端機有沙盒' : '終端機沒沙盒', allow: (set.permissions?.allow || []).length };
}
function acctInfo(a, live) {
  const st = cliStatus().find(x => x.id === a.id) || {};
  return { id: a.id, label: a.label, kind: a.provider, loggedIn: !!st.loggedIn, canLaunch: canLaunch(a), perm: permOf(a, live), tools: toolsOf(a),
    shared: { on: sharedOn(a), ready: sharedReady() } };
}
// 把共用 Chrome 寫進（或拿掉）每家自己的設定檔；只有內容不同時才動，動之前留一份 .bak
let sharedBusy = false;
async function syncSharedChrome() {
  if (sharedBusy) return [];
  sharedBusy = true;
  const done = [];
  try {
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
          const file = path.join(CODEX_HOME, 'config.toml'), old = codexToml();
          let text = tomlDrop(old, sc.name);
          if (want) { for (const n of sc.replace?.codex || []) text = tomlDrop(text, n); text = text.replace(/\s*$/, '\n') + tomlServer(sc.name, srv); }
          if (text.trim() === old.trim()) continue;
          await fsp.writeFile(file + '.bak-' + APP_NAME, old, { mode: 0o600 });
          await fsp.writeFile(file + '.tmp', text, { mode: 0o600 }); await fsp.rename(file + '.tmp', file);
        } else {
          const file = GEMINI_MCP(), old = readJSON(file), j = { ...old, mcpServers: { ...(old.mcpServers || {}) } };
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
  const an = new Set(a.tools.map(x => x.name)), bn = new Set(b.tools.map(x => x.name));
  const lost = [...an].filter(n => !bn.has(n)), gain = [...bn].filter(n => !an.has(n));
  if (lost.length) notes.push({ t: '換過去就沒有：' + lost.join('、') });
  if (gain.length) notes.push({ t: '換過去多了：' + gain.join('、') });
  if (b.shared.on && !b.shared.ready) notes.push({ t: `共用 Chrome 還沒接好（Chrome「${chromeProfileName(sharedCfg().profile)}」還沒裝 Playwright 擴充），瀏覽器先用它自己的` });
  if (!b.shared.on && sharedCfg().enabled) notes.push({ t: `${b.label} 設成不共用 Chrome` });
  return { from: a, to: b, notes, ok: !notes.some(n => n.bad) };
}
const SWITCH_DIR = path.join(DATA, 'switch');
async function switchTask(b) {
  const p = await switchPreview(b.key, String(b.to || ''));
  if (!p.ok) throw new Error(p.notes.filter(n => n.bad).map(n => n.t).join('；'));
  const s = await findSession(b.key);
  const list = await listSessions();
  const me = list.find(x => x.key === b.key);
  const title = me?.title || '原本那個對話';
  const cwd = [s.j?.cwd, me?.cwd, defaultWorkspace()?.path].find(usableDir);
  if (!cwd) throw new Error('讀不到工作目錄');
  let ctx = await recentContext(s);
  if (!ctx && s.t) { try { ctx = '（終端機畫面）\n' + (await capture(s.t, 80)).replace(/\s+$/, '').slice(-4000); } catch { } }
  if (!ctx) throw new Error('讀不到這個對話的內容，換不過去');
  await fsp.mkdir(SWITCH_DIR, { recursive: true });
  const f = path.join(SWITCH_DIR, `${stamp()} ${crypto.randomBytes(3).toString('hex')} ${p.from.label}到${p.to.label}.md`);
  const more = String(b.note || '').trim();
  await fsp.writeFile(f, `# 換家接手：${title}

這個對話原本在 ${p.from.label}，${CFG.delegation?.userLabel || '使用者'}手動換到 ${p.to.label} 接著做。

## 換過來之後跟原本不一樣的地方
${p.notes.map(n => '- ' + n.t).join('\n') || '- 沒有差別'}

## 原本那個對話最近在聊什麼
${ctx}
${more ? `\n## 換過來時交代的話\n${more}\n` : ''}`);
  const prompt = `請用繁體中文。這個對話是從〈${title}〉（原本用 ${p.from.label}）換到你這邊接著做的。先讀這張單：${f}，看懂前因後果、還有換過來後權限和工具跟原本哪裡不同，然後用兩三句跟${CFG.delegation?.userLabel || '使用者'}說你接到哪、下一步要做什麼，等他說好再動手。`;
  const r = await newTask(p.to.id, '', prompt, { cwd, label: '換家' });
  return { ...r, ticket: f };
}
const loginPanes = new Map();
async function loginStart(id, local) {
  const a = ACCOUNTS[id];
  if (!canLaunch(a) || (a.provider === 'codex' && !local)) throw new Error('這個帳號目前無法從網頁登入');
  const name = `${LOGIN_PREFIX}${id}-${crypto.randomBytes(6).toString('hex')}`;
  const command = a.loginCommand ? executable(a.loginCommand) : a.cmd;
  if (!command) throw new Error('找不到登入指令');
  const loginArgs = a.loginArgs || (a.provider === 'codex' ? [...a.args, 'login'] : a.args);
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
const SHARE_ALWAYS = ['projects', 'agents', 'commands', 'skills']; // 主帳沒有就先開空資料夾，之後主帳加的東西兩邊都看得到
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
    fs.rmSync(dir, { recursive: true, force: true }); // 只刪剛開的資料夾；裡面的連結刪掉不會動到主帳
    throw e;
  }
  oldCache.at = 0;
  return { id, label, dir: tildify(dir), shared: share ? main.label : null, linked };
}

// ---------- HTTP ----------
function send(res, code, obj, headers = {}) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'content-type': typeof obj === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
}
async function body(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 200_000) throw new Error('太長'); }
  return s ? JSON.parse(s) : {};
}
const b_key = u => u.searchParams.get('key');
const pendT = new Map();
const KEYS = { '1': '1', '2': '2', '3': '3', esc: 'Escape', enter: 'Enter', up: 'Up', down: 'Down', tab: 'Tab', btab: 'BTab' };
const CMDS = new Set(['/model opus', '/model sonnet', '/model haiku', '/model', '/compact', '/clear', '/usage', '/status', '/context']);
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
function codexUsage() {
  const root = path.join(CODEX_HOME, 'sessions');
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
const usageSources = () => (CFG.usage.sources.length ? CFG.usage.sources : autoUsageSources()).filter(source => source.codex ||
  (source.file ? accessible(localPath(source.file)) : !!executable(source.argv?.[0])) &&
  (source.requires || []).every(file => accessible(localPath(file))));
async function usage() {
  if (Date.now() - usageCache.at < 60e3 && usageCache.data) return usageCache.data;
  const rows = await Promise.all(usageSources().map(async source => {
    try {
      if (source.codex) return [source.label, codexUsage()];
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
  return data;
}

// ---------- 排隊訊息 ----------
const queue = new Map(); // key -> [{id, text, at}]
const CLOSING = new Map(); // key -> 按關閉的時間（清單標「關閉中」）
const BUSY_RE = /esc to interrupt|Working \(/i;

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
    if (seenProjects.has(real)) continue; // 副帳的 projects 可能是連到主帳同一個資料夾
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
// 在交接網頁裡直接看頁面：只給發布紀錄裡、電腦上還在的那份檔，用沙盒擋住它碰交接網頁本身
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
  const scheduled = await Promise.all([...byPane.values()].map(async ({ r, t }) => {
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
  }));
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
  const read = readerFor(r.acct === X, r.acct === G);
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
    if (!arr.length) { queue.delete(key); continue; }
    const s = await findSession(key).catch(() => null);
    if (!s?.t) { if (s && !s.j) queue.delete(key); continue; }
    const scr = await capture(s.t, 14);
    const busyBlocks = s.codex || s.gemini || s.schedule; // Claude 忙的時候也能插話（12/9），只要不是停在選單
    if ((busyBlocks && (s.gemini ? GEM_BUSY : BUSY_RE).test(scr)) || (s.schedule ? scheduledWait(scr) : WAIT_RE.test(scr))) continue;
    const m = arr.shift();
    await paste(s.t, m.text).catch(e => console.error('排隊送出失敗', e.message));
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
async function spawnTask(b) {
  const s = await findSession(b.key);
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
    const ps = await findSession(j.parent).catch(() => null);
    j.sentAt = st.mtimeMs;
    if (!ps?.t) { j.state = '原本那個對話已經關了，結論留在檔案'; }
    else {
      const txt = (await fsp.readFile(out, 'utf8')).trim();
      const msg = `（你這邊分出去做的〈${j.task.slice(0, 40)}〉做完了，下面是它交回來的結論。看完用一兩句跟${CFG.delegation?.userLabel || '使用者'}講重點，再接著原本的事。）\n\n${txt.slice(0, 3000)}${txt.length > 3000 ? '\n…（太長截斷）' : ''}\n\n全文：${out}`;
      if (!queue.has(j.parent)) queue.set(j.parent, []);
      queue.get(j.parent).push({ id: crypto.randomBytes(4).toString('hex'), text: msg, at: Date.now() });
      j.state = '已排進原本那個對話';
      console.log('分出去做 結論送回', j.parent, n);
    }
    await fsp.writeFile(jf, JSON.stringify(j, null, 1));
  }
}

// ---------- 推播：終端機裡的對話做完、或在等你按 ----------
const lastState = new Map();
let watchReady = false;
async function watch() {
  try {
    const list = push ? (await listSessions()).filter(x => x.canType) : [];
    for (const x of list) {
      const prev = lastState.get(x.key);
      lastState.set(x.key, x.status);
      if (prev === x.status || ((!watchReady || !prev) && !(x.scheduled && x.status === 'wait'))) continue;
      let body = null;
      if (x.status === 'wait') body = '在等你決定（要不要允許）';
      else if (prev === 'busy' && (x.status === 'idle' || x.status === 'ask')) body = (x.status === 'ask' ? '在問你：' : '做完了：') + (x.last || '').slice(0, 60);
      if (body) {
        const who = x.kind === 'codex' ? 'Codex' : x.kind === 'gemini' ? 'Gemini' : x.acctLabel;
        push.sendToAll({ title: `${who}｜${x.title}`.slice(0, 60), body, key: x.key, url: '/#' + encodeURIComponent(x.key) })
          .then(r => console.log('推播', x.key, x.status, r.map(y => y.status).join(','))).catch(e => console.error('推播失敗', e.message));
      }
    }
    for (const key of lastState.keys()) {
      if (key.includes(':schedule-') && !list.some(x => x.key === key)) lastState.delete(key);
    }
    watchReady = true;
    await checkSpawns().catch(e => console.error('分出去做', e.message));
    await checkTickets().catch(e => console.error('交接單', e.message));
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
  return (TICKETS.accounts || Object.keys(ACCOUNTS)).filter(id =>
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
    defaultWorkspaceId: defaultWorkspace()?.id || null,
    workspaces: workspaces().map(({ id, label }) => ({ id, label })),
    scheduleModes: SCHEDULE_MODES,
    artifacts: true,
    stt: !!sttPython(),
    sttInfo: sttState(),
    usage: usageSources().length > 0,
    tickets: ticketDir() ? { accountIds: ticketIds, defaultAccountId: ticketIds.includes(TICKETS.defaultAccountId)
      ? TICKETS.defaultAccountId : ticketIds[0] || null, help: TICKETS.help || (TICKET_BUILTIN ? '聊完說「寫交接」，結論會自動傳回主視窗。' : '') } : null,
    push: !!push,
    pushTest: !!push && CFG.push.testMode === 'broadcast',
    quickModelChoices: !!CFG.ui.quickModelChoices,
    role: !!CFG.role?.repository,
  };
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
    const ic = u.pathname.match(/^\/icons\/(icon-(?:32|180|192|512)\.png)$/);
    if (ic) { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }); return fs.createReadStream(path.join(DIR, 'public', 'icons', ic[1])).pipe(res); }
    if (u.pathname === '/apple-touch-icon.png' || u.pathname === '/apple-touch-icon-precomposed.png') { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }); return fs.createReadStream(path.join(DIR, 'public', 'icons', 'icon-180.png')).pipe(res); }
    if (u.pathname === '/sw.js' && push) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
      return fs.createReadStream(SW).pipe(res);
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
        if (ev && ev.k === 'error') notifyManager('client:' + String(ev.msg).slice(0, 80) + ev.src, `網頁出錯：${String(ev.msg).slice(0, 300)}（位置 ${ev.src || '?'}）。裝置：${/iPhone|iPad|Android/.exec(req.headers['user-agent'] || '')?.[0] || '電腦'}。完整紀錄在 BridgeCLI 資料夾的 client.log。`);
      return send(res, 200, { ok: true });
    }
    if (u.pathname.startsWith('/api/view/') && (req.method === 'GET' || req.method === 'HEAD')) return serveArtifactView(req, res, u);
    if (req.method === 'POST' && !['/api/upload', '/api/stt'].includes(u.pathname) && !(req.headers['content-type'] || '').includes('application/json')) return send(res, 415, { error: 'json only' });

    if (u.pathname === '/api/caps') return send(res, 200, capabilities());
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
      const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', pdf: 'application/pdf', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', srt: 'text/plain; charset=utf-8', json: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8' };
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
      const h = { 'content-type': TYPES[ext], 'cache-control': 'private, max-age=60', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' };
      // 網頁、svg 關在沙盒裡跑，碰不到這個程式
      if (/html?|svg/.test(ext)) h['content-security-policy'] = 'sandbox allow-scripts allow-popups';
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      if (m && st.size) {
        let a = m[1] === '' ? Math.max(0, st.size - Number(m[2])) : Number(m[1]);
        let b = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
        if (a > b || a >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
        res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 });
        return fs.createReadStream(f, { start: a, end: b }).pipe(res);
      }
      res.writeHead(200, { ...h, 'content-length': st.size });
      return fs.createReadStream(f).pipe(res);
    }
    if (u.pathname === '/api/list') {
      const list = await listSessions();
      for (const [k, at] of CLOSING) if (Date.now() - at > 90e3 || !list.some(x => x.key === k)) CLOSING.delete(k);
      for (const x of list) if (CLOSING.has(x.key)) x.status = 'closing';
      const pend = [...pending.entries()].filter(([, v]) => v.ask || Date.now() - v.at < 10 * 60e3).map(([name, v]) => ({ name, what: pendWhat.get(name) || '', ...v }));
      return send(res, 200, { list, pending: pend, now: Date.now(), order: await secOrder() });
    }
    if (u.pathname === '/api/sections') return send(res, 200, { sections: await secOrder() });
    if (u.pathname === '/api/cmds') {
      const kind = ['claude', 'codex', 'gemini'].includes(u.searchParams.get('kind')) ? u.searchParams.get('kind') : 'claude';
      return send(res, 200, { official: OFFICIAL_CMDS[kind], mine: kind === 'claude' ? await myCmds(u.searchParams.get('acct') || defaultClaude() || Object.keys(ACCTS)[0]) : [] });
    }
    if (u.pathname === '/api/clis') return send(res, 200, { list: await cliStatus(), role: { installed: roleInstalled(), asked: prefs().roleAsk || '' }, add: canAddAccount() ? { main: mainClaude().label } : null });
    if (u.pathname === '/api/clis/add' && req.method === 'POST') { try { return send(res, 200, addClaudeAccount(await body(req))); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (u.pathname === '/api/self' && req.method === 'POST') { try { return send(res, 200, await selfEdit(await body(req))); } catch (e) { return send(res, 400, { error: e.message }); } }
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
          return send(res, 200, { ok: true });
        }
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (u.pathname === '/api/secs' && req.method === 'POST') { try { return send(res, 200, await editSecs(await body(req))); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (u.pathname === '/api/usage') return send(res, 200, { usage: await usage() });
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
      const dest = path.join(dir, `${stamp()}-${name}`);
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > 30e6) return send(res, 413, { error: '檔案太大（上限 30MB）' }); chunks.push(c); }
      await fsp.writeFile(dest, Buffer.concat(chunks));
      return send(res, 200, { path: dest });
    }
    if (u.pathname === '/api/old') {
      const live = new Set((await listSessions()).map(x => {
        const key = x[originalKey] || x.key;
        return dedupeClaude() && x.kind === 'claude' ? key.split(':')[1] : key;
      }));
      return send(res, 200, { list: await oldSessions(live) });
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
      const [source, sid] = String(b.key).split(':');
      if (!sessionId.test(sid || '')) return send(res, 400, { error: '對話代號不對' });
      const row = (await oldSessions(new Set())).find(x => x.key === b.key);
      if (!row) return send(res, 400, { error: '清單過期了，重新整理再按一次' });
      const targets = row.kind === 'claude' ? await claudeResumeTargets(source, sid, row.cwd) : row.resumeAccounts;
      const acct = b.acct || targets[0];
      if (!targets.includes(acct)) return send(res, 400, { error: '這個帳號無法續接這份對話' });
      const args = source === G ? ['--conversation=' + sid] : source === X ? ['resume', sid] : ['-r', sid];
      const result = await newTask(acct, '', '', { cwd: row.cwd, args, label: '重開對話' });
      if (source === G) resumedGemini.set(result.name, sid);
      if (source === X) resumedCodex.set(result.name, sid);
      return send(res, 200, result);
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
      const s = await findSession(b.key);
      const nm = String(b.name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 80);
      if (!s?.t || !nm) return send(res, 400, { error: '改不了' });
      if (s.codex || s.gemini) return send(res, 400, { error: (s.gemini ? 'Gemini' : 'Codex') + ' 對話沒有名字可以改' });
      await paste(s.t, '/rename ' + nm);
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/close' && req.method === 'POST') {
      // 收起：正常結束（Claude /exit、Codex /quit），4 秒後還在就把那個 tmux 視窗關掉
      const b = await body(req);
      const s = await findSession(b.key);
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
      const arr = queue.get(b.key) || [];
      const i = arr.findIndex(m => m.id === b.id);
      if (i < 0) return send(res, 400, { error: '已經送出去了，收不回來' });
      arr.splice(i, 1);
      return send(res, 200, { ok: true });
    }
    // 12/9：設定改了（例如電腦控制剛打開）要重開才吃得到。只給本機用：閒著的終端機對話先離開，再在同一個資料夾接著同一段對話。
    if (u.pathname === '/api/reload' && req.method === 'POST' && directLocal(req)) {
      const b = await body(req);
      const s = await findSession(b.key);
      if (!s?.t || !ACCTS[s.acct] || !s.j?.cwd) return send(res, 400, { error: '這個對話不是交接網頁開的終端機' });
      const row = (await listSessions()).find(x => x.key === b.key);
      if (!row || row.status === 'busy' || row.status === 'wait') return send(res, 400, { error: '對話正在做事，等它做完再重開' });
      await paste(s.t, '/exit');
      await sleep(5000);
      await killManaged(s.t).catch(() => {});
      return send(res, 200, await newTask(s.acct, '', '', { cwd: s.j.cwd, args: ['-r', s.sid], label: '重開載入設定' }));
    }
    if (u.pathname === '/api/handoff' && req.method === 'POST') {
      const b = await body(req);
      const s = await findSession(b.key);
      if (!s) return send(res, 400, { error: '找不到這個對話' });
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
    if (u.pathname === '/api/push/sub' && req.method === 'POST') { push.addSubscription(await body(req)); return send(res, 200, { ok: true }); }
    if (u.pathname === '/api/push/test' && req.method === 'POST' && CFG.push.testMode === 'broadcast') {
      const r = await push.sendToAll({ title: APP_NAME, body: '通知打開了，之後做完或要你決定會跳這種通知', key: 'test', url: '/' });
      return send(res, 200, { results: r.map(x => x.status) });
    }
    if (u.pathname === '/api/cmd' && req.method === 'POST') {
      const b = await body(req);
      const s = await findSession(b.key);
      if (!s?.t || !CMDS.has(b.cmd)) return send(res, 400, { error: '不能送這個指令' });
      if (b.cmd.startsWith('/model ') && (!CFG.ui.quickModelChoices || s.codex || s.gemini)) return send(res, 400, { error: '請使用 CLI 的模型選單' });
      touchSchedule(b.key);
      await paste(s.t, b.cmd);
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/msgs') {
      const s = await findSession(u.searchParams.get('key'));
      if (!s) return send(res, 400, { error: '對話代號不對' });
      const file = (s.codex || s.gemini) ? s.file : await transcriptPath(s.acct, s.sid, s.j?.cwd);
      if (!file && s.t) { const sc = await capture(s.t, 18); return send(res, 200, { items: [], alive: true, canType: true, wait: s.schedule ? scheduledWait(sc) : WAIT_RE.test(sc), status: 'idle', mode: modeOf(sc), title: '' }); }
      if (!file) return send(res, 404, { error: '找不到對話存檔' });
      // 截圖多的對話，一張截圖就佔好幾百 KB，
      // 只讀尾巴 900KB 會只剩最後一兩則 → 讀到的對話太少就讀多一點（最多 48MB）
      const rd = readerFor(s.codex, s.gemini);
      let bytes = (s.codex || s.gemini ? 3000 : 900) * 1024, all = await rd(file, bytes);
      const fsz = (await fsp.stat(file)).size;
      while (all.filter(x => x.r === 'me' || x.r === 'ai').length < 60 && bytes < fsz && bytes < 48 * 1024 * 1024) { bytes *= 4; all = await rd(file, bytes); }
      const files = s.codex ? [...(all.files || [])].slice(-50) : s.gemini ? [] : await changedFiles(file);
      const items = all.slice(-150).map(({ mid, ...x }) => x);
      if (s.gemini && s.t) { const qt = gQuota(await capture(s.t, 40)); if (qt && items.length && items[items.length - 1].r === 'me') items.push({ r: 'ai', t: '⚠ ' + qt, ts: new Date().toISOString() }); }
      let wait = false;
      let scr = '';
      if (s.t) { scr = await capture(s.t, s.schedule ? 18 : 14); wait = s.schedule ? scheduledWait(scr) : WAIT_RE.test(scr); }
      const status = s.gemini ? (s.t ? (GEM_BUSY.test(scr) ? 'busy' : 'idle') : 'gone') : s.codex ? (s.t ? (BUSY_RE.test(scr) ? 'busy' : 'idle') : 'gone') : (s.j?.status || 'gone');
      const handoffTargets = [];
      if (!s.t && s.j?.entrypoint === 'claude-desktop' && usableDir(s.j.cwd)) {
        const targets = Object.values(ACCOUNTS).filter(a => fromDesktopFor(a));
        const resume = targets.some(a => a.provider === 'claude') ? await claudeResumeTargets(s.acct, s.sid, s.j.cwd) : [];
        for (const a of targets) if (a.provider !== 'claude' || resume.includes(a.id)) handoffTargets.push(a.id);
      }
      return send(res, 200, { items, files, handoffTargets, queue: (queue.get(b_key(u)) || []).map(({ id, text }) => ({ id, text })), alive: !!s.j || !!(s.schedule && s.t), canType: !!s.t, wait, status, mode: s.t ? modeOf(scr) : '', title: s.schedule ? '' : s.j?.name || '' });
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
      const s = await findSession(b.key);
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
      const s = await findSession(b.key);
      if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
      const cols = Math.max(30, Math.min(300, Number(b.cols) || 0)), rows = Math.max(10, Math.min(120, Number(b.rows) || 0));
      await tm(s.t, ['resize-window', '-t', s.t.pane, '-x', String(cols), '-y', String(rows)]).catch(() => {});
      return send(res, 200, { ok: true, cols, rows });
    }
    if (u.pathname === '/api/screen') {
      const s = await findSession(u.searchParams.get('key'));
      if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
      return send(res, 200, { text: await capture(s.t, 300) });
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
      if (!(await findSession(b.key))?.t) return send(res, 400, { error: '這個對話不能從這裡打字' });
      if (!text) return send(res, 400, { error: '沒有字' });
      touchSchedule(b.key);
      const r = await deliver(b.key, text);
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
      const s = await findSession(b.key);
      if (!s?.t || !KEYS[b.k]) return send(res, 400, { error: '不能按' });
      touchSchedule(b.key);
      await tm(s.t, ['send-keys', '-t', s.t.pane, KEYS[b.k]]);
      return send(res, 200, { ok: true });
    }
    if (u.pathname === '/api/switch/preview') return send(res, 200, await switchPreview(u.searchParams.get('key'), String(u.searchParams.get('to') || '')));
    if (u.pathname === '/api/switch' && req.method === 'POST') return send(res, 200, await switchTask(await body(req)));
    if (u.pathname === '/api/shared') {
      if (req.method === 'POST') {
        const b = await body(req), a = ACCOUNTS[String(b.id || '')];
        if (b.id && !a) return send(res, 400, { error: '找不到這個帳號' });
        if (a) { const off = new Set(prefs().sharedChromeOff || []); if (b.on) off.delete(a.id); else off.add(a.id); setPref('sharedChromeOff', [...off]); }
        await syncSharedChrome();
      }
      const sc = sharedCfg();
      return send(res, 200, { enabled: !!sc.enabled, profile: chromeProfileName(sc.profile), ready: sharedReady(), token: !!sc.token,
        list: Object.values(ACCOUNTS).filter(available).map(a => ({ id: a.id, label: a.label, kind: a.provider, on: sharedOn(a), tools: toolsOf(a).map(t => t.name) })) });
    }
    if (u.pathname === '/api/spawn' && req.method === 'POST') {
      return send(res, 200, await spawnTask(await body(req)));
    }
    if (u.pathname === '/api/new' && req.method === 'POST') {
      const b = await body(req);
      const acct = String(b.acct || '') || defaultAccount(), section = String(b.section || '');
      // 連按防重複：同帳號、同資料夾，還在開或剛開完 10 秒內再送，回同一個結果，不再開第二個
      const dupKey = acct + '\n' + section, prev = newInflight.get(dupKey);
      if (prev && (!prev.done || Date.now() - prev.done < 10000)) return send(res, 200, { ...(await prev.p), dup: true });
      const job = { p: newTask(acct, section, String(b.text || '').trim()), done: 0 };
      newInflight.set(dupKey, job);
      job.p.then(() => { job.done = Date.now(); }, () => { if (newInflight.get(dupKey) === job) newInflight.delete(dupKey); });
      return send(res, 200, await job.p);
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(new Date().toISOString(), e);
    send(res, 500, { error: String(e.message || e) });
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`${APP_NAME} 在 http://127.0.0.1:${PORT}`);
  watch();
  if (!Object.hasOwn(process.env, 'BRIDGE_TEST')) {
    const startedAt = Date.now();
    const tick = () => checkSchedules(startedAt).catch(e => console.error('排程檢查', e.message));
    tick();
    setInterval(tick, SCHEDULE_PERIOD);
    setInterval(cuLockTick, 30e3);
    if (sharedCfg().enabled) { syncSharedChrome().catch(e => console.warn('共用 Chrome：' + e.message)); setInterval(() => syncSharedChrome().catch(() => {}), 60e3); }
    if (RENAME_WANT) setInterval(() => renameTick().catch(e => console.warn('代打改名：' + e.message)), 8000);
  }
});
