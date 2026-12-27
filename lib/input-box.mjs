// 看懂終端機最下面那個輸入框（上下各一條橫線，中間以 ❯ 或 › 開頭；執行指令的模式以 ! 開頭）。只讀畫面字串，不碰終端機。
// 框線、提示符號都貼在最左邊；打的字每行前面空兩格，所以自己寫的「────」「› 」不會被當成框線、提示符號。
const SGR = /\x1b\[([0-9;:]*)m/g, EDGE = /^[─━]/, GLYPH = /^[❯›!](?:\s|$)/;
export const bare = s => String(s || '').replace(/\r/g, '').replace(SGR, '');

// 中間的灰色＝CLI 自己的提示。256 色的 236–248、紅綠藍三個數字一樣的灰都算；太黑太白的是一般文字
function gray(codes, i) {
  if (codes[i + 1] === '5') return +codes[i + 2] === 8 || (+codes[i + 2] >= 236 && +codes[i + 2] <= 248);
  const [r, g, b] = codes.slice(i + 2, i + 5).map(Number);
  return r >= 70 && r <= 190 && Math.max(r, g, b) - Math.min(r, g, b) <= 8;
}
// 每行拆成 typed（不是灰字的，含游標蓋住的那格）、still（typed 再拿掉游標那格）、ghost（有沒有灰字）。顏色會延續到下一行
function paint(lines) {
  let dim = false, pale = false, cursor = false;
  return lines.map(line => {
    const out = { typed: '', still: '', ghost: false }; let last = 0;
    const eat = s => {
      if (dim || pale) { if (s.trim()) out.ghost = true; return; }
      out.typed += s; if (!cursor) out.still += s;
    };
    for (const m of line.matchAll(SGR)) {
      eat(line.slice(last, m.index)); last = m.index + m[0].length;
      const codes = (m[1] || '0').replaceAll(':', ';').split(';');
      for (let i = 0; i < codes.length; i++) {
        const c = +codes[i];
        if (c === 38 || c === 48 || c === 58) { if (c === 38) pale = gray(codes, i); i += codes[i + 1] === '5' ? 2 : 4; }
        else if (c === 0) dim = pale = cursor = false;
        else if (c === 2) dim = true;
        else if (c === 22) dim = false;
        else if (c === 7) cursor = true;
        else if (c === 27) cursor = false;
        else if (c === 90) pale = true;
        else if (c === 39 || (c >= 30 && c <= 37) || (c >= 91 && c <= 97)) pale = false;
      }
    }
    eat(line.slice(last));
    return out;
  });
}

// 回傳 { glyph 提示符號, text 框裡打的字, below 框下面的字 }；認不出輸入框回 null。
// 畫面帶顏色（tmux capture-pane -e）時，灰色的提示和建議句不算打的字；沒帶顏色就分不出來，全部都算。
export function inputBox(screen) {
  const lines = String(screen || '').replace(/\r/g, '').split('\n'), plain = lines.map(bare);
  const bottom = plain.findLastIndex(l => EDGE.test(l)), top = bottom > 0 ? plain.slice(0, bottom).findLastIndex(l => EDGE.test(l)) : -1;
  if (top < 0 || !GLYPH.test(plain[top + 1])) return null;
  const glyph = plain[top + 1][0], clean = (s, i) => i ? s : s.replace(/^[❯›](?=\s|$)/, ''); // 「!」是打的字，留著
  const rows = paint(lines.slice(top + 1, bottom));
  // 建議句的第一個字會被游標蓋住、看起來不是灰的：其他全是灰字，就整段都是建議
  const ghost = rows.some(r => r.ghost) && !rows.some((r, i) => clean(r.still, i).trim());
  return { glyph, text: ghost ? '' : rows.map((r, i) => clean(r.typed, i)).join('\n').trim(), below: plain.slice(bottom + 1).join('\n') };
}
