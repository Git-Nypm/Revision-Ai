/* =========================================================================
   Revision AI — Daily Study Plan Generation Engine
   -------------------------------------------------------------------------
   Replaces the hardcoded, exam-mismatched `tasks` array that lived in
   dashboard.html. Generates today's queue from REAL data:
     - uncovered topics in SYLLABUS (per the student's actual exam)
     - subject balance (round-robin across subjects, not subject-first)
     - dailyHours from the profile (sizes the queue)
     - daysLeft to exam (front-loads pace when time is short)
   Output is deterministic per (exam, day, syllabus-progress-snapshot): same
   inputs => same plan, so refreshing the dashboard doesn't reshuffle today's
   list. Marking a topic done removes it from progress, which removes it
   from tomorrow's candidate pool — no separate "done" bookkeeping needed
   here; SYLLABUS + SRE remain the single source of truth.
   ========================================================================= */
(function(){
  "use strict";

  var STORAGE_KEY = "revisionai_dayplan_v1";
  var MIN_PER_TOPIC = 30;       // average minutes to study one new topic
  var MIN_TASKS = 3, MAX_TASKS = 10;

  function safeGet(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }
  function safeSet(k,v){ try{ localStorage.setItem(k,v); }catch(e){} }

  function loadCache(){
    var raw = safeGet(STORAGE_KEY);
    if(!raw) return {};
    try{ return JSON.parse(raw); }catch(e){ return {}; }
  }
  function saveCache(c){ safeSet(STORAGE_KEY, JSON.stringify(c)); }

  function todayStr(){
    var d = new Date();
    return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
  }

  /** How many topics today, from daily study hours. Floors/ceilings keep
      the list sane at the extremes (0.5 hr/day or 12 hr/day). */
  function taskCountFor(dailyHours){
    var n = Math.round((dailyHours * 60) / MIN_PER_TOPIC);
    return Math.max(MIN_TASKS, Math.min(MAX_TASKS, n || MIN_TASKS));
  }

  /** Revision-style minutes, scaled down — revising a topic already once
      covered takes less time than learning it new. */
  function estimateMinutes(isRevision){
    return isRevision ? 20 : 35;
  }

  /** Round-robin every subject's uncovered topics so the queue alternates
      Physics/Chemistry/Biology(or Maths) instead of finishing one subject
      before touching the next — this is "Daily workload balancing" /
      "New vs Revision ratio" from the audit brief. */
  function roundRobinPick(bySubject, count){
    var picked = [];
    var cursors = {};
    var order = Object.keys(bySubject);
    var exhausted = {};
    while(picked.length < count && order.length){
      for(var i=0;i<order.length && picked.length<count;i++){
        var subj = order[i];
        if(exhausted[subj]) continue;
        var idx = cursors[subj] || 0;
        var list = bySubject[subj];
        if(idx >= list.length){ exhausted[subj] = true; continue; }
        picked.push({ subject:subj, topic:list[idx] });
        cursors[subj] = idx + 1;
      }
      if(order.every(function(s){ return exhausted[s]; })) break;
    }
    return picked;
  }

  /** Build today's queue: new (uncovered) topics from SYLLABUS, blended
      with any revisions already due today from the SRE — so the dashboard
      shows one coherent list instead of two disconnected ones. */
  function generate(exam, dailyHours, daysLeft){
    var subjects = window.SYLLABUS ? SYLLABUS.getSubjects(exam) : [];
    var bySubject = {};
    subjects.forEach(function(s){
      var uncovered = [];
      s.units.forEach(function(u){
        u.topics.forEach(function(t){
          if(!SYLLABUS.isDone(exam, t.id)) uncovered.push({ id:t.id, name:t.name });
        });
      });
      if(uncovered.length) bySubject[s.name] = uncovered;
    });

    var totalSlots = taskCountFor(dailyHours);

    /* Pace pressure: if exam is close and a lot is still uncovered, bias
       toward slightly more topics/day (cap still applies) rather than
       silently falling behind. */
    if(daysLeft != null && daysLeft > 0){
      var totalUncovered = Object.keys(bySubject).reduce(function(sum,k){ return sum+bySubject[k].length; }, 0);
      var neededPerDay = totalUncovered / daysLeft;
      if(neededPerDay > totalSlots) totalSlots = Math.min(MAX_TASKS, Math.ceil(neededPerDay));
    }

    /* Reserve a few slots for topics already due today in the SRE so new
       learning doesn't crowd out scheduled revision. */
    var dueRevisions = (window.SRE ? SRE.getDueToday() : []).slice(0, Math.ceil(totalSlots * 0.4));
    var newSlots = Math.max(0, totalSlots - dueRevisions.length);

    var newPicks = roundRobinPick(bySubject, newSlots);

    var tasks = [];
    dueRevisions.forEach(function(r, i){
      tasks.push({
        id: 'rev-'+r.topicId+'-'+r.interval,
        subject: r.subject, name: r.name,
        minutes: estimateMinutes(true), kind: 'revision',
        topicId: r.topicId, interval: r.interval,
        primary: i < 3
      });
    });
    newPicks.forEach(function(p, i){
      tasks.push({
        id: 'new-'+p.topic.id,
        subject: p.subject, name: p.topic.name,
        minutes: estimateMinutes(false), kind: 'new',
        topicId: p.topic.id,
        primary: (dueRevisions.length + i) < 3
      });
    });
    return tasks;
  }

  /** Public API: today's plan, cached per day so a page refresh doesn't
      reshuffle an in-progress list. Pass forceRegenerate to rebuild (e.g.
      after exam/hours change in Profile). */
  var PlanEngine = {
    getToday: function(opts){
      opts = opts || {};
      var cache = loadCache();
      var key = todayStr() + ':' + opts.exam;
      if(!opts.forceRegenerate && cache.key === key && Array.isArray(cache.tasks)){
        return cache.tasks;
      }
      var tasks = generate(opts.exam, opts.dailyHours || 6, opts.daysLeft);
      saveCache({ key:key, tasks:tasks });
      return tasks;
    },
    /** Call after a topic is completed so a regenerated plan (e.g. next
        page load same day) doesn't re-offer it. Cheap: just drops it from
        today's cached list; SYLLABUS/SRE remain the real source of truth. */
    removeFromToday: function(taskId){
      var cache = loadCache();
      if(Array.isArray(cache.tasks)){
        cache.tasks = cache.tasks.filter(function(t){ return t.id !== taskId; });
        saveCache(cache);
      }
    },
    invalidate: function(){ saveCache({}); }
  };

  window.PLAN_ENGINE = PlanEngine;
})();
