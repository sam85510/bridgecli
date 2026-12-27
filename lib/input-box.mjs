// 看懂終端機最下面那個輸入框：裡面有沒有別人打的字、是不是正好整句我們剛貼的字。只讀畫面字串，不碰終端機，也不依賴別的檔。
//   bare(screen)            拿掉顏色碼
//   inputBox(screen)        { framed 有沒有框線, glyph 提示符號, lines 框裡打的字, … } 或 null（認不出來）
//   hasDraft(screen)        貼之前：框裡有人打的字
//   compareBox(box, text)   貼之後：'mine' 整句是我們的｜'wait' 還沒出現完｜'other' 混了別的字｜'' 看不出來
// screen 要帶顏色（tmux capture-pane -p -e -J）：CLI 自己的提示和建議句是灰字，沒有顏色就分不出來。
// 下面的空行也要留著、不能先 trim：框是不是高到要捲動，看的是它佔整個畫面多少。
// 樣子照真的 Claude Code 2.1.354、Codex 0.179 畫面（tests/real-boxes.json）；Gemini（agy）1.6.4；沒有框線的舊版照假畫面。
const SGR = /\x1b\[([0-9;:]*)m/g, NOISE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x0e\x0f\r]/g;
export const bare = s => String(s || '').replace(NOISE, '').replace(SGR, '');

// 中間的灰色＝提示。256 色的 236–248、紅綠藍三個數字一樣的灰都算；太黑太白的是一般文字
function gray(codes, i) {
  if (codes[i + 1] === '5') return +codes[i + 2] === 8 || (+codes[i + 2] >= 236 && +codes[i + 2] <= 248);
  const [r, g, b] = codes.slice(i + 2, i + 5).map(Number);
  return r >= 70 && r <= 190 && Math.max(r, g, b) - Math.min(r, g, b) <= 8;
}
// inks：每一段有字的地方是什麼顏色（預設色是空字串），認 Gemini 的提示用
// 每行拆成 text（全部）、typed（不是灰字的，含游標蓋住的那格）、still（typed 再拿掉游標那格）、ghost（有沒有灰字）。顏色會延續到下一行
function paint(screen) {
  let dim = false, pale = false, cursor = false, ink = '';
  return String(screen || '').replace(NOISE, '').split('\n').map(line => {
    const out = { text: '', typed: '', still: '', ghost: false, inks: [] }; let last = 0;
    const eat = s => {
      out.text += s; if (s.trim()) out.inks.push({ ink, s: s.trim() });
      if (dim || pale) { if (s.trim()) out.ghost = true; return; }
      out.typed += s; if (!cursor) out.still += s;
    };
    for (const m of line.matchAll(SGR)) {
      eat(line.slice(last, m.index)); last = m.index + m[0].length;
      const codes = (m[1] || '0').replaceAll(':', ';').split(';');
      for (let i = 0; i < codes.length; i++) {
        const c = +codes[i];
        if (c === 38 || c === 48 || c === 58) { const n = codes[i + 1] === '5' ? 3 : 5; if (c === 38) { pale = gray(codes, i); ink = codes.slice(i, i + n).join(';'); } i += n - 1; }
        else if (c === 0) { dim = pale = cursor = false; ink = ''; }
        else if (c === 2) dim = true;
        else if (c === 22) dim = false;
        else if (c === 7) cursor = true;
        else if (c === 27) cursor = false;
        else if (c === 90) { pale = true; ink = '90'; }
        else if (c === 39 || (c >= 30 && c <= 37) || (c >= 91 && c <= 97)) { pale = false; ink = c === 39 ? '' : String(c); }
      }
    }
    eat(line.slice(last));
    return out;
  });
}

// 框線、提示符號都在最左邊；打的字每一行前面都會空兩格，所以自己寫的「────」「> 」不會被當成框線、提示符號
const EDGE = /^ ?(?:[╭╰┌└][─━]{8,}|[─━▄▀]{8,})/, GLYPH = /^(?:[│|]\s*)?(?:([❯›>])(?=\s|$)|(?=!(?:\s|$)))/; // 「!」是執行指令的模式，算在打的字裡
const FOOT = /^\s*(?:\? for shortcuts|← for agents|tab to queue|⏎|⏵|\d+% context|Context \d|GPT[- ]|model\b|gemini\b)/i;
const HINTS = ['ask codex to do anything', '? for shortcuts', 'explain this codebase', 'summarize recent commits', 'implement {feature}',
  'find and fix a bug in @filename', 'write tests for @filename', 'improve documentation in @filename',
  'run /review on my current changes', 'use /skills to list available skills'];

// Gemini 空框的提示跟著配色主題換顏色，不一定是灰的；人打的字是預設色，指令會跟提示符號同色。
// 整框只有一種顏色、又跟下面狀態列同色＝'hint'；句子認得也是。有顏色但對不上＝'maybe'，貼之前當沒有。都不是＝''
const MODES = /^(?:Auto|Accept-edits|Best-of-N|Plan) mode: .*(?:\(shift\+tab to cycle\)|\.\.\.)$/;
function geminiHint(part, foot, said) {
  if (MODES.test(said)) return 'hint';
  if (/^[/@!]/.test(said)) return '';
  const all = part.flatMap(r => r.inks), at = all.findIndex(x => /^[│|]?\s*>/.test(x.s)), mark = all[at]?.ink;
  const inks = new Set(all.filter((x, i) => i !== at && !/^[│|]$/.test(x.s)).map(x => x.ink)), [ink] = inks;
  if (inks.size !== 1 || !ink || ink === mark) return '';
  return foot.some(r => r.inks.some(x => x.ink === ink)) ? 'hint' : 'maybe';
}

export function inputBox(screen) {
  const rows = paint(screen), colored = /\x1b\[/.test(String(screen || ''));
  if (rows.length && !rows.at(-1).text.trim()) rows.pop(); // tmux 最後多一個換行
  const high = rows.length;
  while (rows.length && !rows.at(-1).text.trim()) rows.pop();
  const bottom = rows.findLastIndex(r => EDGE.test(r.text)), top = bottom > 0 ? rows.slice(0, bottom).findLastIndex(r => EDGE.test(r.text)) : -1;
  const framed = top >= 0 && GLYPH.test(rows[top + 1].text);
  let from = top + 1, to = bottom;
  if (!framed) {
    from = rows.findLastIndex(r => /^(?:[❯›>]|!)(?:\s|$)/.test(r.text)); to = rows.length;
    if (from < 0) return null;
    // 「❯」「>」也可能是講過的話：下面還有一大段的就不是輸入框
    if (!/^›/.test(rows[from].text) && rows.slice(from + 1).filter(r => r.text.trim()).length > 6) return null;
  }
  const part = rows.slice(from, to), glyph = GLYPH.exec(part[0].text)[1] || '!', sides = /^[│|]/.test(part[0].text);
  const clean = (s, i) => {
    if (sides) s = s.replace(/^\s*[│|]/, '').replace(/[│|]\s*$/, '');
    return i ? s : s.replace(sides ? /^\s*[❯›>](?=\s|$)/ : GLYPH, '');
  };
  // 沒有上下框線的：遇到下框線或狀態列就停；都沒有時停在最後一個空行（以後的分不出來）
  let cut = part.length;
  const stop = r => EDGE.test(r.text) || FOOT.test(r.text);
  if (!framed) {
    const foot = part.findIndex((r, i) => i && stop(r)), gap = part.findLastIndex((r, i) => i && !r.text.trim());
    if (foot > 0) cut = foot; else if (gap > 0) cut = gap;
  }
  const read = n => {
    const some = part.slice(0, n);
    // 建議句的第一個字會被游標蓋住、看起來不是灰的：其他全是灰字，就整段都是建議
    const ghost = some.some(r => r.ghost) && !some.some((r, i) => clean(r.still, i).trim());
    return some.map((r, i) => ghost ? '' : clean(r.typed, i));
  };
  let lines = read(cut);
  const said = lines.join('\n').trim(), hint = x => HINTS.includes(x.trim().toLowerCase()) || /^\s*(?:Type your message\b|Try ")/i.test(x);
  // 舊版提示沒有灰字：整句是固定的提示才算空的
  const gemini = framed && glyph === '>' ? geminiHint(part, rows.slice(bottom + 1), said) : '';
  if (gemini === 'hint' || ((!framed || !colored) && hint(said))) lines = lines.map(() => '');
  // others：沒有框線時，其他可能的結尾（我們自己的字也可能有空行、或剛好像狀態列）。tall＝框高到會捲動（真的 Codex 是畫面的六成；Claude 沒量到，抓一半），可能只看得到最後一段
  const others = framed ? [] : part.map((r, i) => i + 1).filter(n => n !== cut && (n === part.length || !part[n].text.trim() || stop(part[n]))).map(read);
  return { framed, glyph, lines, said, others, maybe: gemini === 'maybe', tall: framed && part.length >= 10 && part.length >= Math.floor(high * (glyph === '›' ? 0.6 : 0.5)) };
}
const typed = box => !!box.lines.join('').trim();
// 沒有框線的，空一行以後可能是狀態列：拿不準就當沒有，照送
export function hasDraft(screen) {
  const box = inputBox(screen); if (!box) return false;
  if (box.framed) return !box.maybe && typed(box);
  const gap = box.lines.findIndex((l, i) => i && !l.trim());
  return !!(gap < 0 ? box.lines : box.lines.slice(0, gap)).join('').trim();
}

// 比字不比空白、折行、表情符號：終端機常把這些畫成別的樣子
const letters = s => s.normalize('NFC').replace(/[\s\p{C}\p{M}\p{Extended_Pictographic}\p{Regional_Indicator}]+/gu, '');
// 貼長文時 CLI 會收成一個記號，太窄時記號自己也會折行，所以拿掉空白再找。後面的數字是行數或字數
const FOLD = /\[(?:Pastedtext#\d+(?:\+(\d+)lines)?|PastedContent(\d+)chars(?:#\d+)?|PastedText:(?:(\d+)lines|(\d+)chars)|\.\.\.Truncatedtext#\d+\+\d+lines\.\.\.)\]/gi;
export function compareBox(box, text) {
  const seen = compare(box, text);
  return seen !== 'mine' && box.others.some(lines => compare({ ...box, lines }, text) === 'mine') ? 'mine' : seen;
}
function compare(box, text) {
  const want = letters(text), all = letters(box.lines.join('\n'));
  if (all === want && (want || typed(box))) return 'mine'; // want 空的＝整句都是表情符號，框裡有東西就算
  if (letters(box.said) === want && want) return 'mine'; // 我們要送的剛好就是那句提示
  if (!typed(box)) return 'wait';
  const folds = [...all.matchAll(FOLD)];
  if (folds.length === 1) {
    const [f] = folds, head = all.slice(0, f.index), tail = all.slice(f.index + f[0].length);
    if (!want.startsWith(head) || !want.endsWith(tail) || head.length + tail.length >= want.length) return 'other';
    const rows = f[1] ?? f[3], chars = f[2] ?? f[4], breaks = text.split('\n').length - 1; // 行數寫的是換行有幾個，有的版本算行數
    if (rows !== undefined && (+rows < breaks || +rows > breaks + 1)) return 'other';
    if (chars !== undefined && Math.abs(+chars - [...text].length) > Math.max(2, text.length - [...text].length)) return 'other';
    return 'mine';
  }
  if (folds.length > 1) return 'other';
  if (box.tall && all.length > 20 && want.endsWith(all)) return 'mine'; // 比框還高，只看得到最後一段
  return want.startsWith(all) ? 'wait' : 'other';
}
