/* =========================================================================
   Revision AI — Spaced Repetition Engine (SRE) — MVP v2
   -------------------------------------------------------------------------
   Whenever a topic is marked completed, the student picks a difficulty
   (Easy / Hard) and the engine silently schedules the matching cycle path:
     Easy -> Day 3, 20, 45
     Hard -> Day 1, 3, 7, 15, 30
   On every load the engine re-evaluates every cycle against today's date:
     - dueDate === today   -> "Revision Due Today"
     - dueDate  <  today   -> AUTOMATICALLY rescheduled to tomorrow
                               (zero clicks) and logged for transparency
                               under "Missed Revision Tracking"
     - dueDate  >  today   -> stays silently scheduled ("Upcoming")
   Students never see interval numbers, difficulty paths, or "levels" —
   only topic names and plain-English labels.
   ========================================================================= */
(function(){
  "use strict";

  var PATHS = { easy:[3,20,45], hard:[1,3,7,15,30] };
  var STORAGE_KEY = "revisionai_sre_v2";
  var LOG_CAP = 50;

  /* ---------------- date helpers (local-time safe) ---------------- */
  function pad(n){ return String(n).padStart(2,"0"); }
  function toDateStr(d){ return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate()); }
  function todayStr(){ return toDateStr(new Date()); }
  function addDaysStr(baseStr, n){
    var d = new Date(baseStr+"T00:00:00");
    d.setDate(d.getDate()+n);
    return toDateStr(d);
  }
  function diffDays(fromStr, toStr){
    var a = new Date(fromStr+"T00:00:00"), b = new Date(toStr+"T00:00:00");
    return Math.round((b-a)/86400000);
  }
  function dayLabel(dueStr){
    var d = diffDays(todayStr(), dueStr);
    if(d===0) return "Today";
    if(d===1) return "Tomorrow";
    if(d>1 && d<=6) return "In "+d+" Days";
    if(d>6) return "In "+Math.round(d/7)+" Week"+(Math.round(d/7)>1?"s":"");
    return "Overdue";
  }

  /* ---------------- in-memory fallback storage ---------------- */
  var memoryStore = null;
  function safeGet(key){ try{ return localStorage.getItem(key); }catch(e){ return memoryStore; } }
  function safeSet(key, val){ try{ localStorage.setItem(key, val); }catch(e){ memoryStore = val; } }

  /* ---------------- engine ---------------- */
  function SpacedRepetitionEngine(){
    this.state = this._load() || this._seed();
    this._normalize();
    this._save();
  }

  SpacedRepetitionEngine.prototype._load = function(){
    var raw = safeGet(STORAGE_KEY);
    if(!raw) return null;
    try{ return JSON.parse(raw); }catch(e){ return null; }
  };
  /* Notifies an optional sync layer (progress-sync.js) that local state
     changed, so it can push to the server in the background. Purely
     optional — pages that don't load progress-sync.js (or aren't logged
     in) keep working exactly as before, fully local. */
  SpacedRepetitionEngine.prototype._save = function(){
    safeSet(STORAGE_KEY, JSON.stringify(this.state));
    if(window.PROGRESS_SYNC) window.PROGRESS_SYNC.markDirty('sreState');
  };

  /* Build a believable starting dataset covering both difficulty paths:
     some topics fully revised on time, some due today, some recently
     auto-recovered (simulating days the student didn't open the app),
     some scheduled for the future. */
  /* Demo seed data lived here unconditionally before — every brand-new
     signup saw ~124 "completed" topics + fake recovery history they never
     earned. Now gated behind ?demo=1 (or an explicit flag already in
     storage) so real students start clean with an honest empty state;
     the demo/investor view is still one query param away. */
  function demoRequested(){
    try{
      if(new URLSearchParams(window.location.search).get('demo') === '1') return true;
    }catch(e){}
    return safeGet('revisionai_demo_flag_v1') === '1';
  }

  SpacedRepetitionEngine.prototype._seed = function(){
    if(!demoRequested()) return { topics:{}, recoveryLog:[], historicalBaseline:0, idCounter:1000 };
    safeSet('revisionai_demo_flag_v1','1'); // sticky: stay in demo mode across reloads once requested
    var today = todayStr();
    function topic(id, name, subject, difficulty, daysAgo, doneIntervals, source){
      var completedDate = addDaysStr(today, -daysAgo);
      var intervals = PATHS[difficulty];
      var cycles = intervals.map(function(n){
        var dueDate = addDaysStr(completedDate, n);
        var done = doneIntervals.indexOf(n) !== -1;
        return { interval:n, dueDate:dueDate, status: done?"done":"pending", revisedDate: done?dueDate:null };
      });
      return { id:id, name:name, subject:subject, difficulty:difficulty, source:source||"plan", completedDate:completedDate, cycles:cycles };
    }
    var topics = [
      topic("t1","Motion in One Dimension","Physics","hard", 34, [1,3,7,15,30]),
      topic("t2","Atomic Structure","Chemistry","hard", 20, [1,3,7,15]),
      topic("t3","Cell Biology","Biology","hard", 9, [1,3,7]),
      topic("t4","Electrostatics","Physics","hard", 3, [1]),
      topic("t5","Biomolecules","Chemistry","hard", 7, [1,3]),
      topic("t6","Human Physiology","Biology","hard", 1, []),
      topic("t7","Periodic Trends","Chemistry","easy", 50, [3,20,45]),
      topic("t8","Genetics","Biology","easy", 21, [3]),
      topic("t9","Coordination Compounds","Chemistry","easy", 4, []),
      topic("t10","Cell Division","Biology","easy", 2, []),
      topic("t11","Thermodynamics","Chemistry","hard", 6, []),
      topic("t12","Laws of Motion","Physics","hard", 9, []),
      topic("t13","Rotational Motion","Physics","easy", 25, []),
      topic("t14","Plant Physiology","Biology","easy", 48, [3]),
      topic("t15","Chemical Bonding","Chemistry","hard", 10, [])
    ];
    var byId = {};
    topics.forEach(function(t){ byId[t.id] = t; });
    return { topics: byId, recoveryLog: [], historicalBaseline: 104, idCounter: 1000 };
  };

  /* Background pass: silently auto-recover anything overdue and log it
     for transparency. Runs on every engine load — zero student input. */
  SpacedRepetitionEngine.prototype._normalize = function(){
    var today = todayStr();
    var log = this.state.recoveryLog || (this.state.recoveryLog = []);
    Object.keys(this.state.topics).forEach(function(id){
      var t = this.state.topics[id];
      t.cycles.forEach(function(c){
        if(c.status === "pending" && diffDays(c.dueDate, today) > 0){
          /* Surface an overdue revision TODAY so the student can clear the
             backlog immediately, instead of pushing it another day into the
             future. Each missed cycle is logged exactly once (guarded by
             recoveredFrom) so a repeatedly-missed item doesn't flood the
             transparency log on every app open. */
          if(!c.recoveredFrom){
            c.recoveredFrom = c.dueDate;
            log.push({ topicId:t.id, name:t.name, subject:t.subject, missedDate:c.dueDate, recoveredToDate:today, loggedOn:today });
          }
          c.dueDate = today;
        }
      });
    }, this);
    if(log.length > LOG_CAP) log.splice(0, log.length - LOG_CAP);
  };

  /* ---- called when a student marks ANY topic completed for the first time ---- */
  SpacedRepetitionEngine.prototype.markTopicCompleted = function(opts){
    var id = String(opts.id);
    if(this.state.topics[id]) return false; // already scheduled — idempotent
    var difficulty = (opts.difficulty === "easy") ? "easy" : "hard";
    var today = todayStr();
    var cycles = PATHS[difficulty].map(function(n){
      return { interval:n, dueDate: addDaysStr(today, n), status:"pending", revisedDate:null };
    });
    this.state.topics[id] = {
      id:id, name:opts.name, subject:opts.subject||"Physics", difficulty:difficulty,
      source: opts.manual ? "manual" : "plan", completedDate:today, cycles:cycles
    };
    this._save();
    return true;
  };

  /* manual addition is just a completion that didn't come from the plan */
  SpacedRepetitionEngine.prototype.addManualTopic = function(opts){
    var id = "manual-"+(this.state.idCounter++);
    this.markTopicCompleted({ id:id, name:opts.name, subject:opts.subject, difficulty:opts.difficulty, manual:true });
    this._save();
    return id;
  };

  /* ---- mark one due cycle as revised ---- */
  SpacedRepetitionEngine.prototype.markRevisionDone = function(topicId, interval){
    var t = this.state.topics[topicId];
    if(!t) return;
    var c = t.cycles.filter(function(c){ return c.interval===interval; })[0];
    if(!c) return;
    c.status = "done";
    c.revisedDate = todayStr();
    this._save();
  };

  /* ---- remove a topic's entire schedule (e.g. student un-marks a topic
     in the syllabus). Re-marking it later re-creates a fresh schedule via
     markTopicCompleted, anchored to the new completion date. ---- */
  SpacedRepetitionEngine.prototype.removeTopic = function(topicId){
    topicId = String(topicId);
    if(this.state.topics[topicId]){
      delete this.state.topics[topicId];
      this._save();
      return true;
    }
    return false;
  };

  /* ---- revision adherence: of the cycles that have already come due, what
     fraction were revised on time (vs. needing auto-recovery). Returns null
     when there's no revision history yet so callers can fall back. ---- */
  SpacedRepetitionEngine.prototype.getAdherencePct = function(){
    var done = 0, missed = 0;
    Object.keys(this.state.topics).forEach(function(id){
      this.state.topics[id].cycles.forEach(function(c){
        if(c.status === "done") done++;
        else if(c.recoveredFrom) missed++;
      });
    }, this);
    if(done + missed === 0) return null;
    return Math.round(done / (done + missed) * 100);
  };

  /* ---------------- read views (student-facing, no internals leaked) ---------------- */
  SpacedRepetitionEngine.prototype.getDueToday = function(){
    var today = todayStr(), out = [];
    Object.keys(this.state.topics).forEach(function(id){
      var t = this.state.topics[id];
      t.cycles.forEach(function(c){
        if(c.status==="pending" && c.dueDate===today){
          out.push({ topicId:t.id, interval:c.interval, name:t.name, subject:t.subject, source:t.source });
        }
      });
    }, this);
    return out;
  };

  /* recently auto-recovered items, for the "Missed Revision Tracking" view.
     This is now a transparency log, not an action queue — recovery already
     happened automatically by the time the student sees this. */
  SpacedRepetitionEngine.prototype.getMissedTopics = function(daysBack){
    daysBack = daysBack || 2;
    var today = todayStr();
    var seen = {}, out = [];
    (this.state.recoveryLog || []).slice().reverse().forEach(function(entry){
      if(diffDays(entry.loggedOn, today) <= daysBack){
        var key = entry.topicId+"|"+entry.missedDate;
        if(!seen[key]){ seen[key]=true; out.push(entry); }
      }
    });
    return out;
  };

  SpacedRepetitionEngine.prototype.getRecentRecoveryCount = function(daysBack){
    return this.getMissedTopicsGrouped(daysBack==null?3:daysBack).length;
  };

  /* same data, grouped by topic so the UI shows one row per topic
     ("Chemical Bonding — 3 revisions auto-recovered") instead of flooding
     the list with one row per missed cycle. */
  SpacedRepetitionEngine.prototype.getMissedTopicsGrouped = function(daysBack){
    var flat = this.getMissedTopics(daysBack);
    var order = [], groups = {};
    flat.forEach(function(entry){
      if(!groups[entry.topicId]){ groups[entry.topicId] = { topicId:entry.topicId, name:entry.name, subject:entry.subject, count:0 }; order.push(entry.topicId); }
      groups[entry.topicId].count++;
    });
    return order.map(function(id){ return groups[id]; });
  };

  SpacedRepetitionEngine.prototype.getUpcoming = function(maxDays){
    maxDays = maxDays || 14;
    var today = todayStr(), out = [];
    Object.keys(this.state.topics).forEach(function(id){
      var t = this.state.topics[id];
      t.cycles.forEach(function(c){
        if(c.status==="pending"){
          var d = diffDays(today, c.dueDate);
          if(d>0 && d<=maxDays){
            out.push({ topicId:t.id, interval:c.interval, name:t.name, subject:t.subject, dueDate:c.dueDate, days:d, label:dayLabel(c.dueDate) });
          }
        }
      });
    }, this);
    out.sort(function(a,b){ return a.days-b.days; });
    return out;
  };

  SpacedRepetitionEngine.prototype.getUpcomingGrouped = function(maxDays, limitGroups){
    var flat = this.getUpcoming(maxDays);
    var order = [], groups = {}, seenInGroup = {};
    flat.forEach(function(item){
      if(!groups[item.label]){ groups[item.label]=[]; seenInGroup[item.label]={}; order.push(item.label); }
      if(!seenInGroup[item.label][item.topicId]){
        seenInGroup[item.label][item.topicId] = true;
        groups[item.label].push(item);
      }
    });
    var result = order.map(function(label){ return { label:label, topics:groups[label] }; });
    return limitGroups ? result.slice(0,limitGroups) : result;
  };

  SpacedRepetitionEngine.prototype.getCompletedRecent = function(limit){
    limit = limit || 3;
    var done = [];
    Object.keys(this.state.topics).forEach(function(id){
      var t = this.state.topics[id];
      var latest = null;
      t.cycles.forEach(function(c){
        if(c.status==="done" && (!latest || c.revisedDate > latest)) latest = c.revisedDate;
      });
      if(latest) done.push({ topicId:t.id, name:t.name, subject:t.subject, revisedDate:latest, source:t.source });
    }, this);
    done.sort(function(a,b){ return b.revisedDate.localeCompare(a.revisedDate); });
    return done.slice(0, limit);
  };

  SpacedRepetitionEngine.prototype.getTotalCompletedCount = function(){
    var live = 0;
    Object.keys(this.state.topics).forEach(function(id){
      live += this.state.topics[id].cycles.filter(function(c){ return c.status==="done"; }).length;
    }, this);
    return this.state.historicalBaseline + live;
  };

  SpacedRepetitionEngine.prototype.getSummary = function(){
    return { due: this.getDueToday().length, recentlyRecovered: this.getRecentRecoveryCount(3) };
  };

  /* expose a single shared instance + the date helpers used by page scripts */
  window.SRE = new SpacedRepetitionEngine();
  window.SRE_DATES = { todayStr:todayStr, addDaysStr:addDaysStr, diffDays:diffDays, dayLabel:dayLabel };
})();
