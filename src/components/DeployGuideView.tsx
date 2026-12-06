import React, { useState } from "react";
import {
  Check,
  Copy,
  Download,
  Terminal,
  Globe,
  ShieldCheck,
  Database,
  Layers,
} from "lucide-react";
import {
  StealthProfileConfig,
  sanitizeIdentifier,
  sanitizeRouteSegment,
} from "../utils/stealthForge";

interface DeployGuideViewProps {
  stealthConfig: StealthProfileConfig;
  wranglerToml: string;
  bundleBytes: number;
  onChangeWorkerName: (v: string) => void;
  onChangeDbName: (v: string) => void;
  onChangeDbId: (v: string) => void;
  onDownloadWorker: () => void;
  onDownloadPagesWorker: () => void;
  onDownloadRoutes: () => void;
  onDownloadToml: () => void;
}

type DeployTarget = "worker-cli" | "worker-dashboard" | "pages";

function CommandBlock({
  label,
  code,
  id,
  copiedId,
  onCopy,
}: {
  label?: string;
  code: string;
  id: string;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
}) {
  const isCopied = copiedId === id;
  return (
    <div className="border border-slate-200 bg-slate-950 text-slate-100 rounded-lg overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-800 bg-slate-900/80">
        <span className="text-xs font-mono text-slate-400">{label || "shell"}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
          aria-label={`Copy ${label || "command"}`}
        >
          {isCopied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3.5 text-xs leading-relaxed overflow-x-auto font-mono text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export const DeployGuideView: React.FC<DeployGuideViewProps> = ({
  stealthConfig,
  wranglerToml,
  bundleBytes,
  onChangeWorkerName,
  onChangeDbName,
  onChangeDbId,
  onDownloadWorker,
  onDownloadPagesWorker,
  onDownloadRoutes,
  onDownloadToml,
}) => {
  const [target, setTarget] = useState<DeployTarget>("pages");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const safeWorker = stealthConfig.workerName.trim() || "kestrel-assets";
  const safeDb = stealthConfig.dbName.trim() || "kestrel-db";
  const safeBinding = sanitizeIdentifier(stealthConfig.dbBinding, "EDGE_DB", true);
  const safeRoute = sanitizeRouteSegment(stealthConfig.apiRoute, "v2-edge9x");
  const safeKey = stealthConfig.masterKey.trim() || "Edge#9482!Key";
  const sizeKb = bundleBytes > 0 ? `${(bundleBytes / 1024).toFixed(1)} KB` : "104.5 KB";

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard blocked in some contexts; ignore quietly
    }
  };

  return (
    <div className="space-y-8">
      {/* Header summary strip */}
      <section className="border-b border-slate-200 pb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
          Build &amp; Deploy Your Personal Stealth Build
        </h1>
        <p className="mt-2 text-sm text-slate-600 max-w-3xl leading-relaxed">
          All steps below are synchronized with your{" "}
          <span className="font-medium text-slate-900">Stealth Forge</span> identity:{" "}
          <span className="font-medium text-slate-900">0/16 static signatures</span>,{" "}
          <span className="font-medium text-slate-900">IPv6 leak blocking</span>,{" "}
          <span className="font-medium text-slate-900">DoH CNAME-to-A resolution</span>, and{" "}
          <span className="font-medium text-slate-900">RFC 6052 NAT64 &amp; IPv6 ProxyIP parsing</span>.
        </p>

        {/* Key build metrics strip */}
        <dl className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
          <div>
            <dt className="text-xs font-medium text-slate-500">Minified Bundle</dt>
            <dd className="mt-0.5 text-sm font-mono font-medium text-slate-900 tabular-nums">
              {sizeKb} · ESM
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Custom D1 Binding</dt>
            <dd
              data-testid="deploy-db-binding"
              className="mt-0.5 text-sm font-mono font-medium text-slate-900"
            >
              D1: {safeBinding}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Secret Admin Route</dt>
            <dd
              data-testid="deploy-admin-route"
              className="mt-0.5 text-sm font-mono font-medium text-slate-900 truncate"
            >
              /{safeRoute}/dash
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Default IPv6 Gate</dt>
            <dd className="mt-0.5 text-sm font-mono font-medium text-emerald-700">
              blockIpv6 = true
            </dd>
          </div>
        </dl>
      </section>

      {/* Deployment Mode Switcher + Config Inputs */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            1. Select Deployment Method
          </div>
          <div
            role="tablist"
            aria-label="Deployment target"
            className="grid grid-cols-1 sm:grid-cols-3 gap-2"
          >
            <button
              type="button"
              role="tab"
              aria-selected={target === "worker-cli"}
              onClick={() => setTarget("worker-cli")}
              className={`flex items-center gap-2.5 px-3.5 py-2.5 text-left rounded-lg border text-sm font-medium transition-colors cursor-pointer ${
                target === "worker-cli"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
              }`}
            >
              <Terminal className="w-4 h-4 shrink-0" />
              <span>Worker (Wrangler CLI)</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={target === "worker-dashboard"}
              onClick={() => setTarget("worker-dashboard")}
              className={`flex items-center gap-2.5 px-3.5 py-2.5 text-left rounded-lg border text-sm font-medium transition-colors cursor-pointer ${
                target === "worker-dashboard"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
              }`}
            >
              <Globe className="w-4 h-4 shrink-0" />
              <span>Worker (Dashboard)</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={target === "pages"}
              onClick={() => setTarget("pages")}
              className={`flex items-center gap-2.5 px-3.5 py-2.5 text-left rounded-lg border text-sm font-medium transition-colors cursor-pointer ${
                target === "pages"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
              }`}
            >
              <Layers className="w-4 h-4 shrink-0" />
              <span>Cloudflare Pages</span>
            </button>
          </div>
        </div>

        {/* Inline Wrangler Parameters */}
        <div className="lg:col-span-5 border border-slate-200 rounded-lg p-4 bg-slate-50/70 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Deployment Parameters
            </span>
            <button
              type="button"
              onClick={onDownloadToml}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-900 hover:text-slate-700 underline underline-offset-2 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              wrangler.toml
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <label className="block">
              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                Worker / Project Name
              </span>
              <input
                type="text"
                value={stealthConfig.workerName}
                onChange={(e) => onChangeWorkerName(e.target.value)}
                placeholder="kestrel-assets"
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium text-slate-600 mb-1">
                D1 Database Name
              </span>
              <input
                type="text"
                value={stealthConfig.dbName}
                onChange={(e) => onChangeDbName(e.target.value)}
                placeholder="kestrel-db"
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
          </div>
          <label className="block">
            <span className="block text-[11px] font-medium text-slate-600 mb-1">
              D1 Database ID (paste after step 2)
            </span>
            <input
              type="text"
              value={stealthConfig.dbId}
              onChange={(e) => onChangeDbId(e.target.value)}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </label>
        </div>
      </section>

      {/* Step-by-step runbook based on selected mode */}
      <section className="space-y-6">
        {target === "worker-cli" && (
          <ol className="space-y-6">
            <li className="border-l-2 border-slate-900 pl-5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-950">
                  Step 1 — Download your forged <code className="font-mono">worker.js</code> &amp; authenticate Wrangler
                </h2>
                <span className="text-xs font-mono text-slate-500">Node.js 18+</span>
              </div>
              <p className="text-sm text-slate-600">
                Put your forged{" "}
                <button
                  type="button"
                  onClick={onDownloadWorker}
                  className="font-mono text-slate-900 underline underline-offset-2 cursor-pointer"
                >
                  worker.js
                </button>{" "}
                and{" "}
                <button
                  type="button"
                  onClick={onDownloadToml}
                  className="font-mono text-slate-900 underline underline-offset-2 cursor-pointer"
                >
                  wrangler.toml
                </button>{" "}
                into a clean folder (rename the folder to match your decoy project, e.g.{" "}
                <code className="text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">{safeWorker}/</code>), then log in to Cloudflare:
              </p>
              <CommandBlock
                id="cli-step1"
                label="bash — verify bundle & login"
                copiedId={copiedId}
                onCopy={handleCopy}
                code={`node --check worker.js\nnpx wrangler login`}
              />
            </li>

            <li className="border-l-2 border-slate-300 pl-5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-950">
                  Step 2 — Create your custom D1 database (<code className="font-mono">{safeBinding}</code>)
                </h2>
                <span className="text-xs font-mono text-slate-500">Required for settings</span>
              </div>
              <p className="text-sm text-slate-600">
                Create the D1 database and paste the returned <code className="text-slate-900">database_id</code>{" "}
                into the box above (or into <code className="text-slate-900">wrangler.toml</code>).
              </p>
              <CommandBlock
                id="cli-step2"
                label="bash — create D1 database"
                copiedId={copiedId}
                onCopy={handleCopy}
                code={`npx wrangler d1 create ${safeDb}`}
              />
            </li>

            <li className="border-l-2 border-slate-300 pl-5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-950">
                  Step 3 — Save <code className="font-mono">wrangler.toml</code> &amp; deploy Worker
                </h2>
                <span className="text-xs font-mono text-slate-500">nodejs_compat enabled</span>
              </div>
              <CommandBlock
                id="cli-toml"
                label="wrangler.toml"
                copiedId={copiedId}
                onCopy={handleCopy}
                code={wranglerToml.trim()}
              />
              <CommandBlock
                id="cli-deploy"
                label="bash — deploy worker"
                copiedId={copiedId}
                onCopy={handleCopy}
                code={`npx wrangler deploy`}
              />
            </li>
          </ol>
        )}

        {target === "worker-dashboard" && (
          <ol className="space-y-6">
            <li className="border-l-2 border-slate-900 pl-5 space-y-3">
              <h2 className="text-base font-semibold text-slate-950">
                Step 1 — Download your forged single-file <code className="font-mono">worker.js</code>
              </h2>
              <p className="text-sm text-slate-600">
                This single-file ESM bundle contains your personalized cover page, secret route,
                custom D1 binding, and zero default proxy keywords.
              </p>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={onDownloadWorker}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download worker.js ({sizeKb})
                </button>
              </div>
            </li>

            <li className="border-l-2 border-slate-300 pl-5 space-y-2">
              <h2 className="text-base font-semibold text-slate-950">
                Step 2 — Create Worker &amp; paste bundle in Cloudflare Dashboard
              </h2>
              <ul className="text-sm text-slate-600 space-y-1.5 list-disc pl-5">
                <li>
                  Open <span className="font-medium text-slate-900">Workers &amp; Pages → Create → Create Worker</span>, name it{" "}
                  <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">{safeWorker}</code>, and click <span className="font-medium text-slate-900">Deploy</span>.
                </li>
                <li>
                  Click <span className="font-medium text-slate-900">Edit code</span>, replace everything in <code className="font-mono text-slate-900">worker.js</code> with your forged bundle, and click <span className="font-medium text-slate-900">Deploy</span>.
                </li>
              </ul>
            </li>

            <li className="border-l-2 border-slate-300 pl-5 space-y-2">
              <h2 className="text-base font-semibold text-slate-950">
                Step 3 — Enable <code className="font-mono">nodejs_compat</code> &amp; bind D1 (<code className="font-mono">{safeBinding}</code>)
              </h2>
              <ul className="text-sm text-slate-600 space-y-1.5 list-disc pl-5">
                <li>
                  Go to <span className="font-medium text-slate-900">Storage &amp; Databases → D1 SQL Database → Create</span> and create{" "}
                  <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">{safeDb}</code>.
                </li>
                <li>
                  Open your Worker → <span className="font-medium text-slate-900">Settings → Bindings → Add → D1 Database</span>: set Variable name to{" "}
                  <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">{safeBinding}</code> and pick <code className="font-mono text-slate-900">{safeDb}</code>.
                </li>
                <li>
                  Under <span className="font-medium text-slate-900">Settings → Runtime → Compatibility flags</span>, add{" "}
                  <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">nodejs_compat</code> (compatibility date <code className="font-mono text-slate-900">2024-03-01</code> or newer), then save.
                </li>
              </ul>
            </li>
          </ol>
        )}

        {target === "pages" && (
          <ol className="space-y-6">
            <li className="border-l-2 border-slate-900 pl-5 space-y-3">
              <h2 className="text-base font-semibold text-slate-950">
                Step 1 — Prepare your Cloudflare Pages folder (<code className="font-mono">_worker.js</code> + <code className="font-mono">_routes.json</code>)
              </h2>
              <p className="text-sm text-slate-600">
                Download your forged <code className="font-mono text-slate-900">_worker.js</code> and{" "}
                <code className="font-mono text-slate-900">_routes.json</code> into an empty folder (e.g.{" "}
                <code className="font-mono text-slate-900">{safeWorker}-pages/</code>):
              </p>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={onDownloadPagesWorker}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download _worker.js ({sizeKb})
                </button>
                <button
                  type="button"
                  onClick={onDownloadRoutes}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download _routes.json
                </button>
              </div>
              <CommandBlock
                id="pages-cli"
                label="bash — optional CLI deploy to Cloudflare Pages"
                copiedId={copiedId}
                onCopy={handleCopy}
                code={`mkdir -p dist_pages\n# Place your downloaded _worker.js and _routes.json into dist_pages/\nnpx wrangler pages deploy dist_pages --project-name=${safeWorker}`}
              />
            </li>

            <li className="border-l-2 border-slate-300 pl-5 space-y-2">
              <h2 className="text-base font-semibold text-slate-950">
                Step 2 — Bind D1 (<code className="font-mono">{safeBinding}</code>) &amp; <code className="font-mono">nodejs_compat</code> on Pages
              </h2>
              <ul className="text-sm text-slate-600 space-y-1.5 list-disc pl-5">
                <li>
                  In Cloudflare Dashboard, go to <span className="font-medium text-slate-900">Workers &amp; Pages → Create → Pages → Direct Upload</span> and upload your folder containing <code className="font-mono text-slate-900">_worker.js</code> and <code className="font-mono text-slate-900">_routes.json</code>.
                </li>
                <li>
                  Open the Pages project → <span className="font-medium text-slate-900">Settings → Bindings → Add → D1 Database</span> → Variable name{" "}
                  <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">{safeBinding}</code> → choose <code className="font-mono text-slate-900">{safeDb}</code>.
                </li>
                <li>
                  Go to <span className="font-medium text-slate-900">Settings → Functions → Compatibility flags</span> → add{" "}
                  <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">nodejs_compat</code> for both Production &amp; Preview, then trigger one <span className="font-medium text-slate-900">Retry deployment</span> so bindings take effect.
                </li>
              </ul>
            </li>

            <li className="border-l-2 border-amber-500 pl-5 space-y-2">
              <h2 className="text-base font-semibold text-slate-950">
                Step 3 — Enable XHTTP (<code className="font-mono">stream-one</code>) via Custom Domain + gRPC
              </h2>
              <ul className="text-sm text-slate-600 space-y-1.5 list-disc pl-5">
                <li>
                  Cloudflare’s default <code className="font-mono text-slate-900">*.pages.dev</code> subdomain disables gRPC and returns <code className="font-mono text-slate-900">403 Forbidden</code> to Xray’s <code className="font-mono text-slate-900">application/grpc</code> stream-one requests (and buffers non-gRPC POST streams).
                </li>
                <li>
                  For working <span className="font-medium text-slate-900">XHTTP + TLS (stream-one)</span>: attach a <span className="font-medium text-slate-900">Custom Domain</span> in Pages → <span className="font-medium text-slate-900">Custom domains</span>, then open that domain in Cloudflare Dashboard → <span className="font-medium text-slate-900">Network → gRPC = On</span> (SSL/TLS set to <span className="font-medium text-slate-900">Full</span>), and open your panel via your custom domain.
                </li>
                <li>
                  If you only have <code className="font-mono text-slate-900">*.pages.dev</code> without a custom domain, select <span className="font-medium text-slate-900">WebSocket + TLS (ws)</span> in Stealth Forge (or append <code className="font-mono text-slate-900">&amp;transport=ws</code> to your subscription URL).
                </li>
              </ul>
            </li>
          </ol>
        )}

        {/* Shared Post-Deploy Steps */}
        <div className="border-t border-slate-200 pt-6 space-y-5">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Post-Deploy Configuration &amp; Verification
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-center gap-2 text-slate-950 font-semibold text-sm">
                <Database className="w-4 h-4 text-slate-700" />
                <span>Sign In to Your Private Admin Route</span>
              </div>
              <ol className="text-sm text-slate-600 space-y-2 list-decimal pl-5">
                <li>
                  Verify visiting <code className="font-mono text-xs text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">https://{safeWorker}.&lt;subdomain&gt;.workers.dev/</code> displays only your benign cover site (<code className="font-mono text-xs text-slate-900">/health</code> returns JSON).
                </li>
                <li>
                  Open your private panel at{" "}
                  <code className="font-mono text-xs text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">/{safeRoute}/dash</code> and sign in with your unique key{" "}
                  <code className="font-mono text-xs text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">{safeKey}</code>.
                </li>
                <li>
                  Add your OVH / Hetzner / residential Proxy IPs in <span className="font-medium text-slate-900">Backup Relay / Proxy IPs</span> (supports <code className="font-mono text-xs text-slate-900">IP:443#Tag</code> or bare/bracketed IPv6).
                </li>
                <li>
                  Keep <span className="font-medium text-slate-900">Custom DoH</span> set to <code className="font-mono text-xs text-slate-900">https://cloudflare-dns.com/dns-query</code> so CNAME-to-A resolution stays active.
                </li>
              </ol>
            </div>

            <div className="border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-center gap-2 text-slate-950 font-semibold text-sm">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <span>Import Config &amp; Verify Zero IPv6 Leak</span>
              </div>
              <ol className="text-sm text-slate-600 space-y-2 list-decimal pl-5">
                <li>
                  Copy your subscription URL from the dashboard (
                  <code className="font-mono text-xs text-slate-900">/{safeRoute}</code> for base64,{" "}
                  <code className="font-mono text-xs text-slate-900">/{safeRoute}?flag=raw</code> for raw URIs,{" "}
                  <code className="font-mono text-xs text-slate-900">/{safeRoute}?flag=vjson</code> for Xray JSON, or append{" "}
                  <code className="font-mono text-xs text-slate-900">&amp;transport=ws</code> for legacy WebSocket).
                </li>
                <li>
                  Import into <span className="font-medium text-slate-900">v2rayN / v2rayNG / Hiddify / Shadowrocket</span> running{" "}
                  <span className="font-medium text-slate-900">Xray-core v24.11+</span>. TLS configs use{" "}
                  <code className="font-mono text-xs text-slate-900">type=xhttp&amp;mode=stream-one&amp;alpn=h2</code> on{" "}
                  <code className="font-mono text-xs text-slate-900">/{stealthConfig.wsPath}</code> (Clash/Sing-box still connect over WebSocket on the same Pages worker).
                </li>
                <li>
                  Test on <span className="font-medium text-slate-900">browserleaks.com/ip</span> or <span className="font-medium text-slate-900">ipleak.net</span>:
                  <ul className="mt-1.5 space-y-1 text-xs text-slate-600 list-disc pl-4">
                    <li>Cloudflare-hosted sites show your <span className="font-medium text-slate-900">OVH / residential Proxy IPv4</span>.</li>
                    <li>Non-Cloudflare sites show standard IPv4 (never mixed with a Cloudflare IPv6 leak).</li>
                    <li>IPv6 check reports <span className="font-mono font-medium text-emerald-700">Not Detected</span>.</li>
                  </ul>
                </li>
              </ol>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
