/*
 * Binary Protocol Header Framing & XHTTP Stream Helpers
 * Handles chunk-fragmented VLESS and Trojan headers across HTTP/2 ReadableStream frames.
 */

export const MAX_HEADER_BYTES = 4096;

/**
 * Concatenates two Uint8Arrays cleanly.
 */
export function concatBytes(a, b) {
    if (!a || a.byteLength === 0) return b instanceof Uint8Array ? b : new Uint8Array(b);
    if (!b || b.byteLength === 0) return a instanceof Uint8Array ? a : new Uint8Array(a);
    const out = new Uint8Array(a.byteLength + b.byteLength);
    out.set(a, 0);
    out.set(b, a.byteLength);
    return out;
}

/**
 * Incrementally parses a VLESS (0x00) or Trojan (<56 hex>\r\n) header from a byte buffer.
 * Returns:
 *   - { status: "incomplete" } when more bytes are needed from the HTTP/2 stream
 *   - { status: "invalid", reason: string } on malformed input
 *   - { status: "ok", proto: "alpha"|"beta", clientHash, targetAddr, targetPort, payloadOffset }
 */
export function tryParseProtocolHeader(buf) {
    if (!(buf instanceof Uint8Array)) {
        buf = new Uint8Array(buf);
    }
    const len = buf.byteLength;
    if (len === 0) return { status: "incomplete" };

    // VLESS v0 binary frame: [0x00][16-byte UUID][optLen][opt...][cmd][port:2][aType][addr...]
    if (buf[0] === 0x00) {
        if (len < 18) return { status: "incomplete" };
        const optLen = buf[17];
        const cmdPos = 18 + optLen;
        const pPos = cmdPos + 1;
        // Need cmd(1) + port(2) + aType(1)
        if (len < pPos + 3) return { status: "incomplete" };

        const cmd = buf[cmdPos];
        if (cmd !== 1 && cmd !== 2 && cmd !== 3) {
            return { status: "invalid", reason: "unsupported-cmd" };
        }

        const targetPort = (buf[pPos] << 8) | buf[pPos + 1];
        const aType = buf[pPos + 2];
        let vPos = pPos + 3;
        let aLen = 0;
        let targetAddr = "";

        if (aType === 1) {
            aLen = 4;
            if (len < vPos + aLen) return { status: "incomplete" };
            targetAddr = `${buf[vPos]}.${buf[vPos + 1]}.${buf[vPos + 2]}.${buf[vPos + 3]}`;
        } else if (aType === 2) {
            if (len < vPos + 1) return { status: "incomplete" };
            aLen = buf[vPos];
            vPos += 1;
            if (len < vPos + aLen) return { status: "incomplete" };
            targetAddr = new TextDecoder().decode(buf.subarray(vPos, vPos + aLen));
        } else if (aType === 3) {
            aLen = 16;
            if (len < vPos + aLen) return { status: "incomplete" };
            const groups = [];
            for (let i = 0; i < 8; i++) {
                const word = (buf[vPos + i * 2] << 8) | buf[vPos + i * 2 + 1];
                groups.push(word.toString(16));
            }
            targetAddr = groups.join(":");
        } else {
            return { status: "invalid", reason: "unknown-atype" };
        }

        let clientHash = "";
        for (let i = 1; i < 17; i++) {
            clientHash += buf[i].toString(16).padStart(2, "0");
        }

        return {
            status: "ok",
            proto: "alpha",
            cmd,
            clientHash,
            targetAddr,
            targetPort,
            payloadOffset: vPos + aLen,
        };
    }

    // Trojan frame: [56-byte SHA224 hex]\r\n[cmd][aType][addr...][port:2]\r\n
    let crlfPos = -1;
    const scanLimit = Math.min(len - 1, 128);
    for (let i = 0; i < scanLimit; i++) {
        if (buf[i] === 0x0d && buf[i + 1] === 0x0a) {
            crlfPos = i;
            break;
        }
    }
    if (crlfPos === -1) {
        if (len > 128) return { status: "invalid", reason: "missing-crlf" };
        return { status: "incomplete" };
    }

    // Need \r\n (2) + cmd (1) + aType (1)
    if (len < crlfPos + 4) return { status: "incomplete" };
    const cmd = buf[crlfPos + 2];
    let hPos = crlfPos + 3;
    const aType = buf[hPos];
    hPos += 1;
    let aLen = 0;
    let targetAddr = "";

    if (aType === 1) {
        aLen = 4;
        if (len < hPos + aLen + 4) return { status: "incomplete" };
        targetAddr = `${buf[hPos]}.${buf[hPos + 1]}.${buf[hPos + 2]}.${buf[hPos + 3]}`;
    } else if (aType === 3) {
        if (len < hPos + 1) return { status: "incomplete" };
        aLen = buf[hPos];
        hPos += 1;
        if (len < hPos + aLen + 4) return { status: "incomplete" };
        targetAddr = new TextDecoder().decode(buf.subarray(hPos, hPos + aLen));
    } else if (aType === 4) {
        aLen = 16;
        if (len < hPos + aLen + 4) return { status: "incomplete" };
        const groups = [];
        for (let i = 0; i < 8; i++) {
            const word = (buf[hPos + i * 2] << 8) | buf[hPos + i * 2 + 1];
            groups.push(word.toString(16));
        }
        targetAddr = groups.join(":");
    } else {
        return { status: "invalid", reason: "unknown-beta-atype" };
    }

    const portPos = hPos + aLen;
    const targetPort = (buf[portPos] << 8) | buf[portPos + 1];
    const clientHash = new TextDecoder().decode(buf.subarray(0, crlfPos));

    return {
        status: "ok",
        proto: "beta",
        cmd,
        clientHash,
        targetAddr,
        targetPort,
        payloadOffset: portPos + 4,
    };
}

/**
 * Generates random alphanumeric padding for XHTTP response headers (mirrors Xray-core X-Padding).
 */
export function buildXhttpPadding(minLen = 100, maxLen = 400) {
    const span = Math.max(1, maxLen - minLen);
    const len = minLen + Math.floor(Math.random() * span);
    return "X".repeat(len);
}
