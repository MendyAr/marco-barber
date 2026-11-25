// Regenerates the icons and the social-share image in public/assets using the installed Chrome.
//   node scripts/render-assets.mjs
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const OUT = 'public/assets';
const BG = '#0f0f0f';
const GOLD = '#c9a45c';
const PHOTO = '<path d="M15 8h.01"/><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12"/><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5"/><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3"/>';

const html = fs.readFileSync('public/index.html', 'utf8');
const [, logoViewBox, logoPath] = html.match(/<symbol id="logo" viewBox="([^"]+)"><path fill-rule="evenodd" d="([^"]+)"/);
const [, , logoW, logoH] = logoViewBox.split(' ').map(Number);

// 64x64 gold-on-black logo icon; `height` is the logo's height inside the square.
function logoIcon({ radius = 0, height = 46 } = {}) {
  const scale = height / logoH;
  const x = (64 - logoW * scale) / 2;
  const y = (64 - height) / 2;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    `<rect width="64" height="64" rx="${radius}" fill="${BG}"/>` +
    `<path transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${scale.toFixed(5)})" fill="${GOLD}" fill-rule="evenodd" d="${logoPath}"/>` +
    '</svg>'
  );
}

// 64x64 gold photo glyph on black, for the photo manager's home-screen icon.
function photoIcon({ inset = 14 } = {}) {
  const scale = (64 - 2 * inset) / 24;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    `<rect width="64" height="64" fill="${BG}"/>` +
    `<g transform="translate(${inset} ${inset}) scale(${scale})" fill="none" stroke="${GOLD}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${PHOTO}</g>` +
    '</svg>'
  );
}

const favicon = logoIcon({ radius: 14, height: 50 });
fs.writeFileSync(`${OUT}/favicon.svg`, `${favicon}\n`);

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();

async function renderSvg(svg, size, file) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: `${OUT}/${file}`, omitBackground: true });
}

await renderSvg(favicon, 32, 'favicon-32.png');
await renderSvg(logoIcon({ height: 44 }), 180, 'apple-touch-icon.png');
await renderSvg(photoIcon(), 180, 'admin-icon-180.png');
await renderSvg(photoIcon({ inset: 17 }), 192, 'admin-icon-192.png');
await renderSvg(photoIcon({ inset: 17 }), 512, 'admin-icon-512.png');

// Open Graph image (link previews in WhatsApp, Facebook, etc.).
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(`<!doctype html><html lang="he" dir="rtl"><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;700;800&display=swap">
<style>
  html, body { margin: 0; }
  body { width: 1200px; height: 630px; overflow: hidden; background: ${BG}; color: #f5f2ec; font-family: Heebo, sans-serif; }
  .og { display: grid; grid-template-columns: 1fr 300px; align-items: center; gap: 56px; height: 100%; padding: 0 96px; box-sizing: border-box; }
  .kicker { margin: 0 0 14px; font-size: 26px; font-weight: 700; color: #d0ac66; }
  h1 { margin: 0; white-space: nowrap; font-size: 96px; font-weight: 800; line-height: 1; letter-spacing: -0.02em; }
  h1 span { display: block; margin-bottom: 10px; font-size: 40px; font-weight: 500; color: #a8a49c; letter-spacing: 0; }
  .tagline { margin: 26px 0 10px; font-size: 38px; font-weight: 700; }
  .sub { margin: 0; font-size: 28px; line-height: 1.5; color: #a8a49c; }
  svg { width: 100%; height: auto; fill: ${GOLD}; }
</style></head><body>
<div class="og">
  <div>
    <p class="kicker">חפץ חיים 4, נתניה · 052-245-2999</p>
    <h1><span>מספרת</span>מרקו מרציאנו</h1>
    <p class="tagline">תספורת מדויקת. יחס אישי.</p>
    <p class="sub">תספורות לגברים, נשים וילדים<br>פאן · צבע · גוונים · החלקות</p>
  </div>
  <svg viewBox="${logoViewBox}" aria-hidden="true"><path fill-rule="evenodd" d="${logoPath}"/></svg>
</div></body></html>`, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: `${OUT}/og-image.png` });

await browser.close();
console.log('Rendered icons and og-image.png into', OUT);
