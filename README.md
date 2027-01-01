# Marco Marciano Hair Salon

A Hebrew (RTL) landing page for a neighborhood hair salon in Netanya, with a small photo manager the owner can run from his phone.

Built for a real client. The site is no longer live, but it runs locally in a minute.

![The landing page on desktop](docs/desktop.png)

<p>
  <img src="docs/mobile.png" width="280" alt="The landing page on a phone">
  <img src="docs/mobile-dark.png" width="280" alt="The same page in dark mode">
</p>

## Features

- **Booking in one tap:** opens WhatsApp with a ready-made Hebrew message.
- **Directions in one tap:** Waze or Google Maps.
- **Photo gallery:** the owner uploads, reorders and deletes photos at `/admin/`, signing in with Google.
- **Safe uploads:** photos are resized in the browser, which also strips GPS data.
- **Light and dark mode**, plus an accessibility statement.

## Built with

Plain HTML, CSS and JavaScript with no framework or build step, on a small Cloudflare Worker. Photos are stored in Workers KV and their order in D1 (SQLite).

## Run it locally

```bash
npm install
cp .dev.vars.example .dev.vars
npm run migrate:local
npm run dev
```

Then open <http://localhost:8787>. The gallery appears once it has photos. Signing in to `/admin/` needs your own Google OAuth client ID in `wrangler.jsonc`.

## Tests

```bash
npm test                # unit tests
node scripts/e2e.mjs    # browser test; needs Chrome and the dev server running
```
