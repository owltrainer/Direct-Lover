export interface DeployStepLog {
  step: string;
  status: "ok" | "error" | "info";
  detail: string;
}

export interface DeployResult {
  target: "worker" | "pages";
  databaseId: string;
  rootUrl: string;
  dashboardUrl: string;
  subPortalUrl: string;
  subUrl: string;
  rawSubUrl: string;
  xhttpSubUrl: string;
  steps: DeployStepLog[];
}

export interface VerifyCredentialsResult {
  ok: boolean;
  accountName?: string;
  workersSubdomain?: string | null;
  error?: string;
  corsBlocked?: boolean;
}

export interface BrowserDeployInput {
  accountId: string;
  apiToken: string;
  target: "worker" | "pages";
  workerName: string;
  d1Name: string;
  dbBinding: string;
  apiRoute: string;
  workerCode: string;
  apiBaseUrl: string;
}

export const DEFAULT_CF_API_BASE = "https://api.cloudflare.com/client/v4";

export const CORS_RELAY_WORKER_SNIPPET = `export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "*";
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/accounts/")) {
      return new Response("Not Found", { status: 404, headers: cors });
    }
    const upstream = "https://api.cloudflare.com/client/v4" + url.pathname + url.search;
    const headers = new Headers();
    const auth = request.headers.get("Authorization");
    const ct = request.headers.get("Content-Type");
    if (auth) headers.set("Authorization", auth);
    if (ct) headers.set("Content-Type", ct);
    const resp = await fetch(upstream, {
      method: request.method,
      headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
    });
    const outHeaders = new Headers(resp.headers);
    for (const [k, v] of Object.entries(cors)) outHeaders.set(k, v);
    return new Response(resp.body, { status: resp.status, headers: outHeaders });
  },
};`;

interface CfEnvelope<T = unknown> {
  success?: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }>;
}

function formatCfErrors(data: CfEnvelope | null, status: number): string {
  if (data && Array.isArray(data.errors) && data.errors.length > 0) {
    return data.errors
      .map((e) => e.message || `Error ${e.code ?? ""}`.trim())
      .filter(Boolean)
      .join("; ");
  }
  return `Cloudflare API returned HTTP ${status}`;
}

export function normalizeApiBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_CF_API_BASE;
  if (!/^https:\/\/[^/\s]+/i.test(trimmed)) {
    throw new Error("API Base / Relay URL must start with https://");
  }
  return trimmed;
}

async function cfBrowserFetch<T = unknown>(
  baseUrl: string,
  pathSuffix: string,
  token: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: CfEnvelope<T> | null }> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (!(init.body instanceof FormData) && init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(`${baseUrl}${pathSuffix}`, {
    ...init,
    headers,
  });
  let data: CfEnvelope<T> | null = null;
  try {
    data = (await resp.json()) as CfEnvelope<T>;
  } catch {
    data = null;
  }
  return {
    ok: resp.ok && (data ? data.success !== false : true),
    status: resp.status,
    data,
  };
}

export async function verifyCloudflareInBrowser(
  accountId: string,
  apiToken: string,
  rawBaseUrl: string,
): Promise<VerifyCredentialsResult> {
  let baseUrl: string;
  try {
    baseUrl = normalizeApiBaseUrl(rawBaseUrl);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid API Base URL." };
  }

  try {
    const encodedAccount = encodeURIComponent(accountId);
    const acct = await cfBrowserFetch<{ name?: string }>(
      baseUrl,
      `/accounts/${encodedAccount}`,
      apiToken,
    );
    if (!acct.ok) {
      return { ok: false, error: formatCfErrors(acct.data, acct.status) };
    }
    const sub = await cfBrowserFetch<{ subdomain?: string }>(
      baseUrl,
      `/accounts/${encodedAccount}/workers/subdomain`,
      apiToken,
    );
    return {
      ok: true,
      accountName: acct.data?.result?.name || accountId,
      workersSubdomain: sub.ok ? sub.data?.result?.subdomain || null : null,
    };
  } catch {
    return {
      ok: false,
      corsBlocked: true,
      error:
        "Browser blocked direct request to api.cloudflare.com (CORS). Paste a personal CORS Relay Worker URL below (see 15-line snippet) or run from the hosted app server.",
    };
  }
}

export async function deployCloudflareInBrowser(
  input: BrowserDeployInput,
  onStep?: (step: DeployStepLog) => void,
): Promise<{ ok: true; result: DeployResult } | { ok: false; error: string; steps: DeployStepLog[]; corsBlocked?: boolean }> {
  const steps: DeployStepLog[] = [];
  const push = (step: DeployStepLog) => {
    steps.push(step);
    onStep?.(step);
  };

  let baseUrl: string;
  try {
    baseUrl = normalizeApiBaseUrl(input.apiBaseUrl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid API Base URL.";
    push({ step: "error", status: "error", detail: msg });
    return { ok: false, error: msg, steps };
  }

  const encodedAccount = encodeURIComponent(input.accountId);
  const encodedName = encodeURIComponent(input.workerName);

  try {
    const acct = await cfBrowserFetch<{ name?: string }>(
      baseUrl,
      `/accounts/${encodedAccount}`,
      input.apiToken,
    );
    if (!acct.ok) {
      throw new Error(`Account authentication failed: ${formatCfErrors(acct.data, acct.status)}`);
    }
    push({
      step: "auth",
      status: "ok",
      detail: `Authenticated account "${acct.data?.result?.name || input.accountId.slice(0, 8)}"`,
    });

    const listResp = await cfBrowserFetch<Array<{ name?: string; uuid?: string }>>(
      baseUrl,
      `/accounts/${encodedAccount}/d1/database?per_page=100`,
      input.apiToken,
    );
    if (!listResp.ok) {
      throw new Error(
        `D1 list failed (${formatCfErrors(listResp.data, listResp.status)}). Ensure token has D1:Edit permission.`,
      );
    }

    let databaseId = (listResp.data?.result || []).find((db) => db.name === input.d1Name)?.uuid || "";
    if (databaseId) {
      push({
        step: "d1",
        status: "ok",
        detail: `Reusing existing D1 database "${input.d1Name}" (${databaseId.slice(0, 8)}...)`,
      });
    } else {
      const createResp = await cfBrowserFetch<{ uuid?: string }>(
        baseUrl,
        `/accounts/${encodedAccount}/d1/database`,
        input.apiToken,
        {
          method: "POST",
          body: JSON.stringify({ name: input.d1Name }),
        },
      );
      if (!createResp.ok || !createResp.data?.result?.uuid) {
        throw new Error(`D1 creation failed (${formatCfErrors(createResp.data, createResp.status)}).`);
      }
      databaseId = createResp.data.result.uuid;
      push({
        step: "d1",
        status: "ok",
        detail: `Created D1 database "${input.d1Name}" (${databaseId.slice(0, 8)}...)`,
      });
    }

    let rootUrl = "";

    if (input.target === "worker") {
      const fd = new FormData();
      fd.append(
        "metadata",
        new Blob(
          [
            JSON.stringify({
              main_module: "worker.js",
              compatibility_date: "2024-03-01",
              compatibility_flags: ["nodejs_compat"],
              bindings: [{ type: "d1", name: input.dbBinding, id: databaseId }],
            }),
          ],
          { type: "application/json" },
        ),
      );
      fd.append(
        "worker.js",
        new Blob([input.workerCode], { type: "application/javascript+module" }),
        "worker.js",
      );

      const uploadResp = await cfBrowserFetch(
        baseUrl,
        `/accounts/${encodedAccount}/workers/scripts/${encodedName}`,
        input.apiToken,
        { method: "PUT", body: fd },
      );
      if (!uploadResp.ok) {
        throw new Error(`Worker upload failed: ${formatCfErrors(uploadResp.data, uploadResp.status)}`);
      }
      push({
        step: "upload",
        status: "ok",
        detail: `Uploaded forged worker "${input.workerName}" with D1 binding "${input.dbBinding}" + nodejs_compat`,
      });

      await cfBrowserFetch(
        baseUrl,
        `/accounts/${encodedAccount}/workers/scripts/${encodedName}/subdomain`,
        input.apiToken,
        { method: "POST", body: JSON.stringify({ enabled: true }) },
      );

      const subResp = await cfBrowserFetch<{ subdomain?: string }>(
        baseUrl,
        `/accounts/${encodedAccount}/workers/subdomain`,
        input.apiToken,
      );
      const sd = subResp.ok ? subResp.data?.result?.subdomain : null;
      rootUrl = sd
        ? `https://${input.workerName}.${sd}.workers.dev`
        : `https://${input.workerName}.workers.dev`;
      push({
        step: "route",
        status: "ok",
        detail: `Activated workers.dev endpoint: ${rootUrl}`,
      });
    } else {
      const checkProj = await cfBrowserFetch<{ subdomain?: string }>(
        baseUrl,
        `/accounts/${encodedAccount}/pages/projects/${encodedName}`,
        input.apiToken,
      );
      let pagesSubdomain = checkProj.data?.result?.subdomain || `${input.workerName}.pages.dev`;

      if (!checkProj.ok && checkProj.status === 404) {
        const createProj = await cfBrowserFetch<{ subdomain?: string }>(
          baseUrl,
          `/accounts/${encodedAccount}/pages/projects`,
          input.apiToken,
          {
            method: "POST",
            body: JSON.stringify({ name: input.workerName, production_branch: "main" }),
          },
        );
        if (!createProj.ok) {
          throw new Error(
            `Pages project creation failed: ${formatCfErrors(createProj.data, createProj.status)}`,
          );
        }
        pagesSubdomain = createProj.data?.result?.subdomain || pagesSubdomain;
        push({
          step: "project",
          status: "ok",
          detail: `Created Cloudflare Pages project "${input.workerName}"`,
        });
      } else if (!checkProj.ok) {
        throw new Error(
          `Pages project lookup failed: ${formatCfErrors(checkProj.data, checkProj.status)}`,
        );
      } else {
        push({
          step: "project",
          status: "ok",
          detail: `Using existing Pages project "${input.workerName}"`,
        });
      }

      const patchResp = await cfBrowserFetch(
        baseUrl,
        `/accounts/${encodedAccount}/pages/projects/${encodedName}`,
        input.apiToken,
        {
          method: "PATCH",
          body: JSON.stringify({
            deployment_configs: {
              production: {
                compatibility_date: "2024-03-01",
                compatibility_flags: ["nodejs_compat"],
                d1_databases: { [input.dbBinding]: { id: databaseId } },
              },
              preview: {
                compatibility_date: "2024-03-01",
                compatibility_flags: ["nodejs_compat"],
                d1_databases: { [input.dbBinding]: { id: databaseId } },
              },
            },
          }),
        },
      );
      if (!patchResp.ok) {
        throw new Error(
          `Failed to bind D1 & nodejs_compat to Pages: ${formatCfErrors(patchResp.data, patchResp.status)}`,
        );
      }
      push({
        step: "bindings",
        status: "ok",
        detail: `Bound D1 "${input.dbBinding}" + nodejs_compat to Pages production & preview`,
      });

      const pagesForm = new FormData();
      pagesForm.append("manifest", "{}");
      pagesForm.append("branch", "main");
      pagesForm.append(
        "_worker.js",
        new Blob([input.workerCode], { type: "application/javascript+module" }),
        "_worker.js",
      );
      pagesForm.append(
        "_routes.json",
        new Blob([JSON.stringify({ version: 1, include: ["/*"], exclude: [] })], {
          type: "application/json",
        }),
        "_routes.json",
      );

      const depResp = await cfBrowserFetch(
        baseUrl,
        `/accounts/${encodedAccount}/pages/projects/${encodedName}/deployments`,
        input.apiToken,
        { method: "POST", body: pagesForm },
      );
      if (!depResp.ok) {
        throw new Error(`Pages deployment failed: ${formatCfErrors(depResp.data, depResp.status)}`);
      }
      rootUrl = pagesSubdomain.startsWith("http")
        ? pagesSubdomain
        : `https://${pagesSubdomain}`;
      push({
        step: "upload",
        status: "ok",
        detail: `Deployed _worker.js + _routes.json to ${rootUrl}`,
      });
    }

    const cleanRoute = encodeURIComponent(input.apiRoute);
    const dashboardUrl = `${rootUrl}/${cleanRoute}`;
    return {
      ok: true,
      result: {
        target: input.target,
        databaseId,
        rootUrl,
        dashboardUrl,
        subPortalUrl: `${dashboardUrl}/sub`,
        subUrl: dashboardUrl,
        rawSubUrl: `${dashboardUrl}?flag=raw`,
        xhttpSubUrl: `${dashboardUrl}?transport=xhttp&xhttp=1`,
        steps,
      },
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Deployment failed.";
    const corsBlocked = err instanceof TypeError || /Failed to fetch|NetworkError|CORS/i.test(rawMsg);
    const message = corsBlocked
      ? "Browser blocked direct call to api.cloudflare.com (CORS). Paste a personal CORS Relay Worker URL in Browser/Relay mode below (see the 15-line snippet) so your GitHub Pages site can deploy directly."
      : rawMsg;
    push({ step: "error", status: "error", detail: message });
    return { ok: false, error: message, steps, corsBlocked };
  }
}
