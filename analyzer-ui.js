// UI glue for the YNySequence analyzer.  Runs the stepping engine in a Web
// Worker when possible (so it can do hundreds of thousands of steps per second
// without freezing the page) and falls back to the main thread otherwise.
//
// Every job gets a runId: messages from an older (stopped/superseded) job are
// dropped, so a quick click of +1 / Play / Stop can never corrupt the counters.

(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }

  function fmtInt(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function fmtRate(r) {
    if (!isFinite(r)) return "–";
    if (r >= 1000000) return (r / 1000000).toFixed(2) + "M steps/s";
    if (r >= 1000) return (r / 1000).toFixed(1) + "k steps/s";
    return Math.round(r) + " steps/s";
  }

  function fmtMs(ms) {
    if (ms < 1000) return ms.toFixed(ms < 10 ? 2 : 0) + " ms";
    if (ms < 60000) return (ms / 1000).toFixed(2) + " s";
    return (ms / 60000).toFixed(2) + " min";
  }

  function setStatus(el, text, cls) {
    el.textContent = text || "";
    el.className = "status" + (cls ? " " + cls : "");
  }

  // ---- engine on the main thread (validation + fallback) -----------------

  var mainEngine = window.YNyAnalyzer.makeEngine(window.expand);

  // ---- transport: worker or main-thread fallback ------------------------

  var listeners = [];
  var transport = null;
  var usingWorker = false;

  function dispatch(msg) {
    for (var i = 0; i < listeners.length; i++) listeners[i](msg);
  }

  function createWorker() {
    try {
      var w = new Worker("analyzer-worker.js");
      w.onmessage = function (e) { dispatch(e.data); };
      w.onerror = function () {
        if (!usingWorker) return;
        // Worker failed at runtime (e.g. file:// restrictions): fall back.
        usingWorker = false;
        transport = makeInlineTransport();
        setStatus($("an-status"), "Worker unavailable — running on the main thread.");
      };
      usingWorker = true;
      return {
        post: function (msg) { w.postMessage(msg); }
      };
    } catch (e) {
      return null;
    }
  }

  function makeInlineTransport() {
    var runner = window.YNyRunner.makeRunner(mainEngine, dispatch);
    return {
      post: function (msg) {
        // Defer so callers behave the same as with the worker.
        setTimeout(function () { runner.handle(msg); }, 0);
      }
    };
  }

  function initTransport() {
    transport = createWorker();
    if (!transport) transport = makeInlineTransport();
  }

  // ---- shared state ------------------------------------------------------

  var runCounter = 0;
  var walkJob = null; // runId of the active play/step job
  var cmpJob = null; // runId of the active compare job

  // ---- analyzer walk -----------------------------------------------------

  var walkState = {
    current: [1],
    steps: 0,
    playing: false,
    jobSteps: 0 // steps accounted for the current job id
  };

  function readMaxLen() {
    var n = Math.floor(Number($("an-length").value));
    return n >= 1 ? n : 1;
  }

  function readBound() {
    var raw = $("an-bound").value.trim();
    if (raw === "") return "";
    var seq = window.YNyAnalyzer.parseSequence(raw);
    if (!seq.length || !window.YNyAnalyzer.isLegal(seq)) return "";
    return seq.join(",");
  }

  function readWalkOpts(startArr) {
    return {
      start: (startArr || walkState.current).join(","),
      bound: readBound(),
      maxLen: readMaxLen(),
      valueCap: $("an-valcap").value.trim()
    };
  }

  function renderWalk() {
    $("an-current").textContent = walkState.current.join(",");
    $("an-len-cur").textContent = String(walkState.current.length);
    $("an-steps").textContent = fmtInt(walkState.steps);
  }

  function resetWalk(clearStatus) {
    if (walkState.playing) stopWalk();
    var startSeq = window.YNyAnalyzer.parseSequence($("an-start").value);
    var msg = "";
    if (!startSeq.length) {
      startSeq = [1];
    } else if (!window.YNyAnalyzer.isLegal(startSeq) || !mainEngine.isStandard(startSeq)) {
      msg = "Start is not a standard Y-sequence; using 1.";
      startSeq = [1];
    }
    var maxLen = readMaxLen();
    if (startSeq.length > maxLen) startSeq = startSeq.slice(0, maxLen);
    walkState.current = startSeq;
    walkState.steps = 0;
    walkState.jobSteps = 0;
    walkJob = null;
    renderWalk();
    $("an-rate").textContent = "–";
    if (clearStatus) setStatus($("an-status"), msg, msg ? "error" : "");
  }

  function walkPrecheck() {
    var boundRaw = readBound();
    if (boundRaw === "") return true;
    var boundSeq = window.YNyAnalyzer.parseSequence(boundRaw);
    if (window.YNyAnalyzer.compareLex(walkState.current, boundSeq) > 0) {
      setStatus($("an-status"), "Current sequence is above the max sequence (walk bound).", "error");
      return false;
    }
    return true;
  }

  function stepWalk() {
    if (walkState.playing) stopWalk();
    if (cmpJob !== null) stopCompare();
    if (!walkPrecheck()) return;
    var msg = readWalkOpts();
    msg.cmd = "step";
    msg.runId = ++runCounter;
    walkJob = msg.runId;
    setStatus($("an-status"), "");
    transport.post(msg);
  }

  function stopWalk() {
    walkState.playing = false;
    $("an-play").textContent = "Play";
    transport.post({ cmd: "stop", runId: walkJob });
  }

  function playWalk() {
    if (walkState.playing) { stopWalk(); return; }
    if (cmpJob !== null) stopCompare();
    if (!walkPrecheck()) return;
    walkState.playing = true;
    walkState.jobSteps = 0;
    $("an-play").textContent = "Stop";
    var msg = readWalkOpts();
    msg.cmd = "start";
    msg.mode = "walk";
    msg.speed = $("an-speed").value.trim() || "max";
    msg.runId = ++runCounter;
    walkJob = msg.runId;
    setStatus($("an-status"), "");
    transport.post(msg);
  }

  // ---- compare -----------------------------------------------------------

  function validateCompareInputs() {
    var res = window.YNyAnalyzer.validateCompare(
      $("cmp-start").value, $("cmp-target").value,
      readMaxLen(), mainEngine);
    if (!res.ok) {
      setStatus($("cmp-status"), res.error, "error");
      return null;
    }
    var boundRaw = readBound();
    if (boundRaw !== "") {
      var boundSeq = window.YNyAnalyzer.parseSequence(boundRaw);
      if (window.YNyAnalyzer.compareLex(res.start, boundSeq) > 0) {
        setStatus($("cmp-status"), "Start is above the max sequence (walk bound), so the walk never starts.", "error");
        return null;
      }
      if (window.YNyAnalyzer.compareLex(res.target, boundSeq) > 0) {
        setStatus($("cmp-status"), "Target is above the max sequence (walk bound), so it can never be reached.", "error");
        return null;
      }
    }
    var capRaw = $("an-valcap").value.trim();
    if (capRaw !== "") {
      var cap = Number(capRaw);
      if (isFinite(cap) && cap > 0) {
        var maxTarget = 0;
        for (var i = 0; i < res.target.length; i++) maxTarget = Math.max(maxTarget, res.target[i]);
        if (maxTarget > cap) {
          setStatus($("cmp-status"), "Target has a term above the max value (" + cap + "), so it can never be reached.", "error");
          return null;
        }
      }
    }
    return res;
  }

  function runCompare() {
    var check = validateCompareInputs();
    if (!check) return;
    if (walkState.playing) stopWalk();
    cmpJob = ++runCounter;
    $("cmp-current").textContent = check.start.join(",");
    $("cmp-steps").textContent = "0";
    $("cmp-time").textContent = "0 ms";
    $("cmp-rate").textContent = "–";
    setStatus($("cmp-status"), "Running…");
    transport.post({
      cmd: "start", mode: "compare",
      start: check.start.join(","),
      target: check.target.join(","),
      bound: readBound(),
      maxLen: readMaxLen(),
      valueCap: $("an-valcap").value.trim(),
      speed: $("cmp-speed").value.trim() || "max",
      runId: cmpJob
    });
  }

  function stopCompare() {
    if (cmpJob === null) return;
    transport.post({ cmd: "stop", runId: cmpJob });
  }

  // ---- message handling --------------------------------------------------

  function onMessage(msg) {
    if (!msg || !msg.type) return;
    var isWalk = msg.runId === walkJob;
    var isCmp = msg.runId === cmpJob;
    if (!isWalk && !isCmp) return; // stale job

    if (msg.type === "stepped") {
      if (!isWalk) return;
      if (msg.finished || !msg.current) {
        setStatus($("an-status"), "End of walk: no further sequences.", "done");
        return;
      }
      walkState.current = msg.current;
      walkState.steps++;
      renderWalk();
      return;
    }
    if (msg.type === "started") {
      if (msg.mode === "walk") walkState.jobSteps = 0;
      return;
    }
    if (msg.type === "progress") {
      if (msg.mode === "walk") {
        if (!isWalk) return;
        walkState.current = msg.current;
        walkState.steps += msg.steps - walkState.jobSteps;
        walkState.jobSteps = msg.steps;
        renderWalk();
        $("an-rate").textContent = fmtRate(msg.rate);
      } else {
        if (!isCmp) return;
        $("cmp-current").textContent = msg.current.join(",");
        $("cmp-steps").textContent = fmtInt(msg.steps);
        $("cmp-time").textContent = fmtMs(msg.elapsedMs);
        $("cmp-rate").textContent = fmtRate(msg.rate);
      }
      return;
    }
    if (msg.type === "done") {
      if (msg.mode === "walk") {
        if (!isWalk) return;
        walkState.current = msg.current;
        walkState.steps += msg.steps - walkState.jobSteps;
        walkState.jobSteps = msg.steps;
        walkState.playing = false;
        walkJob = null;
        $("an-play").textContent = "Play";
        renderWalk();
        $("an-rate").textContent = fmtRate(msg.rate);
        if (msg.finished) {
          setStatus($("an-status"), "End of walk: no further sequences.", "done");
        } else {
          setStatus($("an-status"), "Done.");
        }
      } else {
        if (!isCmp) return;
        cmpJob = null;
        $("cmp-current").textContent = msg.current.join(",");
        $("cmp-steps").textContent = fmtInt(msg.steps);
        $("cmp-time").textContent = fmtMs(msg.elapsedMs);
        $("cmp-rate").textContent = fmtRate(msg.rate);
        if (msg.reached) {
          setStatus($("cmp-status"),
            "Reached " + msg.current.join(",") + " after " + fmtInt(msg.steps) +
            " steps in " + fmtMs(msg.elapsedMs) + " (" + fmtRate(msg.rate) + ").", "done");
        } else {
          setStatus($("cmp-status"),
            "Walk ended after " + fmtInt(msg.steps) +
            " steps without reaching the target.", "error");
        }
      }
      return;
    }
    if (msg.type === "stopped") {
      if (msg.mode === "walk") {
        if (!isWalk) return;
        walkState.current = msg.current;
        walkState.steps += msg.steps - walkState.jobSteps;
        walkState.jobSteps = msg.steps;
        walkState.playing = false;
        walkJob = null;
        $("an-play").textContent = "Play";
        renderWalk();
        $("an-rate").textContent = fmtRate(msg.rate);
        setStatus($("an-status"), "Stopped.");
      } else {
        if (!isCmp) return;
        cmpJob = null;
        $("cmp-current").textContent = msg.current.join(",");
        $("cmp-steps").textContent = fmtInt(msg.steps);
        $("cmp-time").textContent = fmtMs(msg.elapsedMs);
        $("cmp-rate").textContent = fmtRate(msg.rate);
        setStatus($("cmp-status"), "Stopped after " + fmtInt(msg.steps) + " steps.");
      }
      return;
    }
    if (msg.type === "error") {
      if (isWalk) {
        walkState.playing = false;
        walkJob = null;
        $("an-play").textContent = "Play";
        setStatus($("an-status"), msg.message, "error");
      }
      if (isCmp) {
        cmpJob = null;
        setStatus($("cmp-status"), msg.message, "error");
      }
    }
  }

  // ---- wiring ------------------------------------------------------------

  function init() {
    listeners.push(onMessage);
    initTransport();
    renderWalk();

    $("an-step").addEventListener("click", stepWalk);
    $("an-play").addEventListener("click", playWalk);
    $("an-reset").addEventListener("click", function () { resetWalk(true); });
    $("an-start").addEventListener("change", function () { resetWalk(true); });
    $("an-bound").addEventListener("change", function () {
      if (walkState.playing) return;
      var raw = $("an-bound").value.trim();
      if (raw !== "" && readBound() === "") {
        setStatus($("an-status"), "Max sequence must be a legal Y-sequence (starts with 1, positive integers); ignoring it.", "error");
      } else {
        setStatus($("an-status"), "");
      }
    });
    $("an-valcap").addEventListener("change", function () {
      if (walkState.playing) return;
      var raw = $("an-valcap").value.trim();
      if (raw !== "" && !(Number(raw) > 0)) {
        setStatus($("an-status"), "Max value must be a positive number; ignoring it.", "error");
      } else {
        setStatus($("an-status"), "");
      }
    });
    $("an-length").addEventListener("change", function () {
      var n = readMaxLen();
      if (walkState.current.length > n) {
        walkState.current = walkState.current.slice(0, n);
        renderWalk();
      }
      if (!walkState.playing) setStatus($("an-status"), "");
    });

    $("cmp-run").addEventListener("click", runCompare);
    $("cmp-stop").addEventListener("click", stopCompare);

    ["cmp-start", "cmp-target", "cmp-speed", "an-length", "an-valcap", "an-bound"].forEach(function (id) {
      $(id).addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          runCompare();
        }
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
