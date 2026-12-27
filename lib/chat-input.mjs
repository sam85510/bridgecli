// 送字進終端機：先看它是不是在等人回答，貼完就按 Enter；結果不明就說不明，不重貼。
import { inputBox } from './input-box.mjs';

export const WAIT_RE = /[❯›]\s*1\.\s|^\s*>\s*1\.\s+Yes\b|Run this command\?|Requesting permission for|Esc to cancel|^[ \t│|]*(?:[Ee]nter(?: to)? (?:confirm|select|continue)[^\n]*)?[Ee]sc(?: to)? cancel[ \t│|]*$|\(y\/n\)|^[\s┃│|△⚠]*Permission required\s*$|No, reject \(type to add feedback\)|^\s*[│|]?\s*(Do you want to|Would you like to|Allow [^\n]*\?)/m;
const PROMPT=/^[\s│|]*[❯›>](?:\s|$)/;
const squash=s=>s.replace(/[\s│|]+/g,'');
// 正在等人回答嗎。輸入框（上下各一條橫線，中間以 ❯ 或 › 開頭）還在，就只看框的下面：
// 框裡是草稿、框上面是講過的話，都可能剛好寫「1. 」或「(y/n)」，不能當成選單。選單會蓋掉輸入框。
// text 是剛貼進去的那句：認不出框線的版面，先拿掉畫面上跟它完全一樣的那幾行再判斷。
export function waitingNow(screen,text='') {
  const lines=screen.trimEnd().split('\n');
  const box=inputBox(screen);
  if (box) return WAIT_RE.test(box.below);
  let tail=lines.slice(-16);
  const mine=squash(text), at=mine ? tail.findLastIndex(l=>PROMPT.test(l)) : -1;
  if (at>=0) {
    let got='', end=at;
    while (end<tail.length && got.length<mine.length) {
      got+=squash(end===at ? tail[end].replace(PROMPT,'') : tail[end]); end++;
    }
    // 後面還接著「2. 」＝這是選單的第一項剛好跟那句一樣，照樣當選單。
    if (got===mine && !/^[\s│|]*\d+\.\s/.test(tail.slice(end).find(l=>l.trim()) || '')) tail=[...tail.slice(0,at),...tail.slice(end)];
  }
  return WAIT_RE.test(tail.join('\n'));
}
const lastLines=s=>s.trimEnd().split('\n').slice(-16).join('\n');
// 只看終端機目前的輸入區，不能把歷史畫面的提示當成現況。
export function inputBlock(screen) {
  const end = screen.trimEnd().split('\n').slice(-10).join('\n');
  if (!end.trim()) return '暫時讀不到終端機，文字已保留';
  if (/^[─━ ]+History \d+\/\d+[─━ ]+$/m.test(end)) return '終端機正在翻歷史訊息，請到 CLI 確認輸入框，避免送出舊文字';
  return '';
}

// 剛貼的那句是不是還原封不動留在輸入框裡
const same=(a,b)=>a.replace(/\s+/g,'')===b.replace(/\s+/g,'');
function stillThere(screen,text) {
  const box=inputBox(screen);
  if (box) return same(box.text,text);
  const line=screen.trimEnd().split('\n').slice(-8).findLast(l=>/^[❯›]\s/.test(l)); // 「>」分不出是輸入框還是剛講過的話，不看
  return !!line && same(line.slice(1),text);
}

export const sendingChat = new Set(); // 正在貼字的對話，同一個對話一次只貼一句
export async function submitChat(text, {read, put, enter, sleep, waiting}) {
  // 尚未貼字，主機忙碌或讀取逾時仍可安全排隊。貼字後維持保守處理。
  let before;
  try { before = await read(); } catch { return {blocked:'等待對話恢復'}; }
  const problem = inputBlock(before);
  if (problem || waiting(before)) return {blocked:problem || '終端機正在等你回答，文字已保留'};
  try { await put(); } catch (e) {
    if (e?.beforePaste) return {blocked:'等待對話恢復'};
    return {uncertain:true};
  }
  // 貼入之後失去連線，不能自動重貼或在新選單上補 Enter。
  try {
    await sleep(350);
    let screen='';
    try { screen=await read(); }
    catch {
      // 已貼好、尚未送出。只允許在原輸入列仍完整顯示同一句時補按一次。
      for (const pause of [800,1800,4000,8000,12000]) {
        await sleep(pause);
        try { screen=await read(); break; } catch {}
      }
      if (!stillThere(screen,text) || text.startsWith('/') ||
          (!inputBox(screen) && /(?:confirm|select|allow|permission|cancel|trust|yes\s*\/\s*no)/i.test(lastLines(screen).replace(text,'')))) return {uncertain:true};
    }
    if (inputBlock(screen) || waiting(screen,text)) return {uncertain:true};
    await enter();
    for (const pause of [250,500,1000]) {
      await sleep(pause);
      const end=await read();
      if (inputBlock(end)) return {uncertain:true};
      if (!stillThere(end,text) || /esc to interrupt/i.test(lastLines(end))) return {ok:true};
    }
    return {uncertain:true};
  } catch { return {uncertain:true}; }
}
