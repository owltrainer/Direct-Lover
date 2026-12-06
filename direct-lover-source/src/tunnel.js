/*
 * Edge Telemetry & Binary Protocol Tunnel (WebSocket + XHTTP stream-one)
 */

import { connect } from "cloudflare:sockets";
import {
    state,
    fetchT,
    usageTotalBytes,
    limitReqToBytes,
    REQ_BYTES_EST,
    TCP_OPEN_TIMEOUT_MS,
    TCP_WRITE_TIMEOUT_MS,
    UPSTREAM_WRITE_TIMEOUT_MS,
    UPSTREAM_QUEUE_MAX_BYTES,
    UPSTREAM_QUEUE_MAX_ITEMS,
    withDeadline,
} from "./config.js";
import { getDb, cachedD1Put, logActivity } from "./db.js";
import {
    lookupConfigEntry,
    decodeConfigUuid,
    getTrojanHash,
} from "./crypto.js";
import {
    relayKeyOf,
    filterQuarantinedRelays,
    filterAiQuarantinedTokens,
    orderAiFirstTokens,
    recordRelaySuccess,
    recordRelayFailure,
    recordAiSuccess,
    recordAiFailure,
    isAiDomain,
    sniffSniFromHello,
} from "./relays.js";
import { getAllProfiles, getEffectivePips } from "./subs/transformers.js";
import {
    isIpv4Literal,
    isIpv6Literal,
    extractIpv4FromDoh,
    extractIpv6FromDoh,
    parseRelayEndpoint,
    formatConnectHost,
} from "./netUtils.js";
import { TOK } from "./stealth.js";
import {
    MAX_HEADER_BYTES,
    concatBytes,
    tryParseProtocolHeader,
} from "./xhttpUtils.js";

export const WS_RATE = new Map();

export function wsRateCheck(ip) {
    try {
        const now = Date.now();
        let r = WS_RATE.get(ip);
        if (!r || now - r.ts > 60000) {
            r = { n: 0, ts: now };
            WS_RATE.set(ip, r);
        }
        r.n++;
        if (WS_RATE.size > 10000) WS_RATE.clear();
        if (r.n > 400) return "refuse";
        if (r.n > 120) return "tarpit";
        return "ok";
    } catch (e) {
        return "ok";
    }
}

function closeTcpSocketQuietly(socket) {
    try {
        if (socket && typeof socket.close === "function") socket.close();
    } catch (e) {}
}

function releaseWriterQuietly(writer) {
    try {
        if (writer && typeof writer.releaseLock === "function") writer.releaseLock();
    } catch (e) {}
}

async function writeSocketWithTimeout(socket, writer, data, timeoutMs = TCP_WRITE_TIMEOUT_MS) {
    if (!writer || typeof writer.write !== "function") throw new Error("socket-writer-unavailable");
    return await withDeadline(
        writer.write(data),
        timeoutMs,
        () => closeTcpSocketQuietly(socket),
        "socket-write",
    );
}

export function trackUsage(uuid, bytes, env, ctx) {
    if (!state.sysUsageCache) state.sysUsageCache = { users: {} };
    if (!state.sysUsageCache.users) state.sysUsageCache.users = {};
    if (!state.sysUsageCache.users[uuid]) {
        state.sysUsageCache.users[uuid] = {
            reqs: 0,
            dReqs: 0,
            bytes: 0,
            dBytes: 0,
            lastDay: new Date().toISOString().split("T")[0],
        };
    }

    let u = state.sysUsageCache.users[uuid];
    let today = new Date().toISOString().split("T")[0];
    if (u.lastDay !== today) {
        u.dReqs = 0;
        u.dBytes = 0;
        u.lastDay = today;
    }
    if (u.reqs === undefined) u.reqs = 0;
    if (u.dReqs === undefined) u.dReqs = 0;
    if (typeof u.bytes !== "number" || u.bytes < 0) u.bytes = Math.floor((u.reqs || 0) * REQ_BYTES_EST);
    if (typeof u.dBytes !== "number" || u.dBytes < 0) {
        u.dBytes = u.lastDay === today ? Math.floor((u.dReqs || 0) * REQ_BYTES_EST) : 0;
    }

    if (bytes === 0) {
        u.reqs += 1;
        u.dReqs += 1;
    } else if (typeof bytes === "number" && bytes > 0) {
        u.bytes += Math.floor(bytes);
        u.dBytes += Math.floor(bytes);
    }

    const now = Date.now();
    if (now - state.lastSysUsageSync > 30000) {
        state.lastSysUsageSync = now;
        if (getDb(env)) {
            let changedConfig = false;
            if (state.sysConfig.users && state.sysConfig.users.length > 0) {
                state.sysConfig.users.forEach((usr) => {
                    let uId = usr.id.replace(/-/g, "").toLowerCase();
                    let sysU = state.sysUsageCache.users[uId];
                    if (!usr.isPaused) {
                        let reason = null;
                        if (usr.expiryMs && Date.now() > usr.expiryMs) {
                            reason = `Expiration date reached (${new Date(usr.expiryMs).toLocaleDateString()})`;
                        } else if (
                            sysU &&
                            usr.limitTotalReq &&
                            usageTotalBytes(sysU) >= limitReqToBytes(usr.limitTotalReq)
                        ) {
                            let usedGB = (usageTotalBytes(sysU) / 1073741824).toFixed(2);
                            let limitGB = (limitReqToBytes(usr.limitTotalReq) / 1073741824).toFixed(2);
                            reason = `Traffic limit exceeded (${usedGB}GB / ${limitGB}GB)`;
                        }
                        if (reason) {
                            usr.isPaused = true;
                            usr.disabledReason = reason;
                            usr.disabledAt = Date.now();
                            changedConfig = true;
                            ctx?.waitUntil(
                                logActivity(
                                    env,
                                    "User Auto-Disabled",
                                    `User "${usr.name}" (${usr.id}) disabled: ${reason}`,
                                ).catch(() => {}),
                            );
                            if (state.sysConfig.tgToken && (state.sysConfig.tgAdminId || state.sysConfig.tgChatId)) {
                                const tgMsg = `⚠️ <b>User Auto-Disabled</b>\n\n👤 <b>User:</b> ${usr.name}\n🆔 <b>ID:</b> <code>${usr.id}</code>\n📝 <b>Reason:</b> ${reason}`;
                                const notifyChatId = state.sysConfig.tgAdminId || state.sysConfig.tgChatId;
                                ctx?.waitUntil(
                                    fetchT(`https://api.telegram.org/bot${state.sysConfig.tgToken}/sendMessage`, {
                                        method: "POST",
                                        headers: { "Content-Type": "application/json" },
                                        body: JSON.stringify({ chat_id: notifyChatId, text: tgMsg, parse_mode: "HTML" }),
                                    }).catch(() => {}),
                                );
                            }
                        }
                    }
                });
            }

            if (changedConfig) {
                ctx?.waitUntil(cachedD1Put(env, "sys_config", JSON.stringify(state.sysConfig)).catch(() => {}));
            }
            ctx?.waitUntil(cachedD1Put(env, "sys_usage", JSON.stringify(state.sysUsageCache)).catch(() => {}));
        }
    }
}

/**
 * Authenticates a parsed VLESS/Trojan header, enforces IPv6 leak blocking + DoH CNAME-to-A,
 * and dials either the direct IPv4 target or OVH/Hetzner/NAT64 ProxyIP fallback.
 * Shared by both WebSocket and XHTTP (stream-one) transports.
 */
async function authenticateAndDialRemote(parsed, initialPayload, wsRelayIdx, env, ctx, allowHalfOpen = false) {
    let activeClientHash = null;
    let activeProfile = null;
    const isModeAlpha = parsed.proto === "alpha";

    if (isModeAlpha) {
        const configEntry = lookupConfigEntry(parsed.clientHash);
        if (configEntry) {
            activeClientHash = configEntry.userId.replace(/-/g, "").toLowerCase();
            activeProfile = getAllProfiles().find(
                (p) => p.id.replace(/-/g, "").toLowerCase() === activeClientHash,
            );
            if (!activeProfile) return { ok: false, isModeAlpha };
            if (configEntry.relayIp) activeProfile = { ...activeProfile, [TOK.pip()]: configEntry.relayIp };
        } else {
            const decoded = decodeConfigUuid(parsed.clientHash);
            if (decoded) {
                activeProfile = getAllProfiles().find((p) =>
                    p.id.replace(/-/g, "").toLowerCase().startsWith(decoded.userFingerprint),
                );
                if (activeProfile && decoded.relayIpIndex >= 0) {
                    const effectivePips = getEffectivePips(activeProfile);
                    if (effectivePips.length > 0) {
                        const idx = decoded.relayIpIndex % effectivePips.length;
                        activeProfile = { ...activeProfile, [TOK.pip()]: effectivePips[idx] };
                    }
                }
            }
            if (!activeProfile) {
                activeProfile = getAllProfiles().find(
                    (p) => p.id.replace(/-/g, "").toLowerCase() === parsed.clientHash,
                );
            }
            if (!activeProfile) return { ok: false, isModeAlpha };
            activeClientHash = activeProfile.id.replace(/-/g, "").toLowerCase();
        }
    } else {
        const configEntry = lookupConfigEntry(parsed.clientHash);
        if (configEntry) {
            activeClientHash = configEntry.userId.replace(/-/g, "").toLowerCase();
            activeProfile = getAllProfiles().find(
                (p) => p.id.replace(/-/g, "").toLowerCase() === activeClientHash,
            );
            if (!activeProfile) return { ok: false, isModeAlpha };
            if (configEntry.relayIp) activeProfile = { ...activeProfile, [TOK.pip()]: configEntry.relayIp };
        } else {
            activeProfile = getAllProfiles().find((p) => getTrojanHash(p.id) === parsed.clientHash);
            if (!activeProfile) return { ok: false, isModeAlpha };
            activeClientHash = activeProfile.id.replace(/-/g, "").toLowerCase();
            if (wsRelayIdx >= 0) {
                const effectivePips = getEffectivePips(activeProfile);
                if (effectivePips.length > 0) {
                    activeProfile = {
                        ...activeProfile,
                        [TOK.pip()]: effectivePips[wsRelayIdx % effectivePips.length],
                    };
                }
            }
        }
    }

    trackUsage(activeClientHash, 0, env, ctx);

    const currentConns = state.activeConns.get(activeClientHash) || 0;
    if (activeProfile && activeProfile.connLimit && currentConns >= activeProfile.connLimit) {
        return { ok: false, isModeAlpha, activeClientHash, counted: false };
    }
    state.activeConns.set(activeClientHash, currentConns + 1);

    const uTrack = state.uuidUsage.get(activeClientHash) || { connects: 0, last: 0 };
    uTrack.connects++;
    uTrack.last = Date.now();
    state.uuidUsage.set(activeClientHash, uTrack);

    const { targetAddr, targetPort } = parsed;
    const allowIpv4 = state.sysConfig.allowIpv4 !== false;
    const allowIpv6 =
        typeof state.sysConfig.allowIpv6 === "boolean"
            ? state.sysConfig.allowIpv6
            : state.sysConfig.blockIpv6 !== true;
    const onlyProxy = Boolean(state.sysConfig.onlyProxy);

    if (!allowIpv4 && !allowIpv6) {
        return { ok: false, isModeAlpha, activeClientHash, counted: true };
    }
    if (!allowIpv6 && isIpv6Literal(targetAddr)) {
        return { ok: false, isModeAlpha, activeClientHash, counted: true };
    }
    if (!allowIpv4 && isIpv4Literal(targetAddr)) {
        return { ok: false, isModeAlpha, activeClientHash, counted: true };
    }

    const isDomain = /^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(targetAddr) || /^[a-zA-Z0-9-]+$/.test(targetAddr);
    let connectAddr = targetAddr;
    let aiEgress = false;
    try {
        if (isDomain) aiEgress = isAiDomain(targetAddr);
        else if (targetPort === 443 && initialPayload && initialPayload.byteLength > 0) {
            aiEgress = isAiDomain(sniffSniFromHello(initialPayload));
        }
    } catch (e) {}

    // Single-stack enforcement via DoH:
    // - IPv4-only (allowIpv4 && !allowIpv6): force A record, drop IPv6-only domains
    // - IPv6-only (!allowIpv4 && allowIpv6): force AAAA record, drop IPv4-only domains
    // - Dual-stack (allowIpv4 && allowIpv6): let Cloudflare resolve natively so both IPv4 & IPv6 work
    const dnsEndpoint = state.sysConfig.customDns || "https://cloudflare-dns.com/dns-query";
    if (isDomain && allowIpv4 && !allowIpv6) {
        try {
            const dohUrl = new URL(dnsEndpoint);
            dohUrl.searchParams.set("name", targetAddr);
            dohUrl.searchParams.set("type", "A");
            const dnsRes = await fetchT(dohUrl.toString(), { headers: { accept: "application/dns-json" } });
            const dnsJson = await dnsRes.json();
            const doh = extractIpv4FromDoh(dnsJson);
            if (doh.ipv4) {
                connectAddr = doh.ipv4;
            } else if (doh.noARecord) {
                return { ok: false, isModeAlpha, activeClientHash, counted: true };
            }
        } catch (e) {}
    } else if (isDomain && !allowIpv4 && allowIpv6) {
        try {
            const dohUrl = new URL(dnsEndpoint);
            dohUrl.searchParams.set("name", targetAddr);
            dohUrl.searchParams.set("type", "AAAA");
            const dnsRes = await fetchT(dohUrl.toString(), { headers: { accept: "application/dns-json" } });
            const dnsJson = await dnsRes.json();
            const doh6 = extractIpv6FromDoh(dnsJson);
            if (doh6.ipv6) {
                connectAddr = doh6.ipv6;
            } else if (doh6.noAAAARecord) {
                return { ok: false, isModeAlpha, activeClientHash, counted: true };
            }
        } catch (e) {}
    }

    if (!allowIpv6 && isIpv6Literal(connectAddr)) {
        return { ok: false, isModeAlpha, activeClientHash, counted: true };
    }
    if (!allowIpv4 && isIpv4Literal(connectAddr)) {
        return { ok: false, isModeAlpha, activeClientHash, counted: true };
    }

    let remoteSocket = null;
    let activeRelay = null;
    let directConnected = false;

    const connectOpts = allowHalfOpen ? { allowHalfOpen: true } : undefined;
    if (!onlyProxy) {
        try {
            remoteSocket = connect(
                { hostname: formatConnectHost(connectAddr), port: targetPort },
                connectOpts,
            );
            await withDeadline(
                remoteSocket.opened,
                TCP_OPEN_TIMEOUT_MS,
                () => closeTcpSocketQuietly(remoteSocket),
                "direct-open",
            );
            directConnected = true;
        } catch {
            directConnected = false;
        }
    }

    if (!directConnected) {
        let pips = [];
        const profilePip = activeProfile ? activeProfile[TOK.pip()] : "";
        if (profilePip) {
            pips = profilePip.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean);
        }
        if (pips.length === 0 && state.sysConfig.backupRelay) {
            pips = state.sysConfig.backupRelay.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean);
        }
        if (pips.length === 0 && state.sysConfig.customRelay) {
            pips = state.sysConfig.customRelay.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean);
        }

        let startIndex = 0;
        let aiPinned = false;
        try {
            if (aiEgress) {
                const ord = orderAiFirstTokens(pips);
                if (ord.moved) { pips = ord.list; aiPinned = true; }
            }
        } catch (e) {}
        if (pips.length > 1 && !aiPinned) {
            let hash = 0;
            const hashStr = activeProfile ? activeProfile.id : "";
            for (let i = 0; i < hashStr.length; i++) {
                hash = hashStr.charCodeAt(i) + ((hash << 5) - hash);
            }
            startIndex = Math.abs(hash) % pips.length;
        }

        let connected = false;
        let tryPips = filterQuarantinedRelays(pips);
        try {
            if (aiEgress && tryPips.length > 1) tryPips = filterAiQuarantinedTokens(tryPips);
        } catch (e) {}

        for (let attempt = 0; attempt < Math.min(tryPips.length, 3); attempt++) {
            const currentIndex = (startIndex + attempt) % tryPips.length;
            const currentProxy = tryPips[currentIndex];
            const parsedRelay = parseRelayEndpoint(currentProxy, targetPort);
            if (!parsedRelay) continue;
            if (!allowIpv6 && parsedRelay.isIpv6) continue;
            if (!allowIpv4 && isIpv4Literal(parsedRelay.host)) continue;
            const rkFail = relayKeyOf(currentProxy);
            try {
                remoteSocket = connect(
                    {
                        hostname: formatConnectHost(parsedRelay.host),
                        port: parsedRelay.port,
                    },
                    connectOpts,
                );
                await withDeadline(
                    remoteSocket.opened,
                    TCP_OPEN_TIMEOUT_MS,
                    () => closeTcpSocketQuietly(remoteSocket),
                    "relay-open",
                );
                connected = true;
                activeRelay = rkFail
                    ? { host: rkFail.host, port: parsedRelay.port, ai: aiEgress }
                    : { host: parsedRelay.host, port: parsedRelay.port, ai: aiEgress };
                break;
            } catch (e) {
                if (rkFail) {
                    try {
                        if (aiEgress) recordAiFailure(rkFail.host, parsedRelay.port);
                        else recordRelayFailure(rkFail.host, parsedRelay.port);
                    } catch (ee) {}
                }
            }
        }
        if (!connected) {
            return { ok: false, isModeAlpha, activeClientHash, counted: true };
        }
    }

    return {
        ok: true,
        isModeAlpha,
        activeClientHash,
        counted: true,
        remoteSocket,
        activeRelay,
    };
}

export async function processTelemetryStream(env, ctx, wsRelayIdx) {
    const [client, webSocket] = Object.values(new WebSocketPair());
    webSocket.accept();
    webSocket.binaryType = "arraybuffer";
    startDataPipe(webSocket, env, ctx, wsRelayIdx);
    return new Response(null, { status: 101, webSocket: client });
}

export async function startDataPipe(webSocket, env, ctx, wsRelayIdx, allowHalfOpen = false) {
    state.activeConnections++;
    state.OPEN_WS++;
    let connBytesUp = 0;
    let connBytesDown = 0;
    let activeRelay = null;
    let relayConfirmed = false;
    let pendingUpBytes = 0;
    let pendingUpItems = 0;
    let activeClientHash = null;
    let clientCounted = false;

    webSocket.addEventListener("close", () => {
        state.activeConnections = Math.max(0, state.activeConnections - 1);
        state.OPEN_WS = Math.max(0, state.OPEN_WS - 1);
        if (activeClientHash && clientCounted) {
            const cur = state.activeConns.get(activeClientHash) || 0;
            if (cur > 0) state.activeConns.set(activeClientHash, cur - 1);
        }
        try {
            const totalConnBytes = connBytesUp + connBytesDown;
            if (activeClientHash && totalConnBytes > 0) {
                trackUsage(activeClientHash, totalConnBytes, env, ctx);
            }
        } catch (e) {}
    });

    webSocket.addEventListener("error", () => {});

    let remoteSocket = null;
    let dataWriter = null;
    let isInit = true;
    let queue = Promise.resolve();

    webSocket.addEventListener("message", (event) => {
        const size = event.data?.byteLength || 0;
        pendingUpBytes += size;
        pendingUpItems++;
        if (pendingUpBytes > UPSTREAM_QUEUE_MAX_BYTES || pendingUpItems > UPSTREAM_QUEUE_MAX_ITEMS) {
            try { webSocket.close(); } catch (e) {}
            return;
        }
        queue = queue.then(async () => {
            pendingUpBytes = Math.max(0, pendingUpBytes - size);
            pendingUpItems = Math.max(0, pendingUpItems - 1);
            try {
                if (isInit) {
                    isInit = false;
                    const view = new Uint8Array(event.data);
                    const parsed = tryParseProtocolHeader(view);
                    if (parsed.status !== "ok") {
                        webSocket.close();
                        return;
                    }
                    const initialPayload = parsed.payloadOffset < view.byteLength
                        ? view.subarray(parsed.payloadOffset)
                        : null;
                    const dialed = await authenticateAndDialRemote(
                        parsed,
                        initialPayload,
                        wsRelayIdx,
                        env,
                        ctx,
                        allowHalfOpen,
                    );
                    activeClientHash = dialed.activeClientHash || null;
                    clientCounted = Boolean(dialed.counted);
                    if (!dialed.ok || !dialed.remoteSocket) {
                        webSocket.close();
                        return;
                    }
                    remoteSocket = dialed.remoteSocket;
                    activeRelay = dialed.activeRelay;
                    dataWriter = remoteSocket.writable.getWriter();

                    if (typeof webSocket._markAccepted === "function") {
                        webSocket._markAccepted();
                    }

                    if (dialed.isModeAlpha) {
                        webSocket.send(new Uint8Array([0, 0]));
                    }

                    if (initialPayload && initialPayload.byteLength > 0) {
                        try {
                            await writeSocketWithTimeout(remoteSocket, dataWriter, initialPayload, TCP_WRITE_TIMEOUT_MS);
                            connBytesUp += initialPayload.byteLength;
                        } catch (e) {
                            closeTcpSocketQuietly(remoteSocket);
                            releaseWriterQuietly(dataWriter);
                            dataWriter = null;
                            try { webSocket.close(); } catch (_) {}
                            return;
                        }
                    }

                    try {
                        remoteSocket.readable
                            .pipeTo(
                                new WritableStream({
                                    write(chunk) {
                                        try {
                                            const n = (chunk && chunk.byteLength) || 0;
                                            connBytesDown += n;
                                            if (n > 0 && activeRelay && !relayConfirmed) {
                                                relayConfirmed = true;
                                                try { recordRelaySuccess(activeRelay.host, activeRelay.port, true); } catch (e) {}
                                                try { if (activeRelay.ai) recordAiSuccess(activeRelay.host, activeRelay.port); } catch (e) {}
                                            }
                                        } catch (e) {}
                                        try { return webSocket.send(chunk); } catch (e) {}
                                    },
                                    close() {},
                                    abort() {},
                                }),
                            )
                            .catch(() => {})
                            .finally(() => {
                                closeTcpSocketQuietly(remoteSocket);
                                try { webSocket.close(); } catch (e) {}
                            });
                    } catch (e) {}
                } else if (dataWriter) {
                    try {
                        await writeSocketWithTimeout(
                            remoteSocket,
                            dataWriter,
                            event.data,
                            UPSTREAM_WRITE_TIMEOUT_MS,
                        );
                    } catch (werr) {
                        closeTcpSocketQuietly(remoteSocket);
                        releaseWriterQuietly(dataWriter);
                        dataWriter = null;
                        try { webSocket.close(); } catch (e) {}
                        return;
                    }
                    connBytesUp += event.data?.byteLength || 0;
                }
            } catch (err) {
                try { webSocket.close(); } catch (e) {}
            }
        });
        return queue;
    });
}

/**
 * Handles Xray-core XHTTP (SplitHTTP) `stream-one` full-duplex HTTP/2 POST tunnels.
 * Mirrors the verified TransformStream + wsShim + immediate `application/grpc` Response architecture
 * while keeping IPv6 leak blocking, DoH CNAME-to-A, IPv6 ProxyIP parsing, and allowHalfOpen.
 */
export async function processXhttpStream(request, env, ctx, wsRelayIdx) {
    if (!request.body) {
        return new Response(null, { status: 404 });
    }

    const reqReader = request.body.getReader();
    let headerBuf = new Uint8Array(0);
    let headerReady = false;

    try {
        await withDeadline(
            (async () => {
                while (!headerReady) {
                    const { value, done } = await reqReader.read();
                    if (done) break;
                    if (value && value.byteLength > 0) {
                        headerBuf = concatBytes(headerBuf, value);
                        const parsed = tryParseProtocolHeader(headerBuf);
                        if (parsed.status === "ok") {
                            headerReady = true;
                            break;
                        }
                        if (parsed.status === "invalid" || headerBuf.byteLength > MAX_HEADER_BYTES) {
                            break;
                        }
                    }
                }
            })(),
            10000,
            () => {
                try { reqReader.cancel().catch(() => {}); } catch (e) {}
            },
            "xhttp-header",
        );
    } catch (e) {
        headerReady = false;
    }

    if (!headerReady) {
        try { reqReader.cancel().catch(() => {}); } catch (e) {}
        return new Response(null, { status: 404 });
    }

    const ts = new TransformStream();
    const writer = ts.writable.getWriter();
    const messageListeners = [];
    const closeListeners = [];
    let closed = false;
    let sentAny = false;
    let accepted = false;

    const closeAll = () => {
        if (closed) return;
        closed = true;
        try { writer.close().catch(() => {}); } catch (e) {}
        closeListeners.forEach((fn) => {
            try { fn(); } catch (e) {}
        });
    };

    const wsShim = {
        binaryType: "arraybuffer",
        _markAccepted() {
            accepted = true;
        },
        addEventListener(type, fn) {
            if (type === "message") messageListeners.push(fn);
            else if (type === "close") closeListeners.push(fn);
        },
        send(chunk) {
            if (closed) return Promise.resolve();
            sentAny = true;
            const p = writer.write(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
            p.catch(() => {});
            return p;
        },
        close() {
            closeAll();
        },
    };

    writer.closed.then(
        () => {},
        () => { closeAll(); },
    );

    startDataPipe(wsShim, env, ctx, wsRelayIdx, true);

    const firstBuf = headerBuf.buffer.slice(headerBuf.byteOffset, headerBuf.byteOffset + headerBuf.byteLength);

    const pumpTask = (async () => {
        try {
            await Promise.all(messageListeners.map((fn) => fn({ data: firstBuf })));
            if (closed || (!sentAny && !accepted)) {
                try { reqReader.cancel().catch(() => {}); } catch (e) {}
                closeAll();
                return;
            }
            while (!closed) {
                const { value, done } = await reqReader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                    const sliceBuf = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
                    await Promise.all(messageListeners.map((fn) => fn({ data: sliceBuf })));
                }
            }
        } catch (e) {
            closeAll();
        }
    })();

    try {
        ctx?.waitUntil?.(pumpTask);
    } catch (e) {}

    return new Response(ts.readable, {
        headers: {
            "Content-Type": "application/grpc",
            "X-Accel-Buffering": "no",
            "Cache-Control": "no-store",
        },
    });
}
