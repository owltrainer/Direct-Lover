/*
 * DNS tunnel: answers DNS queries inside the Worker via DNS-over-HTTPS.
 *
 * Why this exists:
 *  - A Worker cannot open UDP sockets, so VLESS UDP (cmd=2) DNS has to be translated.
 *  - A Worker cannot dial Cloudflare-owned IPs (1.1.1.1 etc.) over TCP, so TCP/53 to those
 *    resolvers has to be translated as well.
 *
 * Both VLESS-UDP and DNS-over-TCP frame every message as [len:2 big-endian][payload], so a single
 * pseudo-socket with the same surface the tunnel already uses for real sockets
 * ({ opened, writable.getWriter(), readable, close() }) covers both cases.
 */

import { isIpv6Literal } from "./netUtils.js";

export const DEFAULT_DOH = "https://cloudflare-dns.com/dns-query";

const CF_DOH = [
    "https://cloudflare-dns.com/dns-query",
    "https://security.cloudflare-dns.com/dns-query",
    "https://family.cloudflare-dns.com/dns-query",
];

// resolver address -> index into CF_DOH
const CF_RESOLVERS = {
    "1.1.1.1": 0,
    "1.0.0.1": 0,
    "2606:4700:4700::1111": 0,
    "2606:4700:4700::1001": 0,
    "one.one.one.one": 0,
    "cloudflare-dns.com": 0,
    "1.1.1.2": 1,
    "1.0.0.2": 1,
    "2606:4700:4700::1112": 1,
    "2606:4700:4700::1002": 1,
    "security.cloudflare-dns.com": 1,
    "1.1.1.3": 2,
    "1.0.0.3": 2,
    "2606:4700:4700::1113": 2,
    "2606:4700:4700::1003": 2,
    "family.cloudflare-dns.com": 2,
};

function normalizeResolverHost(host) {
    let a = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
    if (a.includes(":") && isIpv6Literal(a)) {
        try {
            a = new URL(`http://[${a}]/`).hostname.slice(1, -1);
        } catch (e) {
            return "";
        }
    }
    return a;
}

/** Returns the Cloudflare DoH endpoint matching a Cloudflare resolver address, or null. */
export function cloudflareResolverDoh(host) {
    const a = normalizeResolverHost(host);
    if (!Object.prototype.hasOwnProperty.call(CF_RESOLVERS, a)) return null;
    return CF_DOH[CF_RESOLVERS[a]];
}

export function isCloudflareResolver(host) {
    return cloudflareResolverDoh(host) !== null;
}

/** Offset right after the question section of a DNS message (header 12 + QNAME + QTYPE + QCLASS). */
function questionEnd(m) {
    let i = 12;
    while (i < m.length) {
        const l = m[i];
        if (l === 0) return i + 5 <= m.length ? i + 5 : m.length;
        if ((l & 0xc0) === 0xc0) return i + 6 <= m.length ? i + 6 : m.length;
        i += l + 1;
    }
    return m.length;
}

/** SERVFAIL reply for a query, so the client fails fast instead of waiting for its own timeout. */
export function servfailFor(query) {
    const end = questionEnd(query);
    const a = query.slice(0, end);
    a[2] = (a[2] | 0x80) & 0xfd; // QR=1, TC=0
    a[3] = 0x82; // RA=1, RCODE=2 (SERVFAIL)
    a[6] = a[7] = a[8] = a[9] = a[10] = a[11] = 0; // AN/NS/AR = 0
    return a;
}

/**
 * Creates the pseudo-socket.
 * opts: { dohUrl, fetchImpl, maxQueries, concurrency, queueMax, timeoutMs, idleMs }
 */
export function createDohSocket(opts = {}) {
    const dohUrl = opts.dohUrl || DEFAULT_DOH;
    const doFetch = opts.fetchImpl || ((...a) => fetch(...a));
    const MAX_Q = opts.maxQueries || 64;
    const CONC = opts.concurrency || 4;
    const QUEUE_MAX = opts.queueMax || 64;
    const TIMEOUT = opts.timeoutMs || 5000;
    const IDLE = opts.idleMs || 30000;

    let pend = new Uint8Array(0);
    let inEnd = false;
    let stop = false;
    let dead = false;
    let fin = false;
    let used = 0;
    let flight = 0;
    let ctrl = null;
    let idleTimer = null;
    const queue = [];
    const aborts = new Set();

    const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => kill(), IDLE);
    };

    const readable = new ReadableStream({
        start(c) {
            ctrl = c;
        },
        cancel() {
            kill();
        },
    });

    function finish() {
        if (fin) return;
        fin = true;
        if (idleTimer) clearTimeout(idleTimer);
        try { ctrl.close(); } catch (e) {}
    }

    function kill() {
        if (dead) return;
        dead = true;
        queue.length = 0;
        for (const ac of aborts) {
            try { ac.abort(); } catch (e) {}
        }
        aborts.clear();
        finish();
    }

    function settle() {
        if (dead || fin || flight > 0) return;
        if (stop || (inEnd && queue.length === 0)) finish();
    }

    function emit(answer) {
        if (dead || fin) return;
        const out = new Uint8Array(2 + answer.length);
        out[0] = (answer.length >> 8) & 0xff;
        out[1] = answer.length & 0xff;
        out.set(answer, 2);
        try { ctrl.enqueue(out); } catch (e) {}
    }

    async function run(msg) {
        const ac = new AbortController();
        aborts.add(ac);
        const timer = setTimeout(() => ac.abort(), TIMEOUT);
        try {
            const r = await doFetch(dohUrl, {
                method: "POST",
                headers: { "content-type": "application/dns-message", accept: "application/dns-message" },
                body: msg,
                signal: ac.signal,
            });
            if (!r.ok) {
                try { await r.body?.cancel(); } catch (e) {}
                throw new Error("doh-status");
            }
            const a = new Uint8Array(await r.arrayBuffer());
            if (a.length < 12 || a.length > 65535) throw new Error("doh-size");
            emit(a);
        } catch (e) {
            if (!dead) emit(servfailFor(msg));
        } finally {
            clearTimeout(timer);
            aborts.delete(ac);
            flight--;
            pump();
        }
    }

    function pump() {
        while (!dead && flight < CONC && queue.length > 0 && used < MAX_Q) {
            const m = queue.shift();
            used++;
            flight++;
            run(m);
        }
        if (!dead && used >= MAX_Q) stop = true;
        if (stop) queue.length = 0;
        settle();
    }

    function feed(chunk) {
        if (dead || stop || inEnd) return;
        resetIdle();
        const n = new Uint8Array(pend.length + chunk.length);
        n.set(pend);
        n.set(chunk, pend.length);
        let i = 0;
        while (n.length - i >= 2 && !stop) {
            const l = (n[i] << 8) | n[i + 1];
            if (n.length - i - 2 < l) break;
            if (l >= 12) {
                if (queue.length >= QUEUE_MAX) {
                    stop = true;
                    break;
                }
                queue.push(n.slice(i + 2, i + 2 + l));
            }
            i += 2 + l;
        }
        pend = n.slice(i);
        pump();
    }

    resetIdle();

    return {
        opened: Promise.resolve(),
        readable,
        writable: {
            getWriter() {
                return {
                    async write(chunk) {
                        feed(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
                    },
                    async close() {
                        if (!dead && !inEnd) {
                            inEnd = true;
                            pump();
                        }
                    },
                    releaseLock() {},
                };
            },
        },
        close() {
            kill();
        },
    };
}
