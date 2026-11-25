import { createRemoteJWKSet, jwtVerify } from 'jose';

const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export const SESSION_COOKIE = '__Host-session';
const DAY = 24 * 60 * 60; // seconds
// Browsers cap cookies at 400 days; each visit to the photo manager restarts the count.
export const SESSION_MAX_AGE = 400 * DAY;
// Google deletes sign-in clients unused for 6 months, so the photo manager asks for a
// fresh Google sign-in once this much time has passed since the last one.
export const GOOGLE_RESIGN_AFTER = 90 * DAY;
const LEGACY_MAX_AGE = 180 * DAY; // tokens issued before "g" existed

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function adminEmails(env) {
  return String(env.ADMIN_EMAILS || '')
    .toLowerCase()
    .split(/[\s,;]+/)
    .filter(Boolean);
}

export function isAdmin(env, email) {
  return typeof email === 'string' && adminEmails(env).includes(email.toLowerCase());
}

// Verifies a Google Sign-In ID token. Returns the verified (lowercased) email, or null.
export async function verifyGoogleCredential(credential, env, jwks = GOOGLE_JWKS) {
  if (!env.GOOGLE_CLIENT_ID || typeof credential !== 'string' || !credential) return null;
  try {
    const { payload } = await jwtVerify(credential, jwks, {
      issuer: GOOGLE_ISSUERS,
      audience: env.GOOGLE_CLIENT_ID,
    });
    const verified = payload.email_verified === true || payload.email_verified === 'true';
    if (!verified || typeof payload.email !== 'string') return null;
    return payload.email.toLowerCase();
  } catch {
    return null;
  }
}

// Session token: base64url(JSON {e: email, x: expiry, g: last Google sign-in}) + "." +
// base64url(HMAC-SHA256). Times are in seconds. Renewals keep the original "g".
export async function createSession(env, email, now = Date.now(), signedInAt = now) {
  const body = { e: email.toLowerCase(), x: Math.floor(now / 1000) + SESSION_MAX_AGE, g: Math.floor(signedInAt / 1000) };
  const payload = toBase64Url(encoder.encode(JSON.stringify(body)));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(env), encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

// Returns the admin email for a valid, unexpired session that is still on the allowlist.
export async function readSession(env, token, now = Date.now()) {
  return (await readSessionInfo(env, token, now))?.email ?? null;
}

// Same checks as readSession; returns { email, signedInAt (ms) } or null.
export async function readSessionInfo(env, token, now = Date.now()) {
  if (typeof token !== 'string') return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  try {
    const valid = await crypto.subtle.verify(
      'HMAC',
      await hmacKey(env),
      fromBase64Url(signature),
      encoder.encode(payload),
    );
    if (!valid) return null;
    const body = JSON.parse(decoder.decode(fromBase64Url(payload)));
    if (typeof body.x !== 'number' || body.x * 1000 <= now) return null;
    if (!isAdmin(env, body.e)) return null;
    const signedIn = typeof body.g === 'number' ? body.g : body.x - LEGACY_MAX_AGE;
    return { email: body.e, signedInAt: signedIn * 1000 };
  } catch {
    return null;
  }
}

export function sessionCookie(token) {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_MAX_AGE}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearedSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

async function hmacKey(env) {
  const secret = env.SESSION_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('SESSION_SECRET must be set to a random string of at least 32 characters');
  }
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

function toBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text) {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
