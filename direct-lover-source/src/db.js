/*
 * Edge Service - Cloudflare D1 Storage Layer
 */

import {
    state,
    SYSTEM_DEFAULTS,
    CACHE_TTL_CONFIG,
    CACHE_TTL_USAGE,
    CACHE_TTL_BACKUP_IP,
    DIRECT_LOVER_RUNNER_LEASE_TTL_MS,
} from "./config.js";
import { STEALTH_PROFILE, getSafeTableName, _d } from "./stealth.js";

const LEGACY_DB_KEY = _d([73, 79, 84, 95, 68, 66]);

export function getDb(env) {
    if (!env) return null;
    return env[STEALTH_PROFILE.dbBinding] || env[LEGACY_DB_KEY] || null;
}

export async function d1Init(env) {
    const db = getDb(env);
    if (db && !env.__EDGE_DB_INIT) {
        try {
            const tbl = getSafeTableName();
            await db.prepare(
                `CREATE TABLE IF NOT EXISTS ${tbl} (key TEXT PRIMARY KEY, value TEXT)`,
            ).run();
            env.__EDGE_DB_INIT = true;
        } catch (e) {
            env.__EDGE_DB_INIT = true;
        }
    }
}

export async function d1Get(env, key) {
    const db = getDb(env);
    if (!db) return null;
    await d1Init(env);
    try {
        const tbl = getSafeTableName();
        const { results } = await db.prepare(
            `SELECT value FROM ${tbl} WHERE key = ?`,
        )
            .bind(key)
            .all();
        if (results && results.length > 0) return results[0].value;
    } catch (e) {}
    return null;
}

export async function d1Put(env, key, value) {
    const db = getDb(env);
    if (!db) return;
    await d1Init(env);
    try {
        const tbl = getSafeTableName();
        await db.prepare(
            `INSERT INTO ${tbl} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
        )
            .bind(key, value)
            .run();
    } catch (e) {}
}

export async function cachedD1Put(env, key, value) {
    await d1Put(env, key, value);
    if (key === "sys_config") state.sysConfigCacheTime = 0;
    else if (key === "sys_usage") state.sysUsageCacheTime = 0;
    else if (key === "backup_ip") state.backupIpCacheTime = 0;
}

export async function d1PutStrict(env, key, value) {
    const db = getDb(env);
    if (!db) throw new Error("d1-unavailable");
    await d1Init(env);
    const tbl = getSafeTableName();
    await db.prepare(
        `INSERT INTO ${tbl} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
    )
        .bind(key, value)
        .run();
}

export async function acquireDirectLoverRunnerLock(
    env,
    jobKey,
    intervalMs,
    lockGroup = "edge-relay",
) {
    const prefix = STEALTH_PROFILE.keyPrefix || "edg_";
    const physicalKey = `${prefix}lock:` + String(lockGroup || "edge-relay");
    const scheduleKey = `${prefix}run_` + String(jobKey || "job");
    const tbl = getSafeTableName();
    let lease = null;
    try {
        const db = getDb(env);
        if (!db) return null;
        await d1Init(env);
        const now = Date.now();
        const until = now + DIRECT_LOVER_RUNNER_LEASE_TTL_MS;
        try {
            const r = await db.prepare(
                `UPDATE ${tbl} SET value=? WHERE key=? AND CAST(value AS INTEGER)<?`,
            )
                .bind(String(until), physicalKey, now)
                .run();
            if (r && r.meta && r.meta.changes > 0)
                lease = { lockKey: physicalKey, until, scheduleKey };
        } catch (e) {}
        if (!lease) {
            try {
                const r = await db.prepare(
                    `INSERT OR IGNORE INTO ${tbl}(key,value) VALUES(?,?)`,
                )
                    .bind(physicalKey, String(until))
                    .run();
                if (r && r.meta && r.meta.changes > 0)
                    lease = { lockKey: physicalKey, until, scheduleKey };
            } catch (e) {}
        }
        if (!lease) return null;
        let lastRun = 0;
        try {
            const row = await db.prepare(
                `SELECT value FROM ${tbl} WHERE key=?`,
            )
                .bind(scheduleKey)
                .first();
            lastRun = Number((row && row.value) || 0) || 0;
        } catch (e) {}
        if (intervalMs > 0 && now - lastRun < intervalMs) {
            await releaseDirectLoverRunnerLock(env, lease);
            return null;
        }
        try {
            await db.prepare(
                `INSERT INTO ${tbl}(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
            )
                .bind(scheduleKey, String(now))
                .run();
        } catch (e) {
            await releaseDirectLoverRunnerLock(env, lease);
            return null;
        }
        return lease;
    } catch (e) {
        try {
            if (lease) await releaseDirectLoverRunnerLock(env, lease);
        } catch (_) {}
        return null;
    }
}

export async function refreshDirectLoverRunnerLease(env, lease) {
    try {
        const db = getDb(env);
        if (!lease || !db) return false;
        const tbl = getSafeTableName();
        const nextUntil = Date.now() + DIRECT_LOVER_RUNNER_LEASE_TTL_MS;
        const r = await db.prepare(
            `UPDATE ${tbl} SET value=? WHERE key=? AND value=?`,
        )
            .bind(String(nextUntil), lease.lockKey, String(lease.until))
            .run();
        if (r && r.meta && r.meta.changes > 0) {
            lease.until = nextUntil;
            return true;
        }
    } catch (e) {}
    return false;
}

export async function releaseDirectLoverRunnerLock(env, lease) {
    try {
        const db = getDb(env);
        if (lease && db) {
            const tbl = getSafeTableName();
            await db.prepare(
                `DELETE FROM ${tbl} WHERE key=? AND value=?`,
            )
                .bind(lease.lockKey, String(lease.until))
                .run();
        }
    } catch (e) {}
}

export function migrateSlaveNodesToLinkedPanels(config) {
    let modified = false;
    if (config && config.slaveNodes && config.slaveNodes.trim().length > 0) {
        if (!config.linkedPanels) config.linkedPanels = [];
        let nodes = config.slaveNodes
            .split(/[\r\n,;]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        let syncKey = config.syncApiKey || "";
        nodes.forEach((node) => {
            let cleanNode = node
                .replace(/^[a-zA-Z]+:\/\//, "")
                .split("/")[0]
                .split("@")
                .pop()
                .split(":")[0]
                .toLowerCase();
            let exists = config.linkedPanels.some((p) => {
                if (!p || !p.url) return false;
                let cleanUrl = p.url
                    .replace(/^[a-zA-Z]+:\/\//, "")
                    .split("/")[0]
                    .split("@")
                    .pop()
                    .split(":")[0]
                    .toLowerCase();
                return cleanUrl === cleanNode;
            });
            if (!exists) {
                config.linkedPanels.push({ url: node, apiKey: syncKey });
                modified = true;
            }
        });
        config.slaveNodes = "";
        modified = true;
    }
    return modified;
}

let sysConfigLoading = null;
let sysUsageLoading = null;
let backupIpLoading = null;

export async function loadSysConfig(env, ctx = null) {
    const now = Date.now();
    const db = getDb(env);
    if (db) {
        if (now - state.sysConfigCacheTime > CACHE_TTL_CONFIG) {
            if (!sysConfigLoading) {
                sysConfigLoading = d1Get(env, "sys_config")
                    .then((stored) => {
                        state.sysConfig = {
                            ...SYSTEM_DEFAULTS,
                            ...(stored ? JSON.parse(stored) : null),
                        };
                        state.sysConfigCacheTime = Date.now();
                        if (migrateSlaveNodesToLinkedPanels(state.sysConfig)) {
                            const promise = cachedD1Put(
                                env,
                                "sys_config",
                                JSON.stringify(state.sysConfig),
                            );
                            if (ctx && typeof ctx.waitUntil === "function") {
                                ctx.waitUntil(promise.catch(() => {}));
                            } else {
                                promise.catch(() => {});
                            }
                        }
                    })
                    .catch(() => {
                        state.sysConfig = { ...SYSTEM_DEFAULTS };
                        state.sysConfigCacheTime = Date.now();
                    })
                    .finally(() => {
                        sysConfigLoading = null;
                    });
            }
            await sysConfigLoading;
        }
        if (now - state.sysUsageCacheTime > CACHE_TTL_USAGE) {
            if (!sysUsageLoading) {
                sysUsageLoading = d1Get(env, "sys_usage")
                    .then((ustored) => {
                        if (ustored) state.sysUsageCache = JSON.parse(ustored);
                        else state.sysUsageCache = { users: {} };
                        state.sysUsageCacheTime = Date.now();
                    })
                    .catch(() => {
                        state.sysUsageCache = { users: {} };
                        state.sysUsageCacheTime = Date.now();
                    })
                    .finally(() => {
                        sysUsageLoading = null;
                    });
            }
            await sysUsageLoading;
        }
    }

    if (now - state.backupIpCacheTime > CACHE_TTL_BACKUP_IP) {
        if (!backupIpLoading) {
            backupIpLoading = (
                db ? d1Get(env, "backup_ip") : Promise.resolve(null)
            )
                .then((val) => {
                    state.backupIpCache = val;
                    state.backupIpCacheTime = Date.now();
                })
                .catch(() => {
                    state.backupIpCacheTime = Date.now();
                })
                .finally(() => {
                    backupIpLoading = null;
                });
        }
        await backupIpLoading;
    }
    state.sysConfig.customRelay = state.backupIpCache ?? env.RELAY_IP ?? "";
}

export async function logActivity(env, type, detail) {
    if (!getDb(env)) return;
    try {
        const ts = new Date().toISOString();
        let logs = [];
        const stored = await d1Get(env, "sys_logs");
        if (stored) logs = JSON.parse(stored);
        logs.unshift({ ts, type, detail });
        if (logs.length > 50) logs = logs.slice(0, 50);
        await d1Put(env, "sys_logs", JSON.stringify(logs));
    } catch (e) {}
}

export async function handleLogs(request, env, isAuthorizedFn) {
    try {
        if (request.method === "POST") {
            const data = await request.json();
            if (!isAuthorizedFn(request, data)) {
                return new Response(JSON.stringify({ success: false }), {
                    status: 401,
                });
            }
            let logs = [];
            if (getDb(env)) {
                const stored = await d1Get(env, "sys_logs");
                if (stored) logs = JSON.parse(stored);
            }
            return new Response(JSON.stringify({ success: true, logs }), {
                status: 200,
            });
        }
        return new Response("OK", { status: 200 });
    } catch (e) {
        return new Response(JSON.stringify({ success: false }), {
            status: 400,
        });
    }
}
