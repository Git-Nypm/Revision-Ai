const express = require('express');
const bcrypt = require('bcryptjs');
const { OAuth2Client } = require('google-auth-library');
const { Users } = require('../db');
const { signToken } = require('../auth');

const router = express.Router();

function isValidEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const googleClient = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;
if (!GOOGLE_CLIENT_ID) {
  console.warn(
    '⚠ GOOGLE_CLIENT_ID not set — /api/auth/google will return 503. Get one free at ' +
    'https://console.cloud.google.com/apis/credentials (OAuth client ID -> Web application) ' +
    'and put it in .env. The same ID is also needed by the frontend (see auth.html) — it is ' +
    'NOT a secret, it is meant to be public, unlike every other key in this .env.'
  );
}

/* Public — the frontend's Sign-in-with-Google button needs the client ID
   before a visitor has signed up, and the ID is meant to be public (it
   identifies which app is requesting sign-in; it's not a credential). */
router.get('/google/config', (req, res) => {
  res.json({ clientId: GOOGLE_CLIENT_ID || null });
});

router.post('/signup', async (req, res) => {
  const { email, password, name, referredByCode } = req.body || {};

  if (!email || !isValidEmail(email)) {
    return res.status(400).json({ error: 'INVALID_EMAIL', message: 'Enter a valid email' });
  }
  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'WEAK_PASSWORD', message: 'Password must be at least 6 characters' });
  }
  if (await Users.findByEmail(email)) {
    return res.status(409).json({ error: 'EMAIL_TAKEN', message: 'An account with this email already exists' });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  let user;
  try {
    user = await Users.create({ email, passwordHash, name: (name || '').trim() });
  } catch (e) {
    if (e.message === 'EMAIL_TAKEN') {
      return res.status(409).json({ error: 'EMAIL_TAKEN', message: 'An account with this email already exists' });
    }
    throw e;
  }
  if (referredByCode) {
    await Users.update(user.id, { referredByCode });
  }

  const token = signToken(user);
  res.status(201).json({ token, user: Users.toPublic(user) });
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'MISSING_FIELDS', message: 'Email and password are required' });
  }

  const user = await Users.findByEmail(email);
  /* Same generic error whether the email doesn't exist or the password is
     wrong — don't leak which one to a client probing for valid emails. */
  const genericError = () => res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Incorrect email or password' });

  if (!user) return genericError();
  /* Google-only accounts have no passwordHash (see /google below) —
     bcrypt.compare would throw on a null hash, not just return false. Same
     generic error either way: doesn't leak whether an account exists or
     which sign-in method it uses. */
  if (!user.passwordHash) return genericError();
  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) return genericError();

  const token = signToken(user);
  res.json({ token, user: Users.toPublic(user) });
});

/* The frontend's Google Identity Services widget (loaded in auth.html)
   hands back a signed JWT ("credential") after the user picks a Google
   account — NOT a password, and not something this server issued. This
   route is the actual trust boundary: google-auth-library cryptographically
   verifies that JWT against Google's public signing keys (fetched and
   cached internally by the library) and confirms it was issued for OUR
   client ID specifically — a token meant for a different app can't be
   replayed here. Nothing about "this user owns this Google account" is
   trusted from the request body itself, only from a signature only
   Google could have produced. */
router.post('/google', async (req, res) => {
  if (!googleClient) {
    return res.status(503).json({ error: 'GOOGLE_AUTH_NOT_CONFIGURED', message: 'Google sign-in is not configured on this server yet' });
  }
  const { credential, referredByCode } = req.body || {};
  if (!credential) {
    return res.status(400).json({ error: 'MISSING_CREDENTIAL', message: 'Missing Google credential' });
  }

  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: GOOGLE_CLIENT_ID });
    payload = ticket.getPayload();
  } catch (e) {
    return res.status(401).json({ error: 'INVALID_GOOGLE_TOKEN', message: 'Could not verify Google sign-in — try again' });
  }

  if (!payload || !payload.email_verified) {
    return res.status(401).json({ error: 'EMAIL_NOT_VERIFIED', message: 'Your Google account email isn\'t verified' });
  }

  const googleId = payload.sub; // Google's stable, permanent id for this account — never reused, unlike email
  const email = payload.email.toLowerCase().trim();
  const name = payload.name || '';

  let user = await Users.findByGoogleId(googleId);
  let isNewUser = false;

  if (!user) {
    /* Not seen this Google account before. If an account with the SAME
       email already exists (e.g. they originally signed up with a
       password), link this Google identity to that EXISTING account
       instead of creating a second, disconnected one for the same
       person — their plan/progress/referrals all stay intact. */
    const existingByEmail = await Users.findByEmail(email);
    if (existingByEmail) {
      user = await Users.update(existingByEmail.id, { googleId });
    } else {
      try {
        user = await Users.create({ email, name, authProvider: 'google', googleId });
        isNewUser = true;
      } catch (e) {
        if (e.message === 'EMAIL_TAKEN') {
          // Lost a race with a concurrent signup for the same email — fetch what won.
          user = await Users.findByEmail(email);
        } else {
          throw e;
        }
      }
      if (isNewUser && referredByCode) {
        user = await Users.update(user.id, { referredByCode });
      }
    }
  }

  const token = signToken(user);
  res.status(isNewUser ? 201 : 200).json({ token, user: Users.toPublic(user) });
});

module.exports = router;
