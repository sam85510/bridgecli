// 送字進終端機：先看它是不是在等人回答、輸入框有沒有別人的字，貼完看到整句才按 Enter；結果不明就說不明，不重貼。
import { idle } from './codex-start.mjs';

export const WAIT_RE = /[❯›]\s*1\.\s|^\s*>\s*1\.\s+Yes\b|Run this command\?|Requesting permission for|Esc to cancel|^[ \t│|]*(?:[Ee]nter(?: to)? (?:confirm|select|continue)[^\n]*)?[Ee]sc(?: to)? cancel[ \t│|]*$|\(y\/n\)|^[\s┃│|△⚠]*Permission required\s*$|No, reject \(type to add feedback\)|^\s*[│|]?\s*(Do you want to|Would you like to|Allow [^\n]*\?)/m;
const RULE=/^\s*[─━]{8,}/, PROMPT=/^[\s│|]*[❯›>](?:\s|$)/;
const squash=s=>s.replace(/[\s│|]+/g,'');
// 正在等人回答嗎。輸入框（上下各一條橫線，中間以 ❯ 或 › 開頭）還在，就只看框的下面：
// 框裡是草稿、框上面是講過的話，都可能剛好寫「1. 」或「(y/n)」，不能當成選單。選單會蓋掉輸入框。
// text 是剛貼進去的那句：認不出框線的版面，先拿掉畫面上跟它完全一樣的那幾行再判斷。
export function waitingNow(screen,text='') {
  const lines=screen.trimEnd().split('\n');
  const bottom=lines.findLastIndex(l=>RULE.test(l));
  const top=bottom>0 ? lines.slice(0,bottom).findLastIndex(l=>RULE.test(l)) : -1;
  if (top>=0 && /^[❯›](?:\s|$)/.test(lines[top+1])) return WAIT_RE.test(lines.slice(bottom+1).join('\n'));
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
// ---------- 輸入框裡現在有什麼字 ----------
// 畫面帶顏色（capture-pane -e）：灰字是 CLI 自己的提示或建議句，不算人打的
const SGR = /\x1b\[([0-9;:]*)m/g;
export const bare = s => String(s || '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(SGR, '').replace(/[\x0e\x0f\r]/g, '');
// 每行拆成 solid（人打的，含游標蓋住的那格）和 plain（不含游標那格）、dim（有沒有灰字）。顏色會延續到下一行
function paint(screen) {
  let dim = false, cursor = false;
  return String(screen || '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/[\x0e\x0f\r]/g, '').split('\n').map(line => {
    const out = { text: '', solid: '', plain: '', dim: false }; let last = 0;
    const eat = s => {
      out.text += s;
      if (dim) { if (s.trim()) out.dim = true; return; }
      out.solid += s; if (!cursor) out.plain += s;
    };
    for (const m of line.matchAll(SGR)) {
      eat(line.slice(last, m.index)); last = m.index + m[0].length;
      const codes = (m[1] || '0').split(';');
      for (let i = 0; i < codes.length; i++) {
        if (['38', '48', '58'].includes(codes[i])) { i += codes[i + 1] === '5' ? 2 : 4; continue; } // 後面的數字是顏色
        if (codes[i] === '2') dim = true;
        else if (codes[i] === '7') cursor = true;
        else if (codes[i] === '27') cursor = false;
        else if (codes[i] === '22') dim = false;
        else if (codes[i] === '0' || codes[i] === '') dim = cursor = false;
      }
    }
    eat(line.slice(last));
    return out;
  });
}
const EDGE = /^\s*[╭╰┌└]?[─━▄▀]{8,}/, GLYPH = /^[\s│|]*(?:([❯›>])(?=\s|$)|(?=!(?:\s|$)))/, // 「!」是執行指令的模式，算在打的字裡
  SIDES = /^\s*[│|]|[│|]\s*$/g;
// 畫面最下面那個輸入框。framed＝上下有線，框裡的字都看得到；沒有線的（Codex、部分 Gemini）從最後一個提示符號往下讀，
// 下面會接著狀態列。認不出來回 null，照以前的做法送，不能因為換了版面就每次都卡住。
export function inputBox(screen) {
  const rows = paint(screen);
  while (rows.length && !rows.at(-1).text.trim()) rows.pop();
  const read = (from, to) => {
    const part = rows.slice(from, to), ghost = part.some(r => r.dim) && !part.some((r, i) => (i ? r.plain : r.plain.replace(GLYPH, '')).replace(SIDES, '').trim());
    return part.map((r, i) => ghost ? '' : (i ? r.solid : r.solid.replace(GLYPH, '')).replace(SIDES, ''));
  };
  const bottom = rows.findLastIndex(r => EDGE.test(r.text)), top = bottom > 0 ? rows.slice(0, bottom).findLastIndex(r => EDGE.test(r.text)) : -1;
  if (top >= 0 && GLYPH.test(rows[top + 1].text)) return { framed: true, glyph: GLYPH.exec(rows[top + 1].text)[1] || '!', lines: read(top + 1, bottom) };
  const at = rows.findLastIndex(r => /^(?:\s*[❯›>]|!)(?:\s|$)/.test(r.text));
  if (at < 0) return null;
  const glyph = GLYPH.exec(rows[at].text)[1] || '!';
  // 「❯」「>」也可能是講過的話：下面還有一大段的就不是輸入框
  if (glyph !== '›' && rows.slice(at + 1).filter(r => r.text.trim()).length > 6) return null;
  return { framed: false, glyph, lines: read(at, rows.length) };
}
const hint = s => idle(s) || /^(?:Type your message\b|Try ")/i.test(s.trim());
// 框裡第一行有字（不是提示）＝有人打到一半
const drafted = box => { const s = (box.framed ? box.lines.join('\n') : box.lines[0]).trim(); return !!s && !hint(s); };
// 輸入框裡有還沒送出的字嗎（網頁用來說明排隊的話在等什麼）
export const hasDraft = screen => { const box = inputBox(screen); return !!box && drafted(box); };
// 比字不比空白、折行、表情符號：終端機常把這些畫成別的樣子
const letters = s => s.normalize('NFC').replace(/[\s\p{C}\p{M}\p{Extended_Pictographic}\p{Regional_Indicator}│|]+/gu, '');
const FOLDED = /\[(?:Pasted (?:text|content)|\.\.\.\s?Truncated text)[^\]\n]*\]/gi; // 貼長文時 CLI 會收成這樣
// 框裡是不是整句我們的字：mine 是；wait 還沒看到；other 混了別的字；'' 看不出來
function compare(box, text) {
  const want = letters(text), all = letters(box.lines.join('\n'));
  if (!drafted(box)) return 'wait';
  if (!want) return 'mine'; // 整句都是表情符號，沒有字可以比
  if (all === want) return 'mine';
  const parts = box.lines.join('\n').split(FOLDED);
  if (parts.length > 1 && !text.match(FOLDED)) {
    const head = letters(parts[0]), tail = letters(box.framed ? parts.at(-1) : parts.at(-1).split('\n')[0]);
    return want.startsWith(head) && want.endsWith(tail) ? 'mine' : 'other';
  }
  // 沒有下框線：一行一行湊，剛好在行尾湊滿整句才算；後面是狀態列
  if (!box.framed) {
    let got = '';
    for (const l of box.lines) { got += letters(l); if (got.length >= want.length) break; }
    if (got === want) return 'mine';
    if (want.startsWith(got)) return 'wait';
    return got.includes(want) || all.includes(want) || want.length < 400 ? 'other' : '';
  }
  if (all.includes(want)) return 'other';
  if (all.length >= 200 && want.includes(all)) return 'mine'; // 比框還高的長文，只看得到一段
  return want.startsWith(all) ? 'wait' : 'other';
}

export const sendingChat = new Set(); // 正在貼字的對話，同一個對話一次只貼一句
export async function submitChat(text, {read, put, enter, sleep, waiting}) {
  // 尚未貼字，主機忙碌或讀取逾時仍可安全排隊。貼字後維持保守處理。
  let before;
  try { before = await read(); } catch { return {blocked:'等待對話恢復'}; }
  const problem = inputBlock(bare(before));
  if (problem || waiting(bare(before))) return {blocked:problem || '終端機正在等你回答，文字已保留'};
  if (hasDraft(before)) return {blocked:'輸入框裡有還沒送出的字', draft:true};
  try { await put(); } catch (e) {
    if (e?.beforePaste) return {blocked:'等待對話恢復'};
    return {uncertain:true};
  }
  // 貼入之後失去連線，不能自動重貼或在新選單上補 Enter。
  try {
    await sleep(350);
    let raw;
    try { raw=await read(); }
    catch {
      // 已貼好、尚未送出。只允許在原輸入列仍完整顯示同一句時補按一次。
      for (const pause of [800,1800,4000,8000,12000]) {
        await sleep(pause);
        try { raw=await read(); break; } catch {}
      }
      const screen=bare(raw), draft=screen.trimEnd().split('\n').slice(-6).findLast(l=>/^[❯›]\s/.test(l));
      if (!draft || draft.slice(1).trim()!==text.trim() || /\n/.test(text) || text.startsWith('/') ||
          /(?:confirm|select|allow|permission|cancel|trust|yes\s*\/\s*no)/i.test(lastLines(screen))) return {uncertain:true};
    }
    // 電腦忙時字會晚一點才出現：沒看到整句就再等等，混了別的字或一直沒出現就不按 Enter
    let odd=0;
    for (const pause of [500,1000,2000,3000,0]) {
      if (inputBlock(bare(raw)) || waiting(bare(raw),text)) return {uncertain:true};
      const box=inputBox(raw), seen=box ? compare(box,text) : '';
      if (seen==='mine' || !seen) break;
      // 看到別的字要連兩次才算：可能剛好拍到畫面重畫到一半
      odd=seen==='other' ? odd+1 : 0;
      if (odd>1 || !pause) return {uncertain:true};
      await sleep(pause);
      raw=await read();
    }
    await enter();
    for (const pause of [250,500,1000]) {
      await sleep(pause);
      const end=await read(), screen=bare(end);
      if (inputBlock(screen)) return {uncertain:true};
      const box=inputBox(end); // 「>」分不出是輸入框還是剛講過的話，不看
      if (!box || box.glyph==='>' || !drafted(box) || compare(box,text)!=='mine' || /esc to interrupt/i.test(lastLines(screen))) return {ok:true};
    }
    return {uncertain:true};
  } catch { return {uncertain:true}; }
}
