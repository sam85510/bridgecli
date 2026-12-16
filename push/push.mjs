import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  ECDH,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto';
import {
  chmodSync,
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';

const CURVE = 'prime256v1';
const RECORD_SIZE = 4096;
const SALT_SIZE = 16;
const POINT_SIZE = 65;
const TAG_SIZE = 16;
const HEADER_SIZE = SALT_SIZE + 4 + 1 + POINT_SIZE;
// RFC 8291 §4：整個 HTTP 本文控制在 4096 位元組內。
const MAX_PAYLOAD_SIZE = 4096 - HEADER_SIZE - 1 - TAG_SIZE;

let store;

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

// 先完整寫入同資料夾的暫存檔，再發布或取代正式檔。
function writeJson(file, value, { createOnly = false } = {}) {
  const temporary = file + '.' + randomBytes(8).toString('hex') + '.tmp';
  const fd = openSync(temporary, 'wx', 0o600);
  let moved = false;
  try {
    try {
      writeFileSync(fd, JSON.stringify(value, null, 2) + '\n', { flush: true });
    } finally {
      closeSync(fd);
    }

    if (createOnly) {
      try {
        linkSync(temporary, file);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    } else {
      renameSync(temporary, file);
      moved = true;
    }
  } finally {
    if (!moved) unlinkSync(temporary);
  }
}

function readSubscriptions(file) {
  const entries = readJson(file);
  if (!Array.isArray(entries)) throw new Error('訂閱檔必須是 JSON 陣列');
  return new Map(entries.map((sub) => [sub.endpoint, sub]));
}

export async function initPush(dir) {
  if (typeof dir !== 'string' || dir.length === 0) {
    throw new TypeError('請指定推播資料夾');
  }
  mkdirSync(dir, { recursive: true });
  const directory = realpathSync(dir);
  const keysFile = directory + '/push-keys.json';
  const subscriptionsFile = directory + '/push-subs.json';

  if (readJson(keysFile) === undefined) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: CURVE });
    writeJson(keysFile, privateKey.export({ format: 'jwk' }), { createOnly: true });
  }
  chmodSync(keysFile, 0o600);
  const jwk = readJson(keysFile);
  if (jwk?.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d) {
    throw new Error('VAPID 金鑰檔必須含 P-256 私鑰');
  }
  const signingKey = createPrivateKey({ key: jwk, format: 'jwk' });
  const { x, y } = createPublicKey(signingKey).export({ format: 'jwk' });
  const vapidPublicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(x, 'base64url'),
    Buffer.from(y, 'base64url'),
  ]).toString('base64url');

  if (readJson(subscriptionsFile) === undefined) {
    writeJson(subscriptionsFile, [], { createOnly: true });
  }
  readSubscriptions(subscriptionsFile);
  store = { signingKey, vapidPublicKey, subscriptionsFile };
}

function initializedStore() {
  if (!store) throw new Error('請先呼叫 initPush()');
  return store;
}

export function publicKey() {
  return initializedStore().vapidPublicKey;
}

function decodeKey(value, size, label) {
  if (typeof value !== 'string') throw new TypeError('缺少 ' + label);
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== size || bytes.toString('base64url') !== value) {
    throw new TypeError(label + ' 的 base64url 格式或長度錯誤');
  }
  return bytes;
}

function decodeBrowserPoint(p256dh) {
  const point = decodeKey(p256dh, POINT_SIZE, 'p256dh');
  if (point[0] !== 0x04) throw new TypeError('p256dh 必須是未壓縮的 P-256 公鑰');
  return point;
}

export function addSubscription(sub) {
  const { subscriptionsFile } = initializedStore();
  const entry = typeof sub?.toJSON === 'function' ? sub.toJSON() : sub;
  if (typeof entry?.endpoint !== 'string') throw new TypeError('缺少訂閱網址');
  const endpoint = new URL(entry.endpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash) {
    throw new TypeError('訂閱網址必須是有效的 HTTPS 推播網址');
  }
  const point = decodeBrowserPoint(entry.keys?.p256dh);
  ECDH.convertKey(point, CURVE);
  decodeKey(entry.keys?.auth, 16, 'auth');

  const subscriptions = readSubscriptions(subscriptionsFile);
  subscriptions.set(entry.endpoint, entry);
  writeJson(subscriptionsFile, [...subscriptions.values()]);
}

export function removeSubscription(endpoint) {
  const { subscriptionsFile } = initializedStore();
  const subscriptions = readSubscriptions(subscriptionsFile);
  if (!subscriptions.delete(endpoint)) return false;
  writeJson(subscriptionsFile, [...subscriptions.values()]);
  return true;
}

export function listSubscriptions() {
  return [...readSubscriptions(initializedStore().subscriptionsFile).values()];
}

function checkPayloadSize(payload) {
  if (payload.length > MAX_PAYLOAD_SIZE) {
    throw new RangeError('推播內容最多 ' + MAX_PAYLOAD_SIZE + ' 位元組');
  }
}

// RFC 8291：每則推播使用獨立的臨時 ECDH 金鑰及 salt。
export function encrypt(payloadBuffer, p256dhB64url, authB64url) {
  checkPayloadSize(payloadBuffer);
  const browserPublicKey = decodeBrowserPoint(p256dhB64url);
  const authSecret = decodeKey(authB64url, 16, 'auth');
  const sender = createECDH(CURVE);
  const senderPublicKey = sender.generateKeys();
  const sharedSecret = sender.computeSecret(browserPublicKey);
  const salt = randomBytes(SALT_SIZE);

  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0'),
    browserPublicKey,
    senderPublicKey,
  ]);
  const ikm = hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32);
  const contentKey = hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12);

  // RFC 8188 標頭之後接單筆密文，0x02 標記最後一筆。
  const header = Buffer.alloc(HEADER_SIZE);
  salt.copy(header);
  header.writeUInt32BE(RECORD_SIZE, SALT_SIZE);
  header[SALT_SIZE + 4] = senderPublicKey.length;
  senderPublicKey.copy(header, SALT_SIZE + 5);

  const cipher = createCipheriv('aes-128-gcm', contentKey, nonce, { authTagLength: TAG_SIZE });
  return Buffer.concat([
    header,
    cipher.update(Buffer.concat([payloadBuffer, Buffer.from([0x02])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function vapidAuthorization(endpoint, { signingKey, vapidPublicKey }) {
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    // 蘋果（iPhone）不收 localhost 結尾的聯絡信箱，會回 403 BadJwtToken，通知整個不會到
    sub: process.env.BRIDGE_PUSH_SUBJECT || 'mailto:bridgecli@users.noreply.github.com',
  })).toString('base64url');
  const message = header + '.' + claims;
  // ES256 要求固定長度的 r || s。
  const signature = sign('sha256', Buffer.from(message), {
    key: signingKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return 'vapid t=' + message + '.' + signature + ', k=' + vapidPublicKey;
}

// skip(sub) 回 true 的那筆這次不送（例如測試推播只送按鈴鐺的那一台）。
export async function sendToAll(payloadObject, { skip } = {}) {
  const currentStore = initializedStore();
  const { subscriptionsFile } = currentStore;
  const payload = Buffer.from(JSON.stringify(payloadObject));
  checkPayloadSize(payload);
  const subscriptions = readSubscriptions(subscriptionsFile);

  const results = await Promise.all([...subscriptions.values()].map(async (sub) => {
    const { endpoint, keys } = sub;
    if (skip && skip(sub)) return { endpoint, status: 'skipped' };
    const body = encrypt(payload, keys.p256dh, keys.auth);
    const authorization = vapidAuthorization(endpoint, currentStore);
    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          TTL: '3600',
          Urgency: 'high',
          'Content-Encoding': 'aes128gcm',
          Authorization: authorization,
        },
        body,
      });
    } catch {
      // 連線失敗沒有 HTTP 狀態碼，以 0 表示並保留訂閱。
      return { endpoint, status: 0 };
    }
    await response.body?.cancel().catch(() => {});
    return { endpoint, status: response.status };
  }));

  const expired = results.filter(({ status }) => status === 404 || status === 410);
  if (expired.length > 0) {
    const latest = readSubscriptions(subscriptionsFile);
    const previousSize = latest.size;
    for (const { endpoint } of expired) {
      // 送出後若訂閱已更新，保留新資料。
      if (JSON.stringify(latest.get(endpoint)) === JSON.stringify(subscriptions.get(endpoint))) {
        latest.delete(endpoint);
      }
    }
    if (latest.size < previousSize) writeJson(subscriptionsFile, [...latest.values()]);
  }
  return results;
}
