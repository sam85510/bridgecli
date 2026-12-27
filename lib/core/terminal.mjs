// 終端機與三家對話紀錄讀取
import { updateMenu, sendCodexFirst } from '../codex-start.mjs';
import { submitChat, waitingNow, WAIT_RE } from '../chat-input.mjs';
import { typeRename } from '../rename-input.mjs';
import { headTitle, usageBreakdown, claudeQuotaError, resumeController, usageSender } from '../usage-extra.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import {
  ACCOUNTS, ACCTS, BOOT, CENV, CFG, DATA, GEMINI, LOGIN_PREFIX, SOCKDIR, SOCKET, TMUX, TRIAL, TRIAL_NO,
  available, codexHomeOf, gemBase, gemBrain, localPath, ofKind, readJSON, recheckTrial, run,
  sectionOf, sessionId, sleep, trialTargets, writeJSONAtomic
} from './runtime.mjs';

// 在啟動時接上稍後才建立的服務，避免模組循環載入。
let BUSY_RE, codexCtx, findRollout, firstLine, lastLine, lastTalkOf, listBorn, listCwd, listFile, listPane,
  listPid, titlesForList;
export function connectTerminal(services) {
  ({
    BUSY_RE, codexCtx, findRollout, firstLine, lastLine, lastTalkOf, listBorn, listCwd, listFile, listPane,
    listPid, titlesForList
  } = services);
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
    if (CFG.detachedAccounts?.some(x => !ACCOUNTS[x.id] && sess.startsWith('bridgecli-'+x.id+'-') &&
        /^\d{10}-[a-f0-9]{6}$/.test(sess.slice(('bridgecli-'+x.id+'-').length)))) return [];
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


// 這時貼字會被吃掉、Enter 還會選到 Update → 看到就按 Esc（＝Skip），絕不選 Update。
// 只看終端機「現在看得到」的畫面（Codex 用備用畫面，沒有捲動紀錄）；有輸入框（Ask Codex）就不是在問更新。
async function skipCodexUpdate(t) {
  let pressed = false;
  for (let i = 0; i < 4; i++) {
    let vis = ''; try { vis = (await tm(t, ['capture-pane', '-p', '-t', t.pane])).stdout; } catch { return pressed; }
    if (!updateMenu(vis)) return pressed;
    await tm(t, ['send-keys', '-t', t.pane, 'Escape']).catch(() => {});
    pressed = true;
    await sleep(700);
  }
  return pressed;
}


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
// 對話裡的一句話。回傳 ok、blocked（還沒貼，可以再試）或 uncertain（貼了但不確定有沒有送到，不能重貼）
async function pasteChat(t, text) {
  return submitChat(text, {
    read: async () => (await tm(t, ['capture-pane', '-p', '-J', '-t', t.pane])).stdout,
    put: () => putBuffer(t, text),
    enter: () => tm(t, ['send-keys', '-t', t.pane, 'Enter']),
    sleep, waiting: waitingNow
  });
}
async function paste(t, text, checkCodex = false, progress) {
  if (checkCodex) {
    return sendCodexFirst(text, {
      read: async () => (await tm(t, ['capture-pane', '-p', '-J', '-t', t.pane])).stdout,
      skip: () => skipCodexUpdate(t),
      put: () => putBuffer(t, text),
      enter: () => tm(t, ['send-keys', '-t', t.pane, 'Enter']),
      sleep
    }, progress);
  }
  await putBuffer(t, text);
  await sleep(350);
  await tm(t, ['send-keys', '-t', t.pane, 'Enter']);
}
// 打 /rename 專用：輸入框有別的字就不動，看到字進框才按 Enter（見 rename-input.mjs）。畫面要帶顏色，才分得出灰色的提示和人打的字
const renameLeft = new Map();
const pasteRename = (t, title) => typeRename(title, {
  id: t.sock + ' ' + t.pane, left: renameLeft, sleep,
  read: async () => (await tm(t, ['capture-pane', '-p', '-e', '-t', t.pane])).stdout,
  put: text => putBuffer(t, text),
  enter: () => tm(t, ['send-keys', '-t', t.pane, 'Enter'])
});
// 出錯時帶 beforePaste 的，代表字確定還沒貼進視窗，可以放心再試一次
async function putBuffer(t, text) {
  const buf = 'bridge-' + crypto.randomBytes(4).toString('hex');
  try {
    if (TRIAL && trialTargets.has(t)) await recheckTrial(t);
    await new Promise((res, rej) => {
      const p = spawn(TMUX, ['-S', t.sock, 'load-buffer', '-b', buf, '-']);
      p.on('error', rej);
      p.on('close', c => c === 0 ? res() : rej(new Error('load-buffer ' + c)));
      p.stdin.on('error', rej);
      p.stdin.end(text);
    });
  } catch (e) { e.beforePaste = true; throw e; }
  await tm(t, ['paste-buffer', '-p', '-d', '-b', buf, '-t', t.pane]);
}

// ---------- 對話存檔 ----------
const slug = cwd => cwd.replace(/[^A-Za-z0-9]/g, '-');
const pathCache = new Map();
async function transcriptPath(acct, sid, cwd) {
  const k = acct + ':' + sid;
  if (pathCache.has(k) && fs.existsSync(pathCache.get(k))) return pathCache.get(k);
  const base = path.join(ACCTS[acct].cfg, 'projects');
  let p = path.join(base, slug(cwd || ''), sid + '.jsonl');
  if (!fs.existsSync(p)) {
    p = null;
    for (const d of await fsp.readdir(base).catch(() => [])) {
      const q = path.join(base, d, sid + '.jsonl');
      if (fs.existsSync(q)) { p = q; break; }
    }
  }
  if (p) remember(pathCache, k, p, 1024);
  return p;
}
async function readTail(file, bytes) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    // 先多讀一個位元組，切點正好是行首時保留那一整行。
    const start = Math.max(0, size - bytes - 1);
    const buf = Buffer.alloc(size - start);
    let n = 0;
    while (n < buf.length) {
      const {bytesRead} = await fh.read(buf, n, buf.length - n, start + n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    const skip = size > bytes ? buf.subarray(0,n).indexOf(10) + 1 : 0;
    return size > bytes && !skip ? '' : buf.toString('utf8',skip,n);
  } finally { await fh.close(); }
}
// 同一個檔的尾巴：大小和修改時間都沒變就不再讀（清單每幾秒刷一次，記憶條和標題都要讀同一段）
function remember(cache,key,value,limit) {
  cache.delete(key);
  cache.set(key,value);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
  return value;
}
function fileStamp(st) { return [st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':'); }
// 同版本只讀一次。錯誤不快取，舊的讀取即使比較晚完成也不覆蓋新版本。
async function memoFile(cache, key, file, read, limit, budget=Infinity, bytes=Infinity) {
  const st = await fsp.stat(file);
  const stamp = fileStamp(st), prev = cache.get(key);
  if (prev?.stamp === stamp) return remember(cache,key,prev,limit).value;
  const entry = {stamp, value:Promise.resolve().then(read), cost:Math.min(st.size,bytes,budget)};
  remember(cache,key,entry,limit);
  if (Number.isFinite(budget)) {
    let total = 0;
    for (const v of cache.values()) total += v.cost;
    while (total > budget && cache.size > 1) {
      const first = cache.keys().next().value;
      total -= cache.get(first).cost;
      cache.delete(first);
    }
  }
  try { return await entry.value; }
  catch (e) { if (cache.get(key)===entry) cache.delete(key); throw e; }
}
const tailCache = new Map();
function cachedTail(file, bytes) {
  return memoFile(tailCache,file+':'+bytes,file,()=>readTail(file,bytes),64);
}
// 存檔文字裡某個字串欄位的值（"key":"…"）：預設拿最後一個，last=false 拿第一個；找不到回 undefined
function jsonStr(text, key, last = true) {
  const re = new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"', 'g');
  let m, result;
  while ((m=re.exec(text))) {
    try { result=JSON.parse('"'+m[1]+'"'); } catch { continue; }
    if (!last) break;
  }
  return result;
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

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// 壓縮時機（窗口）：在對話裡打 /autocompact <值>，正在跑的對話馬上吃到；CLI 自己存進 settings.json 的 modelSettings.<模型>.autoCompactWindow（這個帳號、這個模型的所有對話）
// 開／關：settings.json 頂層 autoCompactEnabled（CLI 只有 /config 能切、沒有指令），伺服器直接合併寫入；正在跑的對話也馬上吃到
// 只能在開對話時單獨設（--autocompact、DISABLE_AUTO_COMPACT），開著的對話沒辦法只改自己 → 畫面寫清楚會套用到哪些帳號
const COMPACT_WINDOWS = ['auto', '200k', '350k', '500k', '1m'];
const lastSettings = fileValue(async file => {
  const lines = (await readTail(file,512*1024)).split('\n');
  let model = '', effort = '';
  for (let i = lines.length-1; i >= 0 && (!model || !effort); --i) {
    if (!lines[i].includes('"assistant"')) continue;
    let j; try { j = JSON.parse(lines[i]); } catch { continue; }
    if (j?.type !== 'assistant' || j.isSidechain) continue;
    const m = j.message?.model;
    if (!model && typeof m === 'string' && /^claude-/.test(m)) model = m;
    if (!effort) effort = [j.effort,j.perTurnEffort].find(e => EFFORTS.includes(e)) || '';
  }
  return {model,effort};
});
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
    if (!j || j.isSidechain) continue;
    const ts = j.timestamp;
    // Claude 做事中途收到的話，
    // 紀錄裡不是一般的使用者訊息，而是 queued_command 附件 → 也當成「我說的」，排在它真正被讀到的位置
    if (j.type === 'attachment' && j.attachment?.type === 'queued_command' && (j.attachment.commandMode || 'prompt') === 'prompt') {
      const t = clean(String(j.attachment.prompt || ''));
      if (t && !SKIP_RE.test(t)) items.push({ r: 'me', t, ts });
      continue;
    }
    if (j.type === 'user') {
      appendClaudeUser(j, items, ts);
    } else if (j.type === 'assistant') {
      appendClaudeReply(j, items, files, ts);
    }
  }
  return items;
}
function appendClaudeReply(j, items, files, ts) {
  const content = j.message?.content;
  for (const b of typeof content==='string' ? [{type:'text',text:content}] : Array.isArray(content) ? content : []) {
    if (!b) return;
    if (b.type === 'text' && typeof b.text==='string' && b.text.trim()) {
      const last = items[items.length - 1];
      if (last && last.r === 'ai' && last.mid && last.mid === j.message.id) last.t += '\n\n' + b.text.trim();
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
function appendClaudeUser(j, items, ts) {
  if (j.isMeta || j.isCompactSummary || j.isVisibleInTranscriptOnly) return; // 壓縮摘要不是使用者講的話
  const ct = j.message?.content;
  const texts = typeof ct === 'string' ? [ct] : Array.isArray(ct) ? ct.filter(b => b?.type === 'text' && typeof b.text==='string').map(b => b.text) : [];
  const t = clean(texts.join('\n'));
  if (!t || SKIP_RE.test(t) || /^[\s\S]{0,400}This session is being continued from a previous conversation/.test(t)) return;
  items.push({ r: 'me', t, ts });
}
const parseCache = new Map(); // 來源、路徑、讀取長度 → 版本與解析結果
// 改了哪些檔：Claude 存檔很大，改檔紀錄常在 1MB 之前，所以另外掃最後 6MB，只找字串不整行解析
const changedFiles = fileValue(async file => {
  const txt = await readTail(file,6*1024*1024);
  const out = new Set();
  for (const line of txt.split('\n')) {
    if (!/"(?:Edit|Write|MultiEdit|NotebookEdit)"/.test(line)) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j?.type !== 'assistant' || j.isSidechain || !Array.isArray(j.message?.content)) continue;
    for (const b of j.message.content) {
      if (b?.type !== 'tool_use' || !['Edit','Write','MultiEdit','NotebookEdit'].includes(b.name)) continue;
      const f = b.input?.file_path || b.input?.notebook_path;
      if (typeof f !== 'string' || !f) continue;
      out.delete(f); out.add(f);
    }
  }
  return [...out].slice(-50);
},128);
// 對話的第一句（從檔頭讀，不受尾巴長度影響），當沒取名時的標題
// 只快取成功讀完的值，包括空標題和沒有用量的紀錄。
function fileValue(read, limit=512) {
  const cache = new Map();
  return file => memoFile(cache,file,file,()=>read(file),limit);
}
const readFirstPrompt = fileValue(async file => {
  let v = '';
  const fh = await fsp.open(file, 'r');
  try { const buf = Buffer.alloc(256 * 1024); const { bytesRead } = await fh.read(buf, 0, buf.length, 0); const txt = buf.toString('utf8', 0, bytesRead); v = (parse(txt).find(i => i.r === 'me')?.t || '').replace(/\s+/g, ' ').slice(0, 40); }
  finally { await fh.close(); }
  return v;
});
async function firstPrompt(file) {
  return readFirstPrompt(file).catch(() => '');
}
// 讀存檔尾巴＋解析，檔案沒變（大小、修改時間）就用上次的結果；prefix 分開三種 CLI 的快取
const cachedItems = (prefix, parser) => (file, bytes) =>
  memoFile(parseCache,prefix+file+':'+bytes,file,async()=>parser(await readTail(file,bytes)),96,64*1024*1024,bytes);
const messages = cachedItems('', parse);

// ---------- Codex ----------
// Codex 的存檔可能由終端機裡的程序自己開著，也可能由共用的 app-server 開著。只有共用的才要用「資料夾＋開始時間」對回 tmux 裡的那個 codex。
const resumedCodex = new Map(); // tmux 視窗名 -> 重開的 Codex 對話編號（重開後還沒講話前，存檔對不上時用）
const rolloutPathCache = new Map();
// A child thread shares its parent's cwd and daemon but has no terminal of its own.
function rolloutIdentity(head) {
  const g = k => jsonStr(head, k, false) ?? '';
  const child = g('thread_source') === 'subagent' || /"source"\s*:\s*\{\s*"subagent"\s*:/.test(head);
  return {id:g('id') || g('session_id'), cwd:g('cwd'), originator:g('originator'), ts:Date.parse(g('timestamp')),
    child, parent:child ? g('parent_thread_id') : ''};
}
const readRolloutMeta = fileValue(async file => {
  // 第一行很長（內含整份系統說明），只取開頭 16KB 用字串找欄位
  const fh = await fsp.open(file, 'r'); const buf = Buffer.alloc(16384);
  const { bytesRead } = await fh.read(buf, 0, buf.length, 0).finally(() => fh.close());
  const head = buf.toString('utf8', 0, bytesRead);
  const m = rolloutIdentity(head.split('\n',1)[0]);
  return m.id ? m : null;
});
async function rolloutMeta(file) {
  return readRolloutMeta(file).catch(() => null);
}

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
    if (!j) continue;
    const p = j.payload || {};
    if (j.type === 'event_msg' && ((p.type === 'task_complete' && p.error?.message) || (p.type === 'error' && p.message))) {
      appendCodexError(p, items, j);
      continue;
    }
    if (j.type !== 'event_msg' || p.type !== 'item_completed' || !p.item) continue;
    const it = p.item, ts = j.timestamp;
    const txt = typeof it.content==='string' ? it.content.trim() :
      (Array.isArray(it.content) ? it.content : []).map(c => typeof c==='string' ? c : typeof c?.text==='string' ? c.text : '').join('\n').trim();
    if (it.type === 'UserMessage') { if (txt) items.push({ r: 'me', t: txt, ts }); }
    else if (it.type === 'AgentMessage') { if (txt) items.push({ r: 'ai', t: txt, ts }); }
    else if (CODEX_TOOL[it.type]) {
      appendCodexTool(it, items, files, ts);
    }
  }
  return items;
}
function appendCodexTool(it, items, files, ts) {
  let d = CODEX_TOOL[it.type];
  if (it.type === 'CommandExecution') { const pc = it.parsed_cmd?.[0]; d += '：' + String(pc?.name || pc?.cmd || (Array.isArray(it.command) ? it.command.at(-1) : typeof it.command === 'string' ? it.command : '') || '').slice(0, 60); }
  if (it.type === 'FileChange') Object.keys(it.changes || {}).forEach(f => files.add(f));
  if (it.type === 'FileChange') d += '：' + Object.keys(it.changes || {}).map(f => f.split('/').pop()).join('、').slice(0, 60);
  if (it.type === 'McpToolCall') d += '：' + (it.tool || '');
  if (it.type === 'Extension' && it.query) d += '：' + String(it.query).slice(0, 60);
  const last = items[items.length - 1];
  if (last && last.r === 'tool') { last.n++; last.d = d; last.ts = ts; } else items.push({ r: 'tool', n: 1, d, ts });
}
function appendCodexError(p, items, j) {
  const t = codexErrText(p.error?.message || p.message);
  const prev = items[items.length - 1];
  if (t && !(prev?.err && prev.t === t)) items.push({ r: 'ai', t, ts: j.timestamp, err: /usage_limit|usage limit/i.test((p.error?.codex_error_info || '') + ' ' + (p.error?.message || p.message)) ? 'quota' : 'error' });
}
const codexMessages = cachedItems('X', parseCodex);
// lsof 會把中文印成 \xe5\xb7… ，轉回來
const unLsof = x => x.replace(/(?:\\x[0-9a-f]{2})+/gi, s =>
  Buffer.from(s.replace(/\\x/gi,''),'hex').toString('utf8'));
async function procCwds(pids) {
  const out = new Map();
  if (!pids.length) return out;
  // 有程序剛退出時 lsof 可能回非零，其他 pid 的輸出仍可用。
  const { stdout = '' } = await run('lsof', [...(process.platform === 'darwin' ? ['-bw'] : []), '-nP', '-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], CENV).catch(e => e);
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
  const removed = CFG.detachedAccounts?.filter(x=>x.home && !ACCOUNTS[x.id]) || [];
  const multi = groups.filter(g => (g.accts.length > 1 || removed.length) && g.procs.length);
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
  // 已解除的副帳即使仍在終端機執行，也不能被當成第一個帳號。
  if (removed.length) for (const g of groups) g.procs.splice(0,g.procs.length,...g.procs.filter(p => {
    const v = envs.get(p.pid)?.[g.key];
    return !v || !removed.some(x=>x.home===path.resolve(v));
  }));
}
async function singleGroup(kind, panes, kids) {
  const group = cliProcs(kind, panes, kids, await psWithStart());
  await fillProcs([group], listLimit());
  return group;
}
// 同一個 daemon 會開著其他視窗的檔案。只有未綁定的新程序可以用時間配對。
const codexBindings = new Map();
function codexIdentity(p) {
  return JSON.stringify([p.a.id,p.t.sock,p.t.sess,p.t.pane,p.pid,p.start]);
}
async function codexEntries(panes, kids, group, limit = listLimit(), ready, strict = false) {
  const { accts, daemons, procs } = group || await singleGroup('codex', panes, kids);
  if (!procs.length) return [];
  const threads = await codexThreads(accts, daemons, limit, strict, procs.map(p => p.pid));
  // 常駐程序的存檔與互動程序的 cwd 可同時查，配對前才需要等兩邊完成。
  await ready;
  procs.sort((a, b) => a.start - b.start);
  const out = [], reserved = new Set();
  const resume = p => /(?:^|\s)resume\s+(?:--[\w-]+(?:=\S+)?\s+)*([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/i.exec(p.cmd || '')?.[1] || resumedCodex.get(p.t.sess);
  for (const p of procs) {
    p.rid = resume(p);
    if (p.rid) reserved.add(p.a.id + ':' + p.rid);
  }
  for (const p of procs) {
    const cached = codexBindings.get(codexIdentity(p));
    if (!p.rid && cached && !reserved.has(p.a.id + ':' + cached)) {
      p.rid = cached;
      reserved.add(p.a.id + ':' + cached);
    }
  }
  // 自己開著存檔的視窗先配好。只靠資料夾和時間猜，兩個視窗開在同一個資料夾時會配反。
  for (const p of procs) {
    if (p.rid) continue;
    const own = threads.filter(th => th.owner === p.pid && th.acct === p.a.id && !th.child);
    if (own.length !== 1 || reserved.has(p.a.id + ':' + own[0].id)) continue;
    p.rid = own[0].id;
    reserved.add(p.a.id + ':' + p.rid);
    remember(codexBindings,codexIdentity(p),p.rid,2048);
  }
  for (const [i, p] of procs.entries()) {
    const mine = threads.filter(th => th.acct === p.a.id && !th.child);
    p.children = threads.filter(th => th.acct === p.a.id && th.child);
    const rid = p.rid;
    if (rid) {
      const ck = p.a.id + ':' + rid;
      const opened = mine.find(th => th.id === rid);
      if (opened) { out.push({...p, thread:opened}); continue; }
      let f = rolloutPathCache.get(ck);
      if (!f || !fs.existsSync(f)) {
        f = await findRollout(rid,p.a);
        if (f) remember(rolloutPathCache,ck,f,512);
      }
      out.push({ ...p, thread: (f ? { id: rid, file: f, cwd: p.cwd, ts: p.start } : null) });
      continue;
    }
    const next = procs.slice(i + 1).find(q => !q.rid && q.cwd === p.cwd && q.a === p.a);
    const cand = mine.filter(th => !th.owner && th.cwd === p.cwd && th.ts >= p.start - 1000 && (!next || th.ts < next.start) &&
      !reserved.has(p.a.id + ':' + th.id)).sort((a, b) => a.ts - b.ts)[0];
    if (cand) {
      reserved.add(p.a.id + ':' + cand.id);
      remember(codexBindings,codexIdentity(p),cand.id,2048);
    }
    out.push({ ...p, thread: cand || null });
  }
  return out;
}
async function codexThreads(accts, daemons, limit, strict, clients) {
  // 存檔在哪個帳號的 sessions 底下＝哪個帳號的對話
  const roots = await Promise.all(accts.map(async a => {
    const r = path.join(codexHomeOf(a), 'sessions');
    return { a, root: r, real: await fsp.realpath(r).catch(e => { if (TRIAL && strict && e.code !== 'ENOENT') throw e; return ''; }) };
  }));
  let threads = [];
  const pids = [...new Set([...daemons.map(Number), ...clients])];
  if (pids.length) {
    try {
      const { stdout: lo } = await limit(() => run('lsof', [...(process.platform === 'darwin' ? ['-bw'] : []), '-nP', '-p', pids.join(','), '-Fpn'], { maxBuffer: 8e6, ...CENV }));
      const files = new Map(); // 存檔 -> 開著它的 Codex 視窗程序（常駐程式開的不算）
      let pid = 0;
      for (const line of lo.split('\n')) {
        if (line.startsWith('p')) { pid = Number(line.slice(1)); if (!pids.includes(pid)) pid = 0; continue; }
        if (!pid || !/^n.*\/rollout-.*\.jsonl$/.test(line)) continue;
        const f = unLsof(line.slice(1));
        if (!files.has(f)) files.set(f, new Set());
        if (clients.includes(pid)) files.get(f).add(pid);
      }
      threads = (await Promise.all([...files].map(([f, owners]) => limit(async () => {
        if (owners.size > 1) return null; // 兩個視窗都開著同一份，分不出是誰的，不猜
        const [owner] = owners;
        const own = roots.find(r => underDir(f, r.root) || underDir(f, r.real));
        if (!own) return null;
        const m = await rolloutMeta(f);
        if (TRIAL && strict && !m) throw new Error(TRIAL_NO);
        return m && m.originator === 'codex-tui' ? { ...m, file: f, acct: own.a.id, owner } : null;
      })))).filter(Boolean);
    } catch (e) { if (TRIAL && strict && e.code !== 'ENOENT') throw e; }
  }
  return threads;
}
async function codexList(panes, kids, group, screens, limit, ready) {
  const cliTitle = titlesForList();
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
      [listFile]: e.thread?.file, [listPane]: e.t, [listPid]: e.pid, [listBorn]: newId(e), [listCwd]: e.cwd, key: e.thread ? `${e.a.id}:${e.thread.id}` : `${e.a.id}:${newId(e)}`, acct: e.a.id, kind: 'codex', acctLabel: e.a.label,
      childKeys: e.thread ? e.children.filter(th => th.parent === e.thread.id).map(th => e.a.id+':'+th.id) : [],
      title: cliTitle('codex', e.a, e.thread?.id, e.pid, firstLine(items) || 'Codex 新對話'),
      section,
      status: waitingNow(scr) ? 'wait' : busy ? 'busy' : 'idle', canType: true, where: '終端機',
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
  const requests = [...String(c || '').matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/g)];
  if (requests.length) return requests.map(m=>m[1].trim()).filter(Boolean).join('\n');
  return String(c || '').replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/\1>/g, '').trim();
}
const GEM_TOOL = { read_file: '讀檔', write_to_file: '改檔', replace_file_content: '改檔', multi_replace_file_content: '改檔', run_command: '執行指令', list_dir: '看資料夾', grep_search: '搜尋', find_by_name: '找檔', search_web: '上網查', read_url_content: '上網查', view_file: '讀檔' };
function parseGemini(text) {
  const items = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    if (!d) continue;
    const ts = d.created_at;
    if (d.type === 'USER_INPUT') {
      let t = gClean(d.content);
      if (t.startsWith('請用繁體中文。請照順序做')) t = '（開場：叫 Gemini 讀規則和交接檔）';
      if (t) items.push({ r: 'me', t, ts });
    } else if (d.type === 'PLANNER_RESPONSE') {
      appendGeminiCalls(d, items, ts);
      const t = typeof d.content==='string' ? d.content.trim() : Array.isArray(d.content) ? d.content.map(x=>typeof x==='string'?x:x?.text||'').filter(Boolean).join('\n').trim() : '';
      if (t) items.push({ r: 'ai', t, ts });
    }
  }
  return items;
}
function appendGeminiCalls(d, items, ts) {
  let calls = d.tool_calls;
  if (typeof calls === 'string') { try { calls = JSON.parse(calls); } catch { calls = []; } }
  for (const c of Array.isArray(calls) ? calls : []) {
    if (!c?.name) continue;
    const nm = c.name; let dd = GEM_TOOL[nm] || '用工具：' + nm;
    let a = c?.args; if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
    const tgt = String(a?.Path || a?.AbsolutePath || a?.TargetFile || a?.CommandLine || a?.Query || '').replace(/^"|"$/g, '');
    if (tgt) dd += '：' + tgt.split('/').pop().slice(0, 60);
    const last = items[items.length - 1];
    if (last && last.r === 'tool') { last.n++; last.d = dd; last.ts = ts; } else items.push({ r: 'tool', n: 1, d: dd, ts });
  }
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
// 存檔還沒出現的對話用「new-程序號-啟動時間」當編號。程序號會被別的視窗重複用，所以一定要連啟動時間一起對。
// Linux 每次算出來的啟動時間可能差一秒，差 5 秒內算同一次，編號固定用第一次看到的
const bornAt = new Map(), near = (a, b) => Math.abs(a - b) <= 5;
function newId(e) {
  const now = Math.round(e.start / 1000), old = bornAt.get(e.pid), at = near(old, now) ? old : now;
  remember(bornAt, e.pid, at, 2048);
  return `new-${e.pid}-${at}`;
}
// 舊版主機給的編號沒有啟動時間，光看程序號不能證明是同一個視窗，所以不認。
// 例外：since＝主機當時收下那句的時間。那時候這個程序已經在跑、現在還是它，程序號就不可能是別人的
function isBorn(sid, e, since) {
  const [, pid, at] = /^new-(\d+)(?:-(\d+))?$/.exec(sid) || [];
  return !!pid && +pid === +e.pid && (at ? near(+at, e.start / 1000) : e.start < since - 1000);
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
  const cliTitle = titlesForList();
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
      [listFile]: e.thread?.file, [listPane]: e.t, [listPid]: e.pid, [listBorn]: newId(e), [listCwd]: e.cwd, key: e.thread ? `${e.a.id}:${e.thread.id}` : `${e.a.id}:${newId(e)}`, acct: e.a.id, kind: 'gemini', acctLabel: e.a.label,
      title: cliTitle('gemini', e.a, e.thread?.id, e.pid, firstLine(items) || 'Gemini 新對話'),
      section: sectionOf(e.cwd), canType: true, where: '終端機',
      mtime: e.thread ? (await fsp.stat(e.thread.file)).mtimeMs : e.start,
    };
    if (qt) return { ...row, status: 'idle', last: '⚠ ' + qt, err: 'quota' };
    return {
      ...row, status: waitingNow(scr) ? 'wait' : GEM_BUSY.test(scr) ? 'busy' : 'idle',
      last: lastLine(lastTalk),
    };
  })));
}

export {
  COMPACT_WINDOWS, EFFORTS, GEM_BUSY, RESUME_NOTE_TEXT, WAIT_RE, answerResumeChoice, cachedTail,
  capture, changedFiles, cliProcess, cliProcs, codexEntries, codexList, codexMessages,
  codexScreenErr, descendants, fileStamp, fileValue, fillProcs, firstPrompt, gBrains, gQuota,
  gTrans, geminiEntries, geminiList, geminiMessages, isBorn, jsonStr, lastSettings, listLimit, listScreens,
  messages, modelLabel, newId, otherAcctScreen, parse, parseCodex, parseGemini, paste, pasteChat, pasteRename, promptSuggestion,
  psChildren, psWithStart, readTail, remember, resumeNoteAdd, resumedCodex, resumedGemini,
  rolloutMeta, skipCodexUpdate, socketPanes, tm, tmuxPanes, transcriptPath, trialMissing,
  withResumeNotes
};
