// 送進終端機不等於對話收到了。原文先留著，等對話紀錄真的出現這句才算完成；換裝置、重新整理都看得到。
// 終端機會改掉行尾空白、tab、折行，所以比字不比空白。一定要整句相同：兩句開頭一樣時，不能拿前一句的紀錄抵掉後一句。
const DAY = 86400e3;
const squash = text => String(text || '').replace(/\s+/g, '');
const lines = text => String(text || '').split('\n').map(squash).filter(Boolean).join('\n');
const timeOf = ts => typeof ts === 'number' ? ts * (ts < 1e12 ? 1000 : 1) : Date.parse(ts);
// 幾句排在一起時，CLI 可能併成一則讀進去：整行整行都在裡面也算
const holds = (whole, part) => ('\n' + whole + '\n').includes('\n' + part + '\n');

// rows：還在排隊的；done：排隊結果（核對到的會在這裡拿掉原文）；items：對話紀錄
export function queueView(rows, done, items, now = Date.now()) {
  const mine = items.filter(x => x.r === 'me' && x.ts).map(x => ({ text: squash(x.t), lines: lines(x.t), time: timeOf(x.ts) }));
  for (const m of done) if (m.confirmed) { const i = mine.findIndex(x => x.time === m.confirmed); if (i >= 0) mine.splice(i, 1); }
  const open = done.filter(m => m.text && now - m.at <= (m.how === 'uncertain' ? 8 : 1) * DAY); // 不確定的留久一點，等人看到
  const settle = (m, time) => { m.confirmed = time; delete m.text; };
  // 確定按過 Enter 的先配，再配不確定的：不然不確定的那句會搶走後面同樣一句話的紀錄
  const sent = open.filter(m => m.how !== 'uncertain');
  for (const m of [...sent, ...open.filter(m => m.how === 'uncertain')]) {
    const i = mine.findIndex(x => x.time >= m.started - 500 && x.text === squash(m.text));
    if (i >= 0) { settle(m, mine[i].time); mine.splice(i, 1); }
  }
  for (const m of sent) if (m.text) {
    const x = mine.find(x => x.time >= m.started - 500 && holds(x.lines, lines(m.text)));
    if (x) { m.settled = true; delete m.text; }
  }
  // 照順序送的，後面那句已經出現，前面確定送出的就不用再等
  const last = Math.max(0, ...done.filter(m => m.confirmed && m.how !== 'uncertain').map(m => m.started || 0));
  for (const m of sent) if (m.text && m.started < last) { m.settled = true; delete m.text; }
  return {
    queue: rows.map(({ id, text, sending }) => ({ id, text, ...(sending ? { sending: true } : {}) })),
    // 舊網頁不認得「不確定」，會把字放回輸入框害人重送，所以照送出回、另加記號
    qdone: done.map(({ id, how }) => how === 'uncertain' ? { id, how: 'sent', uncertain: true } : { id, how }),
    receipts: open.filter(m => m.text).map(m => ({ id: m.id, text: m.text, at: m.at, uncertain: m.how === 'uncertain' })),
  };
}
