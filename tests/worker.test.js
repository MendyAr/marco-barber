import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSession, readSession } from '../src/auth.js';
import worker from '../src/worker.js';

const env = {
  ADMIN_EMAILS: 'marco@gmail.com',
  SESSION_SECRET: 'test-secret-that-is-definitely-longer-than-32-chars',
  GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com',
};

function me(cookie) {
  const headers = cookie ? { Cookie: cookie } : {};
  return worker.fetch(new Request('https://example.com/api/me', { headers }), env);
}

test('/api/me renews a valid session cookie', async () => {
  const monthAgo = Date.now() - 30 * 24 * 3600 * 1000;
  const old = await createSession(env, 'marco@gmail.com', monthAgo);
  const res = await me(`__Host-session=${old}`);
  assert.deepEqual(await res.json(), { email: 'marco@gmail.com' });

  const setCookie = res.headers.get('Set-Cookie') || '';
  const fresh = setCookie.match(/^__Host-session=([^;]+);/)?.[1];
  assert.ok(fresh && fresh !== old, 'a new session token is issued');
  assert.match(setCookie, /Max-Age=15552000; HttpOnly; Secure; SameSite=Strict/);
  // The renewed token is valid ~180 days from now, past the old one's expiry.
  const almostSixMonths = Date.now() + 170 * 24 * 3600 * 1000;
  assert.equal(await readSession(env, fresh, almostSixMonths), 'marco@gmail.com');
  assert.equal(await readSession(env, old, almostSixMonths), null);
});

test('/api/me sets no cookie when signed out', async () => {
  const res = await me();
  assert.deepEqual(await res.json(), { email: null });
  assert.equal(res.headers.get('Set-Cookie'), null);
});
