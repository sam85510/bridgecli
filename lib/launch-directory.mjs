// 先真的打開資料夾讀一次：macOS 可以讓「看屬性」成功、卻拒絕讀內容，只看屬性會以為沒問題。
import { opendir } from 'node:fs/promises';

async function readable(cwd, open) {
  const directory = await open(cwd);
  try { await directory.read(); }
  finally { await directory.close(); }
}

export async function checkLaunchDirectory(cwd, { open = opendir, timeout = 20000 } = {}) {
  let timer;
  const reading = readable(cwd, open);
  reading.catch(() => {}); // 逾時以後才失敗的，不能變成沒人接的錯誤
  try {
    // 系統跳出權限視窗在等人按時，讀取會一直不回
    await Promise.race([reading, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), timeout);
    })]);
  } catch (cause) {
    const error = new Error(
      ['EACCES', 'EPERM'].includes(cause.code) ? `系統不讓 BridgeCLI 讀工作資料夾「${cwd}」，對話沒有開。請到系統設定允許存取，或換一個資料夾`
        : ['ENOENT', 'ENOTDIR'].includes(cause.code) ? `工作資料夾「${cwd}」不在了，對話沒有開`
          : cause.code === 'ETIMEDOUT' ? `工作資料夾「${cwd}」一直讀不到，對話沒有開。電腦上可能有權限視窗在等人按，或外接碟沒回應`
            : `讀不到工作資料夾「${cwd}」（${cause.code || '讀取失敗'}），對話沒有開`, { cause });
    error.code = cause.code;
    throw error;
  } finally { clearTimeout(timer); }
}

// tmux 進不去指定的資料夾時，會自己換到別的地方開。這裡再切一次，切不過去就結束，不讓 CLI 在別的專案開工。
export function inLaunchDirectory(cwd, argv) {
  return ['/bin/sh', '-c', 'cd -- "$1" || exit 72; shift; exec "$@"', 'bridgecli-cwd', cwd, ...argv];
}
