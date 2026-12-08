import net from "node:net";
import { Readable, Writable } from "node:stream";
import assert from "node:assert/strict";

// ---- fake cloudflare:sockets over real TCP
globalThis.__connect = ({ hostname, port }) => {
  const host = hostname.replace(/^\[|\]$/g, "");
  const sock = net.connect({ host, port });
  const opened = new Promise((res, rej) => { sock.once("connect", res); sock.once("error", rej); });
  const readable = Readable.toWeb(sock);
  const w = Writable.toWeb(sock);
  // workerd accepts ArrayBuffer writes; Node's adapter wants views -> normalise in the fake only
  const writable = { getWriter() { const g = w.getWriter(); return { write: (c) => g.write(c instanceof ArrayBuffer ? new Uint8Array(c) : c), close: () => g.close(), releaseLock: () => g.releaseLock() }; } };
  return { opened, readable, writable, close: () => sock.destroy() };
};
const echo = net.createServer((s) => s.on("data", (d) => s.write(Buffer.concat([Buffer.from("E:"), d]))));
await new Promise((r) => echo.listen(0, "127.0.0.1", r));
const echoPort = echo.address().port;

// ---- fake DoH
let dohCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).includes("dns-query")) {
    dohCalls.push(String(url));
    const q = new Uint8Array(init.body);
    if (q[12] === 4 && q[13] === 102) return new Response("x", { status: 500 }); // "f" => fail path
    const a = new Uint8Array(q.length + 4); a.set(q); a[2] |= 0x80; a[a.length-4]=1;
    return new Response(a, { status: 200 });
  }
  return realFetch(url, init);
};

const base = new URL("../src", import.meta.url).pathname;
const { state } = await import(base + "/config.js");
const { processXhttpStream } = await import(base + "/tunnel.js");
const { createDohSocket, servfailFor, cloudflareResolverDoh } = await import(base + "/dnsTunnel.js");

state.activeDeviceId = "11111111-2222-3333-4444-555555555555";
const uuid = Buffer.from(state.activeDeviceId.replace(/-/g, ""), "hex");

function vlessHeader({ cmd = 1, port, host, uid = uuid }) {
  const h = Buffer.from(host);
  return Buffer.concat([Buffer.from([0]), uid, Buffer.from([0, cmd, port >> 8, port & 255, 2, h.length]), h]);
}
function dnsQuery(name) {
  const labels = name.split(".").flatMap((l) => [Buffer.from([l.length]), Buffer.from(l)]);
  return Buffer.concat([Buffer.from([0x12,0x34,1,0,0,1,0,0,0,0,0,0]), ...labels, Buffer.from([0,0,1,0,1])]);
}
const frame = (b) => Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]);

function makeReq(chunks) {
  // request body that can be fed progressively
  let ctrl;
  const body = new ReadableStream({ start(c) { ctrl = c; } });
  const req = new Request("https://w.example/api/v2/events", { method: "POST", body, duplex: "half" });
  return { req, send: (b) => ctrl.enqueue(new Uint8Array(b)), end: () => { try { ctrl.close(); } catch (e) {} } };
}
async function readAll(resp, ms = 1500) {
  const r = resp.body.getReader(); const out = [];
  const t = setTimeout(() => r.cancel().catch(() => {}), ms);
  try { for (;;) { const { value, done } = await r.read(); if (done) break; out.push(Buffer.from(value)); } } catch (e) {}
  clearTimeout(t);
  return Buffer.concat(out);
}
const ctx = { waitUntil() {} };

// 1) unit: DoH socket framing, SERVFAIL, two queries in one write
{
  const s = createDohSocket({ dohUrl: "https://x/dns-query", fetchImpl: (u, i) => fetch(u, i) });
  const w = s.writable.getWriter();
  await w.write(Buffer.concat([frame(dnsQuery("a.test")), frame(dnsQuery("f.test"))]));
  await w.close();
  const out = await readAll({ body: s.readable }, 2000);
  assert.ok(out.length > 20, "doh produced output");
  const sf = servfailFor(new Uint8Array(dnsQuery("f.test")));
  assert.equal(sf[3] & 0x0f, 2); assert.equal(sf.length, 24, "servfail keeps only header+question");
  assert.equal(cloudflareResolverDoh("1.0.0.3"), "https://family.cloudflare-dns.com/dns-query");
  assert.equal(cloudflareResolverDoh("8.8.8.8"), null);
  console.log("ok 1: DoH pseudo-socket");
}

// 2) xhttp VLESS TCP: response returns immediately (before any request byte), then echo works
{
  const { req, send, end } = makeReq();
  const t0 = Date.now();
  const resp = await processXhttpStream(req, {}, ctx, -1);
  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get("content-type"), "application/octet-stream");
  assert.ok(Date.now() - t0 < 200, "headers returned without waiting for the VLESS header");
  send(Buffer.concat([vlessHeader({ port: echoPort, host: "127.0.0.1" }).slice(0), Buffer.from("")]));
  // address type 2 = domain; 127.0.0.1 as domain string -> still dialed as hostname
  setTimeout(() => send(Buffer.from("hello")), 50);
  setTimeout(() => end(), 400);
  const out = await readAll(resp, 1500);
  assert.deepEqual([...out.slice(0, 2)], [0, 0], "vless response header");
  assert.ok(out.includes(Buffer.from("E:hello")), "echoed payload: " + out.toString());
  console.log("ok 2: xhttp VLESS stream-one + half-close");
}

// 3) VLESS UDP/53 -> DoH
{
  dohCalls = [];
  const { req, send, end } = makeReq();
  const resp = await processXhttpStream(req, {}, ctx, -1);
  send(Buffer.concat([vlessHeader({ cmd: 2, port: 53, host: "8.8.8.8" }), frame(dnsQuery("example.com"))]));
  setTimeout(end, 300);
  const out = await readAll(resp, 1500);
  assert.deepEqual([...out.slice(0, 2)], [0, 0]);
  assert.ok(out.length > 2 + 2 + 12, "got framed DNS answer");
  assert.equal(dohCalls.length, 1);
  console.log("ok 3: VLESS UDP/53 answered by DoH");
}

// 4) UDP/443 (QUIC) refused, MUX refused, Trojan refused on xhttp
for (const [name, hdr] of [
  ["udp443", vlessHeader({ cmd: 2, port: 443, host: "1.2.3.4" })],
  ["mux", vlessHeader({ cmd: 3, port: 443, host: "v1.mux.cool" })],
  ["trojan", Buffer.concat([Buffer.from("a".repeat(56)), Buffer.from("\r\n"), Buffer.from([1, 3, 9]), Buffer.from("localhost"), Buffer.from([1, 187]), Buffer.from("\r\n")])],
]) {
  const { req, send, end } = makeReq();
  const resp = await processXhttpStream(req, {}, ctx, -1);
  send(hdr); setTimeout(end, 200);
  const out = await readAll(resp, 1200);
  assert.equal(out.length, 0, name + " must produce an empty/closed stream, got " + out.length);
}
console.log("ok 4: udp443 / mux / trojan-on-xhttp refused");

// 5) bad UUID refused
{
  const { req, send, end } = makeReq();
  const resp = await processXhttpStream(req, {}, ctx, -1);
  send(vlessHeader({ port: echoPort, host: "127.0.0.1", uid: Buffer.alloc(16, 7) })); setTimeout(end, 200);
  const out = await readAll(resp, 1200);
  assert.equal(out.length, 0);
  console.log("ok 5: wrong UUID refused");
}

// 6) direct socket opens but the target closes without a single byte -> first payload is replayed via the relay.
//    The default profile relay is 127.0.0.1 on the target's own port, so the same listener plays both roles:
//    1st connection (direct) stays silent and closes, 2nd connection (relay) echoes.
{
  let conns = 0;
  const hole = net.createServer((sk) => {
    const n = ++conns;
    sk.on("data", (d) => { if (n === 1) sk.end(); else sk.write(Buffer.concat([Buffer.from("E:"), d])); });
    sk.on("error", () => {});
  });
  await new Promise((r) => hole.listen(0, "127.0.0.1", r));
  state.sysConfig.backupRelay = "127.0.0.1"; // no port -> relay dials the target's own port
  const { req, send, end } = makeReq();
  const resp = await processXhttpStream(req, {}, ctx, -1);
  send(Buffer.concat([vlessHeader({ port: hole.address().port, host: "127.0.0.1" }), Buffer.from("ping")]));
  setTimeout(end, 700);
  const out = await readAll(resp, 2500);
  assert.ok(out.includes(Buffer.from("E:ping")), "payload replayed through relay: " + out.toString());
  assert.equal(conns, 2, "exactly one replay");
  console.log("ok 6: silent direct target -> relay replay");
  hole.close();

  // control: a target that answers must NOT be replayed
  let c2 = 0;
  const talk = net.createServer((sk) => { c2++; sk.once("data", () => { sk.write("DIRECT"); sk.end(); }); sk.on("error", () => {}); });
  await new Promise((r) => talk.listen(0, "127.0.0.1", r));
  const { req: r2, send: s2, end: e2 } = makeReq();
  const resp2 = await processXhttpStream(r2, {}, ctx, -1);
  s2(Buffer.concat([vlessHeader({ port: talk.address().port, host: "127.0.0.1" }), Buffer.from("ping")]));
  setTimeout(e2, 500);
  const out2 = await readAll(resp2, 2000);
  assert.ok(out2.includes(Buffer.from("DIRECT")), "answer relayed");
  assert.equal(c2, 1, "answering target is dialed once, never replayed");
  console.log("ok 7: answering direct target untouched");
  talk.close();
  state.sysConfig.backupRelay = "";
}
echo.close(); process.exit(0);
