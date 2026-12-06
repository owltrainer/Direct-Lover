/*
 * Project Direct-Lover - Network Address, DoH, Relay Endpoint & NAT64 Utilities
 * Pure, dependency-free helpers shared by tunnel, relay, and subscription modules.
 */

export function isIpv4Literal(host) {
    if (typeof host !== "string") return false;
    const s = host.trim();
    const parts = s.split(".");
    if (parts.length !== 4) return false;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return false;
        const n = Number(part);
        if (n < 0 || n > 255) return false;
        if (part.length > 1 && part.startsWith("0")) return false;
    }
    return true;
}

export function isIpv6Literal(host) {
    if (typeof host !== "string") return false;
    let s = host.trim();
    if (!s) return false;
    if (s.startsWith("[") && s.endsWith("]")) {
        s = s.slice(1, -1).trim();
    }
    if (!s.includes(":")) return false;
    if (!/^[0-9a-fA-F:.]+$/.test(s)) return false;
    if (s.includes(":::")) return false;
    const doubleColons = s.split("::").length - 1;
    if (doubleColons > 1) return false;
    const groups = s.split(":").filter((g) => g.length > 0);
    if (groups.length === 0 || groups.length > 8) return false;
    for (const g of groups) {
        if (g.includes(".")) {
            if (!isIpv4Literal(g)) return false;
        } else if (!/^[0-9a-fA-F]{1,4}$/.test(g)) {
            return false;
        }
    }
    return true;
}

/**
 * Extract the first valid IPv4 A record (type === 1) from a DoH JSON response.
 * Ignores CNAME (type === 5) and other record types so hostnames do not fall back
 * to Cloudflare's dual-stack AAAA resolver.
 */
export function extractIpv4FromDoh(dnsJson) {
    if (!dnsJson || typeof dnsJson !== "object") {
        return { ipv4: null, noARecord: false, cnames: [] };
    }
    const answers = Array.isArray(dnsJson.Answer) ? dnsJson.Answer : [];
    const cnames = [];
    let ipv4 = null;

    for (const rec of answers) {
        if (!rec || typeof rec !== "object") continue;
        const data = typeof rec.data === "string" ? rec.data.trim() : "";
        if (rec.type === 1 && isIpv4Literal(data)) {
            if (!ipv4) ipv4 = data;
        } else if (rec.type === 5 && data) {
            cnames.push(data.replace(/\.$/, ""));
        }
    }

    const status = typeof dnsJson.Status === "number" ? dnsJson.Status : -1;
    const noARecord = !ipv4 && (status === 0 || status === 3);
    return { ipv4, noARecord, cnames };
}

/**
 * Extract the first valid IPv6 AAAA record (type === 28) from a DoH JSON response.
 * Ignores CNAME (type === 5) and other record types so IPv6-only mode dials real AAAA targets.
 */
export function extractIpv6FromDoh(dnsJson) {
    if (!dnsJson || typeof dnsJson !== "object") {
        return { ipv6: null, noAAAARecord: false, cnames: [] };
    }
    const answers = Array.isArray(dnsJson.Answer) ? dnsJson.Answer : [];
    const cnames = [];
    let ipv6 = null;

    for (const rec of answers) {
        if (!rec || typeof rec !== "object") continue;
        const data = typeof rec.data === "string" ? rec.data.trim() : "";
        if (rec.type === 28 && isIpv6Literal(data)) {
            if (!ipv6) ipv6 = data;
        } else if (rec.type === 5 && data) {
            cnames.push(data.replace(/\.$/, ""));
        }
    }

    const status = typeof dnsJson.Status === "number" ? dnsJson.Status : -1;
    const noAAAARecord = !ipv6 && (status === 0 || status === 3);
    return { ipv6, noAAAARecord, cnames };
}

/**
 * Format a hostname for cloudflare:sockets connect().
 * workerd joins hostname and port as `${hostname}:${port}` (sockets.c++),
 * so bare IPv6 literals MUST be bracketed as `[2001:db8::1]`.
 * IPv4 addresses, domains, and already-bracketed IPv6 literals are returned unchanged.
 */
export function formatConnectHost(host) {
    if (typeof host !== "string") return host;
    const s = host.trim();
    if (!s) return s;
    if (s.startsWith("[") && s.endsWith("]")) return s;
    if (isIpv6Literal(s)) return `[${s}]`;
    return s;
}

/**
 * RFC 6052 /96 NAT64 IPv4-embedded IPv6 synthesis.
 * Properly handles trailing `::`, `/96` CIDR suffixes, and full 6-group prefixes
 * without ever emitting invalid `:::` triple colons.
 */
export function ipv4ToNat64(ipv4, prefix) {
    if (!prefix || !ipv4) return null;
    const cleanIp = String(ipv4).trim();
    if (!isIpv4Literal(cleanIp)) return null;

    const octets = cleanIp.split(".").map((p) => Number(p));
    const hex = octets.map((n) => n.toString(16).padStart(2, "0")).join("");
    const suffix = `${hex.slice(0, 4)}:${hex.slice(4, 8)}`;

    let rawPrefix = String(prefix).trim();
    if (rawPrefix.startsWith("[") && rawPrefix.endsWith("]")) {
        rawPrefix = rawPrefix.slice(1, -1).trim();
    }
    rawPrefix = rawPrefix.replace(/\/\d+$/, "").trim();
    if (!rawPrefix || rawPrefix.includes(":::")) return null;

    const hasCompression = rawPrefix.includes("::");
    if (hasCompression) {
        const halves = rawPrefix.split("::");
        if (halves.length !== 2) return null;
        const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
        const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
        const all = [...left, ...right];
        if (all.length === 0 || all.length > 6) return null;
        if (all.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;

        if (all.length === 6) {
            return `${all.join(":")}:${suffix}`.toLowerCase();
        }
        if (right.length === 0) {
            return `${left.join(":")}::${suffix}`.toLowerCase();
        }
        const padZeros = Array(6 - all.length).fill("0");
        return `${[...left, ...padZeros, ...right].join(":")}:${suffix}`.toLowerCase();
    }

    const stripped = rawPrefix.replace(/:+$/, "");
    const groups = stripped ? stripped.split(":").filter(Boolean) : [];
    if (groups.length === 0 || groups.length > 6) return null;
    if (groups.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;

    if (groups.length === 6) {
        return `${groups.join(":")}:${suffix}`.toLowerCase();
    }
    return `${groups.join(":")}::${suffix}`.toLowerCase();
}

/**
 * Parse a proxy/relay token into a clean host (unbracketed for cloudflare:sockets)
 * and port (falling back to fallbackPort when no explicit port is provided).
 * Supports IPv4, IPv4:port, [IPv6], [IPv6]:port, bare IPv6, domain:port, and #tags.
 */
export function parseRelayEndpoint(token, fallbackPort = 443) {
    if (typeof token !== "string") return null;
    let s = token.trim();
    if (!s) return null;

    s = s.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
    const hashIdx = s.indexOf("#");
    if (hashIdx !== -1) s = s.slice(0, hashIdx).trim();
    if (s.includes("@")) s = s.slice(s.lastIndexOf("@") + 1).trim();
    if (!s) return null;

    const defaultPort = Number.isInteger(fallbackPort) && fallbackPort >= 1 && fallbackPort <= 65535
        ? fallbackPort
        : 443;

    // Bracketed IPv6: [2001:db8::1] or [2001:db8::1]:8443
    if (s.startsWith("[")) {
        const closeIdx = s.indexOf("]");
        if (closeIdx === -1) return null;
        const host = s.slice(1, closeIdx).trim().toLowerCase();
        if (!isIpv6Literal(host)) return null;
        const rest = s.slice(closeIdx + 1).trim();
        if (!rest) {
            return { host, uriHost: `[${host}]`, port: defaultPort, explicitPort: false, isIpv6: true };
        }
        if (rest.startsWith(":")) {
            const portStr = rest.slice(1).trim();
            if (!/^\d{1,5}$/.test(portStr)) return null;
            const port = Number(portStr);
            if (port < 1 || port > 65535) return null;
            return { host, uriHost: `[${host}]`, port, explicitPort: true, isIpv6: true };
        }
        return null;
    }

    // Bare IPv6 (contains at least two colons)
    const firstColon = s.indexOf(":");
    const lastColon = s.lastIndexOf(":");
    if (firstColon !== -1 && firstColon !== lastColon) {
        const host = s.toLowerCase();
        if (!isIpv6Literal(host)) return null;
        return { host, uriHost: `[${host}]`, port: defaultPort, explicitPort: false, isIpv6: true };
    }

    // IPv4 or domain with optional :port
    let host = s;
    let port = defaultPort;
    let explicitPort = false;
    if (lastColon !== -1) {
        const portStr = s.slice(lastColon + 1).trim();
        if (!/^\d{1,5}$/.test(portStr)) return null;
        const parsedPort = Number(portStr);
        if (parsedPort < 1 || parsedPort > 65535) return null;
        host = s.slice(0, lastColon).trim();
        port = parsedPort;
        explicitPort = true;
    }

    host = host.toLowerCase();
    if (!host || host.length > 253) return null;
    if (!/^[a-z0-9.-]+$/.test(host)) return null;
    return { host, uriHost: host, port, explicitPort, isIpv6: false };
}

/**
 * Extract clean relay hostnames/IPs from a comma/newline-delimited Proxy IP list
 * without truncating bare IPv6 addresses.
 */
export function extractRelayHosts(proxyIpString) {
    if (!proxyIpString) return [];
    return String(proxyIpString)
        .split(/[\r\n,;]+/)
        .map((token) => {
            const parsed = parseRelayEndpoint(token, 443);
            return parsed ? parsed.host : "";
        })
        .filter(Boolean);
}
