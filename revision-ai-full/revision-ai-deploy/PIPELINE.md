# Revision AI — Deployment Pipeline

Tracked checklist from the audit. Status updates as each item ships.
Legend: ⬜ Pending · 🔵 In Progress · ✅ Done · 🟣 Blocked

## Milestone 1 — Foundation (shared identity + real navigation)
The root cause of most other bugs: every page invents its own fake user data.
| # | Item | Status |
|---|------|--------|
| 1.1 | Shared `profile-store.js` (name, email, exam, target year, daily hours, onboarded flag, session) | ✅ |
| 1.2 | `auth.html` actually saves name/email on signup, decides redirect by onboarded state | ✅ |
| 1.3 | `onboarding.html` actually saves exam/date/hours, "Finish"/"Skip" really navigate to dashboard | ✅ |
| 1.4 | Auth guard on `dashboard.html` / `plan.html` / `revision.html` / `profile.html` (redirect to auth if not logged in) | ✅ |
| 1.5 | Fix identity mismatch — Dashboard greeting + Profile name + Plan exam tag all read the same source | ✅ |
| 1.6 | "Reset Everything" actually wipes data + session, returns to auth | ✅ |
| 1.7 | Add a real Log Out action | ✅ |
| 1.8 | Landing page CTAs link to `auth.html` instead of just scrolling | ✅ |

## Milestone 2 — Syllabus
| # | Item | Status |
|---|------|--------|
| 2.1 | Syllabus data model (subjects → chapters → topics) | ✅ Real JEE (622 subtopics: Maths/Physics/Chemistry) + NEET (626 subtopics: Physics/Chemistry/Biology), from the syllabus files you provided |
| 2.2 | Syllabus browsing/checklist page | ✅ `syllabus.html` — subject tabs, search, collapsible chapters, per-chapter "mark all", linked from Dashboard's ring + Plan's tile |
| 2.3 | Wire real "Syllabus Completion %" + per-subject % to that data instead of hardcoded numbers | ✅ Dashboard ring, Plan's overview tile, and Plan's Subject Progress bars all compute live from real coverage — no hardcoded numbers left anywhere |

## Milestone 3 — Money & legal
| # | Item | Status |
|---|------|--------|
| 3.1 | Terms of Service + Privacy Policy pages | ✅ |
| 3.2 | Real payment flow for "Upgrade Plan" | ✅ (simulated checkout — see note below) |

## Milestone 4 — Account completeness
| # | Item | Status |
|---|------|--------|
| 4.1 | Forgot-password flow | ✅ (simulated — see note below) |
| 4.2 | Notification bell → real panel | ✅ |
| 4.3 | Profile's Change Exam/Year/Hours modals persist to the shared store (not just DOM) | ✅ (shipped in Milestone 1) |
| 4.4 | Consolidate the three landing pages into one canonical file | ✅ |

## Milestone 5 — Polish
| # | Item | Status |
|---|------|--------|
| 5.1 | Favicon | ✅ |
| 5.2 | 404 page | ✅ |
| 5.3 | Accessibility pass (aria-labels, focus traps) | ✅ (icon-button labels + Escape-to-close on all modals; full WCAG audit still recommended before real launch) |
| 5.4 | PWA manifest | ✅ (manifest only — no offline service worker yet) |

---
*Milestones 1, 3, 4, 5 shipped and tested end-to-end in a single real browser
session: landing → signup → onboarding → dashboard (mark topic + difficulty
modal) → notifications → profile → upgrade checkout → Escape-key modal
dismissal → logout → blocked direct access. Zero console errors.*

**Two honest notes on what "✅" means here:**
- **Payment (3.2)** is a fully working *flow* — validation, loading state,
  success state, and it genuinely updates the stored subscription plan —
  but there's no real payment gateway wired in. Swap in Stripe/Razorpay
  before charging real money.
- **Forgot password (4.1)** is a fully working *flow* but doesn't send a
  real email (no backend exists to send one from). Wire it to a real
  email service when a backend exists.

**Every milestone is now shipped.** A real curriculum (1,248 subtopics across
both exams) now drives every "Syllabus" and "Subject Progress" number in
the product, and checking a syllabus topic feeds directly into the same
spaced-repetition engine as everything else — the full loop from the
original spec (Complete Topic → Select Difficulty → Revision Schedule
Created) now runs on real content, not placeholders.

**What's genuinely left for a real production launch** (not tracked as
milestones above since they're infrastructure, not features):
- A real backend/database — everything still runs in browser `localStorage`,
  single-device only.
- A real payment gateway behind the working checkout flow.
- A real email service behind the working forgot-password flow.
- A full WCAG accessibility audit (current pass covers the obvious gaps:
  icon-button labels, Escape-to-close modals).

## Milestone 6 — Growth features
| # | Item | Status |
|---|------|--------|
| 6.1 | Shareable "tree progress" card — Canvas-rendered, downloadable PNG, real data | ✅ `share-card.html` |
| 6.2 | Referral program (3 paid → 1 month Pro, 10 paid → 6 months Pro) | ✅ `refer.html` + `profile-store.js` |

**6.1 detail:** Stage shown (🥀→🌱→🌿→🌳→🌲→🏞️→🌄→🌳 Forest→🎓 Selected→💉/⚙️) is computed live
from `SRE.getTotalCompletedCount()` — not a static template. The final aspirational
stage is exam-aware (Doctor for NEET, Engineer for JEE). Exports a real PNG via
Canvas `toBlob()`; falls back from native share to download where Web Share isn't
available. Entry points: Dashboard teaser banner + Profile → Grow & Share.

**6.2 detail:** Referral code generation, link building, milestone tracking, and
compounding Pro-month rewards are all genuinely implemented and persist locally.
`auth.html` captures `?ref=CODE` on signup and auto-switches to the Sign Up tab
with a welcome banner. **What can't work without a backend:** crediting the
*referrer's* account when a *different browser* signs up via their link — that
requires a server to connect two separate users. The "Simulate a paid referral"
button on `refer.html` (clearly labeled as a demo control) lets you experience
and verify the reward-trigger logic now; swap it for a real webhook from your
payment provider once a backend exists.
