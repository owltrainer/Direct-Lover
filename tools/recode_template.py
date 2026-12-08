#!/usr/bin/env python3
"""
Re-encode a worker_convertor.py output (single-byte XOR, period 11) into the per-string keystream
format that src/utils/stealthForge.ts expects (32-bit _0x_key, _0x_ks decoder).

usage: python3 recode_template.py IN.js OUT.js [seed]
"""
import re, sys, json, base64, random

M = 0xFFFFFFFF
def imul(a, b): return (a * b) & M

def ks(seed, idx, i):
    h = (seed ^ imul(idx + 1, 0x9E3779B1)) & M
    h = imul(h ^ (h >> 16), 0x45D9F3B)
    h = imul(h ^ (h >> 16), 0x45D9F3B)
    h = (h ^ (h >> 16)) & M
    h = imul(h ^ i, 0x27D4EB2F)
    return (h ^ (h >> 15)) & 0xFF

DECODER = '''const _0x_cache = new Map();
function _0x_ks(seed, idx, i) {
  let h = (seed ^ Math.imul(idx + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h ^ i, 0x27d4eb2f) >>> 0;
  return (h ^ (h >>> 15)) & 0xff;
}
function func_dec(idx) {
  let val = _0x_cache.get(idx);
  if (val !== undefined) return val;
  const bin = atob(_0x_tbl[idx]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i) ^ _0x_ks(_0x_key, idx, i);
  }
  val = new TextDecoder().decode(bytes);
  _0x_cache.set(idx, val);
  return val;
}
'''

def main():
    src, dst = sys.argv[1], sys.argv[2]
    seed = int(sys.argv[3]) if len(sys.argv) > 3 else random.SystemRandom().getrandbits(32)
    code = open(src, encoding="utf-8").read()
    km = re.search(r"const _0x_key = (\d+);", code)
    tm = re.search(r"const _0x_tbl = (\[[\s\S]*?\]);\n", code)
    dm = re.search(r"const _0x_cache = new Map\(\);\nfunction func_dec\(idx\) \{[\s\S]*?\n\}\n", code)
    if not (km and tm and dm):
        sys.exit("input is not in worker_convertor period-11 format")
    old_key = int(km.group(1))
    table = json.loads(tm.group(1))
    plain = []
    for e in table:
        raw = base64.b64decode(e)
        plain.append(bytes(raw[i] ^ (old_key ^ (i % 11)) & 0xFF for i in range(len(raw))))
    new_table = []
    for idx, b in enumerate(plain):
        out = bytes(b[i] ^ ks(seed, idx, i) for i in range(len(b)))
        new_table.append(base64.b64encode(out).decode())
    out = code[:km.start()] + f"const _0x_key = {seed};" + code[km.end():tm.start()] \
        + "const _0x_tbl = " + json.dumps(new_table, separators=(",", ",")) + ";\n" \
        + DECODER + code[dm.end():]
    open(dst, "w", encoding="utf-8").write(out)
    print(f"ok: {len(table)} strings re-encoded, seed {seed}")

main()
