// English UI. Loaded only when the page language is English (Settings → Display → Language).
// The page is written in Traditional Chinese; this file swaps text on screen using the table in en.js.
// Never touched: chat messages, session titles, terminal output, code, and anything you type.
(() => {
  const EN = window.BRIDGE_EN || {};
  const CJK = /[\u3400-\u9fff]/;
  const SKIP = '.bub.me,.bub.ai,.item .t>b,.item .summary:not(.err),#ctitle,#burn .tt,.xterm,#term,pre,code,textarea,script,style,[data-noi18n]';
  const norm = s => s.replace(/\s+/g, ' ').trim();
  const exact = new Map(), pats = [];
  for (const [k, v] of Object.entries(EN)) {
    if (!/\{\d+\}/.test(k)) { exact.set(norm(k), v); continue; }
    const lit = k.replace(/\{\d+\}/g, '');
    if (!CJK.test(lit)) continue;
    const ids = [...k.matchAll(/\{(\d+)\}/g)].map(m => m[1]);
    const re = new RegExp('^' + norm(k).split(/\{\d+\}/).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]*?)') + '$');
    const first = lit.match(/[\u3400-\u9fff]+/g).sort((a, b) => b.length - a.length)[0];
    // Parts that quote a chat (its title or last message) stay as written
    const raw = new Set([...k.matchAll(/〈\{(\d+)\}〉/g)].map(m => m[1])); if (/^(在問你|它在問|新任務|做完了|填入建議)：/.test(k)) ids.forEach(i => raw.add(i));
    pats.push({ re, ids, v, first, raw, n: lit.length });
  }
  pats.sort((a, b) => !!b.raw.size - !!a.raw.size || b.n - a.n);
  const cache = new Map();
  function whole(s, depth) {
    const e = exact.get(s); if (e !== undefined) return e;
    for (const p of pats) {
      if (!s.includes(p.first)) continue;
      const m = p.re.exec(s); if (!m) continue;
      // A list of full messages ("A、B"): translate each one instead of letting this pattern swallow the whole list
      if (!p.raw.size && m.slice(1).some(g => g.includes('、'))) { const a = s.split('、').map(x => whole(x, depth + 1)); if (a.every(x => x !== null)) return a.join(', '); }
      return p.v.replace(/\{(\d+)\}(00M|0K)?/g, (_, i, unit) => {
        const at = p.ids.indexOf(i); if (at < 0) return unit || '';
        const x = m[at + 1];
        if (!unit) return p.raw.has(i) ? x : piece(x, depth + 1);
        // 萬 = 10K, 億 = 100M: convert the number instead of gluing zeros on (12.5 萬 → 125K)
        const n = Number(x.replace(/,/g, '')) * (unit === '0K' ? 1e4 : 1e8);
        return !Number.isFinite(n) ? x + unit : n >= 1e9 ? +(n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : Math.round(n / 1e3) + 'K';
      });
    }
    return null;
  }
  const PUNCT = { '・': ' · ', '，': ', ', '；': '; ', '。': '. ', '、': ', ', '：': ': ' };
  function piece(s, depth = 0) {
    if (!s || !CJK.test(s) || depth > 4) return s;
    const t = norm(s);
    const w = whole(t, depth); if (w !== null) return w;
    // Joined text: translate the parts we know, keep the rest (names, paths) as they are
    for (const cut of [/(・)/, /( · )/, /(、)/, /(。)/, /([，；])/]) {
      const a = t.split(cut); if (a.length < 3) continue;
      let hit = 0; const out = a.map((x, i) => { if (i % 2) return PUNCT[x] || x; const y = piece(x, depth + 1); if (y !== x) hit++; return y; });
      if (hit) return out.join('').replace(/\s+/g, ' ').trim();
    }
    return s;
  }
  function tr(s) {
    s = String(s ?? ''); if (!CJK.test(s)) return s;
    let r = cache.get(s); if (r !== undefined) return r;
    const body = piece(s);
    r = body === s ? s : s.match(/^\s*/)[0] + body + s.match(/\s*$/)[0];
    if (cache.size > 4000) cache.clear();
    cache.set(s, r); return r;
  }
  window.tr = tr;
  const ATTR = ['title', 'placeholder', 'aria-label', 'alt', 'label', 'data-tip'];
  const skip = el => { const x = el && el.closest(SKIP); return !!x && !(x.matches('.bub') && el.closest('button')); };
  const text = n => {
    if (/^歷史對話 \w+$/.test(n.data)) { n.data = n.data.replace('歷史對話', 'Session'); return; } // past session without a title
    if (!CJK.test(n.data) || skip(n.parentElement)) return; const t = n.data.trim() === '置頂' && n.parentElement?.closest('#cmdPinBtn,#ipPin,#selPin,[data-act="pin"],[data-page-action="pin"]') ? 'Pin' : tr(n.data); if (t !== n.data) n.data = t; };
  const attrs = el => { for (const a of ATTR) { const v = el.getAttribute(a); if (v && CJK.test(v) && !(a === 'title' && skip(el))) { const t = tr(v); if (t !== v) el.setAttribute(a, t); } } };
  function walk(root) {
    if (root.nodeType === 3) return text(root);
    if (root.nodeType !== 1) return;
    attrs(root); root.querySelectorAll('[title],[placeholder],[aria-label],[alt],[label],[data-tip]').forEach(attrs);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) text(n);
  }
  const watch = root => new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(walk);
      else if (m.type === 'characterData') text(m.target);
      else attrs(m.target);
    }
  }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTR });
  watch(document.documentElement);
  // The usage page lives in a shadow root, which the document observer cannot see
  const shadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (o) { const r = shadow.call(this, o); watch(r); return r; };
  for (const k of ['confirm', 'alert', 'prompt']) { const f = window[k].bind(window); window[k] = (s, ...a) => f(String(s ?? '').split(/\n{2,}/).map(tr).join('\n\n'), ...a); }
  const ft = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (s, ...a) { return ft.call(this, tr(s), ...a); };
  const css = document.createElement('style');
  css.textContent = `.olditem.slp b::before{content:"Sleeping"!important}.fimgl.bad::after{content:"Can't open image: " attr(title)!important}body.dropping #chat::after{content:"Drop to attach"!important}`;
  document.head.appendChild(css);
})();
