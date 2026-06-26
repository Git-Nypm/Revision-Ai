const express = require('express');
const crypto = require('crypto');
const Razorpay = require('razorpay');
const { Users } = require('../db');
const { requireAuth } = require('../auth');
const { creditReferral } = require('./profile.routes');

const router = express.Router();

/* Single source of truth for what each tier actually costs and grants —
   was previously just text in profile.html with nothing server-side to
   check it against. Now the server decides the price and duration; the
   client only picks WHICH tier, never how much it costs. Razorpay wants
   amounts in paise (smallest currency unit), hence amountPaise. */
const PRICING = {
  monthly:   { amountPaise: 9900,   months: 1,  planLabel: 'Pro' },
  quarterly: { amountPaise: 24900,  months: 3,  planLabel: 'Pro' },
  yearly:    { amountPaise: 54900,  months: 12, planLabel: 'Pro Yearly' }
};

/* Test-mode keys until live keys are supplied — same code path either way,
   only the .env values change. Razorpay's test/live key PREFIX (rzp_test_
   vs rzp_live_) is how Razorpay itself tells them apart; nothing here needs
   to know which mode it's in. Refuses to start misconfigured, same
   philosophy as the JWT_SECRET check in auth.js. */
const KEY_ID = process.env.RAZORPAY_KEY_ID;
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
let razorpay = null;
if (KEY_ID && KEY_SECRET) {
  razorpay = new Razorpay({ key_id: KEY_ID, key_secret: KEY_SECRET });
} else {
  console.warn(
    '⚠ RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not set — /api/payment/create-order will return 503. ' +
    'Get free TEST keys at https://dashboard.razorpay.com/app/keys (no live business verification ' +
    'needed for test mode) and put them in .env. Swap for rzp_live_* keys later with no code change.'
  );
}

/* Public — the landing page's pricing section needs this before a visitor
   has even signed up, so this must come before requireAuth below. */
router.get('/pricing', (req, res) => {
  res.json({
    plans: Object.keys(PRICING).map(key => ({
      planType: key,
      amountRupees: PRICING[key].amountPaise / 100,
      months: PRICING[key].months
    })),
    /* Lets the frontend show "test mode" honestly instead of pretending
       real money is changing hands while RAZORPAY_KEY_ID is a test key. */
    liveMode: !!KEY_ID && KEY_ID.startsWith('rzp_live_')
  });
});

router.use(requireAuth);

/* Step 1 of 2: create a Razorpay order for the EXACT amount the server
   decided (from PRICING above), not whatever the client claims a tier
   costs. The order id this returns is what Razorpay's Checkout widget
   needs to open the payment sheet — no money moves yet. */
router.post('/create-order', async (req, res) => {
  if (!razorpay) {
    return res.status(503).json({ error: 'PAYMENTS_NOT_CONFIGURED', message: 'Payment gateway is not configured yet — add RAZORPAY_KEY_ID/SECRET to .env' });
  }
  const { planType } = req.body || {};
  const tier = PRICING[planType];
  if (!tier) {
    return res.status(400).json({ error: 'INVALID_PLAN', message: 'planType must be monthly, quarterly, or yearly' });
  }

  const user = await Users.findById(req.userId);
  try {
    const order = await razorpay.orders.create({
      amount: tier.amountPaise,
      currency: 'INR',
      receipt: 'rai_' + user.id + '_' + Date.now(),
      notes: { userId: String(user.id), planType }
    });
    res.json({ orderId: order.id, amountPaise: tier.amountPaise, keyId: KEY_ID });
  } catch (e) {
    console.error('Razorpay order creation failed:', e);
    res.status(502).json({ error: 'GATEWAY_ERROR', message: 'Could not start payment — try again' });
  }
});

/* Step 2 of 2: the browser's Razorpay Checkout widget returns three values
   after the student pays — order id, payment id, and a signature. The
   signature is an HMAC-SHA256 of "orderId|paymentId" using YOUR secret
   key, computed by Razorpay's servers. Recomputing it here and comparing
   is the entire trust boundary: it's mathematically impossible to forge
   without the secret key, which only this server holds. This is what
   makes it safe to grant Pro based on this call, unlike the old
   PROFILE.set({plan:'Pro Yearly'}) which trusted the browser outright. */
router.post('/verify', async (req, res) => {
  if (!KEY_SECRET) {
    return res.status(503).json({ error: 'PAYMENTS_NOT_CONFIGURED', message: 'Payment gateway is not configured yet' });
  }
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature, planType } = req.body || {};
  const tier = PRICING[planType];
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !tier) {
    return res.status(400).json({ error: 'INVALID_VERIFY_REQUEST', message: 'Missing payment verification fields' });
  }

  const expectedSignature = crypto
    .createHmac('sha256', KEY_SECRET)
    .update(razorpay_order_id + '|' + razorpay_payment_id)
    .digest('hex');

  /* Constant-time comparison — a plain === here would leak timing
     information about how many leading characters matched, which is the
     kind of detail a signature check should never leak. */
  const sigBuf = Buffer.from(razorpay_signature, 'hex');
  const expBuf = Buffer.from(expectedSignature, 'hex');
  const validSignature = sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);

  if (!validSignature) {
    return res.status(400).json({ error: 'SIGNATURE_INVALID', message: 'Payment could not be verified' });
  }

  const user = await Users.findById(req.userId);
  const expires = new Date();
  expires.setMonth(expires.getMonth() + tier.months);

  const updated = await Users.update(user.id, {
    plan: tier.planLabel,
    proExpiresAt: expires.toISOString().slice(0, 10)
  });

  /* This single verified-payment event is what credits whoever referred
     this student — server-side, the moment the old client-only version
     explicitly said it couldn't do because the referrer's data lived in a
     different browser. Now it can, because both accounts live on the
     same server. */
  if (user.referredByCode) {
    await creditReferral(user.referredByCode);
  }

  res.json({ user: Users.toPublic(updated) });
});

module.exports = router;


