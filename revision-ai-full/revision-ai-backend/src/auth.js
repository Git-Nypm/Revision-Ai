/* =========================================================================
   Revision AI — Auth helpers
   -------------------------------------------------------------------------
   Real password hashing (bcrypt, 10 rounds) and real signed, expiring
   tokens (JWT, HS256). This is what was missing entirely before: the old
   "session" was a plaintext "1" in localStorage that anyone could set by
   hand. Here, the server is the only thing that can mint a valid token,
   and every protected route verifies the signature + expiry before
   trusting anything in it.
   ========================================================================= */
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error(
    'JWT_SECRET is not set. Generate one (e.g. `openssl rand -hex 32`) and put it in .env — ' +
    'refusing to start with no secret rather than silently signing tokens with a guessable default.'
  );
}
const TOKEN_TTL = '7d';

function signToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, JWT_SECRET, { expiresIn: TOKEN_TTL });
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET); // throws on bad signature / expiry
}

/** Express middleware: require a valid Bearer token, attach req.userId. */
function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'NO_TOKEN', message: 'Missing Authorization header' });
  try {
    const payload = verifyToken(token);
    req.userId = payload.sub;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'INVALID_TOKEN', message: 'Token invalid or expired — please log in again' });
  }
}

module.exports = { signToken, verifyToken, requireAuth, TOKEN_TTL };
