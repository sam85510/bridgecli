// 只認目前在最下方的更新選單，避免把交辦文字、上一輪輸出當成選單。
export function updateMenu(screen) {
  const s = screen.trimEnd().split('\n').slice(-14).join('\n');
  const title = s.search(/^\s*Update available\b/im);
  if (title < 0) return false;
  const menu = s.slice(title);
  return /^[ \t]*[›❯>]?\s*1[.)]\s*Update now\b/im.test(menu) &&
    /^[ \t]*[›❯>]?\s*2[.)]\s*Skip\s*$/im.test(menu) &&
    /(?:esc\s+skip|2[.)]\s*Skip|3[.)]\s*Skip until next version)\s*$/i.test(menu) &&
    !/^\s*[›❯>]\s*(?!\s|[123][.)])\S/m.test(menu);
}

const compact = s => s.replace(/\s/g,'');
const FOOT = /^(?:GPT[- ]|o\d\b|model\b|codex[- ]|Context\b|⚠|← for agents|\? for shortcuts)/i;
// 新版的輸入框上下各一條貼齊左邊的框線，打的字每行都空兩格。
// 用框線找開頭，內文自己的「›」才不會被當成新的輸入框；「!」開頭時提示符號會換成「!」。
// 框線下面不是狀態列（例如跳出問題）就不算，照舊從最後一個「›」看。
function framedStart(lines) {
  const edge = x => /^[─━]{8,}\s*$/.test(x);
  const bottom = lines.findLastIndex(edge), top = lines.slice(0,Math.max(bottom,0)).findLastIndex(edge);
  if (top < 0 || !/^[›!](?:\s|$)/.test(lines[top+1])) return -1;
  const footer = lines.slice(bottom+1).join('\n').trim();
  return lines.length-bottom <= 7 && (!footer || FOOT.test(footer) && !/^\s*[›❯>]/m.test(footer)) ? top+1 : -1;
}
function composer(screen) {
  const lines = screen.trimEnd().split('\n');
  const framed = framedStart(lines);
  const i = framed >= 0 ? framed : lines.findLastIndex(x => /^\s*›(?:\s|$)/.test(x));
  if (i < 0) return null;
  const box = lines.slice(i).join('\n').trim();
  return box[0] === '!' ? box : box.slice(1).trim();
}
// 長文會收成一個記號；比框還高時只看得到最後一段，第一行右邊有「↑」。
function shortened(draft,text) {
  if (/^\[Pasted (?:text #\d+[^\]]*|Content \d+ chars)\](?: #\d+)?$/i.test(draft)) return true;
  const tail = draft.replace(/^([^\n]*\S)\s+↑[ \t]*(?=\n)/,'$1');
  return tail !== draft && compact(tail).length >= 20 && compact(text).endsWith(compact(tail));
}
// 有些版本的框線與草稿相鄰。框線下仍有模型、路徑及警告，不能當作要送出的字。
function draftOf(box) {
  const lines = box.split('\n');
  const edge = lines.findLastIndex(line => /^[ \t]*[─━]{6,}[ \t]*$/.test(line));
  if (edge > 0 && edge >= lines.length-7) {
    const footer=lines.slice(edge+1).join('\n').trim();
    if (!footer || FOOT.test(footer) || /for shortcuts/i.test(footer))
      return lines.slice(0,edge).join('\n').trim();
  }
  // 舊版狀態列與草稿之間有空行，不能只因為遇到空行就截斷多段文字。
  return box.replace(/\n[ \t]*\n[ \t]*(?:\? for shortcuts|← for agents|GPT[- ]|model · )[^\n]*$/i,'').trim();
}
// 空的輸入框會顯示提示字。新版固定一句，舊版輪流顯示下面幾句；要整句相同才算空的，別人打到一半的草稿不能蓋掉。
const HINTS = ['Ask Codex to do anything','? for shortcuts','Explain this codebase','Summarize recent commits','Implement {feature}',
  'Find and fix a bug in @filename','Write tests for @filename','Improve documentation in @filename',
  'Run /review on my current changes','Use /skills to list available skills'].map(x => x.toLowerCase());
// 空輸入框自己顯示的提示字，不是人打的
export const idle = s => HINTS.includes(s.trim().toLowerCase());
const blocked = s => /Waiting for startup|esc (?:to )?cancel|enter (?:to )?confirm|Press enter to continue|Requesting permission|Run this command\?|^\s*[›❯>]\s*\d[.)]\s/im.test(s);
const busy = s => /^\s*•[^\n]*esc to interrupt/im.test(s);

// 只排除確實回到輸入框的畫面，避免把剛送出的「登入」「信任」等字當成問題。
export function codexFirstComposer(screen,text) {
  const box=composer(screen);
  if (box===null || blocked(box) || /^\d+[.)]\s/.test(box)) return false;
  const draft=draftOf(box);
  return idle(draft) || compact(draft)===compact(text) || shortened(draft,text);
}

// 僅首句使用。選單可能在貼字時才出現。Enter 後絕不重貼。
export async function sendCodexFirst(text,{read,skip,put,enter,sleep},progress={}) {
  const expected = compact(text);
  let pasted = !!progress.pasted, recovered = false, attempts = 0, sentAt = 0, skips = 0;
  if (progress.entered) return false;
  for (let n = 0; n < 48; n++) {
    const screen = await read();
    if (progress.active && !progress.active()) return false;
    if (updateMenu(screen)) {
      if (++skips > 3) return false;
      await skip();
      recovered = true;
      continue;
    }
    if (/Update ran successfully! Please restart Codex/i.test(screen)) return false;
    const box = composer(screen);
    if (attempts && busy(screen)) return true;
    const draft = box === null ? null : draftOf(box);
    const exact = draft !== null && (compact(draft) === expected || compact(box) === expected);
    const folded = draft !== null && shortened(draft,text);
    // 只看當下的選項。交辦內容本身提到登入、信任或權限時不算提問。
    const dialog = box === null || blocked(box) || !(exact || folded || idle(draft));
    if (dialog && progress.question?.(screen)) return false;
    if (box !== null && !blocked(box) && !busy(screen)) {
      if (attempts) {
        if (idle(draft) && !exact && !folded) return true;
        // 只有完整原文還留在輸入框時，才補一次 Enter，不代答其他問題。
        if (attempts === 1 && n - sentAt >= 12 && exact) {
          await enter();
          attempts++;
        }
      } else if (pasted && (exact || folded)) {
        progress.entered = true;
        progress.onEnter?.();
        await enter();
        attempts++;
        sentAt = n;
      } else if (idle(draft) && (!pasted || recovered)) {
        // 送往 tmux 前就記錄階段，通訊中斷時不能把同一段重新貼入。
        progress.pasted = true;
        try { await put(); } catch(e) { if(e?.beforePaste) progress.pasted=false; throw e; }
        pasted = true;
        recovered = false;
        await sleep(350);
        continue;
      }
    }
    await sleep(200);
  }
  return false;
}

// 首句已出現在同一個視窗的使用者紀錄才解除等待，工具輸出或舊對話的同一句都不算。
export function firstReceipt(items,text,started) {
  // 終端機可能改掉行尾空白、tab、連續空行；比字不比空白，不然收據一直對不上，後面的話都在排隊
  const norm=s=>compact(String(s || ''));
  return items.some(x=>x.r==='me' && Date.parse(x.ts)>=started-500 && norm(x.t)===norm(text));
}

// 那個視窗在開始送第一句以後，出現過任何一句人講的話
export function tookOver(items,started) {
  return items.some(x=>x.r==='me' && Date.parse(x.ts)>=started-500);
}
