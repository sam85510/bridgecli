// 工作資料夾讀不到、進不去時：不開對話、講清楚原因，絕不換到別的資料夾開工。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkLaunchDirectory, inLaunchDirectory } from '../lib/launch-directory.mjs';

const fail = code => Object.assign(new Error(code), { code });

test('讀得到的空資料夾可以開', async () => { await checkLaunchDirectory(os.tmpdir()); });
test('被系統拒絕、不存在、別的錯誤，各有自己的說明，並帶上資料夾名稱', async () => {
  for (const [code, why] of [['EPERM', /不讓 BridgeCLI 讀/], ['EACCES', /不讓 BridgeCLI 讀/], ['ENOENT', /不在了/], ['EIO', /EIO/]])
    await assert.rejects(checkLaunchDirectory('/mock/work', { open: async () => { throw fail(code); } }),
      e => e.code === code && why.test(e.message) && e.message.includes('/mock/work'));
});
test('打得開、讀內容才被拒絕：照樣擋，並把資料夾關好', async () => {
  let closed = false;
  await assert.rejects(checkLaunchDirectory('/mock', { open: async () => ({ read: async () => { throw fail('EPERM'); }, close: async () => { closed = true; } }) }), /不讓/);
  assert.ok(closed);
});
test('一直沒回應就放棄，不會無限等', async () => {
  await assert.rejects(checkLaunchDirectory('/mock', { open: () => new Promise(() => {}), timeout: 20 }), e => e.code === 'ETIMEDOUT');
});
test('啟動時切不過去就結束，指令一個字都不跑', () => {
  const [cmd, ...args] = inLaunchDirectory(path.join(os.tmpdir(), 'bridgecli-not-present'), ['/bin/echo', 'bad']);
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  assert.equal(r.status, 72); assert.equal(r.stdout, '');
});
test('切到要的資料夾，引號、空格、錢字號原樣傳進去', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), '-bridgecli ws ')));
  try {
    const text = "空格 ' & $HOME \"x\"";
    const [cmd, ...args] = inLaunchDirectory(dir, [process.execPath, '-p', 'process.cwd()+"|"+process.argv[1]', text]);
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), dir + '|' + text);
  } finally { fs.rmdirSync(dir); }
});
