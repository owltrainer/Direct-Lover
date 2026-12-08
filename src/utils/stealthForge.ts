export type BundleFormat = "encoded" | "compact";

export interface StealthProfileConfig {
  brandName: string;
  tagline: string;
  workerName: string;
  apiRoute: string;
  masterKey: string;
  wsPath: string;
  dbBinding: string;
  dbName: string;
  dbId: string;
  kvTable: string;
  keyPrefix: string;
  decoyMode: "static" | "proxy";
  decoyUrl: string;
  buildSalt: string;
  /** Optional explicit 32-bit XOR seed. When set (and different from the template's), it is used as-is. */
  xorSeed?: number;
  transport: "xhttp" | "ws";
  bundleFormat: BundleFormat;
}

export interface StealthPersona {
  id: string;
  label: string;
  brandName: string;
  tagline: string;
  workerPrefix: string;
  wsPath: string;
  dbBinding: string;
  decoyUrl: string;
}

export const STEALTH_PERSONAS: StealthPersona[] = [
  {
    id: "kestrel-cdn",
    label: "Static Asset CDN",
    brandName: "Kestrel Edge Assets",
    tagline: "Regional static delivery and cache status node",
    workerPrefix: "kestrel-assets",
    wsPath: "api/v2/events",
    dbBinding: "ASSET_DB",
    decoyUrl: "https://www.cloudflarestatus.com",
  },
  {
    id: "nordic-weather",
    label: "Weather Telemetry",
    brandName: "Fjord Weather Feed",
    tagline: "Low-latency meteorological sensor ingestion endpoint",
    workerPrefix: "fjord-metrics",
    wsPath: "v1/telemetry/stream",
    dbBinding: "SENSOR_STORE",
    decoyUrl: "https://www.yr.no",
  },
  {
    id: "verve-docs",
    label: "Developer Docs Mirror",
    brandName: "Verve Docs Mirror",
    tagline: "Read-only documentation edge mirror and health check",
    workerPrefix: "verve-docs",
    wsPath: "realtime/sync",
    dbBinding: "DOCS_KV",
    decoyUrl: "https://developer.mozilla.org",
  },
  {
    id: "solis-media",
    label: "Media Thumbnail Worker",
    brandName: "Solis Image Edge",
    tagline: "Automated WebP resize and edge cache distribution",
    workerPrefix: "solis-media",
    wsPath: "media/v2/live",
    dbBinding: "MEDIA_STATE",
    decoyUrl: "https://httpbin.org",
  },
];

export const SIGNATURE_PATTERNS: { id: string; label: string; regex: RegExp }[] = [
  { id: "direct-lover", label: "direct-lover", regex: /direct[-_ ]?lover/gi },
  { id: "itsyebekhe", label: "itsyebekhe", regex: /itsyebekhe/gi },
  { id: "vless", label: "vless", regex: /vless/gi },
  { id: "trojan", label: "trojan", regex: /trojan/gi },
  { id: "clash", label: "clash", regex: /clash/gi },
  { id: "singbox", label: "sing-box / singbox", regex: /sing-?box/gi },
  { id: "v2ray", label: "v2ray", regex: /v2ray/gi },
  { id: "hiddify", label: "hiddify", regex: /hiddify/gi },
  { id: "mihomo", label: "mihomo", regex: /mihomo/gi },
  { id: "shadowrocket", label: "shadowrocket", regex: /shadowrocket/gi },
  { id: "streisand", label: "streisand", regex: /streisand/gi },
  { id: "proxyip", label: "proxyip", regex: /proxyip/gi },
  { id: "iot_db", label: "IOT_DB", regex: /IOT_DB/g },
  { id: "kv_store", label: "kv_store", regex: /kv_store/g },
  { id: "ubuntu", label: "ubuntu.com", regex: /ubuntu\.com/gi },
  { id: "docker", label: "docker.com", regex: /docker\.com/gi },
];

export interface SignatureScanResult {
  totalHits: number;
  checkedCount: number;
  matches: { id: string; label: string; count: number }[];
}

function randomToken(length: number, alphabet = "abcdefghjkmnpqrstuvwxyz23456789"): string {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function generatePersonalStealthConfig(persona?: StealthPersona): StealthProfileConfig {
  const chosen =
    persona || STEALTH_PERSONAS[Math.floor(Math.random() * STEALTH_PERSONAS.length)];
  const suffix = randomToken(4);
  const routeSeg = `${randomToken(3)}-${randomToken(7)}`;
  const key = `${randomToken(4, "ABCDEFGHJKLMNPQRSTUVWXYZ")}${randomToken(4, "23456789")}-${randomToken(6)}`;
  const tableSuffix = randomToken(4, "abcdef0123456789");
  const prefix = `${randomToken(3, "abcdefghjkmnpqrstuvwxyz")}_`;
  const salt = `${randomToken(4)}-${randomToken(8, "abcdef0123456789")}-${randomToken(4)}`;

  return {
    brandName: chosen.brandName,
    tagline: chosen.tagline,
    workerName: `${chosen.workerPrefix}-${suffix}`,
    apiRoute: routeSeg,
    masterKey: key,
    wsPath: chosen.wsPath,
    dbBinding: chosen.dbBinding,
    dbName: `${chosen.workerPrefix}-db-${suffix}`,
    dbId: "",
    kvTable: `edge_kv_${tableSuffix}`,
    keyPrefix: prefix,
    decoyMode: "static",
    decoyUrl: chosen.decoyUrl,
    buildSalt: salt,
    transport: "xhttp",
    bundleFormat: "encoded",
  };
}

/**
 * Fresh randomness for the next build: a new 32-bit XOR keystream seed plus a new build salt (which also
 * renames the polymorphic salt constant). Route, master key, names and bindings are left untouched, so an
 * already deployed worker keeps working while the next deploy ships completely different bytes.
 */
export function rotateXorMaterial(config: StealthProfileConfig): StealthProfileConfig {
  const seedBytes = new Uint32Array(1);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(seedBytes);
  else seedBytes[0] = Math.floor(Math.random() * 0xffffffff);
  const salt = `${randomToken(4)}-${randomToken(8, "abcdef0123456789")}-${randomToken(4)}`;
  return { ...config, xorSeed: seedBytes[0] >>> 0, buildSalt: salt };
}

export function sanitizeIdentifier(raw: string, fallback: string, upper = false): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_]/g, "_");
  if (!cleaned || !/^[a-zA-Z_]/.test(cleaned)) return fallback;
  const trimmed = cleaned.slice(0, 40);
  return upper ? trimmed.toUpperCase() : trimmed.toLowerCase();
}

export function sanitizeRouteSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^a-zA-Z0-9._-]/g, "");
  return cleaned || fallback;
}

export function sanitizeWsPath(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^a-zA-Z0-9/._-]/g, "");
  return cleaned || fallback;
}

function escapeJsDoubleQuoted(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "")
    .replace(/\n/g, " ");
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

// Per-(seed, string-index, byte-position) keystream: unlike a repeating single-byte XOR, no two
// bytes of the whole table ever reuse the same keystream byte at the same stream offset, which
// defeats period-based and cross-string frequency analysis of the encoded table.
function xorKeystreamByte(seed: number, idx: number, i: number): number {
  let h = (seed ^ Math.imul(idx + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h ^ i, 0x27d4eb2f) >>> 0;
  return (h ^ (h >>> 15)) & 0xff;
}

function xorDecodeEntry(b64: string, key: number, idx: number): string {
  if (!b64) return "";
  const bytes = base64ToBytes(b64);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i] ^ xorKeystreamByte(key, idx, i);
  }
  return new TextDecoder().decode(out);
}

function xorEncodeEntry(text: string, key: number, idx: number): string {
  const bytes = new TextEncoder().encode(text);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i] ^ xorKeystreamByte(key, idx, i);
  }
  return bytesToBase64(out);
}

function deriveXorKey(salt: string, oldKey: number): number {
  let hash = 2166136261;
  for (let i = 0; i < salt.length; i++) {
    hash ^= salt.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  // Full 32-bit seed space (not a single XOR byte): re-keying changes every entry's whole
  // keystream, not just one repeating byte.
  let candidate = (hash ^ 0x9e3779b9) >>> 0;
  if (candidate === oldKey) candidate = (candidate + 0x2545f491) >>> 0;
  return candidate;
}

/**
 * Injects the user's personal stealth identity into either:
 * 1. The Final-Direct-Lover-style XOR string-table encoded template (re-keying the entire
 *    `_0x_tbl` with a fresh per-build XOR key so every build has unique bytes and 0 static hits), or
 * 2. The compact pre-minified ESM Worker template.
 */
export function forgeStealthBundle(
  templateCode: string,
  config: StealthProfileConfig,
): string {
  const rawBrand = config.brandName.trim() || "Edge Service";
  const rawTagline = config.tagline.trim() || "Regional static delivery node";
  const rawRoute = sanitizeRouteSegment(config.apiRoute, "v2-edge9x");
  const rawKey = config.masterKey.trim() || "Edge#9482!Key";
  const rawWsPath = sanitizeWsPath(config.wsPath, "api/v2/events");
  const rawBinding = sanitizeIdentifier(config.dbBinding, "EDGE_DB", true);
  const rawTable = sanitizeIdentifier(config.kvTable, "edge_state_v2", false);
  const rawPrefix = sanitizeIdentifier(config.keyPrefix, "edg_", false).replace(/_?$/, "_");
  const rawDecoyMode = config.decoyMode === "proxy" ? "proxy" : "static";
  const rawDecoyUrl = config.decoyUrl.trim() || "https://www.cloudflarestatus.com";
  const rawSalt = config.buildSalt.trim() || "edg-salt-01";
  const rawTransport = config.transport === "ws" ? "ws" : "xhttp";

  const keyRegex = /const _0x_key = (\d+);/;
  const tblRegex = /const _0x_tbl = (\[[\s\S]*?\]);/;
  const keyMatch = templateCode.match(keyRegex);
  const tblMatch = templateCode.match(tblRegex);

  if (keyMatch && tblMatch) {
    const oldKey = Number(keyMatch[1]);
    const oldTable = JSON.parse(tblMatch[1]) as string[];
    const explicitSeed =
      typeof config.xorSeed === "number" && Number.isFinite(config.xorSeed) ? config.xorSeed >>> 0 : null;
    const newKey =
      explicitSeed !== null && explicitSeed !== oldKey
        ? explicitSeed
        : deriveXorKey(`${rawSalt}:${rawRoute}:${rawBinding}`, oldKey);

    const rawReplacements: Record<string, string> = {
      __STEALTH_BRAND__: rawBrand,
      __STEALTH_TAGLINE__: rawTagline,
      __STEALTH_API_ROUTE__: rawRoute,
      __STEALTH_MASTER_KEY__: rawKey,
      __STEALTH_WS_PATH__: rawWsPath,
      __STEALTH_DB_BINDING__: rawBinding,
      __STEALTH_KV_TABLE__: rawTable,
      __STEALTH_KEY_PREFIX__: rawPrefix,
      __STEALTH_DECOY_MODE__: rawDecoyMode,
      __STEALTH_DECOY_URL__: rawDecoyUrl,
      __STEALTH_BUILD_SALT__: rawSalt,
      __STEALTH_TRANSPORT__: rawTransport,
    };

    const newTable = oldTable.map((entry, idx) => {
      let decoded = xorDecodeEntry(entry, oldKey, idx);
      if (decoded.includes("__STEALTH_")) {
        for (const [token, value] of Object.entries(rawReplacements)) {
          if (decoded.includes(token)) {
            decoded = decoded.split(token).join(value);
          }
        }
      }
      return xorEncodeEntry(decoded, newKey, idx);
    });

    const saltIdent = `_${rawSalt.replace(/[^a-zA-Z0-9]/g, "").slice(0, 14) || "b0"}`;
    const safeSalt = escapeJsDoubleQuoted(rawSalt);
    let output = templateCode.replace(
      keyRegex,
      `const ${saltIdent} = "${safeSalt}";\nconst _0x_key = ${newKey};`,
    );
    output = output.replace(tblRegex, `const _0x_tbl = ${JSON.stringify(newTable)};`);
    return output;
  }

  const safeBrand = escapeJsDoubleQuoted(rawBrand);
  const safeTagline = escapeJsDoubleQuoted(rawTagline);
  const safeRoute = escapeJsDoubleQuoted(rawRoute);
  const safeKey = escapeJsDoubleQuoted(rawKey);
  const safeWsPath = escapeJsDoubleQuoted(rawWsPath);
  const safeBinding = escapeJsDoubleQuoted(rawBinding);
  const safeTable = escapeJsDoubleQuoted(rawTable);
  const safePrefix = escapeJsDoubleQuoted(rawPrefix);
  const safeDecoyMode = rawDecoyMode;
  const safeDecoyUrl = escapeJsDoubleQuoted(rawDecoyUrl);
  const safeSalt = escapeJsDoubleQuoted(rawSalt);
  const safeTransport = rawTransport;

  const replacements: Record<string, string> = {
    __STEALTH_BRAND__: safeBrand,
    __STEALTH_TAGLINE__: safeTagline,
    __STEALTH_API_ROUTE__: safeRoute,
    __STEALTH_MASTER_KEY__: safeKey,
    __STEALTH_WS_PATH__: safeWsPath,
    __STEALTH_DB_BINDING__: safeBinding,
    __STEALTH_KV_TABLE__: safeTable,
    __STEALTH_KEY_PREFIX__: safePrefix,
    __STEALTH_DECOY_MODE__: safeDecoyMode,
    __STEALTH_DECOY_URL__: safeDecoyUrl,
    __STEALTH_BUILD_SALT__: safeSalt,
    __STEALTH_TRANSPORT__: safeTransport,
  };

  let output = templateCode;
  for (const [token, value] of Object.entries(replacements)) {
    output = output.split(token).join(value);
  }

  // Unique polymorphic build constant so every forged worker has a distinct SHA-256 & AST tail
  const saltIdent = `_${safeSalt.replace(/[^a-zA-Z0-9]/g, "").slice(0, 14) || "b0"}`;
  return `const ${saltIdent}="${safeSalt}";\n${output}`;
}

export function scanBundleSignatures(code: string): SignatureScanResult {
  const matches: { id: string; label: string; count: number }[] = [];
  let totalHits = 0;
  for (const pat of SIGNATURE_PATTERNS) {
    const found = code.match(pat.regex);
    const count = found ? found.length : 0;
    if (count > 0) {
      totalHits += count;
      matches.push({ id: pat.id, label: pat.label, count });
    }
  }
  return {
    totalHits,
    checkedCount: SIGNATURE_PATTERNS.length,
    matches,
  };
}

export async function sha256ShortHex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return "unavailable";
}
