// YNySequence analyzer: walks the standard Y-sequences in the canonical
// (lexicographic) order of the Y-sequence notation, bounded by a maximum
// sequence and a maximum number of terms.
//
// A sequence is standard when it is reachable from a seed (1,k) by expansions
// and by taking prefixes. For a standard prefix p the allowed next terms are
// exactly 1..M(p), where M(p) is the largest term that keeps p standard and
// below the seed. M(p) is found by descending from the seed with expand():
// expand with the smallest bracket that reaches the needed length, then cut
// just after the first term where the result differs from p (if it is larger).
// This matches the canonical order:
//   1, 1,1, 1,1,1, 1,1,1,1, 1,2, 1,2,1, ... 1,2,4,8, 1,3

(function (root) {
  "use strict";

  // ---- sequence helpers -------------------------------------------------

  function parseSequence(s) {
    if (Array.isArray(s)) return s.slice();
    var t = String(s).replace(/\s+/g, "");
    if (t === "") return [];
    return t.split(",").map(Number);
  }

  function sequenceToString(a) {
    return a.join(",");
  }

  // Lexicographic order on sequences of positive integers; a proper prefix is
  // smaller, matching the Y-sequence canonical order.
  function compareLex(a, b) {
    var n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) {
      if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return a.length - b.length;
  }

  function isLegal(a) {
    if (a.length === 0) return true;
    if (a[0] !== 1) return false;
    for (var i = 0; i < a.length; i++) {
      if (!(a[i] >= 1) || a[i] !== Math.floor(a[i])) return false;
    }
    return true;
  }

  function keyOf(a) {
    return a.join(",");
  }

  // ---- engine -----------------------------------------------------------

  // expandFn(sequenceString, n, stringify) -> string: expand from script.js
  function makeEngine(expandFn) {
    var expandMemo = new Map();
    var Mcache = new Map();
    var CACHE_CAP = 200000;

    function cacheSet(map, key, value) {
      if (map.size >= CACHE_CAP) map.clear();
      map.set(key, value);
    }

    function expandArr(a, n, maxLen) {
      var key = keyOf(a) + "|" + n;
      var v = expandMemo.get(key);
      if (v === undefined) {
        var r;
        try {
          r = expandFn(keyOf(a), n, true);
        } catch (e) {
          r = "";
        }
        v = r === "" ? [] : String(r).split(",").map(Number);
        cacheSet(expandMemo, key, v);
      }
      if (maxLen && v.length > maxLen) return v.slice(0, maxLen);
      return v;
    }

    // expand cur with the smallest n whose result reaches needLen terms.
    function expandTo(cur, needLen) {
      var e1 = expandArr(cur, 1, needLen);
      if (e1.length >= needLen) return e1;
      var e2 = expandArr(cur, 2, needLen + 4);
      var k = e2.length - e1.length;
      if (!(k > 0)) return e2;
      var n = 2 + Math.ceil((needLen - e2.length) / k);
      if (n < 2) n = 2;
      var e = expandArr(cur, n, needLen);
      var guard = 0;
      while (e.length < needLen && guard++ < 100) {
        n++;
        e = expandArr(cur, n, needLen);
      }
      return e;
    }

    // Largest allowed next term after prefix p; null if none (p is not a
    // standard prefix), Infinity when unbounded (p = [1]).
    function maxNext(p) {
      if (p.length === 0) return 1;
      if (p.length === 1) return Infinity;
      var key = keyOf(p);
      var hit = Mcache.get(key);
      if (hit !== undefined) return hit;
      // A sequence with second term k lives below the seed (1, k+1).
      var cur = [1, p[1] + 1];
      var needLen = p.length + 1;
      var res = null;
      for (var step = 0; step < 200; step++) {
        var e = expandTo(cur, needLen);
        var i = 0;
        while (i < e.length && i < p.length && e[i] === p[i]) i++;
        if (i < e.length && i < p.length) {
          if (e[i] < p[i]) { res = null; break; }
          cur = e.slice(0, i + 1);
          continue;
        }
        res = e.length >= needLen ? e[p.length] : null;
        break;
      }
      cacheSet(Mcache, key, res);
      return res;
    }

    function isStandard(s) {
      var a = parseSequence(s);
      if (!isLegal(a)) return false;
      if (a.length <= 1) return true;
      var m = maxNext(a.slice(0, -1));
      return m !== null && a[a.length - 1] <= m;
    }

    // ---- walker (stack based, O(1) per step amortized) ------------------

    // opts: {start, bound, maxLen, valueCap}
    //   start: sequence string/array (must be standard), default "1"
    //   bound: sequence string/array or null; the walk never leaves <= bound
    //   maxLen: maximum number of terms (>= 1)
    //   valueCap: maximum allowed term value (Infinity for none)
    function makeWalker(opts) {
      opts = opts || {};
      var maxLen = opts.maxLen > 0 ? Math.floor(opts.maxLen) : 1;
      var bound = opts.bound ? parseSequence(opts.bound) : null;
      var valueCap = opts.valueCap > 0 ? opts.valueCap : Infinity;
      var start = opts.start ? parseSequence(opts.start) : [1];
      if (start.length === 0) start = [1];
      if (start.length > maxLen) start = start.slice(0, maxLen);

      var path = [];
      var Ms = [];
      for (var i = 0; i < start.length; i++) {
        path.push(start.slice(0, i + 1));
        Ms.push(undefined);
      }
      var finished = false;
      var steps = 0;

      function withinBound(a) {
        return !bound || compareLex(a, bound) <= 0;
      }

      function advance() {
        if (finished) return null;
        var d = path.length - 1;
        var cur = path[d];
        // 1. descend: append the smallest allowed term (always 1)
        if (cur.length < maxLen) {
          var child = cur.concat([1]);
          if (withinBound(child)) {
            path.push(child);
            Ms.push(undefined);
            steps++;
            return child;
          }
        }
        // 2. next sibling, backtracking as needed
        var level = d;
        while (level >= 1) {
          var seq = path[level];
          var parent = path[level - 1];
          var mp = Ms[level - 1];
          if (mp === undefined) {
            mp = maxNext(parent);
            Ms[level - 1] = mp;
          }
          var nv = seq[seq.length - 1] + 1;
          if (mp !== null && nv <= mp && nv <= valueCap) {
            var sib = parent.concat([nv]);
            if (withinBound(sib)) {
              path.length = level;
              Ms.length = level;
              path.push(sib);
              Ms.push(undefined);
              steps++;
              return sib;
            }
            // sib is past the bound: larger siblings are too, keep climbing
          }
          level--;
        }
        finished = true;
        return null;
      }

      return {
        current: function () { return path[path.length - 1].slice(); },
        currentRef: function () { return path[path.length - 1]; },
        steps: function () { return steps; },
        finished: function () { return finished; },
        advance: advance,
        maxNext: maxNext,
        withinBound: withinBound
      };
    }

    return {
      expandArr: expandArr,
      expandTo: expandTo,
      maxNext: maxNext,
      makeWalker: makeWalker,
      isStandard: isStandard,
      isLegal: isLegal,
      parseSequence: parseSequence,
      sequenceToString: sequenceToString,
      compareLex: compareLex,
      clearCaches: function () { expandMemo.clear(); Mcache.clear(); }
    };
  }

  // Validates a compare job and returns {ok, error, start, target}.
  function validateCompare(startStr, targetStr, maxLen, engine) {
    var start = parseSequence(startStr);
    var target = parseSequence(targetStr);
    if (maxLen === null || !(maxLen >= 1) || maxLen !== Math.floor(maxLen)) {
      return { ok: false, error: "Length must be a positive integer." };
    }
    if (!start.length) return { ok: false, error: "Start must be a Y-sequence like 1 or 1,2." };
    if (!target.length) return { ok: false, error: "Target must be a Y-sequence like 1,3." };
    if (!isLegal(start)) return { ok: false, error: "Start must start with 1 and contain positive integers only." };
    if (!isLegal(target)) return { ok: false, error: "Target must start with 1 and contain positive integers only." };
    if (!engine.isStandard(start)) return { ok: false, error: "Start is not a standard Y-sequence." };
    if (!engine.isStandard(target)) return { ok: false, error: "Target is not a standard Y-sequence." };
    if (start.length > maxLen) {
      return { ok: false, error: "Start has more terms than the length setting (" + maxLen + ")." };
    }
    if (target.length > maxLen) {
      return { ok: false, error: "Target has more terms than the length setting (" + maxLen + "), so it can never be reached." };
    }
    if (compareLex(start, target) > 0) {
      return { ok: false, error: "Target is before Start in the sequence order." };
    }
    return { ok: true, start: start, target: target };
  }

  // Small self-check: walks 1..1,3 at length 4 (26 sequences, 25 steps) and
  // checks the max-next-term values for a few prefixes.  Returns true if all
  // assertions hold.
  function selfTest(engine) {
    var bound = [1, 3];
    var w = engine.makeWalker({ start: [1], bound: bound, maxLen: 4 });
    var list = [w.current().join(",")];
    var s;
    while ((s = w.advance())) list.push(s.join(","));
    var expected = [
      "1", "1,1", "1,1,1", "1,1,1,1", "1,2", "1,2,1", "1,2,1,1", "1,2,1,2",
      "1,2,2", "1,2,2,1", "1,2,2,2", "1,2,3", "1,2,3,1", "1,2,3,2", "1,2,3,3",
      "1,2,3,4", "1,2,4", "1,2,4,1", "1,2,4,2", "1,2,4,3", "1,2,4,4", "1,2,4,5",
      "1,2,4,6", "1,2,4,7", "1,2,4,8", "1,3"
    ];
    if (list.join(" ") !== expected.join(" ")) return false;
    var checks = [
      [[1, 2], 4], [[1, 3], 9], [[1, 2, 4], 8], [[1, 2, 4, 7], 11],
      [[1, 2, 4, 8], 16], [[1, 2, 1, 2], 1], [[1, 3, 3], 3]
    ];
    for (var i = 0; i < checks.length; i++) {
      if (engine.maxNext(checks[i][0]) !== checks[i][1]) return false;
    }
    return true;
  }

  root.YNyAnalyzer = {
    parseSequence: parseSequence,
    sequenceToString: sequenceToString,
    compareLex: compareLex,
    isLegal: isLegal,
    makeEngine: makeEngine,
    validateCompare: validateCompare,
    selfTest: selfTest
  };
})(typeof window !== "undefined" ? window : globalThis);
