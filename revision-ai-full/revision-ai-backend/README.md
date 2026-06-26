# Revision AI — Backend

Real authentication and profile/payment authority for Revision AI. This replaces
the old client-only "fake session" with: bcrypt-hashed passwords, signed/expiring
JWTs, and a server that — not the browser — decides Pro status and referral
credit.

No native dependencies (deliberately) — runs anywhere Node runs, no compiler
required.

## What this fixes from the audit

| Before | Now |
|---|---|
| Any email + any non-empty password "logged in" | Real bcrypt password check |
| Session = `localStorage["...session"] = "1"` (forgeable) | Signed JWT, verified server-side on every request |
| `PROFILE.set({plan:'Pro Yearly'})` from the browser console grants Pro | Server is the only writer of `plan`/`proExpiresAt` |
| Referral credit only worked if you referred *yourself* (same browser) | Referrer and referred can be different people/devices — server connects them |
| Card form on our own page, fake "Pay" button always succeeded | Real Razorpay Checkout widget; server verifies an HMAC signature before granting anything — page never touches a card number |
| "Sign in with Google" button just showed a "not wired up" toast | Real Google Identity Services widget; server verifies the ID token cryptographically (`google-auth-library`) and links/creates the account |

## Quick start (local)

```bash
cd revision-ai-backend
npm install
cp .env.example .env
# put a real random value in .env's JWT_SECRET — e.g.:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
npm start
```

Server listens on `http://localhost:4000`. Health check: `GET /api/health`.

Run the automated test suite any time (signs up real users, hits the real
server, asserts on real responses — no mocks):

```bash
npm test
```

## Wiring up the frontend

The frontend (`revision-ai-deploy/profile-store.js`) talks to
`http://localhost:4000/api` by default. To point it elsewhere (e.g. once
deployed), add this **before** `profile-store.js` loads, on every page:

```html
<script>window.REVISIONAI_API_BASE = "https://your-backend.example.com/api";</script>
<script src="profile-store.js"></script>
```

For local testing, just serve the frontend folder with any static server
(`npx serve revision-ai-deploy` or similar) and run the backend alongside it —
CORS is open by default for development (`FRONTEND_ORIGIN=*` in `.env`).

## API reference

All `/api/profile/*` and `/api/payment/*` routes require
`Authorization: Bearer <token>`.

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/api/health` | — | liveness check |
| POST | `/api/auth/signup` | `{email, password, name?, referredByCode?}` | 409 if email taken, 400 if password < 6 chars |
| POST | `/api/auth/login` | `{email, password}` | 401 on bad credentials (same generic error either way); also 401 if the account is Google-only (no password set) |
| GET | `/api/auth/google/config` | — | public, no auth — `{clientId}`; `null` until `GOOGLE_CLIENT_ID` is set |
| POST | `/api/auth/google` | `{credential, referredByCode?}` | `credential` is the ID token from Google's Identity Services widget; server verifies it cryptographically, creates or links an account |
| GET | `/api/profile/me` | — | current user |
| PATCH | `/api/profile/me` | any of: `name, exam, examYear, examDate, dailyHours, weeklyOffDay, board, klass, onboarded` | other fields (plan, proExpiresAt, etc.) are silently ignored — not a bug, the point |
| GET | `/api/profile/me/referral` | — | referral code (generated on first call), count, milestones |
| POST | `/api/payment/create-order` | `{planType: "monthly"\|"quarterly"\|"yearly"}` | server creates a Razorpay order for the exact tier price; returns `{orderId, amountPaise, keyId}` for the frontend's Razorpay Checkout widget |
| POST | `/api/payment/verify` | `{razorpay_order_id, razorpay_payment_id, razorpay_signature, planType}` | recomputes the HMAC signature server-side; only grants Pro + credits referrer if it matches |
| GET | `/api/payment/pricing` | — | public, no auth — `{plans: [...], liveMode}`; `liveMode` is true only once a real `rzp_live_*` key is set |
| GET | `/api/progress` | — | `{sreState, syllabusProgress}` — revision history + syllabus coverage, synced across devices (see below) |
| PUT | `/api/progress` | either/both of `{sreState, syllabusProgress}` | partial update; the other field (if omitted) is left untouched |

## Google Sign-In setup

1. [console.cloud.google.com/apis/credentials](https://console.cloud.google.com/apis/credentials)
   → "Create Credentials" → "OAuth client ID" → Application type:
   **Web application**.
2. Under "Authorized JavaScript origins", add your frontend's actual URL
   (and `http://localhost:PORT` for local testing — whatever port you
   serve `revision-ai-deploy/` on, not the backend's port).
3. Copy the **Client ID** (looks like `123...-abc.apps.googleusercontent.com`)
   into the backend's `.env` as `GOOGLE_CLIENT_ID`. **This value is not a
   secret** — it's meant to be public, unlike every other key in this
   file; there's no client secret to manage for this flow at all, since
   ID-token verification only ever needs the client ID.
4. That's it — the frontend fetches this same ID from the backend
   (`GET /api/auth/google/config`) rather than needing its own copy, so
   there's exactly one place to update if it ever changes.

Run `npm run test:google` any time to verify the whole flow (account
creation, repeat sign-in, linking to an existing password account, a
forged/invalid token being rejected) without needing a real Google account
— it mocks only Google's own cryptographic verification call, every other
line is the real route logic.

## Cross-device progress sync

Revision history (`engine.js`) and syllabus coverage (`syllabus.js`) used
to live ONLY in `localStorage` — identity/plan/referrals were already real
via the backend, but log in on a new phone and your actual study progress
was gone. `progress-sync.js` (frontend) + `GET/PUT /api/progress`
(backend) fix this, with a deliberately simple policy stated plainly
rather than buried:

- **Fresh device** (no local revision/syllabus data yet) → pulls whatever
  the server has and adopts it.
- **Device that already has local data** → local stays the source of
  truth from then on; changes push to the server (debounced ~2.5s after
  each save) so *other* devices can later adopt them.
- There's **no field-level merge** between two devices that both
  independently accumulated history — whichever device pushes last is
  what the next device's fresh-pull adopts. For one student mostly on one
  device, occasionally switching, that's a reasonable trade. A real
  multi-device merge (CRDT-style) would be a meaningfully bigger feature
  than this pass covers.
- `sreState`/`syllabusProgress` are deliberately excluded from the normal
  `GET/PATCH /api/profile/me` payload (they can grow large over months of
  use) — only `/api/progress` returns them.



- **Razorpay is wired for real, in test mode, pending live keys.** Get free
  TEST keys (no business verification needed) at
  [dashboard.razorpay.com/app/keys](https://dashboard.razorpay.com/app/keys)
  → toggle "Test Mode" → Generate Key → paste `RAZORPAY_KEY_ID` /
  `RAZORPAY_KEY_SECRET` into `.env`. Test mode accepts card `4111 1111 1111
  1111`, any future expiry, any CVV, any OTP. **When live keys are ready,
  swap the two env values for the `rzp_live_*` versions — no code change
  anywhere.** Until either set of keys is present, `/create-order` returns
  a clean `503 PAYMENTS_NOT_CONFIGURED` instead of crashing, and the
  frontend shows an honest "payments aren't set up yet" notice instead of
  pretending to charge anyone.
- **Storage defaults to a JSON file (`data/db.json`)** — fine for local dev,
  but wiped on every redeploy on hosts with an ephemeral filesystem (Render's
  free tier, for example). **Postgres support is already built** — set
  `DATABASE_URL` in `.env` and `src/db.js` automatically switches to
  `src/db-postgres.js` instead, schema included (auto-creates the `users`
  table on first connection). Zero code changes anywhere else; every route
  file only calls `Users.*`, never the storage layer directly.
- **Logout doesn't revoke the token server-side.** JWTs are stateless by
  design here; a logged-out token is still technically valid until it
  expires (7 days). Add a token blocklist (e.g. a `revokedTokens` set keyed
  by token id) if "log out everywhere, immediately" matters for your use case.

## Deploying somewhere real

This wasn't deployed to a public URL as part of this exercise — there's no
hosting reachable from where this was built. Any of these work with zero
code changes (just set environment variables in their dashboard):

- **Render** — a `render.yaml` blueprint is included in this folder:
  [dashboard.render.com/blueprints](https://dashboard.render.com/blueprints)
  → "New Blueprint Instance" → point at this repo → it reads `render.yaml`
  and provisions the service automatically. You'll be prompted for
  `JWT_SECRET`, `FRONTEND_ORIGIN`, and the two `RAZORPAY_*` keys (kept out
  of the file on purpose). **Free web service plan has no persistent
  disk** — fixed by also spinning up Render's free Postgres tier
  ([dashboard.render.com](https://dashboard.render.com) → New → PostgreSQL
  → Free) and setting `DATABASE_URL` to its connection string — `src/db.js`
  picks up Postgres automatically, no code change. Skipping this is fine
  for a first "does this even boot publicly" check, but every signup is
  gone on the next redeploy until `DATABASE_URL` is set.
- **Railway** — same idea, `railway up` from this folder; Railway's own
  free Postgres plugin works the same way (`DATABASE_URL` is usually
  injected automatically when you attach it).
- **Fly.io** — `fly launch` picks up the Node app automatically; `fly
  postgres create` + attach gives you the same `DATABASE_URL` fix.
- **Any VPS** — `npm install --omit=dev && npm start`, put it behind nginx/
  Caddy for TLS, run it under `pm2` or a systemd unit so it restarts on crash.

Whichever you pick: set `JWT_SECRET` to a real random value (never the one
in this repo's `.env` — that one was generated for local testing only and
ships inside the zip, which makes it public) and set `FRONTEND_ORIGIN` to
your actual frontend's origin instead of `*`.
