export interface PatchRecord {
  id: string;
  title: string;
  files: string[];
  severity: "Transport" | "Stealth" | "Leak Fix" | "DNS Fix" | "Parser Fix" | "Client Sync";
  problem: string;
  resolution: string;
  beforeCode: string;
  afterCode: string;
}

export const DIRECT_LOVER_PATCHES: PatchRecord[] = [
  {
    id: "xhttp-stream-one",
    title: "Native Xray XHTTP + TLS (stream-one) Server & Subscription Support",
    files: ["src/xhttpUtils.js", "src/tunnel.js", "worker.js", "src/subs/generators.js"],
    severity: "Transport",
    problem:
      "Stock Direct-Lover only accepts WebSocket (Upgrade: websocket) connections. Simply changing a VLESS URI to type=xhttp fails with HTTP 404/405 because Xray's SplitHTTP sends HTTP/2 POST requests (defaulting to packet-up on TLS unless mode=stream-one is set, and splitting VLESS headers across HTTP/2 DATA frames).",
    resolution:
      "Implemented a full-duplex HTTP/2 POST handler (processXhttpStream) matching XTLS/Xray-core's hub.go (immediate 200 OK with text/event-stream, Cache-Control: no-store, X-Accel-Buffering: no, and incremental header reassembly across fragmented chunks). Emits type=xhttp&mode=stream-one&alpn=h2 on TLS ports while keeping WebSocket active simultaneously for Clash/Sing-box.",
    beforeCode: `// worker.js (before)
const isTelemetryStream = upgradeHeader?.toLowerCase() === "websocket";
// Any POST to stream path -> 404 Not Found!

// generators.js (before)
let ext = \`security=tls&...&type=ws&host=\${p.servername}&path=\${wsPathEncoded}\`;`,
    afterCode: `// worker.js + tunnel.js (patched)
// POST /<wsPath>/?s=...&c=0 -> processXhttpStream()
// Immediate 200 OK ReadableStream + incremental tryParseProtocolHeader()
// Prepends [0x00, 0x00] VLESS response header + concurrent uplink/downlink

// generators.js (patched)
let ext = \`security=tls&sni=\${p.servername}&alpn=h2&fp=\${fp}&type=xhttp&mode=stream-one&host=\${p.servername}&path=\${pathEncoded}\`;`,
  },
  {
    id: "stealth-camouflage",
    title: "Zero-Signature Stealth Camouflage & Unique Identity Forge",
    files: [
      "src/stealth.js",
      "src/portalHtml.js",
      "src/subscriptionHtml.js",
      "src/db.js",
      "src/subs/generators.js",
      "worker.js",
    ],
    severity: "Stealth",
    problem:
      "Stock Direct-Lover bundles ship identical 274 KB code with 105 KB of hardcoded Direct-Lover/V2Ray portal HTML, fixed /sync/dash route, default masterKey 'admin', IOT_DB / kv_store names, ubuntu.com/docker.com decoys, base64 VLESS JSON WebSocket paths, and dozens of proxy keywords — making 100k+ deployments trivially fingerprintable.",
    resolution:
      "Stripped both HTML portals down to minimal neutral edge status pages (cutting bundle size to 104.5 KB), moved protocol tokens to runtime char-code assembly (0/16 static signatures), replaced WS paths with innocent API routes (/<wsPath>?s=...&c=0), removed /deploy /docs /wiki /help, and made route, masterKey, D1 binding, SQLite table, decoy site, and SHA-256 hash unique per user.",
    beforeCode: `// Upstream stock defaults (shared by 100k+ workers)
apiRoute: "sync", masterKey: "admin", dbBinding: "IOT_DB", table: "kv_store"
wsPath: "/" + btoa(JSON.stringify({ protocol: "vl", mode: "proxyip" }))
// + 49 KB Direct-Lover Deployer HTML + 56.5 KB Direct-Lover Subscriber HTML`,
    afterCode: `// Forged personal stealth build (0/16 static signatures, 104.5 KB minified)
apiRoute: "<random-route>", masterKey: "<unique-key>"
dbBinding: "<custom-D1-binding>", table: "<custom-table>"
wsPath: "/api/v2/events?s=<session>&c=0"
// + Benign static cover page + GET /health JSON + unique SHA-256 salt`,
  },
  {
    id: "ipv6-leak-block",
    title: "IPv6 Leak Block (Worker + Subscriptions)",
    files: ["src/config.js", "src/tunnel.js", "src/subs/generators.js"],
    severity: "Leak Fix",
    problem:
      "When a browser or IP checker queried an IPv6 literal (VLESS aType 3 / Trojan aType 4) or an IPv6-only hostname (like api6.ipify.org), Cloudflare opened a direct outbound IPv6 socket from Cloudflare's own ASN — exposing Cloudflare's IPv6 alongside your OVH/residential Proxy IPv4.",
    resolution:
      "Added blockIpv6: true to SYSTEM_DEFAULTS. Raw IPv6 targets and DoH responses with zero IPv4 A records are now closed cleanly before connect(). Clash YAML/JSON profiles output ipv6: false and Sing-box enforces dns.strategy = 'ipv4_only'.",
    beforeCode: `// src/tunnel.js (before)
let isDomain = /^([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}$/.test(targetAddr);
let connectAddr = targetAddr;
// Raw IPv6 (aType === 3) passed straight into connect()!

// src/subs/generators.js (before)
return \`mixed-port: 7890\\nipv6: true\\n...\`;`,
    afterCode: `// src/tunnel.js (patched)
const blockIpv6 = state.sysConfig.blockIpv6 !== false;
if (blockIpv6 && isIpv6Literal(targetAddr)) {
    webSocket.close();
    return isModeAlpha;
}
// ...
if (blockIpv6 && isIpv6Literal(connectAddr)) {
    webSocket.close();
    return isModeAlpha;
}

// src/subs/generators.js (patched)
const allowIpv6 = state.sysConfig.blockIpv6 === false;
return \`mixed-port: 7890\\nipv6: \${allowIpv6 ? "true" : "false"}\\n...\`;`,
  },
  {
    id: "doh-cname-fix",
    title: "DoH CNAME-to-A Record Extraction",
    files: ["src/netUtils.js", "src/tunnel.js"],
    severity: "DNS Fix",
    problem:
      "Direct-Lover blindly read dnsJson.Answer[0].data. For CDN domains that return a CNAME (type 5) first, connectAddr remained a domain name — causing Cloudflare's connect() to re-resolve it dual-stack and pick an AAAA (IPv6) address.",
    resolution:
      "Added extractIpv4FromDoh() which skips CNAME records and selects the first valid type === 1 IPv4 literal. If DoH succeeds with zero A records while blockIpv6 is enabled, the tunnel rejects cleanly instead of leaking IPv6.",
    beforeCode: `// src/tunnel.js (before)
let dnsJson = await dnsRes.json();
if (dnsJson.Answer && dnsJson.Answer.length > 0)
    connectAddr = dnsJson.Answer[0].data; // Often a CNAME string!`,
    afterCode: `// src/tunnel.js (patched)
let dnsJson = await dnsRes.json();
const doh = extractIpv4FromDoh(dnsJson);
if (doh.ipv4) {
    connectAddr = doh.ipv4;
} else if (blockIpv6 && doh.noARecord) {
    webSocket.close();
    return isModeAlpha;
}`,
  },
  {
    id: "ipv6-relay-parser",
    title: "IPv6 & NAT64 Proxy IP Endpoint Parser",
    files: ["src/netUtils.js", "src/tunnel.js", "src/subs/transformers.js"],
    severity: "Parser Fix",
    problem:
      "tunnel.js split relays with currentProxy.split(':'), turning an IPv6 ProxyIP port into a hex group (NaN). transformers.js getProxyIpsArray() also truncated bare IPv6 strings at the first colon.",
    resolution:
      "Replaced naive colon-splitting with parseRelayEndpoint(token, targetPort) and extractRelayHosts(). Properly parses IPv4, IPv4:port, [IPv6]:port, bare IPv6, and #tags while preserving fallback targetPort when no explicit port is set.",
    beforeCode: `// src/tunnel.js (before)
const [altIP0, altPortStr0] = currentProxy.split(":");
const altPortClean = altPortStr0 ? altPortStr0.split("#")[0].trim() : altPortStr0;
remoteSocket = connect({
    hostname: altIP,
    port: altPortClean ? Number(altPortClean) : targetPort, // NaN on IPv6!
});`,
    afterCode: `// src/tunnel.js (patched)
const parsedRelay = parseRelayEndpoint(currentProxy, targetPort);
if (!parsedRelay) continue;
remoteSocket = connect({
    hostname: parsedRelay.host,
    port: parsedRelay.port,
});`,
  },
  {
    id: "nat64-synthesis-fix",
    title: "RFC 6052 ipv4ToNat64() Triple-Colon Fix",
    files: ["src/netUtils.js", "src/subs/transformers.js"],
    severity: "Parser Fix",
    problem:
      "ipv4ToNat64() only stripped one trailing colon before appending '::', producing invalid ':::' triple-colon IPv6 strings for standard prefixes like 2001:67c:2960:6464::/96, and invalid '::' on 6-group prefixes like 2001:67c:2b0:db32:0:1::/96.",
    resolution:
      "Rewrote ipv4ToNat64() to validate IPv4 octets (0–255), count 16-bit prefix groups, emit a single ':' for 6-group /96 prefixes, and '::' only when < 6 groups exist — guaranteeing valid RFC 6052 IPv6 output.",
    beforeCode: `// src/subs/transformers.js (before)
return prefix.replace(/\\/\\d+$/, "").replace(/:$/, "") + "::" + suffix;
// "2001:67c:2960:6464::/96" + "1.1.1.1"
// -> "2001:67c:2960:6464:::0101:0101" (INVALID IPv6)`,
    afterCode: `// src/netUtils.js (patched)
if (all.length === 6) {
    return \`\${all.join(":")}:\${suffix}\`.toLowerCase();
}
if (right.length === 0) {
    return \`\${left.join(":")}::\${suffix}\`.toLowerCase();
}
// -> "2001:67c:2960:6464::0101:0101" (VALID RFC 6052)`,
  },
];

export interface ArtifactInfo {
  id: string;
  filename: string;
  target: string;
  sizeLabel: string;
  url: string;
  description: string;
}

export const BUILD_ARTIFACTS: ArtifactInfo[] = [
  {
    id: "worker-js",
    filename: "worker.js",
    target: "Cloudflare Workers",
    sizeLabel: "107.2 KB",
    url: "/direct-lover/worker.js",
    description:
      "Your forged single-file ESM bundle with XHTTP (stream-one) + WS dual-stack & IPv6 leak block.",
  },
  {
    id: "pages-worker-js",
    filename: "_worker.js",
    target: "Cloudflare Pages",
    sizeLabel: "107.2 KB",
    url: "/direct-lover/_worker.js",
    description:
      "Identical forged module named _worker.js for Cloudflare Pages Direct Upload or Git.",
  },
  {
    id: "routes-json",
    filename: "_routes.json",
    target: "Cloudflare Pages",
    sizeLabel: "65 B",
    url: "/direct-lover/_routes.json",
    description:
      "Routes all incoming traffic (/*) into _worker.js on Cloudflare Pages.",
  },
];
