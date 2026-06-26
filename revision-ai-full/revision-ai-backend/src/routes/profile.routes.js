const express = require('express');
const { Users } = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

const PATCHABLE_FIELDS = [
  'name', 'exam', 'examYear', 'examDate', 'dailyHours',
  'weeklyOffDay', 'board', 'klass', 'onboarded'
];

router.get('/me', async (req, res) => {
  const user = await Users.findById(req.userId);
  if (!user) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({ user: Users.toPublic(user) });
});

/* Only the explicit allow-list above is writable here. Notably absent:
   plan, proExpiresAt, paidReferrals, referralRewardsClaimed — those are
   server-decided (payment webhook / referral logic below), never trusted
   from the client. This is the actual fix for "anyone can self-grant Pro
   by editing localStorage": there's no longer a client-writable place to
   put that fact. */
router.patch('/me', async (req, res) => {
  const patch = {};
  for (const k of PATCHABLE_FIELDS) {
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, k)) patch[k] = req.body[k];
  }
  const updated = await Users.update(req.userId, patch);
  res.json({ user: Users.toPublic(updated) });
});

/* ---------------- referral program (server-authoritative) ----------------
   Same reward table as the old client-only version, but credited here,
   server-side, so a friend's signup can actually reach back and reward
   the referrer — the one thing the old client-only version explicitly
   could NOT do (different browser/account). */
const REFERRAL_MILESTONES = [
  { count: 3, months: 1, label: '1 month Pro' },
  { count: 10, months: 6, label: '6 months Pro' }
];

function extendPro(user, months) {
  const base = user.proExpiresAt && new Date(user.proExpiresAt) > new Date()
    ? new Date(user.proExpiresAt)
    : new Date();
  base.setMonth(base.getMonth() + months);
  return base.toISOString().slice(0, 10);
}

router.get('/me/referral', async (req, res) => {
  let user = await Users.findById(req.userId);
  if (!user.referralCode) {
    const base = (user.name || 'STUDENT').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4) || 'RAI';
    const code = base + Math.floor(1000 + Math.random() * 9000);
    user = await Users.update(user.id, { referralCode: code });
  }
  const claimed = user.referralRewardsClaimed || [];
  const next = REFERRAL_MILESTONES.find(m => !claimed.includes(m.count)) || null;
  res.json({
    referralCode: user.referralCode,
    count: user.paidReferrals || 0,
    claimedMilestones: claimed,
    next,
    remainingToNext: next ? Math.max(0, next.count - (user.paidReferrals || 0)) : 0,
    proExpiresAt: user.proExpiresAt,
    isPro: Users.isPro(user)
  });
});

/* Called by the PAYMENT webhook handler (paymentRoutes), not directly by
   any client button — this is what makes referral credit real instead of
   self-grantable. Exported for that internal use. */
async function creditReferral(referrerCode) {
  const referrer = await Users.findByReferralCode(referrerCode);
  if (!referrer) return null;
  const newCount = (referrer.paidReferrals || 0) + 1;
  const claimed = (referrer.referralRewardsClaimed || []).slice();
  const newlyEarned = REFERRAL_MILESTONES.filter(m => newCount >= m.count && !claimed.includes(m.count));
  const patch = { paidReferrals: newCount };
  if (newlyEarned.length) {
    newlyEarned.forEach(m => claimed.push(m.count));
    const totalMonths = newlyEarned.reduce((s, m) => s + m.months, 0);
    patch.referralRewardsClaimed = claimed;
    patch.proExpiresAt = extendPro(referrer, totalMonths);
    patch.plan = 'Pro';
  }
  return Users.update(referrer.id, patch);
}

module.exports = { router, creditReferral };
