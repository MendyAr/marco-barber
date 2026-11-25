import {
  GOOGLE_RESIGN_AFTER,
  SESSION_COOKIE,
  clearedSessionCookie,
  createSession,
  getCookie,
  isAdmin,
  readSession,
  readSessionInfo,
  sessionCookie,
  verifyGoogleCredential,
} from './auth.js';

const ID_PATTERN = /^[a-z0-9]{12,32}$/;
const MAX_FULL_BYTES = 6 * 1024 * 1024;
const MAX_THUMB_BYTES = 1.5 * 1024 * 1024;
const MAX_PHOTOS = 500;

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export default {
  async fetch(request, env) {
    try {
      return await route(request, env, new URL(request.url));
    } catch (error) {
      console.error(error);
      return json({ error: 'server_error' }, 500);
    }
  },
};

async function route(request, env, url) {
  const { pathname } = url;
  const method = request.method;
  const isRead = method === 'GET' || method === 'HEAD';

  if (pathname === '/' && isRead) return renderHome(request, env, url);
  if (pathname === '/robots.txt' && isRead) return robots(env, url);
  if (pathname === '/sitemap.xml' && isRead) return sitemap(env, url);
  if (pathname.startsWith('/photos/') && isRead) return servePhoto(env, pathname);

  if (pathname.startsWith('/api/')) {
    // Google posts the sign-in result here from accounts.google.com (redirect mode),
    // so this one route is exempt from the same-origin check below.
    if (pathname === '/api/login/google' && method === 'POST') return googleLogin(request, env);

    if (!isRead && request.headers.get('Origin') !== url.origin) {
      return json({ error: 'bad_origin' }, 403);
    }

    switch (`${method} ${pathname}`) {
      case 'GET /api/config':
        return json({ googleClientId: env.GOOGLE_CLIENT_ID || '' });
      case 'GET /api/gallery':
        return json({ photos: (await readGallery(env)).photos });
      case 'GET /api/me': {
        const session = await readSessionInfo(env, getCookie(request, SESSION_COOKIE));
        if (!session) return json({ email: null });
        const { email, signedInAt } = session;
        // Sliding expiry: each visit to the photo manager restarts the 400 days, so Marco
        // stays signed in even after a long break. "resign" asks the page for a fresh
        // Google sign-in every 3 months, which keeps Google's sign-in client in use.
        const resign = Date.now() - signedInAt > GOOGLE_RESIGN_AFTER * 1000;
        const token = await createSession(env, email, Date.now(), signedInAt);
        return json({ email, resign }, 200, { 'Set-Cookie': sessionCookie(token) });
      }
      case 'POST /api/logout':
        return json({ ok: true }, 200, { 'Set-Cookie': clearedSessionCookie() });
      case 'POST /api/photos':
        return withAdmin(request, env, () => uploadPhoto(request, env));
      case 'PUT /api/order':
        return withAdmin(request, env, () => reorderPhotos(request, env));
    }

    const match = pathname.match(/^\/api\/photos\/([^/]+)$/);
    if (match && method === 'DELETE') return withAdmin(request, env, () => deletePhoto(env, match[1]));

    return json({ error: 'not_found' }, 404);
  }

  return env.ASSETS.fetch(request);
}

// ---------- public pages ----------

async function renderHome(request, env, url) {
  const [asset, gallery] = await Promise.all([
    env.ASSETS.fetch(new Request(new URL('/', url))),
    readGallery(env),
  ]);
  if (!asset.ok) return asset;

  let html = (await asset.text()).replaceAll('__SITE__', siteOrigin(env, url));
  if (gallery.photos.length) {
    html = html
      .replace('class="no-gallery"', 'class="has-gallery"')
      .replace('<!--GALLERY-->', galleryMarkup(gallery.photos));
  }
  return new Response(request.method === 'HEAD' ? null : html, { headers: PAGE_HEADERS });
}

function galleryMarkup(photos) {
  return photos
    .map((photo, index) => {
      const alt = `עבודה מהמספרה של מרקו מרציאנו, תמונה ${index + 1}`;
      const loading = index < 4 ? '' : ' loading="lazy"';
      return (
        `<li><a class="g-item" href="/photos/${photo.id}/full">` +
        `<img src="/photos/${photo.id}/thumb" alt="${alt}" width="${photo.tw || 640}" height="${photo.th || 640}"${loading} decoding="async"></a></li>`
      );
    })
    .join('');
}

function robots(env, url) {
  const body = `User-agent: *\nDisallow: /admin/\nDisallow: /api/\n\nSitemap: ${siteOrigin(env, url)}/sitemap.xml\n`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

function sitemap(env, url) {
  const site = siteOrigin(env, url);
  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    `  <url><loc>${site}/</loc></url>\n` +
    `  <url><loc>${site}/accessibility</loc></url>\n` +
    '</urlset>\n';
  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
}

function siteOrigin(env, url) {
  return (env.SITE_URL || url.origin).replace(/\/+$/, '');
}

async function servePhoto(env, pathname) {
  const match = pathname.match(/^\/photos\/([^/]+)\/(full|thumb)$/);
  if (!match || !ID_PATTERN.test(match[1])) return new Response('Not found', { status: 404 });

  const { value, metadata } = await env.PHOTOS.getWithMetadata(photoKey(match[1], match[2]), { type: 'stream' });
  if (!value) return new Response('Not found', { status: 404 });

  // Photo IDs are never reused, so the files can be cached forever.
  return new Response(value, {
    headers: {
      'Content-Type': metadata?.type || 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ---------- auth ----------

async function googleLogin(request, env) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return redirect('/admin/?error=invalid');
  }

  // Double-submit check from Google's redirect flow. The cookie may be missing in
  // some browsers; the ID token itself is what proves identity.
  const csrfCookie = getCookie(request, 'g_csrf_token');
  if (csrfCookie && csrfCookie !== form.get('g_csrf_token')) return redirect('/admin/?error=invalid');

  const email = await verifyGoogleCredential(form.get('credential'), env);
  if (!email) return redirect('/admin/?error=invalid');
  if (!isAdmin(env, email)) return redirect('/admin/?error=not_allowed');

  return redirect('/admin/', { 'Set-Cookie': sessionCookie(await createSession(env, email)) });
}

async function withAdmin(request, env, handler) {
  const email = await readSession(env, getCookie(request, SESSION_COOKIE));
  if (!email) return json({ error: 'unauthorized' }, 401);
  return handler(email);
}

// ---------- gallery ----------

async function uploadPhoto(request, env) {
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > MAX_FULL_BYTES + MAX_THUMB_BYTES + 64 * 1024) return json({ error: 'too_large' }, 413);

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: 'bad_request' }, 400);
  }

  const full = form.get('full');
  const thumb = form.get('thumb');
  const size = {
    w: toDimension(form.get('w')),
    h: toDimension(form.get('h')),
    tw: toDimension(form.get('tw')),
    th: toDimension(form.get('th')),
  };
  if (!(full instanceof File) || !(thumb instanceof File) || Object.values(size).some((v) => !v)) {
    return json({ error: 'bad_request' }, 400);
  }
  if (full.size > MAX_FULL_BYTES || thumb.size > MAX_THUMB_BYTES) return json({ error: 'too_large' }, 413);

  const [fullBytes, thumbBytes] = await Promise.all([full.arrayBuffer(), thumb.arrayBuffer()]);
  const fullType = imageType(fullBytes);
  const thumbType = imageType(thumbBytes);
  if (!fullType || !thumbType) return json({ error: 'bad_type' }, 415);

  const { count } = await env.DB.prepare('SELECT COUNT(*) AS count FROM photos').first();
  if (count >= MAX_PHOTOS) return json({ error: 'too_many' }, 409);

  // Files first, then the gallery row, so the page never lists a photo without its files.
  const id = newId();
  await Promise.all([
    env.PHOTOS.put(photoKey(id, 'full'), fullBytes, { metadata: { type: fullType } }),
    env.PHOTOS.put(photoKey(id, 'thumb'), thumbBytes, { metadata: { type: thumbType } }),
  ]);

  const photo = { id, ...size, t: Date.now() };
  try {
    // New photos go on top: one less than the current smallest position.
    await env.DB.prepare(
      'INSERT INTO photos (id, pos, w, h, tw, th, t) VALUES (?1, (SELECT COALESCE(MIN(pos), 0) - 1 FROM photos), ?2, ?3, ?4, ?5, ?6)',
    )
      .bind(id, size.w, size.h, size.tw, size.th, photo.t)
      .run();
  } catch (error) {
    await deleteFiles(env, id);
    throw error;
  }
  return json({ photo }, 201);
}

async function reorderPhotos(request, env) {
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.ids)) return json({ error: 'bad_request' }, 400);

  // Photos listed first in the requested order; any photo the client didn't
  // mention (e.g. uploaded from another device meanwhile) keeps its place at the end.
  const current = (await readGallery(env)).photos.map((photo) => photo.id);
  const known = new Set(current);
  const listed = [...new Set(body.ids.filter((id) => known.has(id)))];
  const listedSet = new Set(listed);
  const order = [...listed, ...current.filter((id) => !listedSet.has(id))];

  // One statement: each photo's position becomes its index in the new order.
  await env.DB.prepare(
    'UPDATE photos SET pos = (SELECT CAST(key AS INTEGER) FROM json_each(?1) WHERE value = photos.id) ' +
      'WHERE id IN (SELECT value FROM json_each(?1))',
  )
    .bind(JSON.stringify(order))
    .run();
  return json({ photos: (await readGallery(env)).photos });
}

async function deletePhoto(env, id) {
  if (!ID_PATTERN.test(id)) return json({ error: 'bad_request' }, 400);
  await env.DB.prepare('DELETE FROM photos WHERE id = ?1').bind(id).run();
  await deleteFiles(env, id);
  return json({ photos: (await readGallery(env)).photos });
}

async function readGallery(env) {
  const { results } = await env.DB.prepare('SELECT id, w, h, tw, th, t FROM photos ORDER BY pos, t DESC').all();
  return { photos: results };
}

function deleteFiles(env, id) {
  return Promise.all([env.PHOTOS.delete(photoKey(id, 'full')), env.PHOTOS.delete(photoKey(id, 'thumb'))]);
}

function photoKey(id, size) {
  return `photos/${id}/${size}`;
}

function newId() {
  const random = crypto.getRandomValues(new Uint8Array(6));
  return Date.now().toString(36) + Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function toDimension(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number <= 10000 ? number : 0;
}

// Detects the real image type from magic bytes, so nothing but images is ever stored.
function imageType(buffer) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 12));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  const ascii = String.fromCharCode(...bytes);
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// ---------- helpers ----------

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

function redirect(location, headers = {}) {
  return new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store', ...headers } });
}
