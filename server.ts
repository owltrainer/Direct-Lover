import express from "express";
import type { Request, Response } from "express";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CF_API_BASE = "https://api.cloudflare.com/client/v4";
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const WORKER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const D1_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
const DB_BINDING_RE = /^[A-Z_][A-Z0-9_]{1,40}$/;
const API_ROUTE_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const MAX_WORKER_BYTES = 1_500_000;

interface CfApiEnvelope<T = unknown> {
  success?: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }>;
}

interface DeployStepLog {
  step: string;
  status: "ok" | "error" | "info";
  detail: string;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = header.match(/^Bearer\s+([^\s]{10,256})$/i);
  return match ? match[1] : null;
}

function formatCfError(data: CfApiEnvelope | null, fallbackStatus: number): string {
  if (data && Array.isArray(data.errors) && data.errors.length > 0) {
    return data.errors
      .map((e) => e.message || `Error ${e.code ?? ""}`.trim())
      .filter(Boolean)
      .join("; ");
  }
  return `Cloudflare API returned HTTP ${fallbackStatus}`;
}

async function cfJsonFetch<T = unknown>(
  pathSuffix: string,
  token: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: CfApiEnvelope<T> | null }> {
  // Strictly hardcode host to api.cloudflare.com to prevent SSRF
  const url = `${CF_API_BASE}${pathSuffix}`;
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (!(init.body instanceof FormData) && init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    ...init,
    headers,
  });

  let data: CfApiEnvelope<T> | null = null;
  try {
    data = (await response.json()) as CfApiEnvelope<T>;
  } catch {
    data = null;
  }

  return {
    ok: response.ok && (data ? data.success !== false : true),
    status: response.status,
    data,
  };
}

async function ensureD1Database(
  accountId: string,
  token: string,
  d1Name: string,
  steps: DeployStepLog[],
): Promise<string> {
  const encodedAccount = encodeURIComponent(accountId);
  const listResp = await cfJsonFetch<Array<{ name?: string; uuid?: string }>>(
    `/accounts/${encodedAccount}/d1/database?per_page=100`,
    token,
  );

  if (!listResp.ok) {
    throw new Error(
      `D1 list failed (${formatCfError(listResp.data, listResp.status)}). Ensure token has D1:Edit permission.`,
    );
  }

  const existing = (listResp.data?.result || []).find((db) => db.name === d1Name);
  if (existing && existing.uuid) {
    steps.push({
      step: "d1",
      status: "ok",
      detail: `Reusing existing D1 database "${d1Name}" (${existing.uuid.slice(0, 8)}...)`,
    });
    return existing.uuid;
  }

  const createResp = await cfJsonFetch<{ uuid?: string; name?: string }>(
    `/accounts/${encodedAccount}/d1/database`,
    token,
    {
      method: "POST",
      body: JSON.stringify({ name: d1Name }),
    },
  );

  if (!createResp.ok || !createResp.data?.result?.uuid) {
    throw new Error(
      `D1 creation failed (${formatCfError(createResp.data, createResp.status)}).`,
    );
  }

  steps.push({
    step: "d1",
    status: "ok",
    detail: `Created D1 database "${d1Name}" (${createResp.data.result.uuid.slice(0, 8)}...)`,
  });
  return createResp.data.result.uuid;
}

async function createServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));

  // Lightweight capability check so the SPA knows whether server-assisted deploy is available
  app.get("/api/cf/status", (_req: Request, res: Response) => {
    res.json({ ok: true, mode: "server" });
  });

  // List the accounts a token can see so the UI can fill the Account ID automatically
  app.post("/api/cf/accounts", async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: "Missing or malformed API token in Authorization header." });
      return;
    }
    try {
      const resp = await cfJsonFetch<Array<{ id?: string; name?: string }>>("/accounts?per_page=50", token);
      if (!resp.ok) {
        res.status(400).json({ ok: false, error: formatCfError(resp.data, resp.status) });
        return;
      }
      const accounts = (Array.isArray(resp.data?.result) ? resp.data!.result! : [])
        .filter((a) => a && typeof a.id === "string")
        .map((a) => ({ id: a.id as string, name: a.name || (a.id as string) }));
      if (accounts.length === 0) {
        res.status(400).json({ ok: false, error: "This token cannot see any account (needs Account Settings: Read)." });
        return;
      }
      res.json({ ok: true, accounts });
    } catch {
      res.status(502).json({ ok: false, error: "Could not reach api.cloudflare.com." });
    }
  });

  // Verify Cloudflare Account ID & API Token (never logged, never persisted)
  app.post("/api/cf/verify", async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const accountId = typeof req.body?.accountId === "string" ? req.body.accountId.trim() : "";

    if (!token) {
      res.status(401).json({ ok: false, error: "Missing or malformed API token in Authorization header." });
      return;
    }
    if (!ACCOUNT_ID_RE.test(accountId)) {
      res.status(400).json({ ok: false, error: "Account ID must be a 32-character hexadecimal string." });
      return;
    }

    try {
      const encodedAccount = encodeURIComponent(accountId);
      const acctResp = await cfJsonFetch<{ id?: string; name?: string }>(
        `/accounts/${encodedAccount}`,
        token,
      );

      if (!acctResp.ok) {
        res.status(400).json({
          ok: false,
          error: formatCfError(acctResp.data, acctResp.status),
        });
        return;
      }

      const subResp = await cfJsonFetch<{ subdomain?: string }>(
        `/accounts/${encodedAccount}/workers/subdomain`,
        token,
      );

      res.json({
        ok: true,
        accountName: acctResp.data?.result?.name || accountId,
        workersSubdomain: subResp.ok ? subResp.data?.result?.subdomain || null : null,
      });
    } catch {
      res.status(502).json({
        ok: false,
        error: "Could not reach api.cloudflare.com from server.",
      });
    }
  });

  // 1-Click Deploy forged stealth worker to Cloudflare Workers or Cloudflare Pages
  app.post("/api/cf/deploy", async (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ ok: false, error: "Missing or malformed API token in Authorization header." });
      return;
    }

    const accountId = typeof req.body?.accountId === "string" ? req.body.accountId.trim() : "";
    const target = req.body?.target === "pages" ? "pages" : req.body?.target === "worker" ? "worker" : null;
    const workerName = typeof req.body?.workerName === "string" ? req.body.workerName.trim().toLowerCase() : "";
    const d1Name = typeof req.body?.d1Name === "string" ? req.body.d1Name.trim() : "";
    const dbBinding = typeof req.body?.dbBinding === "string" ? req.body.dbBinding.trim() : "";
    const apiRoute = typeof req.body?.apiRoute === "string" ? req.body.apiRoute.trim() : "";
    const workerCode = typeof req.body?.workerCode === "string" ? req.body.workerCode : "";

    if (!ACCOUNT_ID_RE.test(accountId)) {
      res.status(400).json({ ok: false, error: "Account ID must be a 32-character hexadecimal string." });
      return;
    }
    if (!target) {
      res.status(400).json({ ok: false, error: 'Target must be "worker" or "pages".' });
      return;
    }
    if (!WORKER_NAME_RE.test(workerName)) {
      res.status(400).json({
        ok: false,
        error: "Worker / Project name must be 1–63 lowercase alphanumeric characters or hyphens.",
      });
      return;
    }
    if (!D1_NAME_RE.test(d1Name)) {
      res.status(400).json({
        ok: false,
        error: "D1 database name must be 1–63 alphanumeric characters, hyphens, or underscores.",
      });
      return;
    }
    if (!DB_BINDING_RE.test(dbBinding)) {
      res.status(400).json({
        ok: false,
        error: "D1 binding name must be UPPER_SNAKE_CASE (2–41 chars).",
      });
      return;
    }
    if (!API_ROUTE_RE.test(apiRoute)) {
      res.status(400).json({
        ok: false,
        error: "API route must be 1–64 URL-safe characters.",
      });
      return;
    }
    if (!workerCode || Buffer.byteLength(workerCode, "utf8") > MAX_WORKER_BYTES) {
      res.status(400).json({
        ok: false,
        error: "Worker bundle is missing or exceeds maximum allowed size (1.5 MB).",
      });
      return;
    }

    const steps: DeployStepLog[] = [];
    const encodedAccount = encodeURIComponent(accountId);
    const encodedName = encodeURIComponent(workerName);

    try {
      // Step 1: Verify account access
      const acctResp = await cfJsonFetch<{ name?: string }>(
        `/accounts/${encodedAccount}`,
        token,
      );
      if (!acctResp.ok) {
        throw new Error(`Account authentication failed: ${formatCfError(acctResp.data, acctResp.status)}`);
      }
      steps.push({
        step: "auth",
        status: "ok",
        detail: `Authenticated account "${acctResp.data?.result?.name || accountId.slice(0, 8)}"`,
      });

      // Step 2: Check or create D1 database
      const databaseId = await ensureD1Database(accountId, token, d1Name, steps);

      let rootUrl = "";

      if (target === "worker") {
        // Step 3a: Upload ESM Worker with D1 binding + nodejs_compat
        const formData = new FormData();
        const metadata = {
          main_module: "worker.js",
          compatibility_date: "2024-03-01",
          compatibility_flags: ["nodejs_compat"],
          bindings: [
            {
              type: "d1",
              name: dbBinding,
              id: databaseId,
            },
          ],
        };

        formData.append(
          "metadata",
          new Blob([JSON.stringify(metadata)], { type: "application/json" }),
        );
        formData.append(
          "worker.js",
          new Blob([workerCode], { type: "application/javascript+module" }),
          "worker.js",
        );

        const uploadResp = await cfJsonFetch(
          `/accounts/${encodedAccount}/workers/scripts/${encodedName}`,
          token,
          {
            method: "PUT",
            body: formData,
          },
        );

        if (!uploadResp.ok) {
          throw new Error(
            `Worker upload failed: ${formatCfError(uploadResp.data, uploadResp.status)}`,
          );
        }
        steps.push({
          step: "upload",
          status: "ok",
          detail: `Uploaded ESM bundle "${workerName}" (${(Buffer.byteLength(workerCode, "utf8") / 1024).toFixed(1)} KB) with D1 binding "${dbBinding}" + nodejs_compat`,
        });

        // Step 4a: Enable workers.dev subdomain & read real account subdomain
        await cfJsonFetch(
          `/accounts/${encodedAccount}/workers/scripts/${encodedName}/subdomain`,
          token,
          {
            method: "POST",
            body: JSON.stringify({ enabled: true }),
          },
        );

        const subResp = await cfJsonFetch<{ subdomain?: string }>(
          `/accounts/${encodedAccount}/workers/subdomain`,
          token,
        );
        const cfSubdomain = subResp.ok ? subResp.data?.result?.subdomain : null;
        rootUrl = cfSubdomain
          ? `https://${workerName}.${cfSubdomain}.workers.dev`
          : `https://${workerName}.workers.dev`;

        steps.push({
          step: "route",
          status: "ok",
          detail: `Activated workers.dev endpoint: ${rootUrl}`,
        });
      } else {
        // Step 3b: Ensure Pages project exists
        const checkProj = await cfJsonFetch<{ subdomain?: string }>(
          `/accounts/${encodedAccount}/pages/projects/${encodedName}`,
          token,
        );
        let pagesSubdomain = checkProj.data?.result?.subdomain || `${workerName}.pages.dev`;

        if (!checkProj.ok && checkProj.status === 404) {
          const createProj = await cfJsonFetch<{ subdomain?: string }>(
            `/accounts/${encodedAccount}/pages/projects`,
            token,
            {
              method: "POST",
              body: JSON.stringify({
                name: workerName,
                production_branch: "main",
              }),
            },
          );
          if (!createProj.ok) {
            throw new Error(
              `Pages project creation failed: ${formatCfError(createProj.data, createProj.status)}. Ensure token has Cloudflare Pages:Edit permission.`,
            );
          }
          pagesSubdomain = createProj.data?.result?.subdomain || `${workerName}.pages.dev`;
          steps.push({
            step: "project",
            status: "ok",
            detail: `Created Cloudflare Pages project "${workerName}"`,
          });
        } else if (!checkProj.ok) {
          throw new Error(
            `Pages project lookup failed: ${formatCfError(checkProj.data, checkProj.status)}. Ensure token has Cloudflare Pages:Edit permission.`,
          );
        } else {
          steps.push({
            step: "project",
            status: "ok",
            detail: `Using existing Pages project "${workerName}"`,
          });
        }

        // Step 4b: Bind D1 database + nodejs_compat to Pages production & preview
        const patchResp = await cfJsonFetch(
          `/accounts/${encodedAccount}/pages/projects/${encodedName}`,
          token,
          {
            method: "PATCH",
            body: JSON.stringify({
              deployment_configs: {
                production: {
                  compatibility_date: "2024-03-01",
                  compatibility_flags: ["nodejs_compat"],
                  d1_databases: {
                    [dbBinding]: { id: databaseId },
                  },
                },
                preview: {
                  compatibility_date: "2024-03-01",
                  compatibility_flags: ["nodejs_compat"],
                  d1_databases: {
                    [dbBinding]: { id: databaseId },
                  },
                },
              },
            }),
          },
        );

        if (!patchResp.ok) {
          throw new Error(
            `Failed to bind D1 & nodejs_compat to Pages project: ${formatCfError(patchResp.data, patchResp.status)}`,
          );
        }
        steps.push({
          step: "bindings",
          status: "ok",
          detail: `Bound D1 "${dbBinding}" + nodejs_compat to Pages production & preview`,
        });

        // Step 5b: Direct Upload _worker.js + _routes.json
        const routesJson = JSON.stringify({
          version: 1,
          include: ["/*"],
          exclude: [],
        });

        const pagesForm = new FormData();
        pagesForm.append("manifest", "{}");
        pagesForm.append("branch", "main");
        pagesForm.append(
          "_worker.js",
          new Blob([workerCode], { type: "application/javascript+module" }),
          "_worker.js",
        );
        pagesForm.append(
          "_routes.json",
          new Blob([routesJson], { type: "application/json" }),
          "_routes.json",
        );

        const deployResp = await cfJsonFetch<{ url?: string }>(
          `/accounts/${encodedAccount}/pages/projects/${encodedName}/deployments`,
          token,
          {
            method: "POST",
            body: pagesForm,
          },
        );

        if (!deployResp.ok) {
          throw new Error(
            `Pages direct upload failed: ${formatCfError(deployResp.data, deployResp.status)}`,
          );
        }

        rootUrl = pagesSubdomain.startsWith("http")
          ? pagesSubdomain
          : `https://${pagesSubdomain}`;
        steps.push({
          step: "upload",
          status: "ok",
          detail: `Deployed _worker.js + _routes.json to ${rootUrl}`,
        });
      }

      const cleanRoute = encodeURIComponent(apiRoute);
      const dashboardUrl = `${rootUrl}/${cleanRoute}`;
      const subPortalUrl = `${rootUrl}/${cleanRoute}/sub`;
      const rawSubUrl = `${dashboardUrl}?flag=raw`;
      const xhttpSubUrl = `${dashboardUrl}?transport=xhttp&xhttp=1`;

      res.json({
        ok: true,
        target,
        databaseId,
        rootUrl,
        dashboardUrl,
        subPortalUrl,
        subUrl: dashboardUrl,
        rawSubUrl,
        xhttpSubUrl,
        steps,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Deployment failed.";
      steps.push({ step: "error", status: "error", detail: message });
      res.status(400).json({ ok: false, error: message, steps });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
