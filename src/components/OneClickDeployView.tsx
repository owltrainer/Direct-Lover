import React, { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  Rocket,
  ShieldCheck,
  AlertTriangle,
  Loader2,
  FolderArchive,
  GitBranch,
  Terminal,
  Server,
  Globe,
  KeyRound,
  Wand2,
} from "lucide-react";
import {
  sanitizeIdentifier,
  sanitizeRouteSegment,
  sanitizeWsPath,
  rotateXorMaterial,
  type StealthProfileConfig,
} from "../utils/stealthForge";
import {
  CORS_RELAY_WORKER_SNIPPET,
  PROWLVP_RELAY_URL,
  RELAY_PRESETS,
  buildTokenTemplateUrl,
  discoverAccountsInBrowser,
  deployCloudflareInBrowser,
  verifyCloudflareInBrowser,
  type DeployResult,
  type DeployStepLog,
} from "../utils/cloudflareDeployClient";

interface OneClickDeployViewProps {
  config: StealthProfileConfig;
  forgedCode: string;
  bundleBytes: number;
  templateReady: boolean;
  onChangeConfig: (next: StealthProfileConfig) => void;
  onDownloadGithubKitZip: () => void;
  onDownloadGithubIndex: () => void;
  onDownloadGithubWorkflow: () => void;
}

export const OneClickDeployView: React.FC<OneClickDeployViewProps> = ({
  config,
  forgedCode,
  bundleBytes,
  templateReady,
  onChangeConfig,
  onDownloadGithubKitZip,
  onDownloadGithubIndex,
  onDownloadGithubWorkflow,
}) => {
  // Kept strictly in component memory — never saved to localStorage
  const [accountId, setAccountId] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [target, setTarget] = useState<"worker" | "pages">("worker");

  // Auto-detect whether Express server backend is available (self-hosted)
  // vs static GitHub Pages host (uses browser direct / personal CORS relay mode)
  const [serverAvailable, setServerAvailable] = useState<boolean | null>(null);
  const [deployMode, setDeployMode] = useState<"server" | "browser">("server");
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(PROWLVP_RELAY_URL);
  const [relayChoice, setRelayChoice] = useState<"prowlvp" | "direct" | "custom">("prowlvp");
  const [rotateAfterDeploy, setRotateAfterDeploy] = useState(true);
  const [rotatedNote, setRotatedNote] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [accountChoices, setAccountChoices] = useState<Array<{ id: string; name: string }>>([]);
  const [showRelaySnippet, setShowRelaySnippet] = useState(false);

  const [verifying, setVerifying] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [deploying, setDeploying] = useState(false);
  const [deployError, setDeployError] = useState<string | null>(null);
  const [deployLogs, setDeployLogs] = useState<DeployStepLog[]>([]);
  const [result, setResult] = useState<DeployResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/cf/status")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        const hasServer = Boolean(data && data.ok && data.mode === "server");
        setServerAvailable(hasServer);
        setDeployMode(hasServer ? "server" : "browser");
      })
      .catch(() => {
        if (!active) return;
        setServerAvailable(false);
        setDeployMode("browser");
      });
    return () => {
      active = false;
    };
  }, []);

  const safeBinding = sanitizeIdentifier(config.dbBinding, "EDGE_DB", true);
  const safeRoute = sanitizeRouteSegment(config.apiRoute, "v2-edge9x");
  const safeWsPath = sanitizeWsPath(config.wsPath, "api/v2/events");
  const sizeKb = bundleBytes > 0 ? `${(bundleBytes / 1024).toFixed(1)} KB` : "Loading...";

  const handleCopy = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(id);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const pickRelay = (id: "prowlvp" | "direct" | "custom") => {
    setRelayChoice(id);
    const preset = RELAY_PRESETS.find((r) => r.id === id);
    if (preset && preset.url) setApiBaseUrl(preset.url);
    if (id === "custom") setApiBaseUrl("");
  };

  // Fresh random token name on every click; Cloudflare pre-fills the permissions from the URL.
  const openTokenPage = () => {
    window.open(buildTokenTemplateUrl(), "_blank", "noopener,noreferrer");
  };

  const detectAccount = async (): Promise<string | null> => {
    if (apiToken.trim().length < 10) {
      setVerifyMsg({ ok: false, text: "Paste the API token first." });
      return null;
    }
    setDetecting(true);
    try {
      let accounts: Array<{ id: string; name: string }> = [];
      let err = "";
      if (deployMode === "server" && serverAvailable) {
        const resp = await fetch("/api/cf/accounts", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiToken.trim()}` },
        });
        const data = await resp.json();
        if (resp.ok && data.ok) accounts = data.accounts || [];
        else err = data.error || "Could not list accounts.";
      } else {
        const res = await discoverAccountsInBrowser(apiToken.trim(), apiBaseUrl);
        if (res.ok) accounts = res.accounts;
        else err = res.error || "Could not list accounts.";
        if (res.corsBlocked) setShowRelaySnippet(true);
      }
      if (accounts.length === 0) {
        setVerifyMsg({ ok: false, text: err || "No account found for this token." });
        return null;
      }
      setAccountChoices(accounts.length > 1 ? accounts : []);
      setAccountId(accounts[0].id);
      setVerifyMsg({
        ok: true,
        text:
          accounts.length > 1
            ? `Found ${accounts.length} accounts - pick one below.`
            : `Account detected: ${accounts[0].name}`,
      });
      return accounts[0].id;
    } catch {
      setVerifyMsg({ ok: false, text: "Could not reach the API / relay." });
      return null;
    } finally {
      setDetecting(false);
    }
  };

  // After a successful deploy: remember the D1 id and (optionally) re-key the XOR table for the next build.
  const afterDeploy = (databaseId?: string) => {
    let next: StealthProfileConfig = config;
    if (databaseId && databaseId !== config.dbId) next = { ...next, dbId: databaseId };
    if (rotateAfterDeploy) {
      next = rotateXorMaterial(next);
      setRotatedNote(true);
    }
    if (next !== config) onChangeConfig(next);
  };

  const validateInputs = (acct: string): string | null => {
    if (!/^[a-f0-9]{32}$/i.test(acct)) {
      return "Cloudflare Account ID must be a 32-character hexadecimal string.";
    }
    if (apiToken.trim().length < 10) {
      return "Please enter a valid Cloudflare API Token.";
    }
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(config.workerName.trim().toLowerCase())) {
      return "Worker / Project Name must use lowercase letters, digits, and hyphens only.";
    }
    if (!forgedCode) {
      return "Forged worker bundle is still loading. Please wait a second and try again.";
    }
    return null;
  };

  const handleVerify = async () => {
    setVerifyMsg(null);
    setDeployError(null);
    if (apiToken.trim().length < 10) {
      setVerifyMsg({ ok: false, text: "Enter your Cloudflare API Token first." });
      return;
    }
    let acct = accountId.trim();
    if (!acct) {
      const found = await detectAccount();
      if (!found) return;
      acct = found;
    }
    if (!/^[a-f0-9]{32}$/i.test(acct)) {
      setVerifyMsg({
        ok: false,
        text: "Account ID must be a 32-character hexadecimal string.",
      });
      return;
    }

    setVerifying(true);
    try {
      if (deployMode === "server" && serverAvailable) {
        const resp = await fetch("/api/cf/verify", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiToken.trim()}`,
          },
          body: JSON.stringify({ accountId: acct }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) {
          setVerifyMsg({
            ok: false,
            text: data.error || "Cloudflare authentication failed.",
          });
        } else {
          const subInfo = data.workersSubdomain
            ? ` · workers.dev subdomain: ${data.workersSubdomain}.workers.dev`
            : "";
          setVerifyMsg({
            ok: true,
            text: `Connected to "${data.accountName}"${subInfo}`,
          });
        }
      } else {
        const res = await verifyCloudflareInBrowser(
          acct,
          apiToken.trim(),
          apiBaseUrl,
        );
        if (!res.ok) {
          setVerifyMsg({ ok: false, text: res.error || "Verification failed." });
          if (res.corsBlocked) setShowRelaySnippet(true);
        } else {
          const subInfo = res.workersSubdomain
            ? ` · workers.dev subdomain: ${res.workersSubdomain}.workers.dev`
            : "";
          setVerifyMsg({
            ok: true,
            text: `Connected to "${res.accountName}"${subInfo}`,
          });
        }
      }
    } catch {
      setVerifyMsg({
        ok: false,
        text: "Could not reach deploy endpoint.",
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleDeploy = async () => {
    setDeployError(null);
    setResult(null);

    let acct = accountId.trim();
    if (!acct && apiToken.trim().length >= 10) {
      const found = await detectAccount();
      if (found) acct = found;
    }
    setRotatedNote(false);
    const validationErr = validateInputs(acct);
    if (validationErr) {
      setDeployError(validationErr);
      return;
    }

    const cleanName = config.workerName.trim().toLowerCase();
    const cleanD1 = config.dbName.trim() || `${cleanName}-db`;

    setDeploying(true);
    setDeployLogs([
      {
        step: "init",
        status: "info",
        detail: `Starting 1-click ${target === "worker" ? "Cloudflare Workers" : "Cloudflare Pages"} deployment for "${cleanName}" (${sizeKb}, route /${safeRoute})...`,
      },
    ]);

    try {
      if (deployMode === "server" && serverAvailable) {
        const resp = await fetch("/api/cf/deploy", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiToken.trim()}`,
          },
          body: JSON.stringify({
            accountId: acct,
            target,
            workerName: cleanName,
            d1Name: cleanD1,
            dbBinding: safeBinding,
            apiRoute: safeRoute,
            workerCode: forgedCode,
          }),
        });
        const data = await resp.json();

        if (Array.isArray(data.steps) && data.steps.length > 0) {
          setDeployLogs(data.steps);
        }

        if (!resp.ok || !data.ok) {
          setDeployError(data.error || "Deployment failed.");
          return;
        }

        setResult({
          target: data.target,
          databaseId: data.databaseId,
          rootUrl: data.rootUrl,
          dashboardUrl: data.dashboardUrl,
          subPortalUrl: data.subPortalUrl,
          subUrl: data.subUrl,
          rawSubUrl: data.rawSubUrl,
          xhttpSubUrl: data.xhttpSubUrl,
          steps: data.steps || [],
        });

        afterDeploy(data.databaseId);
      } else {
        const outcome = await deployCloudflareInBrowser(
          {
            accountId: acct,
            apiToken: apiToken.trim(),
            target,
            workerName: cleanName,
            d1Name: cleanD1,
            dbBinding: safeBinding,
            apiRoute: safeRoute,
            workerCode: forgedCode,
            apiBaseUrl,
          },
          (step) => setDeployLogs((prev) => [...prev, step]),
        );

        if (!outcome.ok) {
          setDeployError(outcome.error);
          if (outcome.corsBlocked) setShowRelaySnippet(true);
          return;
        }

        setResult(outcome.result);
        afterDeploy(outcome.result.databaseId);
      }
    } catch {
      setDeployError("Network error communicating with deployment API.");
    } finally {
      setDeploying(false);
    }
  };

  const resultRows = result
    ? [
        {
          id: "sub",
          label: "Subscription Link & Live Admin Dashboard",
          value: result.dashboardUrl,
          isLink: true,
        },
        {
          id: "key",
          label: "Master Login Key",
          value: config.masterKey,
          isLink: false,
        },
        {
          id: "portal",
          label: "User Subscription Portal Page",
          value: result.subPortalUrl,
          isLink: true,
        },
        {
          id: "raw",
          label: "Raw VLESS / Trojan URI Feed",
          value: result.rawSubUrl,
          isLink: true,
        },
        {
          id: "xhttp",
          label: "XHTTP Stream-One Dual Subscription",
          value: result.xhttpSubUrl,
          isLink: true,
        },
        {
          id: "d1",
          label: `Provisioned D1 Database (${safeBinding})`,
          value: result.databaseId,
          isLink: false,
        },
      ]
    : [];

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <section className="border-b border-slate-200 pb-6">
        <div className="max-w-3xl">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
            1-Click Cloudflare Deployer &amp; GitHub Pages Kit
          </h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            Automatically uses every setting you picked in{" "}
            <span className="font-medium text-slate-900">Stealth Forge</span> (your forged{" "}
            <code className="font-mono text-xs">worker.js</code>, secret route, master key, stream
            path, transport, and D1 binding). Works right here via the built-in server{" "}
            <span className="font-medium text-slate-900">and</span> when hosted statically on your
            own GitHub Pages site.
          </p>
        </div>
      </section>

      {/* Live Synced Stealth Forge Profile Bar */}
      <section
        data-testid="synced-forge-summary"
        className="rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-3 grid grid-cols-2 md:grid-cols-5 gap-3 text-xs"
      >
        <div>
          <div className="text-[11px] text-slate-500">Forged Bundle</div>
          <div className="font-mono font-medium text-slate-900 truncate">
            {config.bundleFormat === "encoded" ? "XOR Encoded" : "Compact"} · {sizeKb}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Secret Route</div>
          <div className="font-mono font-medium text-slate-900 truncate">/{safeRoute}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Stream Path</div>
          <div className="font-mono font-medium text-slate-900 truncate">
            /{safeWsPath} ({config.transport})
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">D1 Binding</div>
          <div className="font-mono font-medium text-slate-900 truncate">{safeBinding}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Master Key</div>
          <div className="font-mono font-medium text-slate-900 truncate">{config.masterKey}</div>
        </div>
      </section>

      {/* Option 1: Live 1-Click Deployer */}
      <section className="border border-slate-200 rounded-lg bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Rocket className="w-4 h-4 text-slate-800" />
            <h2 className="text-sm font-semibold text-slate-950">
              Option 1 — Deploy Forged Build to Cloudflare
            </h2>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            {serverAvailable && (
              <button
                type="button"
                data-testid="mode-server-btn"
                onClick={() => setDeployMode("server")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                  deployMode === "server"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Server className="w-3 h-3" />
                App Server (Zero CORS)
              </button>
            )}
            <button
              type="button"
              data-testid="mode-browser-btn"
              onClick={() => setDeployMode("browser")}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                deployMode === "browser"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <Globe className="w-3 h-3" />
              GitHub Pages / Relay
            </button>
          </div>
        </div>

        <div className="p-5 space-y-5">
          {/* Credentials Row */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <span className="flex items-center justify-between text-xs font-medium text-slate-700 mb-1">
                <span>Cloudflare Account ID</span>
                <button
                  type="button"
                  data-testid="detect-account-btn"
                  disabled={detecting}
                  onClick={() => void detectAccount()}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 underline hover:text-slate-950 disabled:opacity-50 cursor-pointer"
                >
                  {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                  Auto-detect from token
                </button>
              </span>
              <input
                type="text"
                data-testid="cf-account-id-input"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                placeholder="32-character hex ID from Cloudflare dashboard"
                autoComplete="off"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              {accountChoices.length > 1 && (
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
                >
                  {accountChoices.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.id.slice(0, 6)}…)
                    </option>
                  ))}
                </select>
              )}
            </label>

            <label className="block">
              <span className="flex items-center justify-between text-xs font-medium text-slate-700 mb-1">
                <span>Cloudflare API Token (Workers/Pages:Edit + D1:Edit)</span>
                <button
                  type="button"
                  data-testid="create-token-btn"
                  onClick={openTokenPage}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 underline hover:text-slate-950 cursor-pointer"
                >
                  <KeyRound className="w-3 h-3" />
                  Create token (permissions pre-filled)
                </button>
              </span>
              <div className="relative">
                <input
                  type={showToken ? "text" : "password"}
                  data-testid="cf-api-token-input"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder="Paste API Token (kept in memory only)"
                  autoComplete="off"
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 pr-9 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label={showToken ? "Hide API token" : "Show API token"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </label>
          </div>

          {/* Browser / GitHub Pages Relay Settings */}
          {deployMode === "browser" && (
            <div
              data-testid="browser-relay-panel"
              className="rounded-md border border-slate-200 bg-slate-50/80 p-3.5 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-800">
                  API route for the browser (CORS relay)
                </span>
                <button
                  type="button"
                  onClick={() => setShowRelaySnippet((v) => !v)}
                  className="text-[11px] font-medium text-slate-700 underline hover:text-slate-950 cursor-pointer"
                >
                  {showRelaySnippet ? "Hide 15-line Relay Worker" : "Need a free CORS Relay Worker?"}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" data-testid="relay-presets">
                {RELAY_PRESETS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    data-testid={`relay-${r.id}-btn`}
                    onClick={() => pickRelay(r.id)}
                    className={`p-2 rounded-md border text-left text-[11px] cursor-pointer ${
                      relayChoice === r.id
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                {RELAY_PRESETS.find((r) => r.id === relayChoice)?.hint}
              </p>
              {relayChoice === "custom" && (
                <input
                  id="cf-api-base-input"
                  data-testid="cf-api-base-input"
                  type="url"
                  value={apiBaseUrl}
                  onChange={(e) => setApiBaseUrl(e.target.value)}
                  placeholder="https://cf-relay.your-subdomain.workers.dev"
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              )}
              <p className="text-[11px] text-slate-600 leading-relaxed">
                On static <code className="font-mono">github.io</code>, Cloudflare blocks direct
                browser calls to <code className="font-mono">api.cloudflare.com</code> (CORS).
                Deploy the tiny 15-line relay worker once in your Cloudflare dashboard, paste its{" "}
                <code className="font-mono">https://...workers.dev</code> URL here, and your GitHub
                Pages Stealth Forge can deploy unlimited Workers &amp; Pages directly from the
                browser.
              </p>

              {showRelaySnippet && (
                <div className="rounded-md border border-slate-200 bg-slate-950 text-slate-200 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-slate-400">
                      One-time Cloudflare Worker (name: cf-api-relay)
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy("relay-code", CORS_RELAY_WORKER_SNIPPET)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-slate-900 text-[11px] text-slate-200 hover:bg-slate-800 cursor-pointer"
                    >
                      {copiedKey === "relay-code" ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copy Relay Code</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="text-[11px] font-mono overflow-x-auto leading-relaxed text-slate-300">
                    {CORS_RELAY_WORKER_SNIPPET}
                  </pre>
                </div>
              )}
            </div>
          )}

          {/* Target Switcher */}
          <div>
            <span className="block text-xs font-medium text-slate-700 mb-1.5">
              Deployment Target
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                data-testid="target-worker-btn"
                onClick={() => setTarget("worker")}
                className={`p-3 rounded-md border text-left transition-colors cursor-pointer ${
                  target === "worker"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                }`}
              >
                <div className="text-xs font-semibold">Cloudflare Workers (Recommended)</div>
                <div
                  className={`text-[11px] mt-0.5 ${
                    target === "worker" ? "text-slate-300" : "text-slate-500"
                  }`}
                >
                  Creates D1, binds {safeBinding} + nodejs_compat, uploads worker.js &amp; activates
                  *.workers.dev
                </div>
              </button>

              <button
                type="button"
                data-testid="target-pages-btn"
                onClick={() => setTarget("pages")}
                className={`p-3 rounded-md border text-left transition-colors cursor-pointer ${
                  target === "pages"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                }`}
              >
                <div className="text-xs font-semibold">Cloudflare Pages (*.pages.dev)</div>
                <div
                  className={`text-[11px] mt-0.5 ${
                    target === "pages" ? "text-slate-300" : "text-slate-500"
                  }`}
                >
                  Creates Pages project, binds D1 + nodejs_compat, direct-uploads _worker.js &amp;
                  _routes.json
                </div>
              </button>
            </div>
          </div>

          {/* Synced Deployment Parameters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                {target === "worker" ? "Worker Script Name" : "Pages Project Name"}
              </span>
              <input
                type="text"
                value={config.workerName}
                onChange={(e) => onChangeConfig({ ...config, workerName: e.target.value })}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">
                D1 Database Name (auto-created)
              </span>
              <input
                type="text"
                value={config.dbName}
                onChange={(e) => onChangeConfig({ ...config, dbName: e.target.value })}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </label>
          </div>

          {/* XOR re-randomization */}
          <label className="flex items-start gap-2 text-[11px] text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              data-testid="rotate-xor-toggle"
              checked={rotateAfterDeploy}
              onChange={(e) => setRotateAfterDeploy(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              Re-randomize the XOR key after every deploy, so the next account / redeploy gets
              completely different bytes (route, master key and names stay the same).
              {rotatedNote && (
                <span className="ml-1 font-medium text-emerald-700">XOR key rotated for the next build.</span>
              )}
            </span>
          </label>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              data-testid="deploy-now-btn"
              disabled={deploying || !templateReady}
              onClick={handleDeploy}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {deploying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Rocket className="w-3.5 h-3.5" />
              )}
              {deploying
                ? "Deploying to Cloudflare..."
                : `Deploy to Cloudflare ${target === "worker" ? "Workers" : "Pages"}`}
            </button>

            <button
              type="button"
              data-testid="verify-creds-btn"
              disabled={verifying || deploying}
              onClick={handleVerify}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {verifying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              Verify Token
            </button>

            <span className="text-[11px] text-slate-500">
              Credentials stay strictly in memory and are never saved.
            </span>
          </div>

          {/* Verify Feedback */}
          {verifyMsg && (
            <div
              data-testid="verify-feedback"
              className={`rounded-md border px-3.5 py-2.5 text-xs flex items-center gap-2 ${
                verifyMsg.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : "border-rose-200 bg-rose-50 text-rose-900"
              }`}
            >
              {verifyMsg.ok ? (
                <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
              )}
              <span>{verifyMsg.text}</span>
            </div>
          )}

          {/* Deploy Error */}
          {deployError && (
            <div
              data-testid="deploy-error"
              className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
              <span>{deployError}</span>
            </div>
          )}

          {/* Step Log Console */}
          {deployLogs.length > 0 && (
            <div className="rounded-md border border-slate-200 bg-slate-950 text-slate-200 p-3.5 font-mono text-xs space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400 border-b border-slate-800 pb-2 mb-2">
                <Terminal className="w-3.5 h-3.5" />
                <span>Deployment Log</span>
              </div>
              {deployLogs.map((entry, idx) => (
                <div
                  key={`${entry.step}-${idx}`}
                  className={
                    entry.status === "ok"
                      ? "text-emerald-400"
                      : entry.status === "error"
                        ? "text-rose-400"
                        : "text-sky-300"
                  }
                >
                  [{entry.step}] {entry.detail}
                </div>
              ))}
            </div>
          )}

          {/* Live Subscription & Dashboard Links */}
          {result && (
            <div
              data-testid="deploy-results"
              className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 space-y-3"
            >
              <div className="flex items-center gap-2 text-emerald-900 font-semibold text-sm">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <span>Deployment Live — Your Subscription &amp; Dashboard Links</span>
              </div>

              <div className="space-y-2">
                {resultRows.map((row) => (
                  <div
                    key={row.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-emerald-200/80 bg-white px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-medium text-slate-500">{row.label}</div>
                      {row.isLink ? (
                        <a
                          href={row.value}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-mono text-slate-900 hover:underline break-all"
                        >
                          <span>{row.value}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 text-slate-400" />
                        </a>
                      ) : (
                        <div className="text-xs font-mono text-slate-900 break-all">
                          {row.value}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy(row.id, row.value)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-slate-50 text-xs text-slate-700 hover:bg-slate-100 shrink-0 self-start sm:self-center cursor-pointer"
                    >
                      {copiedKey === row.id ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Option 2: Self-Hosted GitHub Pages & GitHub Actions 1-Click Kit */}
      <section className="border border-slate-200 rounded-lg bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-slate-800" />
            <h2 className="text-sm font-semibold text-slate-950">
              Option 2 — Host This Full Stealth Forge App on GitHub Pages (or Export Pre-Forged Kit)
            </h2>
          </div>
          <span className="text-xs font-mono text-slate-500">
            .github/workflows/pages.yml included in repo
          </span>
        </div>

        <div className="p-5 space-y-5">
          <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5 text-xs text-slate-700 leading-relaxed space-y-1.5">
            <div className="font-semibold text-slate-900">
              Host the Full Interactive Stealth Forge on GitHub Pages (like owltrainer.github.io/Direct-Lover):
            </div>
            <ol className="list-decimal list-inside space-y-1 text-slate-600">
              <li>
                Export / push this entire repository to your GitHub account (it already includes{" "}
                <code className="font-mono">.github/workflows/pages.yml</code> and relative asset
                paths).
              </li>
              <li>
                In your GitHub repo, open <span className="font-medium text-slate-900">Settings → Pages</span>{" "}
                and set <span className="font-medium text-slate-900">Source</span> to{" "}
                <span className="font-medium text-slate-900">GitHub Actions</span>.
              </li>
              <li>
                Once the action finishes, open{" "}
                <code className="font-mono">https://&lt;your-username&gt;.github.io/&lt;your-repo&gt;/</code>{" "}
                — pick all settings in <span className="font-medium text-slate-900">Stealth Forge</span>,
                then switch to <span className="font-medium text-slate-900">1-Click Deploy</span> on the
                same page to deploy directly!
              </li>
            </ol>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              data-testid="download-github-kit-zip-btn"
              disabled={!templateReady}
              onClick={onDownloadGithubKitZip}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <FolderArchive className="w-3.5 h-3.5" />
              Download Single-Worker GitHub Kit (.zip)
            </button>
            <button
              type="button"
              data-testid="download-github-index-btn"
              disabled={!templateReady}
              onClick={onDownloadGithubIndex}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download index.html
            </button>
            <button
              type="button"
              disabled={!templateReady}
              onClick={onDownloadGithubWorkflow}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download deploy.yml
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
