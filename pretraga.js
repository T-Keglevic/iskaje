/*
 * Iskaje: tražilica za OCR tekst starih knjiga (hrvatski, kajkavski, stari pravopis).
 * Bez vanjskih biblioteka. Radi u pregledniku (window.IskajeSearch) i u Nodeu (require).
 * Nastala iz tražilice Kronike kotara Krapina (kronika_search.js, v2).
 *
 * Razine podudaranja (svaka uključuje prethodne):
 *   0  TOČNO      riječ točno kako je otisnuta (velika i mala slova nisu bitna)
 *   1  OBLICI     drugi padeži, sa i bez kvačica, stari i novi pravopis
 *                 (viestnik ~ vjesnik, družtvo ~ društvo, obćina ~ općina, gj/dj ~ đ);
 *                 za knjige u starom pravopisu i sz = s, cs/ch = č, sh = ž, ly = lj, ny = nj, y = j, ſ/f = s
 *   2  OCR        i riječi koje je OCR vjerojatno krivo pročitao (e/o/c, i/l/j/1, m/n/rn, h/b, 1-2 slova)
 *   3  SLOBODNO   i slične riječi općenito (Levenshtein) te pojam unutar spojenih riječi (iRemus)
 *
 * Upit:  krapina   krap*   kr?pina   "gajev dom"   gaj krapina  (sve riječi blizu jedna drugoj)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.IskajeSearch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TOKEN_RE = /[\p{L}\p{N}]+/gu;
  var QUERY_TOKEN_RE = /[\p{L}\p{N}*?ſ]+/gu;
  var WINDOW = 30;            // najveći razmak (u riječima) između riječi upita bez navodnika
  var MAX_SUFFIX = 4;         // koliko slova oblik riječi smije dodati iza osnove
  var ENDINGS = ['ijem', 'ima', 'ama', 'ega', 'oga', 'emu', 'omu', 'iju', 'om', 'em', 'ih', 'im',
                 'oj', 'og', 'ah', 'ov', 'ev', 'a', 'e', 'i', 'o', 'u'];
  var LEVELS = ['točno', 'oblik / pravopis', 'moguća OCR greška', 'približno'];

  // ---------- normalizacija ----------
  function lower(s) { return s.toLowerCase(); }

  // daktilografi su pisali slovo o za nulu i l za jedinicu: 19o2 -> 1902
  function fixNumber(k) {
    if (/\d/.test(k) && /^[0-9ol]+$/.test(k) && (k.match(/\d/g) || []).length >= 2)
      return k.replace(/o/g, '0').replace(/l/g, '1');
    return k;
  }
  function key0(raw) { return fixNumber(lower(raw)); }
  function fold(k) {
    return k.replace(/ſ/g, 's').replace(/đ/g, 'dj').replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '');
  }
  // staro (kajkavsko, mađarsko) pravopisje, npr. Vitezović 1696; k je već bez kvačica
  function oldSpelling(k) {
    if (/^\d+$/.test(k)) return k;
    k = k.replace(/f/g, 's')                     // dugo ſ OCR čita kao f
         .replace(/sz/g, 's').replace(/cz/g, 'c').replace(/cs/g, 'c').replace(/ch/g, 'c')
         .replace(/sh/g, 'z')                    // Shidovski = Židovski, Boshji = Božji
         .replace(/ly/g, 'lj').replace(/ny/g, 'nj').replace(/gy/g, 'dj').replace(/y/g, 'j')
         .replace(/w/g, 'v').replace(/(.)\1/g, '$1')
         .replace(/([^aeiou])er(?=[^aeiou])/g, '$1r');   // slogotvorno r: Hervatsko = Hrvatsko, pervi = prvi
    return k;
  }
  function spelling(k) {
    k = k.replace(/gj/g, 'dj').replace(/ije/g, 'je').replace(/ie/g, 'je')
         .replace(/zt/g, 'st')        // družtvo -> društvo
         .replace(/stn/g, 'sn')       // viestnik -> vjesnik, mjestni -> mjesni
         .replace(/bc/g, 'pc');       // obćina -> općina, uobće -> uopće
    k = k.replace(/^s(?=[bdgz])/, 'z');
    if (k === 'vu') k = 'u';           // kajkavski vu = u
    return k;
  }
  function makeKey1(old) {
    return old ? function (k0) { return spelling(oldSpelling(fold(k0))); }
               : function (k0) { return spelling(fold(k0)); };
  }
  function stem(k) {
    for (var i = 0; i < ENDINGS.length; i++) {
      var e = ENDINGS[i];
      if (k.length - e.length >= 3 && k.slice(-e.length) === e) return k.slice(0, -e.length);
    }
    return k;
  }
  // stopi slova koja OCR brka
  function skel(k) {
    return k.replace(/rn/g, 'm').replace(/[eoc]/g, 'o').replace(/[ilj1]/g, 'i')
            .replace(/m/g, 'n').replace(/h/g, 'b');
  }
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prev = new Array(b.length + 1), cur = new Array(b.length + 1), i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i; var rowMin = i;
      for (j = 1; j <= b.length; j++) {
        var c = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + c);
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      var t = prev; prev = cur; cur = t;
    }
    return prev[b.length];
  }
  // udaljenost između a i najboljeg početka od b koji ostavlja najviše MAX_SUFFIX slova
  function prefixLev(a, b, max) {
    if (b.length < a.length - max || b.length > a.length + max + MAX_SUFFIX) return max + 1;
    var prev = new Array(b.length + 1), cur = new Array(b.length + 1), i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i; var rowMin = i;
      for (j = 1; j <= b.length; j++) {
        var c = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + c);
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      var t = prev; prev = cur; cur = t;
    }
    var best = max + 1;
    for (j = Math.max(0, b.length - MAX_SUFFIX); j <= b.length; j++) if (prev[j] < best) best = prev[j];
    return best;
  }
  function formOf(k, st, q) {
    if (k === q) return true;
    if (st.length < 3 || k.lastIndexOf(st, 0) !== 0) return false;
    var suf = k.slice(st.length);
    return suf.length <= MAX_SUFFIX && (suf === '' || /^[aeiouj]/.test(suf));
  }
  // osnove: Golubovec -> golubovec + golubovc (Golubovca, Golubovcu); Jurjevac -> jurjevc
  function stems(q) {
    var st = stem(q), out = [st];
    if (/[^aeiou][ea]c$/.test(st)) out.push(st.slice(0, -2) + 'c');
    return out;
  }
  function wildcardRe(p) {
    var s = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp('^' + s + '$');
  }
  function looseTol(n) { return n >= 10 ? 2 : n >= 5 ? 1 : 0; }

  // ---------- upit ----------
  function parse(query) {
    var clauses = [], rest = query.replace(/["„“”»«]([^"„“”»«]+)["„“”»«]/g, function (_, ph) {
      var terms = ph.match(QUERY_TOKEN_RE) || [];
      if (terms.length) clauses.push({ phrase: true, terms: terms });
      return ' ';
    });
    (rest.match(QUERY_TOKEN_RE) || []).forEach(function (t) {
      if (t.replace(/[*?]/g, '').length) clauses.push({ phrase: false, terms: [t] });
    });
    return clauses;
  }

  // ---------- indeks jedne knjige ----------
  function create(book) {
    var pages = book.st;
    var key1 = makeKey1(!!book.staro);
    var T = { page: [], line: [], s: [], e: [], line2: [], e2: [], s2: [], k0: [], k1: [] };
    var vocab0 = new Map(), vocab1 = new Map();

    function add(map, k, id) { var a = map.get(k); if (a) a.push(id); else map.set(k, [id]); }

    pages.forEach(function (pg, pi) {
      var lineToks = pg.l.map(function (l) {
        var out = [], m; TOKEN_RE.lastIndex = 0;
        while ((m = TOKEN_RE.exec(l[4]))) out.push([m.index, m.index + m[0].length, m[0]]);
        return out;
      });
      var skipFirst = false;
      for (var li = 0; li < pg.l.length; li++) {
        var text = pg.l[li][4], toks = lineToks[li];
        for (var ti = 0; ti < toks.length; ti++) {
          if (ti === 0 && skipFirst) continue;
          var t = toks[ti], raw = t[2], ln2 = -1, s2 = -1, e2 = -1;
          // riječ rastavljena crticom na kraju retka: spoji s prvom riječi sljedećeg retka
          if (ti === toks.length - 1 && /^[-–¬=«~]$/.test(text.slice(t[1]).trim()) && /\p{L}$/u.test(raw) &&
              li + 1 < pg.l.length && lineToks[li + 1].length &&
              /^\p{Ll}/u.test(lineToks[li + 1][0][2]) && lineToks[li + 1][0][0] <= 2) {
            var n = lineToks[li + 1][0];
            raw = raw + n[2]; ln2 = li + 1; s2 = n[0]; e2 = n[1];
          }
          var id = T.page.length, k0 = key0(raw), k1 = key1(k0);
          T.page.push(pi); T.line.push(li); T.s.push(t[0]); T.e.push(t[1]);
          T.line2.push(ln2); T.s2.push(s2); T.e2.push(e2); T.k0.push(k0); T.k1.push(k1);
          add(vocab0, k0, id); add(vocab1, k1, id);
        }
        skipFirst = T.line2.length > 0 && T.line2[T.line2.length - 1] === li + 1 &&
                    T.page[T.page.length - 1] === pi;
      }
    });

    var keys1 = Array.from(vocab1.keys());
    var skels1 = null;   // gradi se tek kad zatreba (razina 2+)

    // ---------- proširenje pojma: [id riječi, vrsta podudaranja] ----------
    function expandTerm(term, level) {
      var q0 = key0(term), out = [];
      var wild = /[*?]/.test(term);
      if (level === 0) {
        if (wild) {
          var re0 = wildcardRe(q0);
          vocab0.forEach(function (ids, k) { if (re0.test(k)) ids.forEach(function (id) { out.push([id, 0]); }); });
        } else (vocab0.get(q0) || []).forEach(function (id) { out.push([id, 0]); });
        return out;
      }
      var q1 = key1(q0), seen = new Set();
      var re0w = wild ? wildcardRe(q0) : null;
      function take(k, type) {
        if (seen.has(k)) return; seen.add(k);
        vocab1.get(k).forEach(function (id) {
          var t = T.k0[id] === q0 || (re0w && re0w.test(T.k0[id])) ? 0 : type;
          out.push([id, t]);
        });
      }
      if (wild) {
        var re1 = wildcardRe(key1(q0));
        keys1.forEach(function (k) { if (re1.test(k)) take(k, 1); });
        return out;
      }
      var sts = stems(q1), st = sts[0];
      keys1.forEach(function (k) {
        for (var s = 0; s < sts.length; s++) if (formOf(k, sts[s], q1)) { take(k, 1); return; }
      });
      if (level >= 2 && q1.length >= 4) {
        if (!skels1) skels1 = keys1.map(skel);
        // slova koja smiju biti drugačija osim tipičnih zamjena
        var tol = q1.length >= 9 ? 2 : q1.length >= 6 ? 1 : 0, sst = skel(st), sq = skel(q1);
        var ltol = looseTol(q1.length);
        for (var i = 0; i < keys1.length; i++) {
          var k = keys1[i];
          if (seen.has(k) || k.length < 3) continue;
          var sk = skels1[i], suf = sk.slice(sst.length);
          var confusionOnly = sk === sq || (sst.length >= 3 && sk.lastIndexOf(sst, 0) === 0 &&
                              suf.length <= MAX_SUFFIX && (suf === '' || /^[aoiu]/.test(suf)));
          if (confusionOnly) { take(k, 2); continue; }
          // prave izmjene: samo za rijetke riječi - česta riječ je druga riječ, a ne OCR greška
          if (tol > 0 && vocab1.get(k).length <= 3 &&
              ((sk.length >= sst.length && prefixLev(sst, sk, tol) <= tol) || lev(sq, sk, tol) <= tol)) { take(k, 2); continue; }
          if (level >= 3) {
            // slobodno: slične riječi bez obzira na čestoću, i pojam unutar spojene riječi
            if (ltol > 0 && (lev(q1, k, ltol) <= ltol || (st.length >= 5 && lev(st, stem(k), ltol) <= ltol))) take(k, 3);
            else if (q1.length >= 5 && k.length > q1.length && k.indexOf(st.length >= 4 ? st : q1) >= 0) take(k, 3);
          }
        }
      }
      return out;
    }

    // pojavljivanja jedne skupine: [prvi id, zadnji id, vrsta]
    function clauseOccurrences(cl, level) {
      var lists = cl.terms.map(function (t) {
        var m = new Map(); expandTerm(t, level).forEach(function (x) {
          var prev = m.get(x[0]); if (prev === undefined || x[1] < prev) m.set(x[0], x[1]);
        });
        return m;
      });
      var occ = [];
      lists[0].forEach(function (type, id) {
        var worst = type, ok = true;
        for (var j = 1; j < lists.length; j++) {
          var nid = id + j, tt = lists[j].get(nid);
          if (tt === undefined || T.page[nid] !== T.page[id]) { ok = false; break; }
          if (tt > worst) worst = tt;
        }
        if (ok) occ.push([id, id + lists.length - 1, worst]);
      });
      occ.sort(function (a, b) { return a[0] - b[0]; });
      return occ;
    }

    function nearest(occ, id) {
      var lo = 0, hi = occ.length - 1;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (occ[mid][0] < id) lo = mid + 1; else hi = mid; }
      var best = null, bd = Infinity;
      [lo - 1, lo].forEach(function (i) {
        if (i >= 0 && i < occ.length) { var d = Math.abs(occ[i][0] - id); if (d < bd) { bd = d; best = occ[i]; } }
      });
      return best ? { o: best, d: bd } : null;
    }
    // najbliže pojavljivanje na istoj stranici (za "bilo gdje na stranici")
    function samePage(occ, id) {
      var p = T.page[id], best = null, bd = Infinity;
      for (var i = 0; i < occ.length; i++) {
        if (T.page[occ[i][0]] !== p) continue;
        var d = Math.abs(occ[i][0] - id); if (d < bd) { bd = d; best = occ[i]; }
      }
      return best ? { o: best, d: bd } : null;
    }

    function search(query, level, opts) {
      opts = opts || {};
      var clauses = parse(query);
      if (!clauses.length) return { hits: [], clauses: clauses };
      var occs = clauses.map(function (c) { return clauseOccurrences(c, level); });
      var order = occs.map(function (o, i) { return i; }).sort(function (a, b) { return occs[a].length - occs[b].length; });
      var anchor = occs[order[0]], hits = [];
      var anywhere = !!opts.anywhere;
      anchor.forEach(function (a) {
        var spans = [[a[0], a[1], a[2]]], type = a[2], dist = 0;
        for (var j = 1; j < order.length; j++) {
          var n = anywhere ? samePage(occs[order[j]], a[0]) : nearest(occs[order[j]], a[0]);
          if (!n || (!anywhere && n.d > WINDOW) || T.page[n.o[0]] !== T.page[a[0]]) return;
          spans.push([n.o[0], n.o[1], n.o[2]]); dist += n.d; if (n.o[2] > type) type = n.o[2];
        }
        spans.sort(function (x, y) { return x[0] - y[0]; });
        hits.push({ page: T.page[a[0]], spans: spans, type: type, dist: dist, first: spans[0][0] });
      });
      var seen = new Set();
      hits = hits.filter(function (h) {
        var k = h.spans.map(function (s) { return s[0]; }).join(',');
        if (seen.has(k)) return false; seen.add(k); return true;
      });
      hits.sort(function (a, b) { return a.first - b.first; });
      return { hits: hits, clauses: clauses };
    }

    // ---------- pomoćne funkcije za prikaz ----------
    function groupByPage(hits) {
      var map = new Map();
      hits.forEach(function (h) {
        var g = map.get(h.page);
        if (!g) { g = { page: h.page, hits: [], best: 9, first: h.first }; map.set(h.page, g); }
        g.hits.push(h); if (h.type < g.best) g.best = h.type;
      });
      var groups = Array.from(map.values());
      groups.forEach(function (g) {
        g.counts = [0, 0, 0, 0]; g.hits.forEach(function (h) { g.counts[h.type]++; });
      });
      groups.sort(function (a, b) { return a.first - b.first; });
      return groups;
    }

    function tokenRanges(id, type, acc) {
      (acc[T.line[id]] = acc[T.line[id]] || []).push([T.s[id], T.e[id], type]);
      if (T.line2[id] >= 0) (acc[T.line2[id]] = acc[T.line2[id]] || []).push([T.s2[id], T.e2[id], type]);
    }

    // {redak: [[početak, kraj, vrsta], ...]} za sve pogotke na stranici
    function marksForHits(hits) {
      var acc = {};
      hits.forEach(function (h) {
        h.spans.forEach(function (sp) { for (var id = sp[0]; id <= sp[1]; id++) tokenRanges(id, sp[2], acc); });
      });
      Object.keys(acc).forEach(function (li) {
        var r = acc[li].sort(function (a, b) { return a[0] - b[0] || a[2] - b[2]; }), out = [];
        r.forEach(function (x) {
          var last = out[out.length - 1];
          if (last && x[0] <= last[1]) { last[1] = Math.max(last[1], x[1]); last[2] = Math.min(last[2], x[2]); }
          else out.push(x.slice());
        });
        acc[li] = out;
      });
      return acc;
    }

    function hitLines(h) {
      var ls = [];
      h.spans.forEach(function (sp) {
        for (var id = sp[0]; id <= sp[1]; id++) { ls.push(T.line[id]); if (T.line2[id] >= 0) ls.push(T.line2[id]); }
      });
      return ls;
    }

    // prozori konteksta: [{from, to, hitLine}], spojeni kad se dodiruju
    function snippetWindows(group, ctx) {
      var w = [];
      group.hits.forEach(function (h) {
        var ls = hitLines(h), a = Math.min.apply(null, ls), b = Math.max.apply(null, ls);
        w.push([Math.max(0, a - ctx), Math.min(pages[group.page].l.length - 1, b + ctx), a]);
      });
      w.sort(function (x, y) { return x[0] - y[0]; });
      var out = [];
      w.forEach(function (x) {
        var last = out[out.length - 1];
        if (last && x[0] <= last.to + 1) last.to = Math.max(last.to, x[1]);
        else out.push({ from: x[0], to: x[1], hitLine: x[2] });
      });
      return out;
    }

    // pravokutnik dijela retka [s, e) u udjelima snimke (0-1)
    function rangeRect(pi, li, s, e) {
      var l = pages[pi].l[li], text = l[4], k = 10000;
      var x = l[0] / k, y = l[1] / k, w = l[2] / k, h = l[3] / k;
      var boxes = l[5];
      if (boxes && boxes.length) {
        // riječi su odvojene jednim razmakom, istim redom kao okviri
        var wi = 0, ws = 0;
        for (var i = 0; i < s && i < text.length; i++) if (text[i] === ' ') { wi++; ws = i + 1; }
        var we = text.indexOf(' ', ws); if (we < 0) we = text.length;
        var wi2 = wi, ws2 = ws, we2 = we;
        for (i = s; i < e && i < text.length; i++) if (text[i] === ' ') { wi2++; ws2 = i + 1; }
        we2 = text.indexOf(' ', ws2); if (we2 < 0) we2 = text.length;
        if (2 * wi2 + 1 < boxes.length) {
          var bx = boxes[2 * wi] / k, bw = boxes[2 * wi + 1] / k;
          var bx2 = boxes[2 * wi2] / k, bw2 = boxes[2 * wi2 + 1] / k;
          // unutar riječi razmjerno broju slova (npr. "Erdödy" u "Erdödy-ja")
          var x0 = bx + bw * (s - ws) / Math.max(1, we - ws);
          var x1 = bx2 + bw2 * (e - ws2) / Math.max(1, we2 - ws2);
          return { x: x0, y: y, w: Math.max(0.004, x1 - x0), h: h };
        }
      }
      // bez okvira riječi (strojopis Kronike): razmjerno broju znakova u retku
      var n = Math.max(1, text.length);
      return { x: x + w * s / n, y: y, w: Math.max(0.004, w * (e - s) / n), h: h };
    }
    // pravokutnici svih riječi jednog pogotka
    function hitRects(h) {
      var out = [];
      h.spans.forEach(function (sp) {
        for (var id = sp[0]; id <= sp[1]; id++) {
          out.push({ r: rangeRect(T.page[id], T.line[id], T.s[id], T.e[id]), line: T.line[id], type: sp[2] });
          if (T.line2[id] >= 0) out.push({ r: rangeRect(T.page[id], T.line2[id], T.s2[id], T.e2[id]), line: T.line2[id], type: sp[2] });
        }
      });
      return out;
    }

    // najbliže zaglavlje novina iznad retka (ista snimka, inače do 4 snimke unatrag) - Kronika
    function headerFor(pageIdx, line) {
      for (var p = pageIdx; p >= 0 && p >= pageIdx - 4; p--) {
        var hd = pages[p].hd; if (!hd) continue;
        for (var i = hd.length - 1; i >= 0; i--)
          if (p < pageIdx || hd[i][0] <= line) return { text: hd[i][1], page: p };
      }
      return null;
    }

    return {
      book: book, pages: pages, tokenCount: T.page.length, vocabSize: vocab1.size,
      search: search, groupByPage: groupByPage, marksForHits: marksForHits, hitLines: hitLines,
      snippetWindows: snippetWindows, headerFor: headerFor, hitRects: hitRects, rangeRect: rangeRect,
      _debug: { T: T, expandTerm: expandTerm, key1: key1 }
    };
  }

  return { create: create, parse: parse, key0: key0, makeKey1: makeKey1, stem: stem, skel: skel, LEVELS: LEVELS };
});
