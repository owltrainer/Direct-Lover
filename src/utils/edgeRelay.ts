// Standalone "Edge Relay" forge: new names + a new, randomized multi-byte
// XOR key and ciphertext on every build. The backend hostname is baked
// into the code (not sent to Cloudflare as a binding), as requested.
const A = "abcdefghijklmnopqrstuvwxyz";

function randBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function rnd(n: number): string {
  return Array.from(randBytes(n), (x) => A[x % A.length]).join("");
}

export function isHostname(h: string): boolean {
  return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(h);
}

// Multi-byte XOR, random key length (12-20 bytes) and random bytes each
// build. Key and ciphertext are both random per build, so there is no
// static signature to fingerprint across deploys.
function xorEncode(plain: string, key: number[]): string {
  let bin = "";
  for (let i = 0; i < plain.length; i++) {
    bin += String.fromCharCode(plain.charCodeAt(i) ^ key[i % key.length]);
  }
  // btoa needs a binary string; plain hostnames are ASCII so this is safe.
  return btoa(bin);
}

// Optional path lock. Returns "" for "no restriction" (empty or "/"),
// null if the value is not a usable path, otherwise the path without a
// trailing slash. ASCII only, so it is safe for btoa/XOR below.
export function normalizePath(p: string): string | null {
  const t = p.trim();
  if (!t || t === "/") return "";
  if (t.length > 200 || !/^\/[A-Za-z0-9._~\/-]*$/.test(t)) return null;
  const n = t.replace(/\/+$/, "");
  return n || "";
}

function keyExpr(key: number[]): string {
  // Split across two expressions so it is not one contiguous literal.
  const mid = Math.max(1, Math.floor(key.length / 2));
  return `[${key.slice(0, mid).join(",")}].concat([${key.slice(mid).join(",")}])`;
}

// Only the hostname is rewritten. Protocol, port and path are left exactly
// as the incoming request has them (Cloudflare Tunnel on the backend accepts
// whatever port the user opens there), so nothing here remaps ports or
// rewrites paths. With a path lock, requests outside that path (and its
// sub-paths, which xhttp needs) get a 404 instead of reaching the backend.
export function forgeRelay(hostname: string, path = "") {
  const keyLen = 12 + Math.floor(Math.random() * 9); // 12..20
  const key = Array.from(randBytes(keyLen));
  const cipher = xorEncode(hostname, key);

  const lock = path ? normalizePath(path) : "";
  if (lock === null) throw new Error("Invalid path.");

  const [fn, req, env, url, opt, dec, kArr, cArr, pkArr, pcArr, pv] = Array.from(
    { length: 11 },
    () => "_" + rnd(6),
  );

  const fields = [`method: ${req}.method`, `headers: ${req}.headers`, `redirect: "manual"`]
    .sort(() => Math.random() - 0.5)
    .join(", ");

  // The path (when set) is XOR-encoded too, with its own random key, so
  // neither the hostname nor the path appears in plain text in the code.
  let pathDecl = "";
  let pathCheck = "";
  if (lock) {
    const pKey = Array.from(randBytes(12 + Math.floor(Math.random() * 9)));
    pathDecl = `const ${pkArr} = ${keyExpr(pKey)};\nconst ${pcArr} = "${xorEncode(lock, pKey)}";\n`;
    pathCheck =
      `  const ${pv} = ${dec}(${pcArr}, ${pkArr});\n` +
      `  if (${url}.pathname !== ${pv} && !${url}.pathname.startsWith(${pv} + "/")) {\n` +
      `    return new Response("Not found", { status: 404 });\n` +
      `  }\n`;
  }

  const code = `const ${kArr} = ${keyExpr(key)};
const ${cArr} = "${cipher}";
${pathDecl}function ${dec}(s, k) {
  const b = atob(s);
  let r = "";
  for (let i = 0; i < b.length; i++) r += String.fromCharCode(b.charCodeAt(i) ^ k[i % k.length]);
  return r;
}
async function ${fn}(${req}, ${env}) {
  const ${url} = new URL(${req}.url);
${pathCheck}  ${url}.hostname = ${dec}(${cArr}, ${kArr});
  const ${opt} = { ${fields} };
  if (${req}.body) {
    ${opt}.body = ${req}.body;
    ${opt}.duplex = "half";
  }
  return fetch(new Request(${url}.toString(), ${opt}));
}
export default { fetch: ${fn} };
`;
  return { code };
}
