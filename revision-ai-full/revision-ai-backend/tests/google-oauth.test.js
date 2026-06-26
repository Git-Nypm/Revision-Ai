/* =========================================================================
   Google OAuth test suite — separate from tests/api.test.js
   -------------------------------------------------------------------------
   The main suite spawns server.js as a CHILD PROCESS (real HTTP, closest
   to production). That's the wrong shape for this suite specifically:
   testing Google sign-in for real would mean hitting Google's actual
   servers with a real browser-obtained credential, which isn't possible
   in CI or this sandbox. Instead, this file requires server.js directly
   in the SAME process and monkey-patches ONLY
   OAuth2Client.prototype.verifyIdToken — the one call that talks to
   Google. Every other line of route logic (account linking, creation,
   token issuance, referral attribution) is the real, unmocked code path.
   Run with: npm run test:google
   ========================================================================= */
const { OAuth2Client } = require('google-auth-library');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.error(`  ✗ ${label}`); }
}

let mockPayload = null;
OAuth2Client.prototype.verifyIdToken = async function () {
  if (mockPayload === 'THROW') throw new Error('mock invalid token');
  return { getPayload: () => mockPayload };
};

process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'test-client-id.apps.googleusercontent.com';
process.env.JWT_SECRET = process.env.JWT_SECRET || require('crypto').randomBytes(32).toString('hex');
process.env.PORT = process.env.PORT || '4070';
process.env.DB_FILE = require('path').join(__dirname, '..', 'data', 'db.google-test.json');

const fs = require('fs');
if (fs.existsSync(process.env.DB_FILE)) fs.unlinkSync(process.env.DB_FILE);

require('../src/server.js');

const BASE = `http://localhost:${process.env.PORT}`;
async function req(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch (e) {}
  return { status: res.status, body: json };
}

async function main() {
  await new Promise(r => setTimeout(r, 500)); // let the server bind

  let r = await req('GET', '/api/auth/google/config');
  assert(r.body.clientId === process.env.GOOGLE_CLIENT_ID, 'GET /google/config returns the configured client id');

  const email = 'googleuser+' + Date.now() + '@gmail.com';
  mockPayload = { sub: 'google-sub-111', email, email_verified: true, name: 'Google User' };
  r = await req('POST', '/api/auth/google', { credential: 'fake-jwt-1' });
  assert(r.status === 201, 'new Google account created (201)');
  assert(r.body.user.plan === 'Free' && !!r.body.token, 'new account starts Free, gets a real token');

  r = await req('POST', '/api/auth/google', { credential: 'fake-jwt-1-again' });
  assert(r.status === 200, 'repeat sign-in with the same Google account returns 200, not 201 (no duplicate)');
  assert(r.body.user.email === email, 'same account returned on repeat sign-in');

  mockPayload = { sub: 'google-sub-222', email: 'unverified@gmail.com', email_verified: false, name: 'X' };
  r = await req('POST', '/api/auth/google', { credential: 'fake-jwt-2' });
  assert(r.status === 401 && r.body.error === 'EMAIL_NOT_VERIFIED', 'unverified Google email rejected');

  r = await req('POST', '/api/auth/google', {});
  assert(r.status === 400 && r.body.error === 'MISSING_CREDENTIAL', 'missing credential rejected');

  mockPayload = 'THROW';
  r = await req('POST', '/api/auth/google', { credential: 'garbage' });
  assert(r.status === 401 && r.body.error === 'INVALID_GOOGLE_TOKEN', 'a token that fails verification is rejected cleanly, not a crash');

  const localEmail = 'localfirst+' + Date.now() + '@example.com';
  r = await req('POST', '/api/auth/signup', { email: localEmail, password: 'secret123', name: 'Local First' });
  const localToken = r.body.token;
  await req('PATCH', '/api/profile/me', { exam: 'JEE', dailyHours: 9 }, localToken);
  mockPayload = { sub: 'google-sub-333', email: localEmail, email_verified: true, name: 'Local First' };
  r = await req('POST', '/api/auth/google', { credential: 'fake-jwt-3' });
  assert(r.status === 200, 'Google sign-in on an existing password account LINKS (200, not 201)');
  assert(r.body.user.exam === 'JEE' && r.body.user.dailyHours === 9, 'existing account data preserved after linking, not wiped');

  r = await req('POST', '/api/auth/login', { email, password: 'anything' });
  assert(r.status === 401 && r.body.error === 'INVALID_CREDENTIALS', 'password login on a Google-only account fails safely (no crash on null password hash)');

  console.log(`\n${passed} passed, ${failed} failed`);
  if (fs.existsSync(process.env.DB_FILE)) fs.unlinkSync(process.env.DB_FILE);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
