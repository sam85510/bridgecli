// 重開接續、標題、工作區與供應商設定
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ACCOUNTS, ACCTS, APP_NAME, CENV, CFG, DATA, GEMINI, GEMINI_MCP_OF, HOME, TMUX, TRIAL, TRIAL_NO,
  TRIAL_OWN, available, canLaunch, codexHomeOf, defaultClaude, drafts, executable, gemBase,
  gemSettingsOf, localPath, mainSetId, readJSON, readOptional, recheckTrial, run, sessionId,
  trialMarkOwn, trialResume, trialRows, trialSid, trialState, trialTarget, usableDir, validKey,
  writeJSONAtomic
} from '../core/runtime.mjs';
import { fileStamp, readTail, resumedCodex, resumedGemini, transcriptPath } from '../core/terminal.mjs';
import {
  chromeArgs, closeTask, editSecs, findSession, isManagerTitle, listCwd, listPid, listRc,
  listSessions, newTask, pending, secOrder, sendToDesktop, stopping, webSecs
} from '../core/sessions.mjs';

// 在啟動時接上稍後才建立的服務，避免模組循環載入。
let CLOSING, canUnlink, qDone, qPush, queue, saveQueue, tildify;
export function connectWorkspace(services) {
  ({ CLOSING, canUnlink, qDone, qPush, queue, saveQueue, tildify } = services);
}


// 每輪巡查把交接網頁管的活對話（能打字的終端機對話）記進 data/live-sessions.json：帳號、對話編號、資料夾、標題、啟動參數。
// 正常收掉（按收起、bridgecli 收、送回電腦）馬上拿掉；在終端機自己 /exit 的，伺服器還開著、不見超過 1 分鐘也拿掉。
// 伺服器開起來時，記著但已經不在的＝重開機前開著：管理視窗（notify.managerTitle）自動接回，
// 其他標「睡著」留在清單原位，打字送出或按「叫醒」才接回（開機時電腦很忙，不一次全部叫醒）。
const LIVEF = path.join(DATA, 'live-sessions.json');
const RESTORE = { managerDelayMs: 8000, goneMs: 60e3, keepDays: 7, scanEvery: 3, ...(CFG.restore || {}) };
let LIVE = readJSON(LIVEF, {});
if (!LIVE || typeof LIVE !== 'object' || Array.isArray(LIVE)) LIVE = {};

if (TRIAL) for (const [k, e] of Object.entries(LIVE)) if (!e || e.sid !== trialSid(k) || e.acct !== k.split(':')[0] || !TRIAL_OWN.has(e.sid)) delete LIVE[k];
const WAKING = new Map(); // key -> { name, at }：叫醒中（還沒開好前，打的字先排隊）
function shouldRecordLive() { return !liveBooted || liveTick++ % RESTORE.scanEvery === 0; }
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
const liveable = x => ACCOUNTS[x.acct] && x.canType && !x.scheduled && ['claude', 'codex', 'gemini'].includes(x.kind) && /^[0-9a-f-]{36}$/.test(String(x.key).split(':')[1] || '');
async function recordLive(all) {
  if (stopping) return; // 要關了（多半是關機）：不要把正在被關掉的對話當成「使用者收掉」
  const now = Date.now();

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
  for (const row of live) for (const child of row.childKeys || []) delete LIVE[child];
  await rememberLiveRows(live, now);
  expireLiveRows(live, liveKeys, batch, closed, now);
  if (!liveBooted) {
    liveBooted = true;
    if (Object.values(LIVE).some(e => e.sleep)) setTimeout(() => wakeManagers().catch(e => console.error('自動接回管理視窗', e.message)).then(() => wakeAllSleeping()).catch(e => console.error('自動叫醒', e.message)), RESTORE.managerDelayMs);
  }
  saveLive();
}
async function rememberLiveRows(live, now) {
  for (const x of live) {
    const [acct, sid] = x.key.split(':'), old = LIVE[x.key], pid = x[listPid] || 0;
    const cwd = x[listCwd] || old?.cwd || '';
    LIVE[x.key] = {
      acct, sid, kind: x.kind, cwd, title: x.title, section: x.section || '', seen: now, since: old?.since || now, pid,
      ...(x.kind === 'claude' ? { rc: typeof x[listRc] === 'boolean' ? x[listRc] : !!old?.rc } : {}), // 遠端控制有沒有開（看不到底列時沿用上次的）
      args: old && old.pid === pid && Array.isArray(old.args) ? old.args : (pid ? await launchFlags(pid, ACCOUNTS[acct]) : []),
    };
  }
}
function expireLiveRows(live, liveKeys, batch, closed, now) {
  for (const [key, e] of Object.entries(LIVE)) {
    if (liveKeys.has(key)) continue;
    if (TRIAL && batch.uncertain?.has(key)) continue;
    if (TRIAL && !closed.has(key)) {
      delete LIVE[key];
      continue;
    }
    // 舊版可能把另一個存檔記在同一個 Codex 程序。不要替它再開一個終端機。
    if (!liveBooted && !e.sleep && e.kind === 'codex' && e.pid &&
        live.some(x => x.acct === e.acct && x[listPid] === e.pid && !x.key.includes(':new-') && x[listCwd] === e.cwd)) {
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
  await checkWakeTarget(key);
  const e = LIVE[key];
  const w = WAKING.get(key);
  if (!w && !e?.sleep) throw new Error('這個對話不是睡著的');
  if (w) { // 已經在叫了：字先排隊，開好再送
    if (!text) return { name: w.name, waking: true };
    const m = qPush(key, text);
    return { queued: m.id, waking: true };
  }
  const who = acct && ACCTS[acct] && e.kind === 'claude' ? acct : e.acct;
  const mark = { name: '', at: Date.now() };
  WAKING.set(key, mark); // 先佔住：連續兩句同時到，只能開一個視窗
  let m = null;
  try {
    const why = await sleepWhy({ ...e, acct: who });
    if (why) { e.why = why; saveLive(); throw new Error(why); }
    // 這句先存進排隊，開好才送。只放在記憶體的話，叫醒途中主機重開就不見了
    if (text) m = qPush(key, text);
    const options = { cwd: e.cwd, args: wakeArgs(e), label: '叫醒', rc: e.kind === 'claude' && (e.rc === true || isManagerTitle(e.title)) };
    const r = TRIAL ? await trialResume(key, who, '', options) : await newTask(who, '', '', options);
    if (e.kind === 'gemini') resumedGemini.set(r.name, e.sid);
    if (e.kind === 'codex') resumedCodex.set(r.name, e.sid);
    WAKING.set(key, { name: r.name, at: Date.now() });
    delete e.why; saveLive();
    return { ...r, woke: true, ...(m ? { queued: m.id } : {}) };
  } catch (err) {
    WAKING.delete(key);
    const rows = queue.get(key); // 會跟送的人說沒送成，這句就不能還留著等下次叫醒又送一次
    if (m && rows?.includes(m)) { rows.splice(rows.indexOf(m), 1); if (!rows.length) queue.delete(key); saveQueue(); }
    throw err;
  }
}
function wakeArgs(e) {
  const flags = Array.isArray(e.args) ? e.args : [];
  const args = e.kind === 'gemini' ? [...flags, '--conversation=' + e.sid] : e.kind === 'codex' ? [...flags, 'resume', e.sid] : [...flags, '-r', e.sid];
  return args;
}
async function checkWakeTarget(key) {
  if (TRIAL) {
    const state = await trialState(key);
    if (!state || (!state.closed && !WAKING.has(key))) throw new Error(TRIAL_NO);
  }
}

// ① Claude 2.1.347 起，接回「別的帳號開的」對話會先跳「This session belongs to another account」（退出／換登入／複製到目前帳號），沒人選就一直卡著。
//    三個帳號的對話存檔放在同一個資料夾（projects 連到同一處），存檔裡 type: session-owner 記著是哪個帳號開的。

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
  return Object.entries(LIVE).filter(([k, e]) => ACCOUNTS[e.acct] && e.sleep && !have.has(k) && !sids.has(e.sid)).map(([key, e]) => {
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

// /api/links：從整份存檔（不只載入的那段）找對話裡出現過的網址（只看看得到的話：你講的、AI 回的），去重、最新的在上面
// 存檔只會往後加 → 記住掃到哪個位置，下次只讀新加的那段；檔變小（被重寫）才整份重掃。檔沒變就直接回上次的
const LINK_RE = /https?:\/\/[^\s<>"'`\\　-鿿＀-￯（）「」『』【】《》〈〉，。、；：！？]+/gi;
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
  if (c && c.stamp === fileStamp(st)) return c.map;
  if (!c || c.ino !== st.ino || st.size <= c.size) c = { off: 0, map: new Map() };
  else c = {off:c.off,map:new Map([...c.map].map(([k,v])=>[k,{...v}]))};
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
  c.size = st.size; c.ino = st.ino; c.stamp = fileStamp(st);
  linkCache.set(file, c);
  if (linkCache.size > 60) linkCache.delete(linkCache.keys().next().value);
  return c.map;
}
// 釘選的網頁：data/linkpins.json { all: [ {url,title,host,at} ], chats: { 對話key: [ … ] } }；all＝全部對話共用（預設）
const LPINF = path.join(DATA, 'linkpins.json');
// 用量總覽的帳號順序：data/usage-order.json { order: [帳號名…] }，所有裝置共用
const UORDF = path.join(DATA, 'usage-order.json');
function usageOrder() { const j = readJSON(UORDF, {}); return Array.isArray(j.order) ? j.order : null; }
const URL_OK = u => typeof u === 'string' && u.length <= 2000 && /^https?:\/\/[^\s]+$/i.test(u) && (() => { try { return !!new URL(u).host; } catch { return false; } })();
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
let mergedTitles;
function cliTitleMap() {
  const sources = [];
  for (const f of (Array.isArray(CFG.cliTitleFiles) ? CFG.cliTitleFiles : []).map(localPath).filter(Boolean)) {
    let st; try { st = fs.statSync(f); } catch { titleFileCache.delete(f); continue; }
    let c = titleFileCache.get(f);
    if (!c || c.stamp !== fileStamp(st)) {
      let v = {}; try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) v = j; } catch { }
      titleFileCache.set(f, c = { stamp:fileStamp(st), v });
    }
    sources.push(c);
  }
  if (mergedTitles?.sources.length===sources.length &&
      sources.every((c,i)=>c===mergedTitles.sources[i])) return mergedTitles.out;
  const out=Object.create(null);
  for (const c of sources) for (const [k,n] of Object.entries(c.v)) {
    if (typeof n==='string' && n.trim()) out[k]=n.trim();
  }
  mergedTitles={sources,out};
  return out;
}
const codexIndexCache = new Map(); // 檔案 → { ino, off, names: Map(對話編號 → { n, at }) }
function codexThreadNames(a) {
  const file = path.join(codexHomeOf(a), 'session_index.jsonl');
  let st; try { st = fs.statSync(file); } catch { codexIndexCache.delete(file); return null; }
  let c = codexIndexCache.get(file);
  if (!c || c.ino !== st.ino || st.size < c.size || (st.size === c.size && c.stamp !== fileStamp(st))) c = { ino: st.ino, off: 0, names: new Map() }; // 換檔或被截短：從頭讀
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
  c.size = st.size; c.stamp = fileStamp(st);
  codexIndexCache.set(file, c);
  return c.names;
}
// 網頁上改的名字由呼叫的地方最後再蓋（webTitles）；這裡管：名字表（對話編號、pid）> Codex 自己記的 > 原本的（第一句）
// 同一輪清單共用名字表及各帳號的索引。下一輪仍檢查檔案版本。
function titlesForList() {
  let names;
  const indexes=new Map();
  return (kind,a,sid,pid,fallback)=>{
    names ??= cliTitleMap();
    const named=(sid && names[sid]) || (pid && names['pid'+pid]);
    if (named) return named;
    if (kind!=='codex' || !sid || !a) return fallback;
    if (!indexes.has(a)) indexes.set(a,codexThreadNames(a));
    return indexes.get(a)?.get(sid)?.n || fallback;
  };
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
    return selfInfo(b);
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
  if (b.op === 'todesk') {
    const s = TRIAL ? target : await findSession(key);
    if (!s?.t) throw new Error('這個對話不是交接網頁開的終端機，本來就在桌面');
    const r = await sendToDesktop(s, 5000);
    return { ok: true, key, ...r };
  }
  if (b.op === 'close') {
    const s = TRIAL ? target : await findSession(key);
    if (!s?.t) throw new Error('這個對話不是交接網頁開的終端機，不能從這裡收');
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
function selfInfo(b) {
  const sid = String(b.sid || ''); if (!sessionId.test(sid)) throw new Error('對話編號不對');
  const t = webTitles(), a = webSecs().assign, key = Object.keys(t).concat(Object.keys(a)).find(k => k.endsWith(':' + sid)) || '';
  const known = !!key || Object.values(ACCTS).some(a => claudeSessionIn(a, sid));
  return { ok: true, known, key, title: t[key] || '', section: a[key] || '', titles: Object.values(t) };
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
function cliLoggedIn(a) {
  return a.provider === 'claude' ? jsonHas(a.loginFile, 'oauthAccount') : otherLoggedIn(a);
}
function cliStatus() {
  return [...Object.values(ACCOUNTS), ...Object.values(drafts)].filter(available).map(a => {
    const loggedIn = cliLoggedIn(a);
    return { id: a.id, label: a.label, kind: a.provider, setup: !!drafts[a.id], installed: !!a.cmd, loggedIn, phoneOK: canLaunch(a) && (a.provider !== 'codex' || !!a.deviceAuth), localOK: canLaunch(a), unlinkable: canUnlink(a),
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
    env: a.provider === 'claude' && sc.token ? { PLAYWRIGHT_MCP_EXTENSION_TOKEN: sc.token } : {} };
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
  if (name === sharedCfg().name) t += 'default_tools_approval_mode = "prompt"\n';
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
    const wrapper = launcherText(a.cmd);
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
// 權限旗標只讀文字啟動腳本。原生執行檔可能有數百 MB，內含的說明文字也不是啟動參數。
function launcherText(file) {
  if (!file) return '';
  let fd;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return '';
    fd = fs.openSync(file, 'r');
    const data = Buffer.alloc(stat.size);
    const n = fs.readSync(fd, data, 0, data.length, 0);
    const bytes = data.subarray(0,n);
    return bytes.includes(0) ? '' : bytes.toString('utf8').trim();
  } catch { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function permOf(a, live) {
  const wrapper = launcherText(a.cmd), extra = unifyPermArgs(a, a.args), flags = [...a.args, ...extra].join(' '), argv = [flags, wrapper].join(' ');
  if (a.provider === 'claude') {
    return claudePermission(a, live, argv);
  }
  if (a.provider === 'codex') {
    return codexPermission(a, flags, argv);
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
function claudePermission(a, live, argv) {
  const s = readJSON(path.join(a.cfg, 'settings.json')), set = s.permissions || {};
  const flag = argv.match(/--permission-mode[ =](\w+)/)?.[1];
  const base = /--dangerously-skip-permissions/.test(argv) ? 'bypassPermissions' : flag || set.defaultMode || 'default';
  return { mode: live || MODE_ZH[base] || base, sandbox: s.sandbox?.enabled ? '終端機有沙盒' : SB_ALL, allow: (set.allow || []).length, deny: (set.deny || []).length };
}
function codexPermission(a, flags, argv) {
  const top = codexToml(a).split(/\n\s*\[/)[0];
  const bypass = /--dangerously-bypass|--yolo/.test(argv);
  const ap = flags.match(/(?:^|\s)(?:-a|--ask-for-approval)[ =]([\w-]+)/)?.[1] || top.match(/^\s*approval_policy\s*=\s*"([^"]+)"/m)?.[1] || 'on-request';
  const sb = flags.match(/(?:^|\s)(?:-s|--sandbox)[ =]([\w-]+)/)?.[1] || top.match(/^\s*sandbox_mode\s*=\s*"([^"]+)"/m)?.[1] || 'workspace-write';
  const AP = { never: '全部自動（不問）', 'on-request': '要時才問', 'on-failure': '失敗才問', untrusted: '每次都問' };
  const SB = { 'danger-full-access': SB_ALL, 'workspace-write': '只能改工作資料夾', 'read-only': '只能讀' };
  return { mode: bypass ? '全部自動（不問）' : AP[ap] || ap, sandbox: bypass ? SB_ALL : SB[sb] || sb };
}
function acctInfo(a, live) {
  return { id: a.id, label: a.label, kind: a.provider, loggedIn: !!cliLoggedIn(a), canLaunch: canLaunch(a), perm: permOf(a, live), tools: toolsOf(a),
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
        if (!await syncBrowserAccount(a, sc, want, srv)) continue;
        done.push(`${a.label}：${want ? '接上' : '拿掉'}共用 Chrome`);
      } catch (e) { done.push(`${a.label}：沒改成（${String(e.message).slice(0, 80)}）`); }
    }
  } finally { sharedBusy = false; }
  if (done.length) console.log('共用 Chrome', done.join('；'));
  return done;
}
async function syncBrowserAccount(a, sc, want, srv) {
  if (a.provider === 'claude') {
    const cur = claudeMcp(a)[sc.name];
    const same = cur && JSON.stringify(cur.args) === JSON.stringify(srv.args) && JSON.stringify(cur.env || {}) === JSON.stringify(srv.env);
    if (want === !!cur && (!want || same)) return false;
    const bin = executable(a.loginCommand || 'claude');
    if (!bin) return false;
    const env = { ...process.env, ...a.env, ...a.loginEnv };
    for (const k of Object.keys(env)) if (env[k] === null) delete env[k];
    if (cur) await run(bin, ['mcp', 'remove', '-s', 'user', sc.name], { env, timeout: 30000 }).catch(() => {});
    if (want) await run(bin, ['mcp', 'add-json', '-s', 'user', sc.name, JSON.stringify({ type: 'stdio', ...srv })], { env, timeout: 30000 });
  } else if (a.provider === 'codex') {
    const file = path.join(codexHomeOf(a), 'config.toml'), old = codexToml(a);
    let text = tomlDrop(old, sc.name);
    if (want) { for (const n of sc.replace?.codex || []) text = tomlDrop(text, n); text = text.replace(/\s*$/, '\n') + tomlServer(sc.name, srv); }
    if (text.trim() === old.trim()) return false;
    await fsp.writeFile(file + '.bak-' + APP_NAME, old, { mode: 0o600 });
    await fsp.writeFile(file + '.tmp', text, { mode: 0o600 }); await fsp.rename(file + '.tmp', file);
  } else {
    const file = GEMINI_MCP(a), old = readJSON(file), j = { ...old, mcpServers: { ...(old.mcpServers || {}) } };
    if (want) j.mcpServers[sc.name] = srv; else delete j.mcpServers[sc.name];
    if (JSON.stringify(j) === JSON.stringify(old)) return false;
    if (fs.existsSync(file)) await fsp.copyFile(file, file + '.bak-' + APP_NAME);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file + '.tmp', JSON.stringify(j, null, 4), { mode: 0o600 }); await fsp.rename(file + '.tmp', file);
  }
  return true;
}


// 以 unify.base（預設主帳）為準：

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
  const argv = [...a.args, launcherText(a.cmd)].join(' ');
  if (/--dangerously-skip-permissions/.test(argv)) return 'bypassPermissions';
  return argv.match(/--permission-mode[ =](\w+)/)?.[1] || readJSON(path.join(a.cfg, 'settings.json')).permissions?.defaultMode || 'default';
}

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
  // 共用瀏覽器不能繼承 Claude 的略過核准模式。
  if (a.provider !== 'claude' && sharedOn(a) && ['bypassPermissions','dontAsk','auto'].includes(mode)) return [];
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
  if (!base) return { ok: false, error: '找不到主帳（unify.base 要是可用的 Claude 帳號）' };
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

export {
  GEMINI_MCP, GEM_USAGE, LIVE, LPINF, MPINF, NATIVE_TOOLS, PINF, PREF_F, TITF, UNIFY, UORDF,
  WAKING, acctInfo, acctLoggedIn, acctUuid, agyBin, agyUsage, canonTool, checkWaking,
  chromeProfileName, cliLoggedIn, cliStatus, codexToml, forgetLive, linkPinSet, linkPinsFor,
  linksOf, liveable, msgPinSet, msgPinsAll, msgPinsOf, noteEvents, notesRecent, otherLoggedIn,
  pickManagers, prefs, recordLive, resumeAcctFor, roleInstalled, runUnify, saveLive, selfEdit,
  setNoAsk, setPref, sharedCfg, sharedOn, sharedReady, sharedServer, shouldRecordLive, sleepRows,
  syncSharedChrome, titlesForList, tomlServer, toolsOf, tq, tsMsServer, unifyState, unifyView,
  usageOrder, wakeSession, webPins, webPinsSafe, webTitles, withCfgLock, withUnifyPerm
};
