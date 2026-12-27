// 即時及歷史清單、工作目錄與開啟對話
import { checkPrompt, startupQuestion, watchStartup } from '../task-start.mjs';
import { sendingChat, waitingNow } from '../chat-input.mjs';
import { codexFirstComposer, firstReceipt, tookOver } from '../codex-start.mjs';
import { checkLaunchDirectory, inLaunchDirectory } from '../launch-directory.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ACCOUNTS, ACCTS, BRIDGE_BIN, CENV, CFG, CODEX, CONFIG_FILE, DATA, HOME, HOST, PORT, ROOT, SOCKET,
  TMUX, TRIAL, TRIAL_NO, WORKSPACES, accessible, available, canLaunch, codexHomeOf, defaultAccount,
  defaultWorkspace, drafts, localPath, ofKind, readJSON, recheckTrial, run, sameTrialPane,
  sectionOf, sessionId, sleep, trialBeforeExit, trialState, trialTarget, trialTargets, usableDir,
  validKey, workspaces, writeJSONAtomic
} from './runtime.mjs';
import {
  GEM_BUSY, RESUME_NOTE_TEXT, WAIT_RE, answerResumeChoice, cachedTail, capture, cliProcs,
  codexEntries, codexList, codexMessages, descendants, fileStamp, fileValue, fillProcs,
  firstPrompt, gBrains, gTrans, geminiEntries, geminiList, geminiMessages, isBorn, jsonStr, listLimit,
  listScreens, messages, newId, otherAcctScreen, parse, paste, pasteChat, pasteRename, psChildren, psWithStart, readTail,
  remember, resumeNoteAdd, rolloutMeta, skipCodexUpdate, tm, tmuxPanes, transcriptPath,
  trialMissing
} from './terminal.mjs';

// 在啟動時接上稍後才建立的服務，避免模組循環載入。
let BUSY_RE, CHAINS, LPINF, MPINF, PINF, TITF, addScheduledRows, desktopReturnFor,
  findScheduledSession, forgetLive, gemLinkHome, integrationArgv, msgPinsAll, otherCompact, pendT,
  QDONE, pickManagers, qDone, qPush, queue, resolveChains, resumeAcctFor, saveQueue, setupQuestion,
  setupReady, sharedOn, titlesForList, udNum, visiblePane, webPinsSafe, webTitles, withUnifyPerm;
export function connectSessions(services) {
  ({
    BUSY_RE, CHAINS, LPINF, MPINF, PINF, TITF, addScheduledRows, desktopReturnFor,
    findScheduledSession, forgetLive, gemLinkHome, integrationArgv, msgPinsAll, otherCompact, pendT,
    QDONE, pickManagers, qDone, qPush, queue, resolveChains, resumeAcctFor, saveQueue, setupQuestion,
    setupReady, sharedOn, titlesForList, udNum, visiblePane, webPinsSafe, webTitles, withUnifyPerm
  } = services);
}

// ---------- 清單 ----------
const hasPrefix = (text, prefixes) => (prefixes || []).some(prefix => String(text || '').startsWith(prefix));
const hidden = j => (j.kind && j.kind !== 'interactive') ||
  hasPrefix(j.name, CFG.ui.hideTitlePrefixes) ||
  (j.nameSource === 'derived' && hasPrefix(j.name, CFG.ui.hideDerivedTitlePrefixes));
// 路徑只留在伺服器。點開時直接讀清單核對過的存檔，不用等終端機掃描。
const listFile = Symbol('transcript path');
function listedTranscript(key) {
  if (!LIST_LAST || Date.now() - LIST_LAST.at > 30000) return null;
  const row = LIST_LAST.rows.find(x => x.key === key);
  return row?.[listFile] && available(ACCOUNTS[row.acct]) && !unlinking.has(row.acct) && !row.scheduled ? row : null;
}
const listPane = Symbol('tmux pane');
const originalKey = Symbol('對話存檔代號');
const listPid = Symbol('CLI 程序'), listBorn = Symbol('存檔出現前的編號'), listCwd = Symbol('工作資料夾');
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
function hasTalks(items,n) {
  for (const x of items) if ((x.r==='me' || x.r==='ai') && --n===0) return true;
  return false;
}
const lastTalkOf = items => items.findLast(i => i.r !== 'tool');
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
    const m = d.message || {}, u = m.usage; if (!u || d.type!=='assistant' || d.isSidechain || m.model==='<synthetic>') continue;
    const used = udNum(u.input_tokens) + udNum(u.cache_read_input_tokens) + udNum(u.cache_creation_input_tokens);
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
    if (c && (c.stamp === fileStamp(st) || (st.ino === c.ino && st.size>c.size && Date.now()-c.t < 300000))) return c.v;
    let v = 0;
    try { const { stdout } = await run('grep', ['-o', '"preTokens":[0-9]*', file], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 }); const m = stdout.trim().split('\n').pop().match(/(\d+)/); if (m) v = +m[1]; } catch { }
    remember(compactCache,file,{stamp:fileStamp(st),ino:st.ino,size:st.size,t:Date.now(),v},512);
    return v;
  } catch { return 0; }
}
const codexFileUsage = fileValue(async file => {
  const lines = (await readTail(file, 200 * 1024)).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"token_count"')) continue;
    let d; try { d = JSON.parse(lines[i]); } catch { continue; }
    const info = d.payload?.info; if (d.payload?.type!=='token_count' || !info?.last_token_usage) continue;
    return { used: udNum(info.last_token_usage.input_tokens) + udNum(info.last_token_usage.output_tokens), win: udNum(info.model_context_window) };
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

// → 輪詢用的清單同時只算一份，後到的共用同一份結果（各拿自己的副本，互不影響）；動作後要最新的照舊直接呼叫 listSessions
let LIST_RUN = null, LIST_LAST = null; // LIST_LAST = { at, rows }：上一次算好的清單

function listRefresh() {
  if (LIST_RUN) return LIST_RUN;
  const run = listSessions().then(rows => {
    if (LIST_RUN !== run) return listRefresh(); // 解綁期間取到舊清單，改跟最新一次查詢
    LIST_LAST = { at: Date.now(), rows };
    return rows;
  }).finally(() => { if (LIST_RUN === run) LIST_RUN = null; });
  LIST_RUN = run;
  return run;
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
    const {last, firstMe, mtime, ctx, named, ask, quotaError} = await claudeSummary(file, j);
    let wait = false, rc = null;
    if (t) { const scr14 = shots.get(t)[14]; wait = waitingNow(scr14.split('\n').slice(-14).join('\n')); rc = rcState(scr14); }
    return claudeListRow(acct, j, t, file, wait, rc, {named,firstMe,ask,last,mtime,ctx,quotaError});
  })));
  const [out, cx, gm] = await Promise.all([claudeRows, codexRows, geminiRows]);
  estimateContext(out);
  // 同一個 sessionId 可能有兩筆（重開），留最新
  out.push(...cx, ...gm);
  const seen = new Map();
  for (const s of out) if (!seen.has(s.key) || seen.get(s.key).mtime < s.mtime) seen.set(s.key, s);
  keyMove(seen.values());
  await decorateSessions(seen);
  return addScheduledRows([...seen.values()], panes);
}
async function claudeSummary(file, j) {
  let last = '', firstMe = '', mtime = j.updatedAt || 0, ctx = null, named = '', ask = false;
  let quotaError = false;
  if (file) {
    ctx = await claudeCtx(file);
    // Prefer customTitle over a generated CLI label.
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
  return {last, firstMe, mtime, ctx, named, ask, quotaError};
}
function estimateContext(out) {
  // 還沒自動整理過的對話：拿這台其他對話整理時的量（取中間值）當估計
  const ats = out.map(s => s.ctx && s.ctx.at).filter(Boolean).sort((a, b) => a - b);
  if (ats.length) { const est = ats[Math.floor(ats.length / 2)]; for (const s of out) if (s.ctx && !s.ctx.at) s.ctx.est = est; }
}
// 新對話的第一句：同一個視窗的對話紀錄裡真的有這句，才算送到
const firstChecks = new WeakMap();
function checkFirstReceipt(s, name, job) {
  const check = firstChecks.get(job), pane = s[listPane];
  if (pane.pane !== check.pane || s.acct !== check.acct || check.reading) return;
  check.reading = true;
  void codexMessages(s[listFile], 1024 * 1024).then(items => {
    if (pending.get(name) !== job || pendT.get(name)?.pane !== check.pane) return;
    // 已經請人核對、而且那個人自己在終端機講過話了：由他接手，不再擋住後面排隊的話
    if (!firstReceipt(items, check.text, check.started) && !(job.review && tookOver(items, check.started))) return;
    pending.set(name, { state: '好了', ...(CHAINS.pending[name] ? {} : { key: s.key }), at: Date.now() });
    invalidateList();
  }).catch(() => {}).finally(() => { check.reading = false; });
}
async function decorateSessions(seen) {
  const ds = desktopSections();
  for (const s of seen.values()) {
    const sid = s.key.split(':')[1];
    const g = ds.assign.get(sid);
    if (g) s.section = g;
  }
  const w = webSecs();
  let dirty = false;
  for (const s of seen.values()) {
    const pane = s[listPane], name = pane?.sock === SOCKET && pane.sess;
    const job = pending.get(name);
    if (job && firstChecks.has(job) && s.kind === 'codex' && s[listFile] && !s.key.includes(':new-')) checkFirstReceipt(s, name, job);
    if (job?.state === '好了' && (!job.key || job.key.includes(':new-')) && !CHAINS.pending[name]) job.key = s.key;
    if ((s.kind === 'codex' || s.kind === 'gemini') && !s.key.includes(':new-') && s[listBorn]) {
      s.startKey = s.acct + ':' + s[listBorn];
    }
    const selected = launchSections.get(name) || CHAINS.pending[name]?.section;
    if (selected && !w.assign[s.key] && !w.removed.includes(selected)) {
      s.section = renamed(w, selected);
      if (!s.key.includes(':new-')) { w.assign[s.key] = s.section; dirty = true; }
    }
    if (selected && !s.key.includes(':new-')) launchSections.delete(name);
    if (w.assign[s.key]) s.section = w.assign[s.key];
    else if (s.section) s.section = renamed(w, s.section);
    if (w.removed.includes(s.section)) s.section = '';
  }
  if (dirty) saveSecs(w);
  // 置頂：網頁上按過的優先（on/off），沒按過就看桌面 App 有沒有釘選
  const pn = webPinsSafe();
  for (const s of seen.values()) { const sid = s.key.split(':')[1]; s.pinned = s.key in pn ? !!pn[s.key] : ds.pins.has(sid); }
  // AI 自己用 bridgecli 標題 取的名字（沒有桌面 App 也能有 emoji 標題）

  await resolveChains([...seen.values()]);
  for (const s of seen.values()) { const l = CHAINS.links[s.key]; if (l) { s.prev = l.prev; s.swAt = l.at; if (l.name) s.swName = l.name; if (l.title) s.title = l.title; } }
  const tt = webTitles();
  for (const s of seen.values()) if (tt[s.key]) s.title = tt[s.key];
}
function claudeListRow(acct, j, t, file, wait, rc, {named,firstMe,ask,last,mtime,ctx,quotaError}) {
  const section = sectionOf(j.cwd);
  return {
    [listFile]: file, [listPane]: t, [listPid]: j.pid, [listCwd]: j.cwd, [listRc]: rc, key: `${acct}:${j.sessionId}`, acct, kind: 'claude', acctLabel: ACCTS[acct].label,
    title: renameWant()[j.sessionId] || (j.name && !/^[\w.-]+-\d+$/.test(j.name) ? j.name : '') || named || firstMe.replace(/\s+/g, ' ') || j.name || '（還沒取名）', section,
    status: wait ? 'wait' : (j.status === 'busy' ? 'busy' : ask ? 'ask' : 'idle'),
    canType: !!t, where: t ? '終端機' : (j.entrypoint === 'claude-desktop' ? '桌面 App' : '其他'),
    last, mtime, ctx,
    ...(quotaError ? { err: 'quota' } : {}),
  };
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
    if (fileStamp(st) === deskCache.stamp) return deskCache;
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
    deskCache = { stamp:fileStamp(st), order: secs.map(x => x.name), assign, pins };
  } catch (e) { if (e.code==='ENOENT') deskCache={order:[],assign:new Map(),pins:new Set()}; }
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

// 新對話的第一句還沒送完：這時打的字先排隊，不然兩句會黏成一句
const launching = t => {
  const job = pending.get(t?.sess);
  return job?.setup === true || firstChecks.has(job) || /開啟中|在問|跳過 Codex|接回中/.test(job?.state || '');
};
const delivering = new Map();
async function deliver(key, text, checked) {
  const id = key.split(':')[0];
  if (unlinking.has(id) || !ACCOUNTS[id]) return {error:'帳號已解綁或正在解綁'};
  delivering.set(id,(delivering.get(id)||0)+1);
  try { return await deliverMessage(key,text,checked); }
  finally {
    const left = delivering.get(id)-1;
    if (left) delivering.set(id,left); else delivering.delete(id);
  }
}
async function deliverMessage(key, text, checked) {
  const s = TRIAL ? checked || await trialTarget(key) : await findSession(key);
  if (!s?.t) return { error: '這個對話不能從這裡打字' };
  if (!launching(s.t)) await skipCodexUpdate(s.t);
  const scr = await capture(s.t, 14);
  if (sendingChat.has(key) || (queue.get(key) || []).length || launching(s.t) || waitingNow(scr) || ((s.codex || s.gemini) && (s.gemini ? GEM_BUSY : BUSY_RE).test(scr))) {
    if (TRIAL) await recheckTrial(s.t);
    const m = qPush(key, text);
    return { queued: m.id };
  }
  sendingChat.add(key);
  try {
    const result = await pasteChat(s.t, text);
    return result.blocked ? { queued: qPush(key, text).id } : result; // 還沒貼進去：排隊，等它能收字再送
  } finally { sendingChat.delete(key); }
}
// 出錯自動通知管理視窗（設定 notify.managerTitle：標題含這段字、能打字的對話）；同一種錯一小時只通知一次
const NOTIFIED = new Map();
async function notifyManager(sig, text) {
  const want = CFG.notify?.managerTitle;
  if (!want || Date.now() - (NOTIFIED.get(sig) || 0) < 3600e3) return;
  NOTIFIED.set(sig, Date.now());
  try {

    const rows = (await listSessions()).filter(x => x.canType && (!TRIAL || x[listPane]?.sock === SOCKET) && String(x.title || '').includes(want));
    const best = (await pickManagers(rows.map(x => ({ key: x.key, cwd: x[listCwd] || '', seen: x.mtime || 0 }))))[0];
    const m = best && rows.find(x => x.key === best.key);
    if (!m) return console.log('通知管理視窗：找不到標題含「' + want + '」的對話');
    const target = TRIAL && await trialTarget(m.key);
    if (TRIAL && !sameTrialPane(m[listPane], target?.t)) return console.warn('沒有可通知的試用主管');
    const r = await deliver(m.key, '【交接網頁自動回報】' + text, target);
    console.log('通知管理視窗', m.key, JSON.stringify(r));
  } catch (e) { console.log('通知管理視窗失敗', e.message); }
}
async function trialMay(key) {
  if (!TRIAL) return true;
  const s = await findSession(key, true);
  return s?.t ? s.t.sock === SOCKET : !!s?.closed;
}
const oldNewId = key => /:new-\d+$/.test(String(key)); // 舊版主機的暫時編號，見 isBorn
async function findSession(key, verifyTrial = false, since) {
  if (TRIAL && verifyTrial) return trialTarget(key);
  const [acct, sid] = String(key).split(':');
  if (!available(ACCOUNTS[acct])) return null;
  if (sid?.startsWith('schedule-')) return findScheduledSession(key);
  const ac = ACCOUNTS[acct];
  if (ac.provider === 'codex' || ac.provider === 'gemini') {
    const gem = ac.provider === 'gemini', flag = gem ? { gemini: true } : { codex: true };
    const kids = new Map(), limit = listLimit();
    const [panes, rows] = await Promise.all([tmuxPanes(limit), psWithStart(kids)]);
    const group = cliProcs(ac.provider, panes, kids, rows);
    const ready = fillProcs([group], limit);
    const entries = gem ? ready.then(() => geminiEntries(panes,kids,group,limit)) :
      codexEntries(panes,kids,group,limit,ready);
    // new-…：存檔還沒出現時的代號；存檔出現後還找得到（排隊中的字才不會因為代號換了就丟掉）。key＝它現在的代號
    const [found] = await Promise.all([entries,ready]);
    const e = found.find(e => e.a === ac && (e.thread?.id === sid || isBorn(sid, e, since)));
    if (e) return { acct, sid, key: acct + ':' + (e.thread?.id || newId(e)), ...flag, file: e.thread?.file || null, t: e.t, j: { status: 'live' } };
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
function invalidateHistory() { oldCache = {at:0,data:null}; }
function invalidateList() { LIST_RUN = LIST_LAST = null; }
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
async function oldSessions(liveKeys, dedupe = dedupeClaude()) {
  const inactive = row => !liveKeys.has(dedupe && row.kind === 'claude' ? row.key.split(':')[1] : row.key);
  if (Date.now() - oldCache.at < (CFG.history?.cacheSeconds ?? 30) * 1e3 && oldCache.data) return oldCache.data.filter(inactive); // 舊對話清單快取幾秒（測試設 0）
  const cache = oldCache;
  if (!cache.reading) {
    cache.reading = readHistory().then(rows => {
      if (oldCache === cache) { cache.data = rows; cache.at = Date.now(); }
      return rows;
    }).finally(() => { delete cache.reading; });
  }
  const rows = await cache.reading;
  if (oldCache !== cache) return oldSessions(liveKeys, dedupe);
  return rows.filter(inactive);
}

async function readHistory() {
  const cut = Date.now() - 7 * 86400e3;
  const tt = webTitles(), cliTitle = titlesForList();
  const parts = await Promise.all([
    oldClaudeRows(cut), oldCodexRows(tt, cliTitle), oldGeminiRows(tt, cliTitle, cut)
  ]);
  return parts.flat().sort((a,b) => b.mtime - a.mtime);
}

async function oldClaudeRows(cut) {
  const out = [];
  const ids = historyAccountIds();
  for (const acct of ids) {
    if (!ACCTS[acct]) continue;
    const base = path.join(ACCTS[acct].cfg, 'projects');
    for (const d of await fsp.readdir(base).catch(() => [])) {
      const dir = path.join(base,d);
      const names = (await fsp.readdir(dir).catch(() => [])).filter(f=>f.endsWith('.jsonl'));
      for (let i=0; i<names.length; i+=16) {
        const batch = names.slice(i,i+16);
        const stats = await Promise.all(batch.map(f=>fsp.stat(path.join(dir,f)).catch(()=>null)));
        for (const [index,st] of stats.entries()) {
          if (!st?.isFile() || st.mtimeMs < cut || st.size < 2000) continue;
          const f=batch[index];
          out.push({p:path.join(dir,f),acct,sid:f.slice(0,-6),mtime:st.mtimeMs});
        }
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
    const row = await oldClaudeRow(o,key);
    if (row) rows.push(row);
  }
  return rows;
}
async function oldClaudeRow(o, key) {
  let tail = ''; try { tail = await readTail(o.p, 120 * 1024); } catch { return null; }
  let title = jsonStr(tail, 'customTitle') ?? jsonStr(tail, 'aiTitle') ?? '';
  const cwd = jsonStr(tail, 'cwd', false) ?? '';
  if (!cwd || hasPrefix(title, CFG.ui.hideTitlePrefixes) ||
      hasPrefix(title, CFG.history?.hideTitlePrefixes) ||
      (CFG.history?.hideCwdContains || []).some(value => cwd.includes(value))) return null;
  let items = parse(tail);
  // 送回桌面後尾巴會有 100 多 KB 的附件，對話被擠出 120KB 外 → 讀不到就多讀一點
  if (!items.some(i => i.r === 'me')) { try { tail = await readTail(o.p, 1024 * 1024); items = parse(tail); } catch { } }
  if (!items.some(i => i.r === 'me')) return null;
  if (!title) title = items.find(i => i.r === 'me').t.replace(/\s+/g, ' ').slice(0, 40);
  const last = items.findLast(i => i.r === 'ai');
  return { key, acct: o.acct, kind: 'claude', title, cwd, section: sectionOf(cwd), entry: jsonStr(tail, 'entrypoint') || '',
    mtime: o.mtime, last: last ? summary(last.t, 60) : '',
    resumeAccounts: await claudeResumeTargets(o.acct, o.sid, cwd) };
}
async function oldCodexRows(tt, cliTitle) {
  const rows = [];
  // Codex：7 天內在終端機聊過的
  // 多帳號：每個 Codex 帳號各找自己的 sessions，代號前綴＝那個帳號
  for (const CX of ofKind('codex').filter(available)) try {
    const { stdout } = await run('find', [path.join(codexHomeOf(CX), 'sessions'), '-name', 'rollout-*.jsonl', '-mtime', '-7'], { timeout: 5000 });
    const fsx = stdout.split('\n').filter(Boolean);
    const metas = [];
    for (const f of fsx) { const m = await rolloutMeta(f); if (m && !m.child && m.originator === 'codex-tui') metas.push({ ...m, file: f, mtime: (await fsp.stat(f)).mtimeMs }); }
    metas.sort((a, b) => b.mtime - a.mtime);
    for (const m of metas.slice(0, 20)) {
      const items = await codexMessages(m.file, 200 * 1024).catch(() => []);
      const me = items.find(i => i.r === 'me'); if (!me) continue;
      const last = items.findLast(i => i.r === 'ai');
      const section = sectionOf(m.cwd);
      rows.push({ key: `${CX.id}:${m.id}`, acct: CX.id, acctLabel: CX.label, kind: 'codex', entry: 'cli', title: tt[`${CX.id}:${m.id}`] || cliTitle('codex', CX, m.id, null, me.t.replace(/\s+/g, ' ').slice(0, 40)), cwd: m.cwd, section, mtime: m.mtime, resumeAccounts: canLaunch(CX) && usableDir(m.cwd) ? [CX.id] : [], last: last ? last.t.replace(/\s+/g, ' ').slice(0, 60) : '', ...(last?.err && last === items[items.length - 1] ? { err: last.err } : {}) });
    }
  } catch { }
  return rows;
}
async function oldGeminiRows(tt, cliTitle, cut) {
  const rows = [];
  // Gemini 存檔缺工作目錄，續接使用設定的工作目錄。
  for (const GM of ofKind('gemini').filter(available)) try {
    const gs = [];
    for (const g of await gBrains(0, GM)) { const st = await fsp.stat(g.file).catch(() => null); if (st && st.mtimeMs >= cut) gs.push({ ...g, mtime: st.mtimeMs }); }
    gs.sort((a, b) => b.mtime - a.mtime);
    for (const g of gs.slice(0, 20)) {
      const items = await geminiMessages(g.file, 300 * 1024).catch(() => []);
      const me = items.find(i => i.r === 'me'); if (!me || hasPrefix(me.t, CFG.history?.geminiSkipPrefixes) || (CFG.history?.geminiSkipContains || []).some(x => me.t.slice(0, 40).includes(x))) continue;
      const last = items.findLast(i => i.r === 'ai');
      const cwd = localPath(GM.resumeCwd) || defaultWorkspace()?.path;
      rows.push({ key: `${GM.id}:${g.id}`, acct: GM.id, acctLabel: GM.label, kind: 'gemini', entry: 'cli', title: tt[`${GM.id}:${g.id}`] || cliTitle('gemini', GM, g.id, null, me.t.replace(/\s+/g, ' ').slice(0, 40)), cwd, section: '', mtime: g.mtime, resumeAccounts: canLaunch(GM) && usableDir(cwd) ? [GM.id] : [], last: last ? last.t.replace(/\s+/g, ' ').slice(0, 60) : '' });
    }
  } catch { }
  return rows;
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


const MOVED = new Map(); // 舊編號 → 新編號：手機斷線時記的是舊編號，連上後送來要放進現在這個對話
const movedKey = key => MOVED.get(key) || key;
const KEYSEEN = new Map(); // 帳號|程序|tmux 窗格 → 最後看到的 key
function keyMove(rows) {
  const list = [...rows], now = new Set(list.map(s => s.key));
  for (const s of list) {
    const pid = s[listPid]; if (!pid) continue;
    const pane = s[listPane];
    const id = JSON.stringify([s.acct,pid,pane?.sock,pane?.sess,pane?.pane]), old = KEYSEEN.get(id);
    // Codex 掃不到存檔時會暫時退回 new-PID。不能帶著佇列搬去另一份真實存檔。
    if (s.kind === 'codex' && old && !old.includes(':new-')) {
      if (s.key.includes(':new-')) continue;
      if (s.key !== old) { remember(KEYSEEN,id,s.key,2048); continue; }
    }
    if (old && old !== s.key && !now.has(old)) {
      try { moveKeyData(old, s.key); console.log('對話換編號，資料跟著搬', old, '→', s.key); } catch (e) { console.error('搬對話資料失敗', old, e.message); continue; }
    }
    remember(KEYSEEN,id,s.key,2048);
  }
}
function moveKeyData(a, b) {
  const mv = o => { if (o && typeof o === 'object' && Object.hasOwn(o, a) && !Object.hasOwn(o, b)) { o[b] = o[a]; delete o[a]; return true; } return false; };
  const d = readJSON(SECF); if (mv(d.assign)) saveSecs(d);
  const p = webPinsSafe(); if (mv(p)) writeJSONAtomic(PINF, p, { indent: 1 });
  const t = readJSON(TITF); if (mv(t)) writeJSONAtomic(TITF, t, { indent: 1 });
  const m = msgPinsAll(); if (mv(m)) writeJSONAtomic(MPINF, m, { indent: 1 });
  const l = readJSON(LPINF, {}); if (mv(l.chats)) writeJSONAtomic(LPINF, l, { indent: 1 });
  remember(MOVED, a, b, 2048);
  // 還沒核對到的跟著搬，換編號後才繼續提醒；舊編號那邊只留「做過了」
  const open = (QDONE.get(a) || []).filter(m => m.text);
  if (open.length) { QDONE.set(b, [...(QDONE.get(b) || []), ...open.map(m => ({ ...m }))]); for (const m of open) delete m.text; if (!queue.has(a)) saveQueue(); }
  if (queue.has(a)) { for (const m of queue.get(a)) qDone(a, m.id, 'moved'); queue.set(b, [...(queue.get(b) || []), ...queue.get(a)]); queue.delete(a); saveQueue(); }
}
function saveSecs(d) { writeJSONAtomic(SECF,d,{indent:1}); }
function renamed(d,n) {
  const seen=new Set();
  while (Object.hasOwn(d.rename,n) && typeof d.rename[n]==='string' && !seen.has(n)) {
    seen.add(n); n=d.rename[n];
  }
  return n;
}
async function secOrder(d = webSecs()) {
  return mergedSections(d, await folderSecs());
}
function mergedSections(d,folders) {
  const base = [...desktopSections().order, ...folders];
  const out = [...new Set(d.order.filter(n => !d.removed.includes(n)))];
  for (const n0 of base) { const n = renamed(d, n0); if (!out.includes(n) && !d.removed.includes(n)) out.push(n); }
  return out;
}
function renameSection(d, name, to) {
  if (!d.order.includes(name)) throw new Error('沒有這個分區');
  if (!to) throw new Error('新名稱不能空著');
  if (d.order.includes(to)) throw new Error('已經有這個分區');
  d.removed = d.removed.filter(n=>n!==to);
  d.order = d.order.map(n => n === name ? to : n);
  d.rename={...d.rename,[name]:to}; delete d.rename[to];
  for (const k of Object.keys(d.assign)) if (d.assign[k] === name) d.assign[k] = to;
}
async function editSecs(b) {
  // 先等外部清單，再同步讀取、修改及儲存，避免同時改動互相覆蓋。
  const folders = await folderSecs();
  const d = webSecs();
  d.order = mergedSections(d,folders);
  const clean = x => Array.from(String(x || '').replace(/[\/\n\r\t]/g, ' ').trim()).slice(0, 24).join('');
  const name = clean(b.name);
  if (b.op === 'add') {
    if (!name) throw new Error('分區名稱不能空著');
    if (d.order.includes(name)) throw new Error('已經有這個分區');
    d.removed = d.removed.filter(n => n !== name); delete d.rename[name]; d.order.push(name);
  } else if (b.op === 'del') {
    d.order = d.order.filter(n => n !== name); if (!d.removed.includes(name)) d.removed.push(name);
    for (const k of Object.keys(d.assign)) if (d.assign[k] === name) delete d.assign[k];
  } else if (b.op === 'ren') {
    renameSection(d, name, clean(b.to));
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
const launchSections = new Map();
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
const TTYOFF = new Map();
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
// 解綁檢查期間不再開新視窗，也不讓之前取到的帳號物件在解綁後啟動。
const unlinking = new Set(), accountLaunches = new Map();
async function launchPane(a, ...args) {
  if (!a || (ACCOUNTS[a.id] !== a && drafts[a.id] !== a) || unlinking.has(a.id)) throw new Error('帳號已解綁或正在解綁');
  accountLaunches.set(a.id, (accountLaunches.get(a.id) || 0) + 1);
  try { return await launchAccountPane(a, ...args); }
  finally {
    const n = accountLaunches.get(a.id) - 1;
    if (n) accountLaunches.set(a.id, n); else accountLaunches.delete(a.id);
  }
}
async function launchAccountPane(a, name, cwd, args, options = {}) {
  if (!canLaunch(a)) throw new Error('這個帳號或 tmux 目前不能啟動');
  if (!usableDir(cwd)) throw new Error('讀不到這個工作目錄：' + (cwd || '尚未設定'));
  if (!options.login) await checkLaunchDirectory(cwd);
  ensureComputerUse(a, cwd);
  if (a.provider === 'gemini' && a.ghome) { fs.mkdirSync(a.ghome, { recursive: true, mode: 0o700 }); gemLinkHome(a.ghome); } // 真家目錄新加的項目補連過去
  if (a.provider === 'codex' && a.extra) fs.mkdirSync(codexHomeOf(a), { recursive: true, mode: 0o700 });
  if (!options.argv && !options.login) args = withUnifyPerm(a, args);
  const argv = options.argv || [a.cmd, ...a.args, ...chromeArgs(a, args), ...args];
  const {flags, command} = launchCommand(a, name, options, inLaunchDirectory(cwd, argv));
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
function launchCommand(a, name, options, argv) {
  const launchEnv = { ...inheritedIdentity(), ...a.env, ...options.env, BRIDGE_PORT: String(PORT), BRIDGE_CONFIG: CONFIG_FILE,
    PATH: [path.dirname(BRIDGE_BIN), process.env.PATH || ''].join(path.delimiter) };
  if (a.extra && a.provider !== 'claude') {
    for (const key of ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','GEMINI_API_KEY','GOOGLE_API_KEY','GOOGLE_APPLICATION_CREDENTIALS']) launchEnv[key] = null;
  }
  if (a.provider !== 'claude' && sharedOn(a)) launchEnv.PLAYWRIGHT_MCP_EXTENSION_TOKEN = null;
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
  return {flags, command};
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
// 對話在自己的終端機裡用 claude -p 派出去的背景工作，也有自己的編號、也可能改名，但它沒有輸入框：
// 往上找得到另一個 Claude 對話＝它是被派出去的，它的視窗其實是母對話的，不能把名字打進去
async function nestedClaude(pid) {
  const parent = new Map();
  for (const [p, list] of await psChildren()) for (const c of list) parent.set(c, p);
  const claudes = new Set((await claudeSessionFiles(true)).map(x => x.j.pid));
  for (let p = parent.get(pid), n = 0; p > 1 && n < 60; p = parent.get(p), n++) if (claudes.has(p)) return true;
  return false;
}
// 真的去打 /rename。跟網頁送訊息用同一個記號：正在改名時送來的訊息會先排隊，不會接在 /rename 後面
async function renameInto(key, s, title) {
  if (await nestedClaude(s.j?.pid)) return 'nested';
  if (sendingChat.has(key)) return 'blocked';
  sendingChat.add(key);
  try { return await pasteRename(s.t, title); } finally { sendingChat.delete(key); }
}
const renameTried = new Map();
const renameSent = new Map(); // 對話 → { title, n }：同一個名字送出幾次了，5 次還沒改成就不再打（標題照樣記著、清單照樣顯示）
async function renameTick() {
  const want = renameWant();
  for (const [sid, title] of Object.entries(want)) {
    const hits = (await claudeSessionFiles(false)).filter(x => x.j.sessionId === sid);
    const hit = hits.filter(x => x.acct === hits[0]?.acct).pop(); // 第一個有這個對話的帳號，裡面最後一筆
    const acct = hit?.acct ?? null, j = hit?.j ?? null;
    const checked = TRIAL && j && await trialTarget(acct + ':' + sid);
    if (TRIAL && (!checked?.t || checked.j?.pid !== j.pid)) continue;
    if (!j) { if (Date.now() - (renameTried.get(sid) || 0) > 6 * 3600e3) renameDone(sid); continue; } // 對話不在跑了：留著給清單顯示，久了才清
    if (j.name === title) { renameDone(sid); renameSent.delete(sid); continue; }
    if (j.entrypoint === 'sdk-cli') continue; // 背景派工沒有輸入框可以打
    if (j.status === 'busy') continue; // 視窗窄的時候，畫面上的「esc to interrupt」會被切掉，所以登記檔的狀態也要看
    const sent = renameSent.get(sid);
    if (sent?.title === title && sent.n >= 5) continue;
    if (Date.now() - (renameTried.get(sid) || 0) < 30000) continue;
    const s = TRIAL ? checked : await findSession(`${acct}:${sid}`).catch(() => null);
    if (!s?.t) continue;
    const scr = await capture(s.t, 14).catch(() => '');
    if (BUSY_RE.test(scr) || WAIT_RE.test(scr) || (queue.get(`${acct}:${sid}`) || []).length) continue;
    renameTried.set(sid, Date.now());
    const how = await renameInto(`${acct}:${sid}`, s, title).catch(e => { console.warn('代打改名：' + e.message); });
    if (how === 'ok') renameSent.set(sid, { title, n: sent?.title === title ? sent.n + 1 : 1 });
  }
}
// 開在哪個分區，就開在同名資料夾裡，新對話一開就知道是哪方面的事
// 「01M-客戶名」這種分區 → 01M…/客戶名 資料夾；找不到同名資料夾才退回總資料夾
function secDir(section) {
  const name = String(section || '');
  const m = name.match(/^(\d+[A-Z]?)-(.+)$/);
  if (!name || /[\\/]/.test(name) || name.includes('..')) return ROOT;
  const direct = path.join(ROOT,name);
  if (usableDir(direct)) return direct;
  if (m) {
    const bases = fs.readdirSync(ROOT).filter(d => /^\d+[A-Z]?/.exec(d)?.[0] === m[1] && !d.startsWith(m[1] + '-'))
      .map(d => path.join(ROOT,d)).filter(d => usableDir(d));
    const matches = bases.map(d => path.join(d,m[2])).filter(d => usableDir(d));
    if (matches.length === 1) return matches[0];
    if (bases.length === 1) return bases[0];
  }
  return ROOT;
}
async function taskWorkspace(section, opt) {
  let cwd = opt.cwd;
  // 舊版可能把客戶分區開在另一位客戶的資料夾。換家保留正確子目錄，排除同組錯案。
  const client = /^(\d+[A-Z]?)-.+$/.exec(opt.assignSec || '');
  if (cwd && client && usableDir(ROOT)) {
    const top = path.relative(ROOT,cwd).split(path.sep)[0];
    if (/^\d+[A-Z]?/.exec(top)?.[0] === client[1]) {
      const target = secDir(opt.assignSec);
      if ((cwd !== target && !cwd.startsWith(target + path.sep)) || (top.startsWith(client[1] + '-') && top !== opt.assignSec)) cwd = target;
    }
  }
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
  return cwd;
}

async function retryTaskOwner({acct, section, text, opt, cwd, name, t}) {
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
      if (p2 && (p2.state === '好了' || /開不起來|沒好|看畫面/.test(p2.state || ''))) { pending.set(name, { ...p2, at: Date.now() }); return {done:true}; }
    }
    pending.set(name, { state: '改用開它的帳號重開，還沒好，按「看畫面」看它卡在哪', ask: true, at: Date.now() });
    return {done:true};
  }
  return {state:'這段對話是別的帳號開的，Claude 在問要退出、換登入還是複製一份，按「看畫面」自己選', ask:true};
}

async function inspectClaudeTask(job, poll) {
  const {acct, t, pid, resuming} = job;
  if (resuming) {
    const pick = await answerResumeChoice(t);
    if (pick) {
      job.resumePick = pick;
      return {state:RESUME_NOTE_TEXT[pick] + '中'};
    }
  }
  const screen = await visiblePane(t);
  if (otherAcctScreen(screen)) return retryTaskOwner(job);
  const ask = startupQuestion('claude', screen, setupQuestion, WAIT_RE);
  if (ask) return ask;
  const kids = await psChildren();
  let found = null;
  for (const d of descendants(kids, pid)) {
    if (fs.existsSync(path.join(ACCTS[acct].cfg, 'sessions', d + '.json'))) found = d;
  }
  const scr = await capture(t, 30);
  if (otherAcctScreen(scr)) return retryTaskOwner(job);
  if (!found && /Esc to close/i.test(scr) && !/trust|信任/i.test(scr)) {
    await tm(t, ['send-keys', '-t', t.pane, 'Escape']).catch(() => {});
    return;
  }
  if (!found || poll < 2) return;
  await sleep(1500);
  const verified = await confirmClaudeTask(job, found);
  if (!verified.ready || !job.opt.rc || job.rcChecked || !autoRC()) return verified;
  job.rcChecked = true;
  if (pendT.get(job.name) !== t) return {done:true};
  try {
    if (await rcEnsure(t)) await sleep(2500);
  } catch (e) { console.warn('自動開遠端控制：' + e.message); }
  // 遠端控制可能又打開確認頁，送出第一句前再檢查一次。
  return confirmClaudeTask(job, found);
}

async function confirmClaudeTask(job, found) {
  const screen = await visiblePane(job.t);
  if (otherAcctScreen(screen)) return retryTaskOwner(job);
  return startupQuestion('claude', screen, setupQuestion, WAIT_RE) || {ready:true, found};
}

async function inspectTask(job, poll) {
  const {a, t, name} = job;
  try { await run(TMUX, ['-S', t.sock, 'has-session', '-t', '=' + name], { timeout: 5000 }); }
  catch (e) {
    if (e.killed || e.signal) return { state: '開啟中，等終端機回應' }; // 沒回應不代表視窗不見，下一輪再問
    throw new Error("can't find session");
  }
  if (a.provider === 'claude') return inspectClaudeTask(job, poll);
  if (a.provider === 'codex') {
    if (await skipCodexUpdate(t)) return {state:'跳過 Codex 更新提示'};
    if (/Update ran successfully! Please restart Codex/i.test(await visiblePane(t))) throw new Error('Codex 已更新，請在原對話重試');
  }
  return checkPrompt(() => visiblePane(t), s => setupReady(a, s),
    s => startupQuestion(a.provider, s, setupQuestion, WAIT_RE), sleep);
}

async function paneMissing(name) {
  try { await run(TMUX, ['-L', HOST, 'has-session', '-t', '=' + name], { timeout: 3000 }); return false; }
  catch (e) { return !e.killed && !e.signal && /can't find session|no server running|error connecting to .*No such file/i.test(e.stderr || ''); }
}
// Codex 新對話的第一句，以那個視窗的對話紀錄為準。畫面清空、開始轉圈、按過 Enter 都不算收到。
// 途中跳出問題就停下來等人回答。送出後只核對、不重貼；一分鐘還對不上就請人看。
async function finishCodexFirst({ acct, name, t, text }) {
  const check = { state: '正在送出第一句', first: true, at: Date.now() };
  firstChecks.set(check, { text, started: check.at, pane: t.pane, acct });
  pending.set(name, check);
  invalidateList();
  const active = () => pendT.get(name) === t && pending.get(name) === check;
  const status = ask => {
    delete check.ask; delete check.setup;
    check.state = progress.entered ? '正在確認 Codex 已收到第一句' : '正在送出第一句';
    Object.assign(check, ask, { at: Date.now() });
  };
  const progress = {
    active,
    onEnter: () => status(),
    question(screen) {
      const ask = startupQuestion('codex', screen, setupQuestion, WAIT_RE);
      if (ask) status(ask);
      return !!ask;
    },
  };
  let waited = 0, human = 0;
  while (active() && waited < 60e3 && human < 1800) {
    const since = Date.now();
    try {
      if (check.ask || progress.entered) {
        const screen = await visiblePane(t);
        if (!active()) return;
        if (!screen.trim()) { await sleep(900); waited += Date.now() - since; continue; }
        if (!codexFirstComposer(screen, text) && progress.question(screen)) { human++; await sleep(1000); continue; }
        status();
      }
      if (!progress.entered) await paste(t, text, true, progress);
    } catch (e) {
      if (/can't find|no server/.test(e.message) && await paneMissing(name)) {
        if (active()) throw e;
        return;
      }
    }
    if (!active()) return;
    if (progress.entered && !check.ask) listRefresh().catch(() => {}); // 查清單時會順便核對收件
    await sleep(1000);
    waited += Date.now() - since;
  }
  if (!active() || check.ask) return;
  // 留著這筆：之後紀錄出現就會自動解除；在那之前，後面的話不能貼進還沒確認的草稿
  Object.assign(check, { review: true, state: progress.entered ? '還沒收到 Codex 的收件紀錄' : '第一句還沒送出', at: Date.now() });
}

async function finishTask(job, {found}) {
  const {acct, opt, text, name, t, resumePick} = job;
  if (!found) {
    if (text && job.a.provider === 'codex') return finishCodexFirst(job);
    if (text) await paste(t, text);
    pending.set(name, {state:'好了', at:Date.now(), awaitingRow:true});
    invalidateList();
    return;
  }
  if (text) await paste(t, text);
  const j = JSON.parse(fs.readFileSync(path.join(ACCTS[acct].cfg, 'sessions', found + '.json'), 'utf8'));
  if (resumePick) resumeNoteAdd(`${acct}:${j.sessionId}`, resumePick);
  pending.set(name, { state: '好了', key: `${acct}:${j.sessionId}`, at: Date.now() });
  if (opt.assignSec) await editSecs({ op: 'assign', key: `${acct}:${j.sessionId}`, name: opt.assignSec }).catch(() => { });
}

function taskTimeout({name, a, text}) {
  pending.set(name, { state: '開太久沒好，按「看畫面」看它卡在哪', ask: true, at: Date.now() });
  notifyManager('new:slow:' + name, `開新對話開了 90 秒還沒好（${pendWhat.get(name) || a.label}）。使用者打的字：${text ? '\n' + String(text).slice(0, 1500) : '（沒有）'}`);
}

function taskFailed({name, a, cwd, text}, e) {
  const why = /can't find|no server/.test(e.message) ? (usableDir(cwd) ? '終端機視窗已結束，請在電腦查看 CLI 的啟動狀態' : `工作資料夾「${cwd}」進不去，對話沒有開`) : e.message.slice(0, 120);
  pending.set(name, { state: '開不起來：' + why, at: Date.now() });
  notifyManager('new:fail:' + name, `開新對話失敗（${a.label}，資料夾 ${cwd}）：${why}。使用者打的字沒送出去，全文：${text ? '\n' + String(text).slice(0, 1500) : '（沒有）'}`);
}

async function newTask(acct, section, text, opt = {}) {
  acct ||= defaultAccount();
  const a = ACCOUNTS[acct];
  if (!canLaunch(a)) throw new Error('這個帳號或 tmux 目前不能啟動');
  const cwd = await taskWorkspace(section, opt);
  const name = opt.scheduleName || `bridgecli-${acct}-${stamp()}-${crypto.randomBytes(3).toString('hex')}`;
  const { t, pid } = await launchPane(a, name, cwd, opt.args || [], opt);
  await tm(t, ['set-option', '-t', name, 'status', 'off']).catch(() => {});
  // 排程的首句由伺服器巡查送出，讓重啟或等待資料夾信任時仍能接續。
  if (opt.scheduleName) return { name, pane: t.pane };
  pending.set(name, { state: opt.label ? opt.label + '：開啟中' : '開啟中', at: Date.now() });
  if (opt.assignSec && a.provider !== 'claude') remember(launchSections,name,opt.assignSec,1024);
  pendT.set(name, t);
  pendWhat.set(name, a.label + (text ? '・' + String(text).replace(/\s+/g, ' ').slice(0, 12) + (String(text).length > 12 ? '…' : '') : ''));
  const resuming = (opt.args || []).some(x => /^(-r|--resume|-c|--continue)(=|$)/.test(String(x)));
  const job = {acct, a, section, text, opt, name, t, cwd, pid, resuming, resumePick:''};
  const active = () => pendT.get(name) === t;
  void watchStartup({
    sleep, active,
    inspect: poll => inspectTask(job, poll),
    show: state => pending.set(name, {...state, at:Date.now()}),
    finish: result => finishTask(job, result),
    timeout: () => taskTimeout(job),
  }).catch(e => { if (active()) taskFailed(job, e); });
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
    if (!s.schedule) {
      const stillOpen = async () => {
        try {
          const {stdout} = await tm(s.t,['list-panes','-a','-F','#{pane_id}']);
          return stdout.trim().split(/\s+/).includes(s.t.pane);
        } catch (err) {
          if (/no server running|No such file or directory/i.test(err.stderr || '')) return false;
          throw err;
        }
      };
      const until = Date.now() + 4000;
      while (await stillOpen()) {
        if (Date.now() >= until) {
          await killManaged(s.t).catch(() => {});
          if (await stillOpen()) throw new Error('終端機仍開著，請查看畫面後再試');
          break;
        }
        await sleep(250);
      }
    }
  }
  for (const m of queue.get(key) || []) qDone(key, m.id, m.sending ? 'uncertain' : 'dropped', m); // 自己按收起：排隊的字不送了，網頁把字還回輸入框；正在貼的那句不確定有沒有送到
  queue.delete(key); saveQueue();
  forgetLive(key); // 使用者自己收的：重開機後不用接回
}

export {
  RENAME_WANT, TTYOFF, accountLaunches, chromeArgs, claudeResumeTargets, claudeSessionFiles,
  closeTask, codexCtx, cuLockTick, dedupeClaude, deliver, delivering, editSecs, findRollout,
  findSession, firstLine, hasTalks, invalidateHistory, invalidateList, isManagerTitle, killManaged,
  lastLine, lastTalkOf, launchPane, launching, listBorn, listCwd, listFile, listPane, listPid, listRc,
  listRefresh, listSessions, listShared, listedTranscript, moveKeyData, movedKey, newInflight, newTask, oldNewId,
  notifyManager, oldSessions, originalKey, pendWhat, pending, readerFor, renameInto, renameTick, secOrder, sendToDesktop,
  stamp, stopping, taskClaudeSession, taskPromptReady, trialMay, unlinking, webSecs
};
