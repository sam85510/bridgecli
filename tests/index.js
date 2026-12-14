// 讓 `node --test tests/` 能直接跑：Node 把資料夾當成一個檔，會來讀這份 index.js。
// 這裡依序載入每份檢查（同一個程序裡一項一項跑）。
// 想平行跑快一點：node --test tests/*.test.mjs（不要只打 node --test，會連 push/test-push.mjs 一起跑）。
'use strict';
(async () => {
  for (const f of ['server-file', 'server-guard', 'server-stt', 'server-stt-engine', 'server-account', 'server-public', 'server-switch', 'server-ticket', 'server-desktop', 'server-queue', 'page']) {
    await import(`./${f}.test.mjs`);
  }
})();
