// 送進終端機後的核對：只有對話紀錄裡整句相同的才算收到，沒把握的留著請人看
import test from 'node:test';
import assert from 'node:assert/strict';
import { queueView } from '../lib/chat-outbox.mjs';

const T = 1.8e12, me = (t, at) => ({ r: 'me', t, ts: new Date(at).toISOString() });
const sent = (id, text, at = T, how = 'sent') => ({ id, how, text, started: at, at: at + 500 });
const left = (done, items) => queueView([], done, items, T + 9000).receipts.map(x => x.id);

test('兩句開頭一樣：前一句出現時，後一句還要留著', () => {
  const head = '請幫我檢查這個專案的登入流程，並且把所有錯誤訊息整理成一份清單，另外再確認一下每個按鈕的行為是不是都正確，'.repeat(2);
  const done = [sent('1', head + '用中文', T), sent('2', head + '用英文', T + 10)];
  assert.deepEqual(left(done, [me(head + '用中文', T + 100)]), ['2']);
  assert.deepEqual(left(done, [me(head + '用中文', T + 100), me(head + '用英文', T + 200)]), []);
});
test('同一句送兩次：一筆紀錄只抵一句；送出前的舊紀錄不算', () => {
  const done = [sent('1', '收到', T), sent('2', '收到', T + 10)];
  assert.deepEqual(left(done, [me('收到', T - 60000)]), ['1', '2']);
  const items = [me('收到', T + 100)];
  assert.deepEqual(left(done, items), ['2']);
  assert.deepEqual(left(JSON.parse(JSON.stringify(done)), items), ['2'], '重開後再看，同一筆紀錄不能再抵一次');
});
test('不確定的那句不搶後面同一句的紀錄；自己出現了才解除', () => {
  const done = [sent('1', '再試一次', T, 'uncertain'), sent('2', '再試一次', T + 5000)];
  const v = queueView([], done, [me('再試一次', T + 5100)], T + 9000);
  assert.deepEqual(v.receipts.map(x => [x.id, x.uncertain]), [['1', true]]);
  assert.deepEqual(left(done, [me('再試一次', T + 100), me('再試一次', T + 5100)]), []);
});
test('終端機改掉空白、好幾句併成一則：都認得', () => {
  assert.deepEqual(left([sent('1', '第一行  \n\n\t第二行')], [me('第一行\n第二行', T + 100)]), []);
  assert.deepEqual(left([sent('1', '先做甲'), sent('2', '再做乙', T + 10)], [me('先做甲\n再做乙', T + 100)]), []);
  assert.deepEqual(left([sent('1', '先做')], [me('先做甲', T + 100)]), ['1'], '只有開頭一樣不算');
});
test('只收到後面那句：前面沒對到的留著，改成請人核對，不能跟著一起消失', () => {
  const done = [sent('1', '先送的'), sent('2', '不明的', T + 5, 'uncertain'), sent('3', '後送的', T + 10), sent('4', '最後的', T + 20)];
  const v = queueView([], done, [me('後送的', T + 100)], T + 9000);
  assert.deepEqual(v.receipts.map(x => [x.id, x.uncertain]), [['1', true], ['2', true], ['4', false]]);
  assert.deepEqual(left(done, [me('後送的', T + 100), me('先送的', T + 150)]), ['2', '4'], '晚一點才出現也算收到');
});
test('隔了兩天才打開：不確定的那句還在提醒', () => {
  const v = queueView([], [sent('1', '不明', T, 'uncertain'), sent('2', '送過的', T + 10)], [], T + 2 * 86400e3);
  assert.deepEqual(v.receipts.map(x => x.id), ['1']);
});
test('舊網頁看到的結果是「送出」，不會把字放回輸入框', () => {
  assert.deepEqual(queueView([{ id: 'q', text: '排隊', sending: 1, at: 1 }], [sent('1', '不明', T, 'uncertain')], [], T + 9000),
    { queue: [{ id: 'q', text: '排隊', sending: true }], qdone: [{ id: '1', how: 'sent', uncertain: true }], receipts: [{ id: '1', text: '不明', at: T + 500, uncertain: true }] });
});
