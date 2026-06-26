require('dotenv').config();
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

const authRoutes = require('./routes/auth.routes');
const { router: profileRoutes } = require('./routes/profile.routes');
const paymentRoutes = require('./routes/payment.routes');
const progressRoutes = require('./routes/progress.routes');

const app = express();
const PORT = process.env.PORT || 4000;

/* CORS: restrict to the configured frontend origin(s) in production. '*'
   here is a dev default — set FRONTEND_ORIGIN in .env before deploying. */
const allowedOrigins = (process.env.FRONTEND_ORIGIN || '*').split(',').map(s => s.trim());
app.use(cors({
  origin: allowedOrigins.includes('*') ? true : allowedOrigins,
  credentials: false
}));
/* sreState/syllabusProgress (see progress.routes.js) can grow well past a
   typical API payload over months of real use — months of revision
   history plus hundreds of syllabus entries. 1mb is generous for this
   app's actual data shape while still refusing anything wildly oversized. */
app.use(express.json({ limit: '1mb' }));

/* Brute-force guard on auth endpoints specifically — was entirely absent
   before (there was no server at all to rate-limit). General API traffic
   isn't limited here; add a broader limiter too if this sees real load. */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many attempts — try again in a few minutes' }
});

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/progress', progressRoutes);

/* Fallback error handler — never leak stack traces to the client. */
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Something went wrong on our end' });
});

app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND' }));

app.listen(PORT, () => {
  console.log(`Revision AI backend listening on http://localhost:${PORT}`);
});
