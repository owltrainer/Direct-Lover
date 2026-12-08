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
    TCP_FIRST_READ_TIMEOUT_MS,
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
    sniffHostFromHttp,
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
import { createDohSocket, cloudflareResolverDoh, isCloudflareResolver, DEFAULT_DOH } from "./dnsTunnel.js";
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

// Small per-isolate DoH answer cache: single-stack mode used to pay one DoH round trip (and one
// subrequest) for every new connection to the same host.
const DOH_CACHE = new Map();
const DOH_CACHE_TTL_MS = 60000;
const DOH_CACHE_MAX = 500;
async function dohJsonCached(dnsEndpoint, name, type) {
    const key = type + "|" + name.toLowerCase();
    const now = Date.now();
    const hit = DOH_CACHE.get(key);
    if (hit && hit.exp > now) return hit.json;
    const dohUrl = new URL(dnsEndpoint);
    dohUrl.searchParams.set("name", name);
    dohUrl.searchParams.set("type", type);
    const dnsRes = await fetchT(dohUrl.toString(), { headers: { accept: "application/dns-json" } });
    const json = await dnsRes.json();
    if (DOH_CACHE.size >= DOH_CACHE_MAX) DOH_CACHE.delete(DOH_CACHE.keys().next().value);
    DOH_CACHE.set(key, { json, exp: now + DOH_CACHE_TTL_MS });
    return json;
}

/**
 * Walks the profile / backup / custom relay list (ProxyIP or NAT64 hosts) and returns the first one that
 * opens, or null. Extracted so it can be reused for the "direct socket opened but target never answered"
 * retry (see startDataPipe), which is what rescues Cloudflare-hosted and geo-blocked targets.
 */
async function dialViaRelays({ activeProfile, aiEgress, targetPort, allowIpv4, allowIpv6, connectOpts }) {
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
    let remoteSocket = null;
    let activeRelay = null;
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
    if (!connected) return null;
    return { remoteSocket, activeRelay };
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

    // ---- Command handling -------------------------------------------------------------------
    // VLESS: 1=TCP, 2=UDP, 3=MUX.  Trojan: 1=CONNECT, 3=UDP ASSOCIATE.
    // A Worker has no UDP sockets: UDP/53 is answered via DoH, any other UDP (QUIC, voice, ...) and
    // MUX are refused so the client falls back to TCP immediately instead of hanging.
    const cmd = parsed.cmd;
    if (isModeAlpha ? cmd === 3 : cmd !== 1) {
        return { ok: false, isModeAlpha, activeClientHash, counted: true };
    }
    const isUdp = isModeAlpha && cmd === 2;
    if (isUdp && (targetPort !== 53 || state.sysConfig.udpDns === false)) {
        return { ok: false, isModeAlpha, activeClientHash, counted: true };
    }
    // TCP/53 towards Cloudflare resolvers cannot be dialed from a Worker either -> DoH.
    const cfDoh = !isUdp && targetPort === 53 ? cloudflareResolverDoh(targetAddr) : null;
    if (isUdp || cfDoh) {
        const dohUrl = cfDoh || state.sysConfig.customDns || DEFAULT_DOH;
        return {
            ok: true,
            isModeAlpha,
            activeClientHash,
            counted: true,
            remoteSocket: createDohSocket({ dohUrl, fetchImpl: (u, i) => fetchT(u, i, 6000) }),
            activeRelay: null,
        };
    }

    const isDomain = /^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(targetAddr) || /^[a-zA-Z0-9-]+$/.test(targetAddr);
    let connectAddr = targetAddr;
    let aiEgress = false;
    try {
        if (isDomain) aiEgress = isAiDomain(targetAddr);
        else if (targetPort === 443 && initialPayload && initialPayload.byteLength > 0) {
            aiEgress = isAiDomain(sniffSniFromHello(initialPayload));
        } else if (targetPort === 80 && initialPayload && initialPayload.byteLength > 0) {
            aiEgress = isAiDomain(sniffHostFromHttp(initialPayload));
        }
    } catch (e) {}

    // Single-stack enforcement via DoH:
    // - IPv4-only (allowIpv4 && !allowIpv6): force A record, drop IPv6-only domains
    // - IPv6-only (!allowIpv4 && allowIpv6): force AAAA record, drop IPv4-only domains
    // - Dual-stack (allowIpv4 && allowIpv6): let Cloudflare resolve natively so both IPv4 & IPv6 work
    const dnsEndpoint = state.sysConfig.customDns || "https://cloudflare-dns.com/dns-query";
    if (isDomain && allowIpv4 && !allowIpv6) {
        try {
            const dnsJson = await dohJsonCached(dnsEndpoint, targetAddr, "A");
            const doh = extractIpv4FromDoh(dnsJson);
            if (doh.ipv4) {
                connectAddr = doh.ipv4;
            } else if (doh.noARecord) {
                return { ok: false, isModeAlpha, activeClientHash, counted: true };
            }
        } catch (e) {}
    } else if (isDomain && !allowIpv4 && allowIpv6) {
        try {
            const dnsJson = await dohJsonCached(dnsEndpoint, targetAddr, "AAAA");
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

    const connectOpts = undefined;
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
        const viaRelay = await dialViaRelays({ activeProfile, aiEgress, targetPort, allowIpv4, allowIpv6, connectOpts });
        if (!viaRelay) {
            return { ok: false, isModeAlpha, activeClientHash, counted: true };
        }
        remoteSocket = viaRelay.remoteSocket;
        activeRelay = viaRelay.activeRelay;
    }

    return {
        ok: true,
        isModeAlpha,
        activeClientHash,
        counted: true,
        remoteSocket,
        activeRelay,
        // Only a direct dial can fall back to a relay later; a relay that stays silent is final.
        retryViaRelay: directConnected && !onlyProxy
            ? () => dialViaRelays({ activeProfile, aiEgress, targetPort, allowIpv4, allowIpv6, connectOpts })
            : null,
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
    webSocket.addEventListener("close", () => { wsClosed = true; });

    let remoteSocket = null;
    let dataWriter = null;
    let isInit = true;
    let queue = Promise.resolve();
    let retryViaRelay = null; // set when the first hop was a direct dial that may still fall back to a relay
    let sentInitial = null;
    let upAfterInit = 0; // client bytes forwarded after the first payload; a replay is only safe while this is 0
    let wsClosed = false;

    // Only the xhttp shim fires "end" (client finished uploading): half-close the upstream write side
    // so the target sees EOF while we keep relaying its remaining response.
    if (allowHalfOpen) {
        webSocket.addEventListener("end", () => {
            queue = queue.then(async () => {
                try {
                    if (dataWriter) await dataWriter.close();
                } catch (e) {}
            });
        });
    }

    /**
     * Relays target -> client for one upstream socket. If that socket closes/errors (or stays silent for
     * TCP_FIRST_READ_TIMEOUT_MS) without ever delivering a byte, and the only thing the client has sent is
     * the first payload (e.g. the TLS ClientHello), the same payload is replayed through a relay
     * (ProxyIP / NAT64). This is what makes Cloudflare-hosted or geo-blocked targets work after a direct
     * socket that "opened" but never answered.
     */
    function pumpRemote(sock) {
        let gotData = false;
        let timer = null;
        const canRetry = () => Boolean(retryViaRelay) && Boolean(sentInitial) && upAfterInit === 0 && !wsClosed;
        if (canRetry()) {
            timer = setTimeout(() => {
                if (!gotData) closeTcpSocketQuietly(sock);
            }, TCP_FIRST_READ_TIMEOUT_MS);
        }
        try {
            sock.readable
                .pipeTo(
                    new WritableStream({
                        write(chunk) {
                            try {
                                const n = (chunk && chunk.byteLength) || 0;
                                if (n > 0 && !gotData) {
                                    gotData = true;
                                    if (timer) { clearTimeout(timer); timer = null; }
                                }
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
                    if (timer) { clearTimeout(timer); timer = null; }
                    closeTcpSocketQuietly(sock);
                    if (gotData || sock !== remoteSocket || !canRetry()) {
                        try { webSocket.close(); } catch (e) {}
                        return;
                    }
                    const fallback = retryViaRelay;
                    retryViaRelay = null; // one replay per connection
                    // run inside the upload queue so client data that arrives meanwhile waits for the new socket
                    queue = queue.then(async () => {
                        try {
                            if (wsClosed || upAfterInit !== 0) { try { webSocket.close(); } catch (e) {} return; }
                            const next = await fallback();
                            if (!next || !next.remoteSocket) { try { webSocket.close(); } catch (e) {} return; }
                            releaseWriterQuietly(dataWriter);
                            remoteSocket = next.remoteSocket;
                            activeRelay = next.activeRelay;
                            relayConfirmed = false;
                            dataWriter = remoteSocket.writable.getWriter();
                            await writeSocketWithTimeout(remoteSocket, dataWriter, sentInitial, TCP_WRITE_TIMEOUT_MS);
                            pumpRemote(remoteSocket);
                        } catch (e) {
                            closeTcpSocketQuietly(remoteSocket);
                            try { webSocket.close(); } catch (_) {}
                        }
                    });
                });
        } catch (e) {}
    }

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
                    retryViaRelay = dialed.retryViaRelay || null;
                    dataWriter = remoteSocket.writable.getWriter();

                    if (typeof webSocket._markAccepted === "function") {
                        webSocket._markAccepted();
                    }

                    if (dialed.isModeAlpha) {
                        webSocket.send(new Uint8Array([0, 0]));
                    }

                    if (initialPayload && initialPayload.byteLength > 0) {
                        // keep a private copy: the view may alias a buffer the runtime recycles
                        sentInitial = initialPayload.slice();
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

                    pumpRemote(remoteSocket);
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
                    upAfterInit += event.data?.byteLength || 0;
                }
            } catch (err) {
                try { webSocket.close(); } catch (e) {}
            }
        });
        return queue;
    });
}

/**
 * Xray-core XHTTP `stream-one` (one full-duplex HTTP/2 POST), VLESS only.
 *
 * The response is returned IMMEDIATELY (headers flush before the VLESS header is read) and the
 * request body is parsed in the background. Waiting for the header before answering can dead-lock
 * with clients that only start sending after the response headers arrived, which shows up as
 * "handshake works only sometimes / connected but nothing loads".
 */
export async function processXhttpStream(request, env, ctx, wsRelayIdx) {
    if (!request.body) {
        return new Response(null, { status: 404 });
    }

    const ts = typeof IdentityTransformStream !== "undefined" ? new IdentityTransformStream() : new TransformStream();
    const writer = ts.writable.getWriter();
    const reqReader = request.body.getReader();

    const messageListeners = [];
    const closeListeners = [];
    const endListeners = [];
    let closed = false;
    let sentAny = false;
    let accepted = false;

    const closeAll = () => {
        if (closed) return;
        closed = true;
        try { writer.close().catch(() => {}); } catch (e) {}
        try { reqReader.cancel().catch(() => {}); } catch (e) {}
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
            else if (type === "end") endListeners.push(fn);
        },
        send(chunk) {
            if (closed) return Promise.resolve();
            sentAny = true;
            const p = writer.write(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
            p.catch(() => closeAll());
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

    const pumpTask = (async () => {
        try {
            let headerBuf = new Uint8Array(0);
            let parsed = null;
            await withDeadline(
                (async () => {
                    while (true) {
                        const { value, done } = await reqReader.read();
                        if (done) break;
                        if (!value || value.byteLength === 0) continue;
                        headerBuf = concatBytes(headerBuf, value);
                        const r = tryParseProtocolHeader(headerBuf);
                        if (r.status === "ok") {
                            parsed = r;
                            break;
                        }
                        if (r.status === "invalid" || headerBuf.byteLength > MAX_HEADER_BYTES) break;
                    }
                })(),
                10000,
                () => {},
                "xhttp-header",
            );
            // xhttp carries VLESS only; Trojan is WebSocket-only.
            if (!parsed || parsed.proto !== "alpha") {
                closeAll();
                return;
            }

            startDataPipe(wsShim, env, ctx, wsRelayIdx, true);

            const firstBuf = headerBuf.buffer.slice(headerBuf.byteOffset, headerBuf.byteOffset + headerBuf.byteLength);
            await Promise.all(messageListeners.map((fn) => fn({ data: firstBuf })));
            if (closed || (!sentAny && !accepted)) {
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
            if (!closed) endListeners.forEach((fn) => {
                try { fn(); } catch (e) {}
            });
        } catch (e) {
            closeAll();
        }
    })();

    try {
        ctx?.waitUntil?.(pumpTask);
    } catch (e) {}

    return new Response(ts.readable, {
        status: 200,
        headers: {
            "Content-Type": state.sysConfig.xhttpContentType || "application/octet-stream",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
        },
    });
}
