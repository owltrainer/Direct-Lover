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

// Only the hostname is rewritten. Protocol and port are left exactly as
// the incoming request has them (Cloudflare Tunnel on the backend accepts
// whatever port the user opens there), so nothing here restricts or
// remaps ports.
export function forgeRelay(hostname: string) {
  const keyLen = 12 + Math.floor(Math.random() * 9); // 12..20
  const key = Array.from(randBytes(keyLen));
  const cipher = xorEncode(hostname, key);

  const [fn, req, env, url, opt, dec, kArr, cArr] = Array.from(
    { length: 8 },
    () => "_" + rnd(6),
  );

  // Spread the key array across a couple of expressions so it is not one
  // obvious contiguous "key = [...]" literal.
  const mid = Math.floor(key.length / 2);
  const part1 = key.slice(0, mid);
  const part2 = key.slice(mid);

  const fields = [`method: ${req}.method`, `headers: ${req}.headers`, `redirect: "manual"`]
    .sort(() => Math.random() - 0.5)
    .join(", ");

  const code = `const ${kArr} = [${part1.join(",")}].concat([${part2.join(",")}]);
const ${cArr} = "${cipher}";
function ${dec}(s, k) {
  const b = atob(s);
  let r = "";
  for (let i = 0; i < b.length; i++) r += String.fromCharCode(b.charCodeAt(i) ^ k[i % k.length]);
  return r;
}
async function ${fn}(${req}, ${env}) {
  const ${url} = new URL(${req}.url);
  ${url}.hostname = ${dec}(${cArr}, ${kArr});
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
