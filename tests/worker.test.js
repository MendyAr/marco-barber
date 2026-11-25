import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSession, readSession, readSessionInfo } from '../src/auth.js';
import worker from '../src/worker.js';

const env = {
  ADMIN_EMAILS: 'marco@gmail.com',
  SESSION_SECRET: 'test-secret-that-is-definitely-longer-than-32-chars',
  GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com',
};
const DAY = 24 * 3600 * 1000;

function me(cookie) {
  const headers = cookie ? { Cookie: cookie } : {};
  return worker.fetch(new Request('https://example.com/api/me', { headers }), env);
}

const renewed = (res) => (res.headers.get('Set-Cookie') || '').match(/^__Host-session=([^;]+);/)?.[1];

test('/api/me renews a valid session cookie for 400 days', async () => {
  const old = await createSession(env, 'marco@gmail.com', Date.now() - 30 * DAY);
  const res = await me(`__Host-session=${old}`);
  assert.deepEqual(await res.json(), { email: 'marco@gmail.com', resign: false });

  const fresh = renewed(res);
  assert.ok(fresh && fresh !== old, 'a new session token is issued');
  assert.match(res.headers.get('Set-Cookie'), /Max-Age=34560000; HttpOnly; Secure; SameSite=Strict/);
  // The renewed token is valid ~400 days from now, past the old one's expiry.
  const in390Days = Date.now() + 390 * DAY;
  assert.equal(await readSession(env, fresh, in390Days), 'marco@gmail.com');
  assert.equal(await readSession(env, old, in390Days), null);
});

test('a fresh Google sign-in is requested 3 months after the last one, and renewals keep that date', async () => {
  const signedIn = Date.now() - 100 * DAY;
  // Renewed yesterday, but the last Google sign-in was 100 days ago.
  const token = await createSession(env, 'marco@gmail.com', Date.now() - DAY, signedIn);
  const res = await me(`__Host-session=${token}`);
  assert.deepEqual(await res.json(), { email: 'marco@gmail.com', resign: true });
  const info = await readSessionInfo(env, renewed(res));
  assert.equal(Math.floor(info.signedInAt / 1000), Math.floor(signedIn / 1000));

  const recent = await createSession(env, 'marco@gmail.com', Date.now(), Date.now() - 80 * DAY);
  assert.equal((await (await me(`__Host-session=${recent}`)).json()).resign, false);
});

test('sessions issued before the sign-in date existed still work', async () => {
  const payload = Buffer.from(JSON.stringify({ e: 'marco@gmail.com', x: Math.floor(Date.now() / 1000) + 170 * 86400 })).toString('base64url');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))).toString('base64url');
  const res = await me(`__Host-session=${payload}.${signature}`);
  // Issued 10 days ago with the old 180-day lifetime: no re-sign yet.
  assert.deepEqual(await res.json(), { email: 'marco@gmail.com', resign: false });
});

test('/api/me sets no cookie when signed out', async () => {
  const res = await me();
  assert.deepEqual(await res.json(), { email: null });
  assert.equal(res.headers.get('Set-Cookie'), null);
});
