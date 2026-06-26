/* =========================================================================
   Revision AI — Shared Profile Store (now backend-backed)
   -------------------------------------------------------------------------
   Identity and session used to live ENTIRELY in localStorage: any browser
   could "log in" as anyone with any password, because nothing checked.
   That is fixed here — PROFILE.signup()/login() now call a real server
   that hashes passwords (bcrypt) and signs expiring tokens (JWT). What
   stays the same on purpose: PROFILE.get() is still synchronous and
   returns the same shape as before, because every other page (dashboard,
   plan, onboarding, syllabus, profile) reads it dozens of times assuming
   that. The trick: localStorage now holds a CACHE of the server's last
   known answer, refreshed on login/signup/patch and verified in the
   background by requireAuth(). The server, not the browser, is the source
   of truth for identity, plan, and referral credit.
   ========================================================================= */
(function(){
  "use strict";

  /* Point this at wherever the backend is actually deployed. Left as
     localhost:4000 for local development — see revision-ai-backend/README
     for deployment instructions (Render/Railway/Fly all work; none of them
     are reachable from this prompt's sandbox, so this can't be pre-filled
     with a real public URL). Override by setting window.REVISIONAI_API_BASE
     before this script loads, e.g. in a small inline <script> tag. */
  var API_BASE = window.REVISIONAI_API_BASE || "http://localhost:4000/api";

  var KEY = "revisionai_profile_v1";        // cache of the server's user object
  var TOKEN_KEY = "revisionai_token_v1";    // real JWT, replaces the old fake "1" session flag
  var ENGINE_KEY = "revisionai_sre_v2";
  var SYLLABUS_KEY = "revisionai_syllabus_progress_v1";

  function safeGet(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }
  function safeSet(k,v){ try{ localStorage.setItem(k,v); }catch(e){} }
  function safeRemove(k){ try{ localStorage.removeItem(k); }catch(e){} }

  function defaultProfile(){
    return {
      name: "", email: "",
      exam: "NEET", examYear: new Date().getFullYear()+1, examDate: null,
      dailyHours: 6, weeklyOffDay: "Sunday",
      board: "CBSE", klass: "12",
      plan: "Free", isPro: false,
      onboarded: false,
      referralCode: null, referredByCode: null,
      paidReferrals: 0, referralRewardsClaimed: [], proExpiresAt: null
    };
  }

  function loadCache(){
    var raw = safeGet(KEY);
    if(!raw) return null;
    try{ return JSON.parse(raw); }catch(e){ return null; }
  }
  function saveCache(p){ safeSet(KEY, JSON.stringify(p)); }

  function getToken(){ return safeGet(TOKEN_KEY); }
  function setToken(t){ safeSet(TOKEN_KEY, t); }
  function clearToken(){ safeRemove(TOKEN_KEY); }

  /** Decode a JWT's payload WITHOUT verifying the signature — fine for a
      client-side "is this even plausibly still valid" UX check, never used
      as the actual authorization decision (the server re-verifies the
      signature on every request; this only avoids flashing protected UI
      for an obviously-expired token before the background check returns). */
  function decodeTokenPayload(token){
    try{
      var parts = token.split(".");
      if(parts.length !== 3) return null;
      var json = atob(parts[1].replace(/-/g,"+").replace(/_/g,"/"));
      return JSON.parse(json);
    }catch(e){ return null; }
  }
  function tokenLooksValid(){
    var t = getToken();
    if(!t) return false;
    var payload = decodeTokenPayload(t);
    if(!payload || !payload.exp) return false;
    return payload.exp * 1000 > Date.now();
  }

  function daysBetween(fromStr, toStr){
    var a = new Date(fromStr+"T00:00:00"), b = new Date(toStr+"T00:00:00");
    return Math.round((b-a)/86400000);
  }
  function todayStr(){
    var d = new Date();
    return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
  }

  /** All real network calls go through here so the 401-handling (token
      expired/revoked -> clear + bounce to auth) lives in exactly one
      place instead of being repeated at every call site. */
  function apiFetch(path, opts){
    opts = opts || {};
    var headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    var token = getToken();
    if(token) headers["Authorization"] = "Bearer " + token;
    return fetch(API_BASE + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function(res){
      return res.json().catch(function(){ return {}; }).then(function(json){
        if(res.status === 401){
          clearToken();
          safeRemove(KEY);
        }
        return { ok: res.ok, status: res.status, body: json };
      });
    });
  }

  var ProfileStore = {
    API_BASE: API_BASE,

    /** Exposes the shared fetch wrapper (auth header attached, 401 ->
        clears session) to other same-origin modules — currently
        progress-sync.js — so there's exactly one place that knows how to
        talk to the backend, instead of every file reimplementing token
        attachment and 401 handling. */
    apiFetchRaw: apiFetch,

    /** Current profile (cached from the server), or sensible defaults if
        nothing has been fetched yet. Stays synchronous so existing pages
        don't need to change. */
    get: function(){
      var cached = loadCache();
      if(!cached) return defaultProfile();
      return Object.assign(defaultProfile(), cached);
    },

    /** Optimistic local merge-update + best-effort sync to the server.
        Local update is synchronous (so callers reading get() right after
        see the change immediately); the network call happens in the
        background. Only fields the server actually accepts (see backend
        PATCHABLE_FIELDS) take effect server-side — sending plan/proExpiresAt
        etc. here is silently ignored by the server, which is the actual
        fix for "anyone can self-grant Pro by editing localStorage": this
        function no longer has a client-side place to durably store that. */
    set: function(partial){
      var p = this.get();
      Object.keys(partial || {}).forEach(function(k){ p[k] = partial[k]; });
      saveCache(p);
      if(getToken()){
        apiFetch("/profile/me", { method: "PATCH", body: partial }).then(function(res){
          if(res.ok) saveCache(Object.assign(defaultProfile(), res.body.user));
        }).catch(function(){ /* offline — local cache already updated; will reconcile on next successful call */ });
      }
      return p;
    },

    exists: function(){ return !!loadCache(); },

    /** Token present and not (obviously, client-side) expired. The real
        check happens server-side on every request via requireAuth's
        background verify and every protected apiFetch call. */
    isLoggedIn: function(){ return tokenLooksValid(); },

    /** Real signup: hashed password, server-issued token. Returns a
        Promise<{ok, user, error, message}> — callers (auth.html) must
        await this instead of treating login as instant. */
    signup: function(opts){
      return apiFetch("/auth/signup", { method: "POST", body: {
        email: opts.email, password: opts.password, name: opts.name, referredByCode: opts.referredByCode
      }}).then(function(res){
        if(res.ok){
          setToken(res.body.token);
          saveCache(Object.assign(defaultProfile(), res.body.user));
        }
        return { ok: res.ok, status: res.status, user: res.body.user, error: res.body.error, message: res.body.message };
      });
    },

    /** Real login: server checks the bcrypt hash, returns a fresh token. */
    login: function(opts){
      return apiFetch("/auth/login", { method: "POST", body: {
        email: opts.email, password: opts.password
      }}).then(function(res){
        if(res.ok){
          setToken(res.body.token);
          saveCache(Object.assign(defaultProfile(), res.body.user));
        }
        return { ok: res.ok, status: res.status, user: res.body.user, error: res.body.error, message: res.body.message };
      });
    },

    /** Fetches the public Google OAuth client ID from the backend (it's
        not a secret — see backend .env.example — but keeping a single
        source of truth here means the frontend never hardcodes a value
        that could drift from what the server is actually configured
        with). Returns null if the backend hasn't set GOOGLE_CLIENT_ID. */
    getGoogleClientId: function(){
      return apiFetch("/auth/google/config").then(function(res){
        return res.ok ? res.body.clientId : null;
      }).catch(function(){ return null; });
    },

    /** The Google Identity Services widget (loaded in auth.html) hands
        back a signed credential after the student picks a Google account
        — this just relays it to the server, which does the actual
        cryptographic verification (see backend auth.routes.js). Works for
        both brand-new Google sign-ups and linking Google to an existing
        password account with the same email. */
    loginWithGoogle: function(credential, referredByCode){
      return apiFetch("/auth/google", { method: "POST", body: { credential, referredByCode } }).then(function(res){
        if(res.ok){
          setToken(res.body.token);
          saveCache(Object.assign(defaultProfile(), res.body.user));
        }
        return { ok: res.ok, status: res.status, user: res.body.user, error: res.body.error, message: res.body.message };
      });
    },

    /** Ends the session locally. Stateless JWTs aren't individually
        revocable without a server-side blocklist (not implemented here —
        a reasonable simplification for a 7-day token; add one if this
        ever needs "log out everywhere" support). Re-logging in resumes
        the account exactly as the server has it. */
    logout: function(){
      clearToken();
      safeRemove(KEY);
    },

    /** "Reset Everything" used to mean "wipe this browser's fake local
        identity." With a real account that's not appropriate (the account
        legitimately exists on the server) — this now means: clear local-
        only study data (spaced-repetition + syllabus progress, which this
        pass intentionally left local — see README) and log out, without
        deleting the account. Logging back in resumes the real profile. */
    resetAll: function(){
      safeRemove(ENGINE_KEY);
      safeRemove(SYLLABUS_KEY);
      this.logout();
    },

    /** Call at the top of every protected page. Synchronous fast-path
        (same contract as before: redirect immediately if no plausible
        token) PLUS a background verification against the server so a
        revoked/expired token doesn't leave stale "logged in" UI showing —
        if the server says 401, this clears the cache and bounces too. */
    requireAuth: function(){
      if(!this.isLoggedIn()){
        window.location.href = "auth.html";
        return false;
      }
      apiFetch("/profile/me").then(function(res){
        if(res.ok){
          saveCache(Object.assign(defaultProfile(), res.body.user));
        } else if(res.status === 401){
          window.location.href = "auth.html";
        }
        /* Network errors (backend unreachable) intentionally do nothing
           here — fall back to the cached profile rather than locking the
           student out because the backend happens to be down. */
      }).catch(function(){});
      return true;
    },

    postAuthDestination: function(){
      return this.get().onboarded ? "dashboard.html" : "onboarding.html";
    },

    daysLeft: function(){
      var p = this.get();
      if(!p.examDate) return null;
      return Math.max(0, daysBetween(todayStr(), p.examDate));
    },

    /* ===================== Pro plan ===================== */
    /** Server computes this (including proExpiresAt enforcement) and sends
        it on every user payload — no client-side expiry math to get wrong
        or spoof anymore. */
    isPro: function(){ return !!this.get().isPro; },
    planLabel: function(){ return this.isPro() ? this.get().plan : "Free"; },

    /* ===================== Referral program =====================
       Crediting now happens server-side (payment.routes.js calls
       creditReferral when a referred friend actually subscribes) — this
       is the part that was IMPOSSIBLE client-only, since the referrer's
       data lives in a different browser/account entirely. */

    /** Stash a referral code picked up from the URL so it can be sent
        along with the signup call (the backend only accepts it at signup
        time, attached to the new account). */
    setReferredBy: function(code){
      if(code) safeSet("revisionai_pending_ref_v1", code);
    },
    consumePendingReferral: function(){
      var c = safeGet("revisionai_pending_ref_v1");
      safeRemove("revisionai_pending_ref_v1");
      return c;
    },

    /** Best-effort absolute referral link using the cached code (fetched
        via refreshReferralProgress()). */
    getReferralLink: function(){
      var code = this.get().referralCode;
      if(!code) return null;
      try{
        var base = window.location.href.replace(/[^\/]*$/, '');
        return base + "auth.html?ref=" + code;
      }catch(e){ return "auth.html?ref="+code; }
    },

    /** Async — fetches the live referral code/count/milestones from the
        server and updates the local cache. Pages that show the referral
        screen should call this and re-render from the resolved value
        rather than assuming get() already has it. */
    refreshReferralProgress: function(){
      return apiFetch("/profile/me/referral").then(function(res){
        if(!res.ok) return null;
        var p = ProfileStore.get();
        p.referralCode = res.body.referralCode;
        p.paidReferrals = res.body.count;
        p.referralRewardsClaimed = res.body.claimedMilestones;
        p.proExpiresAt = res.body.proExpiresAt;
        p.isPro = res.body.isPro;
        saveCache(p);
        return res.body;
      });
    },

    /** Step 1 of real checkout — asks the server to create a Razorpay
        order for the EXACT price of the chosen tier (server decides the
        amount; this call only says which tier). Returns the orderId/keyId
        the Razorpay Checkout widget needs to open the payment sheet — no
        money has moved yet at this point. */
    createPaymentOrder: function(planType){
      return apiFetch("/payment/create-order", { method: "POST", body: { planType } }).then(function(res){
        return { ok: res.ok, status: res.status, order: res.body, error: res.body.error, message: res.body.message };
      });
    },

    /** Step 2 — after the Razorpay widget reports success, hand its
        order/payment/signature trio to the server. The server recomputes
        the HMAC signature itself and only grants Pro if it matches —
        this is the real trust boundary, replacing the old
        PROFILE.set({plan:'Pro Yearly'}) self-grant entirely. */
    verifyPayment: function(payload){
      return apiFetch("/payment/verify", { method: "POST", body: payload }).then(function(res){
        if(res.ok) saveCache(Object.assign(defaultProfile(), res.body.user));
        return { ok: res.ok, status: res.status, user: res.body.user, error: res.body.error, message: res.body.message };
      });
    }
  };

  window.PROFILE = ProfileStore;
})();
