import React, { useState } from "react";
import { Check, Copy, Download, FileCode2 } from "lucide-react";
import { BUILD_ARTIFACTS, DIRECT_LOVER_PATCHES } from "../data/patches";

interface PatchDiffsViewProps {
  wranglerToml: string;
  forgedCode: string;
  bundleBytes: number;
  dbBinding: string;
  onDownloadWorker: () => void;
  onDownloadPagesWorker: () => void;
  onDownloadRoutes: () => void;
  onDownloadToml: () => void;
}

export const PatchDiffsView: React.FC<PatchDiffsViewProps> = ({
  wranglerToml,
  forgedCode,
  bundleBytes,
  dbBinding,
  onDownloadWorker,
  onDownloadPagesWorker,
  onDownloadRoutes,
  onDownloadToml,
}) => {
  const [selectedPatchId, setSelectedPatchId] = useState<string>(DIRECT_LOVER_PATCHES[0].id);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const activePatch =
    DIRECT_LOVER_PATCHES.find((p) => p.id === selectedPatchId) || DIRECT_LOVER_PATCHES[0];

  const forgedSizeLabel =
    bundleBytes > 0 ? `${(bundleBytes / 1024).toFixed(1)} KB` : "104.5 KB";

  const handleCopyArtifact = async (id: string, url: string) => {
    try {
      let text = "";
      if ((id === "worker-js" || id === "pages-worker-js") && forgedCode) {
        text = forgedCode;
      } else {
        const res = await fetch(url);
        if (!res.ok) return;
        text = await res.text();
      }
      await navigator.clipboard.writeText(text);
      setCopiedKey(id);
      setTimeout(() => setCopiedKey((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // ignore
    }
  };

  const handleDownloadArtifact = (id: string) => {
    if (id === "worker-js") onDownloadWorker();
    else if (id === "pages-worker-js") onDownloadPagesWorker();
    else onDownloadRoutes();
  };

  return (
    <div className="space-y-8">
      <section className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
          Patched Artifacts &amp; Source Diffs
        </h1>
        <p className="mt-1.5 text-sm text-slate-600 max-w-3xl">
          Personalized stealth bundles compiled from the hardened{" "}
          <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">direct-lover-source/</code>{" "}
          tree, plus line-by-line inspection of all camouflage and networking patches applied.
        </p>
      </section>

      {/* Artifacts Data Table */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Forged Deployment Files
          </h2>
          <span className="text-xs font-mono text-slate-500">
            esbuild minified ESM · 0/16 static signatures
          </span>
        </div>

        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-2.5 px-4">File</th>
                  <th className="py-2.5 px-4">Platform</th>
                  <th className="py-2.5 px-4 text-right">Size</th>
                  <th className="py-2.5 px-4">Purpose</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {BUILD_ARTIFACTS.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">
                      {item.filename}
                    </td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                      {item.target}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600 text-right tabular-nums whitespace-nowrap">
                      {item.id === "routes-json" ? item.sizeLabel : forgedSizeLabel}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 max-w-md">
                      {item.description}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleCopyArtifact(item.id, item.url)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          {copiedKey === item.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              <span className="text-emerald-700">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadArtifact(item.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                <tr className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-3 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">
                    wrangler.toml
                  </td>
                  <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                    Wrangler CLI
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-600 text-right tabular-nums whitespace-nowrap">
                    ~540 B
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 max-w-md">
                    Customized with your Worker name, D1 {dbBinding} binding, and nodejs_compat flag.
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(wranglerToml);
                            setCopiedKey("wrangler-toml");
                            setTimeout(
                              () => setCopiedKey((prev) => (prev === "wrangler-toml" ? null : prev)),
                              2000,
                            );
                          } catch {
                            // ignore
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {copiedKey === "wrangler-toml" ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span className="text-emerald-700">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={onDownloadToml}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Interactive Patch Diff Inspector */}
      <section className="space-y-4">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Applied Source Patches ({DIRECT_LOVER_PATCHES.length} Hardening Updates)
        </h2>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Patch Selector List */}
          <div className="lg:col-span-4 border border-slate-200 rounded-lg divide-y divide-slate-200 overflow-hidden">
            {DIRECT_LOVER_PATCHES.map((patch, idx) => {
              const isSelected = patch.id === activePatch.id;
              return (
                <button
                  key={patch.id}
                  type="button"
                  onClick={() => setSelectedPatchId(patch.id)}
                  className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                    isSelected
                      ? "bg-slate-900 text-white"
                      : "bg-white text-slate-800 hover:bg-slate-50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        isSelected ? "text-slate-300" : "text-slate-500"
                      }`}
                    >
                      0{idx + 1} · {patch.severity}
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-medium leading-snug">
                    {patch.title}
                  </div>
                  <div
                    className={`mt-1.5 text-[11px] font-mono truncate ${
                      isSelected ? "text-slate-400" : "text-slate-500"
                    }`}
                  >
                    {patch.files.join(", ")}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Patch Detail */}
          <div className="lg:col-span-8 border border-slate-200 rounded-lg p-5 space-y-5 bg-white">
            <div className="border-b border-slate-200 pb-4">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-500">
                <FileCode2 className="w-3.5 h-3.5 text-slate-700" />
                <span>{activePatch.files.join("  ·  ")}</span>
              </div>
              <h3 className="mt-1.5 text-lg font-semibold text-slate-950">
                {activePatch.title}
              </h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-red-700 mb-1">
                  Root Cause (Original)
                </div>
                <p className="text-slate-600 leading-relaxed">{activePatch.problem}</p>
              </div>
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-emerald-700 mb-1">
                  Patched Behavior
                </div>
                <p className="text-slate-600 leading-relaxed">{activePatch.resolution}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3">
              <div className="rounded-lg border border-red-200 bg-red-50/40 overflow-hidden">
                <div className="px-3.5 py-1.5 border-b border-red-200/80 text-xs font-mono font-medium text-red-800">
                  − Before (Upstream Direct-Lover)
                </div>
                <pre className="p-3.5 text-xs font-mono text-slate-800 overflow-x-auto leading-relaxed">
                  <code>{activePatch.beforeCode}</code>
                </pre>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 overflow-hidden">
                <div className="px-3.5 py-1.5 border-b border-emerald-200/80 text-xs font-mono font-medium text-emerald-800">
                  + After (Patched)
                </div>
                <pre className="p-3.5 text-xs font-mono text-slate-900 overflow-x-auto leading-relaxed">
                  <code>{activePatch.afterCode}</code>
                </pre>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
