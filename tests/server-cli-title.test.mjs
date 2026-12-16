// Codex／Gemini 列的名字要跟著改名走
// 順序：網頁上改的（dataDir/titles.json）> 名字表（cliTitleFiles，key＝對話編號或 pid<程序編號>）> Codex 自己記的（session_index.jsonl 最新的 thread_name）> 第一句話
// 用假 Codex 存檔（不開 Codex、不連 AI），看舊對話清單 /api/old。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, FAKE } from './lib/instance.mjs';

let I, codexHome, renameFile, indexFile;
const ID = {
  idx: '01a27d37-0000-7000-8000-000000000001',   // 只有 Codex 自己記的名字
  map: '01a27d37-0000-7000-8000-000000000002',   // 名字表也有 → 名字表贏
  web: '01a27d37-0000-7000-8000-000000000003',   // 網頁上也改過 → 網頁贏
  none: '01a27d37-0000-7000-8000-000000000004',  // 都沒有 → 第一句話
};
const idx = (id, name, at) => JSON.stringify({ id, thread_name: name, updated_at: at }) + '\n';
const oldRow = async key => ((await I.get('/api/old')).json?.list || []).find(x => x.key === key);

before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  fs.chmodSync(path.join(FAKE, 'codex-update.mjs'), 0o755);
  I = await startInstance({
    config: ({ dirs }) => ({
      codex: { enabled: true, id: 'X', command: path.join(FAKE, 'codex-update.mjs'), home: path.join(dirs.tmp, 'codex-home'), processNames: ['node'] },
      cliTitleFiles: [path.join(dirs.tmp, 'rename.json')],
      history: { accountIds: ['T'], cacheSeconds: 0 },
    }),
  });
  codexHome = path.join(I.dirs.tmp, 'codex-home');
  renameFile = path.join(I.dirs.tmp, 'rename.json');
  indexFile = path.join(codexHome, 'session_index.jsonl');
  const day = path.join(codexHome, 'sessions', '2026', '12', '01');
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'auth.json'), '{}');
  for (const [k, id] of Object.entries(ID)) {
    const L = [
      { timestamp: '2026-12-01T10:00:00.000Z', type: 'session_meta', payload: { id, timestamp: '2026-12-01T10:00:00.000Z', cwd: I.dirs.ws, originator: 'codex-tui' } },
      { timestamp: '2026-12-01T10:00:01.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: '第一句話 ' + k }] } } },
      { timestamp: '2026-12-01T10:00:02.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'text', text: '好' }] } } },
    ];
    fs.writeFileSync(path.join(day, `rollout-2026-12-01T18-00-00-${id}.jsonl`), L.map(x => JSON.stringify(x)).join('\n') + '\n');
  }
  // 照真檔的樣子：同一個對話舊名、新名重複寫，舊名那行可能排在新名後面 → 要看 updated_at，不是看最後一行
  fs.writeFileSync(indexFile,
    idx(ID.idx, 'Codex 自取的舊名', '2026-12-01T10:00:05Z') + idx(ID.idx, '🏠7 改過的名字｜小幫手', '2026-12-01T10:00:09Z') +
    idx(ID.idx, 'Codex 自取的舊名', '2026-12-01T10:00:05Z') +
    idx(ID.map, 'Codex 記的名字', '2026-12-01T10:00:05Z') + idx(ID.web, 'Codex 記的名字', '2026-12-01T10:00:05Z'));
  fs.writeFileSync(renameFile, JSON.stringify({ [ID.map]: '名字表的名字', [ID.web]: '名字表的名字', pid99999: '別的程序' }));
  fs.mkdirSync(I.dirs.data, { recursive: true });
  fs.writeFileSync(path.join(I.dirs.data, 'titles.json'), JSON.stringify({ ['X:' + ID.web]: '網頁上改的名字' }));
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

test('Codex 舊對話列：網頁 > 名字表 > session_index 最新 thread_name > 第一句', async () => {
  assert.equal((await oldRow('X:' + ID.idx))?.title, '🏠7 改過的名字｜小幫手', '要用 updated_at 最新的那筆');
  assert.equal((await oldRow('X:' + ID.map))?.title, '名字表的名字');
  assert.equal((await oldRow('X:' + ID.web))?.title, '網頁上改的名字');
  assert.equal((await oldRow('X:' + ID.none))?.title, '第一句話 none');
});

test('檔案有變才重讀：session_index 往後加一行、名字表改掉，下一次清單就跟著變', async () => {
  fs.appendFileSync(indexFile, idx(ID.none, '後來才取的名字', '2026-12-01T11:00:00Z') + idx(ID.idx, '又改一次', '2026-12-01T11:00:01Z'));
  assert.equal((await oldRow('X:' + ID.none))?.title, '後來才取的名字');
  assert.equal((await oldRow('X:' + ID.idx))?.title, '又改一次');
  // 寫到一半（沒有換行）的那行先不算，寫完才算
  fs.appendFileSync(indexFile, JSON.stringify({ id: ID.none, thread_name: '寫完的名字', updated_at: '2026-12-01T12:00:00Z' }).slice(0, 30));
  assert.equal((await oldRow('X:' + ID.none))?.title, '後來才取的名字');
  fs.appendFileSync(indexFile, JSON.stringify({ id: ID.none, thread_name: '寫完的名字', updated_at: '2026-12-01T12:00:00Z' }).slice(30) + '\n');
  assert.equal((await oldRow('X:' + ID.none))?.title, '寫完的名字');
  // 名字表改掉（拿掉 map 那筆）→ 退回 Codex 記的名字
  fs.writeFileSync(renameFile, JSON.stringify({ [ID.web]: '名字表的名字', pid99999: '別的程序 改' }));
  assert.equal((await oldRow('X:' + ID.map))?.title, 'Codex 記的名字');
  // 名字表壞掉、session_index 不見：不會出錯，退回第一句
  fs.writeFileSync(renameFile, '{壞掉');
  fs.unlinkSync(indexFile);
  const r = await I.get('/api/old');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.list.find(x => x.key === 'X:' + ID.idx)?.title, '第一句話 idx');
  assert.equal(r.json.list.find(x => x.key === 'X:' + ID.web)?.title, '網頁上改的名字');
});
