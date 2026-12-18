import Foundation

struct MenuQuota: Decodable {
    struct Account: Decodable {
        let name: String
        let five, week: Double?
        let fiveReset, weekReset, at: String?
        static func remaining(_ used: Double?) -> String {
            guard let used, (0...100).contains(used) else { return "—" }
            return "\(100 - Int(used.rounded()))%"
        }
        var title: String {
            let short = name.count > 24 ? String(name.prefix(23)) + "…" : name
            return "\(short)　 5 小時 \(Self.remaining(five))　 本週 \(Self.remaining(week))"
        }
        var detail: String {
            var lines = [name]
            for (label, raw) in [("5 小時重置", fiveReset), ("每週重置", weekReset), ("資料時間", at)] {
                guard let raw else { continue }
                let fmt = ISO8601DateFormatter()
                fmt.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                if let d = fmt.date(from: raw) ?? ISO8601DateFormatter().date(from: raw) {
                    lines.append(label + "　" + DateFormatter.localizedString(from:d, dateStyle:.short, timeStyle:.short))
                }
            }
            return lines.joined(separator:"\n")
        }
    }
    let usage: [Account]
    let order: [String]?
    var sorted: [Account] {
        let names = order ?? []
        return usage.sorted { (names.firstIndex(of:$0.name) ?? Int.max) < (names.firstIndex(of:$1.name) ?? Int.max) }
    }
}

enum ServiceReading: String, CaseIterable {
    case claude = "Claude Code", codex = "Codex API", gemini = "Vertex Gemini API"
    var site: String {
        switch self {
        case .claude: return "https://status.claude.com"
        case .codex: return "https://status.openai.com"
        case .gemini: return "https://status.cloud.google.com"
        }
    }
    var endpoint: URL { URL(string: site + (self == .gemini ? "/incidents.json" : "/api/v2/components.json"))! }
    enum Health: String {
        case normal = "正常", clear = "無進行中通報", incident = "有事故通報", slow = "效能下降"
        case partial = "部分中斷", outage = "服務中斷", maintenance = "維護中", unknown = "查詢不到"
    }
    private struct Product: Decodable { let title: String }
    private struct Incident: Decodable { let end: String?; let affected_products: [Product] }
    private struct Component: Decodable { let name, status: String }
    private struct Report: Decodable { let components: [Component] }
    func parse(_ data: Data) -> Health {
        let decoder = JSONDecoder()
        if self == .gemini {
            guard let rows = try? decoder.decode([Incident].self, from:data) else { return .unknown }
            return rows.contains { r in r.end == nil && r.affected_products.contains { $0.title == rawValue } } ? .incident : .clear
        }
        guard let rows = try? decoder.decode(Report.self, from:data).components else { return .unknown }
        switch rows.first(where: { $0.name == rawValue })?.status {
        case "operational": return .normal
        case "degraded_performance": return .slow
        case "partial_outage": return .partial
        case "major_outage": return .outage
        case "under_maintenance": return .maintenance
        default: return .unknown
        }
    }
}
