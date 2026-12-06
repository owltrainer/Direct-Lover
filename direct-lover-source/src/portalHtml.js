import { STEALTH_PROFILE } from "./stealth.js";

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export function getPortalHtml(colo = "EDGE") {
    const brand = escapeHtml(STEALTH_PROFILE.brandName);
    const tagline = escapeHtml(STEALTH_PROFILE.tagline);
    const region = escapeHtml(colo || "EDGE");
    const year = new Date().getUTCFullYear();
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${brand}</title>
<meta name="description" content="${tagline}">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;color:#0f172a;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
.wrap{max-width:560px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:32px}
.kicker{font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:#64748b}
h1{font-size:24px;font-weight:600;margin-top:8px;color:#0f172a}
p{font-size:14px;line-height:1.6;color:#475569;margin-top:10px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:24px;padding-top:20px;border-top:1px solid #f1f5f9}
.label{font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.04em}
.val{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;font-weight:600;color:#0f172a;margin-top:4px}
.ok{color:#059669}
footer{margin-top:24px;padding-top:16px;border-top:1px solid #f1f5f9;font-size:12px;color:#94a3b8;display:flex;justify-content:space-between}
</style>
</head>
<body>
<main class="wrap">
  <div class="kicker">Edge Service Status</div>
  <h1>${brand}</h1>
  <p>${tagline}. Static asset caching, health telemetry, and regional routing are operating normally across edge points of presence.</p>
  <div class="grid">
    <div><div class="label">Status</div><div class="val ok">Operational</div></div>
    <div><div class="label">Edge PoP</div><div class="val">${region}</div></div>
    <div><div class="label">Protocol</div><div class="val">HTTP/3 TLS</div></div>
  </div>
  <footer><span>&copy; ${year} ${brand}</span><span>/health</span></footer>
</main>
</body>
</html>`;
}
