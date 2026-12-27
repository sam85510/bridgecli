// 排程和分工
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ACCOUNTS, ACCTS, CFG, DATA, SOCKET, TMUX, TRIAL, WORKSPACES, canLaunch, defaultAccount,
  defaultWorkspace, localPath, recheckTrial, trialTarget, usableDir, workspaces, writeJSONAtomic
} from '../core/runtime.mjs';
import {
  GEM_BUSY, WAIT_RE, boxScreen, capture, codexEntries, descendants, geminiEntries, listLimit, paste, pasteChat,
  psChildren, skipCodexUpdate, socketPanes, tm, transcriptPath
} from '../core/terminal.mjs';
import {
  closeTask, findSession, launching, listPane, listSessions, moveKeyData, newTask, originalKey, readerFor,
  stamp, taskClaudeSession, taskPromptReady, unlinking
} from '../core/sessions.mjs';
import { hasDraft, inputBlock, sendingChat, waitingNow } from '../chat-input.mjs';
import { WAKING } from '../providers/workspace.mjs';
import { BUSY_RE, qDone, qPush, queue, saveQueue } from './usage.mjs';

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
function scheduledWait(scr) { return waitingNow(scr) || SCHEDULE_WAIT.test(scr); }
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
  if (unlinking.has(s.acct)) {
    if (slotAt !== null) return;
    throw new ScheduleInputError('帳號正在解綁');
  }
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
    await sendScheduledPrompt(r, t, s, scr, busy);
    return;
  }
  if (busy || !s.ready || queue.get(scheduledKey(r))?.length) { scheduleIdle.delete(r.token); return; }
  const idleSince = scheduleIdle.get(r.token) || now;
  scheduleIdle.set(r.token, idleSince);
  if (now - idleSince >= SCHEDULE_IDLE) await closeScheduledRun(r, s, false);
}
async function sendScheduledPrompt(r, t, s, scr, busy) {
  if (s.codex && await skipCodexUpdate(t)) return; // 更新提示按掉，下一輪再看好了沒
  const ready = s.ready && (s.codex || s.gemini ? taskPromptReady(ACCOUNTS[r.acct], scr) : /^\s*❯(?:[^\S\n]|$)/m.test(scr));
  if (!ready || busy) return;
  const state = readSchedules(), current = state.active.find(x => x.token === r.token);
  if (!current || current.closing || scheduleClosing.has(r.token)) return;
  // 先記下開始送出。重啟撞到送字途中時，保留對話但不重送首句。
  current.phase = 'sending';
  writeSchedules(state);
  let sent = false;
  try {
    if (s.codex) { const progress = {}; await paste(t, r.text, true, progress); sent = !!progress.entered; }
    else { await paste(t, r.text); sent = true; }
  }
  finally {
    updateActiveRun(r.token, (live, latest) => {
      live.phase = sent ? 'sent' : 'sending';
      recordScheduleEnd(latest, live, sent ? '已送出' : '送出失敗', sent ? '已送出交代，等待結果' : '首句送出失敗');
    });
  }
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

// 貼之前先把「正在送」存進檔案：貼到一半主機關掉，重開後才知道這句不能再貼一次
async function flushOne(key) {
  const arr = queue.get(key), acct = key.split(':')[0];
  if (!arr?.length || sendingChat.has(key) || WAKING.has(key) || unlinking.has(acct) || !ACCOUNTS[acct]) return;
  if (arr.some(m => m.sending)) return; // 對話換編號前就在送的那句，還沒送完
  sendingChat.add(key);
  try {
    const s = TRIAL ? await trialTarget(key) : await findSession(key, false, arr[0].at);
    if (!s?.t || launching(s.t)) return; // 開新對話的第一句還沒送完
    // 排在暫時編號底下、主機又重開過：搬到正式編號，網頁才看得到，也不會跟那邊的同時貼
    if (s.key && s.key !== key) { moveKeyData(key, s.key); return kickQueue(s.key); }
    await skipCodexUpdate(s.t);
    const scr = await capture(s.t, 14);
    if (inputBlock(scr) || (s.schedule ? scheduledWait(scr) : waitingNow(scr))) return;
    if ((s.codex || s.gemini || s.schedule) && (s.gemini ? GEM_BUSY : BUSY_RE).test(scr)) return; // Claude 忙的時候也直接送，它會中途讀到
    if (hasDraft(await boxScreen(s.t).catch(() => ''))) return; // 有人打到一半：等他送出或清掉，不用先記「正在送」
    if (TRIAL) await recheckTrial(s.t);
    const m = arr[0];
    if (!m || queue.get(key) !== arr || WAKING.has(key) || unlinking.has(acct) || !ACCOUNTS[acct]) return;
    m.sending = Date.now();
    if (!saveQueue()) { delete m.sending; return; }
    let result;
    try { result = await pasteChat(s.t, m.text); }
    catch (e) { console.error('排隊送出，結果不明', e.message); result = { uncertain: true }; }
    if (result.blocked) delete m.sending; // 還沒貼，留在原位下一輪再送
    // 貼字途中對話可能換了編號，這句已經跟著搬走：到它現在的位置收掉
    const [at, rows] = [...queue].find(([, list]) => list.includes(m)) || [];
    if (rows && !result.blocked) {
      rows.splice(rows.indexOf(m), 1);
      qDone(at, m.id, result.uncertain ? 'uncertain' : 'sent', m);
      if (!rows.length) queue.delete(at);
    }
    saveQueue();
    if (result.ok && rows?.length) kickQueue(at);
  } finally { sendingChat.delete(key); }
}
// 剛排進來的馬上試一次，不等下一輪巡查
function kickQueue(key) {
  setTimeout(() => flushOne(key).catch(e => console.error('排隊送出', e.message)), 120).unref();
}
async function flushQueues() {
  await Promise.all([...queue].map(([key, arr]) => {
    if (!arr.length) { queue.delete(key); return null; }
    return flushOne(key).catch(e => console.error('排隊巡查', e.message));
  }));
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

export {
  SCHEDULE_FILE, SCHEDULE_MODES, SCHEDULE_PERIOD, ScheduleInputError, addScheduledRows,
  checkSchedules, checkSpawns, closeScheduledRun, deleteSchedule, findScheduledSession,
  flushQueues, readSchedules, saveSchedule, scheduleInput, scheduleView, scheduledKey,
  kickQueue, scheduledWait, sendingChat as sendingQueue, spawnTask, startSchedule, touchSchedule, watchScheduledRuns,
  writeSchedules
};
