// 建議下一句：Claude 回完話，輸入框裡的灰字建議句（prompt suggestion）→ /api/msgs 帶 suggest，網頁做成按鈕
// 直接拿 server.mjs 裡那段偵測函式，餵假畫面（帶顏色碼，跟 tmux capture-pane -e 抓到的一樣）。
// 假畫面照實測 Claude Code 2.1.347 抓到的樣子寫：建議＝「❯ 」＋ ESC[2m 字 ESC[0m；自己打的字沒有 ESC[2m。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BRIDGE } from './lib/instance.mjs';

const SRC = fs.readFileSync(path.join(BRIDGE, 'lib/core/terminal.mjs'), 'utf8');
const seg = SRC.slice(SRC.indexOf('const SUGGEST_SGR'), SRC.indexOf('async function skipCodexUpdate'));
const promptSuggestion = new Function(seg + '\nreturn promptSuggestion;')();

const E = '\x1b[', NB = ' ';
const border = (title = '') => E + '38;5;245m' + '─'.repeat(100 - title.length) + (title ? E + '39m ' + E + '38;5;245m' + title + E + '39m ' + E + '38;5;245m─' : '');
const foot = E + '39m  ' + E + '38;5;131m⏵⏵ bypass permissions on' + E + '38;5;241m (shift+tab to cycle)' + E + '39m';
const screen = (inputLines, above = ['⏺ 好，add.py 改好了。', '', '✻ Crunched for 3s · done 12:50 AM', '']) =>
  [...above, border('hello.py'), ...inputLines, border(), foot, '', ''].join('\n');
const dim = s => E + '2m' + s + E + '0m';

test('抓得到：實測的建議句「現在寫測試」', () => {
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB + dim('現在寫測試')])), '現在寫測試');
});
test('抓得到：英文、一個字一段灰字（中間有空白）也接得起來', () => {
  const words = 'run the tests now'.split(' ').map(dim).join(' ');
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB + words])), 'run the tests now');
});
test('抓得到：太長折成兩行，第二行也是灰字 → 接成一句', () => {
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB + dim('把 add.py 改成也支援三個數字相加，'), '  ' + dim('再補上測試')])), '把 add.py 改成也支援三個數字相加， 再補上測試');
});
test('抓得到：tmux 自己折行（第二行開頭不會再寫一次灰字碼）→ 接成一句、中間不多空白', () => {
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB + E + '2m很長的建議句很長的', '建議句' + E + '0m'])), '很長的建議句很長的建議句');
});
test('不該認：使用者自己在終端機打了字（沒有灰字碼）', () => {
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB + '我自己打的字' + ' '.repeat(40)])), '');
});
test('不該認：自己打的字後面跟著灰字（自動補完）也不算', () => {
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB + '幫我' + dim('寫測試')])), '');
});
test('不該認：剛開對話的固定示範字 Try "…"', () => {
  const words = 'Try "create a util logging.py that…"'.split(' ').map(dim).join(' ');
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB + words])), '');
});
test('不該認：空的輸入框、在跑時灰色的 ❯', () => {
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB])), '');
  assert.equal(promptSuggestion(screen([E + '38;5;241m❯' + NB + E + '39m'])), '');
});
test('不該認：對話內容裡引用了一行灰字的「❯ 」，但不是最下面的輸入框', () => {
  const quoted = ['⏺ 終端機長這樣：', '  ' + E + '39m❯' + NB + dim('現在寫測試'), '', '這段只是說明。'];
  // 輸入框是空的；上面那行是對話內容（上一行不是框線）
  assert.equal(promptSuggestion(screen([E + '39m❯' + NB], quoted)), '');
  // 沒有輸入框（例如選單、別的畫面）
  assert.equal(promptSuggestion(quoted.join('\n')), '');
});
test('不該認：空畫面、亂碼', () => {
  assert.equal(promptSuggestion(''), '');
  assert.equal(promptSuggestion(undefined), '');
  assert.equal(promptSuggestion('❯'), '');
});

// ---------- 整套：假 claude（fake/claude-suggest.mjs）在測試實例自己的 tmux 裡，看 /api/msgs 帶不帶 suggest ----------
import { before, after } from 'node:test';
import crypto from 'node:crypto';
import { startInstance, prodCaps, waitFor, FAKE } from './lib/instance.mjs';

const SID = crypto.randomUUID();
let I, ctrl, KEYX;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  fs.chmodSync(path.join(FAKE, 'claude-suggest.mjs'), 0o755);
  I = await startInstance({
    config: ({ dirs }) => {
      fs.writeFileSync(path.join(dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 } }));
      return { claude: { chrome: false, defaultAccountId: 'T', accounts: [{ id: 'T', label: '測試帳', command: path.join(FAKE, 'claude-suggest.mjs'), args: [], configDir: dirs.cfg }] } };
    },
    env: ({ dirs }) => ({ FAKE_SUGGEST_CTRL: path.join(dirs.tmp, 'suggest-ctrl.txt') }),
  });
  ctrl = path.join(I.dirs.tmp, 'suggest-ctrl.txt');
  fs.writeFileSync(ctrl, 'suggest:現在寫測試');
  const cwd = I.dirs.ws, proj = path.join(I.dirs.cfg, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date(Date.now() - 60e3).toISOString(), pad = '這是一段很長的對話內容。'.repeat(80);
  fs.writeFileSync(path.join(proj, SID + '.jsonl'), [
    { type: 'user', sessionId: SID, cwd, entrypoint: 'cli', message: { role: 'user', content: '寫一個 add.py：' + pad }, timestamp: ts },
    { type: 'assistant', sessionId: SID, cwd, entrypoint: 'cli', message: { role: 'assistant', content: [{ type: 'text', text: '好，寫好了' + pad }] }, timestamp: ts },
    { type: 'custom-title', customTitle: '建議測試', sessionId: SID },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  const r = await I.post('/api/resume', { key: 'T:' + SID, acct: 'T' });
  assert.equal(r.status, 200, r.text);
  const name = r.json.name;
  const p = await waitFor(async () => { const x = ((await I.get('/api/list')).json?.pending || []).find(p => p.name === name); return x?.state === '好了' && x; }, { timeout: 25000, what: '假 claude 開好' });
  KEYX = p.key;
});
after(async () => {
  await I?.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});
const msgs = async () => (await I.get('/api/msgs?key=' + encodeURIComponent(KEYX))).json;

test('整套：輸入框有灰字建議 → /api/msgs 帶 suggest 全文', async () => {
  const m = await waitFor(async () => { const x = await msgs(); return x.suggest && x; }, { timeout: 8000, what: '帶出 suggest' });
  assert.equal(m.suggest, '現在寫測試');
  assert.equal(m.status, 'idle');
});
test('整套：使用者自己打了字、在跑、空的 → suggest 是空字串', async () => {
  for (const mode of ['typed:我自己打的字', 'busy', '']) {
    fs.writeFileSync(ctrl, mode);
    await waitFor(async () => { const x = await msgs(); return x.suggest === '' && (mode !== 'busy' || x.status === 'busy'); }, { timeout: 8000, what: '模式 ' + (mode || '空') + ' 不帶 suggest' });
  }
  fs.writeFileSync(ctrl, 'suggest:' + '很長的建議句'.repeat(20));
  const m = await waitFor(async () => { const x = await msgs(); return x.suggest && x; }, { timeout: 8000, what: '長句帶出全文' });
  assert.ok(m.suggest.startsWith('很長的建議句很長的建議句'), m.suggest);
});
