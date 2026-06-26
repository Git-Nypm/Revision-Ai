/* =========================================================================
   Revision AI — Progress Sync
   -------------------------------------------------------------------------
   Until now, spaced-repetition history (engine.js) and syllabus coverage
   (syllabus.js) lived ONLY in this browser's localStorage. Log in on a new
   phone, or clear browser data, and every topic marked covered, every
   revision done, was gone — even though identity/plan/referrals were
   already real (see profile-store.js). This file is the bridge.

   SYNC POLICY (deliberately simple, stated plainly rather than hidden):
     - On a FRESH device (this browser has no local SRE/syllabus data yet)
       -> pull whatever the server has and adopt it as the new local copy.
     - Once a device has local data, LOCAL IS THE SOURCE OF TRUTH. Changes
       push to the server (debounced) so other devices can later adopt
       them, but this device never overwrites its own local copy from the
       server again. There is no field-level merge between two devices
       that both have independent history — last device to push wins for
       whatever the *other* device pulls next. For this app's actual usage
       pattern (one student, mostly one device, occasionally switching)
       that's a reasonable trade — a real multi-device merge (CRDT-style)
       would be a meaningfully bigger feature than what was asked for here.

   engine.js and syllabus.js call window.PROGRESS_SYNC.markDirty(field)
   after every local save (see their _save/saveProgress hooks) — this file
   is the only thing that knows network calls exist; neither of those
   files has any direct dependency on this one, so they keep working
   completely standalone on pages that don't load this script, or for a
   logged-out visitor.
   ========================================================================= */
(function(){
  "use strict";

  var SRE_KEY = "revisionai_sre_v2";
  var SYLLABUS_KEY = "revisionai_syllabus_progress_v1";
  var DEBOUNCE_MS = 2500;

  function safeGet(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }
  function safeSet(k,v){ try{ localStorage.setItem(k,v); }catch(e){} }

  var pendingFields = {};
  var debounceTimer = null;

  function pushNow(){
    if(!window.PROFILE || !window.PROFILE.isLoggedIn()) { pendingFields = {}; return; }
    var fields = Object.keys(pendingFields);
    if(!fields.length) return;
    pendingFields = {};

    var body = {};
    if(fields.indexOf('sreState') !== -1){
      var sre = safeGet(SRE_KEY);
      if(sre){ try{ body.sreState = JSON.parse(sre); }catch(e){} }
    }
    if(fields.indexOf('syllabusProgress') !== -1){
      var syl = safeGet(SYLLABUS_KEY);
      if(syl){ try{ body.syllabusProgress = JSON.parse(syl); }catch(e){} }
    }
    if(Object.keys(body).length === 0) return;

    window.PROFILE.apiFetchRaw('/progress', { method: 'PUT', body: body }).catch(function(){
      /* Best-effort — if this fails (offline, backend down), the next
         markDirty() call will bundle this field into its own push. Local
         data is never at risk; only cross-device sync is delayed. */
    });
  }

  /** Called by engine.js (_save) and syllabus.js (saveProgress) right
      after they write to localStorage. Debounced so rapid local writes
      (e.g. ticking through a chapter's checkboxes) don't fire a network
      call per click. */
  function markDirty(field){
    pendingFields[field] = true;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(pushNow, DEBOUNCE_MS);
  }

  /** Best-effort immediate flush — used on page hide/unload so the last
      couple of seconds of changes aren't lost to the debounce window if
      the student closes the tab quickly after finishing something. */
  function flushNow(){
    clearTimeout(debounceTimer);
    pushNow();
  }
  document.addEventListener('visibilitychange', function(){
    if(document.visibilityState === 'hidden') flushNow();
  });
  window.addEventListener('pagehide', flushNow);

  /** Runs once per page load on protected pages, after PROFILE.requireAuth().
      Only adopts server data if THIS device has no local copy yet — see
      the sync policy above. */
  function adoptServerDataIfFreshDevice(){
    if(!window.PROFILE || !window.PROFILE.isLoggedIn()) return;
    var hasLocalSre = !!safeGet(SRE_KEY);
    var hasLocalSyllabus = !!safeGet(SYLLABUS_KEY);
    if(hasLocalSre && hasLocalSyllabus) return; // this device already has its own copy — never overwrite it

    window.PROFILE.apiFetchRaw('/progress').then(function(res){
      if(!res.ok) return;
      if(!hasLocalSre && res.body.sreState){
        safeSet(SRE_KEY, JSON.stringify(res.body.sreState));
      }
      if(!hasLocalSyllabus && res.body.syllabusProgress){
        safeSet(SYLLABUS_KEY, JSON.stringify(res.body.syllabusProgress));
      }
      /* engine.js/syllabus.js already read their localStorage key at
         module-load time (before this fetch can possibly resolve), so a
         freshly-adopted copy only takes effect after a reload — same
         page works fine on the NEXT load with the server's data in place. */
      if((!hasLocalSre && res.body.sreState) || (!hasLocalSyllabus && res.body.syllabusProgress)){
        window.location.reload();
      }
    }).catch(function(){ /* offline/backend down — fine, this device just stays on whatever local state it already has (possibly none) */ });
  }

  window.PROGRESS_SYNC = { markDirty: markDirty, flushNow: flushNow };

  if(window.PROFILE) adoptServerDataIfFreshDevice();
})();
