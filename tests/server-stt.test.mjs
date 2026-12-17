// 檢查 3：/api/stt 語音轉字（用假 worker，不載真模型）
// - 送一段檔拿到 worker 給的字、暫存錄音檔用完刪掉
// - worker 還沒 ready 時送來的要求，等它 ready 後照樣回（不會掛死）
// - worker 開不起來（一開就掛）要回錯誤，不能讓整個伺服器倒
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, sleep, waitFor } from './lib/instance.mjs';

let I;
const ALL = [];
const mode = m => fs.writeFileSync(I.files.sttCtrl, m);
const sttLog = () => { try { return fs.readFileSync(I.files.sttLog, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
const audio = n => Buffer.alloc(n, 7);
const stt = (buf, o = {}) => I.req('POST', '/api/stt', { body: buf, headers: { 'content-type': 'audio/webm' }, ...o });
// 等 worker 閒置被關（測試設定 idleMinutes=0.03 ≈ 1.8 秒）
const waitWorkerGone = () => waitFor(() => { const spawns = sttLog().filter(x => x.ev === 'spawn'); const pid = spawns.at(-1)?.pid; if (!pid) return true; try { process.kill(pid, 0); return false; } catch { return true; } }, { timeout: 8000, what: '假 worker 閒置關掉' });

before(async () => {
  // ready 計時從 spawn 開始，假 worker 的 1.5 秒則從 Node 載入後才開始。
  I = await startInstance({ noTmux: true, sttReadySeconds: 5 }); ALL.push(I);
});
after(async () => {
  for (const x of ALL) await x.stop();
});

test('caps 顯示有語音', async () => { assert.equal((await I.get('/api/caps')).json.stt, true); });

test('送一段錄音 → 拿到假 worker 的字；worker 收到的檔跟送的一樣；暫存檔用完刪掉', async () => {
  mode('normal');
  const r = await stt(audio(4321));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.text, '假字4321');
  const job = sttLog().filter(x => x.ev === 'job').at(-1);
  assert.equal(job.size, 4321);
  assert.ok(job.path.startsWith(path.join(I.dirs.data, 'stt') + '/'), '暫存放在 dataDir/stt：' + job.path);
  await waitFor(() => !fs.existsSync(job.path), { timeout: 3000, what: '暫存錄音檔刪掉' });
  await waitWorkerGone();
});

test('worker 晚 1.5 秒才 ready：同時送 3 段，3 段都拿到字、順序各自對（不會掛死）', async () => {
  mode('delay:1500');
  const offset = sttLog().length;
  const sizes = [1111, 2222, 3333];
  const rs = await Promise.all(sizes.map(async n => {
    const start = performance.now();
    const r = await stt(audio(n), { timeout: 10000 });
    return { ...r, elapsed: performance.now() - start };
  }));
  for (const [i, r] of rs.entries()) {
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.text, '假字' + sizes[i]);
    assert.ok(r.elapsed >= 1400, sizes[i] + ' 應等 worker ready，實際 ' + r.elapsed + 'ms');
  }
  const events = sttLog().slice(offset);
  assert.deepEqual(events.filter(x => x.ev === 'spawn').map(x => x.mode), ['delay:1500'], '只開一支延遲 worker');
  assert.deepEqual(events.filter(x => x.ev === 'job').map(x => x.size).sort((a, b) => a - b), sizes);
  await waitWorkerGone();
});

test('worker 一開就掛 → 回錯誤（不掛死），之後恢復正常還能用', async () => {
  mode('crash');
  const r = await stt(audio(2000), { timeout: 5000 });
  assert.notEqual(r.status, 200);
  assert.ok(I.alive(), '伺服器要還活著');
  mode('normal');
  const r2 = await stt(audio(2500), { timeout: 5000 });
  assert.equal(r2.json?.text, '假字2500');
  await waitWorkerGone();
});

test('預熱（/api/stt/warm）時 worker 一開就掛 → 伺服器不能跟著倒', async () => {
  mode('crash');
  const w = await I.post('/api/stt/warm', {});
  assert.equal(w.status, 200);
  await sleep(800);
  const alive = I.alive();
  let caps = null;
  try { caps = (await I.get('/api/caps', { timeout: 3000 })).status; } catch (e) { caps = e.message; }
  assert.ok(alive && caps === 200, `伺服器倒了（caps=${caps}）。伺服器輸出最後幾行：\n${I.log().split('\n').slice(-8).join('\n')}`);
});

test('worker 一直不 ready（模型卡住）時，/api/stt 要有上限、不能一直等（測試設 readySeconds:2）', async () => {
  // 卡住案例獨立使用原本 2 秒上限，不受成功案例或預熱崩潰的影響。
  I = await startInstance({ noTmux: true }); ALL.push(I);
  mode('never');
  const t0 = Date.now();
  let status;
  try { status = (await stt(audio(2000), { timeout: 4000 })).status; } catch (e) { status = 'no-answer'; }
  // 假 worker 6 秒後自己結束，伺服器才會回錯誤；真 worker 若卡住不結束，就會一直不回
  assert.notEqual(status, 200, '沒 ready 不應辨識成功');
  assert.notEqual(status, 'no-answer', `4 秒內沒有回應（${Date.now() - t0}ms）`);
});
