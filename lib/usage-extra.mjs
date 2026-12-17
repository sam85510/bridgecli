// 以下純函式也內嵌於單檔前端，舊版服務不必提供 JS 路由。
export function estimateMinutes(samples, now, reset) {
  const recent = samples.filter(s => Number.isFinite(s.p) && s.p >= 0 && s.p <= 100 &&
    s.at <= now && now - s.at <= 3600000).sort((a,b) => a.at - b.at);
  const end = recent.at(-1);
  if (!end || now - end.at > 600000 || reset <= now) return null;
  if (end.p === 100) return 0;
  let start = end;
  for (let i = recent.length - 2; i >= 0; i--) {
    if (recent[i].p > start.p || recent[i].reset !== end.reset) break;
    start = recent[i];
  }
  if (end.at - start.at < 60000 || end.p <= start.p) return null;
  const ms = (100 - end.p) * (end.at - start.at) / (end.p - start.p);
  return now + ms >= reset ? null : Math.ceil(ms / 60000);
}

export function suggestAccount(accounts, now) {
  return accounts.flatMap(a => {
    const limits = ['five','week'].filter(k => Number.isFinite(a[k]) && a[k] >= 0);
    if (!limits.length || a.canLaunch === false) return [];
    const used = Math.max(...limits.map(k => a[k]));
    const reset = Math.min(...limits.filter(k => a[k] === used)
      .map(k => Date.parse(a[k+'Reset'])).filter(t => t > now));
    return used >= 100 ? [] : [{name:a.name, left:100-used, reset}];
  }).sort((a,b) => b.left-a.left || a.reset-b.reset)[0] ?? null;
}

export function rankBurn(rows, since, until) {
  const totals = new Map();
  for (const r of rows) {
    if (!(r.h >= since && r.h <= until && r.w > 0 && Number.isFinite(r.w)) || !r.id) continue;
    if (!totals.has(r.id)) totals.set(r.id, {id:r.id, v:0});
    totals.get(r.id).v += r.w;
  }
  return [...totals.values()].sort((a,b) => b.v-a.v);
}
// 以上純函式與前端同步。

// 用伺服器當地的日曆日，避免跨午夜或夏令時間錯位。
export function heatYear(rows, now) {
  const end = new Date(now);
  const start = new Date(end.getFullYear(),end.getMonth(),end.getDate()-364);
  const year = Array(365).fill(0);
  // 用量按小時計。同一小時只轉一次當地日期，跨夏令時間仍依日曆日。
  const cache=new Map(), lo=+start, hi=+end;
  for (const row of rows) {
    if (!row || !Number.isFinite(row.h) || !Number.isFinite(row.w) || row.w<=0) continue;
    const ms=row.h*3600000;
    if (ms<lo || ms>hi) continue;
    let index=cache.get(ms);
    if (index===undefined) {
      const t=new Date(ms);
      index=Math.round((new Date(t.getFullYear(),t.getMonth(),t.getDate())-lo)/86400000);
      cache.set(ms,index);
    }
    if (index>=0 && index<365) year[index]+=row.w;
  }
  const yearStart = [start.getFullYear(),start.getMonth()+1,start.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
  return {yearStart,year};
}

export function usageBreakdown(rows, days, now, sessions, provider) {
  const end = new Date(now);
  const start = new Date(end.getFullYear(),end.getMonth(),end.getDate()-days+1);
  const index = new Map();
  for (const s of sessions) {
    if (s?.kind!==provider || typeof s.key!=='string' || !s.key.includes(':')) continue;
    const id=s.acctLabel+':'+s.key.slice(s.key.indexOf(':')+1);
    if (!index.get(id)?.canType || s.canType) index.set(id,s);
  }
  const groups = new Map();
  const lo=+start, hi=+end;
  for (const r of rows) {
    if (!r || !Number.isFinite(r.h) || !Number.isFinite(r.w) || r.w<=0 || typeof r.sid!=='string' || !r.sid) continue;
    const {h,acct,model,folder,w,sid}=r;
    if (h*3600000<lo || h*3600000>hi) continue;
    const t = new Date(h*3600000);
    const id = acct+':'+sid;
    const key = JSON.stringify([h,id,model,folder]);
    const s = index.get(id);
    if (!groups.has(key)) groups.set(key,{h,id,acct,model,folder,w:0,
      day:Math.round((new Date(t.getFullYear(),t.getMonth(),t.getDate())-start)/86400000),
      wd:(t.getDay()+6)%7,hour:t.getHours(),title:s?.title || '歷史對話 '+sid.slice(-8),
      key:s?.canType ? s.key : null});
    groups.get(key).w += w;
  }
  return {rows:[...groups.values()],...heatYear(rows,now)};
}

// 沒有標題的對話（背景工作、關掉很久的）：用「資料夾名・第一句交代」當標題，看得出是哪件事。
// head＝紀錄檔開頭那段 JSONL；三家格式不同，都只拿第一句真的人話。dir＝另外知道的資料夾（Gemini）
const PREAMBLE = /^(請)?(全程)?用(繁體)?中文|^(請)?只在(這個|此)資料夾|^做完|^先(完整)?讀|^不(刪|要|用|對外)|^(這是|你是|你就是)|^(主線|支線)：/;
export function headTitle(head, dir = '') {
  let cwd = dir, said = '', task = '';
  for (const line of String(head).split('\n')) {
    let x; try { x = JSON.parse(line); } catch { continue; }
    if (!x || typeof x!=='object') continue;
    const p = x.payload || {};
    cwd ||= [x.cwd,p.cwd].find(v=>typeof v==='string' && v) || '';
    let t = titleMessage(x, p);
    task ||= t.match(/^\s*<scheduled-task name="([^"]+)"/)?.[1] || '';
    t = t.replace(/<(system-reminder|environment_context|user_instructions|ADDITIONAL_METADATA)>[\s\S]*?<\/\1>/g, '').trim();
    if (task) break;
    if (!t || t.startsWith('<') || /^# AGENTS\.md instructions/.test(t)) continue;
    said = t; break;
  }
  return formatHeadTitle(said, task, cwd);
}
function titleMessage(x, p) {
  const parts = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(i => typeof i==='string'?i:i?.text || '').join('\n') : '';
  let t = x.type==='attachment' && x.attachment?.type==='queued_command' && (x.attachment.commandMode||'prompt')==='prompt' ? String(x.attachment.prompt || '')
    : x.type === 'user' && !x.isMeta && !x.isCompactSummary && !x.isSidechain && !x.isVisibleInTranscriptOnly ? parts(x.message?.content)
    : x.type === 'response_item' && p.role === 'user' ? parts(p.content)
    : x.type === 'event_msg' && p.type === 'user_message' ? String(p.message || '')
    : x.type === 'USER_INPUT' ? String(x.content || '').replace(/<\/?USER_REQUEST>/g, '') : '';
  return t;
}
function formatHeadTitle(said, task, cwd) {
  const body = said.replace(/^（[^）]*）\s*/, '').split(/[。！？!?\n]+/).map(t => t.replace(/[~/][^，、；：`「」（）]*\//g, '').replace(/\s+/g, ' ').replace(/^[\s#>*「-]+/, '').trim()).filter(Boolean);
  const line = task ? '排程 ' + task : body.find(t => !PREAMBLE.test(t)) || (cwd ? '' : body[0] || '');
  const name = cwd.split('/').filter(Boolean).pop() || '';
  const temp = /^(\/private)?\/(tmp|var\/folders)\//.test(cwd) && /^(scratchpad|work|tmp|ws|t|\d+)$/.test(name);
  const chars = [...line];
  return [temp ? '' : name, chars.length > 20 ? chars.slice(0, 20).join('') + '…' : line].filter(Boolean).join('・');
}

export function quotaStopped(s) {
  return !!(s?.key && s.canType && s.status==='idle' && s.err==='quota' &&
    !s.wait && !s.ask && !s.permission && !s.queued && !s.busy &&
    !/要你回了才能往下做|[?？]\s*$/.test(s.last || ''));
}

// 僅記錄明確的額度錯誤。重置後必須有新讀數，且對話仍停在同一則錯誤。
function canResume(record, usage, full, now) {
  const at = Date.parse(usage.at);
  return now>=record.reset && at>=record.reset && at<=now && now-at<=600000 &&
    !full.length && record.full.every(k=>Number.isFinite(usage[k]) && usage[k]>=0 && usage[k]<100);
}

export function nextResume(record, session, usage, now) {
  if (!quotaStopped(session) || !session.mtime) return null;
  const stamp = JSON.stringify([session.key,session.mtime,session.last]);
  if (record && record.stamp !== stamp) return null;
  if (record?.sent) return {...record,ready:false};
  if (record && (!Array.isArray(record.full) || !record.full.length ||
      !record.full.every(k=>k==='five' || k==='week') || !Number.isFinite(record.reset))) return null;
  if (!usage || usage.name!==session.acctLabel) return record ? {...record,ready:false} : null;
  const kinds = ['week','five'];
  const full = kinds.filter(k=>Number.isFinite(usage[k]) && usage[k]>=100);
  if (!record) {
    const resets = full.map(k=>Date.parse(usage[k+'Reset']));
    if (!full.length || !resets.every(t=>t>now)) return null;
    return {stamp,full,reset:Math.max(...resets),ready:false};
  }
  const ready = canResume(record, usage, full, now);
  return {...record,ready};
}

export function resumeController({read,write,list,usage,send,clock=Date.now}) {
  let {enabled=true,records={}} = read() || {};
  if (typeof enabled!=='boolean') enabled=false;
  if (!records || typeof records!=='object' || Array.isArray(records)) records={};
  let busy=false, version=0;
  return {
    get enabled(){return enabled},
    set(value) {
      if (typeof value!=='boolean') throw Error('設定格式不對');
      write({enabled:value,records:{}});
      enabled=value; records={}; version++;
    },
    async tick() {
      if (!enabled || busy) return;
      busy=true;
      const v=version;
      try {
        const sessions=await list();
        const meters=sessions.some(quotaStopped) ? await usage() : [];
        if (v!==version) return;
        const next={};
        for (const s of sessions) {
          const matching=meters.filter(a=>a?.name===s.acctLabel);
          const r=nextResume(records[s.key],s,matching.length===1?matching[0]:null,clock());
          if (r) next[s.key]=r;
        }
        if (JSON.stringify(next)!==JSON.stringify(records)) write({enabled,records:next});
        records=next;
        for (const [key,r] of Object.entries(next)) {
          if (!r.ready || r.sent || v!==version) continue;
          // 先落盤再送，避免重啟或失敗時重複送字。
          const marked={...r,sent:true,ready:false};
          write({enabled,records:{...next,[key]:marked}});
          next[key]=marked;
          await send(key,'繼續',s=>v===version && quotaStopped(s) &&
            JSON.stringify([s.key,s.mtime,s.last])===r.stamp);
        }
      } finally {busy=false}
    }
  };
}

// Claude 僅接受 CLI 標記的 API 錯誤，排除使用者貼的錯誤、一般 429 和網路故障。
export function claudeQuotaError(event, text) {
  return event.type==='assistant' && event.isApiErrorMessage===true &&
    /^(?:API Error:\s*)?(?:you(?:'|’)ve hit your (?:session |weekly |usage )?limit|usage limit reached|weekly limit reached|額度用完)/i.test(text.trim());
}

// 手動壓縮與額度接續共用最後一道檢查。只能直接送給目前的閒置對話，不排隊。
export function usageSender({list,allowed,find,screen,paste,blocked,paneOf}) {
  const pending=new Set();
  return async (key,text,valid=()=>true)=>{
    if (!key || pending.has(key) || !['繼續','/compact'].includes(text)) return false;
    pending.add(key);
    try {
      const row=(await list()).find(s=>s.key===key);
      if (!row?.canType || row.status!=='idle' || row.wait || row.ask || row.permission || row.busy || row.queued || !valid(row) || !await allowed(key)) return false;
      const s=await find(key,true), pane=paneOf(row);
      if (!s?.t || !pane || s.schedule || ['busy','wait','ask'].includes(s.j?.status) ||
          ['sock','sess','pane','pid'].some(k=>pane[k]==null || pane[k]!==s.t[k])) return false;
      const scr=await screen(s.t,18);
      if (!scr?.trim() || !await allowed(key) || blocked(key,s.t,scr) || !valid(row)) return false;
      await paste(s.t,text);
      return true;
    } finally {pending.delete(key)}
  };
}
