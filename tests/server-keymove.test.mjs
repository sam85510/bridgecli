// 同一個終端機對話換了編號（/clear、換 thread）：置頂、名字跟著搬到新編號
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startInstance, waitFor, FAKE } from './lib/instance.mjs';

test('對話換了編號：置頂跟著搬到新編號，舊編號不留', async () => {
  const I = await startInstance();
  try {
    const a = crypto.randomUUID(), b = crypto.randomUUID(), dir = path.join(I.dirs.cfg, 'sessions');
    I.tmux('new-session', '-d', '-s', 'move', '-x', '120', '-y', '30', '-c', I.dirs.ws, '-e', `FAKE_SESSION_DIR=${dir}`, '-e', `FAKE_SID=${a}`, '-e', 'FAKE_NAME=換編號', process.execPath, path.join(FAKE, 'cli.mjs'));
    const row = async sid => ((await I.get('/api/list')).json?.list || []).find(x => x.key === 'T:' + sid);
    await waitFor(() => row(a), { timeout: 30000, what: '清單出現對話' });
    assert.equal((await I.post('/api/pin', { key: 'T:' + a, on: true })).status, 200);
    const f = path.join(dir, fs.readdirSync(dir).find(n => fs.readFileSync(path.join(dir, n), 'utf8').includes(a)));
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(a, b));
    const x = await waitFor(() => row(b), { timeout: 30000, what: '清單換成新編號' });
    await waitFor(async () => (await row(b))?.pinned, { timeout: 15000, what: '新編號是置頂' });
    assert.equal(await row(a), undefined);
    const pins = JSON.parse(fs.readFileSync(path.join(I.dirs.data, 'pins.json'), 'utf8'));
    assert.deepEqual(pins, { ['T:' + b]: true });
  } finally { await I.stop(); }
});
