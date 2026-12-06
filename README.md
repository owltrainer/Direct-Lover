# Direct-Lover Edge Patcher & Deployer

Web tool for patching and deploying a Direct-Lover v3.1.0 Cloudflare Worker bundle
(IPv6 leak blocking, DoH CNAME A-record resolution, RFC 6052 NAT64/IPv6 relay
parsing fixes), with a Cloudflare Workers / Pages deployment guide.

## Run locally

Requires Node.js 20+.

```bash
npm install
npm run dev      # dev server with Cloudflare deploy proxy (server.ts)
npm run build    # static build into dist/
```

## Deploy to GitHub Pages

Push to `main`. In the repo go to **Settings → Pages → Source: GitHub Actions**.
The workflow in `.github/workflows/pages.yml` builds and publishes `dist/`.

## Security notes

- No secrets are stored in this repository.
- Cloudflare API tokens are entered at runtime only and are never saved.
- Never commit `.env` files, tokens, or real D1 database IDs.

## Layout

- `src/` – React app
- `server.ts` – local Express proxy for the Cloudflare API
- `public/direct-lover/` – worker bundle files served by the app
- `direct-lover-source/` – modular Direct-Lover source (reference copy)
