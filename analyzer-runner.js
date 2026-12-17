// YNySequence analyzer runner: the time-sliced stepping loop shared by the Web
// Worker (analyzer-worker.js) and the main-thread fallback in analyzer-ui.js.
//
// Messages in:
//   {cmd:"step", start, maxLen, maxValue, bound, runId}
//   {cmd:"start", mode:"walk"|"compare", start, target, maxLen, maxValue, bound,
//    speed: "max" | stepsPerSecond, runId}
//   {cmd:"stop", runId}
// Messages out (carry back runId when given, so the UI can ignore stale jobs):
//   {type:"stepped", current, finished}
//   {type:"started", mode, current, maxLen, speed}
//   {type:"progress", mode, current, steps, elapsedMs, rate}
//   {type:"done", mode, reached, finished, current, steps, elapsedMs, rate, reason}
//   {type:"stopped", mode, current, steps, elapsedMs, rate}
//   {type:"error", message}

(function (root) {
  "use strict";

  var SLICE_MS = 24; // work per slice before yielding to the event loop
  var PROGRESS_MS = 100; // minimum interval between progress messages
  var INNER_BATCH = 64; // steps between clock checks in the unlimited loop

  var now = (typeof performance !== "undefined" && performance.now)
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  function sameSeq(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function makeRunner(engine, emit) {
    var state = null;
    var activeRunId;

    function send(m) {
      if (activeRunId !== undefined) m.runId = activeRunId;
      emit(m);
    }

    function toOpts(msg) {
      var maxValue = msg.maxValue;
      if (maxValue === "" || maxValue === undefined || maxValue === null) maxValue = Infinity;
      else maxValue = Math.floor(Number(maxValue));
      if (!(maxValue >= 1)) maxValue = Infinity;
      var maxLen = Math.floor(Number(msg.maxLen));
      if (!(maxLen >= 1)) maxLen = 1;
      return {
        start: engine.parseSequence(msg.start),
        bound: msg.bound ? engine.parseSequence(msg.bound) : null,
        maxLen: maxLen,
        maxValue: maxValue
      };
    }

    function parseSpeed(s) {
      if (s === "max" || s === "" || s === undefined || s === null) return Infinity;
      var v = Number(s);
      return v > 0 ? v : Infinity;
    }

    function rateOf(s, elapsed) {
      return s.steps * 1000 / Math.max(1, elapsed);
    }

    function clearTimer(s) {
      if (s.timer !== null) {
        clearTimeout(s.timer);
        s.timer = null;
      }
    }

    function stopRun(silent) {
      var s = state;
      if (!s) return null;
      state = null;
      s.stopped = true;
      clearTimer(s);
      if (!silent) {
        var elapsed = now() - s.t0;
        send({
          type: "stopped", mode: s.mode, current: s.walker.current(),
          steps: s.steps, elapsedMs: elapsed, rate: rateOf(s, elapsed)
        });
      }
      return s;
    }

    function finish(s, reached, finished, reason) {
      if (state !== s) return;
      state = null;
      clearTimer(s);
      var elapsed = now() - s.t0;
      send({
        type: "done", mode: s.mode, reached: !!reached, finished: !!finished,
        current: s.walker.current(), steps: s.steps, elapsedMs: elapsed,
        rate: rateOf(s, elapsed), reason: reason || ""
      });
    }

    function schedule(s, delay) {
      if (delay < 0) delay = 0;
      s.timer = setTimeout(function () { s.timer = null; slice(s); }, delay);
    }

    function slice(s) {
      if (state !== s || s.stopped) return;
      try {
        sliceInner(s);
      } catch (err) {
        stopRun(true);
        send({ type: "error", message: String(err && err.message ? err.message : err) });
      }
    }

    function sliceInner(s) {
      var sliceEnd = now() + SLICE_MS;
      var reached = false;
      var finished = false;

      function stepOnce() {
        var n = s.walker.advance();
        if (n === null) { finished = true; return false; }
        s.steps++;
        if (s.mode === "compare" && s.target && sameSeq(n, s.target)) { reached = true; return false; }
        return true;
      }

      if (s.speed === Infinity) {
        // Unlimited: run as many steps as fit in the slice.
        while (now() < sliceEnd && !reached && !finished) {
          var k = 0;
          while (k++ < INNER_BATCH) {
            if (!stepOnce()) break;
          }
        }
      } else {
        // Paced: never run more steps than are due at this speed so far.
        var allowed = Math.floor((now() - s.t0) * s.speed / 1000);
        while (s.steps < allowed && !reached && !finished && now() < sliceEnd) {
          if (!stepOnce()) break;
        }
      }

      if (reached) { finish(s, true, false, "target"); return; }
      if (finished) {
        var why = s.walker.finishedBy ? s.walker.finishedBy() : "end";
        finish(s, false, true, why || "end");
        return;
      }

      var tNow = now();
      if (tNow - s.lastProgress >= PROGRESS_MS) {
        s.lastProgress = tNow;
        var elapsed = tNow - s.t0;
        send({
          type: "progress", mode: s.mode, current: s.walker.current(),
          steps: s.steps, elapsedMs: elapsed, rate: rateOf(s, elapsed)
        });
      }

      var delay = 0;
      if (s.speed !== Infinity) {
        // Wake up when the next step is due (capped so control messages stay
        // responsive; the accumulated budget keeps the average rate exact).
        var due = s.t0 + (s.steps + 1) * 1000 / s.speed;
        delay = due - now();
        if (delay < 0) delay = 0;
        if (delay > 50) delay = 50;
      }
      schedule(s, delay);
    }

    function handle(msg) {
      if (!msg || !msg.cmd) return;
      // A stop naming a different (older) job must not kill the current one.
      if (msg.cmd === "stop" && "runId" in msg && activeRunId !== undefined &&
          msg.runId !== activeRunId) {
        return;
      }
      if ("runId" in msg) activeRunId = msg.runId;
      try {
        if (msg.cmd === "step") {
          stopRun(true);
          var opts = toOpts(msg);
          var walker = engine.makeWalker(opts);
          var next = walker.advance();
          var stepReason = next === null && walker.finishedBy ? walker.finishedBy() : "";
          send({ type: "stepped", current: next, finished: next === null, reason: stepReason });
        } else if (msg.cmd === "start") {
          stopRun(true);
          var o = toOpts(msg);
          var hasTarget = msg.target !== undefined && msg.target !== null &&
            String(msg.target).trim() !== "";
          var target = hasTarget ? engine.parseSequence(msg.target) : null;
          var mode = msg.mode === "compare" ? "compare" : "walk";
          var walker2 = engine.makeWalker(o);
          var s = {
            walker: walker2, mode: mode, target: target,
            speed: parseSpeed(msg.speed),
            steps: 0, t0: now(), lastProgress: now(), timer: null, stopped: false
          };
          state = s;
          send({
            type: "started", mode: mode, current: walker2.current(),
            maxLen: o.maxLen, speed: s.speed === Infinity ? "max" : s.speed
          });
          if (mode === "compare" && target && sameSeq(walker2.current(), target)) {
            finish(s, true, false, "target");
            return;
          }
          schedule(s, 0);
        } else if (msg.cmd === "stop") {
          stopRun(false);
        }
      } catch (err) {
        stopRun(true);
        send({ type: "error", message: String(err && err.message ? err.message : err) });
      }
    }

    return {
      handle: handle,
      isRunning: function () { return state !== null; }
    };
  }

  root.YNyRunner = { makeRunner: makeRunner };
})(typeof window !== "undefined" ? window : globalThis);
