/* =========================================================================
   JSON-file backend (default — no DATABASE_URL set)
   -------------------------------------------------------------------------
   Deliberately the simplest thing that is still REAL: an atomically-written
   JSON file behind a tiny repository API. Good for local dev and small
   single-instance deployments; for anything that needs to survive a
   redeploy on a host with an ephemeral filesystem (e.g. Render's free
   tier), set DATABASE_URL and db.js will use db-postgres.js instead — see
   that file for the schema. Every function here returns a Promise even
   though the underlying file I/O is synchronous, so callers don't need to
   care which backend is active.
   ========================================================================= */
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.DB_FILE
  ? path.resolve(process.env.DB_FILE)
  : path.join(__dirname, '..', 'data', 'db.json');

function ensureDb() {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify({ users: [], nextId: 1 }, null, 2));
  }
}

function readDb() {
  ensureDb();
  const raw = fs.readFileSync(DB_PATH, 'utf8');
  try { return JSON.parse(raw); } catch (e) { return { users: [], nextId: 1 }; }
}

/* Atomic-ish write: write to temp file then rename, so a crash mid-write
   never leaves db.json half-written/corrupted. */
function writeDb(data) {
  ensureDb();
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, DB_PATH);
}

/* Single in-process write queue. A real DB gives you this for free via
   transactions; for a flat file we serialize writes ourselves so two
   near-simultaneous signups can't race and stomp each other's record. */
let writeChain = Promise.resolve();
function withLock(fn) {
  const result = writeChain.then(fn);
  writeChain = result.catch(() => {});
  return result;
}

async function findByEmail(email) {
  const db = readDb();
  return db.users.find(u => u.email === email.toLowerCase().trim()) || null;
}

async function findById(id) {
  const db = readDb();
  return db.users.find(u => u.id === id) || null;
}

async function findByReferralCode(code) {
  const db = readDb();
  return db.users.find(u => u.referralCode === code) || null;
}

async function findByGoogleId(googleId) {
  const db = readDb();
  return db.users.find(u => u.googleId === googleId) || null;
}

function create({ email, passwordHash, name, authProvider, googleId }) {
  return withLock(() => {
    const db = readDb();
    const normalized = email.toLowerCase().trim();
    if (db.users.some(u => u.email === normalized)) {
      throw new Error('EMAIL_TAKEN');
    }
    const user = {
      id: db.nextId++,
      email: normalized,
      passwordHash: passwordHash || null,
      authProvider: authProvider || 'local',
      googleId: googleId || null,
      name: name || '',
      exam: 'NEET',
      examYear: new Date().getFullYear() + 1,
      examDate: null,
      dailyHours: 6,
      weeklyOffDay: 'Sunday',
      board: 'CBSE',
      klass: '12',
      onboarded: false,
      plan: 'Free',
      proExpiresAt: null,
      referralCode: null,
      referredByCode: null,
      paidReferrals: 0,
      referralRewardsClaimed: [],
      createdAt: new Date().toISOString()
    };
    db.users.push(user);
    writeDb(db);
    return user;
  });
}

/* Partial update — only fields present in `patch` are touched. This is
   the server-authoritative twin of the old client-side PROFILE.set(). */
function update(id, patch) {
  return withLock(() => {
    const db = readDb();
    const idx = db.users.findIndex(u => u.id === id);
    if (idx === -1) throw new Error('NOT_FOUND');
    db.users[idx] = { ...db.users[idx], ...patch };
    writeDb(db);
    return db.users[idx];
  });
}

module.exports = { findByEmail, findById, findByReferralCode, findByGoogleId, create, update };
