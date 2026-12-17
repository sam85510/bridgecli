import { stat, readFile } from 'node:fs/promises';
import { gzip, brotliCompress, constants } from 'node:zlib';
import { promisify } from 'node:util';
const encode = { gzip:promisify(gzip), br:promisify(brotliCompress) };
function negotiate(header) {
  const quality = new Map();
  for (const token of String(header || '').toLowerCase().split(',')) {
    const m = /^\s*(br|gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(token);
    if (m) quality.set(m[1], Number(m[2] ?? 1));
  }
  const score = key => quality.get(key) ?? quality.get('*') ?? 0;
  const best = score('br') >= score('gzip') ? 'br' : 'gzip';
  const plain = quality.get('identity') ?? (quality.get('*')===0 ? 0 : 0.0001);
  return score(best) && score(best) >= plain ? best : plain ? 'identity' : null;
}
// Only the allowlisted public shell and dictionaries. No cookies or API responses.
export function assetServer() {
  const cache = new Map();
  return async function serve(req, res, file, type, transform, policy='no-cache') {
    const coding = negotiate(req.headers['accept-encoding']);
    const headers = {'content-type':type,'cache-control':policy,vary:'Accept-Encoding'};
    if (!coding) { res.writeHead(406,headers); return res.end(); }
    const s = await stat(file,{bigint:true});
    const key = [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
    let item = cache.get(file);
    if (item?.key !== key) {
      const raw = readFile(file).then(b => transform ? Buffer.from(transform(b.toString('utf8'))) : b);
      item = {key, identity:raw};
      cache.set(file,item);
    }
    try {
      item[coding] ??= item.identity.then(b => coding==='br'
        ? encode.br(b,{params:{[constants.BROTLI_PARAM_QUALITY]:5}})
        : encode.gzip(b,{level:5}));
      const payload = await item[coding];
      if (coding !== 'identity') headers['content-encoding']=coding;
      headers['content-length']=payload.length;
      res.writeHead(200,headers);
      res.end(req.method==='HEAD' ? undefined : payload);
    } catch (err) {
      if (cache.get(file)===item) cache.delete(file);
      throw err;
    }
  };
}
