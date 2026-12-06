import { STEALTH_PROFILE } from "./stealth.js";

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export function getSubscriptionHtml() {
    const brand = escapeHtml(STEALTH_PROFILE.brandName);
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>__USER_NAME__ — ${brand}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;color:#0f172a;min-height:100vh;padding:32px 16px}
.wrap{max-width:680px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:28px}
.top{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e2e8f0;padding-bottom:16px;gap:12px}
h1{font-size:20px;font-weight:600}
.uid{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#64748b;margin-top:4px;word-break:break-all}
.badge{font-family:ui-monospace,monospace;font-size:11px;font-weight:600;text-transform:uppercase;padding:4px 8px;border-radius:4px;background:#ecfdf5;color:#047857;border:1px solid #a7f3d0}
.metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:20px}
.box{border:1px solid #e2e8f0;border-radius:8px;padding:14px;background:#f8fafc}
.lbl{font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.04em}
.num{font-family:ui-monospace,monospace;font-size:15px;font-weight:600;margin-top:6px}
.links{margin-top:24px;space-y:12px}
.row{margin-top:12px}
.row label{display:block;font-size:12px;font-weight:600;color:#334155;margin-bottom:6px}
.flex{display:flex;gap:8px}
input{flex:1;min-width:0;font-family:ui-monospace,monospace;font-size:12px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;color:#0f172a}
button{padding:8px 14px;border-radius:6px;border:none;background:#0f172a;color:#fff;font-size:12px;font-weight:600;cursor:pointer}
button:hover{background:#1e293b}
@media(max-width:600px){.metrics{grid-template-columns:1fr}}
</style>
</head>
<body>
<main class="wrap">
  <div class="top">
    <div>
      <h1>__USER_NAME__</h1>
      <div class="uid">__USER_ID__</div>
    </div>
    <span class="badge">__STATUS_CODE__</span>
  </div>
  <div class="metrics">
    <div class="box"><div class="lbl">Total Transfer</div><div class="num">__TOTAL_GB__ / __LIMIT_TOTAL_GB__ GB</div></div>
    <div class="box"><div class="lbl">Daily Transfer</div><div class="num">__DAILY_GB__ / __LIMIT_DAILY_GB__ GB</div></div>
    <div class="box"><div class="lbl">Expiration</div><div class="num">__EXPIRY_DATE__</div></div>
  </div>
  <div class="links">
    <div class="row">
      <label for="u-main">Auto-Detect Sync Endpoint</label>
      <div class="flex"><input id="u-main" readonly value="__SYNC_NORMAL__"><button onclick="cp('u-main',this)">Copy</button></div>
    </div>
    <div class="row">
      <label for="u-raw">Plain Text Profile Endpoint</label>
      <div class="flex"><input id="u-raw" readonly value="__SYNC_RAW__"><button onclick="cp('u-raw',this)">Copy</button></div>
    </div>
  </div>
</main>
<script>
function cp(id,btn){var el=document.getElementById(id);navigator.clipboard.writeText(el.value).then(function(){var t=btn.textContent;btn.textContent='Copied';setTimeout(function(){btn.textContent=t},1500)});}
</script>
</body>
</html>`;
}
