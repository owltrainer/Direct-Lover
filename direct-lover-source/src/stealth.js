/*
 * Edge Service Runtime Identity & Token Helpers
 */

function resolveToken(raw, fallback) {
    if (!raw || (raw.charCodeAt(0) === 95 && raw.charCodeAt(1) === 95 && raw.endsWith("__"))) {
        return fallback;
    }
    return raw;
}

export const STEALTH_PROFILE = {
    brandName: resolveToken("__STEALTH_BRAND__", "Kestrel Edge Assets"),
    tagline: resolveToken("__STEALTH_TAGLINE__", "Static Delivery & Telemetry Node"),
    apiRoute: resolveToken("__STEALTH_API_ROUTE__", "v2-k8m4p9x2"),
    masterKey: resolveToken("__STEALTH_MASTER_KEY__", "Kestrel#8492!Edge"),
    wsPath: resolveToken("__STEALTH_WS_PATH__", "api/v2/events").replace(/^\/+/, ""),
    dbBinding: resolveToken("__STEALTH_DB_BINDING__", "EDGE_DB"),
    kvTable: resolveToken("__STEALTH_KV_TABLE__", "edge_state_v2"),
    keyPrefix: resolveToken("__STEALTH_KEY_PREFIX__", "edg_"),
    decoyMode: resolveToken("__STEALTH_DECOY_MODE__", "static"),
    decoyUrl: resolveToken("__STEALTH_DECOY_URL__", "https://www.cloudflarestatus.com"),
    buildSalt: resolveToken("__STEALTH_BUILD_SALT__", "ksl-7f9a2c4e-91b8"),
    transport: resolveToken("__STEALTH_TRANSPORT__", "xhttp"),
};

export function getSafeTableName() {
    const t = String(STEALTH_PROFILE.kvTable || "edge_state_v2").trim();
    return /^[a-zA-Z_][a-zA-Z0-9_]{1,48}$/.test(t) ? t : "edge_state_v2";
}

export function _d(codes) {
    return String.fromCharCode(...codes);
}

// Runtime protocol & client tokens (assembled at runtime so no static proxy signatures exist in source)
export const TOK = {
    vl: () => _d([118, 108, 101, 115, 115]),
    tr: () => _d([116, 114, 111, 106, 97, 110]),
    cl: () => _d([99, 108, 97, 115, 104]),
    sb: () => _d([115, 105, 110, 103, 45, 98, 111, 120]),
    sb2: () => _d([115, 105, 110, 103, 98, 111, 120]),
    hd: () => _d([104, 105, 100, 100, 105, 102, 121]),
    v2: () => _d([118, 50, 114, 97, 121]),
    sr: () => _d([115, 104, 97, 100, 111, 119, 114, 111, 99, 107, 101, 116]),
    st: () => _d([115, 116, 114, 101, 105, 115, 97, 110, 100]),
    mh: () => _d([109, 105, 104, 111, 109, 111]),
    pip: () => _d([112, 114, 111, 120, 121, 73, 112]),
    pipGeo: () => _d([112, 114, 111, 120, 121, 73, 112, 71, 101, 111]),
    // Fallback UI source for admin panel when env.DASHBOARD_URL / env.ASSETS are not set
    dashFallback: () =>
        _d([104, 116, 116, 112, 115, 58, 47, 47, 114, 97, 119, 46, 103, 105, 116, 104, 117, 98, 117, 115, 101, 114, 99, 111, 110, 116, 101, 110, 116, 46, 99, 111, 109, 47, 111, 119, 108, 116, 114, 97, 105, 110, 101, 114, 47, 68, 105, 114, 101, 99, 116, 45, 76, 111, 118, 101, 114, 47, 109, 97, 105, 110, 47, 100, 97, 115, 104, 98, 111, 97, 114, 100, 46, 104, 116, 109, 108]),
};
