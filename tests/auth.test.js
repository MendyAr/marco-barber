import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createSession, getCookie, readSession, verifyGoogleCredential } from '../src/auth.js';

const env = {
  ADMIN_EMAILS: 'Marco@Gmail.com, backup@gmail.com',
  SESSION_SECRET: 'test-secret-that-is-definitely-longer-than-32-chars',
  GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com',
};

test('session round trip for an allowlisted email', async () => {
  const token = await createSession(env, 'marco@gmail.com');
  assert.equal(await readSession(env, token), 'marco@gmail.com');
});

test('tampered, expired and de-listed sessions are rejected', async () => {
  const token = await createSession(env, 'marco@gmail.com');
  const [payload, signature] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ e: 'evil@gmail.com', x: 9999999999 })).toString('base64url');

  assert.equal(await readSession(env, `${forged}.${signature}`), null);
  assert.equal(await readSession(env, `${payload}.${signature.slice(0, -2)}xx`), null);
  assert.equal(await readSession(env, `${token}.extra`), null);
  assert.equal(await readSession(env, 'garbage'), null);
  assert.equal(await readSession(env, null), null);

  const longAgo = Date.now() - 401 * 24 * 60 * 60 * 1000;
  assert.equal(await readSession(env, await createSession(env, 'marco@gmail.com', longAgo)), null);

  assert.equal(await readSession({ ...env, ADMIN_EMAILS: 'backup@gmail.com' }, token), null);
  assert.equal(await readSession({ ...env, SESSION_SECRET: 'another-secret-that-is-also-longer-than-32' }, token), null);
});

test('a short SESSION_SECRET is refused', async () => {
  await assert.rejects(createSession({ ...env, SESSION_SECRET: 'short' }, 'marco@gmail.com'));
});

test('getCookie reads a single cookie', () => {
  const request = new Request('https://x.test', { headers: { Cookie: 'a=1; __Host-session=abc.def; b=2' } });
  assert.equal(getCookie(request, '__Host-session'), 'abc.def');
  assert.equal(getCookie(request, 'missing'), null);
});

test('Google ID token verification', async (t) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }] });
  const other = await generateKeyPair('RS256');

  const sign = (claims = {}, options = {}) =>
    new SignJWT({ email: 'Marco@Gmail.com', email_verified: true, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(options.issuer ?? 'https://accounts.google.com')
      .setAudience(options.audience ?? env.GOOGLE_CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime(options.exp ?? '1h')
      .sign(options.key ?? privateKey);

  await t.test('valid token returns the lowercased email', async () => {
    assert.equal(await verifyGoogleCredential(await sign(), env, jwks), 'marco@gmail.com');
  });
  await t.test('wrong audience', async () => {
    assert.equal(await verifyGoogleCredential(await sign({}, { audience: 'someone-else' }), env, jwks), null);
  });
  await t.test('wrong issuer', async () => {
    assert.equal(await verifyGoogleCredential(await sign({}, { issuer: 'https://evil.test' }), env, jwks), null);
  });
  await t.test('unverified email', async () => {
    assert.equal(await verifyGoogleCredential(await sign({ email_verified: false }), env, jwks), null);
  });
  await t.test('signed by another key', async () => {
    assert.equal(await verifyGoogleCredential(await sign({}, { key: other.privateKey }), env, jwks), null);
  });
  await t.test('expired', async () => {
    const exp = Math.floor(Date.now() / 1000) - 60;
    assert.equal(await verifyGoogleCredential(await sign({}, { exp }), env, jwks), null);
  });
  await t.test('missing client id or credential', async () => {
    assert.equal(await verifyGoogleCredential(await sign(), { ...env, GOOGLE_CLIENT_ID: '' }, jwks), null);
    assert.equal(await verifyGoogleCredential(undefined, env, jwks), null);
  });
});
