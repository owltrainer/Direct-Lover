import React, { useState } from "react";
import { rnd, forgeRelay, isHostname } from "../utils/edgeRelay";
import { PROWLVP_RELAY_URL, normalizeApiBaseUrl } from "../utils/cloudflareDeployClient";

const TOKEN_URL =
  "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=" +
  encodeURIComponent(JSON.stringify([{ key: "account_settings", type: "read" }, { key: "workers_scripts", type: "edit" }])) +
  "&accountId=%2A&zoneId=all&name=";

const input = "w-full rounded-md border border-slate-300 px-3 py-2 text-xs font-mono";

export const EdgeRelayView: React.FC = () => {
  const [f, setF] = useState(() => ({
    token: "", account: "", target: "",
    name: `${rnd(5)}-${rnd(5)}`, relay: PROWLVP_RELAY_URL,
  }));
  const [tokenUrl] = useState(() => TOKEN_URL + rnd(8));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [link, setLink] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value }));

  const deploy = async () => {
    setLink("");
    const target = f.target.trim().toLowerCase();
    const name = f.name.trim().toLowerCase();
    if (!isHostname(target)) return setMsg("Backend must be a domain (no IP, no https://, no path).");
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) return setMsg("Invalid worker name.");
    if (!f.token.trim()) return setMsg("Paste the API token.");
    setBusy(true);
    try {
      const base = normalizeApiBaseUrl(f.relay);
      const api = async (path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${f.token.trim()}`);
        const r = await fetch(base + path, { ...init, headers });
        const d: any = await r.json().catch(() => null);
        if (!r.ok || !d?.success) throw new Error(d?.errors?.[0]?.message || `HTTP ${r.status}`);
        return d.result;
      };
      setMsg("Checking account...");
      const id = f.account.trim() || (await api("/accounts"))[0]?.id;
      if (!id) throw new Error("No account visible to this token.");
      const root = `/accounts/${encodeURIComponent(id)}/workers`;
      const scripts: Array<{ id: string }> = await api(`${root}/scripts`);
      if (scripts.some((s) => s.id === name)) throw new Error("A worker with this name already exists. Pick another name.");
      let sub = (await api(`${root}/subdomain`))?.subdomain;
      if (!sub) {
        setMsg("No workers.dev subdomain yet — creating one...");
        const picked = rnd(10);
        await api(`${root}/subdomain`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subdomain: picked }),
        });
        sub = picked;
      }

      setMsg("Uploading...");
      const { code } = forgeRelay(target);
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
      setMsg("Deployed.");
      setF((p) => ({ ...p, name: `${rnd(5)}-${rnd(5)}` }));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Deployment failed.");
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
      {field("Worker name", "name")}
      {field("API token", "token", "kept in memory only", "password")}
      <div className="space-y-1">
        <p className="text-xs text-slate-600">Create token (permissions pre-filled) — copy this link into another browser/tab:</p>
        <p className="text-xs font-mono break-all select-all bg-slate-50 border border-slate-200 rounded-md px-2 py-1">{tokenUrl}</p>
      </div>
      {field("Account ID (optional)", "account", "auto-detected")}
      {field("CORS relay URL (your token passes through it)", "relay")}
      <button type="button" disabled={busy} onClick={deploy} className="px-4 py-2 rounded-md bg-slate-900 text-white text-xs font-semibold disabled:opacity-50">
        {busy ? "Deploying..." : "Deploy relay"}
      </button>
      {msg && <p className="text-xs">{msg}</p>}
      {link && <p className="text-sm font-mono break-all select-all">{link}</p>}
    </div>
  );
};
