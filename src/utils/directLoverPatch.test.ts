import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  isIpv4Literal,
  isIpv6Literal,
  extractIpv4FromDoh,
  ipv4ToNat64,
  parseRelayEndpoint,
  extractRelayHosts,
  evaluateTunnelTarget,
  buildWranglerToml,
} from "./directLoverTools.ts";
import {
  STEALTH_PERSONAS,
  generatePersonalStealthConfig,
  forgeStealthBundle,
  scanBundleSignatures,
  sha256ShortHex,
} from "./stealthForge.ts";

test("isIpv4Literal and isIpv6Literal classify addresses accurately", () => {
  assert.equal(isIpv4Literal("1.1.1.1"), true);
  assert.equal(isIpv4Literal("192.168.0.255"), true);
  assert.equal(isIpv4Literal("256.1.1.1"), false);
  assert.equal(isIpv4Literal("01.1.1.1"), false);
  assert.equal(isIpv4Literal("2001:db8::1"), false);

  assert.equal(isIpv6Literal("2001:67c:2960:6464::0101:0101"), true);
  assert.equal(isIpv6Literal("[2606:4700::6810:85e5]"), true);
  assert.equal(isIpv6Literal("2001:67c:2960:6464:::0101:0101"), false);
  assert.equal(isIpv6Literal("1.1.1.1"), false);
  assert.equal(isIpv6Literal("example.com"), false);
});

test("extractIpv4FromDoh skips CNAME records and extracts real A record", () => {
  const cnameThenA = {
    Status: 0,
    Answer: [
      { name: "www.example.com", type: 5, TTL: 300, data: "cdn.example.net." },
      { name: "cdn.example.net", type: 5, TTL: 300, data: "edge.provider.net." },
      { name: "edge.provider.net", type: 1, TTL: 60, data: "104.18.26.120" },
    ],
  };
  const res = extractIpv4FromDoh(cnameThenA);
  assert.equal(res.ipv4, "104.18.26.120");
  assert.equal(res.noARecord, false);
  assert.deepEqual(res.cnames, ["cdn.example.net", "edge.provider.net"]);
});

test("extractIpv4FromDoh detects IPv6-only domains (zero A records)", () => {
  const ipv6Only = {
    Status: 0,
    Authority: [{ name: "ipify.org", type: 6, data: "ns1.ipify.org." }],
  };
  const res = extractIpv4FromDoh(ipv6Only);
  assert.equal(res.ipv4, null);
  assert.equal(res.noARecord, true);

  const decision = evaluateTunnelTarget("api6.ipify.org", true, ipv6Only);
  assert.equal(decision.action, "block-ipv6");
});

test("evaluateTunnelTarget blocks raw IPv6 targets when blockIpv6 is enabled", () => {
  const blocked = evaluateTunnelTarget("2606:4700:4700::1111", true);
  assert.equal(blocked.action, "block-ipv6");

  const allowed = evaluateTunnelTarget("2606:4700:4700::1111", false);
  assert.equal(allowed.action, "passthrough-domain");
});

test("ipv4ToNat64 synthesizes valid RFC 6052 IPv6 without triple colons", () => {
  const r1 = ipv4ToNat64("1.1.1.1", "2001:67c:2960:6464::/96");
  assert.equal(r1, "2001:67c:2960:6464::0101:0101");
  assert.equal(r1?.includes(":::"), false);
  assert.equal(isIpv6Literal(r1!), true);

  const r2 = ipv4ToNat64("104.16.132.229", "2a00:1098:2b::/96");
  assert.equal(r2, "2a00:1098:2b::6810:84e5");
  assert.equal(isIpv6Literal(r2!), true);

  const r3 = ipv4ToNat64("1.1.1.1", "2001:67c:2b0:db32:0:1::/96");
  assert.equal(r3, "2001:67c:2b0:db32:0:1:0101:0101");
  assert.equal(r3?.includes("::"), false);
  assert.equal(isIpv6Literal(r3!), true);

  const r4 = ipv4ToNat64("8.8.8.8", "64:ff9b::");
  assert.equal(r4, "64:ff9b::0808:0808");
  assert.equal(isIpv6Literal(r4!), true);

  assert.equal(ipv4ToNat64("999.1.1.1", "64:ff9b::/96"), null);
});

test("parseRelayEndpoint parses IPv4, bracketed IPv6, bare IPv6, and ports accurately", () => {
  assert.deepEqual(parseRelayEndpoint("51.75.12.34:8443#OVH-FR#AI", 443), {
    host: "51.75.12.34",
    uriHost: "51.75.12.34",
    port: 8443,
    explicitPort: true,
    isIpv6: false,
  });

  assert.deepEqual(parseRelayEndpoint("51.75.12.34#OVH", 80), {
    host: "51.75.12.34",
    uriHost: "51.75.12.34",
    port: 80,
    explicitPort: false,
    isIpv6: false,
  });

  assert.deepEqual(parseRelayEndpoint("[2001:67c:2960:6464::0101:0101]:2083#NAT64", 443), {
    host: "2001:67c:2960:6464::0101:0101",
    uriHost: "[2001:67c:2960:6464::0101:0101]",
    port: 2083,
    explicitPort: true,
    isIpv6: true,
  });

  assert.deepEqual(parseRelayEndpoint("2001:67c:2960:6464::0101:0101#DE", 443), {
    host: "2001:67c:2960:6464::0101:0101",
    uriHost: "[2001:67c:2960:6464::0101:0101]",
    port: 443,
    explicitPort: false,
    isIpv6: true,
  });
});

test("extractRelayHosts preserves bare and bracketed IPv6 entries", () => {
  const input =
    "51.75.12.34:443#OVH\n2001:67c:2960:6464::0101:0101#NAT64, [2a00:1098:2b::6810:84e5]:8443";
  assert.deepEqual(extractRelayHosts(input), [
    "51.75.12.34",
    "2001:67c:2960:6464::0101:0101",
    "2a00:1098:2b::6810:84e5",
  ]);
});

test("buildWranglerToml formats custom worker, custom D1 binding, and D1 database config", () => {
  const toml = buildWranglerToml("kestrel-assets-a4k9", "kestrel-db", "abc-123-def", "ASSET_DB");
  assert.match(toml, /name = "kestrel-assets-a4k9"/);
  assert.match(toml, /binding = "ASSET_DB"/);
  assert.match(toml, /database_name = "kestrel-db"/);
  assert.match(toml, /database_id = "abc-123-def"/);
  assert.match(toml, /compatibility_flags = \["nodejs_compat"\]/);
  assert.equal(toml.includes("IOT_DB"), false);
  assert.equal(toml.includes("itsyebekhe"), false);
});

test("forgeStealthBundle produces zero default signatures and unique SHA-256 hashes", async () => {
  const tplPath = path.resolve(process.cwd(), "public/direct-lover/stealth-template.js");
  const templateCode = fs.readFileSync(tplPath, "utf8");

  const cfgA = generatePersonalStealthConfig(STEALTH_PERSONAS[0]);
  cfgA.brandName = 'Nordic "Edge" \\ Assets'; // Test JS escaping safety
  const cfgB = generatePersonalStealthConfig(STEALTH_PERSONAS[1]);

  const forgedA = forgeStealthBundle(templateCode, cfgA);
  const forgedB = forgeStealthBundle(templateCode, cfgB);

  // Zero unreplaced tokens
  assert.equal(forgedA.includes("__STEALTH_"), false);
  assert.equal(forgedB.includes("__STEALTH_"), false);

  // Zero default Direct-Lover / V2Ray / proxy signatures
  const scanA = scanBundleSignatures(forgedA);
  assert.equal(scanA.totalHits, 0, `Expected 0 signatures, found: ${JSON.stringify(scanA.matches)}`);

  const scanB = scanBundleSignatures(forgedB);
  assert.equal(scanB.totalHits, 0, `Expected 0 signatures, found: ${JSON.stringify(scanB.matches)}`);

  // Distinct per-user hashes
  const hashA = await sha256ShortHex(forgedA);
  const hashB = await sha256ShortHex(forgedB);
  assert.notEqual(hashA, hashB);
  assert.equal(hashA.length, 64);

  // Escaped brand string is preserved cleanly
  assert.equal(forgedA.includes('Nordic \\"Edge\\" \\\\ Assets'), true);
  assert.equal(forgedA.includes("mode=stream-one"), true);
  assert.equal(forgedA.includes("allowHalfOpen"), false);
  assert.equal(forgedA.includes("application/grpc"), true);
  assert.equal(forgedA.includes("X-Accel-Buffering"), true);
  assert.equal(forgedA.includes("xhttp-header"), true);
  assert.equal(forgedA.includes("text/event-stream"), false);
});

test("tryParseProtocolHeader handles chunk-fragmented VLESS and Trojan frames over XHTTP", async () => {
  const { tryParseProtocolHeader, concatBytes } = await import(
    "../../direct-lover-source/src/xhttpUtils.js"
  );

  // Build VLESS header: version=0, 16-byte UUID, optLen=0, cmd=1 (TCP), port=443, aType=2 (domain "example.com"), payload="HELLO"
  const uuidBytes = new Uint8Array([
    0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88,
    0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x01,
  ]);
  const domain = new TextEncoder().encode("example.com");
  const payload = new TextEncoder().encode("HELLO");
  const fullVless = new Uint8Array(1 + 16 + 1 + 1 + 2 + 1 + 1 + domain.length + payload.length);
  let pos = 0;
  fullVless[pos++] = 0x00;
  fullVless.set(uuidBytes, pos); pos += 16;
  fullVless[pos++] = 0x00; // optLen
  fullVless[pos++] = 0x01; // cmd=TCP
  fullVless[pos++] = 0x01; fullVless[pos++] = 0xbb; // port 443
  fullVless[pos++] = 0x02; // aType=domain
  fullVless[pos++] = domain.length;
  fullVless.set(domain, pos); pos += domain.length;
  fullVless.set(payload, pos);

  // Split into 3 arbitrary HTTP/2 chunks (10 bytes, 14 bytes, rest)
  let acc = new Uint8Array(0);
  acc = concatBytes(acc, fullVless.subarray(0, 10));
  assert.equal(tryParseProtocolHeader(acc).status, "incomplete");

  acc = concatBytes(acc, fullVless.subarray(10, 24));
  assert.equal(tryParseProtocolHeader(acc).status, "incomplete");

  acc = concatBytes(acc, fullVless.subarray(24));
  const parsed = tryParseProtocolHeader(acc);
  assert.equal(parsed.status, "ok");
  assert.equal(parsed.proto, "alpha");
  assert.equal(parsed.clientHash, "112233445566778899aabbccddeeff01");
  assert.equal(parsed.targetAddr, "example.com");
  assert.equal(parsed.targetPort, 443);
  assert.equal(new TextDecoder().decode(acc.subarray(parsed.payloadOffset)), "HELLO");

  // Build VLESS IPv6 header (aType=3)
  const ipv6Vless = new Uint8Array(1 + 16 + 1 + 1 + 2 + 1 + 16);
  ipv6Vless[0] = 0x00;
  ipv6Vless.set(uuidBytes, 1);
  ipv6Vless[17] = 0;
  ipv6Vless[18] = 1;
  ipv6Vless[19] = 0x01; ipv6Vless[20] = 0xbb;
  ipv6Vless[21] = 3; // IPv6
  ipv6Vless[22] = 0x26; ipv6Vless[23] = 0x06; // 2606:...
  ipv6Vless[37] = 0x01; // ...:1
  const parsedV6 = tryParseProtocolHeader(ipv6Vless);
  assert.equal(parsedV6.status, "ok");
  assert.equal(parsedV6.targetAddr, "2606:0:0:0:0:0:0:1");

  // Build Trojan header: 56-char hex + \r\n + cmd=1 + aType=1 + 1.1.1.1 + port 443 + \r\n + "HI"
  const trojanHash = "a".repeat(56);
  const hashBytes = new TextEncoder().encode(trojanHash);
  const fullTrojan = new Uint8Array(56 + 2 + 1 + 1 + 4 + 2 + 2 + 2);
  let tp = 0;
  fullTrojan.set(hashBytes, tp); tp += 56;
  fullTrojan[tp++] = 0x0d; fullTrojan[tp++] = 0x0a;
  fullTrojan[tp++] = 0x01; // cmd
  fullTrojan[tp++] = 0x01; // IPv4
  fullTrojan[tp++] = 1; fullTrojan[tp++] = 1; fullTrojan[tp++] = 1; fullTrojan[tp++] = 1;
  fullTrojan[tp++] = 0x01; fullTrojan[tp++] = 0xbb; // 443
  fullTrojan[tp++] = 0x0d; fullTrojan[tp++] = 0x0a;
  fullTrojan[tp++] = 0x48; fullTrojan[tp++] = 0x49; // "HI"

  assert.equal(tryParseProtocolHeader(fullTrojan.subarray(0, 60)).status, "incomplete");
  const parsedTrojan = tryParseProtocolHeader(fullTrojan);
  assert.equal(parsedTrojan.status, "ok");
  assert.equal(parsedTrojan.proto, "beta");
  assert.equal(parsedTrojan.clientHash, trojanHash);
  assert.equal(parsedTrojan.targetAddr, "1.1.1.1");
  assert.equal(parsedTrojan.targetPort, 443);
  assert.equal(new TextDecoder().decode(fullTrojan.subarray(parsedTrojan.payloadOffset)), "HI");

  // Reject malformed aType
  const bad = new Uint8Array(fullVless);
  bad[21] = 99;
  assert.equal(tryParseProtocolHeader(bad).status, "invalid");
});

test("XHTTP subscription generator strips trailing dots, uses clean query-free path, and supports ?xhttp=1", async () => {
  const { linkedPanelHost } = await import("../../direct-lover-source/src/subs/transformers.js");
  const { buildUriProfile } = await import("../../direct-lover-source/src/subs/generators.js");
  const { state } = await import("../../direct-lover-source/src/config.js");

  assert.equal(linkedPanelHost("https://will.owlworker.ccwu.cc./path"), "will.owlworker.ccwu.cc");
  assert.equal(linkedPanelHost("will.owlworker.ccwu.cc."), "will.owlworker.ccwu.cc");

  state.activeDeviceId = "556032bf-5e2b-b9c4-de50-262e00000000";
  state.sysConfig.mode = "alpha";
  state.sysConfig.socketPorts = "443";
  state.sysConfig.cleanIps = "192.0.54.95";
  state.sysConfig.fakeConfigs = [];

  // Default XHTTP mode
  const buildUri = buildUriProfile as (
    hostName: string,
    targetSub?: string | null,
    allowInsecure?: boolean,
    transportOverride?: string | null,
    includeXhttp?: boolean,
  ) => Promise<string>;
  const xhttpOut = await buildUri("will.owlworker.ccwu.cc.", null, false, "xhttp", false);
  const xLines = xhttpOut.split("\n").filter(Boolean);
  assert.equal(xLines.length, 1);
  assert.match(xLines[0], /sni=will\.owlworker\.ccwu\.cc&/);
  assert.match(xLines[0], /host=will\.owlworker\.ccwu\.cc&/);
  assert.match(xLines[0], /alpn=h2/);
  assert.match(xLines[0], /type=xhttp&mode=stream-one/);
  assert.match(xLines[0], /path=%2Fapi%2Fv2%2Fevents&/);
  assert.equal(xLines[0].includes("%3Fs%3D"), false);
  assert.equal(xLines[0].endsWith("-XH"), true);

  // WS mode with ?xhttp=1 dual-emit (Final-Direct-Lover-worker-fixed compatibility)
  const dualOut = await buildUri("will.owlworker.ccwu.cc.", null, false, "ws", true);
  const dLines = dualOut.split("\n").filter(Boolean);
  assert.equal(dLines.length, 2);
  assert.match(dLines[0], /type=ws&/);
  assert.match(dLines[1], /type=xhttp&mode=stream-one/);
  assert.equal(dLines[1].endsWith("-XH"), true);
});

test("Final-Direct-Lover XOR string-table forging re-keys _0x_tbl, passes 0/16 audit, and executes live", async () => {
  const fs = await import("fs");
  const path = await import("path");
  const { execFileSync } = await import("child_process");
  const {
    forgeStealthBundle,
    generatePersonalStealthConfig,
    scanBundleSignatures,
    STEALTH_PERSONAS,
  } = await import("./stealthForge.ts");

  const encodedPath = path.resolve(process.cwd(), "public/direct-lover/stealth-template-encoded.js");
  const template = fs.readFileSync(encodedPath, "utf8");
  const origKey = Number(template.match(/const _0x_key = (\d+);/)?.[1]);
  assert.ok(Number.isFinite(origKey) && origKey > 0);

  const cfg = {
    ...generatePersonalStealthConfig(STEALTH_PERSONAS[1]),
    brandName: "Aurora Telemetry Mesh",
    apiRoute: "adm-z9x8k2",
    wsPath: "v3/metrics/pipe",
    dbBinding: "AURORA_D1",
    buildSalt: "salt-aurora-991",
    bundleFormat: "encoded" as const,
  };

  const forged = forgeStealthBundle(template, cfg);
  const newKey = Number(forged.match(/const _0x_key = (\d+);/)?.[1]);
  // _0x_key is now a full 32-bit per-(string,position) keystream seed, not a single XOR byte.
  assert.ok(Number.isFinite(newKey) && newKey >= 0 && newKey <= 0xffffffff);
  assert.notEqual(newKey, origKey, "Each forged XOR build must derive a new XOR key");

  const audit = scanBundleSignatures(forged);
  assert.equal(audit.totalHits, 0, `Unexpected signature hits: ${JSON.stringify(audit.matches)}`);

  // Verify decoded table has zero unreplaced placeholders and contains our custom brand & route
  const tblRaw = forged.match(/const _0x_tbl = (\[[\s\S]*?\]);/)?.[1];
  assert.ok(tblRaw);
  const tbl = JSON.parse(tblRaw) as string[];
  function ks(seed: number, idx: number, i: number): number {
    let h = (seed ^ Math.imul(idx + 1, 0x9e3779b1)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    h = Math.imul(h ^ i, 0x27d4eb2f) >>> 0;
    return (h ^ (h >>> 15)) & 0xff;
  }
  const decodedAll = tbl.map((b64, idx) => {
    if (!b64) return "";
    const buf = Buffer.from(b64, "base64");
    const out = Buffer.alloc(buf.length);
    for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ ks(newKey, idx, i);
    return out.toString("utf8");
  });
  assert.equal(
    decodedAll.some((s) => s.includes("__STEALTH_")),
    false,
    "No __STEALTH_*__ tokens may remain inside decoded _0x_tbl",
  );
  assert.equal(decodedAll.includes("Aurora Telemetry Mesh"), true);
  assert.equal(decodedAll.includes("adm-z9x8k2"), true);
  assert.equal(decodedAll.includes("AURORA_D1"), true);

  // Syntax-check via Node and execute /health on the actual XOR-encoded ESM bundle
  const tmpFile = path.join("/tmp", `test_forged_xor_${Date.now()}.mjs`);
  const runtimeCode = forged.replace(
    /import\s*\{\s*connect\s+as\s+([A-Za-z0-9_$]+)\s*\}\s*from\s*["']cloudflare:sockets["'];?/g,
    "const $1 = () => { throw new Error('mock socket'); };",
  );
  fs.writeFileSync(tmpFile, runtimeCode, "utf8");
  try {
    execFileSync(process.execPath, ["--check", tmpFile]);
    const mod = await import(`file://${tmpFile}`);
    const worker = mod.default;
    assert.equal(typeof worker?.fetch, "function");

    const healthRes = await worker.fetch(
      new Request("https://aurora.example.com/health"),
      {},
      { waitUntil: () => {} },
    );
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.service, "Aurora Telemetry Mesh");
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test("GitHub Pages 1-Click Kit & ZIP archive include safe index.html, worker.js, and workflow", async () => {
  const { generatePersonalStealthConfig, STEALTH_PERSONAS } = await import("./stealthForge.ts");
  const { buildGithubPagesKitEntries, buildGithubPagesKitZip } = await import(
    "./githubPagesKit.ts"
  );

  const cfg = {
    ...generatePersonalStealthConfig(STEALTH_PERSONAS[0]),
    workerName: "kestrel-demo-01",
    dbBinding: "ASSET_DB",
    apiRoute: "ops-k7m9",
  };
  const fakeWorker = "export default { fetch() { return new Response('ok'); } };";
  const entries = buildGithubPagesKitEntries(cfg, fakeWorker);
  const paths = entries.map((e) => e.path);

  assert.deepEqual(paths, [
    "index.html",
    "worker.js",
    "_worker.js",
    "_routes.json",
    "wrangler.toml",
    ".github/workflows/deploy.yml",
    "README.md",
  ]);

  const indexHtml = String(entries.find((e) => e.path === "index.html")?.content || "");
  assert.equal(indexHtml.includes('fetch("./worker.js")'), true);
  assert.equal(indexHtml.includes("innerHTML"), false, "index.html must avoid innerHTML sinks");

  const workflow = String(
    entries.find((e) => e.path === ".github/workflows/deploy.yml")?.content || "",
  );
  assert.equal(workflow.includes("CLOUDFLARE_API_TOKEN"), true);
  assert.equal(workflow.includes('D1_BINDING: "ASSET_DB"'), true);

  const zipBytes = buildGithubPagesKitZip(cfg, fakeWorker);
  // ZIP Local File Header magic PK\x03\x04
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);
  // ZIP End of Central Directory magic PK\x05\x06 at tail - 22
  const eocdOffset = zipBytes.length - 22;
  assert.equal(zipBytes[eocdOffset], 0x50);
  assert.equal(zipBytes[eocdOffset + 1], 0x4b);
  assert.equal(zipBytes[eocdOffset + 2], 0x05);
  assert.equal(zipBytes[eocdOffset + 3], 0x06);
});

test("cloudflareDeployClient runs full Worker deploy in browser/relay mode and validates HTTPS base URL", async () => {
  const {
    normalizeApiBaseUrl,
    deployCloudflareInBrowser,
    DEFAULT_CF_API_BASE,
  } = await import("./cloudflareDeployClient.ts");

  assert.equal(normalizeApiBaseUrl(""), DEFAULT_CF_API_BASE);
  assert.equal(
    normalizeApiBaseUrl("https://cf-relay.demo.workers.dev/"),
    "https://cf-relay.demo.workers.dev",
  );
  assert.throws(() => normalizeApiBaseUrl("http://insecure.example.com"));

  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method || "GET";
    calls.push(`${method} ${u}`);
    if (u.endsWith("/accounts/0123456789abcdef0123456789abcdef")) {
      return new Response(JSON.stringify({ success: true, result: { name: "Demo Acct" } }));
    }
    if (u.includes("/d1/database") && method === "GET") {
      return new Response(JSON.stringify({ success: true, result: [] }));
    }
    if (u.includes("/d1/database") && method === "POST") {
      return new Response(
        JSON.stringify({ success: true, result: { uuid: "d1-uuid-9999", name: "demo-db" } }),
      );
    }
    if (u.includes("/workers/scripts/demo-worker/subdomain") && method === "POST") {
      return new Response(JSON.stringify({ success: true, result: { enabled: true } }));
    }
    if (u.includes("/workers/scripts/demo-worker") && method === "PUT") {
      return new Response(JSON.stringify({ success: true, result: { id: "demo-worker" } }));
    }
    if (u.endsWith("/workers/subdomain")) {
      return new Response(JSON.stringify({ success: true, result: { subdomain: "myedge" } }));
    }
    return new Response(JSON.stringify({ success: false }), { status: 404 });
  }) as typeof fetch;

  try {
    const out = await deployCloudflareInBrowser({
      accountId: "0123456789abcdef0123456789abcdef",
      apiToken: "cf-test-token-123456",
      target: "worker",
      workerName: "demo-worker",
      d1Name: "demo-db",
      dbBinding: "ASSET_DB",
      apiRoute: "ops-route9",
      workerCode: "export default { fetch() { return new Response('ok'); } };",
      apiBaseUrl: "https://cf-relay.demo.workers.dev",
    });

    assert.equal(out.ok, true);
    if (out.ok) {
      assert.equal(out.result.databaseId, "d1-uuid-9999");
      assert.equal(out.result.rootUrl, "https://demo-worker.myedge.workers.dev");
      assert.equal(out.result.dashboardUrl, "https://demo-worker.myedge.workers.dev/ops-route9");
      assert.equal(
        out.result.xhttpSubUrl,
        "https://demo-worker.myedge.workers.dev/ops-route9?transport=xhttp&xhttp=1",
      );
    }
    assert.equal(calls.length, 6);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("formatConnectHost brackets bare IPv6 for workerd connect() and extractIpv6FromDoh extracts AAAA records", async () => {
  const { formatConnectHost, extractIpv6FromDoh } = await import(
    "../../direct-lover-source/src/netUtils.js"
  );

  assert.equal(formatConnectHost("2001:db8::1"), "[2001:db8::1]");
  assert.equal(formatConnectHost("[2001:db8::1]"), "[2001:db8::1]");
  assert.equal(formatConnectHost("1.1.1.1"), "1.1.1.1");
  assert.equal(formatConnectHost("www.google.com"), "www.google.com");

  const cnameThenAaaa = extractIpv6FromDoh({
    Status: 0,
    Answer: [
      { type: 5, data: "dualstack.example.net." },
      { type: 28, data: "2606:2800:220:1:248:1893:25c8:1946" },
    ],
  });
  assert.equal(cnameThenAaaa.ipv6, "2606:2800:220:1:248:1893:25c8:1946");
  assert.equal(cnameThenAaaa.noAAAARecord, false);

  const ipv4Only = extractIpv6FromDoh({ Status: 0, Answer: [] });
  assert.equal(ipv4Only.ipv6, null);
  assert.equal(ipv4Only.noAAAARecord, true);
});

test("Forged XOR worker enforces [IPv6] brackets, IPv4-only, IPv6-only, Only Proxy, and injects 3 panel toggles", async () => {
  const fs = await import("fs");
  const path = await import("path");
  const {
    forgeStealthBundle,
    generatePersonalStealthConfig,
    scanBundleSignatures,
    STEALTH_PERSONAS,
  } = await import("./stealthForge.ts");

  const compactTpl = fs.readFileSync(
    path.resolve(process.cwd(), "public/direct-lover/stealth-template.js"),
    "utf8",
  );
  const encodedTpl = fs.readFileSync(
    path.resolve(process.cwd(), "public/direct-lover/stealth-template-encoded.js"),
    "utf8",
  );

  const cfg = {
    ...generatePersonalStealthConfig(STEALTH_PERSONAS[0]),
    apiRoute: "ops-route88",
    masterKey: "TestKey#8899",
    wsPath: "api/v2/events",
    dbBinding: "ASSET_DB",
    bundleFormat: "encoded" as const,
  };

  assert.equal(scanBundleSignatures(forgeStealthBundle(compactTpl, cfg)).totalHits, 0);
  const forgedEncoded = forgeStealthBundle(encodedTpl, cfg);
  assert.equal(scanBundleSignatures(forgedEncoded).totalHits, 0);

  // Build a mock runtime around the live forged XOR-encoded worker capturing every connect() hostname
  const tmpFile = path.join("/tmp", `test_egress_modes_${Date.now()}.mjs`);
  const runtimeCode = forgedEncoded.replace(
    /import\s*\{\s*connect\s+as\s+([A-Za-z0-9_$]+)\s*\}\s*from\s*["']cloudflare:sockets["'];?/g,
    "const $1 = (...args) => globalThis.__mockConnect(...args);",
  );
  fs.writeFileSync(tmpFile, runtimeCode, "utf8");

  const dialLog: Array<{ hostname: string; port: number }> = [];
  const originalFetch = globalThis.fetch;

  (globalThis as Record<string, unknown>).__mockConnect = (opts: { hostname: string; port: number }) => {
    dialLog.push({ hostname: opts.hostname, port: opts.port });
    return {
      opened: Promise.resolve(),
      readable: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("OK"));
          c.close();
        },
      }),
      writable: new WritableStream({ write() {} }),
      close() {},
    };
  };

  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u.includes("dashboard.html")) {
      return new Response(
        '<html><body><div><textarea id="cfg-relay"></textarea><label><input id="cfg-direct-configs" type="checkbox"></label></div></body></html>',
      );
    }
    if (u.includes("type=AAAA")) {
      return new Response(
        JSON.stringify({ Status: 0, Answer: [{ type: 28, data: "2606:2800:220:1:248:1893:25c8:1946" }] }),
      );
    }
    if (u.includes("type=A")) {
      return new Response(
        JSON.stringify({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] }),
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const makeVlessIpv6Frame = (uuidHex: string) => {
    const out = new Uint8Array(1 + 16 + 1 + 1 + 2 + 1 + 16 + 2);
    let p = 0;
    out[p++] = 0x00;
    for (let i = 0; i < 16; i++) out[p++] = parseInt(uuidHex.slice(i * 2, i * 2 + 2), 16);
    out[p++] = 0; // optLen
    out[p++] = 1; // TCP
    out[p++] = 0x01; out[p++] = 0xbb; // 443
    out[p++] = 3; // IPv6 (2001:0db8:0000:0000:0000:0000:0000:0001)
    const ipv6Bytes = [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
    out.set(ipv6Bytes, p); p += 16;
    out[p++] = 0x48; out[p++] = 0x49;
    return out;
  };

  const makeVlessDomainFrame = (uuidHex: string, domain: string) => {
    const domBytes = new TextEncoder().encode(domain);
    const out = new Uint8Array(1 + 16 + 1 + 1 + 2 + 1 + 1 + domBytes.length + 2);
    let p = 0;
    out[p++] = 0x00;
    for (let i = 0; i < 16; i++) out[p++] = parseInt(uuidHex.slice(i * 2, i * 2 + 2), 16);
    out[p++] = 0;
    out[p++] = 1;
    out[p++] = 0x01; out[p++] = 0xbb;
    out[p++] = 2; // domain
    out[p++] = domBytes.length;
    out.set(domBytes, p); p += domBytes.length;
    out[p++] = 0x48; out[p++] = 0x49;
    return out;
  };

  try {
    const mod = await import(`file://${tmpFile}`);
    const worker = mod.default;
    const waitTasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (pr: Promise<unknown>) => waitTasks.push(pr) };

    // 1. Verify /dash injects the 3 toggles (Allow IPv4, Allow IPv6, Only Proxy) with explanations
    const dashRes = await worker.fetch(
      new Request("https://edge.example.com/ops-route88/dash"),
      {},
      ctx,
    );
    assert.equal(dashRes.status, 200);
    const dashHtml = await dashRes.text();
    assert.equal(dashHtml.includes("cfg-allow-ipv4"), true);
    assert.equal(dashHtml.includes("cfg-allow-ipv6"), true);
    assert.equal(dashHtml.includes("cfg-only-proxy"), true);
    assert.equal(dashHtml.includes("Allow IPv4"), true);
    assert.equal(dashHtml.includes("Allow IPv6"), true);
    assert.equal(dashHtml.includes("Only Proxy"), true);

    // Authenticate to get the active default UUID
    const authRes = await worker.fetch(
      new Request("https://edge.example.com/ops-route88/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "TestKey#8899" }),
      }),
      {},
      ctx,
    );
    const authData = await authRes.json();
    assert.equal(authData.success, true);
    const uuidHex = String(authData.deviceId).replace(/-/g, "").toLowerCase();

    const syncConfig = async (patch: Record<string, unknown>) => {
      const r = await worker.fetch(
        new Request("https://edge.example.com/ops-route88/api/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: "TestKey#8899", config: patch }),
        }),
        {},
        ctx,
      );
      assert.equal(r.status, 200);
    };

    const runXhttp = async (frame: Uint8Array) => {
      waitTasks.length = 0;
      const body = new ReadableStream({
        start(c) {
          c.enqueue(frame);
          c.close();
        },
      });
      const res = await worker.fetch(
        new Request("https://edge.example.com/api/v2/events", {
          method: "POST",
          body,
          // @ts-expect-error Node fetch duplex option
          duplex: "half",
        }),
        {},
        ctx,
      );
      await res.arrayBuffer();
      await Promise.allSettled(waitTasks);
    };

    // 2. Dual-stack (default): ForceIPv6 raw IPv6 target MUST be bracketed before connect()
    dialLog.length = 0;
    await runXhttp(makeVlessIpv6Frame(uuidHex));
    assert.equal(dialLog.length, 1);
    assert.equal(dialLog[0].hostname, "[2001:db8:0:0:0:0:0:1]");

    // 3. IPv6-only mode (allowIpv4: false, allowIpv6: true): domain resolves AAAA & connects with []
    await syncConfig({ allowIpv4: false, allowIpv6: true, onlyProxy: false });
    dialLog.length = 0;
    await runXhttp(makeVlessDomainFrame(uuidHex, "example.com"));
    assert.equal(dialLog.length, 1);
    assert.equal(dialLog[0].hostname, "[2606:2800:220:1:248:1893:25c8:1946]");

    // 4. IPv4-only mode (allowIpv4: true, allowIpv6: false): blocks raw IPv6, resolves A for domain
    await syncConfig({ allowIpv4: true, allowIpv6: false, onlyProxy: false });
    dialLog.length = 0;
    await runXhttp(makeVlessIpv6Frame(uuidHex));
    assert.equal(dialLog.length, 0, "Raw IPv6 must be blocked when Allow IPv6 is disabled");

    await runXhttp(makeVlessDomainFrame(uuidHex, "example.com"));
    assert.equal(dialLog.length, 1);
    assert.equal(dialLog[0].hostname, "93.184.216.34");

    // 5. Only Proxy mode (onlyProxy: true): skips direct connect and dials ONLY configured Proxy IP (bracketed if IPv6)
    await syncConfig({
      allowIpv4: true,
      allowIpv6: true,
      onlyProxy: true,
      backupRelay: "2001:db8:cafe::10",
    });
    dialLog.length = 0;
    await runXhttp(makeVlessDomainFrame(uuidHex, "example.com"));
    assert.equal(dialLog.length, 1, "Only Proxy must skip direct connect completely");
    assert.equal(dialLog[0].hostname, "[2001:db8:cafe::10]");
  } finally {
    globalThis.fetch = originalFetch;
    delete (globalThis as Record<string, unknown>).__mockConnect;
    fs.rmSync(tmpFile, { force: true });
  }
});





