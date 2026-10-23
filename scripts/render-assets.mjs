// Regenerates the icons and the social-share image in public/assets using the installed Chrome.
//   node scripts/render-assets.mjs
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const OUT = 'public/assets';
const INK = '#141210';
const SCISSORS = '<path d="M3 7a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M3 17a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M8.6 8.6l10.4 10.4"/><path d="M8.6 15.4l10.4 -10.4"/>';
const PHOTO = '<path d="M15 8h.01"/><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12"/><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5"/><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3"/>';

// 64x64 brass-on-ink icon. `inset` is the padding around the 24px glyph; `frame` adds the thin brass border.
function icon(glyph, { radius = 0, inset = 12, frame = true } = {}) {
  const scale = (64 - 2 * inset) / 24;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    `<rect width="64" height="64" rx="${radius}" fill="${INK}"/>` +
    (frame ? `<rect x="4.5" y="4.5" width="55" height="55" rx="${Math.max(radius - 4, 0)}" fill="none" stroke="#b8935a" stroke-opacity=".5"/>` : '') +
    `<g transform="translate(${inset} ${inset}) scale(${scale})" fill="none" stroke="#d2b07a" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>` +
    '</svg>'
  );
}

const favicon = icon(SCISSORS, { radius: 14 });
fs.writeFileSync(`${OUT}/favicon.svg`, `${favicon}\n`);

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();

async function renderSvg(svg, size, file) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: `${OUT}/${file}`, omitBackground: true });
}

await renderSvg(favicon, 32, 'favicon-32.png');
await renderSvg(icon(SCISSORS), 180, 'apple-touch-icon.png');
await renderSvg(icon(PHOTO), 180, 'admin-icon-180.png');
await renderSvg(icon(PHOTO, { inset: 17, frame: false }), 192, 'admin-icon-192.png');
await renderSvg(icon(PHOTO, { inset: 17, frame: false }), 512, 'admin-icon-512.png');

// Open Graph image (link previews in WhatsApp, Facebook, etc.), built from the hero markup.
const html = fs.readFileSync('public/index.html', 'utf8');
const css = fs.readFileSync('public/css/site.css', 'utf8');
const sprite = html.match(/<svg class="sprite"[\s\S]*?<\/svg>/)[0];
const art = html.match(/<div class="hero-art"[\s\S]*?<\/svg>\s*<\/div>/)[0];

await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(`<!doctype html><html lang="he" dir="rtl"><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Frank+Ruhl+Libre:wght@500;700&family=Heebo:wght@400;500;700&display=swap">
<style>${css}
  *, *::before, *::after { animation: none !important; }
  body { width: 1200px; height: 630px; overflow: hidden; }
  .og { position: relative; display: grid; grid-template-columns: 1fr 440px; align-items: center; gap: 40px; height: 100%; padding: 0 84px; }
  .og::before { content: ""; position: absolute; inset: 24px; border: 1px solid var(--line-dark); }
  .og h1 { font: 700 96px/1.04 var(--serif); color: var(--brass-hi); }
  .og .kicker { font-size: 24px; }
  .og .orn { width: 170px; height: 17px; margin: 26px 0; }
  .og .tagline { font-size: 38px; }
  .og .sub { margin: 0; font-size: 25px; line-height: 1.55; color: var(--on-dark-2); }
  .og .addr { margin: 18px 0 0; font-size: 25px; color: var(--brass); }
  .og .hero-art { width: 440px; }
</style></head><body>${sprite}
<div class="og">
  <div>
    <p class="kicker">מספרה בנתניה</p>
    <h1>מספרת<br>מרקו מרציאנו</h1>
    <svg class="orn" aria-hidden="true"><use href="#orn"/></svg>
    <p class="tagline">אווירה של פעם, תספורת של היום.</p>
    <p class="sub">תספורות לגברים, נשים וילדים<br>פאן · צבע · גוונים · החלקות</p>
    <p class="addr">חפץ חיים 4, נתניה · 052-245-2999</p>
  </div>
  ${art}
</div></body></html>`, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: `${OUT}/og-image.png` });

await browser.close();
console.log('Rendered icons and og-image.png into', OUT);
