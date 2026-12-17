// YNySequence analyzer: walks the standard Y-sequences in the canonical
// (lexicographic) order of the Y-sequence notation, bounded by a maximum
// sequence, a maximum number of terms and a maximum value.
//
// A sequence is standard when it is reachable from a seed (1,k) by expansions
// and by taking prefixes. For a standard prefix p the allowed next terms are
// exactly 1..M(p), where M(p) is the largest term that keeps p standard and
// below the seed. Let succ(p) be the next sequence after p at the same depth
// in the canonical order: if p = q+[v] and v < M(q) then succ(p) = q+[v+1],
// otherwise succ(p) = succ(q). Expanding succ(p) with the smallest bracket
// that reaches len(p)+1 terms gives M(p) as its (len(p)+1)-th term:
//
//   M(p) = expandTo(succ(p), len(p) + 1)[len(p)]        (p != [1])
//
// This matches the canonical order:
//   1, 1,1, 1,1,1, 1,1,1,1, 1,2, 1,2,1, ... 1,2,4,8, 1,3
//
// "Max value" V bounds the walk at the first sequence in that order which
// contains the term V (e.g. V = 4, length >= 4 -> 1,2,3,4); the walk stops when
// such a sequence is reached.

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

  // ---- engine -----------------------------------------------------------

  // expandFn(sequenceString, n, stringify) -> string: expand from script.js
  function makeEngine(expandFn) {
    var expandMemo = new Map(); // "seq|n" -> array
    var lengthMemo = new Map(); // "seq|needLen" -> array (>= needLen terms)
    var Mcache = new Map();     // "seq" -> M
    var CACHE_CAP = 300000;

    function cacheSet(map, key, value) {
      if (map.size >= CACHE_CAP) map.clear();
      map.set(key, value);
    }

    function expandArrKey(key, n) {
      var mk = key + "|" + n;
      var v = expandMemo.get(mk);
      if (v === undefined) {
        var r;
        try {
          r = expandFn(key, n, true);
        } catch (e) {
          r = "";
        }
        v = r === "" ? [] : String(r).split(",").map(Number);
        cacheSet(expandMemo, mk, v);
      }
      return v;
    }

    function expandArr(a, n) {
      return expandArrKey(a.join(","), n);
    }

    // expand seq with the smallest n whose result has at least needLen terms
    function expandToKey(key, needLen) {
      var lk = key + "|" + needLen;
      var hit = lengthMemo.get(lk);
      if (hit !== undefined) return hit;
      var e = expandArrKey(key, 1);
      if (e.length < needLen) {
        var e2 = expandArrKey(key, 2);
        var k = e2.length - e.length;
        if (k > 0) {
          var n = 2 + Math.ceil((needLen - e2.length) / k);
          if (n < 2) n = 2;
          e = expandArrKey(key, n);
          var guard = 0;
          while (e.length < needLen && guard++ < 100) {
            n++;
            e = expandArrKey(key, n);
          }
        } else {
          e = e2;
        }
      }
      cacheSet(lengthMemo, lk, e);
      return e;
    }

    function expandTo(a, needLen) {
      return expandToKey(a.join(","), needLen);
    }

    // Largest allowed next term after prefix p; null if none (p is not a
    // standard prefix), Infinity when unbounded (p = [1]).
    function maxNext(p) {
      if (p.length === 0) return 1;
      if (p.length === 1) return Infinity;
      var key = p.join(",");
      var hit = Mcache.get(key);
      if (hit !== undefined) return hit;
      var d = p.length;
      var res = null;
      var a = d;
      while (a >= 2) {
        var mq = a - 1 === 1 ? Infinity : maxNext(p.slice(0, a - 1));
        if (mq === null) { res = null; break; }
        var v = p[a - 1];
        if (v < mq) {
          var succKey = p.slice(0, a - 1).join(",") + "," + (v + 1);
          var e = expandToKey(succKey, d + 1);
          res = e.length > d ? e[d] : null;
          break;
        }
        a--;
      }
      if (a < 2) res = null;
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

    // ---- walker (flat buffer, O(1) per step amortized) ------------------

    // opts: {start, bound, maxLen, maxValue}
    //   start: sequence string/array (must be standard), default "1"
    //   bound: sequence string/array or null; the walk never leaves <= bound
    //   maxLen: maximum number of terms (>= 1)
    //   maxValue: the walk stops at the first sequence containing this term
    //             (Infinity/null for none)
    function makeWalker(opts) {
      opts = opts || {};
      var maxLen = opts.maxLen > 0 ? Math.floor(opts.maxLen) : 1;
      var bound = opts.bound ? parseSequence(opts.bound) : null;
      var maxValue = opts.maxValue;
      if (maxValue === undefined || maxValue === null || maxValue === "") {
        maxValue = Infinity;
      } else {
        maxValue = Math.floor(Number(maxValue));
        if (!(maxValue >= 1)) maxValue = Infinity;
      }
      var start = opts.start ? parseSequence(opts.start) : [1];
      if (start.length === 0) start = [1];
      if (start.length > maxLen) start = start.slice(0, maxLen);

      var seq = new Array(maxLen);
      var depth = 0;
      var Ms = new Array(maxLen + 1); // Ms[d] = M(prefix of length d)
      var keys = new Array(maxLen + 1); // keys[d] = key of prefix of length d
      keys[0] = "";
      for (var i = 0; i < start.length; i++) {
        seq[i] = start[i];
        keys[i + 1] = i === 0 ? String(start[i]) : keys[i] + "," + start[i];
      }
      depth = start.length;

      var finished = false;
      var finishReason = "";
      var steps = 0;

      // M of the current prefix of length d
      function mOf(d) {
        if (d <= 1) return d === 0 ? 1 : Infinity;
        var cached = Ms[d];
        if (cached !== undefined) return cached;
        var res = null;
        var a = d;
        while (a >= 2) {
          var mq = mOf(a - 1);
          if (mq === null) { res = null; break; }
          var v = seq[a - 1];
          if (v < mq) {
            var e = expandToKey(keys[a - 1] + "," + (v + 1), d + 1);
            res = e.length > d ? e[d] : null;
            break;
          }
          a--;
        }
        Ms[d] = res;
        return res;
      }

      function withinBound(len) {
        if (!bound) return true;
        var n = len < bound.length ? len : bound.length;
        for (var j = 0; j < n; j++) {
          var x = seq[j], y = bound[j];
          if (x !== y) return x < y;
        }
        return len <= bound.length;
      }

      function hasValue(V) {
        for (var j = 0; j < depth; j++) if (seq[j] === V) return true;
        return false;
      }

      function advance() {
        if (finished) return null;
        if (maxValue !== Infinity && hasValue(maxValue)) {
          finished = true;
          finishReason = "maxvalue";
          return null;
        }
        // 1. descend: append the smallest allowed term (always 1)
        if (depth < maxLen) {
          seq[depth] = 1;
          if (withinBound(depth + 1)) {
            depth++;
            keys[depth] = depth === 1 ? "1" : keys[depth - 1] + ",1";
            Ms[depth] = undefined;
            steps++;
            return seq.slice(0, depth);
          }
        }
        // 2. next sibling, backtracking as needed
        var level = depth;
        while (level >= 2) {
          var mp = mOf(level - 1);
          var nv = seq[level - 1] + 1;
          if (mp !== null && nv <= mp) {
            var old = seq[level - 1];
            seq[level - 1] = nv;
            if (withinBound(level)) {
              depth = level;
              keys[depth] = keys[depth - 1] + "," + nv;
              Ms[depth] = undefined;
              steps++;
              return seq.slice(0, depth);
            }
            seq[level - 1] = old;
            // past the bound: larger siblings are too, keep climbing
          }
          level--;
        }
        finished = true;
        finishReason = "end";
        return null;
      }

      return {
        current: function () { return seq.slice(0, depth); },
        currentRef: function () { return seq.slice(0, depth); },
        steps: function () { return steps; },
        finished: function () { return finished; },
        finishedBy: function () { return finishReason; },
        advance: advance,
        maxNext: maxNext,
        withinBound: function (a) { return !bound || compareLex(a, bound) <= 0; }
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
      clearCaches: function () {
        expandMemo.clear();
        lengthMemo.clear();
        Mcache.clear();
      }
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
    // Max value 4 at length 5 stops at the first sequence containing 4.
    var w2 = engine.makeWalker({ start: [1], maxLen: 5, maxValue: 4 });
    var cur = w2.current();
    var steps = 0;
    var n;
    while ((n = w2.advance())) { cur = n; steps++; }
    if (cur.join(",") !== "1,2,3,4" || steps !== 30) return false;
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
