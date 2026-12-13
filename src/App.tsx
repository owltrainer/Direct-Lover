import React, { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  FileDiff,
  FlaskConical,
  Download,
  Shield,
  CheckCircle2,
  Fingerprint,
  Rocket,
  Waypoints,
} from "lucide-react";
import { StealthCustomizerView } from "./components/StealthCustomizerView";
import { OneClickDeployView } from "./components/OneClickDeployView";
import { DeployGuideView } from "./components/DeployGuideView";
import { PatchDiffsView } from "./components/PatchDiffsView";
import { DiagnosticLabView } from "./components/DiagnosticLabView";
import { EdgeRelayView } from "./components/EdgeRelayView";
import { buildWranglerToml } from "./utils/directLoverTools";
import {
  buildGithubActionsWorkflow,
  buildGithubPagesIndexHtml,
  buildGithubPagesKitZip,
} from "./utils/githubPagesKit";
import {
  STEALTH_PERSONAS,
  StealthPersona,
  StealthProfileConfig,
  forgeStealthBundle,
  generatePersonalStealthConfig,
  sanitizeIdentifier,
  scanBundleSignatures,
  sha256ShortHex,
} from "./utils/stealthForge";

type SectionId = "stealth" | "oneclick" | "deploy" | "patches" | "diagnostics" | "relay";

const NAV_ITEMS: {
  id: SectionId;
  label: string;
  breadcrumb: string;
  icon: React.FC<{ className?: string }>;
}[] = [
  { id: "stealth", label: "Stealth Forge", breadcrumb: "Stealth Forge", icon: Fingerprint },
  { id: "oneclick", label: "1-Click Deploy", breadcrumb: "1-Click Deploy & GitHub Kit", icon: Rocket },
  { id: "deploy", label: "Deploy Guide", breadcrumb: "Deploy Guide", icon: BookOpen },
  { id: "patches", label: "Artifacts & Diffs", breadcrumb: "Artifacts & Diffs", icon: FileDiff },
  { id: "diagnostics", label: "Diagnostic Lab", breadcrumb: "Diagnostic Lab", icon: FlaskConical },
  { id: "relay", label: "Edge Relay", breadcrumb: "Edge Relay (standalone)", icon: Waypoints },
];

export default function App() {
  const [section, setSection] = useState<SectionId>("stealth");
  const [stealthConfig, setStealthConfig] = useState<StealthProfileConfig>(() =>
    generatePersonalStealthConfig(STEALTH_PERSONAS[0]),
  );
  const [compactTemplate, setCompactTemplate] = useState<string>("");
  const [encodedTemplate, setEncodedTemplate] = useState<string>("");
  const [buildHash, setBuildHash] = useState<string>("computing...");
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  const assetBase = `${import.meta.env.BASE_URL}direct-lover/`;

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch(`${assetBase}stealth-template-encoded.js`).then((r) => (r.ok ? r.text() : "")),
      fetch(`${assetBase}stealth-template.js`).then((r) => (r.ok ? r.text() : "")),
    ])
      .then(([enc, cmp]) => {
        if (!active) return;
        if (enc) setEncodedTemplate(enc);
        if (cmp) setCompactTemplate(cmp);
      })
      .catch(() => {
        // Fallback handled gracefully if fetch fails
      });
    return () => {
      active = false;
    };
  }, [assetBase]);

  const activeTemplate =
    stealthConfig.bundleFormat === "encoded"
      ? encodedTemplate || compactTemplate
      : compactTemplate || encodedTemplate;

  const forgedCode = useMemo(() => {
    if (!activeTemplate) return "";
    return forgeStealthBundle(activeTemplate, stealthConfig);
  }, [activeTemplate, stealthConfig]);

  const scanResult = useMemo(() => {
    if (!forgedCode) return null;
    return scanBundleSignatures(forgedCode);
  }, [forgedCode]);

  const bundleBytes = useMemo(() => {
    if (!forgedCode) return 0;
    return new TextEncoder().encode(forgedCode).length;
  }, [forgedCode]);

  useEffect(() => {
    if (!forgedCode) return;
    let cancelled = false;
    sha256ShortHex(forgedCode).then((hex) => {
      if (!cancelled) setBuildHash(hex);
    });
    return () => {
      cancelled = true;
    };
  }, [forgedCode]);

  const safeBinding = sanitizeIdentifier(stealthConfig.dbBinding, "EDGE_DB", true);
  const wranglerToml = useMemo(
    () =>
      buildWranglerToml(
        stealthConfig.workerName,
        stealthConfig.dbName,
        stealthConfig.dbId,
        safeBinding,
      ),
    [stealthConfig.workerName, stealthConfig.dbName, stealthConfig.dbId, safeBinding],
  );

  const showNotice = (msg: string) => {
    setDownloadNotice(msg);
    setTimeout(() => setDownloadNotice(null), 2400);
  };

  const triggerUrlDownload = (url: string, filename: string) => {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showNotice(`Downloaded ${filename}`);
  };

  const triggerTextDownload = (content: string, filename: string, mime = "text/plain;charset=utf-8") => {
    const blob = new Blob([content], { type: mime });
    const blobUrl = URL.createObjectURL(blob);
    triggerUrlDownload(blobUrl, filename);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  };

  const handleDownloadForgedWorker = () => {
    if (forgedCode) {
      triggerTextDownload(forgedCode, "worker.js", "application/javascript;charset=utf-8");
    } else {
      triggerUrlDownload(`${assetBase}worker.js`, "worker.js");
    }
  };

  const handleDownloadForgedPages = () => {
    if (forgedCode) {
      triggerTextDownload(forgedCode, "_worker.js", "application/javascript;charset=utf-8");
    } else {
      triggerUrlDownload(`${assetBase}_worker.js`, "_worker.js");
    }
  };

  const handleDownloadToml = () => {
    triggerTextDownload(wranglerToml, "wrangler.toml");
  };

  const handleDownloadRoutes = () => {
    triggerUrlDownload(`${assetBase}_routes.json`, "_routes.json");
  };

  const handleDownloadGithubKitZip = () => {
    if (!forgedCode) return;
    const zipBytes = buildGithubPagesKitZip(stealthConfig, forgedCode);
    const copy = new Uint8Array(zipBytes.byteLength);
    copy.set(zipBytes);
    const blob = new Blob([copy.buffer], { type: "application/zip" });
    const blobUrl = URL.createObjectURL(blob);
    const safeSlug =
      stealthConfig.workerName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-") || "edge-deploy-kit";
    triggerUrlDownload(blobUrl, `${safeSlug}-github-pages-kit.zip`);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
  };

  const handleDownloadGithubIndex = () => {
    const html = buildGithubPagesIndexHtml(stealthConfig);
    triggerTextDownload(html, "index.html", "text/html;charset=utf-8");
  };

  const handleDownloadGithubWorkflow = () => {
    const yml = buildGithubActionsWorkflow(stealthConfig);
    triggerTextDownload(yml, "deploy.yml", "text/yaml;charset=utf-8");
  };

  const handleCopyForgedWorker = async (): Promise<boolean> => {
    if (!forgedCode) return false;
    try {
      await navigator.clipboard.writeText(forgedCode);
      showNotice("Copied forged worker.js");
      return true;
    } catch {
      return false;
    }
  };

  const handleSelectPersona = (persona: StealthPersona) => {
    const fresh = generatePersonalStealthConfig(persona);
    setStealthConfig((prev) => ({
      ...fresh,
      dbId: prev.dbId,
      decoyMode: prev.decoyMode,
      transport: prev.transport,
      bundleFormat: prev.bundleFormat,
    }));
  };

  const handleRandomizeAll = () => {
    const nextPersona =
      STEALTH_PERSONAS[Math.floor(Math.random() * STEALTH_PERSONAS.length)];
    const fresh = generatePersonalStealthConfig(nextPersona);
    setStealthConfig((prev) => ({
      ...fresh,
      dbId: prev.dbId,
      transport: prev.transport,
      bundleFormat: prev.bundleFormat,
    }));
  };

  const currentNav = NAV_ITEMS.find((item) => item.id === section) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-white text-slate-900 flex flex-col lg:flex-row">
      {/* Left Sidebar Navigation */}
      <aside className="w-full lg:w-64 lg:sticky lg:top-0 lg:h-screen shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/70 flex flex-col">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-slate-200">
          <div className="w-7 h-7 rounded-md bg-slate-900 text-white flex items-center justify-center shrink-0">
            <Shield className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold tracking-tight text-slate-950 truncate">
              Direct-Lover Patch Kit
            </div>
            <div className="text-[11px] font-mono text-slate-500 leading-none mt-0.5">
              v3.1.0 · Stealth + IPv4
            </div>
          </div>
        </div>

        <nav
          aria-label="Primary sections"
          className="p-3 flex lg:flex-col gap-1 overflow-x-auto lg:overflow-visible"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-md text-sm font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? "bg-slate-900 text-white"
                    : "text-slate-700 hover:bg-slate-200/70 hover:text-slate-950"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden lg:block mt-auto p-4 border-t border-slate-200 space-y-2.5 text-xs text-slate-600">
          <div className="font-semibold text-slate-900">Active Hardening</div>
          <ul className="space-y-1.5">
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>XHTTP + TLS (stream-one) + WS</span>
            </li>
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Zero Static Signatures (0/16)</span>
            </li>
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>IPv6 Leak Block (default on)</span>
            </li>
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>DoH CNAME → A Record Fix</span>
            </li>
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>IPv6 / NAT64 Relay Parser</span>
            </li>
            <li className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>RFC 6052 NAT64 Fix</span>
            </li>
          </ul>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb Left, Primary Action Right */}
        <header className="h-14 px-5 sm:px-8 border-b border-slate-200 bg-white flex items-center justify-between gap-4 sticky top-0 z-10">
          <div className="flex items-center gap-2 text-sm text-slate-500 min-w-0">
            <span className="font-mono text-xs text-slate-500 hidden sm:inline">
              {stealthConfig.workerName || "stealth-worker"}
            </span>
            <span className="text-slate-300 hidden sm:inline">/</span>
            <span className="font-medium text-slate-900 truncate">
              {currentNav.breadcrumb}
            </span>
            {downloadNotice && (
              <span className="ml-3 text-xs font-mono text-emerald-700 hidden md:inline">
                {downloadNotice}
              </span>
            )}
          </div>

          <div className={`items-center gap-2 shrink-0 ${section === "relay" ? "hidden" : "flex"}`}>
            <button
              type="button"
              onClick={handleDownloadForgedPages}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Pages _worker.js
            </button>
            <button
              type="button"
              onClick={handleDownloadForgedWorker}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download worker.js
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 px-5 sm:px-8 py-7 max-w-6xl w-full mx-auto">
          {section === "stealth" && (
            <StealthCustomizerView
              config={stealthConfig}
              onChangeConfig={setStealthConfig}
              onSelectPersona={handleSelectPersona}
              onRandomizeAll={handleRandomizeAll}
              scanResult={scanResult}
              buildHash={buildHash}
              bundleBytes={bundleBytes}
              templateReady={Boolean(forgedCode)}
              onDownloadWorker={handleDownloadForgedWorker}
              onDownloadPagesWorker={handleDownloadForgedPages}
              onDownloadToml={handleDownloadToml}
              onDownloadRoutes={handleDownloadRoutes}
              onCopyWorker={handleCopyForgedWorker}
              onOpenOneClickDeploy={() => setSection("oneclick")}
            />
          )}
          {section === "oneclick" && (
            <OneClickDeployView
              config={stealthConfig}
              forgedCode={forgedCode}
              bundleBytes={bundleBytes}
              templateReady={Boolean(forgedCode)}
              onChangeConfig={setStealthConfig}
              onDownloadGithubKitZip={handleDownloadGithubKitZip}
              onDownloadGithubIndex={handleDownloadGithubIndex}
              onDownloadGithubWorkflow={handleDownloadGithubWorkflow}
            />
          )}
          {section === "deploy" && (
            <DeployGuideView
              stealthConfig={stealthConfig}
              wranglerToml={wranglerToml}
              bundleBytes={bundleBytes}
              onChangeWorkerName={(v) =>
                setStealthConfig((prev) => ({ ...prev, workerName: v }))
              }
              onChangeDbName={(v) =>
                setStealthConfig((prev) => ({ ...prev, dbName: v }))
              }
              onChangeDbId={(v) =>
                setStealthConfig((prev) => ({ ...prev, dbId: v }))
              }
              onDownloadWorker={handleDownloadForgedWorker}
              onDownloadPagesWorker={handleDownloadForgedPages}
              onDownloadRoutes={handleDownloadRoutes}
              onDownloadToml={handleDownloadToml}
            />
          )}
          {section === "patches" && (
            <PatchDiffsView
              wranglerToml={wranglerToml}
              forgedCode={forgedCode}
              bundleBytes={bundleBytes}
              dbBinding={safeBinding}
              onDownloadWorker={handleDownloadForgedWorker}
              onDownloadPagesWorker={handleDownloadForgedPages}
              onDownloadRoutes={handleDownloadRoutes}
              onDownloadToml={handleDownloadToml}
            />
          )}
          {section === "diagnostics" && <DiagnosticLabView />}
          {section === "relay" && <EdgeRelayView />}
        </main>
      </div>
    </div>
  );
}
