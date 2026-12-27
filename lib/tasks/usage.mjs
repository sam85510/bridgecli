// 模型、用量、排隊與頁面管理
import { headTitle, usageBreakdown, claudeQuotaError, resumeController, usageSender } from '../usage-extra.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ACCOUNTS, ACCTS, CFG, CODEX, DATA, HOME, ROOT, accessible, available, codexHomeOf, executable,
  gemBase, gemBrain, localPath, mainFirst, ofKind, readJSON, run, send, usableDir, writeJSONAtomic
} from '../core/runtime.mjs';
import {
  COMPACT_WINDOWS, EFFORTS, GEM_BUSY, WAIT_RE, capture, fileStamp, fileValue, otherAcctScreen,
  paste, readTail, remember
} from '../core/terminal.mjs';
import { sendingChat } from '../chat-input.mjs';
import { findSession, launching, listPane, listSessions, listShared, stamp, trialMay } from '../core/sessions.mjs';
import { WAKING, acctUuid, agyBin, agyUsage, withCfgLock } from '../providers/workspace.mjs';
import { staticPage } from '../page-share.mjs';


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
const KEYS = { space:'Space', left:'Left', right:'Right', '1': '1', '2': '2', '3': '3', esc: 'Escape', enter: 'Enter', up: 'Up', down: 'Down', tab: 'Tab', btab: 'BTab' };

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

  const agyText = !cx && !/^\s*[\[{]/.test(raw) ? raw.split('\n').map(l => l.split('\t')[0].trim()).filter(modelToken) : null;
  const list = agyText || modelList(raw, ['models', 'available_models', 'availableModels', 'options'], command);
  const levels = xs => [...new Set(xs.map(x => typeof x === 'string' ? x : x?.effort ?? x?.level ?? x?.value ?? x?.id ?? x?.name).filter(modelToken))];
  const common = cx ? [] : levels(modelList(effortRaw, ['available', 'efforts', 'levels', 'effort_levels', 'available_efforts', 'availableEfforts', 'options'], 'agy /effort'));
  if (!cx && !common.length) throw new Error('agy /effort 沒有有效的思考深度');
  const models = modelOptions(list, cx, common, levels);
  if (!models.length) throw new Error(command + ' 沒有可列出的有效模型代號');
  return models;
}
function modelOptions(list, cx, common, levels) {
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
  ...COMPACT_WINDOWS.map(w => '/autocompact ' + w)]);
// 現在的權限模式：讀終端機最下面那行
function modeOf(scr) {
  const m = scr.match(/(bypass permissions|accept edits|plan mode|auto mode|auto-accept edits|manual mode)\s+on/i);
  if (m) return { 'bypass permissions': '全部自動（不問）', 'accept edits': '改檔不問', 'auto-accept edits': '改檔不問', 'plan mode': '只規劃不動手', 'auto mode': '自動判斷', 'manual mode': '每次都問' }[m[1].toLowerCase()] || m[1];
  return /for shortcuts|Ask Codex|❯/.test(scr) ? '每次都問' : '';
}
// ---------- 用量 ----------
let usageCache = { at: 0, data: null };
function invalidateUsage() { usageCache = {at:0,data:null}; }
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
// 只讀最新的有效額度。由末尾往前分段，必要時繼續讀，跨段的 UTF-8 等整行湊齊才解碼。
async function codexUsage(a = CODEX) {
  const files=[];
  async function walk(dir,depth) {
    const entries=await fsp.readdir(dir,{withFileTypes:true}).catch(()=>[]);
    const logs=entries.filter(d=>d.isFile() && d.name.endsWith('.jsonl'));
    // 只保留最新五份，單批至多八個查詢，避免大量紀錄塞住檔案佇列。
    for (let i=0; i<logs.length; i+=8) {
      const batch=await Promise.all(logs.slice(i,i+8).map(async d=>{
        const full=path.join(dir,d.name);
        const st=await fsp.stat(full).catch(()=>null);
        return st && [st.mtimeMs,full];
      }));
      files.push(...batch.filter(Boolean));
      files.sort((a,b)=>b[0]-a[0]);
      if (files.length>5) files.length=5;
    }
    if (depth<3) for (const d of entries) {
      if (d.isDirectory()) await walk(path.join(dir,d.name),depth+1);
    }
  }
  await walk(path.join(codexHomeOf(a),'sessions'),0);
  let latest=null;
  for (const [,file] of files) {
    const item=await readLimit(file).catch(()=>null);
    if (item && (!latest || (Date.parse(item.at)||0)>(Date.parse(latest.at)||0))) latest=item;
  }
  return latest;
}
function quotaNumber(value) {
  if (typeof value==='string' && /^\d+(?:\.\d+)?$/.test(value.trim())) value=Number(value);
  return Number.isFinite(value) && value>=0 ? value : null;
}
const readLimit=fileValue(async file=>{
  const fh=await fsp.open(file,'r');
  try {
    let end=(await fh.stat()).size;
    const parts=[];
    while (end>0) {
      const start=Math.max(0,end-65536), buf=Buffer.alloc(end-start);
      const {bytesRead}=await fh.read(buf,0,buf.length,start);
      if (bytesRead!==buf.length) throw Error('用量檔案已改變');
      let right=buf.length;
      while (right>0) {
        const nl=buf.lastIndexOf(10,right-1);
        parts.push(buf.subarray(nl+1,right));
        if (nl<0 && start>0) break;
        const line=parts.length===1?parts[0]:Buffer.concat(parts.reverse());
        parts.length=0;
        if (line.includes('"rate_limits"')) {
          let d; try { d=JSON.parse(line.toString('utf8')); } catch {}
          const rl=d?.payload?.rate_limits || d?.rate_limits;
          if (quotaNumber(rl?.primary?.used_percent)!=null) {
            const limits=[rl.primary,rl.secondary].filter(w=>quotaNumber(w?.used_percent)!=null).map(w=>{
              const ms=Number(w.resets_at)*1000;
              return {kind:w.window_minutes>=10000?'seven_day':'five_hour',percentUsed:quotaNumber(w.used_percent),
                resetsAt:ms>0 && ms<=8640000000000000?new Date(ms).toISOString():null};
            });
            return {limits,at:d.timestamp||''};
          }
        }
        right=nl;
      }
      end=start;
    }
    return null;
  } finally {await fh.close();}
},32);
const usageSources = () => [...(CFG.usage.sources.length ? CFG.usage.sources : autoUsageSources()), ...(CFG.usage.extra === false ? [] : extraUsageSources())].filter(source => source.codex || source.agy ||
  (source.file ? accessible(localPath(source.file)) : !!executable(source.argv?.[0])) &&
  (source.requires || []).every(file => accessible(localPath(file))));
async function usageReadings() {
  const age = Date.now() - usageCache.at;
  if (age>=0 && age<60e3 && usageCache.data) return mainFirst(usageCache.data);
  const state=usageCache;
  state.job ??= computeUsage().then(data=>{
    state.at=Date.now(); state.data=data; return data;
  }).finally(()=>{delete state.job;});
  return mainFirst(await state.job);
}
async function computeUsage() {
  const rows = await Promise.all(usageSources().map(async source => {
    try {
      if (source.codex) return [source.label, await codexUsage(ACCOUNTS[source.codex] || CODEX)];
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
    const w = d.limits.find(l => quotaNumber(l?.percentUsed)!=null && l.kind === 'seven_day'), h = d.limits.find(l => quotaNumber(l?.percentUsed)!=null && l.kind === 'five_hour');
    return { name, week: w ? Math.round(w.percentUsed) : null, weekReset: w?.resetsAt || null, five: h ? Math.round(h.percentUsed) : null, fiveReset: h?.resetsAt || null, at: d.at };
  });
  return data;
}

// 每次回應都核對兩個重置時間，包括命中 60 秒快取時，不改原始 at。
async function usage() {
  const rows = await usageReadings(), now = Date.now();
  return rows.map(row => {
    const meter = { ...row };
    for (const kind of ['week', 'five']) {
      const reset = kind + 'Reset';
      if (row[reset] && Date.parse(row[reset]) <= now) {
        meter[kind] = 0;
        meter[reset] = null;
      }
    }
    return meter;
  });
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
  const prev = udFiles.get(file);
  if (prev && prev.stamp===fileStamp(st) && prev.init===init) return prev;
  // 成功讀完才提交，不讓讀到一半的紀錄在重試時算兩次。
  const append = prev && prev.init===init && prev.ino===st.ino && st.size>prev.size;
  const c = append ? {offset:prev.offset,st:{...prev.st},recs:prev.recs.slice()} : {offset:0,st:{},recs:[]};
  let start = c.offset, skip = false;
  if (st.size - start > UD_MAX_FILE) { start = st.size - UD_MAX_FILE; skip = true; }
  try {
    if (skip) {
      const f = await fsp.open(file,'r'), b=Buffer.alloc(1);
      try {await f.read(b,0,1,start-1); skip=b[0]!==10;} finally {await f.close();}
    }
    c.offset = await udRead(file, start, st.size, skip, kws, line => parse(line, c, init));
  } catch { return append ? prev : null; }
  c.size=st.size; c.ino=st.ino; c.stamp=fileStamp(st); c.init=init;
  const old = Math.floor(Date.now() / 3600e3) - UD_KEEP_H;
  if (c.recs.some(r=>r[1]<old)) c.recs = c.recs.filter(r => r[1] >= old);
  remember(udFiles,file,c,UD_MAX_FILES*3);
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
function udNum(v) {
  if (typeof v!=='number' && typeof v!=='string') return 0;
  const n=Number(v);
  return Number.isFinite(n) && n>0 ? n : 0;
}
// Claude：assistant 那行的 message.usage；session-owner 那行之後的用量算給那個帳號
function udClaudeLine(line, c) {
  let x; try { x = JSON.parse(line); } catch { return; }
  if (!x || typeof x!=='object') return;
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
  if (!x || typeof x!=='object') return;
  const p = x.payload || {};
  if (x.type === 'session_meta') { if (p.cwd) c.st.cwd = p.cwd; return; }
  if (x.type === 'turn_context') { if (p.model) c.st.model = p.model; if (p.cwd) c.st.cwd = p.cwd; return; }
  if (x.type !== 'event_msg' || p.type !== 'token_count') return;
  const u = p.info?.last_token_usage; if (!u) return;
  const tot = p.info?.total_token_usage?.total_tokens;
  if (tot != null && tot === c.st.tot) return;
  const t = Date.parse(x.timestamp); if (!Number.isFinite(t)) return;
  c.st.tot = tot;
  const cached = Math.min(udNum(u.input_tokens),udNum(u.cached_input_tokens)), w = Math.max(0, udNum(u.input_tokens) - cached) + udNum(u.output_tokens) + udNum(u.cache_write_input_tokens) + cached * 0.1;
  if (w > 0) c.recs.push([null, Math.floor(t / 3600e3), acct, String(c.st.model || '?'), udFolder(c.st.cwd), w]);
}
// Gemini（agy）：transcript_full.jsonl 每行的 input_tokens／output_tokens／cache_read_tokens；第一句交代留著分類
function udGemLine(line, c, acct) {
  let x; try { x = JSON.parse(line); } catch { return; }
  if (!x || typeof x!=='object') return;
  if (x.type === 'USER_INPUT') { if (c.st.first == null) c.st.first = String(x.content || '').replace(/<\/?USER_REQUEST>/g, '').slice(0, 400); return; }
  if (x.input_tokens == null) return;
  const t = Date.parse(x.created_at); if (!t) return;
  const inp = udNum(x.input_tokens), cr = Math.min(inp,udNum(x.cache_read_tokens)), w = Math.max(0, inp - cr) + udNum(x.output_tokens) + cr * 0.1;
  if (w > 0) c.recs.push([null, Math.floor(t / 3600e3), acct, String(x.model || '?'), null, w]);
}
// 把一堆紀錄整理成畫面要的：週幾×小時、每天各帳號、各帳號／模型／資料夾占比
function udBuild(rows, days, series) {
  const now = new Date(), heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
  const dayList = Array.from({ length: days }, (_, i) => { const d = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + i); return { d: `${d.getMonth() + 1}/${d.getDate()}`, wd: '日一二三四五六'[d.getDay()], v: Object.create(null) }; });
  const acc = new Map(), mod = new Map(), fol = new Map();
  const add = (m, k, w) => m.set(k, (m.get(k) || 0) + w);
  let total = 0;
  for (const r of rows) {
    if (!r || !Number.isFinite(r.h) || !Number.isFinite(r.w) || r.w<=0 || r.h*3600e3>+now || r.h*3600e3<+day0) continue;
    const t = new Date(r.h * 3600e3);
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
  return { total, heat, peak, days: dayList, series: [...new Set([...series.filter(s => acc.has(s)), ...seen])], accts: top(acc, 8), models: top(mod, 8), folders: top(fol, 12) };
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
  if (name) remember(udNames,file,name,UD_MAX_FILES);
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
  let timer;
  try {
    const timeout=new Promise(resolve=>{ timer=setTimeout(resolve,waitMs,null); });
    const r=await Promise.race([job.catch(()=>null),timeout]);
    return r || {pending:true,days};
  } finally { clearTimeout(timer); }
}

// ---------- 排隊訊息 ----------
const queue = new Map(); // key -> [{id, text, at}]

// → 排隊的字存進 data/queue.json，重開後讀回來；對話關掉時留著，接回／叫醒開好後補送。
// QDONE 記「排隊的字最後怎麼了」（送出 sent／收回 unqueued／丟掉 dropped），給網頁分辨：送出的才寫「已送出」，其他的把字還回輸入框
const QUEUEF = path.join(DATA, 'queue.json');
const QDONE = new Map(); // key -> [{ id, how, at, text?, started? }]
// 讀得到但內容壞了（斷電後剩半個檔）：改名留底、用空的開機，並在清單提醒。讀不到（權限）就不開，
// 不然會當成沒有排隊的話，之後一存檔就把原本的蓋掉。
let outboxBroken = null;
function loadQueue() {
  let text;
  try { text = fs.readFileSync(QUEUEF, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  try {
    const d = JSON.parse(text), object = x => x && typeof x === 'object' && !Array.isArray(x);
    if (!object(d) || (d.q !== undefined && !object(d.q)) || (d.done !== undefined && !object(d.done))) throw new Error('格式不對');
    return d;
  } catch (e) {
    const keep = `${QUEUEF}.broken-${Date.now()}`;
    fs.renameSync(QUEUEF, keep);
    outboxBroken = { at: Date.now(), file: keep };
    console.error('排隊紀錄壞了，已改名留底，用空的開機：', keep, e.message);
    return {};
  }
}
{
  const d = loadQueue();
  for (const [k, arr] of Object.entries(d.done || {})) if (Array.isArray(arr)) QDONE.set(k, arr.filter(m => m && typeof m.id === 'string'));
  for (const [k, arr] of Object.entries(d.q || {})) {
    const ok = Array.isArray(arr) ? arr.filter(m => m && m.id && typeof m.text === 'string') : [];
    // 上次貼到一半就關了：可能已經按下 Enter，絕不自動再貼一次，標成不確定讓人核對
    for (const m of ok) if (m.sending) qDone(k, m.id, 'uncertain', m);
    const rest = ok.filter(m => !m.sending);
    if (rest.length) queue.set(k, rest);
  }
}
const DAY = 86400e3;
function saveQueue() {
  const now = Date.now(), done = {};
  // 手機可能隔幾天才連回來重送：它給的編號留 8 天防重複；不確定有沒有送到的也留 8 天等人看，其他原文最多留 1 天
  for (const [k, arr] of QDONE) {
    const keep = arr.filter(x => now - x.at < (x.id.length === 32 || (x.text && x.how === 'uncertain') ? 8 * DAY : x.text ? DAY : 10 * 60e3));
    for (const x of keep) if (x.text && x.how !== 'uncertain' && now - x.at >= DAY) delete x.text;
    if (keep.length) { done[k] = keep; QDONE.set(k, keep); } else QDONE.delete(k);
  }
  try { writeJSONAtomic(QUEUEF, { q: Object.fromEntries([...queue].filter(([, a]) => a.length)), done }, { mode: 0o600, sync: true }); return true; }
  catch (e) { console.error('排隊的字存不進去', e.message); return false; }
}
// 帶了 message 的會留原文，等對話紀錄出現這句再清掉。指令不會進對話紀錄，只有結果不明時才留
function qDone(key, id, how, message) {
  if (!QDONE.has(key)) QDONE.set(key, []);
  const keep = message && (how === 'uncertain' || (how === 'sent' && !/^[/!]/.test(message.text)));
  QDONE.get(key).push({ id, how, at: Date.now(), ...(keep ? { text: message.text, started: message.sending || message.at } : {}) });
}
// 存進檔案才算收下。clientId 是手機給的編號，同一句重送時靠它認出來
function qPush(key, text, clientId) {
  const m = { id: clientId || crypto.randomBytes(4).toString('hex'), text, at: Date.now() };
  if (!queue.has(key)) queue.set(key, []);
  queue.get(key).push(m);
  if (!saveQueue()) {
    const rows = queue.get(key);
    rows.splice(rows.indexOf(m), 1);
    if (!rows.length) queue.delete(key);
    throw new Error('排隊紀錄暫時存不進去，這句沒有送出');
  }
  return m;
}
// 照編號找那句話：對話會換代號，主機重開後也對不回舊代號，照對話找會漏掉
const queuedIn = id => [...queue].find(([, rows]) => rows.some(m => m.id === id))?.[0];
const doneRows = id => [...QDONE.values()].flat().filter(m => m.id === id && m.how !== 'moved');
// since＝手機第一次送那句時，主機自己報的時間。編號只留 8 天，超過 7 天又查不到的，不能當成沒送過
const tooOld = since => since !== undefined && !(Date.now() - Number(since) < 7 * DAY);
const TOO_OLD = '隔太久了，查不到這句有沒有送過';
const CLOSING = new Map(); // key -> 按關閉的時間（清單標「關閉中」）
const BUSY_RE = /esc to interrupt|Working \(/i;
const usageSend = usageSender({
  list: listSessions, allowed: trialMay, find: findSession, screen: capture, paste,
  paneOf: row => row[listPane],
  blocked: (key,t,scr) => launching(t) || WAKING.has(key) || sendingChat.has(key) || queue.get(key)?.length ||
    WAIT_RE.test(scr) || BUSY_RE.test(scr) || GEM_BUSY.test(scr) || otherAcctScreen(scr) ||
    /要你回了才能往下做|等待(?:使用者|你)(?:回答|允許|確認)/.test(scr)
});
const resumeFile = path.join(DATA,'usage-resume.json');
const usageResume = resumeController({
  read: () => readJSON(resumeFile, { enabled: true }),
  write: state => writeJSONAtomic(resumeFile,state,{mode:0o600}),
  list: listShared, usage: usageReadings, send: usageSend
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
    if (seenProjects.has(real)) continue; // 副帳的 projects 可能是連到主帳同一個資料夾
    seenProjects.add(real);
    for (const project of await artifactDirEntries(projects)) {
      if (!project.isDirectory()) continue;
      const dir = path.join(projects, project.name);
      yield* projectArtifacts(dir);
    }
  }
}
async function * projectArtifacts(dir) {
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
  try { ok = st.size < 16e6 && staticPage(fs.readFileSync(full)); } catch { }
  artifactStaticCache.set(full, { mtime: st.mtimeMs, ok });
  return ok ? full : '';
}
// 共編連結用：只給電腦上有原檔、不用 Claude 資料庫的頁
function pageShareFile(id) { loadArtifactIndex(); return artifactStaticFile(artifactRecords.get(id)); }
function pageShareTitle(id) { return readArtifactState().titles[id] || artifactRecords.get(id)?.title || ''; }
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
      addManualArtifact(b, list, state);
      break;
    }
    case 'renameCat': {
      renameArtifactCategory(b, list, state, cats, category, existingCat);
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
function addManualArtifact(b, list, state) {
  const link = artifactLink(b.url);
  if (!link) throw new ArtifactInputError('請填 Claude 頁面網址');
  const title = b.title === undefined || b.title === '' ? '' : artifactText(b.title, '頁面名稱', 240);
  if (!list.some(entry => entry.id === link.id)) state.manual.push({ url: link.url, title, at: Date.now() });
  else if (title) state.titles[link.id] = title;
}
function renameArtifactCategory(b, list, state, cats, category, existingCat) {
  const from = existingCat(b.from), to = category(b.to);
  if (from === to) return;
  if (cats.includes(to)) throw new ArtifactInputError('這個分類名稱已在使用');
  state.catOrder = cats.map(cat => cat === from ? to : cat);
  for (const id of Object.keys(state.cats)) if (state.cats[id] === from) state.cats[id] = to;
  for (const entry of list) if (entry.cat === from) state.cats[entry.id] = to;
}

export {
  ANSWERED, ArtifactInputError, TOO_OLD, BUSY_RE, CLOSING, CMDS, KEYLOCK, KEYS, QDONE, artifactView, askSig,
  b_key, compactInfo, compactSet, doneRows, invalidateUsage, modeOf, otherCommand, otherCompact, otherModels,
  otherStatus, otherWindows, outboxBroken, pendT, qDone, qPush, queue, queuedIn, readArtifactState, saveQueue,
  pageShareFile, pageShareTitle, serveArtifactView, startArtifactScan, tooOld, udCache, udNum, updateArtifactState, usage, usageDetail,
  usageResume, usageSend, usageSources
};
