import Foundation

extension LocalMCPServer {
    /// Strict loopback / RFC1918 IPv4 & bracketed IPv6 loopback host validation — rejects DNS-rebinding hostnames like `10.evil.com`.
    private static func isStrictLocalOrPrivateHost(_ rawHost: String) -> Bool {
        let trimmed = rawHost.trimmingCharacters(in: .whitespaces).lowercased()
        let bare: String
        if trimmed.hasPrefix("[") {
            if let close = trimmed.firstIndex(of: "]") {
                bare = String(trimmed[trimmed.index(after: trimmed.startIndex)..<close])
            } else {
                return false
            }
        } else {
            bare = trimmed.components(separatedBy: ":").first ?? ""
        }
        if bare == "localhost" || bare == "127.0.0.1" || bare == "::1" {
            return true
        }
        let parts = bare.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        let octets = parts.compactMap { Int($0) }
        guard octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) else { return false }
        if octets[0] == 10 { return true }
        if octets[0] == 172 && (16...31).contains(octets[1]) { return true }
        if octets[0] == 192 && octets[1] == 168 { return true }
        return false
    }

    /// Rejects loopback, LAN/RFC1918, link-local, CGNAT, multicast, mDNS, and IPv6 ULA/link-local/multicast
    /// hosts so remote image fills cannot hit local services. IP literals are parsed with `inet_pton`/`inet_aton`,
    /// so legacy encodings like `127.1`, `0x7f000001`, `2130706433`, `0177.0.0.1` and expanded IPv4-mapped IPv6
    /// are normalized into their canonical address before the public/private check runs.
    static func isPublicRemoteImageURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let rawHost = url.host?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !rawHost.isEmpty else {
            return false
        }
        // `URL.host` drops IPv6 brackets but keeps a trailing dot (`localhost.`), which DNS treats as the same name.
        var host = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        while host.hasSuffix(".") { host.removeLast() }
        guard !host.isEmpty else { return false }

        if host.contains(":") {
            // An IPv6 literal (or something that only looks like one): only a real, public IPv6 address may pass.
            guard let bytes = Self.parseIPv6(host) else { return false }
            return isPublicIPv6(bytes)
        }

        // Legacy numeric encodings of IPv4 resolve to real addresses via `inet_aton`; normalize then range-check.
        // Anything `inet_aton` cannot parse is a plain hostname.
        if let octets = Self.legacyIPv4Octets(host) {
            return isPublicIPv4(octets)
        }
        return isPublicHostname(host)
    }

    private static func parseIPv6(_ text: String) -> [UInt8]? {
        var bytes = [UInt8](repeating: 0, count: 16)
        let ok = text.withCString { cstr in
            bytes.withUnsafeMutableBytes { buf in
                inet_pton(AF_INET6, cstr, buf.baseAddress)
            }
        }
        return ok == 1 ? bytes : nil
    }

    /// Normalizes any legacy IPv4 encoding (`inet_aton`) to canonical octets, or nil when `text` is not numeric IP.
    private static func legacyIPv4Octets(_ text: String) -> [UInt8]? {
        var addr = in_addr()
        guard text.withCString({ inet_aton($0, &addr) }) != 0 else { return nil }
        var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
        guard let canonical = withUnsafePointer(to: &addr, { inet_ntop(AF_INET, $0, &buf, socklen_t(buf.count)) }) else {
            return nil
        }
        let parts = String(cString: canonical).split(separator: ".").compactMap { UInt8($0) }
        return parts.count == 4 ? parts : nil
    }

    private static func isPublicIPv4(_ o: [UInt8]) -> Bool {
        let (a, b) = (o[0], o[1])
        if a == 0 || a == 10 || a == 127 { return false }
        if a == 100 && (64...127).contains(b) { return false }   // CGNAT 100.64.0.0/10
        if a == 169 && b == 254 { return false }                 // link-local / cloud metadata
        if a == 172 && (16...31).contains(b) { return false }    // RFC1918
        if a == 192 && b == 168 { return false }                 // RFC1918
        if a >= 224 { return false }                             // multicast / reserved
        return true
    }

    private static func isPublicIPv6(_ b: [UInt8]) -> Bool {
        // ::ffff:a.b.c.d — IPv4-mapped
        if b[0..<10].allSatisfy({ $0 == 0 }) && b[10] == 0xFF && b[11] == 0xFF {
            return isPublicIPv4([b[12], b[13], b[14], b[15]])
        }
        // :: — unspecified
        if b.allSatisfy({ $0 == 0 }) { return false }
        // ::1 — loopback
        if b[0..<15].allSatisfy({ $0 == 0 }) && b[15] == 1 { return false }
        // ::a.b.c.d — IPv4-compatible (deprecated)
        if b[0..<12].allSatisfy({ $0 == 0 }) {
            return isPublicIPv4([b[12], b[13], b[14], b[15]])
        }
        // ff00::/8 — multicast
        if b[0] == 0xFF { return false }
        // fe80::/10 — link-local
        if b[0] == 0xFE && (b[1] & 0xC0) == 0x80 { return false }
        // fc00::/7 — unique-local (ULA)
        if (b[0] & 0xFE) == 0xFC { return false }
        return true
    }

    private static func isPublicHostname(_ name: String) -> Bool {
        if name == "localhost" || name.hasSuffix(".localhost") { return false }
        if name.hasSuffix(".local") || name.hasSuffix(".internal") { return false }
        return true
    }

    /// Strict Host & Origin validation — rejects `http://localhost.evil.com` and `10.evil.com`.
    func isAllowedHostAndOrigin(headers: [String: String]) -> Bool {
        if let origin = headers["origin"], !origin.isEmpty {
            guard let url = URL(string: origin),
                  let scheme = url.scheme?.lowercased() else {
                return false
            }
            if scheme == "paper-app" {
                // Bundled WKWebView origin allowed
            } else if scheme == "http" || scheme == "https" {
                guard let host = url.host?.lowercased(),
                      host == "127.0.0.1" || host == "localhost" else {
                    return false
                }
            } else {
                return false
            }
        }
        if let host = headers["host"], !host.isEmpty {
            if !Self.isStrictLocalOrPrivateHost(host) {
                return false
            }
        }
        return true
    }

    func isAuthorized(headers: [String: String]) -> Bool {
        guard let auth = headers["authorization"] else { return false }
        return auth == "Bearer \(sessionToken)"
    }
}
