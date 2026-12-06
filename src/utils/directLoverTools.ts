// Typed wrapper importing the exact patched Direct-Lover networking module
// so the interactive diagnostic lab and automated tests run identical code.
import * as rawNetUtils from "../../direct-lover-source/src/netUtils.js";

export interface DohExtractionResult {
  ipv4: string | null;
  noARecord: boolean;
  cnames: string[];
}

export interface ParsedRelayEndpoint {
  host: string;
  uriHost: string;
  port: number;
  explicitPort: boolean;
  isIpv6: boolean;
}

export interface TunnelDecision {
  action: "connect-ipv4" | "block-ipv6" | "passthrough-domain";
  connectAddr: string;
  reason: string;
  cnames: string[];
}

export const isIpv4Literal: (host: string) => boolean = rawNetUtils.isIpv4Literal;
export const isIpv6Literal: (host: string) => boolean = rawNetUtils.isIpv6Literal;
export const extractIpv4FromDoh: (dnsJson: unknown) => DohExtractionResult =
  rawNetUtils.extractIpv4FromDoh;
export const ipv4ToNat64: (ipv4: string, prefix: string) => string | null =
  rawNetUtils.ipv4ToNat64;
export const parseRelayEndpoint: (
  token: string,
  fallbackPort?: number,
) => ParsedRelayEndpoint | null = rawNetUtils.parseRelayEndpoint;
export const extractRelayHosts: (proxyIpString: string) => string[] =
  rawNetUtils.extractRelayHosts;

/**
 * Simulates the patched Direct-Lover tunnel.js IPv6-block & DoH resolution gate
 * for a given target address and optional DoH JSON response.
 */
export function evaluateTunnelTarget(
  targetAddr: string,
  blockIpv6: boolean,
  dohJson?: unknown,
): TunnelDecision {
  const cleanTarget = targetAddr.trim();
  if (blockIpv6 && isIpv6Literal(cleanTarget)) {
    return {
      action: "block-ipv6",
      connectAddr: "",
      reason: "Raw IPv6 target rejected before opening a Cloudflare outbound socket.",
      cnames: [],
    };
  }

  if (isIpv4Literal(cleanTarget)) {
    return {
      action: "connect-ipv4",
      connectAddr: cleanTarget,
      reason: "Direct IPv4 literal — bypasses DoH and connects over IPv4 (or Proxy IP on CF edge).",
      cnames: [],
    };
  }

  if (dohJson !== undefined) {
    const doh = extractIpv4FromDoh(dohJson);
    if (doh.ipv4) {
      return {
        action: "connect-ipv4",
        connectAddr: doh.ipv4,
        reason:
          doh.cnames.length > 0
            ? `Skipped ${doh.cnames.length} CNAME record(s) and locked onto IPv4 A record ${doh.ipv4}.`
            : `Resolved directly to IPv4 A record ${doh.ipv4}; Cloudflare AAAA fallback bypassed.`,
        cnames: doh.cnames,
      };
    }
    if (blockIpv6 && doh.noARecord) {
      return {
        action: "block-ipv6",
        connectAddr: "",
        reason: "DoH returned zero IPv4 A records (IPv6-only or NXDOMAIN); blocked to prevent AAAA leak.",
        cnames: doh.cnames,
      };
    }
  }

  return {
    action: "passthrough-domain",
    connectAddr: cleanTarget,
    reason: blockIpv6
      ? "DoH response unavailable — falls back to hostname (ensure customDns is reachable)."
      : "IPv6 blocking disabled — Cloudflare resolves domain dual-stack.",
    cnames: [],
  };
}

/**
 * Legacy broken Direct-Lover NAT64 logic (for side-by-side comparison in the diagnostic tool).
 */
export function legacyBrokenIpv4ToNat64(ipv4: string, prefix: string): string | null {
  if (!prefix || !ipv4) return null;
  const parts = ipv4.split(".");
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(parseInt(p, 10)))) return null;
  const hex = parts.map((p) => parseInt(p, 10).toString(16).padStart(2, "0")).join("");
  const suffix = hex.match(/.{1,4}/g)?.join(":") ?? "";
  return prefix.replace(/\/\d+$/, "").replace(/:$/, "") + "::" + suffix;
}

/**
 * Generates customized wrangler.toml content with the user's worker name, custom D1 binding, & D1 ID.
 */
export function buildWranglerToml(
  workerName: string,
  dbName: string,
  dbId: string,
  dbBinding = "ASSET_DB",
): string {
  const safeName = workerName.trim() || "kestrel-assets";
  const safeDbName = dbName.trim() || "kestrel-assets-db";
  const safeDbId = dbId.trim() || "YOUR_D1_DATABASE_ID_HERE";
  const safeBinding = dbBinding.trim().replace(/[^a-zA-Z0-9_]/g, "_").toUpperCase() || "ASSET_DB";
  return `name = "${safeName}"
main = "worker.js"
compatibility_date = "2024-03-01"
compatibility_flags = ["nodejs_compat"]

# D1 Database binding for persistent configuration and state
[[d1_databases]]
binding = "${safeBinding}"
database_name = "${safeDbName}"
database_id = "${safeDbId}"

# Optional: host your own dashboard.html and set DASHBOARD_URL below
[vars]
# DASHBOARD_URL = "https://your-static-host.example.com/console.html"
`;
}
