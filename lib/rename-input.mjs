// 代打 /rename：只在輸入框是空的時候打，看到字完整進框才按 Enter；沒送出去就只補按 Enter，不再貼一次。
// 不這樣做的話，那一下 Enter 沒被收到時字會留在框裡，下次又接著貼，送出去就變成「名字/rename 名字」。
import { WAIT_RE, inputBlock } from './chat-input.mjs';
import { bare, inputBox } from './input-box.mjs';

const squash = s => String(s || '').replace(/\s+/g, '');

// left：這個視窗上次貼進去、還沒送出的那句（Map，key＝視窗）。
// 回傳 ok 送出了／draft 框裡有別的字，沒動／blocked 現在不能打，沒動／left 貼了但還沒送出，下次只補按 Enter
export async function typeRename(title, { read, put, enter, sleep, left, id }) {
  const text = '/rename ' + String(title).replace(/[\r\n]+/g, ' ').trim(), want = squash(text);
  // 輸入框還在就只看框的下面有沒有選單；框上面是講過的話，可能剛好寫到「Esc to cancel」
  const look = async () => {
    const s = await read(), b = inputBox(s);
    return { box: b && b.text, stop: !b || b.glyph === '›' || !!inputBlock(bare(s)) || WAIT_RE.test(b.below) };
  };
  // 框裡只有我們自己貼的字才算：剛好一句，或同一句接了好幾次。後者送出後名字會不對，下一輪會自己再改一次
  const ours = (box, one) => !!one && !!box && squash(box).split(one).every(x => !x);
  const now = await look();
  if (now.stop) return 'blocked';
  let mine = want;
  if (now.box) {
    const before = left.get(id);
    if (!ours(now.box, want)) { if (!ours(now.box, before)) return 'draft'; mine = before; }
  } else {
    left.delete(id);
    try { await put(text); } catch (e) { if (!e?.beforePaste) left.set(id, want); throw e; }
    left.set(id, want);
  }
  // 電腦忙時字會晚一點才出現；每次按 Enter 前都重看一次，框裡多了別的字就不按
  let pressed = 0;
  for (const wait of [350, 500, 1000, 2000, 3000]) {
    await sleep(wait);
    const { box, stop } = await look();
    if (stop) return 'left';
    if (!box) { if (pressed) { left.delete(id); return 'ok'; } continue; }
    if (!ours(box, mine)) { if (pressed && !squash(box).includes(mine)) { left.delete(id); return 'ok'; } return 'left'; }
    await enter(); pressed++;
  }
  await sleep(500);
  const end = await look();
  if (pressed && !end.stop && !squash(end.box).includes(mine)) { left.delete(id); return 'ok'; }
  return 'left';
}
