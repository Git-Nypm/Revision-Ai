const express = require('express');
const { Users } = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

/* Until now, spaced-repetition history (engine.js) and syllabus coverage
   (syllabus.js) lived ONLY in localStorage — log in on a new device or
   clear browser data and every topic you'd marked covered, every revision
   you'd done, was gone. These two fields piggyback on the same `users`
   record (see db.js / db-postgres.js's sre_state, syllabus_progress
   columns) rather than introducing a separate table, since there's
   exactly one blob of each per user and they're always read/written
   together with identity. Deliberately excluded from the normal
   GET/PATCH /api/profile/me payload (see db.js toPublic) so routine
   profile checks don't drag a growing JSON blob along every time. */

router.get('/', async (req, res) => {
  const user = await Users.findById(req.userId);
  if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({
    sreState: user.sreState || null,
    syllabusProgress: user.syllabusProgress || null
  });
});

/* Accepts either or both blobs in one call. No validation of the blob's
   internal shape — engine.js/syllabus.js own that shape entirely; the
   server just stores and returns whatever they last sent, the same way
   localStorage did. A malformed blob can only break the sending user's
   own next read, never anyone else's (no cross-user effect is possible:
   requireAuth scopes every read/write to req.userId). */
router.put('/', async (req, res) => {
  const patch = {};
  if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'sreState')) {
    patch.sreState = req.body.sreState;
  }
  if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'syllabusProgress')) {
    patch.syllabusProgress = req.body.syllabusProgress;
  }
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'NO_FIELDS', message: 'Provide sreState and/or syllabusProgress' });
  }
  const updated = await Users.update(req.userId, patch);
  res.json({
    sreState: updated.sreState || null,
    syllabusProgress: updated.syllabusProgress || null
  });
});

module.exports = router;
