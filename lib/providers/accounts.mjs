// 交接、帳號設定與解綁
import { updateMenu } from '../codex-start.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import {
  ACCOUNTS, ACCTS, CFG, CODEX, CODEX_HOME, CONFIG_FILE, DATA, GEMINI, HOME, LOGIN_PREFIX, SOCKET,
  TMUX, TRIAL, TRIAL_NO, accessible, addClaudeEntry, available, canLaunch, defaultAccount,
  defaultWorkspace, drafts, executable, gemBase, gemSettingsOf, localPath, ofKind, readJSON,
  recheckTrial, run, sleep, stageAccount, trialState, usableDir, writeJSONAtomic
} from '../core/runtime.mjs';
import {
  WAIT_RE, capture, codexMessages, parse, parseCodex, parseGemini, paste, readTail,
  skipCodexUpdate, tm, transcriptPath
} from '../core/terminal.mjs';
import {
  accountLaunches, claudeSessionFiles, delivering, findRollout, findSession, invalidateHistory,
  invalidateList, isManagerTitle, launchPane, listCwd, listFile, listPane, listPid, listRc,
  listSessions, listedTranscript, newTask, pendWhat, pending, stamp, taskPromptReady, unlinking
} from '../core/sessions.mjs';
import {
  GEMINI_MCP, GEM_USAGE, LIVE, NATIVE_TOOLS, PREF_F, UNIFY, WAKING, acctInfo, acctLoggedIn, agyBin,
  agyUsage, canonTool, chromeProfileName, codexToml, otherLoggedIn, saveLive, sharedCfg, sharedOn,
  sharedReady, sharedServer, tomlServer, tq, tsMsServer, unifyState, webTitles
} from './workspace.mjs';

// 在啟動時接上稍後才建立的服務，避免模組循環載入。
let invalidateUsage, modeOf, pendT, queue, readSchedules, sendingQueue, udCache, writeSchedules;
export function connectAccounts(services) {
  ({ invalidateUsage, modeOf, pendT, queue, readSchedules, sendingQueue, udCache, writeSchedules } = services);
}

// ---------- 換家：把這個對話交給另一家（或另一個帳號）接著做 ----------
async function switchPreview(key, to) {
  // 只讀預覽可以沿用已核對的來源。實際交接一律重查，Claude 還需要讀即時權限。
  const row = !TRIAL && listedTranscript(key);
  if (row && (row.kind === 'codex' || row.kind === 'gemini')) {
    return compareAccounts({acct: row.acct}, to);
  }
  return compareAccounts(await findSession(key), to);
}
async function compareAccounts(s, to) {
  if (!s) throw new Error('對話代號不對');
  const from = ACCOUNTS[s.acct], target = ACCOUNTS[to];
  if (!available(from)) throw new Error('對話代號不對');
  if (!available(target)) throw new Error('找不到要換過去的帳號');
  let live = '';
  if (s.t && from.provider === 'claude') { try { live = modeOf(await capture(s.t, 14)) || ''; } catch { } }
  const a = acctInfo(from, live), b = acctInfo(target);
  const notes = [];
  if (to === s.acct) notes.push({ bad: true, t: '同一個帳號，不用換' });
  if (!b.loggedIn) notes.push({ bad: true, t: `${b.label} 還沒登入，換過去開不起來` });
  if (!b.canLaunch) notes.push({ bad: true, t: `${b.label} 目前不能從這裡開` });
  if (a.perm.mode !== b.perm.mode) notes.push({ t: `權限：${a.perm.mode} → ${b.perm.mode}` });
  if ((a.perm.sandbox || '') !== (b.perm.sandbox || '') && b.perm.sandbox) notes.push({ t: `能動的範圍：${a.perm.sandbox || '照權限模式'} → ${b.perm.sandbox}` });
  notes.push(...switchToolNotes(a,b,target.id));
  return { from: a, to: b, notes, ok: !notes.some(n => n.bad) };
}
function switchToolNotes(a,b,targetId) {
  const notes = [];

  const nat = UNIFY().tools ? NATIVE_TOOLS : new Set();
  const an = new Map(a.tools.filter(x => !nat.has(x.name)).map(x => [canonTool(x.name), x.name])), bn = new Map(b.tools.filter(x => !nat.has(x.name)).map(x => [canonTool(x.name), x.name]));
  const lost = [...an].filter(([k]) => !bn.has(k)).map(x => x[1]), gain = [...bn].filter(([k]) => !an.has(k)).map(x => x[1]);
  if (lost.length) notes.push({ t: '換過去就沒有：' + lost.join('、') });
  if (gain.length) notes.push({ t: '換過去多了：' + gain.join('、') });
  const login = (unifyState().needLogin[targetId] || []).filter(n => b.tools.some(x => canonTool(x.name) === canonTool(n)));
  if (login.length) notes.push({ t: `要在 ${b.label} 各自登入一次：` + login.join('、') });
  if (b.shared.on && !b.shared.ready) notes.push({ t: `共用 Chrome 還沒接好（Chrome「${chromeProfileName(sharedCfg().profile)}」還沒裝 Playwright 擴充），瀏覽器先用它自己的` });
  if (!b.shared.on && sharedCfg().enabled) notes.push({ t: `${b.label} 設成不共用 Chrome` });
  return notes;
}
const SWITCH_DIR = path.join(DATA, 'switch');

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
  for (let k = key; CHAINS.links[k]; ) {
    const l = CHAINS.links[k]; if (!l || seen.has(l.prev)) break;
    out.unshift(l.prev); seen.add(l.prev); k = l.prev;
  }
  return out;
}
// 換過去的新對話開好、拿到代號後補記（Claude 開好就有；Codex、Gemini 要等第一句寫進存檔）
// 同資料夾可能同時開很多個 Codex。只認第一句交接指令中的完整檔名，不靠案名猜。
async function hasSwitchTicket(row, ticket) {
  const f = row[listFile];
  if (!f || !ticket) return false;
  const h = await fsp.open(f, 'r');
  try {
    const buf = Buffer.alloc(2 * 1024 * 1024);
    const {bytesRead} = await h.read(buf,0,buf.length,0);
    const first = parseCodex(buf.toString('utf8',0,bytesRead)).find(m => m.r === 'me');
    return !!first && SW_OPEN_RE.test(first.t) && first.t.includes(ticket);
  } finally { await h.close(); }
}
async function switchDestination(rows, name, e) {
  let row = rows.find(r => r[listPane]?.sock === SOCKET && r[listPane]?.sess === name && !/:new-/.test(r.key));
  const candidates = rows.filter(r => r.kind === 'codex' && r[listPane]?.sock === SOCKET &&
    (e.acct ? r.acct === e.acct : name.startsWith('bridgecli-' + r.acct + '-')) &&
    r.mtime >= e.at - 15000 && r.key !== e.prev && !CHAINS.links[r.key]);
  if (row?.kind === 'codex' || (!row && candidates.length)) {
    const matches = [];
    for (const c of candidates) if (await hasSwitchTicket(c, e.ticket).catch(() => false)) matches.push(c);
    row = matches.length === 1 ? matches[0] : null;
  }
  return row;
}
async function resolveChains(rows) {
  const names = Object.keys(CHAINS.pending); if (!names.length) return;
  let changed = false;
  for (const name of names) {
    const e = CHAINS.pending[name];
    if (!e) continue;
    // Claude 可能先登記編號才問登入。等第一句送完再收合原本的對話。
    const startup = pending.get(name);
    const paneRow = rows.find(r => r[listPane]?.sock === SOCKET && r[listPane]?.sess === name);
    if (paneRow && paneRow.key !== e.prev && !CHAINS.links[paneRow.key] &&
        (paneRow.key.includes(':new-') || paneRow.kind !== 'codex' || await hasSwitchTicket(paneRow,e.ticket).catch(()=>false))) {
      paneRow.switchPending = name;
    }
    if (startup && startup.state !== '好了') {
      if (Date.now() - e.at > 86400e3) { delete CHAINS.pending[name]; changed = true; }
      continue;
    }
    const row = await switchDestination(rows, name, e);
    if (CHAINS.pending[name] !== e) continue;
    if (row && row.key !== e.prev && !CHAINS.links[row.key]) {
      delete row.switchPending;
      CHAINS.links[row.key] = { ...e, name }; delete CHAINS.pending[name]; changed = true;
      const p = pending.get(name); if (p) pending.set(name, { ...p, key: row.key });
    } else if (startup?.state === '好了' && Date.now() - startup.at > 30000) {
      pending.set(name, {state:'換家失敗：未確認收到交接，請在原對話重試',at:Date.now()});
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
async function segItems(key, bytes = 48 * 1024 * 1024, source) {
  const s = source || await findSession(key).catch(() => null);
  if (!s) return { s: null, items: [] };
  const file = await segFile(s).catch(() => null);
  if (!file) return { s, items: [] };
  const size = (await fsp.stat(file).catch(() => ({ size: 0 }))).size;
  const parser = s.codex ? parseCodex : s.gemini ? parseGemini : parse;
  const items = parser(await readTail(file, Math.min(size, bytes)));
  return { s, items, cut: size > bytes };
}
// 整條鏈轉成新那家讀得懂的純文字；太長就「最近的全文＋更早的摘要」
async function chainTranscript(key, source) {
  const keys = chainOf(key), segs = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], l = CHAINS.links[k], { s, items, cut } = await segItems(k, undefined, k === key ? source : null);
    const label = ACCOUNTS[k.split(':')[0]]?.label || k.split(':')[0];
    segs.push({ key: k, label, l, cut, alive: !!s?.t, items: items.filter(m => (m.r === 'me' || m.r === 'ai') && !isSwitchPrompt(m, l)) });
  }
  const ent = transcriptEntries(segs);
  const msgs = ent.filter(e => !e.head);
  const {text, mode, dropped} = fitTranscript(ent);
  const lastMe = [...msgs].reverse().find(m => m.r === 'me'), lastAi = [...msgs].reverse().find(m => m.r === 'ai');
  return { text, mode, dropped, count: msgs.length, firstMe: msgs.find(m => m.r === 'me')?.t || '', segs: segs.map(g => ({ key: g.key, label: g.label })), lastMe: lastMe?.t || '', lastAi: lastAi?.t || '' };
}
function transcriptEntries(segs) {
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
  return ent;
}
function fitTranscript(ent) {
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
  return {text, mode, dropped};
}
// 只共用同一輪交接。同時在手機與電腦按同一筆時，不重複開終端機。
const switching = new Map();
async function switchTask(b, target) {
  const key = String(b.key), to = String(b.to || ''), note = String(b.note || '').trim();
  if (unlinking.has(key.split(':')[0]) || unlinking.has(to)) throw new Error('帳號正在解綁');
  const prev = switching.get(key);
  if (prev) {
    if (prev.to === to && prev.note === note) return prev.work;
    throw new Error('這個對話正在換家，請等它完成');
  }
  for (const [name, job] of Object.entries(CHAINS.pending)) {
    if (job.prev !== key) continue;
    const state = pending.get(name);
    if (!state || /失敗|開不起來/.test(state.state) || (state.state === '好了' && Date.now()-state.at > 30000)) continue;
    if (job.acct === to && job.noteHash === crypto.createHash('sha256').update(note).digest('hex')) return {name};
    throw new Error('這個對話正在換家，請等它完成');
  }
  const work = startSwitch({key, to, note}, target);
  switching.set(key, {to, note, work});
  try { return await work; }
  finally { switching.delete(key); }
}

async function switchContent(s, ch) {
  let body = ch.count ? ch.text : '';
  if (!body && s.t) {
    const visible = (await capture(s.t, 80)).trimEnd().slice(-4000);
    if (visible) body = '（終端機畫面）\n' + visible;
  }
  if (!body) throw new Error('讀不到這個對話的內容，換不過去');
  return body;
}

async function writeSwitchTicket(b, p, ch, title, body) {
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
  return {f, prompt};
}

function switchTitle(key, me, ch) {
  return CHAINS.links[key]?.title || webTitles()[key] || me?.title || ch.firstMe.replace(/\s+/g, ' ').slice(0, 40) || '原本那個對話';
}

async function startSwitch(b, target) {
  const source = await findSession(b.key);
  const s = TRIAL ? target : source;
  const p = await compareAccounts(source, b.to);
  if (!p.ok) throw new Error(p.notes.filter(n => n.bad).map(n => n.t).join('；'));
  const list = await listSessions();
  const me = list.find(x => x.key === b.key);
  const cwd = [s.j?.cwd, me?.cwd, me?.[listCwd], defaultWorkspace()?.path].find(usableDir);
  if (!cwd) throw new Error('讀不到工作目錄');
  const ch = await chainTranscript(b.key, source);
  const title = switchTitle(b.key, me, ch);
  const {f, prompt} = await writeSwitchTicket(b, p, ch, title, await switchContent(s, ch));
  if (TRIAL) {
    if (s.t) await recheckTrial(s.t);
    else if (!(await trialState(b.key))?.closed) throw new Error(TRIAL_NO);
  }
  const r = await newTask(p.to.id, '', prompt, { cwd, assignSec: me?.section, label: '換家', rc: LIVE[b.key]?.rc === true || me?.[listRc] === true || isManagerTitle(title) || isManagerTitle(me?.title) });
  CHAINS.pending[r.name] = { section: me?.section, noteHash: crypto.createHash('sha256').update(b.note || '').digest('hex'), acct: p.to.id, prev: b.key, at: Date.now(), from: p.from.label, to: p.to.label, title, ticket: f };
  try { saveChains(); } catch (err) { console.error('chains.json 寫不進去', err.message); }
  return { ...r, ticket: f, mode: ch.mode, count: ch.count };
}
// 畫面：前面幾段（接在同一個視窗上面顯示）
async function chainSegs(key) {
  const keys = chainOf(key); if (keys.length < 2) return [];
  const out = [];
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i], l = CHAINS.links[k], next = CHAINS.links[keys[i + 1]];
    const acct = k.split(':')[0];
    // 舊段只拿來顯示。Codex 共用常駐程序，不必為每段重新掃所有程序。
    const row = listedTranscript(k), ac = ACCOUNTS[acct];
    let s, items;
    if (ac?.provider === 'codex' && available(ac) && !unlinking.has(acct) && !k.includes(':new-')) {
      const file = row?.[listFile] || await findRollout(k.split(':')[1], ac);
      if (file) {
        items = await codexMessages(file, 3000 * 1024).catch(() => null);
        s = { t: row?.[listPane] };
      }
    }
    if (!items) ({ s, items } = await segItems(k, 3000 * 1024).catch(() => ({ s: null, items: [] })));
    out.push({ key: k, acct, acctLabel: ACCOUNTS[acct]?.label || acct, kind: ACCOUNTS[acct]?.provider || 'claude', alive: !!s?.t,
      items: items.slice(-300).map(({ mid, ...m }) => isSwitchPrompt(m, l) ? { r: 'sw', t: '', ts: m.ts } : m),
      sw: next ? { at: next.at, from: next.from, to: next.to } : null });
  }
  return out;
}
function finishAccount(a) {
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')), kind = a.provider;
  const entry = raw.setupAccounts?.find(x => x.id === a.id && x.kind === kind);
  if (!entry || drafts[a.id] !== a || localPath(entry.home) !== (a.ghome || a.codexHome) ||
      raw[kind]?.accounts?.some(x => x.id === a.id)) throw new Error('設定有變動，請重新整理');
  const { id, label, home } = entry;
  raw.setupAccounts = raw.setupAccounts.filter(x => x !== entry);
  raw[kind] ||= {};
  raw[kind].accounts = [...(raw[kind].accounts || []), { id, label, home }];
  fs.copyFileSync(CONFIG_FILE, CONFIG_FILE + '.bak-啟用前');
  writeJSONAtomic(CONFIG_FILE, raw, { indent: 2, newline: '\n', mode: 0o600 });
  CFG[kind].accounts = raw[kind].accounts;
  ACCOUNTS[id] = a; delete drafts[id];
  invalidateUsage(); invalidateHistory();
}
function seedAccount(a) {
  const gem = a.provider === 'gemini';
  const src = gem ? path.join(HOME,'.gemini') : CODEX_HOME;
  const dst = gem ? path.join(a.ghome,'.gemini') : a.codexHome;
  fs.mkdirSync(dst, { recursive:true, mode:0o700 });
  const rule = gem ? 'GEMINI.md' : 'AGENTS.md';
  if (fs.existsSync(path.join(src,rule))) fs.symlinkSync(path.join(src,rule),path.join(dst,rule));
  const safeTheme = v => typeof v === 'string' && /^[\p{L}\d ._-]{1,80}$/u.test(v);
  const sc = sharedCfg(), srv = sharedServer(a);
  const web = sharedOn(a);
  if (!gem) {
    seedCodexSettings(dst, safeTheme, web, sc, srv);
    return;
  }
  const save = (f,v) => writeJSONAtomic(path.join(dst,f),v,{indent:2,mode:0o600});
  const { colorScheme, trustedWorkspaces } = readJSON(gemSettingsOf(GEMINI));
  const settings = {};
  if (safeTheme(colorScheme)) settings.colorScheme = colorScheme;
  if (Array.isArray(trustedWorkspaces)) settings.trustedWorkspaces = trustedWorkspaces.filter(p => typeof p === 'string' && path.isAbsolute(p));
  save('antigravity-cli/settings.json',settings);
  const theme = readJSON(path.join(src,'settings.json')).ui?.theme;
  if (safeTheme(theme)) save('settings.json',{ui:{theme}});
  const trust = Object.entries(readJSON(path.join(src,'trustedFolders.json'))).filter(([p,v]) =>
    path.isAbsolute(p) && ['TRUST_FOLDER','TRUST_PARENT','DO_NOT_TRUST'].includes(v));
  if (trust.length) save('trustedFolders.json',Object.fromEntries(trust));
  if (web) save('config/mcp_config.json',{mcpServers:{[sc.name]:srv}});
}
function seedCodexSettings(dst, safeTheme, web, sc, srv) {
  let section = '', out = '';
  for (const line of codexToml(CODEX).split('\n')) {
    if (/^\s*\[/.test(line)) section = line.trim();
    const m = line.match(/^\s*(theme|trust_level)\s*=\s*"([^"]+)"\s*(?:#.*)?$/);
    if (!m) continue;
    if (section === '[tui]' && m[1] === 'theme' && safeTheme(m[2])) out += '[tui]\ntheme = ' + tq(m[2]) + '\n';
    if (/^\[projects\."\/[^"\\]+"\]$/.test(section) && m[1] === 'trust_level' && /^(trusted|untrusted)$/.test(m[2]))
      out += section + '\ntrust_level = ' + tq(m[2]) + '\n';
  }
  fs.writeFileSync(path.join(dst,'config.toml'),out + (web ? tomlServer(sc.name,srv) : ''),{mode:0o600,flag:'wx'});
}

// 透過本機 Playwright MCP 實際列分頁。只判定成功與否，不保存或回傳分頁內容。
async function checkBrowser(a, signal) {
  if (!sharedOn(a)) throw new Error('共用 Chrome 未開啟');
  if (!sharedReady()) throw new Error('找不到 Chrome 的 Playwright 擴充功能');
  const srv = sharedServer(a), sc = sharedCfg();
  const env = { PATH:process.env.PATH, HOME:gemBase(a), ...a.env };
  await checkBrowserConfig(a, srv, sc, env, signal);
  if (signal.aborted) throw new Error('已取消');
  return new Promise((resolve,reject) => {
    const p = spawn(srv.command,srv.args,{env,stdio:['pipe','pipe','ignore'],detached:true});
    let buf = '', done = false;
    const cancel = () => end('已取消');
    const timer = setTimeout(() => end('Chrome 連線逾時，請在電腦核准後重試'),45000);
    function end(error) {
      if (done) return;
      done = true; clearTimeout(timer); signal.removeEventListener('abort',cancel);
      p.stdin.end();
      if (p.pid) try { process.kill(-p.pid,'SIGTERM'); } catch {}
      if (error) reject(new Error(error)); else resolve();
    }
    signal.addEventListener('abort',cancel,{once:true});
    const fail = () => end('Chrome 未連通，請確認擴充功能及本次連線核准');
    p.on('error',fail).on('exit',fail); p.stdin.on('error',fail);
    const rpc = (method,params,id) => p.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id})+'\n');
    p.stdout.setEncoding('utf8').on('data',chunk => {
      buf += chunk;
      if (buf.length > 2e6) return fail();
      while (!done && buf.includes('\n')) {
        const i = buf.indexOf('\n'), line = buf.slice(0,i); buf = buf.slice(i+1);
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (msg.error || msg.result?.isError) return fail();
        if (msg.id === 1 && msg.result?.protocolVersion) {
          rpc('notifications/initialized',{});
          rpc('tools/call',{name:'browser_tabs',arguments:{action:'list'}},2);
        }
        if (msg.id === 2) {
          const text = msg.result?.content?.map(c=>c.text).join('\n');
          return text && !/### Error|connection (failed|refused)|timed out/i.test(text) ? end() : fail();
        }
      }
    });
    rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'BridgeCLI',version:'1'}},1);
  });
}
async function checkBrowserConfig(a, srv, sc, env, signal) {
  // 除了設定檔，也要求 CLI 自己列得出這個工具。
  const gem = a.provider === 'gemini';
  const bin = gem ? agyBin(a) : a.cmd;
  const list = await run(bin,gem ? ['mcp','list'] : ['mcp','get',sc.name],
    {env:{...env,SAM_NO_TMUX:'1'},cwd:defaultWorkspace().path,timeout:15000,signal}).catch(()=>null);
  if (!list?.stdout.split('\n').some(line=>line.trim().split(/\s+/)[0]===sc.name && !/disabled/i.test(line)))
    throw new Error((gem?'Gemini':'Codex') + ' 沒有載入共用 Chrome');
  if (gem) {
    const cfg = readJSON(GEMINI_MCP(a)).mcpServers?.[sc.name];
    if (cfg?.command !== srv.command || JSON.stringify(cfg.args) !== JSON.stringify(srv.args) || cfg.disabled)
      throw new Error('Gemini 沒有載入共用 Chrome');
  } else if (!codexToml(a).includes(tomlServer(sc.name,srv).trim())) throw new Error('Codex 沒有載入共用 Chrome');
}
const visiblePane = async t => (await tm(t,['capture-pane','-p','-J','-t',t.pane])).stdout.trimEnd();
function setupQuestion(s) {
  if (/terms (?:of (service|use)|and conditions)|agree to (?:the )?terms|interaction data|accept (?:the )?terms|privacy (?:policy|notice)|collect.{0,50}interaction|improve.{0,30}(?:google|gemini|antigravity)|data collection|telemetry|條款|收集互動|資料收集/i.test(s)) return '條款與資料收集';
  if (/(?:choose|select|pick|which|set|preferred).{0,45}(?:color|theme)|color scheme|light mode.{0,30}dark mode|配色|選擇主題/i.test(s)) return '配色';
  if (/log in (?:with|to)|sign in (?:with|to)|please (?:log|sign) in|login required|enter (?:your |the )?(?:authorization|verification|device) code|auth\.openai\.com\/|accounts\.google\.com\/|登入帳號/i.test(s)) return '登入';
  if (/trust (?:this|the|files)|do you trust|信任|press enter to (?:continue|confirm)|enter to (?:select|accept)|\[ \].{0,40}(?:agree|accept)/i.test(s)) return '確認設定';
  return '';
}
function setupReady(a,s) {
  return !updateMenu(s) && !/Update ran successfully! Please restart Codex/i.test(s) && taskPromptReady(a,s) && !setupQuestion(s) && !WAIT_RE.test(s) &&
    !/quota exceeded|usage limit reached|out of quota|invalid credentials|failed to authenticate|額度用完/i.test(s);
}
const setupJobs = new Map();
async function openSetup(a) {
  if (setupJobs.has(a.id)) return setupJobs.get(a.id);
  const name = LOGIN_PREFIX + a.id + '-' + crypto.randomBytes(8).toString('hex');
  const job = { a, name, phase:'login', controller:new AbortController() };
  setupJobs.set(a.id,job); loginPanes.set(name,job);
  const active = () => loginPanes.get(name) === job;
  async function stopPane() {
    const t = job.pane; job.pane = null;
    if (t) await tm(t,['kill-session','-t',t.sessionId]).catch(()=>{});
  }
  job.close = async () => {
    loginPanes.delete(name); setupJobs.delete(a.id); job.controller.abort();
    await stopPane();
  };
  async function launch(login) {
    const args = login ? (a.loginArgs || [...a.args,'login',...(a.provider==='codex'?['--device-auth']:[])]) : a.args;
    const command = login && a.loginCommand ? executable(a.loginCommand) : a.cmd;
    const {t} = await launchPane(a,name,defaultWorkspace()?.path,[],{
      login:true, argv:[command,...args], env:login ? {...a.loginEnv,...(a.ghome?{NO_BROWSER:'true'}:{})} : {}
    });
    job.pane = t;
    if (!active()) await stopPane();
  }
  async function runSetup() {
    const logged = async () => {
      if (a.ghome) return (await agyUsage(a,0)).ok;
      if (!otherLoggedIn(a)) return false;
      const result = await run(a.cmd,['login','status'],{env:{PATH:process.env.PATH,HOME,...a.env,SAM_NO_TMUX:'1'},
        cwd:defaultWorkspace().path,timeout:12000,signal:job.controller.signal}).catch(()=>null);
      return !!result && /^logged in\b/im.test(result.stdout+'\n'+result.stderr);
    };
    if (!(await logged())) {
      if (!active()) return;
      await launch(true);
      while (active()) {
        await sleep(900);
        if (!active()) return;
        const alive = await tm(job.pane,['has-session','-t',job.pane.sessionId]).then(()=>true,()=>false);
        if (!alive || /signed in successfully|successfully logged in|login successful|^signed in\s*$/im.test(await visiblePane(job.pane))) {
          if (!(await logged())) throw new Error('還沒登入成功，請重新登入');
          break;
        }
      }
    }
    await stopPane();
    if (!active()) return;
    job.phase = 'chat'; await launch(false);
    let ready = 0, ticks = 0;
    for (let i=0; active() && i<1800; i++) {
      await sleep(1000);
      if (!active()) return;
      if (a.provider==='codex' && await skipCodexUpdate(job.pane)) continue;
      const s = await visiblePane(job.pane);
      job.question = setupQuestion(s);
      if (setupReady(a,s)) { if (++ready >= 2) break; }
      else ready = 0;
      if (!job.question && !WAIT_RE.test(s) && ++ticks >= 90) break;
    }
    if (!active()) return;
    if (ready<2) throw new Error('試開對話未成功，請重試');
    await stopPane();
    if (!active()) return;
    job.phase = 'web';
    if (sharedOn(a)) await checkBrowser(a,job.controller.signal);
    else job.problem = '對話已通過，共用 Chrome 未開啟。';
    if (!active()) return;
    finishAccount(a); job.phase = 'done';
  }
  runSetup().catch(async e => {
    job.problem = /^(Chrome|共用 Chrome|找不到 Chrome|Gemini 沒有|Codex 沒有|還沒登入|試開對話|設定有變動)/.test(e.message) ? e.message : '設定中斷，請重試';
    job.phase = 'error'; await stopPane();
  });
  job.timeout = setTimeout(()=>{ if(active()) job.close(); }, 35*60e3);
  return job;
}

const loginPanes = new Map();
async function loginStart(id, local) {
  if (drafts[id]) {
    const job = await openSetup(drafts[id]);
    return { name:job.name, setup:true };
  }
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
const SHARE_ALWAYS = ['projects', 'agents', 'commands', 'skills']; // 主帳沒有就先開空資料夾，之後主帳加的東西兩邊都看得到
const SHARE_IF_THERE = ['CLAUDE.md', 'settings.json', 'hooks', 'plugins', 'output-styles', 'rules'];
const mainClaude = () => Object.values(ACCTS)[0];
const canAddAccount = () => CFG.claude.allowAddAccount !== false && !!TMUX && !!mainClaude();
const tildify = p => p.startsWith(HOME + path.sep) ? '~/' + path.relative(HOME, p) : p;
function addClaudeAccount(b) {
  const {label,main,share,command,parent} = newClaudeSettings(b);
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
  invalidateHistory();
  return { id, label, dir: tildify(dir), shared: share ? main.label : null, linked };
}
function newClaudeSettings(b) {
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
  return {label,main,share,command,parent};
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
    if (['.gemini','.codex','.ssh','.aws','.gnupg','.netrc','.env'].includes(n)) continue;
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
  if ([...Object.values(ACCOUNTS),...Object.values(drafts)].some(a => a.label === label)) throw new Error('已經有叫「' + label + '」的帳號');
  if (!accessible(path.dirname(CONFIG_FILE), fs.constants.W_OK) || (fs.existsSync(CONFIG_FILE) && !accessible(CONFIG_FILE, fs.constants.W_OK)))
    throw new Error('設定檔不能寫：' + CONFIG_FILE);
  const parent = TRIAL ? path.join(DATA,'accounts') : ACCOUNTS_DIR();
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const taken = p => { try { fs.lstatSync(p); return true; } catch { return false; } };
  let n = 2;
  while (ACCOUNTS[kind + n] || drafts[kind+n] || taken(path.join(parent, kind + n))) n++;
  const id = kind + n, dir = path.join(parent, id);
  fs.mkdirSync(dir, { mode: 0o700 });
  let linked = [];
  try {
    if (kind === 'gemini') linked = gemLinkHome(dir);
    let raw = {};
    if (fs.existsSync(CONFIG_FILE)) raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const entry = { id, label, home: tildify(dir) };
    const draft = stageAccount(kind,entry);
    seedAccount(draft);
    raw.setupAccounts = [...(raw.setupAccounts || []), { ...entry, kind }];
    if (fs.existsSync(CONFIG_FILE)) fs.copyFileSync(CONFIG_FILE, CONFIG_FILE + '.bak-加帳號前');
    writeJSONAtomic(CONFIG_FILE, raw, { indent: 2, newline: '\n', mode: 0o600 });
  } catch (e) {
    delete drafts[id];
    fs.rmSync(dir, { recursive: true, force: true }); // 只刪剛開的資料夾；裡面的連結刪掉不會動到真家目錄
    throw e;
  }
  invalidateHistory(); invalidateUsage();
  return { id, label, kind, dir: tildify(dir), linked: linked.length };
}
// 只解除 BridgeCLI 的登記。帳號資料夾、共用連結、登入憑證、歷史對話都保留。
function canUnlink(a) {
  return !!a && (ACCOUNTS[a.id] === a || drafts[a.id] === a) && canAddKind(a.provider) &&
    a !== mainClaude() && a !== CODEX && a !== GEMINI &&
    a.id !== UNIFY().base;
}
function saveUnlink(raw) {
  fs.copyFileSync(CONFIG_FILE, CONFIG_FILE + '.bak-解綁前');
  writeJSONAtomic(CONFIG_FILE, raw, { indent: 2, newline: '\n', mode: 0o600 });
}
// 只把排程交給同家已登入的帳號。排隊文字永不換帳號或換對話送。
function unlinkPlan(a, state) {
  const rest = Object.values(ACCOUNTS).filter(x => x !== a && canLaunch(x) && !unlinking.has(x.id));
  const same = rest.filter(x => x.provider === a.provider);
  const replacement = same.find(acctLoggedIn);
  const next = replacement || rest.find(acctLoggedIn) || same[0] || rest[0];
  const jobs = state.schedules.filter(s => s.acct === a.id);
  const queued = [...queue].reduce((n,[k,v]) => n + (k.startsWith(a.id+':') ? v.length : 0),0);
  const main = defaultAccount() === a.id;
  const details = [];
  if (main && next) details.push('主帳號改為「'+next.label+'」');
  if (jobs.length) details.push(jobs.length+' 筆排程'+(replacement ? '改由「'+replacement.label+'」執行' : '暫停，等同家帳號可用再手動開啟'));
  if (queued) details.push(queued+' 則未送訊息保留在帳號頁');
  return { next, replacement, jobs, main, details };
}
function unsentAfterUnlink() {
  return [...queue].flatMap(([key, items]) => {
    const id = key.split(':')[0];
    const record = CFG.detachedAccounts?.find(x => x.id === id);
    if (!record || ACCOUNTS[id]) return [];
    return items.map(m => ({label:record.label,text:m.text}));
  });
}
const UNLINK_BUSY = '有對話正在執行或登入中，結束後再解綁';

function checkUnlinkActivity(id) {
  if (delivering.has(id) || accountLaunches.has(id) ||
      [...loginPanes.keys()].some(n => n.startsWith(LOGIN_PREFIX + id + '-')) ||
      [...switching].some(([key, job]) => key.startsWith(id + ':') || job.to === id))
    throw new Error(UNLINK_BUSY);
}

function unlinkDraft(a) {
  const {id, label, provider:kind} = a;
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const entry = raw.setupAccounts?.find(x => x.id === id && x.kind === kind);
  if (!entry || entry.label !== label || localPath(entry.home) !== (a.ghome || a.codexHome))
    throw new Error('設定有變動，請重新整理');
  raw.setupAccounts = raw.setupAccounts.filter(x => x !== entry);
  saveUnlink(raw);
  CFG.setupAccounts = raw.setupAccounts;
  delete drafts[id];
  return { ok: true, id };
}

async function checkUnlinkSessions(id, kind) {
  const busy = UNLINK_BUSY;
  // 閒置視窗只脫離清單，不輸入 /quit、不關 tmux，也不動其他程式開的視窗。
  const live = await listSessions();
  if (live.some(r => r.acct === id && ['busy','wait'].includes(r.status))) throw new Error(busy);
  if (kind === 'claude' && (await claudeSessionFiles(true,[id])).some(({j}) =>
      j.status === 'busy' || (!j.status && !live.some(x => x.acct === id && x[listPid] === j.pid && x.canType)))) throw new Error(busy);
  if ([...WAKING.keys(), ...sendingQueue].some(k=>k.startsWith(id+':')) ||
      [...pending].some(([n,p]) => n.startsWith('bridgecli-'+id+'-') &&
        p.state !== '好了' && !/開不起來|沒好|失敗/.test(p.state))) throw new Error(busy);
}

function unlinkConfig({id, provider:kind}) {
  // 等候檢查後再讀最新設定，同步寫完才更新記憶體。
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const entries = raw[kind]?.accounts;
  if (!Array.isArray(entries) || JSON.stringify(entries) !== JSON.stringify(CFG[kind].accounts) ||
      !entries.some(x => x.id === id) || raw.unify?.base === id ||
      raw.claude?.defaultAccountId !== CFG.claude.defaultAccountId && raw.claude?.defaultAccountId === id)
    throw new Error('帳號設定有變動，請重新整理');
  return raw;
}

function prepareUnlinkConfig(a, change) {
  const {id, provider:kind, label} = a;
  const {next, replacement} = change;
  const raw = unlinkConfig(a);
  if (raw.history?.defaultResumeAccount === id) raw.history.defaultResumeAccount = replacement?.id || mainClaude()?.id || null;
  if (raw.mainAccountId === id) raw.mainAccountId = next?.id || null;
  if (raw.claude?.defaultAccountId === id) raw.claude.defaultAccountId = replacement?.id || mainClaude().id;
  raw.detachedAccounts = [...(raw.detachedAccounts || []).filter(x=>x.id!==id),
    { id, label, kind, home:kind==='claude' ? null : (a.codexHome || a.ghome) }];
  raw[kind].accounts = raw[kind].accounts.filter(x => x.id !== id);
  if (Array.isArray(raw.usage?.sources)) {
    raw.usage.sources = raw.usage.sources.filter(x => x.label !== label && x.codex !== id && x.agy !== id);
  }
  return raw;
}

function commitUnlink(a, state, {jobs, main, next, replacement}, raw) {
  const {id, provider:kind} = a;
  const previous = structuredClone(state);
  const oldPrefs = fs.existsSync(PREF_F) ? JSON.parse(fs.readFileSync(PREF_F,'utf8')) : {};
  const changePref = main || oldPrefs.mainAccountId === id;
  for (const s of jobs) {
    if (replacement) s.acct = replacement.id;
    else { s.enabled = false; s.acct = ofKind(kind).find(x=>x!==a)?.id || s.acct; }
  }
  // 沒有 await：只在最後一次對照通過後提交；設定寫不進去就還原排程及偏好。
  if (jobs.length) writeSchedules(state);
  try {
    if (changePref) writeJSONAtomic(PREF_F,{...oldPrefs,mainAccountId:next?.id || null},{indent:1,mode:0o600});
    saveUnlink(raw);
  } catch (err) {
    if (jobs.length) writeSchedules(previous);
    if (changePref) writeJSONAtomic(PREF_F,oldPrefs,{indent:1,mode:0o600});
    throw err;
  }
}

function applyUnlink({id, provider:kind}, raw) {
  if (CFG.history?.defaultResumeAccount === id) CFG.history.defaultResumeAccount = raw.history?.defaultResumeAccount;
  CFG.detachedAccounts = raw.detachedAccounts;
  CFG.mainAccountId = raw.mainAccountId;
  if (raw.claude?.defaultAccountId) CFG.claude.defaultAccountId = raw.claude.defaultAccountId;
  CFG[kind].accounts = raw[kind].accounts;
  if (Array.isArray(raw.usage?.sources)) CFG.usage.sources = raw.usage.sources;
  delete ACCOUNTS[id];
  delete ACCTS[id];
  for (const k of Object.keys(LIVE)) if (k.startsWith(id+':')) delete LIVE[k];
  saveLive();
  for (const n of pendT.keys()) if (n.startsWith('bridgecli-'+id+'-')) {
    pending.delete(n); pendT.delete(n); pendWhat.delete(n);
  }
  GEM_USAGE.delete(id);
  udCache.clear();
  invalidateList();
  invalidateUsage(); invalidateHistory();
}

async function unlinkAccount({ id, label, plan }) {
  const a = typeof id === 'string' && (ACCOUNTS[id] || drafts[id]);
  if (!canUnlink(a) || a.label !== label) throw new Error('無法解綁這個帳號，請重新整理');
  if (unlinking.has(id)) throw new Error(UNLINK_BUSY);
  checkUnlinkActivity(id);
  if (drafts[id]) return unlinkDraft(a);
  unlinking.add(id);
  try {
    await checkUnlinkSessions(id, a.provider);
    checkUnlinkActivity(id);
    const state = readSchedules();
    if (state.active.some(r=>r.acct === id)) throw new Error('排程正在執行，結束後再解綁');
    const change = unlinkPlan(a,state);
    if (plan !== undefined && JSON.stringify(plan)!==JSON.stringify(change.details)) throw new Error('帳號或排程已變動，請重新確認');
    if (change.main && !change.next) throw new Error('沒有其他可用的主帳號');
    const raw = prepareUnlinkConfig(a,change);
    commitUnlink(a,state,change,raw);
    applyUnlink(a,raw);
    return { ok: true, id };
  } finally { unlinking.delete(id); }
}

function addAccount(b) {
  const kind = b.kind || 'claude';
  if (!Object.hasOwn(ADD_KINDS, kind)) throw new Error('不知道要加哪一家');
  return kind === 'claude' ? addClaudeAccount(b) : addOtherAccount(b, kind);
}

export {
  CHAINS, addAccount, addKinds, canAddAccount, canUnlink, chainOf, chainSegs, foldedInto, gemLinkHome,
  isSwitchPrompt, loginPanes, loginStart, loginT, mainClaude, resolveChains, setupQuestion,
  setupReady, switchPreview, switchTask, tildify, unlinkAccount, unlinkPlan, unsentAfterUnlink,
  visiblePane
};
