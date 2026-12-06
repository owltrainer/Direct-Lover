import React, { useMemo, useState } from "react";
import { ShieldAlert, ShieldCheck, ArrowRight } from "lucide-react";
import {
  evaluateTunnelTarget,
  ipv4ToNat64,
  isIpv6Literal,
  legacyBrokenIpv4ToNat64,
  parseRelayEndpoint,
} from "../utils/directLoverTools";

interface TunnelPreset {
  id: string;
  label: string;
  target: string;
  dohJson?: Record<string, unknown>;
}

const TUNNEL_PRESETS: TunnelPreset[] = [
  {
    id: "ipv6-only",
    label: "api6.ipify.org (IPv6-only checker)",
    target: "api6.ipify.org",
    dohJson: { Status: 0, Authority: [{ name: "ipify.org", type: 6, data: "ns1.ipify.org." }] },
  },
  {
    id: "cname-chain",
    label: "www.icanhazip.com (CNAME → A)",
    target: "www.icanhazip.com",
    dohJson: {
      Status: 0,
      Answer: [
        { name: "www.icanhazip.com", type: 5, data: "icanhazip.com.cdn.cloudflare.net." },
        { name: "icanhazip.com.cdn.cloudflare.net", type: 1, data: "104.18.114.97" },
      ],
    },
  },
  {
    id: "raw-ipv6",
    label: "2606:4700:4700::1111 (Raw IPv6 literal)",
    target: "2606:4700:4700::1111",
  },
  {
    id: "direct-ipv4",
    label: "104.16.132.229 (Direct IPv4)",
    target: "104.16.132.229",
  },
];

export const DiagnosticLabView: React.FC = () => {
  // Panel 1: Tunnel IPv6 & DoH Gate Simulator
  const [selectedPresetId, setSelectedPresetId] = useState<string>(TUNNEL_PRESETS[0].id);
  const [targetInput, setTargetInput] = useState<string>(TUNNEL_PRESETS[0].target);
  const [blockIpv6, setBlockIpv6] = useState<boolean>(true);
  const [dohText, setDohText] = useState<string>(
    JSON.stringify(TUNNEL_PRESETS[0].dohJson, null, 2),
  );

  // Panel 2: NAT64 & Relay Parser Lab
  const [natIpv4, setNatIpv4] = useState<string>("1.1.1.1");
  const [natPrefix, setNatPrefix] = useState<string>("2001:67c:2960:6464::/96");
  const [relayToken, setRelayToken] = useState<string>(
    "[2001:67c:2960:6464::0101:0101]:2083#NAT64-DE",
  );
  const [fallbackPort, setFallbackPort] = useState<string>("443");

  const applyPreset = (preset: TunnelPreset) => {
    setSelectedPresetId(preset.id);
    setTargetInput(preset.target);
    setDohText(preset.dohJson ? JSON.stringify(preset.dohJson, null, 2) : "");
  };

  const tunnelVerdict = useMemo(() => {
    let parsedDoh: unknown = undefined;
    if (dohText.trim()) {
      try {
        parsedDoh = JSON.parse(dohText);
      } catch {
        parsedDoh = undefined;
      }
    }
    return evaluateTunnelTarget(targetInput, blockIpv6, parsedDoh);
  }, [targetInput, blockIpv6, dohText]);

  const legacyNat64 = useMemo(
    () => legacyBrokenIpv4ToNat64(natIpv4, natPrefix),
    [natIpv4, natPrefix],
  );
  const patchedNat64 = useMemo(
    () => ipv4ToNat64(natIpv4, natPrefix),
    [natIpv4, natPrefix],
  );
  const parsedRelay = useMemo(() => {
    const portNum = Number(fallbackPort) || 443;
    return parseRelayEndpoint(relayToken, portNum);
  }, [relayToken, fallbackPort]);

  const legacySplitPort = useMemo(() => {
    const parts = relayToken.split(":");
    const rawPort = parts[1] ? parts[1].split("#")[0].trim() : "";
    return rawPort ? String(Number(rawPort)) : String(Number(fallbackPort) || 443);
  }, [relayToken, fallbackPort]);

  return (
    <div className="space-y-8">
      <section className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
          Live Networking Diagnostic Lab
        </h1>
        <p className="mt-1.5 text-sm text-slate-600 max-w-3xl">
          Executes the exact patched{" "}
          <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">
            direct-lover-source/src/netUtils.js
          </code>{" "}
          functions live so you can verify DoH CNAME handling, IPv6 leak rejection, NAT64 synthesis,
          and IPv6 Proxy IP parsing before deploying.
        </p>
      </section>

      {/* Panel 1: Tunnel IPv6 & DoH Gate Simulator */}
      <section className="border border-slate-200 rounded-lg p-5 space-y-5 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-950">
              1. Tunnel IPv6 Gate &amp; DoH CNAME Resolver
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Simulates <code className="font-mono text-slate-700">src/tunnel.js</code> with real DoH JSON responses.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={blockIpv6}
              onChange={(e) => setBlockIpv6(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-slate-900"
            />
            <span className="font-mono">blockIpv6 = {String(blockIpv6)}</span>
          </label>
        </div>

        {/* Presets */}
        <div className="flex flex-wrap gap-2">
          {TUNNEL_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                selectedPresetId === preset.id
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 space-y-3">
            <label className="block">
              <span className="block text-xs font-medium text-slate-600 mb-1">
                Destination Target (Domain, IPv4, or IPv6)
              </span>
              <input
                type="text"
                value={targetInput}
                onChange={(e) => {
                  setSelectedPresetId("custom");
                  setTargetInput(e.target.value);
                }}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-slate-600 mb-1">
                Simulated DoH <code className="font-mono">type=A</code> JSON Response (optional for IP literals)
              </span>
              <textarea
                rows={6}
                value={dohText}
                onChange={(e) => {
                  setSelectedPresetId("custom");
                  setDohText(e.target.value);
                }}
                placeholder='{"Status": 0, "Answer": [{"type": 1, "data": "104.18.114.97"}]}'
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
          </div>

          <div className="lg:col-span-6 flex flex-col justify-between rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Patched Tunnel Verdict
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-mono font-semibold ${
                    tunnelVerdict.action === "block-ipv6"
                      ? "text-red-700"
                      : tunnelVerdict.action === "connect-ipv4"
                      ? "text-emerald-700"
                      : "text-amber-700"
                  }`}
                >
                  {tunnelVerdict.action === "block-ipv6" ? (
                    <ShieldAlert className="w-4 h-4" />
                  ) : (
                    <ShieldCheck className="w-4 h-4" />
                  )}
                  {tunnelVerdict.action.toUpperCase()}
                </span>
              </div>

              <p className="text-sm text-slate-700 leading-relaxed">{tunnelVerdict.reason}</p>

              <dl className="grid grid-cols-1 gap-2.5 pt-2 border-t border-slate-200 text-xs">
                <div className="flex items-center justify-between">
                  <dt className="text-slate-500">Resolved connectAddr</dt>
                  <dd className="font-mono font-medium text-slate-900">
                    {tunnelVerdict.connectAddr || "(socket closed — no leak)"}
                  </dd>
                </div>
                {tunnelVerdict.cnames.length > 0 && (
                  <div className="flex items-start justify-between gap-4">
                    <dt className="text-slate-500 shrink-0">Skipped CNAMEs</dt>
                    <dd className="font-mono text-slate-700 text-right">
                      {tunnelVerdict.cnames.join(" → ")}
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            <div className="text-[11px] text-slate-500 border-t border-slate-200 pt-3">
              When <code className="font-mono text-slate-700">connectAddr</code> is locked to an IPv4 A record, Cloudflare Workers cannot silently upgrade the socket to IPv6.
            </div>
          </div>
        </div>
      </section>

      {/* Panel 2: NAT64 Synthesis & Relay Endpoint Parser */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* NAT64 Comparison */}
        <section className="border border-slate-200 rounded-lg p-5 space-y-4 bg-white">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-950">
              2. RFC 6052 NAT64 Synthesis
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Compare upstream triple-colon bug vs patched <code className="font-mono">ipv4ToNat64()</code>.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-xs font-medium text-slate-600 mb-1">IPv4 Address</span>
              <input
                type="text"
                value={natIpv4}
                onChange={(e) => setNatIpv4(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-slate-600 mb-1">NAT64 /96 Prefix</span>
              <input
                type="text"
                value={natPrefix}
                onChange={(e) => setNatPrefix(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {["2001:67c:2960:6464::/96", "2001:67c:2b0:db32:0:1::/96", "2a00:1098:2b::/96"].map(
              (p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setNatPrefix(p)}
                  className="px-2 py-1 text-[11px] font-mono rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  {p}
                </button>
              ),
            )}
          </div>

          <div className="space-y-2.5 pt-2 border-t border-slate-100 text-xs">
            <div className="p-3 rounded-md bg-red-50/50 border border-red-200/80">
              <div className="flex items-center justify-between text-red-800 font-medium mb-1">
                <span>Upstream Direct-Lover (Broken)</span>
                <span className="font-mono">
                  {legacyNat64 && isIpv6Literal(legacyNat64) ? "Valid" : "Invalid IPv6"}
                </span>
              </div>
              <code className="font-mono text-slate-900 break-all">
                {legacyNat64 || "null"}
              </code>
            </div>

            <div className="p-3 rounded-md bg-emerald-50/50 border border-emerald-200/80">
              <div className="flex items-center justify-between text-emerald-800 font-medium mb-1">
                <span>Patched ipv4ToNat64()</span>
                <span className="font-mono">
                  {patchedNat64 && isIpv6Literal(patchedNat64) ? "Valid RFC 6052" : "Rejected"}
                </span>
              </div>
              <code className="font-mono text-slate-900 break-all">
                {patchedNat64 || "null (invalid input)"}
              </code>
            </div>
          </div>
        </section>

        {/* Relay Endpoint Parser */}
        <section className="border border-slate-200 rounded-lg p-5 space-y-4 bg-white">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-950">
              3. Proxy IP / Relay Endpoint Parser
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Tests <code className="font-mono">parseRelayEndpoint()</code> against IPv4, bracketed IPv6, and bare IPv6.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <label className="block sm:col-span-3">
              <span className="block text-xs font-medium text-slate-600 mb-1">Proxy IP Token</span>
              <input
                type="text"
                value={relayToken}
                onChange={(e) => setRelayToken(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
            <label className="block sm:col-span-1">
              <span className="block text-xs font-medium text-slate-600 mb-1">Target Port</span>
              <input
                type="text"
                value={fallbackPort}
                onChange={(e) => setFallbackPort(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {[
              "51.75.12.34:443#OVH",
              "[2001:67c:2960:6464::0101:0101]:2083#NAT64",
              "2001:67c:2960:6464::0101:0101#BareV6",
            ].map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => setRelayToken(sample)}
                className="px-2 py-1 text-[11px] font-mono rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                {sample}
              </button>
            ))}
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-2 text-xs">
            <div className="flex items-center justify-between py-1.5 px-3 rounded bg-slate-50 border border-slate-200">
              <span className="text-slate-500">Upstream .split(&quot;:&quot;) port</span>
              <span className="font-mono font-medium text-red-700 tabular-nums">
                {legacySplitPort}
              </span>
            </div>

            <div className="p-3 rounded-md bg-slate-950 text-slate-100 font-mono space-y-1.5">
              {parsedRelay ? (
                <>
                  <div className="flex items-center gap-2 text-emerald-400">
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>connect(&#123; hostname, port &#125;)</span>
                  </div>
                  <div className="pl-5 text-slate-200 break-all">
                    hostname: &quot;{parsedRelay.host}&quot;
                  </div>
                  <div className="pl-5 text-slate-200 tabular-nums">
                    port: {parsedRelay.port}{" "}
                    <span className="text-slate-400">
                      ({parsedRelay.explicitPort ? "explicit" : "inherited targetPort"})
                    </span>
                  </div>
                  <div className="pl-5 text-slate-400">
                    family: {parsedRelay.isIpv6 ? "IPv6 (unbracketed for workerd)" : "IPv4 / Domain"}
                  </div>
                </>
              ) : (
                <div className="text-red-400">Invalid relay token — skipped safely</div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
