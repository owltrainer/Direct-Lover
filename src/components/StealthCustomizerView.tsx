import React, { useState } from "react";
import {
  Check,
  Copy,
  Download,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  Globe,
  KeyRound,
  Layers,
  Rocket,
} from "lucide-react";
import {
  STEALTH_PERSONAS,
  StealthPersona,
  StealthProfileConfig,
  SignatureScanResult,
  sanitizeIdentifier,
  sanitizeRouteSegment,
  sanitizeWsPath,
} from "../utils/stealthForge";

interface StealthCustomizerViewProps {
  config: StealthProfileConfig;
  onChangeConfig: (next: StealthProfileConfig) => void;
  onSelectPersona: (persona: StealthPersona) => void;
  onRandomizeAll: () => void;
  scanResult: SignatureScanResult | null;
  buildHash: string;
  bundleBytes: number;
  templateReady: boolean;
  onDownloadWorker: () => void;
  onDownloadPagesWorker: () => void;
  onDownloadToml: () => void;
  onDownloadRoutes: () => void;
  onCopyWorker: () => Promise<boolean>;
  onOpenOneClickDeploy: () => void;
}

export const StealthCustomizerView: React.FC<StealthCustomizerViewProps> = ({
  config,
  onChangeConfig,
  onSelectPersona,
  onRandomizeAll,
  scanResult,
  buildHash,
  bundleBytes,
  templateReady,
  onDownloadWorker,
  onDownloadPagesWorker,
  onDownloadToml,
  onDownloadRoutes,
  onCopyWorker,
  onOpenOneClickDeploy,
}) => {
  const [copiedWorker, setCopiedWorker] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);

  const updateField = <K extends keyof StealthProfileConfig>(
    key: K,
    value: StealthProfileConfig[K],
  ) => {
    onChangeConfig({ ...config, [key]: value });
  };

  const safeRoute = sanitizeRouteSegment(config.apiRoute, "v2-edge9x");
  const safeWs = sanitizeWsPath(config.wsPath, "api/v2/events");
  const safeBinding = sanitizeIdentifier(config.dbBinding, "EDGE_DB", true);
  const safeTable = sanitizeIdentifier(config.kvTable, "edge_state_v2", false);
  const safeWorker = config.workerName.trim() || "kestrel-assets";
  const sizeKb = bundleBytes > 0 ? `${(bundleBytes / 1024).toFixed(1)} KB` : "104.5 KB";
  const isClean = scanResult ? scanResult.totalHits === 0 : true;

  const handleCopyCode = async () => {
    const ok = await onCopyWorker();
    if (ok) {
      setCopiedWorker(true);
      setTimeout(() => setCopiedWorker(false), 2000);
    }
  };

  const handleCopyHash = async () => {
    if (!buildHash || buildHash === "computing...") return;
    try {
      await navigator.clipboard.writeText(buildHash);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-8">
      {/* Header + Primary Randomize Action */}
      <section className="border-b border-slate-200 pb-6">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
              Personal Stealth Worker Forge
            </h1>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Generate your own unique, zero-signature Cloudflare Worker &amp; Pages build.
              Strips the default 105 KB proxy HTML portals, eliminates static protocol keywords,
              camouflages WebSocket paths, and binds a private admin route, master key, and D1 schema
              so your deployment never matches public templates.
            </p>
          </div>
          <button
            type="button"
            onClick={onRandomizeAll}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Randomize Identity
          </button>
        </div>

        {/* Live Telemetry & Verification Metrics */}
        <dl className="mt-5 grid grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
          <div>
            <dt className="text-xs font-medium text-slate-500">Static Signature Audit</dt>
            <dd
              data-testid="signature-audit-value"
              className={`mt-1 flex items-center gap-1.5 text-sm font-mono font-semibold tabular-nums ${
                isClean ? "text-emerald-700" : "text-amber-700"
              }`}
            >
              {isClean ? (
                <ShieldCheck className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>
                {scanResult
                  ? `${scanResult.totalHits} / ${scanResult.checkedCount} hits`
                  : "Scanning..."}
              </span>
            </dd>
          </div>

          <div>
            <dt className="text-xs font-medium text-slate-500">Unique SHA-256 Hash</dt>
            <dd className="mt-1 flex items-center gap-1.5">
              <span
                data-testid="build-hash-value"
                className="text-sm font-mono font-medium text-slate-900 tabular-nums truncate"
                title={buildHash}
              >
                {buildHash.length > 16 ? `${buildHash.slice(0, 16)}…` : buildHash}
              </span>
              <button
                type="button"
                onClick={handleCopyHash}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Copy full SHA-256 build hash"
              >
                {copiedHash ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </dd>
          </div>

          <div>
            <dt className="text-xs font-medium text-slate-500">Forged Bundle Size</dt>
            <dd
              data-testid="bundle-size-value"
              className="mt-1 text-sm font-mono font-medium text-slate-900 tabular-nums"
            >
              {sizeKb}{" "}
              <span className="text-xs text-slate-500 font-sans">
                ({config.bundleFormat === "encoded" ? "XOR Encoded" : "Compact Minified"})
              </span>
            </dd>
          </div>

          <div>
            <dt className="text-xs font-medium text-slate-500">Private Admin Entry</dt>
            <dd
              data-testid="admin-route-preview"
              className="mt-1 text-sm font-mono font-medium text-slate-900 truncate"
            >
              /{safeRoute}/dash
            </dd>
          </div>
        </dl>

        {!isClean && scanResult && (
          <div className="mt-4 rounded-md border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">Flagged keyword detected in your custom fields:</span>{" "}
              {scanResult.matches.map((m) => `${m.label} (${m.count})`).join(", ")}. Rename the
              field to a neutral service word to return to 0 hits.
            </div>
          </div>
        )}
      </section>

      {/* Step 1: Camouflage Persona Quick-Picks */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            1. Choose Benign Cover Persona
          </h2>
          <span className="text-xs text-slate-500">
            Updates cover page, WS path, worker name &amp; D1 binding
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {STEALTH_PERSONAS.map((persona) => {
            const isActive = config.brandName === persona.brandName;
            return (
              <button
                key={persona.id}
                type="button"
                onClick={() => onSelectPersona(persona)}
                className={`text-left p-3.5 rounded-lg border transition-colors cursor-pointer ${
                  isActive
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50"
                }`}
              >
                <div className="text-xs font-semibold">{persona.label}</div>
                <div
                  className={`mt-1 text-xs truncate ${
                    isActive ? "text-slate-300" : "text-slate-600"
                  }`}
                >
                  {persona.brandName}
                </div>
                <div
                  className={`mt-2 text-[11px] font-mono truncate ${
                    isActive ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  /{persona.wsPath} · {persona.dbBinding}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Step 2: Two-Column Detailed Customization */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Left Card: Cover Site & Decoy Behavior */}
        <div className="border border-slate-200 rounded-lg p-5 space-y-4 bg-white">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <Globe className="w-4 h-4 text-slate-700" />
            <h2 className="text-sm font-semibold text-slate-950">
              Decoy Front &amp; Cover Identity
            </h2>
          </div>

          <div className="space-y-3.5">
            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Cover Service Name
              </span>
              <input
                type="text"
                value={config.brandName}
                onChange={(e) => updateField("brandName", e.target.value)}
                placeholder="Kestrel Edge Assets"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Cover Status Tagline
              </span>
              <input
                type="text"
                value={config.tagline}
                onChange={(e) => updateField("tagline", e.target.value)}
                placeholder="Regional static delivery and cache status node"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">
                Root Path (<code className="font-mono">/</code>) Response Mode
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => updateField("decoyMode", "static")}
                  className={`px-3 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                    config.decoyMode === "static"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <div>Static Status Site</div>
                  <div
                    className={`text-[11px] font-normal mt-0.5 ${
                      config.decoyMode === "static" ? "text-slate-300" : "text-slate-500"
                    }`}
                  >
                    Instant local HTML + /health
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => updateField("decoyMode", "proxy")}
                  className={`px-3 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                    config.decoyMode === "proxy"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <div>Reverse-Proxy Site</div>
                  <div
                    className={`text-[11px] font-normal mt-0.5 ${
                      config.decoyMode === "proxy" ? "text-slate-300" : "text-slate-500"
                    }`}
                  >
                    Mirrors decoy URL below
                  </div>
                </button>
              </div>
            </div>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Decoy Upstream URL (used when Reverse-Proxy mode is active)
              </span>
              <input
                type="url"
                value={config.decoyUrl}
                onChange={(e) => updateField("decoyUrl", e.target.value)}
                placeholder="https://www.cloudflarestatus.com"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Unique Build Salt (changes Hardware ID &amp; bundle SHA-256)
              </span>
              <input
                type="text"
                value={config.buildSalt}
                onChange={(e) => updateField("buildSalt", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
          </div>
        </div>

        {/* Right Card: Private Routes, Auth & D1 Storage */}
        <div className="border border-slate-200 rounded-lg p-5 space-y-4 bg-white">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <KeyRound className="w-4 h-4 text-slate-700" />
            <h2 className="text-sm font-semibold text-slate-950">
              Private Routes, Credentials &amp; D1 Schema
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Worker / Pages Name
              </span>
              <input
                type="text"
                value={config.workerName}
                onChange={(e) => updateField("workerName", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Secret Admin Route (replaces /sync)
              </span>
              <input
                type="text"
                data-testid="input-api-route"
                value={config.apiRoute}
                onChange={(e) => updateField("apiRoute", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Initial Master Key (replaces admin)
              </span>
              <input
                type="text"
                data-testid="input-master-key"
                value={config.masterKey}
                onChange={(e) => updateField("masterKey", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Camouflaged Stream Path (XHTTP &amp; WS)
              </span>
              <input
                type="text"
                value={config.wsPath}
                onChange={(e) => updateField("wsPath", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <div className="sm:col-span-2">
              <span className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Subscription Transport (Worker accepts both XHTTP &amp; WS simultaneously)
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="transport-xhttp-btn"
                  onClick={() => updateField("transport", "xhttp")}
                  className={`px-3 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                    config.transport === "xhttp"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <div>XHTTP + TLS (stream-one)</div>
                  <div
                    className={`text-[11px] font-normal mt-0.5 ${
                      config.transport === "xhttp" ? "text-slate-300" : "text-slate-500"
                    }`}
                  >
                    HTTP/2 full-duplex · Xray v24.11+
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="transport-ws-btn"
                  onClick={() => updateField("transport", "ws")}
                  className={`px-3 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                    config.transport === "ws"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <div>WebSocket + TLS (ws)</div>
                  <div
                    className={`text-[11px] font-normal mt-0.5 ${
                      config.transport === "ws" ? "text-slate-300" : "text-slate-500"
                    }`}
                  >
                    Works on *.pages.dev · All clients
                  </div>
                </button>
              </div>
              {config.transport === "xhttp" && (
                <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-900">
                  <span className="font-semibold">Cloudflare requirement:</span> XHTTP{" "}
                  <code className="font-mono">stream-one</code> requires a{" "}
                  <span className="font-medium">Custom Domain</span> with{" "}
                  <span className="font-medium">Network → gRPC = On</span>. Default{" "}
                  <code className="font-mono">*.pages.dev</code> /{" "}
                  <code className="font-mono">*.workers.dev</code> blocks{" "}
                  <code className="font-mono">application/grpc</code> with 403—use WebSocket (
                  <code className="font-mono">ws</code>) if you have no custom domain.
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <span className="block text-xs font-medium text-slate-700 mb-1.5">
                Bundle Encoding Mode
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="format-encoded-btn"
                  onClick={() => updateField("bundleFormat", "encoded")}
                  className={`px-3 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                    config.bundleFormat === "encoded"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <div>XOR String-Table (Final-Direct-Lover)</div>
                  <div
                    className={`text-[11px] font-normal mt-0.5 ${
                      config.bundleFormat === "encoded" ? "text-slate-300" : "text-slate-500"
                    }`}
                  >
                    ~246 KB · Randomized _0x_key + _0x_tbl
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="format-compact-btn"
                  onClick={() => updateField("bundleFormat", "compact")}
                  className={`px-3 py-2 rounded-md border text-xs font-medium text-left transition-colors cursor-pointer ${
                    config.bundleFormat === "compact"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <div>Compact Minified ESM</div>
                  <div
                    className={`text-[11px] font-normal mt-0.5 ${
                      config.bundleFormat === "compact" ? "text-slate-300" : "text-slate-500"
                    }`}
                  >
                    ~110 KB · Fast cold start · 0/16 hits
                  </div>
                </button>
              </div>
            </div>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                D1 Binding Name (replaces IOT_DB)
              </span>
              <input
                type="text"
                value={config.dbBinding}
                onChange={(e) => updateField("dbBinding", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                D1 Database Name
              </span>
              <input
                type="text"
                value={config.dbName}
                onChange={(e) => updateField("dbName", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                SQLite Table Name (replaces kv_store)
              </span>
              <input
                type="text"
                value={config.kvTable}
                onChange={(e) => updateField("kvTable", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                Internal Lock &amp; API Key Prefix
              </span>
              <input
                type="text"
                value={config.keyPrefix}
                onChange={(e) => updateField("keyPrefix", e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
          </div>
        </div>
      </section>

      {/* Step 3: Live Endpoint Footprint & Export Bar */}
      <section className="border border-slate-200 rounded-lg overflow-hidden bg-white">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-slate-700" />
            <h2 className="text-sm font-semibold text-slate-950">
              Forged Worker Surface &amp; Direct Export
            </h2>
          </div>
          <span className="text-xs font-mono text-slate-500">
            {templateReady ? "Forged live in browser · Ready to deploy" : "Loading template..."}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/40 text-slate-500">
                <th className="py-2 px-5 font-medium">Surface</th>
                <th className="py-2 px-5 font-medium">Your Personalized Value</th>
                <th className="py-2 px-5 font-medium">What Was Hidden / Replaced</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="py-2.5 px-5 font-medium text-slate-700 whitespace-nowrap">
                  Public Root
                </td>
                <td className="py-2.5 px-5 font-mono text-slate-900">
                  https://{safeWorker}.&lt;sub&gt;.workers.dev/ ({config.decoyMode})
                </td>
                <td className="py-2.5 px-5 text-slate-500">
                  Replaced 49 KB Direct-Lover Deployer HTML &amp; /deploy /docs /wiki /help
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-5 font-medium text-slate-700 whitespace-nowrap">
                  Health Check
                </td>
                <td className="py-2.5 px-5 font-mono text-slate-900">GET /health</td>
                <td className="py-2.5 px-5 text-slate-500">
                  Returns benign JSON service status ({config.brandName || "Edge Service"})
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-5 font-medium text-slate-700 whitespace-nowrap">
                  Admin Dashboard
                </td>
                <td className="py-2.5 px-5 font-mono text-slate-900">
                  /{safeRoute}/dash · Key: {config.masterKey}
                </td>
                <td className="py-2.5 px-5 text-slate-500">
                  Replaced public /sync/dash + default master key &quot;admin&quot;
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-5 font-medium text-slate-700 whitespace-nowrap">
                  Tunnel Stream
                </td>
                <td
                  data-testid="stream-surface-preview"
                  className="py-2.5 px-5 font-mono text-slate-900"
                >
                  {config.transport === "xhttp"
                    ? `POST /${safeWs} (xhttp · stream-one · h2)`
                    : `WSS /${safeWs}?s=<session>&c=0 (ws)`}
                </td>
                <td className="py-2.5 px-5 text-slate-500">
                  Verified TransformStream + gRPC-framed XHTTP stream-one (also accepts /{safeRoute}) + WS
                </td>
              </tr>
              <tr>
                <td className="py-2.5 px-5 font-medium text-slate-700 whitespace-nowrap">
                  D1 Storage
                </td>
                <td className="py-2.5 px-5 font-mono text-slate-900">
                  binding = &quot;{safeBinding}&quot; · table {safeTable}
                </td>
                <td className="py-2.5 px-5 text-slate-500">
                  Replaced default IOT_DB binding &amp; kv_store table (legacy fallback preserved)
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="px-5 py-4 border-t border-slate-200 bg-slate-50/50 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={!templateReady}
            onClick={onDownloadWorker}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download worker.js ({sizeKb})
          </button>
          <button
            type="button"
            disabled={!templateReady}
            onClick={onDownloadPagesWorker}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-300 bg-white text-slate-900 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download Pages _worker.js
          </button>
          <button
            type="button"
            onClick={onDownloadToml}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            wrangler.toml
          </button>
          <button
            type="button"
            onClick={onDownloadRoutes}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            _routes.json
          </button>
          <button
            type="button"
            onClick={onOpenOneClickDeploy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-emerald-700 text-white text-xs font-medium hover:bg-emerald-800 transition-colors cursor-pointer"
          >
            <Rocket className="w-3.5 h-3.5" />
            1-Click Deploy / GitHub Kit
          </button>
          <button
            type="button"
            disabled={!templateReady}
            onClick={handleCopyCode}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer ml-auto"
          >
            {copiedWorker ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span className="text-emerald-700">Copied Forged worker.js</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Forged Code</span>
              </>
            )}
          </button>
        </div>
      </section>
    </div>
  );
};
