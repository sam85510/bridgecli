// 檢查：對話延續
// 1. 太長的對話：最近的全文＋更早的摘要（使用者的話全文、AI 每則前段），不超過上限；第一則訊息寫讀哪個檔、差在哪
// 2. 來回換三次（帳一 → 帳二 → 帳一 → 帳二）：每次帶「到目前為止的全部」、data/chains.json 記鏈、
//    清單只留最新那列（前面收進去、標題沿用）、/api/chain 一路往上看得到、第一則交接訊息標記成換家
// 用假 claude（tests/fake/cli.mjs），不連 AI；只開測試實例，不碰正式機 3100
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, prodCaps, waitFor, FAKE } from './lib/instance.mjs';

let I, cfgU;
const LOG = {};
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  I = await startInstance({ config: ({ dirs }) => {
    cfgU = path.join(dirs.tmp, 'cfg-u');
    fs.mkdirSync(path.join(cfgU, 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(cfgU, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(dirs.cfg, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }));
    fs.writeFileSync(path.join(dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 }, mcpServers: { 工具甲: { command: 'x' } } }));
    fs.writeFileSync(path.join(cfgU, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
    fs.writeFileSync(path.join(cfgU, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 }, mcpServers: { 工具乙: { command: 'y' } } }));
    // 每開一次就是新的對話編號（跟真 claude 一樣），每個帳號各記一份收到的字
    const wrap = (id, cfg) => {
      const sh = path.join(dirs.tmp, `cli-${id}.sh`);
      LOG[id] = path.join(dirs.tmp, `cli-${id}.log`);
      fs.writeFileSync(sh, `#!/bin/sh\nFAKE_CLI_LOG='${LOG[id]}' FAKE_SESSION_DIR='${path.join(cfg, 'sessions')}' FAKE_SID=$(/usr/bin/uuidgen | tr 'A-Z' 'a-z') FAKE_NAME='bridge-${id}-1' '${process.execPath}' '${path.join(FAKE, 'cli.mjs')}' "$@"\n`, { mode: 0o755 });
      return sh;
    };
    return {
      claude: { chrome: false, defaultAccountId: 'T', accounts: [
        { id: 'T', label: '測試帳', command: wrap('T', dirs.cfg), args: [], configDir: dirs.cfg },
        { id: 'U', label: '測試帳二', command: wrap('U', cfgU), args: [], configDir: cfgU }] },
      history: { accountIds: ['T', 'U'] },
      switch: { maxChars: 40000 },
    };
  } });
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

const ts = n => new Date(Date.now() - 3600e3 + n * 1000).toISOString();
// 寫一份跟真 claude 一樣格式的對話存檔
function transcript(cfg, sid, pairs) {
  const cwd = I.dirs.ws, proj = path.join(cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const lines = [];
  pairs.forEach(([me, ai], i) => {
    if (me) lines.push({ type: 'user', sessionId: sid, cwd, message: { role: 'user', content: me }, timestamp: ts(i * 2) });
    if (ai) lines.push({ type: 'assistant', sessionId: sid, cwd, message: { id: 'm' + i, role: 'assistant', content: [{ type: 'text', text: ai }] }, timestamp: ts(i * 2 + 1) });
  });
  fs.writeFileSync(path.join(proj, sid + '.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
}
const lines = id => fs.existsSync(LOG[id]) ? fs.readFileSync(LOG[id], 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(x => x.ev === 'line') : [];

test('太長的對話：最近的全文、更早的摘要，不超過上限；第一則訊息寫檔名和差在哪', async () => {
  const sid = crypto.randomUUID();
  const pairs = [];
  for (let i = 1; i <= 40; i++) pairs.push([`使用者第${i}句：請幫我改第${i}段`, `AI第${i}則開頭。` + '這段是很長的回覆內容，'.repeat(140) + `尾巴${i}號`]);
  transcript(I.dirs.cfg, sid, pairs);
  const before = lines('U').length;
  const r = await I.post('/api/switch', { key: `T:${sid}`, to: 'U', note: '接著改第 41 段' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.mode, 'summary', '超過上限要改成摘要');
  assert.equal(r.json.count, 80);
  const tk = fs.readFileSync(r.json.ticket, 'utf8');
  const part = tk.slice(tk.indexOf('## 到目前為止的全部對話'));
  assert.ok(part.length <= 40000 + 400, '對話那段不超過上限（' + part.length + '）');
  assert.match(tk, /尾巴40號/, '最近的 AI 回覆是全文');
  assert.match(tk, /尾巴39號/);
  assert.match(tk, /使用者第1句：請幫我改第1段/, '更早的：使用者的話全文留著');
  assert.match(tk, /AI第1則開頭/, '更早的：AI 回覆留開頭');
  assert.doesNotMatch(tk, /尾巴1號/, '更早的：AI 回覆後面略掉');
  assert.match(tk, /以下是最近的對話全文/);
  assert.match(tk, /只留.*講的話全文、AI 每則前 300 字/);
  assert.match(tk, /權限：改檔不問 → 只規劃不動手/);
  assert.match(tk, /接著改第 41 段/);
  const first = await waitFor(() => lines('U').slice(before).find(l => l.text.includes(r.json.ticket)), { timeout: 15000, what: '帳二收到第一則' });
  assert.match(first.text, /共 80 則，較早的是摘要/);
  assert.match(first.text, /請整份讀完/);
  assert.match(first.text, /權限：改檔不問 → 只規劃不動手；換過去就沒有：工具甲；換過去多了：工具乙/, '權限、工具差異寫進第一則');
  assert.match(first.text, /接著改第 41 段/);
  assert.ok(first.text.length < 1500, '第一則訊息不貼整段對話（' + first.text.length + ' 字）');
});

test('來回換三次：每次帶全部、記鏈、清單只留最新一列、往上看得到', async () => {
  // 第 1 段：帳一開著的對話
  const before = lines('T').length;
  const n = await I.post('/api/new', { acct: 'T', section: 'ws', text: '' });
  assert.equal(n.status, 200, n.text);
  const k1 = await waitFor(async () => (await I.get('/api/list')).json.pending.find(x => x.name === n.json.name && x.key)?.key, { timeout: 15000, what: '第一段開好' });
  const sid1 = k1.split(':')[1];
  transcript(I.dirs.cfg, sid1, [['幫我把銷售頁第三段改短', '第三段改好了，剩結尾。段一記號']]);
  const list0 = (await I.get('/api/list')).json.list;
  const title = list0.find(x => x.key === k1).title;
  assert.equal(title, '幫我把銷售頁第三段改短');

  const keys = [k1], tickets = [];
  const hops = [['U', '在帳二把結尾改好了。段二記號'], ['T', '回到帳一補了價格。段三記號'], ['U', null]];
  for (const [to, reply] of hops) {
    const from = keys.at(-1), cfgTo = to === 'U' ? cfgU : I.dirs.cfg;
    const sw = await I.post('/api/switch', { key: from, to });
    assert.equal(sw.status, 200, sw.text);
    tickets.push(fs.readFileSync(sw.json.ticket, 'utf8'));
    // 新對話開好、清單上出現接在 from 後面的那列
    const row = await waitFor(async () => (await I.get('/api/list')).json.list.find(x => x.prev === from), { timeout: 20000, what: `換到 ${to} 的新對話出現在清單` });
    keys.push(row.key);
    assert.equal(row.title, title, '新的那列標題沿用原標題');
    const pend = (await I.get('/api/list')).json.pending.find(x => x.name === sw.json.name);
    assert.equal(pend?.key, row.key, '開新對話的狀態帶得到新 key（網頁直接進去用）');
    const first = await waitFor(() => lines(to).find(l => l.text.includes(sw.json.ticket)), { timeout: 15000, what: '新那家收到第一則：讀哪個檔' });
    if (reply) transcript(cfgTo, row.key.split(':')[1], [[first.text, reply]]);
  }
  // 每次都帶「到目前為止的全部」
  assert.match(tickets[0], /段一記號/);
  assert.match(tickets[1], /段一記號[\s\S]*段二記號/);
  assert.match(tickets[2], /段一記號[\s\S]*段二記號[\s\S]*段三記號/, '第三次換：三段全帶');
  assert.match(tickets[2], /第 3 段：在 測試帳（.*從 測試帳二 換過來）/);
  assert.match(tickets[2], /先後在 測試帳 → 測試帳二 → 測試帳 → 測試帳二/);
  for (const t of tickets) assert.doesNotMatch(t.slice(t.indexOf('## 到目前為止')), /這個對話是從〈/, '前一次的交接訊息不重複塞進對話紀錄');
  // 鏈記錄
  const ch = JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'chains.json'), 'utf8'));
  assert.equal(ch.links[keys[1]].prev, keys[0]);
  assert.equal(ch.links[keys[2]].prev, keys[1]);
  assert.equal(ch.links[keys[3]].prev, keys[2]);
  assert.deepEqual(ch.pending, {}, '都補記好了，沒有掛著的');
  assert.equal(ch.links[keys[3]].to, '測試帳二');
  // 清單不重複：四段都還開著，只列最新那一列；前面三段在 folded
  const L = (await I.get('/api/list')).json;
  assert.deepEqual(L.list.filter(x => keys.includes(x.key)).map(x => x.key), [keys[3]]);
  assert.deepEqual(L.folded.map(x => x.key).sort(), keys.slice(0, 3).sort());
  assert.ok(L.folded.every(x => x.foldedInto === keys[3]));
  const old = (await I.get('/api/old')).json;
  assert.ok(!old.list.some(x => keys.includes(x.key)), '以前的對話清單也不重複');
  // 往上看：最新那段看得到前面三段，分隔點寫換成誰
  const C = (await I.get('/api/chain?key=' + encodeURIComponent(keys[3]))).json;
  assert.deepEqual(C.segs.map(s => s.key), keys.slice(0, 3));
  assert.deepEqual(C.segs.map(s => s.sw.to), ['測試帳二', '測試帳', '測試帳二']);
  assert.ok(C.segs[0].items.some(m => /段一記號/.test(m.t)));
  assert.equal(C.segs[1].items[0].r, 'sw', '第二段的第一則（交接訊息）標成換家');
  assert.ok(C.segs.every(s => s.alive));
  // 原本那段的訊息不受影響、沒標換家
  const m1 = (await I.get('/api/msgs?key=' + encodeURIComponent(keys[0]))).json;
  assert.ok(!m1.items.some(m => m.sw));
  assert.equal(m1.prev, '');
  const m2 = (await I.get('/api/msgs?key=' + encodeURIComponent(keys[2]))).json;
  assert.equal(m2.prev, keys[1]);
  assert.equal(m2.items[0].sw, 1);
  assert.ok(lines('T').length > before);
  const close = await I.post('/api/close',{key:keys[3]});
  assert.equal(close.status,200,JSON.stringify(close.json));
  assert.deepEqual(close.json.closed,keys);
  const after = (await I.get('/api/list')).json;
  assert.ok(![...after.list,...after.folded].some(x => keys.includes(x.key)));
  assert.ok(L.list.filter(x => !keys.includes(x.key)).every(x => after.list.some(y => y.key === x.key)));
});
