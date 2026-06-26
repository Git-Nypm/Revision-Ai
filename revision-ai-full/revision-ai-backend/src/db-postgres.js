/* =========================================================================
   Postgres backend — activates when DATABASE_URL is set
   -------------------------------------------------------------------------
   This is the fix for "Render's free tier has an ephemeral filesystem, so
   the JSON-file DB gets wiped on every redeploy." Render (and most hosts)
   offer a free/cheap managed Postgres instance — point DATABASE_URL at it
   and this file takes over from db-json.js with zero changes anywhere
   else, because db.js only ever calls the five functions exported below.

   Schema is created automatically on first connection (CREATE TABLE IF NOT
   EXISTS) — no separate migration step needed for a project this size.
   ========================================================================= */
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  /* Most managed Postgres providers (Render, Railway, Supabase, Neon, RDS)
     require SSL and present a cert your Node version may not have in its
     default trust store for the connection's exact chain — rejectUnauthorized
     false is the standard pragmatic setting for this; the connection itself
     is still encrypted, this only skips CA verification. */
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
});

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT,
        auth_provider TEXT NOT NULL DEFAULT 'local',
        google_id TEXT UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        exam TEXT NOT NULL DEFAULT 'NEET',
        exam_year INTEGER,
        exam_date DATE,
        daily_hours INTEGER NOT NULL DEFAULT 6,
        weekly_off_day TEXT NOT NULL DEFAULT 'Sunday',
        board TEXT NOT NULL DEFAULT 'CBSE',
        klass TEXT NOT NULL DEFAULT '12',
        onboarded BOOLEAN NOT NULL DEFAULT FALSE,
        plan TEXT NOT NULL DEFAULT 'Free',
        pro_expires_at DATE,
        referral_code TEXT UNIQUE,
        referred_by_code TEXT,
        paid_referrals INTEGER NOT NULL DEFAULT 0,
        referral_rewards_claimed JSONB NOT NULL DEFAULT '[]'::jsonb,
        sre_state JSONB,
        syllabus_progress JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      -- Forward-compatible for tables created before sre_state/
      -- syllabus_progress existed — CREATE TABLE IF NOT EXISTS above is a
      -- no-op on an already-existing table, so new columns need their own
      -- statement or they'd silently never appear on a table from an
      -- earlier deploy.
      -- Forward-compatible for tables created before sre_state/
      -- syllabus_progress/auth_provider/google_id existed — CREATE TABLE
      -- IF NOT EXISTS above is a no-op on an already-existing table, so
      -- new columns (and constraint changes) need their own statement or
      -- they'd silently never apply to a table from an earlier deploy.
      ALTER TABLE users ADD COLUMN IF NOT EXISTS sre_state JSONB;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS syllabus_progress JSONB;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'local';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id TEXT UNIQUE;
      ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
    `);
  }
  return schemaReady;
}

/* snake_case (Postgres convention) <-> camelCase (every other file's
   convention) so the rest of the app never has to know which backend is
   active — db-json.js's plain objects use the same camelCase shape. */
function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    authProvider: row.auth_provider,
    googleId: row.google_id,
    name: row.name,
    exam: row.exam,
    examYear: row.exam_year,
    examDate: row.exam_date ? toDateString(row.exam_date) : null,
    dailyHours: row.daily_hours,
    weeklyOffDay: row.weekly_off_day,
    board: row.board,
    klass: row.klass,
    onboarded: row.onboarded,
    plan: row.plan,
    proExpiresAt: row.pro_expires_at ? toDateString(row.pro_expires_at) : null,
    referralCode: row.referral_code,
    referredByCode: row.referred_by_code,
    paidReferrals: row.paid_referrals,
    referralRewardsClaimed: parseJsonbArray(row.referral_rewards_claimed),
    sreState: parseJsonbValue(row.sre_state),
    syllabusProgress: parseJsonbValue(row.syllabus_progress),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };
}
function parseJsonbArray(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try { const parsed = JSON.parse(v); return Array.isArray(parsed) ? parsed : []; } catch (e) { return []; }
  }
  return [];
}
/* Like parseJsonbArray but for the two free-form blobs (sreState,
   syllabusProgress) — these are objects, not arrays, and may legitimately
   be null (no progress synced yet). */
function parseJsonbValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') return v;
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch (e) { return null; }
  }
  return null;
}
function toDateString(d) {
  return d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
}

/* Only these camelCase keys are ever written, each mapped to its real
   column — patch objects are never interpolated into SQL directly, so
   there's no path from a request body to arbitrary column names. */
const COLUMN_MAP = {
  name: 'name', exam: 'exam', examYear: 'exam_year', examDate: 'exam_date',
  dailyHours: 'daily_hours', weeklyOffDay: 'weekly_off_day', board: 'board', klass: 'klass',
  onboarded: 'onboarded', plan: 'plan', proExpiresAt: 'pro_expires_at',
  referralCode: 'referral_code', referredByCode: 'referred_by_code',
  paidReferrals: 'paid_referrals', referralRewardsClaimed: 'referral_rewards_claimed',
  sreState: 'sre_state', syllabusProgress: 'syllabus_progress',
  googleId: 'google_id'
};

/* JSONB columns need the value handed to node-postgres as a JSON STRING,
   not a raw JS array/object/value — passing it directly gets bound as a
   different parameter type and silently mangles it (caught this for real
   with referralRewardsClaimed earlier: an array came back as a bare
   number). Every jsonb column goes through this set. */
const JSONB_COLUMNS = new Set(['referralRewardsClaimed', 'sreState', 'syllabusProgress']);

async function findByEmail(email) {
  await ensureSchema();
  const r = await pool.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase().trim()]);
  return rowToUser(r.rows[0]);
}

async function findById(id) {
  await ensureSchema();
  const r = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
  return rowToUser(r.rows[0]);
}

async function findByReferralCode(code) {
  await ensureSchema();
  const r = await pool.query('SELECT * FROM users WHERE referral_code = $1', [code]);
  return rowToUser(r.rows[0]);
}

async function findByGoogleId(googleId) {
  await ensureSchema();
  const r = await pool.query('SELECT * FROM users WHERE google_id = $1', [googleId]);
  return rowToUser(r.rows[0]);
}

async function create({ email, passwordHash, name, authProvider, googleId }) {
  await ensureSchema();
  try {
    const r = await pool.query(
      `INSERT INTO users (email, password_hash, auth_provider, google_id, name, exam_year)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [email.toLowerCase().trim(), passwordHash || null, authProvider || 'local', googleId || null, name || '', new Date().getFullYear() + 1]
    );
    return rowToUser(r.rows[0]);
  } catch (e) {
    /* Postgres unique_violation — translate to the same error message
       db-json.js throws, so callers (auth.routes.js) don't need to know
       which backend rejected the duplicate email. */
    if (e.code === '23505') throw new Error('EMAIL_TAKEN');
    throw e;
  }
}

/* Partial update — only fields present in `patch` are touched, built as a
   parameterized query (never string-interpolated values) over the fixed
   COLUMN_MAP above. */
async function update(id, patch) {
  await ensureSchema();
  const keys = Object.keys(patch).filter(k => COLUMN_MAP[k]);
  if (keys.length === 0) return findById(id);

  const setClauses = keys.map((k, i) => `${COLUMN_MAP[k]} = $${i + 2}`);
  const values = keys.map(k =>
    JSONB_COLUMNS.has(k) ? JSON.stringify(patch[k]) : patch[k]
  );
  const r = await pool.query(
    `UPDATE users SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
    [id, ...values]
  );
  if (r.rows.length === 0) throw new Error('NOT_FOUND');
  return rowToUser(r.rows[0]);
}

module.exports = { findByEmail, findById, findByReferralCode, findByGoogleId, create, update, pool };
