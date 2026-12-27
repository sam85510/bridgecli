// 啟動、健康檢查、語音與 HTTP 路由
import http from 'node:http';
import { createRouter } from './lib/http/router.mjs';
import { publicHandler } from './lib/http/public.mjs';
import { createPageShare } from './lib/page-share.mjs';
import { registerSystem } from './lib/http/system.mjs';
import { registerWorkspace } from './lib/http/workspace.mjs';
import { registerAccounts } from './lib/http/accounts.mjs';
import { registerUsage } from './lib/http/usage.mjs';
import { registerSpeech } from './lib/http/speech.mjs';
import { registerHistory } from './lib/http/history.mjs';
import { registerSessions } from './lib/http/sessions.mjs';
import { registerNotifications } from './lib/http/notifications.mjs';
import { registerCommands } from './lib/http/commands.mjs';
import { registerMessages } from './lib/http/messages.mjs';
import { registerTerminal } from './lib/http/terminal.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ACCOUNTS, ACCTS, APP_NAME, BOOT, CFG, CONFIG_FILE, DATA, DIR, HOME, HOST, LEGACY_UPLOADS,
  LOGIN_PREFIX, PORT, PW, SOCKET, SW, TMUX, TOKEN, TRIAL, TRIAL_NO, UPLOADS, WORKSPACES,
  accessible, allowedLogins, authed, available, body, canLaunch, connectRuntime, defaultAccount,
  defaultClaude, defaultWorkspace, directLocal, drafts, executable, localPath, loginFile,
  mainSetId, ofKind, pipeSafe, push, pwFile, readJSON, restartNotice, run, sameSecret, send,
  serveAsset, sessionId, sleep, trialBeforeExit, trialMarkOwn, trialResume, trialRows, trialTarget,
  usableDir, validKey, workspaces, writeJSONAtomic
} from './lib/core/runtime.mjs';
import {
  GEM_BUSY, capture, changedFiles, cliProcess, cliProcs, codexEntries, codexScreenErr,
  connectTerminal, descendants, fillProcs, gQuota, geminiEntries, isBorn, jsonStr, lastSettings, listLimit,
  modelLabel, newId, parse, parseCodex, parseGemini, paste, promptSuggestion, psWithStart, readTail,
  resumedCodex, resumedGemini, tm, tmuxPanes, transcriptPath, withResumeNotes
} from './lib/core/terminal.mjs';
import {
  RENAME_WANT, TTYOFF, claudeResumeTargets, claudeSessionFiles, closeTask, codexCtx,
  connectSessions, cuLockTick, dedupeClaude, deliver, editSecs, findRollout, findSession,
  firstLine, hasTalks, invalidateList, killManaged, lastLine, lastTalkOf, listBorn, listCwd, listFile, listPane, listPid,
  listRefresh, listSessions, listShared, listedTranscript, movedKey, newInflight, newTask, notifyManager, oldNewId,
  oldSessions, originalKey, pendWhat, pending, readerFor, renameInto, renameTick, secOrder, sendToDesktop,
  stamp, trialMay, unlinking
} from './lib/core/sessions.mjs';
import {
  GEM_USAGE, LIVE, LPINF, MPINF, PINF, TITF, UNIFY, UORDF, WAKING, agyUsage, checkWaking,
  chromeProfileName, cliLoggedIn, cliStatus, connectWorkspace, forgetLive, linkPinSet, linkPinsFor,
  linksOf, liveable, msgPinSet, msgPinsAll, msgPinsOf, noteEvents, notesRecent, pickManagers,
  prefs, recordLive, resumeAcctFor, roleInstalled, runUnify, selfEdit, setNoAsk, setPref,
  sharedCfg, sharedOn, sharedReady, shouldRecordLive, sleepRows, syncSharedChrome, titlesForList,
  toolsOf, unifyView, usageOrder, wakeSession, webPins, webPinsSafe, webTitles, withCfgLock,
  withUnifyPerm
} from './lib/providers/workspace.mjs';
import {
  CHAINS, addAccount, addKinds, canAddAccount, canUnlink, chainOf, chainSegs, connectAccounts, foldedInto,
  gemLinkHome, isSwitchPrompt, loginPanes, loginStart, loginT, mainClaude, resolveChains,
  setupQuestion, setupReady, switchPreview, switchTask, tildify, unlinkAccount, unlinkPlan,
  unsentAfterUnlink, visiblePane
} from './lib/providers/accounts.mjs';
import {
  ANSWERED, ArtifactInputError, TOO_OLD, BUSY_RE, CLOSING, CMDS, KEYLOCK, KEYS, QDONE, artifactView, askSig,
  b_key, compactInfo, compactSet, doneRows, invalidateUsage, modeOf, otherCommand, otherCompact, otherModels,
  otherStatus, otherWindows, outboxBroken, pendT, qDone, qPush, queue, queuedIn, readArtifactState, saveQueue,
  pageShareFile, pageShareTitle, serveArtifactView, startArtifactScan, tooOld, udCache, udNum, updateArtifactState, usage, usageDetail,
  usageResume, usageSend, usageSources
} from './lib/tasks/usage.mjs';
import {
  SCHEDULE_FILE, SCHEDULE_MODES, SCHEDULE_PERIOD, ScheduleInputError, addScheduledRows,
  checkSchedules, checkSpawns, closeScheduledRun, deleteSchedule, findScheduledSession,
  flushQueues, readSchedules, saveSchedule, scheduleInput, scheduleView, scheduledKey,
  kickQueue, scheduledWait, sendingQueue, spawnTask, startSchedule, touchSchedule, watchScheduledRuns,
  writeSchedules
} from './lib/tasks/schedules.mjs';

connectRuntime({
  LIVE, WAKING, claudeSessionFiles, cliProcess, cliProcs, codexEntries, descendants, fillProcs,
  findScheduledSession, geminiEntries, isBorn, listLimit, listPane, listPid, liveable, newId, newTask, prefs,
  psWithStart, queue, tmuxPanes
});
connectTerminal({
  BUSY_RE, codexCtx, findRollout, firstLine, lastLine, lastTalkOf, listBorn, listCwd, listFile, listPane,
  listPid, titlesForList
});
connectSessions({
  BUSY_RE, CHAINS, LPINF, MPINF, PINF, TITF, addScheduledRows, desktopReturnFor,
  findScheduledSession, forgetLive, gemLinkHome, integrationArgv, msgPinsAll, otherCompact, pendT,
  QDONE, pickManagers, qDone, qPush, queue, resolveChains, resumeAcctFor, saveQueue, setupQuestion,
  setupReady, sharedOn, titlesForList, udNum, visiblePane, webPinsSafe, webTitles, withUnifyPerm
});
connectWorkspace({ CLOSING, canUnlink, qDone, qPush, queue, saveQueue, tildify });
connectAccounts({ invalidateUsage, modeOf, pendT, queue, readSchedules, sendingQueue, udCache, writeSchedules });

// ---------- 推播：終端機裡的對話做完、或在等你按 ----------

// 這段時間不送給「這台 Mac 的瀏覽器」（從本機 127.0.0.1 訂的，或 App 認出來的）。App 沒來報 90 秒就自動恢復。
const MAC_MUTE = { until: 0 };
const macMuted = () => Date.now() < MAC_MUTE.until;
const onThisMac = sub => sub?.local === true || sub?.mac === true;
const pushAll = payload => push.sendToAll(payload, { skip: sub => macMuted() && onThisMac(sub) });

const { createCliVersions } = await import(pathToFileURL(path.join(DIR, 'cli-versions.mjs')).href);
const CLIVER = createCliVersions({ cfg: CFG, dataDir: DATA, localPath, accounts: () => Object.values(ACCOUNTS).filter(a => available(a) && a.cmd),
  notify: (sig, text) => notifyManager(sig, text), push: p => pushAll(p) });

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
// 看的狀況：正式版看自己（3100、bridgehost／bridgeweb、bridge.log）；試用版沒有自己的對話主機，所以也看正式那一套（tmux 只用 ls、伺服器只 GET，都是唯讀）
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
const SYSNOW = process.env.BRIDGE_TEST === '1' ? { get: () => null } : (await import(pathToFileURL(path.join(DIR, 'lib', 'sysnow.mjs')).href)).startSysNow({ perf: PERF, disks: PERF_DISKS });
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

    const scan = shouldRecordLive();
    const all = push || scan ? (await listRefresh()).map(x => ({...x})) : [];
    if (scan) await recordLive(all).catch(e => console.error('記活對話', e.message));

    const list = push ? all.filter(x => x.canType) : [];
    if (list.length) noteEvents(list);
    notifyTransitions(list);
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
function notifyTransitions(list) {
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
    bugreport: true, perf: true,
    sendIds: true, // 認得每句話的編號，重送不會做兩次。舊主機沒有這個，網頁就不自己重送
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
  await reportComputer(add);
  const anyAI = reportAccounts(add);
  reportFolders(add);
  const ts = await reportPhone(add);
  reportAccess(add, ts);
  const core = ['node', 'tmux', 'workspace', 'password'].every(id => items.find(i => i.id === id)?.level !== 'todo') && anyAI && ts.served;
  return { items, core, anyAI, tailscale: { installed: ts.installed, loggedIn: ts.loggedIn, served: ts.served, url: ts.url, host: ts.host || null, login: ts.login || null }, phoneUrl: ts.url || null, port: PORT };
}
async function reportComputer(add) {
  // 1 電腦環境
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  add('computer', 'node', nodeMajor >= 20 ? true : nodeMajor >= 18 ? 'warn' : false, 'Node 版本 ' + process.versions.node,
    nodeMajor >= 20 ? '版本夠新。' : nodeMajor >= 18 ? '能跑，但建議更新到 20 以上，少踩怪問題。' : '版本太舊，請到 nodejs.org 裝 20 以上的版本。', { link: nodeMajor >= 20 ? null : 'https://nodejs.org/' });
  let tmuxVer = '';
  if (TMUX) { try { tmuxVer = (await run(TMUX, ['-V'], { timeout: 3000 })).stdout.trim(); } catch { } }
  add('computer', 'tmux', !!TMUX, 'tmux' + (tmuxVer ? '（' + tmuxVer.replace(/^tmux\s*/, '') + '）' : ''),
    TMUX ? '有裝。手機開的對話靠它在電腦上跑。' : '沒裝。手機開不了新對話。Mac 在終端機打 brew install tmux 就能裝。', { cmd: TMUX ? null : 'brew install tmux' });
}
function reportAccounts(add) {
  // 2 AI 帳號
  const clis = Object.values(ACCOUNTS).filter(a => a.enabled !== false).map(a => {
    const loggedIn = cliLoggedIn(a);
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
  return anyAI;
}
function reportFolders(add) {
  // 3 工作資料夾
  const ws = workspaces(), bad = WORKSPACES.filter(w => !usableDir(w.path));
  add('folder', 'workspace', ws.length ? (bad.length ? 'warn' : true) : false, '工作資料夾',
    ws.length ? `讀得到 ${ws.length} 個：${ws.slice(0, 3).map(w => w.label).join('、')}${ws.length > 3 ? ' 等' : ''}。` + (bad.length ? `另外 ${bad.map(w => w.label).join('、')} 讀不到。` : '')
      : '設定檔裡的工作資料夾都讀不到。請在 config.json 的 workspaces 填一個存在的資料夾。', { folders: ws.map(w => ({ label: w.label, path: w.path })), missing: bad.map(w => ({ label: w.label, path: w.path })) });
}
async function reportPhone(add) {
  // 4 手機連線（Tailscale）
  const ts = await tailscaleState();
  add('phone', 'ts:installed', ts.installed, 'Tailscale 有裝',
    ts.installed ? '有裝。' : '沒裝。手機要從外面連回這台電腦要靠它：電腦和手機都裝 Tailscale App，用同一個帳號登入。', { link: ts.installed ? null : 'https://tailscale.com/download' });
  if (ts.installed) add('phone', 'ts:login', ts.loggedIn, 'Tailscale 登入',
    ts.loggedIn ? '已登入' + (ts.login ? '（' + ts.login + '）' : '') + '。'
      : ts.running === false ? 'Tailscale 沒開。打開 Tailscale App，登入後按重新檢查。' : '還沒登入。點選單列的 Tailscale 圖示登入，登好按重新檢查。');
  if (ts.loggedIn) add('phone', 'ts:serve', ts.served, '手機網址',
    ts.served ? '接好了：手機開 ' + ts.url : '還沒把這個伺服器接上 Tailscale。按「幫我接上」就會設好（只在這台電腦按得了）。', { action: ts.served ? null : 'tailscale' });
  return ts;
}
function reportAccess(add, ts) {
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

function warmSpeech() {
  if (!sttPython()) return false;
  clearTimeout(sttIdle);
  sttWorker();
  sttIdle = setTimeout(() => { if (!sttWait.size) sttProc?.kill(); }, (Number(CFG.stt.idleMinutes) || 10) * 60000);
  return true;
}

function currentAlerts() {
  const list = Date.now() - PERF_ALERTS.at < 5 * 60e3 ? PERF_ALERTS.list : [];
  return outboxBroken && Date.now() - outboxBroken.at < 86400e3
    ? [...list, { type: 'outbox', level: 'red', message: '排隊紀錄壞了，已另存一份；重開前還沒送出的話，請到對話裡核對後再送' }] : list;
}

// 共編連結：在設定裡打開才有（prefs.json 的 pageShare），預設關；試用模式不提供。用預設的 Claude 帳號改，config 的 pageShare.model 可指定模型
const pageShare = TRIAL ? null : createPageShare({
  send, authed, body, DATA, pageFile: pageShareFile, pageTitle: pageShareTitle,
  isOn: () => prefs().pageShare === true, setOn: on => setPref('pageShare', on),
  claude: () => { const a = ACCTS[defaultClaude()]; return a?.cmd ? { cmd: a.cmd, env: a.env, model: CFG.pageShare?.model || '' } : null; },
  origin: async () => (await tailscaleState()).url || '',
});

// HTTP 入口只串接各功能所需的服務。
const { on, handleRequest, checkedTarget } = createRouter({
  PW, TRIAL, TRIAL_NO, authed, push, send, serveArtifactView, trialTarget, pageShare: pageShare?.handle
}, publicHandler({
  APP_NAME, DIR, PW, SW, TOKEN, body, escapeHTML, pipeSafe, push, sameSecret, send, serveAsset, sleep
}));
on('*', '/api/page-share', async (req, res) => {
  if (!pageShare) return send(res, 200, { on: false, can: false });
  if (req.method === 'POST') { const b = await body(req); if (typeof b?.on !== 'boolean') return send(res, 400, { error: '要寫開或關' }); pageShare.toggle(b.on); }
  return send(res, 200, { on: pageShare.isOn(), can: true, claude: !!ACCTS[defaultClaude()]?.cmd });
});
registerSystem(on, {
  CLIVER, DATA, SYSNOW, body, bugReport, capabilities, directLocal, notifyManager, perfData, send,
  setupMark, setupStatus, setupTailscale
});
registerWorkspace(on, {
  ArtifactInputError, CFG, CONFIG_FILE, DIR, HOME, LEGACY_UPLOADS, SCHEDULE_FILE, ScheduleInputError,
  UPLOADS, WORKSPACES, artifactView, body, deleteSchedule, directLocal, editSecs, localPath,
  loginFile, pipeSafe, pwFile, readArtifactState, readSchedules, saveSchedule, scheduleInput,
  scheduleView, secOrder, send, stamp, startArtifactScan, startSchedule, updateArtifactState
});
registerAccounts(on, {
  ACCOUNTS, ACCTS, CFG, GEM_USAGE, HOME, KEYS, LOGIN_PREFIX, OFFICIAL_CMDS, TRIAL, TRIAL_NO,
  addAccount, addKinds, agyUsage, available, body, canAddAccount, canLaunch, canUnlink, capture,
  chromeProfileName, cliStatus, defaultAccount, defaultClaude, directLocal, drafts, loginPanes,
  loginStart, loginT, mainClaude, mainSetId, myCmds, newTask, ofKind, paste, prefs, readSchedules,
  roleInstalled, runUnify, selfEdit, send, setNoAsk, setPref, setupQuestion, sharedCfg, sharedOn,
  sharedReady, syncSharedChrome, tm, toolsOf, unifyView, unlinkAccount, unlinkPlan, unsentAfterUnlink,
  visiblePane, withCfgLock
});
registerUsage(on, {
  UORDF, body, send, usage, usageDetail, usageOrder, usageResume, writeJSONAtomic
});
registerSpeech(on, {
  DATA, STT_WHY, send, stamp, sttRun, sttState, warmSpeech
});
registerHistory(on, {
  ACCOUNTS, BOOT, CHAINS, CLOSING, HOME, PINF, SYSNOW, TICKETS, TICKET_BUILTIN, TRIAL, accessible,
  body, currentAlerts, dedupeClaude, defaultWorkspace, findSession, foldedInto, integrationArgv,
  linkPinSet, linkPinsFor, linksOf, listSessions, listShared, localPath, msgPinSet, msgPinsOf,
  newTask, noteEvents, noteListTime, notesRecent, oldSessions, originalKey, parse, parseCodex,
  parseGemini, pendWhat, pending, restartNotice, secOrder, send, sleepRows, ticketAccounts, ticketDir,
  ticketPrompt, transcriptPath, trialMarkOwn, trialRows, usableDir, validKey, webPins, writeJSONAtomic
});
registerSessions(on, {
  ACCOUNTS, ACCTS, CLOSING, LIVE, QDONE, SOCKET, TOO_OLD, TRIAL, TRIAL_NO, WAKING, body, chainOf, chainSegs, invalidateList, sleepRows,
  claudeResumeTargets, closeScheduledRun, closeTask, defaultAccount, directLocal, doneRows, findSession,
  forgetLive, fromDesktopFor, integrationArgv, jsonStr, killManaged, listSessions, newInflight,
  newTask, oldSessions, paste, pending, renameInto, qDone, queue, queuedIn, readSchedules, readTail, resumedCodex,
  resumedGemini, saveQueue, scheduledKey, send, sendToDesktop, sessionId, sleep, spawnTask,
  stopDesktopCopy, switchPreview, switchTask, tooOld, transcriptPath, trialBeforeExit, trialResume,
  checkedTarget, wakeSession
});
registerNotifications(on, {
  APP_NAME, CFG, MAC_MUTE, appOnly, body, directLocal, macMuted, onThisMac, push, send
});
registerCommands(on, {
  ACCOUNTS, ANSWERED, CFG, CMDS, KEYLOCK, KEYS, LIVE, SOCKET, TOO_OLD, TRIAL, TRIAL_NO, WAKING, askSig,
  available, body, capture, compactInfo, compactSet, deliver, doneRows, findSession, otherCommand, otherCompact,
  kickQueue, movedKey, oldNewId, otherModels, otherStatus, otherWindows, paste, pendT, pending, qDone, qPush, queuedIn, saveQueue, send, setupQuestion, tm, tooOld, unlinking,
  touchSchedule, trialMay, checkedTarget, usageSend, visiblePane, wakeSession, withCfgLock
});
registerMessages(on, {
  ACCOUNTS, BUSY_RE, CHAINS, GEM_BUSY, LIVE, QDONE, b_key, capture, changedFiles,
  claudeResumeTargets, codexScreenErr, findSession, fromDesktopFor, gQuota, hasTalks, isSwitchPrompt,
  lastSettings, listFile, listedTranscript, modeOf, modelLabel, msgPinsOf, promptSuggestion, queue,
  readerFor, saveQueue, scheduledWait, send, tm, transcriptPath, usableDir, withResumeNotes
});
registerTerminal(on, {
  TRIAL, TTYOFF, askSig, body, capture, findSession, send, sleep, tm, touchSchedule,
  checkedTarget
});

http.createServer(handleRequest).listen(PORT, '127.0.0.1', () => {
  console.log(`${APP_NAME} 在 http://127.0.0.1:${PORT}`);
  if (/^https:\/\/github\.com\//.test(CFG.updates?.repository || '')) console.log(`用得順手的話，歡迎到 ${CFG.updates.repository} 按顆星星 ⭐`);
  watch();
  if (UNIFY().tools) runUnify().catch(e => console.warn('統一工具：' + e.message)); // 開機同步一次

  if (process.env.BRIDGE_TEST !== '1') { PERF_HIST.start(perfTick); perfTick().then(s => PERF_HIST.maybeAppend(s)).catch(() => {}); }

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
