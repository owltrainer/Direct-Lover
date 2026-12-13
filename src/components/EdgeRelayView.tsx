import React, { useState } from "react";
import { rnd, forgeRelay, isHostname, normalizePath } from "../utils/edgeRelay";
import {
  CORS_RELAY_WORKER_SNIPPET,
  DEFAULT_CF_API_BASE,
  PROWLVP_RELAY_URL,
  RELAY_PRESETS,
  normalizeApiBaseUrl,
} from "../utils/cloudflareDeployClient";

const TOKEN_URL =
  "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=" +
  encodeURIComponent(JSON.stringify([{ key: "account_settings", type: "read" }, { key: "workers_scripts", type: "edit" }])) +
  "&accountId=%2A&zoneId=all&name=";

const input = "w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono";

export const EdgeRelayView: React.FC = () => {
  const [f, setF] = useState(() => ({
    token: "", account: "", target: "", path: "",
    name: `${rnd(5)}-${rnd(5)}`,
  }));
  const [tokenUrl] = useState(() => TOKEN_URL + rnd(8));
  const [pathExample] = useState(() => "/" + rnd(8));
  const [relayChoice, setRelayChoice] = useState<(typeof RELAY_PRESETS)[number]["id"]>("prowlvp");
  const [relayCustom, setRelayCustom] = useState("");
  const [showSnippet, setShowSnippet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [corsBlocked, setCorsBlocked] = useState(false);
  const [needsDashboard, setNeedsDashboard] = useState(false);
  const [link, setLink] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value }));

  const relayUrl =
    relayChoice === "prowlvp" ? PROWLVP_RELAY_URL :
    relayChoice === "direct" ? DEFAULT_CF_API_BASE :
    relayCustom;

  const deploy = async () => {
    setLink("");
    setCorsBlocked(false);
    setNeedsDashboard(false);
    const target = f.target.trim().toLowerCase();
    const name = f.name.trim().toLowerCase();
    if (!isHostname(target)) return setMsg("Backend must be a domain (no IP, no https://, no path).");
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) return setMsg("Invalid worker name.");
    const path = normalizePath(f.path);
    if (path === null) return setMsg("Path must start with / and use only letters, digits and - _ . ~ /");
    if (!f.token.trim()) return setMsg("Paste the API token.");
    setBusy(true);
    try {
      const base = normalizeApiBaseUrl(relayUrl);
      const api = async (path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${f.token.trim()}`);
        const r = await fetch(base + path, { ...init, headers });
        const d: any = await r.json().catch(() => null);
        if (!r.ok || !d?.success) {
          // Surface the HTTP status and Cloudflare's numeric error code (if any)
          // alongside the message, so we can tell a real Cloudflare API error
          // (always has a numeric "code") apart from something a relay
          // in between invented.
          const err = d?.errors?.[0];
          const label = err ? `[CF ${err.code ?? "?"}] ${err.message}` : `HTTP ${r.status} (no JSON body / no error code -- likely not from Cloudflare itself)`;
          throw new Error(label);
        }
        return d.result;
      };
      setMsg("Checking account...");
      const accounts: Array<{ id: string; name?: string }> = f.account.trim() ? [] : await api("/accounts");
      if (accounts.length > 1) {
        throw new Error(
          `This token can see ${accounts.length} accounts: ${accounts.map((a) => `${a.name || "?"} (${a.id})`).join(", ")}. ` +
          `Put the right one's Account ID in the field above -- auto-pick only works safely with a single-account token.`,
        );
      }
      const id = f.account.trim() || accounts[0]?.id;
      if (!id) throw new Error("No account visible to this token.");
      const root = `/accounts/${encodeURIComponent(id)}/workers`;
      const scripts: Array<{ id: string }> = await api(`${root}/scripts`);
      if (scripts.some((s) => s.id === name)) throw new Error("A worker with this name already exists. Pick another name.");
      let sub: string | undefined;
      try {
        sub = (await api(`${root}/subdomain`))?.subdomain;
      } catch (e0) {
        const m0 = e0 instanceof Error ? e0.message : String(e0);
        if (!/\[CF 10007\]/.test(m0)) throw e0;
      }
      if (!sub) {
        setMsg("No workers.dev subdomain yet — creating one...");
        const picked = rnd(10);
        try {
          await api(`${root}/subdomain`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ subdomain: picked }),
          });
          sub = picked;
        } catch (e2) {
          const m2 = e2 instanceof Error ? e2.message : String(e2);
          if (/workers\.dev subdomain/i.test(m2) || /workers-and-pages/i.test(m2)) {
            throw new Error("__NEEDS_DASHBOARD__");
          }
          throw e2;
        }
      }

      setMsg("Uploading...");
      const { code } = forgeRelay(target, path);
      const file = `${rnd(6)}.js`;
      const fd = new FormData();
      fd.append("metadata", new Blob([JSON.stringify({
        main_module: file,
        compatibility_date: "2024-03-01",
      })], { type: "application/json" }));
      fd.append(file, new Blob([code], { type: "application/javascript+module" }), file);
      await api(`${root}/scripts/${name}`, { method: "PUT", body: fd });
      await api(`${root}/scripts/${name}/subdomain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      setLink(`${name}.${sub}.workers.dev`);
      setMsg(path ? `Deployed. Requests outside ${path} get 404 — use the same path on the server and in the client.` : "Deployed.");
      setF((p) => ({ ...p, name: `${rnd(5)}-${rnd(5)}` }));
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      if (raw === "__NEEDS_DASHBOARD__") {
        setNeedsDashboard(true);
        setMsg(
          "Cloudflare only lets the FIRST workers.dev subdomain for an account be created by opening the dashboard once — the API can't do this part, for any tool, not just this one. Open the link below, let the page load (you don't need to click anything on it), then come back and press Deploy again.",
        );
      } else {
        const blocked = e instanceof TypeError || /Failed to fetch|NetworkError|CORS/i.test(raw);
        setCorsBlocked(blocked);
        setMsg(
          blocked
            ? "Browser could not reach this relay at all (CORS block, the relay worker is down, or you're offline) — this is not a Cloudflare API error, the request never got there. Pick a different relay below, or deploy your own (see snippet)."
            : raw,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, k: keyof typeof f, placeholder = "", type = "text") => (
    <label className="block text-xs font-medium text-slate-700">
      {label}
      <input className={input} type={type} value={f[k]} onChange={set(k)} placeholder={placeholder} autoComplete="off" />
    </label>
  );

  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold">Edge Relay</h1>
      <p className="text-sm text-slate-600">
        Deploys a standalone reverse-proxy Worker to your backend. No D1, no panel. Every deploy gets new code names.
      </p>
      {field("Backend domain", "target", "backend.example.com")}
      <p className="text-[11px] text-slate-500 -mt-2">
        No port field: the relay only swaps the hostname and forwards every
        request on whatever protocol and port it arrived on, unchanged —
        works with a Cloudflare Tunnel on the backend listening on any port.
      </p>
      {field("Path lock (optional)", "path", pathExample)}
      <p className="text-[11px] text-slate-500 -mt-2">
        If set, the relay only forwards this path (and anything under it) and
        answers 404 to everything else. The path is forwarded unchanged, so
        it must match the server's path and the client's path. Leave empty
        to forward every path.
      </p>
      {field("Worker name", "name")}
      {field("API token", "token", "kept in memory only", "password")}
      <div className="space-y-1">
        <p className="text-xs text-slate-600">Create token (permissions pre-filled) — copy this link into another browser/tab:</p>
        <p className="text-xs font-mono break-all select-all bg-slate-50 border border-slate-200 rounded-md px-2 py-1">{tokenUrl}</p>
      </div>
      {field("Account ID (optional)", "account", "auto-detected")}

      <div className="rounded-md border border-slate-200 bg-slate-50/80 p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-800">API route for the browser (CORS relay)</span>
          <button type="button" onClick={() => setShowSnippet((v) => !v)} className="text-[11px] underline">
            {showSnippet ? "Hide 15-line Relay Worker" : "Need a free CORS Relay Worker?"}
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {RELAY_PRESETS.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRelayChoice(r.id)}
              className={`p-2 rounded-md border text-left text-[11px] ${
                relayChoice === r.id ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-800"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-slate-600">{RELAY_PRESETS.find((r) => r.id === relayChoice)?.hint}</p>
        {relayChoice === "custom" && (
          <input
            type="url"
            value={relayCustom}
            onChange={(e) => setRelayCustom(e.target.value)}
            placeholder="https://cf-relay.your-subdomain.workers.dev"
            className={input}
          />
        )}
        {corsBlocked && (
          <p className="text-[11px] text-red-700">
            This relay didn't answer at all. If it keeps failing, deploy your own with the snippet below — it only takes a minute and your token then only ever talks to a worker in your own account.
          </p>
        )}
        {showSnippet && (
          <div className="rounded-md border border-slate-200 bg-slate-950 text-slate-200 p-3 space-y-1">
            <span className="text-[11px] font-mono text-slate-400">One-time Cloudflare Worker (any name)</span>
            <pre className="text-[11px] font-mono overflow-x-auto leading-relaxed text-slate-300 select-all">
              {CORS_RELAY_WORKER_SNIPPET}
            </pre>
          </div>
        )}
      </div>

      <button type="button" disabled={busy} onClick={deploy} className="px-4 py-2 rounded-md bg-slate-900 text-white text-xs font-semibold disabled:opacity-50">
        {busy ? "Deploying..." : "Deploy relay"}
      </button>
      {msg && <p className="text-xs">{msg}</p>}
      {needsDashboard && (
        <p className="text-xs font-mono break-all select-all bg-slate-50 border border-slate-200 rounded-md px-2 py-1">
          https://dash.cloudflare.com/?to=/:account/workers/workers-and-pages
        </p>
      )}
      {link && <p className="text-sm font-mono break-all select-all">{link}</p>}
    </div>
  );
};
