import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

// 未登入只可讀取指定資源或送出登入表單。
export function publicHandler({
  APP_NAME, DIR, PW, SW, TOKEN, body, escapeHTML, pipeSafe, push, sameSecret, send, serveAsset, sleep
}) {
  return async function servePublic(req, res, u) {
    if (u.pathname === '/manifest.json') {
      const manifest = JSON.parse(await fsp.readFile(path.join(DIR, 'public', 'manifest.json'), 'utf8'));
      res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ...manifest, name: APP_NAME, short_name: APP_NAME }));
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      return await serveAsset(req,res,path.join(DIR,'public','index.html'),'text/html; charset=utf-8',
        html => html.replaceAll('__BRIDGE_APP_NAME__', () => escapeHTML(APP_NAME)), 'no-store');
    }
    const i18n = u.pathname.match(/^\/i18n\/(en|translate)\.js$/);
    if (i18n) return await serveAsset(req,res,path.join(DIR,'public','i18n',i18n[1]+'.js'),'text/javascript; charset=utf-8');
    const ic = u.pathname.match(/^\/icons\/(icon-(?:32|180|192|512)\.png)$/);
    if (ic) { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }); return pipeSafe(fs.createReadStream(path.join(DIR, 'public', 'icons', ic[1])), res); }
    if (u.pathname === '/apple-touch-icon.png' || u.pathname === '/apple-touch-icon-precomposed.png') { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }); return pipeSafe(fs.createReadStream(path.join(DIR, 'public', 'icons', 'icon-180.png')), res); }
    if (u.pathname === '/sw.js' && push) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
      return pipeSafe(fs.createReadStream(SW), res);
    }
    if (u.pathname === '/api/login' && req.method === 'POST') {
      const b = await body(req);
      if (!PW) return send(res, 403, { error: '密碼登入未啟用' });
      const ok = typeof b.pw === 'string' && sameSecret(b.pw, PW);
      if (!ok) { await sleep(800); return send(res, 401, { error: '密碼不對' }); }
      return send(res, 200, { ok: true }, { 'set-cookie': `bt=${TOKEN}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${90 * 86400}` });
    }
    return send(res, 404, { error: 'not found' });
  };
}
