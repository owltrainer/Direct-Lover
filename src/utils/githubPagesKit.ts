import {
  sanitizeIdentifier,
  sanitizeRouteSegment,
  type StealthProfileConfig,
} from "./stealthForge";
import { createZipArchive, type ZipEntryInput } from "./zipBuilder";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

export function buildWranglerToml(config: StealthProfileConfig): string {
  const safeName =
    config.workerName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/^-+|-+$/g, "") || "edge-service-01";
  const safeBinding = sanitizeIdentifier(config.dbBinding, "EDGE_DB", true);
  const safeDbName =
    config.dbName
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "-")
      .replace(/^-+|-+$/g, "") || `${safeName}-db`;
  const safeDbId = config.dbId.trim() || "REPLACE_WITH_D1_DATABASE_ID";

  return `name = "${safeName}"
main = "worker.js"
compatibility_date = "2024-03-01"
compatibility_flags = ["nodejs_compat"]

[[d1_databases]]
binding = "${safeBinding}"
database_name = "${safeDbName}"
database_id = "${safeDbId}"
`;
}

export function buildRoutesJson(): string {
  return JSON.stringify(
    {
      version: 1,
      include: ["/*"],
      exclude: [],
    },
    null,
    2,
  );
}

export function buildGithubActionsWorkflow(config: StealthProfileConfig): string {
  const safeName =
    config.workerName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/^-+|-+$/g, "") || "edge-service-01";
  const safeBinding = sanitizeIdentifier(config.dbBinding, "EDGE_DB", true);
  const safeDbName =
    config.dbName
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "-")
      .replace(/^-+|-+$/g, "") || `${safeName}-db`;
  const safeRoute = sanitizeRouteSegment(config.apiRoute, "v2-edge9x");

  return `name: 1-Click Deploy to Cloudflare

on:
  workflow_dispatch:
    inputs:
      target:
        description: "Cloudflare deployment target"
        required: true
        default: "worker"
        type: choice
        options:
          - worker
          - pages
      project_name:
        description: "Worker or Pages project name"
        required: false
        default: "${safeName}"

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: "22"

      - name: Deploy with Cloudflare API (Auto D1 + Bindings)
        env:
          CF_ACCOUNT_ID: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
          CF_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          TARGET: \${{ github.event.inputs.target || 'worker' }}
          PROJECT_NAME: \${{ github.event.inputs.project_name || '${safeName}' }}
          D1_NAME: "${safeDbName}"
          D1_BINDING: "${safeBinding}"
          API_ROUTE: "${safeRoute}"
        run: |
          node << 'EOF'
          const fs = require("fs");
          const accountId = process.env.CF_ACCOUNT_ID;
          const token = process.env.CF_API_TOKEN;
          const target = process.env.TARGET || "worker";
          const projectName = process.env.PROJECT_NAME;
          const d1Name = process.env.D1_NAME;
          const d1Binding = process.env.D1_BINDING;
          const apiRoute = process.env.API_ROUTE;

          if (!accountId || !token) {
            console.error("Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN repository secrets.");
            process.exit(1);
          }

          const base = \`https://api.cloudflare.com/client/v4/accounts/\${accountId}\`;
          async function cf(path, init = {}) {
            const headers = new Headers(init.headers || {});
            headers.set("Authorization", \`Bearer \${token}\`);
            if (!(init.body instanceof FormData) && init.body && !headers.has("Content-Type")) {
              headers.set("Content-Type", "application/json");
            }
            const r = await fetch(\`\${base}\${path}\`, { ...init, headers });
            const j = await r.json().catch(() => ({}));
            return { ok: r.ok && j.success !== false, status: r.status, data: j };
          }

          (async () => {
            const list = await cf("/d1/database?per_page=100");
            if (!list.ok) throw new Error("D1 list failed: " + JSON.stringify(list.data));
            let db = (list.data.result || []).find((d) => d.name === d1Name);
            if (!db) {
              const created = await cf("/d1/database", {
                method: "POST",
                body: JSON.stringify({ name: d1Name }),
              });
              if (!created.ok) throw new Error("D1 create failed: " + JSON.stringify(created.data));
              db = created.data.result;
            }
            const dbId = db.uuid;
            const workerCode = fs.readFileSync("worker.js", "utf8");
            let rootUrl = "";

            if (target === "worker") {
              const form = new FormData();
              form.append("metadata", new Blob([JSON.stringify({
                main_module: "worker.js",
                compatibility_date: "2024-03-01",
                compatibility_flags: ["nodejs_compat"],
                bindings: [{ type: "d1", name: d1Binding, id: dbId }],
              })], { type: "application/json" }));
              form.append("worker.js", new Blob([workerCode], { type: "application/javascript+module" }), "worker.js");
              const up = await cf(\`/workers/scripts/\${projectName}\`, { method: "PUT", body: form });
              if (!up.ok) throw new Error("Worker upload failed: " + JSON.stringify(up.data));
              await cf(\`/workers/scripts/\${projectName}/subdomain\`, {
                method: "POST",
                body: JSON.stringify({ enabled: true }),
              });
              const sub = await cf("/workers/subdomain");
              const sd = sub.ok ? sub.data?.result?.subdomain : "";
              rootUrl = sd ? \`https://\${projectName}.\${sd}.workers.dev\` : \`https://\${projectName}.workers.dev\`;
            } else {
              const check = await cf(\`/pages/projects/\${projectName}\`);
              let pagesDomain = check.data?.result?.subdomain || \`\${projectName}.pages.dev\`;
              if (!check.ok && check.status === 404) {
                const mk = await cf("/pages/projects", {
                  method: "POST",
                  body: JSON.stringify({ name: projectName, production_branch: "main" }),
                });
                if (!mk.ok) throw new Error("Pages create failed: " + JSON.stringify(mk.data));
                pagesDomain = mk.data?.result?.subdomain || pagesDomain;
              }
              const patch = await cf(\`/pages/projects/\${projectName}\`, {
                method: "PATCH",
                body: JSON.stringify({
                  deployment_configs: {
                    production: {
                      compatibility_date: "2024-03-01",
                      compatibility_flags: ["nodejs_compat"],
                      d1_databases: { [d1Binding]: { id: dbId } },
                    },
                    preview: {
                      compatibility_date: "2024-03-01",
                      compatibility_flags: ["nodejs_compat"],
                      d1_databases: { [d1Binding]: { id: dbId } },
                    },
                  },
                }),
              });
              if (!patch.ok) throw new Error("Pages bind failed: " + JSON.stringify(patch.data));
              const form = new FormData();
              form.append("manifest", "{}");
              form.append("branch", "main");
              form.append("_worker.js", new Blob([workerCode], { type: "application/javascript+module" }), "_worker.js");
              form.append("_routes.json", new Blob([fs.readFileSync("_routes.json", "utf8")], { type: "application/json" }), "_routes.json");
              const dep = await cf(\`/pages/projects/\${projectName}/deployments\`, { method: "POST", body: form });
              if (!dep.ok) throw new Error("Pages deploy failed: " + JSON.stringify(dep.data));
              rootUrl = pagesDomain.startsWith("http") ? pagesDomain : \`https://\${pagesDomain}\`;
            }

            const dash = \`\${rootUrl}/\${apiRoute}\`;
            const summary = [
              "## Deployment Complete",
              \`- **Live Dashboard**: \${dash}\`,
              \`- **Subscription Link**: \${dash}\`,
              \`- **Subscription Portal**: \${dash}/sub\`,
              \`- **Raw URI List**: \${dash}?flag=raw\`,
              \`- **XHTTP Stream-One Sub**: \${dash}?transport=xhttp&xhttp=1\`,
              \`- **D1 Database**: \${d1Name} (\${dbId})\`,
            ].join("\\n");
            console.log(summary);
            if (process.env.GITHUB_STEP_SUMMARY) {
              fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\\n");
            }
          })().catch((e) => {
            console.error(e.message || e);
            process.exit(1);
          });
          EOF
`;
}

/**
 * Generates a self-contained GitHub Pages `index.html` 1-Click Deployer page
 * matching the clean UX of owltrainer.github.io/Direct-Lover/ while loading `./worker.js`
 * cleanly on any GitHub Pages subpath (`https://user.github.io/repo/`),
 * using safe DOM methods (zero innerHTML on API values), and supporting an optional
 * CORS relay URL alongside the included GitHub Actions 1-click workflow.
 */
export function buildGithubPagesIndexHtml(config: StealthProfileConfig): string {
  const safeBrand = escapeHtml(config.brandName.trim() || "Edge Gateway");
  const safeTagline = escapeHtml(
    config.tagline.trim() || "1-Click Cloudflare Workers & Pages Deployer",
  );
  const preset = {
    workerName:
      config.workerName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/^-+|-+$/g, "") || "edge-service-01",
    d1Name:
      config.dbName
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .replace(/^-+|-+$/g, "") || "edge-service-db",
    dbBinding: sanitizeIdentifier(config.dbBinding, "EDGE_DB", true),
    apiRoute: sanitizeRouteSegment(config.apiRoute, "v2-edge9x"),
    masterKey: config.masterKey.trim() || "Edge#9482!Key",
    transport: config.transport === "ws" ? "ws" : "xhttp",
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeBrand} — 1-Click Cloudflare Deployer</title>
  <style>
    :root {
      --bg: #0b0f17;
      --surface: #121826;
      --surface-2: #182032;
      --border: #253047;
      --text: #e6edf7;
      --muted: #8b9bb4;
      --accent: #f97316;
      --accent-hover: #ea580c;
      --ok: #22c55e;
      --err: #ef4444;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: var(--sans);
      background: radial-gradient(circle at top right, #1b253b 0%, var(--bg) 55%);
      color: var(--text);
      padding: 28px 16px 56px;
    }
    .wrap { max-width: 780px; margin: 0 auto; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 24px;
      margin-bottom: 18px;
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.35);
    }
    h1 { margin: 0 0 6px; font-size: 22px; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: 13px; margin: 0 0 18px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } }
    label { display: block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin-bottom: 6px; }
    input, select {
      width: 100%;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--text);
      padding: 10px 12px;
      font-size: 13px;
      font-family: var(--mono);
      outline: none;
    }
    input:focus, select:focus { border-color: var(--accent); }
    .full { grid-column: 1 / -1; }
    .target-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .target-btn {
      padding: 11px 14px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      font-weight: 600;
      font-size: 13px;
      cursor: pointer;
      text-align: left;
    }
    .target-btn.active { border-color: var(--accent); background: rgba(249, 115, 22, 0.14); }
    .target-btn small { display: block; font-weight: 400; color: var(--muted); font-size: 11px; margin-top: 2px; }
    .btn {
      width: 100%;
      margin-top: 16px;
      padding: 13px 16px;
      border: 0;
      border-radius: 10px;
      background: var(--accent);
      color: #fff;
      font-weight: 700;
      font-size: 14px;
      cursor: pointer;
    }
    .btn:hover { background: var(--accent-hover); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .console {
      background: #070a10;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
      font-family: var(--mono);
      font-size: 12px;
      min-height: 110px;
      max-height: 260px;
      overflow-y: auto;
      line-height: 1.55;
    }
    .log-ok { color: #4ade80; }
    .log-err { color: #f87171; }
    .log-info { color: #93c5fd; }
    .results { display: none; }
    .results.show { display: block; }
    .link-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      margin-bottom: 10px;
    }
    .link-meta { min-width: 0; flex: 1; }
    .link-label { font-size: 11px; color: var(--muted); font-weight: 700; text-transform: uppercase; }
    .link-val { font-family: var(--mono); font-size: 12px; color: #93c5fd; word-break: break-all; text-decoration: none; display: block; margin-top: 2px; }
    .copy-btn {
      padding: 6px 11px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .note {
      font-size: 12px;
      color: var(--muted);
      background: rgba(249, 115, 22, 0.08);
      border: 1px solid rgba(249, 115, 22, 0.28);
      border-radius: 10px;
      padding: 12px 14px;
      line-height: 1.55;
    }
    details { margin-top: 12px; }
    summary { cursor: pointer; font-size: 12px; color: var(--muted); font-weight: 600; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>${safeBrand} — 1-Click Deployer</h1>
      <p class="sub">${safeTagline}. Automatically provisions D1, binds <code>nodejs_compat</code>, uploads your forged <code>./worker.js</code>, and outputs your live subscription links.</p>

      <div class="grid">
        <div>
          <label for="accountId">Cloudflare Account ID</label>
          <input id="accountId" type="text" placeholder="32-character hex Account ID" autocomplete="off" />
        </div>
        <div>
          <label for="apiToken">Cloudflare API Token</label>
          <input id="apiToken" type="password" placeholder="Workers:Edit / Pages:Edit + D1:Edit" autocomplete="off" />
        </div>

        <div class="full">
          <label>Deployment Target</label>
          <div class="target-row">
            <button type="button" class="target-btn active" id="btnWorker" data-target="worker">
              Cloudflare Workers
              <small>Uploads worker.js + D1 binding + workers.dev</small>
            </button>
            <button type="button" class="target-btn" id="btnPages" data-target="pages">
              Cloudflare Pages
              <small>Direct upload _worker.js + _routes.json + pages.dev</small>
            </button>
          </div>
        </div>

        <div>
          <label for="workerName">Worker / Project Name</label>
          <input id="workerName" type="text" />
        </div>
        <div>
          <label for="d1Name">D1 Database Name</label>
          <input id="d1Name" type="text" />
        </div>
        <div>
          <label for="dbBinding">D1 Binding Variable</label>
          <input id="dbBinding" type="text" />
        </div>
        <div>
          <label for="apiRoute">Dashboard &amp; Subscription Route</label>
          <input id="apiRoute" type="text" />
        </div>
      </div>

      <details>
        <summary>Advanced: Optional CORS Relay URL (if browser blocks api.cloudflare.com)</summary>
        <div style="margin-top: 10px;">
          <label for="apiBase">Cloudflare API Base or Relay URL</label>
          <input id="apiBase" type="text" value="https://api.cloudflare.com/client/v4" />
        </div>
      </details>

      <button type="button" class="btn" id="deployBtn">Deploy to Cloudflare</button>
    </div>

    <div class="card">
      <label>Deployment Log</label>
      <div class="console" id="logBox"></div>
    </div>

    <div class="card results" id="resultsCard">
      <label style="color: var(--ok); margin-bottom: 12px;">Live Deployment &amp; Subscription Links</label>
      <div id="linksContainer"></div>
    </div>

    <div class="note">
      <strong>Note on Cloudflare CORS from static GitHub Pages:</strong> Cloudflare's <code>api.cloudflare.com</code> rejects direct cross-origin browser requests unless routed through a relay or run server-side. This kit also includes <code>.github/workflows/deploy.yml</code> — add <code>CLOUDFLARE_ACCOUNT_ID</code> and <code>CLOUDFLARE_API_TOKEN</code> in your GitHub repo's <em>Settings &rarr; Secrets and variables &rarr; Actions</em> and click <strong>Run workflow</strong> for guaranteed zero-CORS 1-click deployment directly from GitHub.
    </div>
  </div>

  <script>
    const PRESET = ${safeJsonForScript(preset)};
    let currentTarget = "worker";

    const elAccount = document.getElementById("accountId");
    const elToken = document.getElementById("apiToken");
    const elName = document.getElementById("workerName");
    const elD1 = document.getElementById("d1Name");
    const elBinding = document.getElementById("dbBinding");
    const elRoute = document.getElementById("apiRoute");
    const elApiBase = document.getElementById("apiBase");
    const elLog = document.getElementById("logBox");
    const elBtn = document.getElementById("deployBtn");
    const elResults = document.getElementById("resultsCard");
    const elLinks = document.getElementById("linksContainer");

    elName.value = PRESET.workerName;
    elD1.value = PRESET.d1Name;
    elBinding.value = PRESET.dbBinding;
    elRoute.value = PRESET.apiRoute;

    function addLog(msg, kind) {
      const line = document.createElement("div");
      line.className = kind === "ok" ? "log-ok" : kind === "err" ? "log-err" : "log-info";
      line.textContent = "[" + new Date().toLocaleTimeString() + "] " + msg;
      elLog.appendChild(line);
      elLog.scrollTop = elLog.scrollHeight;
    }

    function addResultRow(label, value, isLink) {
      const row = document.createElement("div");
      row.className = "link-row";

      const meta = document.createElement("div");
      meta.className = "link-meta";

      const lbl = document.createElement("div");
      lbl.className = "link-label";
      lbl.textContent = label;
      meta.appendChild(lbl);

      if (isLink && /^https:\\/\\//i.test(value)) {
        const a = document.createElement("a");
        a.className = "link-val";
        a.href = value;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = value;
        meta.appendChild(a);
      } else {
        const span = document.createElement("span");
        span.className = "link-val";
        span.textContent = value;
        meta.appendChild(span);
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.textContent = "Copy";
      btn.addEventListener("click", () => {
        navigator.clipboard.writeText(value).then(() => {
          btn.textContent = "Copied";
          setTimeout(() => { btn.textContent = "Copy"; }, 1400);
        });
      });

      row.appendChild(meta);
      row.appendChild(btn);
      elLinks.appendChild(row);
    }

    document.querySelectorAll(".target-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentTarget = btn.getAttribute("data-target") || "worker";
        document.querySelectorAll(".target-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
      });
    });

    async function cfReq(base, path, token, init) {
      const headers = new Headers((init && init.headers) || {});
      headers.set("Authorization", "Bearer " + token);
      if (init && !(init.body instanceof FormData) && init.body && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      const resp = await fetch(base + path, Object.assign({}, init || {}, { headers }));
      const data = await resp.json().catch(() => null);
      return { ok: resp.ok && (!data || data.success !== false), status: resp.status, data };
    }

    elBtn.addEventListener("click", async () => {
      const accountId = elAccount.value.trim();
      const token = elToken.value.trim();
      const workerName = elName.value.trim().toLowerCase();
      const d1Name = elD1.value.trim();
      const dbBinding = elBinding.value.trim();
      const apiRoute = elRoute.value.trim();
      const base = elApiBase.value.trim().replace(/\\/+$/, "");

      elLog.textContent = "";
      elLinks.textContent = "";
      elResults.classList.remove("show");

      if (!/^[a-f0-9]{32}$/i.test(accountId)) {
        addLog("Account ID must be a 32-character hexadecimal string.", "err");
        return;
      }
      if (!token) {
        addLog("Please enter your Cloudflare API Token.", "err");
        return;
      }
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(workerName)) {
        addLog("Worker/Project name must be lowercase letters, numbers, and hyphens.", "err");
        return;
      }

      elBtn.disabled = true;
      try {
        addLog("Loading ./worker.js bundle from this repository...", "info");
        const wResp = await fetch("./worker.js");
        if (!wResp.ok) throw new Error("Could not fetch ./worker.js (HTTP " + wResp.status + ")");
        const workerCode = await wResp.text();
        addLog("Loaded ./worker.js (" + (workerCode.length / 1024).toFixed(1) + " KB).", "ok");

        const acctPath = "/accounts/" + encodeURIComponent(accountId);
        addLog("Checking or creating D1 database '" + d1Name + "'...", "info");
        const list = await cfReq(base, acctPath + "/d1/database?per_page=100", token);
        if (!list.ok) throw new Error("D1 list failed (HTTP " + list.status + ")");
        let db = (list.data.result || []).find((d) => d.name === d1Name);
        if (!db) {
          const mk = await cfReq(base, acctPath + "/d1/database", token, {
            method: "POST",
            body: JSON.stringify({ name: d1Name }),
          });
          if (!mk.ok) throw new Error("D1 creation failed (HTTP " + mk.status + ")");
          db = mk.data.result;
          addLog("Created D1 database: " + db.uuid, "ok");
        } else {
          addLog("Reusing existing D1 database: " + db.uuid, "ok");
        }

        let rootUrl = "";
        if (currentTarget === "worker") {
          addLog("Uploading Worker script '" + workerName + "' with D1 binding '" + dbBinding + "'...", "info");
          const fd = new FormData();
          fd.append("metadata", new Blob([JSON.stringify({
            main_module: "worker.js",
            compatibility_date: "2024-03-01",
            compatibility_flags: ["nodejs_compat"],
            bindings: [{ type: "d1", name: dbBinding, id: db.uuid }],
          })], { type: "application/json" }));
          fd.append("worker.js", new Blob([workerCode], { type: "application/javascript+module" }), "worker.js");

          const up = await cfReq(base, acctPath + "/workers/scripts/" + encodeURIComponent(workerName), token, {
            method: "PUT",
            body: fd,
          });
          if (!up.ok) throw new Error("Worker upload failed (HTTP " + up.status + ")");

          await cfReq(base, acctPath + "/workers/scripts/" + encodeURIComponent(workerName) + "/subdomain", token, {
            method: "POST",
            body: JSON.stringify({ enabled: true }),
          });
          const sub = await cfReq(base, acctPath + "/workers/subdomain", token);
          const sd = sub.ok && sub.data && sub.data.result ? sub.data.result.subdomain : "";
          rootUrl = sd ? "https://" + workerName + "." + sd + ".workers.dev" : "https://" + workerName + ".workers.dev";
          addLog("Worker deployed: " + rootUrl, "ok");
        } else {
          addLog("Ensuring Cloudflare Pages project '" + workerName + "' exists...", "info");
          const check = await cfReq(base, acctPath + "/pages/projects/" + encodeURIComponent(workerName), token);
          let domain = (check.data && check.data.result && check.data.result.subdomain) || (workerName + ".pages.dev");
          if (!check.ok && check.status === 404) {
            const mk = await cfReq(base, acctPath + "/pages/projects", token, {
              method: "POST",
              body: JSON.stringify({ name: workerName, production_branch: "main" }),
            });
            if (!mk.ok) throw new Error("Pages project creation failed (HTTP " + mk.status + ")");
            domain = (mk.data && mk.data.result && mk.data.result.subdomain) || domain;
          }
          addLog("Binding D1 '" + dbBinding + "' + nodejs_compat to Pages...", "info");
          const patch = await cfReq(base, acctPath + "/pages/projects/" + encodeURIComponent(workerName), token, {
            method: "PATCH",
            body: JSON.stringify({
              deployment_configs: {
                production: { compatibility_date: "2024-03-01", compatibility_flags: ["nodejs_compat"], d1_databases: { [dbBinding]: { id: db.uuid } } },
                preview: { compatibility_date: "2024-03-01", compatibility_flags: ["nodejs_compat"], d1_databases: { [dbBinding]: { id: db.uuid } } },
              },
            }),
          });
          if (!patch.ok) throw new Error("Pages binding failed (HTTP " + patch.status + ")");

          addLog("Uploading _worker.js + _routes.json to Pages...", "info");
          const fd = new FormData();
          fd.append("manifest", "{}");
          fd.append("branch", "main");
          fd.append("_worker.js", new Blob([workerCode], { type: "application/javascript+module" }), "_worker.js");
          fd.append("_routes.json", new Blob([JSON.stringify({ version: 1, include: ["/*"], exclude: [] })], { type: "application/json" }), "_routes.json");
          const dep = await cfReq(base, acctPath + "/pages/projects/" + encodeURIComponent(workerName) + "/deployments", token, {
            method: "POST",
            body: fd,
          });
          if (!dep.ok) throw new Error("Pages deployment failed (HTTP " + dep.status + ")");
          rootUrl = domain.startsWith("http") ? domain : "https://" + domain;
          addLog("Pages deployed: " + rootUrl, "ok");
        }

        const dash = rootUrl + "/" + encodeURIComponent(apiRoute);
        addResultRow("Live Dashboard & Subscription Link", dash, true);
        addResultRow("Master Login Key", PRESET.masterKey, false);
        addResultRow("Subscription Portal Page", dash + "/sub", true);
        addResultRow("Raw URI List", dash + "?flag=raw", true);
        addResultRow("XHTTP Stream-One Subscription", dash + "?transport=xhttp&xhttp=1", true);
        elResults.classList.add("show");
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        addLog("Error: " + msg, "err");
        if (/Failed to fetch|NetworkError|CORS/i.test(msg)) {
          addLog("Browser CORS blocked api.cloudflare.com. Use the included GitHub Actions workflow (.github/workflows/deploy.yml) or set a CORS relay URL under Advanced.", "info");
        }
      } finally {
        elBtn.disabled = false;
      }
    });

    addLog("Ready. Enter your Cloudflare Account ID & API Token, then click Deploy to Cloudflare.", "info");
  </script>
</body>
</html>
`;
}

export function buildGithubPagesReadme(config: StealthProfileConfig): string {
  const safeBrand = config.brandName.trim() || "Edge Gateway";
  const safeRoute = sanitizeRouteSegment(config.apiRoute, "v2-edge9x");

  return `# ${safeBrand} — 1-Click Cloudflare Deploy Kit

## Option 1: 1-Click GitHub Actions Auto-Deploy (Recommended — Zero CORS)
1. Upload all files from this ZIP to a new **private** GitHub repository (make sure \`.github/workflows/deploy.yml\` is included).
2. In your GitHub repo, open **Settings → Secrets and variables → Actions** and add:
   - \`CLOUDFLARE_ACCOUNT_ID\`
   - \`CLOUDFLARE_API_TOKEN\` (permissions: \`Workers Scripts:Edit\`, \`Cloudflare Pages:Edit\`, \`D1:Edit\`)
3. Open the **Actions** tab → **1-Click Deploy to Cloudflare** → **Run workflow** (choose \`worker\` or \`pages\`).
4. Your live Dashboard URL (\`https://<your-host>/${safeRoute}\`) and Subscription Links appear right in the workflow summary!

## Option 2: GitHub Pages Browser Deployer (\`index.html\`)
1. In your GitHub repo, open **Settings → Pages** → set Source to **Deploy from a branch** (\`main\` / \`/ (root)\`).
2. Visit \`https://<your-username>.github.io/<your-repo>/\`.
3. Enter your Cloudflare Account ID & API Token (or point the optional Relay field to your proxy) and click **Deploy to Cloudflare**.

## Included Files
- \`index.html\` — Browser 1-Click Deployer page
- \`worker.js\` — Forged ESM Cloudflare Worker bundle
- \`_worker.js\` & \`_routes.json\` — Cloudflare Pages Advanced Mode bundle
- \`wrangler.toml\` — Wrangler CLI config with \`nodejs_compat\` and D1 binding
- \`.github/workflows/deploy.yml\` — Zero-CORS 1-Click GitHub Actions deployer
`;
}

export function buildGithubPagesKitEntries(
  config: StealthProfileConfig,
  forgedWorkerCode: string,
): ZipEntryInput[] {
  const routesJson = buildRoutesJson();
  return [
    { path: "index.html", content: buildGithubPagesIndexHtml(config) },
    { path: "worker.js", content: forgedWorkerCode },
    { path: "_worker.js", content: forgedWorkerCode },
    { path: "_routes.json", content: routesJson },
    { path: "wrangler.toml", content: buildWranglerToml(config) },
    {
      path: ".github/workflows/deploy.yml",
      content: buildGithubActionsWorkflow(config),
    },
    { path: "README.md", content: buildGithubPagesReadme(config) },
  ];
}

export function buildGithubPagesKitZip(
  config: StealthProfileConfig,
  forgedWorkerCode: string,
): Uint8Array {
  return createZipArchive(buildGithubPagesKitEntries(config, forgedWorkerCode));
}
