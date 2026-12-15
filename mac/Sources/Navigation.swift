import Foundation

extension Avatar.Destination {
    var notificationInfo: [AnyHashable:Any] {
        switch self {
        case .chat(let id): return ["chat":id]
        case .pending(let id): return ["pending":id]
        }
    }
    init?(notificationInfo info: [AnyHashable:Any]) {
        if let key = info["chat"] as? String, !key.isEmpty { self = .chat(key) }
        else if let name = info["pending"] as? String, !name.isEmpty { self = .pending(name) }
        else { return nil }
    }

    // 代號以 WebKit arguments 傳入，避免在 JS 字串中拼接任意文字。
    var argument: String {
        switch self { case .chat(let id), .pending(let id): return id }
    }
    var script: String {
        switch self {
        case .chat:
            return """
                if (typeof PENDNAME !== 'undefined' && PENDNAME && typeof pendClose === 'function') pendClose();
                if (typeof openChat === 'function' && [typeof LIST !== 'undefined' ? LIST : [], typeof FOLDED !== 'undefined' ? FOLDED : []]
                        .some(l => Array.isArray(l) && l.some(x => x.key === id))) {
                    openChat(id);
                } else { location.hash = encodeURIComponent(id); }
                """
        case .pending:
            return "if (typeof pendOpen === 'function') pendOpen(id);"
        }
    }
}

extension Inbox {
    static let readOnlyScript = """
        window.fetch = async (path, options={}) => {
            if (typeof path !== 'string' || (options.method || 'GET').toUpperCase() !== 'GET' || options.body != null)
                return new Response(JSON.stringify({error:'側邊欄僅供查看'}), {status:403});
            const data = await window.webkit.messageHandlers.readLocal.postMessage(path);
            if (path === '/api/list') {
                const j = JSON.parse(data);
                const rows = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
                const text = v => typeof v === 'string' || Number.isInteger(v) ? String(v).trim() : '';
                j.list = rows(j.list).map(x => ({...x, key:text(x.key), title:text(x.title)||'對話',
                    last:text(x.last), status:text(x.status).toLowerCase(), mtime:Number(x.mtime)||0,
                    acctLabel:text(x.acctLabel), section:text(x.section)})).filter(x => x.key);
                j.order = Array.isArray(j.order) ? j.order : [];
                j.pending = rows(j.pending).map(x => ({...x, name:text(x.name), what:text(x.what), state:text(x.state),
                    ask:['1','yes','true'].includes(String(x.ask).toLowerCase())})).filter(x => x.name);
                j.notes = rows(j.notes);
                return new Response(JSON.stringify(j), {headers:{'Content-Type':'application/json'}});
            }
            return new Response(data, {headers:{'Content-Type':'application/json'}});
        };
        """
}
