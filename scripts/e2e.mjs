// End-to-end check against a running dev server (`npm run dev`), using the installed Chrome.
//   node scripts/e2e.mjs [--shots <dir>]
// Uploads three generated photos, reorders them (arrows + drag), deletes with and without
// undo, checks the public page, then removes everything it created.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createSession } from '../src/auth.js';

const BASE = process.env.BASE_URL || 'http://localhost:8787';
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error('e2e only runs against a local dev server');
const shotsDir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;

const devVars = Object.fromEntries(
  fs.readFileSync('.dev.vars', 'utf8').split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
const adminEmail = devVars.ADMIN_EMAILS.split(/[\s,;]+/)[0];
const session = await createSession(devVars, adminEmail);
const cookie = `__Host-session=${session}`;
const created = new Set();

const steps = [];
async function step(name, fn) {
  process.stdout.write(`• ${name} … `);
  await fn();
  steps.push(name);
  console.log('ok');
}

const api = (pathname, init = {}) =>
  fetch(BASE + pathname, { redirect: 'manual', ...init, headers: { Origin: BASE, Cookie: cookie, ...init.headers } });
const gallery = async () => (await (await fetch(`${BASE}/api/gallery`)).json()).photos;

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const initial = await gallery();

  await step('API refuses anonymous, cross-origin and forged requests', async () => {
    assert.equal((await fetch(`${BASE}/api/photos`, { method: 'POST', headers: { Origin: BASE } })).status, 401);
    assert.equal((await api('/api/photos', { method: 'POST', headers: { Origin: 'https://evil.test' } })).status, 403);
    assert.equal((await fetch(`${BASE}/api/order`, { method: 'PUT', headers: { Cookie: cookie } })).status, 403);
    assert.equal((await (await api('/api/me')).json()).email, adminEmail);
    assert.equal((await (await api('/api/me', { headers: { Cookie: `__Host-session=${session.slice(0, -3)}abc` } })).json()).email, null);
    assert.equal((await api('/api/order', { method: 'PUT', body: '{}', headers: { Cookie: `__Host-session=${session.slice(0, -3)}abc` } })).status, 401);
    const login = await fetch(`${BASE}/api/login/google`, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ credential: 'not-a-token', g_csrf_token: 'x' }),
    });
    assert.equal(login.status, 303);
    assert.equal(login.headers.get('location'), '/admin/?error=invalid');
    assert.equal(login.headers.get('set-cookie'), null);
  });

  await step('only real images are accepted', async () => {
    const form = new FormData();
    form.append('full', new Blob(['<script>alert(1)</script>'], { type: 'image/webp' }), 'x.webp');
    form.append('thumb', new Blob(['<html></html>'], { type: 'image/webp' }), 'y.webp');
    for (const k of ['w', 'h', 'tw', 'th']) form.append(k, '10');
    assert.equal((await api('/api/photos', { method: 'POST', body: form })).status, 415);
    assert.equal((await fetch(`${BASE}/photos/..%2Fgallery.json/full`)).status, 404);
    assert.equal((await fetch(`${BASE}/photos/zzzzzzzzzzzzzz/full`)).status, 404);
  });

  await step('robots.txt and sitemap.xml use the site origin', async () => {
    assert.match(await (await fetch(`${BASE}/robots.txt`)).text(), new RegExp(`Sitemap: ${BASE}/sitemap.xml`));
    assert.match(await (await fetch(`${BASE}/sitemap.xml`)).text(), new RegExp(`<loc>${BASE}/</loc>`));
  });

  // ---- admin in a phone-sized browser ----
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await context.addCookies([{ name: '__Host-session', value: session, domain: new URL(BASE).hostname, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));

  const files = await makeTestImages(page);

  await step('admin opens straight into the gallery when signed in', async () => {
    await page.goto(`${BASE}/admin/`);
    await page.locator('#view-gallery').waitFor();
    assert.equal(await page.locator('#view-login').isVisible(), false);
  });

  let ids = [];
  await step('uploading 3 photos puts them on top in selection order', async () => {
    await page.setInputFiles('#file-input', files);
    await page.waitForFunction((n) => document.querySelectorAll('#photos .photo').length === n, initial.length + 3, { timeout: 60000 });
    const photos = await gallery();
    ids = photos.slice(0, 3).map((p) => p.id);
    ids.forEach((id) => created.add(id));
    assert.deepEqual(photos.slice(0, 3).map((p) => `${p.w}x${p.h}`), ['1600x1067', '960x1600', '1600x1600']);
    assert.deepEqual(photos.slice(0, 3).map((p) => `${p.tw}x${p.th}`), ['640x427', '384x640', '640x640']);
  });

  await step('stored photos are resized WebP without EXIF/GPS data', async () => {
    for (const id of ids) {
      const response = await fetch(`${BASE}/photos/${id}/full`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'image/webp');
      assert.match(response.headers.get('cache-control'), /immutable/);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.includes('GPS-SECRET'), false);
      assert.equal(bytes.includes('Exif'), false);
      assert.ok(bytes.length < 600 * 1024, `full image is ${bytes.length} bytes`);
    }
  });

  if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'admin-390.png'), fullPage: true });

  await step('the down arrow moves a photo and the order is saved', async () => {
    await page.locator('#photos .photo').first().locator('.down').click();
    await page.locator('#save-state.ok').waitFor();
    assert.deepEqual((await gallery()).slice(0, 3).map((p) => p.id), [ids[1], ids[0], ids[2]]);
  });

  await step('dragging a photo to the top is saved', async () => {
    const rows = page.locator('#photos .photo');
    const from = await rows.nth(2).locator('.handle').boundingBox();
    const to = await rows.nth(0).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2, from.y - 20, { steps: 5 });
    await page.mouse.move(to.x + 30, to.y + 4, { steps: 15 });
    await page.mouse.up();
    await page.locator('#save-state.ok').waitFor();
    await page.waitForTimeout(300);
    assert.deepEqual((await gallery()).slice(0, 3).map((p) => p.id), [ids[2], ids[1], ids[0]]);
  });

  await step('delete + undo brings the photo back', async () => {
    await page.locator('#photos .photo').first().locator('.del').click();
    await page.locator('#toast').waitFor();
    assert.equal(await page.locator('#photos .photo').count(), initial.length + 2);
    await page.locator('#toast-undo').click();
    assert.equal(await page.locator('#photos .photo').count(), initial.length + 3);
    assert.equal(await page.locator('#photos .photo').first().getAttribute('data-id'), ids[2]);
    await page.waitForTimeout(6500);
    assert.ok((await gallery()).some((p) => p.id === ids[2]));
  });

  await step('delete without undo removes the photo and its files', async () => {
    await page.locator(`#photos .photo[data-id="${ids[2]}"] .del`).click();
    await page.waitForFunction((id) => document.getElementById('toast').hidden, null, { timeout: 10000 });
    await page.waitForTimeout(500);
    assert.equal((await gallery()).some((p) => p.id === ids[2]), false);
    assert.equal((await fetch(`${BASE}/photos/${ids[2]}/full`)).status, 404);
    assert.equal((await fetch(`${BASE}/photos/${ids[2]}/thumb`)).status, 404);
    created.delete(ids[2]);
  });

  await step('order survives a reload', async () => {
    await page.reload();
    await page.locator('#photos .photo').first().waitFor();
    const shown = await page.locator('#photos .photo').evaluateAll((rows) => rows.map((r) => r.dataset.id));
    assert.deepEqual(shown.slice(0, 2), [ids[1], ids[0]]);
  });

  // ---- public page ----
  const site = await context.newPage();
  site.on('pageerror', (error) => pageErrors.push(String(error)));

  await step('public page renders the gallery server-side, in order', async () => {
    await site.goto(`${BASE}/`);
    assert.equal(await site.locator('html.has-gallery').count(), 1);
    const hrefs = await site.locator('.g-item').evaluateAll((items) => items.map((a) => a.getAttribute('href')));
    assert.deepEqual(hrefs.slice(0, 2), [`/photos/${ids[1]}/full`, `/photos/${ids[0]}/full`]);
  });

  await step('lightbox opens, moves with arrow keys and closes', async () => {
    await site.locator('.g-item').first().click();
    await site.locator('#lightbox[open]').waitFor();
    assert.match(await site.locator('#lb-img').getAttribute('src'), new RegExp(ids[1]));
    await site.keyboard.press('ArrowLeft');
    assert.equal(await site.locator('#lb-count').textContent(), `2 / ${initial.length + 2}`);
    await site.keyboard.press('Escape');
    assert.equal(await site.locator('#lightbox[open]').count(), 0);
  });

  await step('navigation button opens the Waze / Google Maps chooser', async () => {
    await site.locator('.hero [data-nav]').click();
    await site.locator('#navdlg[open]').waitFor();
    const links = await site.locator('#navdlg a').evaluateAll((as) => as.map((a) => a.href));
    assert.ok(links[0].startsWith('https://waze.com/ul?ll=32.2960624,34.8450584'));
    assert.ok(links[1].startsWith('https://www.google.com/maps/dir/?api=1&destination=32.2960624,34.8450584'));
    await site.keyboard.press('Escape');
  });

  await step('WhatsApp links carry the right Hebrew message', async () => {
    const hrefs = await site.locator('[data-wa], [data-wa-text]').evaluateAll((as) => as.map((a) => a.href));
    const texts = hrefs.map((href) => new URL(href).searchParams.get('text'));
    assert.ok(hrefs.every((href) => href.startsWith('https://api.whatsapp.com/send?phone=972522452999&text=')));
    assert.ok(texts.includes('שלום מרקו, הגעתי מהאתר ואשמח לקבוע תור 🙂'));
    assert.ok(texts.includes('שלום מרקו, הגעתי מהאתר ואשמח לקבוע תור לתספורת ילדים 🙂'));
    assert.ok(texts.includes('שלום מרקו, הגעתי מהאתר ואשמח לקבוע תור להחלקה 🙂'));
  });

  await step('white by default; the dark-mode button switches and is remembered', async () => {
    await site.goto(`${BASE}/`);
    const theme = () => site.evaluate(() => document.documentElement.dataset.theme || 'light');
    const themeColor = () => site.locator('meta[name="theme-color"]').getAttribute('content');
    assert.equal(await theme(), 'light');
    assert.equal(await themeColor(), '#ffffff');
    await site.locator('#theme-toggle').click();
    assert.equal(await theme(), 'dark');
    assert.equal(await site.locator('#theme-toggle').getAttribute('aria-pressed'), 'true');
    await site.reload();
    assert.equal(await theme(), 'dark');
    assert.equal(await themeColor(), '#0f0f0f');
    await site.goto(`${BASE}/accessibility`);
    assert.equal(await theme(), 'dark');
    await site.goto(`${BASE}/`);
    await site.locator('#theme-toggle').click();
    await site.reload();
    assert.equal(await theme(), 'light');
  });

  const sessionCookie = (value) => ({ name: '__Host-session', value, domain: new URL(BASE).hostname, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' });

  await step('signed-in phones are offered "add to home screen"; desktop, the installed app and "not now" hide it', async () => {
    const PHONES = {
      ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
    };
    assert.equal(await page.locator('#install').isVisible(), false); // desktop Chrome
    for (const [kind, userAgent] of Object.entries(PHONES)) {
      const phone = await browser.newContext({ userAgent, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const p = await phone.newPage();
      await p.goto(`${BASE}/admin/`);
      await p.locator('#view-login').waitFor();
      assert.equal(await p.locator('#install').isVisible(), false); // not before signing in
      await phone.addCookies([sessionCookie(session)]);
      await p.reload();
      await p.locator('#view-gallery').waitFor();
      await p.locator('#install').waitFor();
      assert.equal(await p.locator(`#install-${kind}`).isVisible(), true);
      assert.equal(await p.locator(`#install-${kind === 'ios' ? 'android' : 'ios'}`).isVisible(), false);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (kind === 'android') {
        // Chrome's own install event swaps the steps for a single button.
        await p.evaluate(() => {
          const event = new Event('beforeinstallprompt', { cancelable: true });
          event.prompt = () => { window.prompted = true; };
          event.userChoice = Promise.resolve({ outcome: 'accepted' });
          window.dispatchEvent(event);
        });
        assert.equal(await p.locator('#install-android').isVisible(), false);
        await p.locator('#install-btn').click();
        assert.equal(await p.evaluate(() => window.prompted), true);
        await p.locator('#install').waitFor({ state: 'hidden' });
      } else {
        await p.locator('#install-later').click();
      }
      await p.reload();
      await p.locator('#view-gallery').waitFor();
      assert.equal(await p.locator('#install').isVisible(), false);
      await phone.close();
    }
    // Opened from the home-screen icon on iPhone: no card.
    const app = await browser.newContext({ userAgent: PHONES.ios, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await app.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
    await app.addCookies([sessionCookie(session)]);
    const a = await app.newPage();
    await a.goto(`${BASE}/admin/`);
    await a.locator('#view-gallery').waitFor();
    assert.equal(await a.locator('#install').isVisible(), false);
    await app.close();
  });

  await step('3 months after the last Google sign-in it asks again, and "later" keeps working', async () => {
    const DAY = 24 * 3600 * 1000;
    const stale = await createSession(devVars, adminEmail, Date.now(), Date.now() - 100 * DAY);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addCookies([sessionCookie(stale)]);
    const r = await ctx.newPage();
    await r.goto(`${BASE}/admin/`);
    await r.locator('#view-login').waitFor();
    assert.equal(await r.locator('#login-note').isVisible(), true);
    await r.locator('#login-later').click();
    await r.locator('#view-gallery').waitFor();
    await r.reload(); // postponed for this visit
    await r.locator('#view-gallery').waitFor();
    // A fresh sign-in clears the request.
    await ctx.clearCookies();
    await ctx.addCookies([sessionCookie(await createSession(devVars, adminEmail))]);
    const fresh = await ctx.newPage();
    await fresh.goto(`${BASE}/admin/`);
    await fresh.locator('#view-gallery').waitFor();
    assert.equal(await fresh.locator('#login-note').isVisible(), false);
    await ctx.close();
  });

  if (shotsDir) {
    await site.goto(`${BASE}/#gallery`);
    await site.waitForTimeout(800);
    await site.locator('#gallery').screenshot({ path: path.join(shotsDir, 'gallery-390.png') });
  }

  assert.deepEqual(pageErrors, [], 'no JavaScript errors');
  console.log(`\nAll ${steps.length} checks passed.`);
} finally {
  for (const id of created) await api(`/api/photos/${id}`, { method: 'DELETE' });
  await browser.close();
}

// Three JPEGs drawn in the browser; the first carries a fake EXIF block with a GPS marker.
async function makeTestImages(page) {
  await page.goto('about:blank');
  const specs = [
    { w: 3000, h: 2000, color: '#7a4b2a', label: '1' },
    { w: 1500, h: 2500, color: '#2a4b7a', label: '2' },
    { w: 2000, h: 2000, color: '#4b7a2a', label: '3' },
  ];
  const dir = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMPDIR || '/tmp', 'marco-e2e-'));
  return Promise.all(specs.map(async (spec, i) => {
    const base64 = await page.evaluate(({ w, h, color, label }) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.round(h / 3)}px sans-serif`;
      ctx.fillText(label, w / 3, h / 1.6);
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    }, spec);
    let bytes = Buffer.from(base64, 'base64');
    if (i === 0) {
      const payload = Buffer.concat([
        Buffer.from('Exif\0\0', 'binary'),
        Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
        Buffer.from('GPS-SECRET-LOCATION'),
      ]);
      const header = Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]);
      bytes = Buffer.concat([bytes.subarray(0, 2), header, payload, bytes.subarray(2)]);
    }
    const file = path.join(dir, `test-${spec.label}.jpg`);
    fs.writeFileSync(file, bytes);
    return file;
  }));
}
