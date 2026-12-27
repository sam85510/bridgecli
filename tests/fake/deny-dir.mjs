// 模擬 macOS 權限：資料夾的屬性看得到、權限檢查也過，真的打開讀內容才被拒絕。
// 用 NODE_OPTIONS=--import 載進測試伺服器，路徑裡有 FAKE_DENY_DIR 那段字的才拒絕。
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const real = fsp.opendir, deny = process.env.FAKE_DENY_DIR;
if (deny) {
  fsp.opendir = async (dir, ...rest) => {
    if (String(dir).includes(deny)) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return real(dir, ...rest);
  };
  syncBuiltinESMExports();
}
