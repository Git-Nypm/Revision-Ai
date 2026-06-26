/* =========================================================================
   Revision AI — Backend data store (dispatcher)
   -------------------------------------------------------------------------
   Picks a storage backend based on whether DATABASE_URL is set:
     - unset -> db-json.js   (atomically-written JSON file; fine for local
                               dev, breaks on hosts with an ephemeral
                               filesystem like Render's free tier)
     - set   -> db-postgres.js (real Postgres; the fix for the above)
   Every other file in this backend only ever calls Users.* below, so
   switching backends never requires touching auth.routes.js,
   profile.routes.js, or payment.routes.js. findByEmail/findById/
   findByReferralCode are async on BOTH backends (Postgres has no choice,
   so the JSON backend matches it) — every call site must await them.
   ========================================================================= */
const USE_POSTGRES = !!process.env.DATABASE_URL;
const backend = USE_POSTGRES ? require('./db-postgres') : require('./db-json');

/* Server decides Pro status — the whole point of moving this off the
   client. proExpiresAt is enforced here, not trusted from the request.
   Pure function on an already-fetched user object — identical regardless
   of which backend fetched it, so it lives here once instead of being
   duplicated in db-json.js and db-postgres.js. */
function isPro(user) {
  if (!user.plan || user.plan === 'Free') return false;
  if (user.proExpiresAt && new Date(user.proExpiresAt) < new Date()) return false;
  return true;
}

function toPublic(user) {
  /* sreState/syllabusProgress deliberately excluded — they can grow large
     (full revision history, hundreds of syllabus entries) and most calls
     that need the user object (login, requireAuth's background verify,
     every PATCH /me) don't need them. GET/PUT /api/progress fetch those
     two specifically. */
  const { passwordHash, sreState, syllabusProgress, ...rest } = user;
  return { ...rest, isPro: isPro(user) };
}

const Users = {
  findByEmail: backend.findByEmail,
  findById: backend.findById,
  findByReferralCode: backend.findByReferralCode,
  findByGoogleId: backend.findByGoogleId,
  create: backend.create,
  update: backend.update,
  isPro,
  toPublic
};

module.exports = { Users, USE_POSTGRES };
