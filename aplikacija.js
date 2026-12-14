/* Iskaje: sučelje tražilice. Podaci: data/*.js (window.ISKAJE_KNJIGE), tražilica: pretraga.js */
'use strict';
(function () {
  const $ = id => document.getElementById(id);
  const BATCH = 20;            // kartica po "Prikaži još"
  const MAX_SNIPPETS = 3;      // isječaka po kartici
  const LABEL = ['točno', 'oblik / pravopis', 'moguća OCR greška', 'približno'];

  const books = (window.ISKAJE_KNJIGE || []).slice().sort((a, b) => (+a.godina) - (+b.godina));
  const byId = new Map(books.map(b => [b.id, b]));
  const engines = new Map();
  const state = { query: '', level: 1, sort: 'knjiga', ctx: 1, any: false, on: new Set(books.map(b => b.id)),
                  groups: [], shown: 0, counts: null, hitsByPage: new Map() };
  const view = { book: null, idx: -1, zoom: 1, hits: [], hitPos: -1, returnFocus: null };

  // ---------- pomoćne ----------
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function plural(n, one, few, many) {
    const d = n % 10, h = n % 100;
    if (d === 1 && h !== 11) return one;
    if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return few;
    return many;
  }
  const pageLabel = pg => pg.p ? 'str. ' + pg.p : 'snimka ' + pg.n;
  const pageRef = (b, pg) => pg.p ? 'str. ' + pg.p : (b.izvor && b.izvor.url ? 'nepaginirana stranica' : 'fotografija ' + pg.n + ', bez broja stranice');
  const imgSrc = (b, pg) => 'slike/' + b.dir + '/' + encodeURIComponent(pg.f);
  const mono = b => b.id === 'kronika';   // strojopis: isti razmak slova
  function citeFor(b, pg) {
    let t = b.citat.replace('{str}', pageRef(b, pg));
    if (b.izvor && b.izvor.url) t += ` Digitalne zbirke NSK, snimka ${pg.n}: ${b.izvor.url}`;
    return t;
  }
  function renderLine(text, marks) {
    let out = '', pos = 0;
    (marks || []).forEach(m => {
      out += esc(text.slice(pos, m[0])) + `<mark class="t${m[2]}" title="${LABEL[m[2]]}">` + esc(text.slice(m[0], m[1])) + '</mark>';
      pos = m[1];
    });
    return out + esc(text.slice(pos));
  }
  // retke spoji u tekst za citat: crtica na kraju retka + malo slovo = rastavljena riječ
  function joinLines(lines) {
    let out = '';
    lines.forEach(t => {
      t = t.trim();
      if (!out) { out = t; return; }
      if (/\p{L}[-¬–]$/u.test(out) && /^\p{Ll}/u.test(t)) out = out.slice(0, -1) + t;
      else out += ' ' + t;
    });
    return out;
  }
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600);
  }
  function copyText(text, msg) {
    const done = () => toast(msg || 'Kopirano');
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
    function fallback() {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { prompt('Kopirajte:', text); }
      ta.remove();
    }
  }
  function quoteFor(b, pg, lineIdxs) {
    const ls = [...new Set(lineIdxs)].sort((x, y) => x - y);
    const lines = []; for (let i = ls[0]; i <= ls[ls.length - 1]; i++) lines.push(pg.l[i][4]);
    return `„${joinLines(lines)}”\n${citeFor(b, pg)}`;
  }

  // ---------- adresa: pretraga i otvorena stranica ----------
  function readHash() { return new URLSearchParams(location.hash.replace(/^#/, '')); }
  function writeHash() {
    const h = new URLSearchParams();
    if (state.query) {
      h.set('q', state.query);
      if (state.level !== 1) h.set('r', state.level);
      if (state.sort !== 'knjiga') h.set('s', state.sort);
      if (state.ctx !== 1) h.set('c', state.ctx);
      if (state.any) h.set('sve', 1);
    }
    if (state.on.size !== books.length) h.set('k', [...state.on].join(','));
    if (view.idx >= 0) { h.set('knjiga', view.book.id); h.set('snimka', view.book.st[view.idx].n); }
    const s = h.toString().replace(/\+/g, '%20');
    history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
  }
  function applyHash() {
    const h = readHash();
    const r = parseInt(h.get('r') || '1', 10);
    setLevel([0, 1, 2, 3].includes(r) ? r : 1);
    state.sort = h.get('s') === 'najbolji' ? 'najbolji' : 'knjiga'; $('sort').value = state.sort;
    const c = parseInt(h.get('c') || '1', 10); state.ctx = [0, 1, 2, 4].includes(c) ? c : 1; $('ctx').value = state.ctx;
    state.any = h.get('sve') === '1'; $('any').checked = state.any;
    const k = (h.get('k') || '').split(',').filter(id => byId.has(id));
    state.on = new Set(k.length ? k : books.map(b => b.id));
    $('q').value = h.get('q') || '';
    if ($('q').value.trim()) doSearch(false); else showWelcome();
    const bk = byId.get(h.get('knjiga')), sn = h.get('snimka');
    if (bk && sn) {
      const idx = bk.st.findIndex(p => String(p.n) === sn);
      if (idx >= 0) openViewer(bk, idx); else closeViewer(true);
    } else if (view.idx >= 0) closeViewer(true);
  }

  // ---------- pokretanje ----------
  if (!books.length || !window.IskajeSearch) {
    $('status').innerHTML = '<p class="msg err">Nije moguće učitati podatke (data/*.js ili pretraga.js).</p>';
    return;
  }
  renderShelf(); renderBooks();
  let bi = 0;
  (function indexNext() {      // indeksira knjigu po knjigu, da stranica ne zastane
    if (bi < books.length) {
      const b = books[bi++];
      $('status').innerHTML = `<p class="msg">Indeksiram tekst: ${esc(b.autor)}, ${esc(b.kratko)} (${bi}/${books.length})…</p>`;
      setTimeout(() => { engines.set(b.id, IskajeSearch.create(b)); indexNext(); }, 15);
      return;
    }
    bindUi(); applyHash();
    window.addEventListener('hashchange', applyHash);
    if (!readHash().get('snimka')) $('q').focus();
  })();

  function totals() {
    let words = 0, pages = 0; engines.forEach(e => { words += e.tokenCount; pages += e.pages.length; });
    return { words, pages };
  }
  function showWelcome() {
    state.groups = []; state.query = ''; state.counts = null; state.hitsByPage = new Map();
    renderShelf(); $('results').innerHTML = ''; $('more').innerHTML = '';
    const t = totals();
    $('status').innerHTML = `<div class="msg">Učitano ${books.length} ${plural(books.length, 'knjiga', 'knjige', 'knjiga')}, ` +
      `${t.pages.toLocaleString('hr')} snimaka, ${t.words.toLocaleString('hr')} riječi. Upišite pojam ili isprobajte:` +
      '<div class="examples">' + ['Krapina', '"Gajev dom"', 'Trakošćan', 'Keglevich', 'ugljen*', 'sviet', 'Gaj Krapina']
        .map(q => `<button type="button" class="ghost sm" data-example="${esc(q)}">${esc(q)}</button>`).join('') + '</div></div>';
    writeHash();
  }

  // ---------- polica i popis knjiga ----------
  function renderShelf() {
    const H = [230, 212, 244, 200];
    $('shelf').innerHTML = books.map((b, i) => {
      const c = state.counts && state.counts[b.id];
      return `<button type="button" class="spine${state.on.has(b.id) ? '' : ' off'}" data-book="${esc(b.id)}" ` +
        `style="--c:${b.boja};--h:${H[i % H.length]}px" aria-pressed="${state.on.has(b.id)}" ` +
        `title="${esc(b.autor + ': ' + b.naslov + ' (' + b.godina + '). ' + b.opis)}">` +
        `<span class="vt">${esc(b.kratko)}<small>${esc(b.prezime)}</small></span><span class="yr">${esc(b.godina)}</span>` +
        (c ? `<span class="cnt">${c.pages}</span>` : '') + '</button>';
    }).join('');
  }
  function renderBooks() {
    $('books').innerHTML = books.map(b => `<div class="bk" style="--c:${b.boja}"><b>${esc(b.autor)}: ${esc(b.naslov)}</b> (${esc(b.godina)})` +
      `<br>${esc(b.opis)}<div><button type="button" class="link" data-browse="${esc(b.id)}">Listaj (${b.st.length} snimaka)</button>` +
      `<a href="tekst/${esc(b.dir)}.txt" download>Cijeli OCR tekst (.txt)</a>` +
      (b.izvor.url ? `<a href="${esc(b.izvor.url)}" target="_blank" rel="noopener">${esc(b.izvor.naziv)} ↗</a>` : `<span>${esc(b.izvor.naziv)}</span>`) +
      '</div></div>').join('');
  }

  // ---------- pretraga ----------
  function setLevel(l) {
    state.level = l;
    document.querySelectorAll('input[name=level]').forEach(r => { r.checked = (+r.value === l); });
  }
  function doSearch(updateHash = true) {
    const q = $('q').value.trim();
    state.query = q;
    if (!q) { showWelcome(); return; }
    const t0 = performance.now();
    const all = [], counts = {}, typeCounts = [0, 0, 0, 0];
    let nHits = 0;
    state.hitsByPage = new Map();
    books.forEach((b, bi) => {
      const e = engines.get(b.id), r = e.search(q, state.level, { anywhere: state.any });
      const groups = e.groupByPage(r.hits);
      counts[b.id] = { pages: groups.length, hits: r.hits.length };
      groups.forEach(g => state.hitsByPage.set(b.id + ':' + g.page, g.hits));
      if (!state.on.has(b.id)) return;
      nHits += r.hits.length;
      r.hits.forEach(h => typeCounts[h.type]++);
      groups.forEach(g => all.push({ b, e, g, bi }));
    });
    if (state.sort === 'najbolji')
      all.sort((x, y) => x.g.best - y.g.best || (y.g.counts[y.g.best] - x.g.counts[x.g.best]) || x.bi - y.bi || x.g.page - y.g.page);
    else all.sort((x, y) => x.bi - y.bi || x.g.page - y.g.page);
    state.groups = all; state.counts = counts; state.shown = 0;
    renderShelf();
    $('results').innerHTML = '';
    renderStatus(nHits, typeCounts, Math.round(performance.now() - t0));
    renderMore();
    if (updateHash) writeHash();
  }
  function renderStatus(n, c, ms) {
    const p = state.groups.length, nb = new Set(state.groups.map(x => x.b.id)).size;
    if (!n) {
      const off = books.filter(b => !state.on.has(b.id) && state.counts[b.id].pages);
      let tip = state.level < 3 ? ` <button type="button" class="ghost sm" data-level="${state.level + 1}">Pokušaj ${['', 'tolerantno', 'tolerantno', 'slobodno'][state.level + 1]}</button>` : '';
      if (off.length) tip += ` Ima pogodaka u isključenim knjigama: ${off.map(b => esc(b.prezime)).join(', ')}.`;
      $('status').innerHTML = `<p class="msg">Nema pogodaka za <b>${esc(state.query)}</b>. Provjerite pravopis ili pokušajte sa zvjezdicom (npr. <code>krap*</code>).${tip}</p>`;
      $('more').innerHTML = '';
      return;
    }
    const parts = c.map((k, i) => k ? `<span><mark class="t${i}">${LABEL[i]}</mark> ${k}</span>` : '').join('');
    let hint = '';
    if (state.level === 0 && c[0] < 15) hint = ' <button type="button" class="link" data-level="1">Uključi i oblike riječi i stari pravopis →</button>';
    $('status').innerHTML = `<div><span class="big">${n} ${plural(n, 'pogodak', 'pogotka', 'pogodaka')}</span> ` +
      `· ${p} ${plural(p, 'stranica', 'stranice', 'stranica')} u ${nb} ${plural(nb, 'knjizi', 'knjige', 'knjiga')} <span class="ms">(${ms} ms)</span>${hint}</div>` +
      `<div class="legend">${parts}</div>`;
  }
  function renderMore() {
    const frag = document.createDocumentFragment();
    let lastBook = state.shown > 0 ? state.groups[state.shown - 1].b : null;
    let section = state.sort === 'knjiga' ? $('results').lastElementChild : null;
    state.groups.slice(state.shown, state.shown + BATCH).forEach(item => {
      if (state.sort === 'knjiga' && item.b !== lastBook) {
        section = document.createElement('section'); section.className = 'grp';
        const n = state.counts[item.b.id].pages;
        section.innerHTML = `<h2 style="--c:${item.b.boja}"><i></i>${esc(item.b.autor)}: ${esc(item.b.naslov)} <span>${esc(item.b.godina)} · ${n} ${plural(n, 'stranica', 'stranice', 'stranica')}</span></h2><div class="res"></div>`;
        frag.appendChild(section); lastBook = item.b;
      }
      const card = renderCard(item);
      if (state.sort === 'knjiga') section.querySelector('.res').appendChild(card);
      else frag.appendChild(card);
    });
    state.shown = Math.min(state.groups.length, state.shown + BATCH);
    if (state.sort === 'najbolji' && !$('results').firstChild) {
      const wrap = document.createElement('div'); wrap.className = 'res'; wrap.appendChild(frag); $('results').appendChild(wrap);
    } else if (state.sort === 'najbolji') $('results').firstChild.appendChild(frag);
    else $('results').appendChild(frag);
    const left = state.groups.length - state.shown;
    $('more').innerHTML = left > 0 ? `<button type="button" class="ghost" id="moreBtn">Prikaži još (${left} ${plural(left, 'stranica', 'stranice', 'stranica')})</button>` : '';
  }
  function renderCard(item) {
    const { b, e, g } = item, pg = b.st[g.page];
    const windows = e.snippetWindows(g, state.ctx);
    const marks = e.marksForHits(g.hits);
    const firstLine = Math.min(...e.hitLines(g.hits[0]));
    const hd = e.headerFor(g.page, firstLine);
    const card = document.createElement('article');
    card.className = 'hit'; card.style.setProperty('--c', b.boja);
    const key = b.id + ':' + g.page, nh = g.hits.length;
    let html = '<div class="rhead">' +
      `<button type="button" class="pg" data-open="${key}">${esc(pageLabel(pg))}</button>` +
      `<span class="chip">${esc(b.prezime)} ${esc(b.godina)}</span>` +
      `<span class="meta">snimka ${pg.n} · ${nh} ${plural(nh, 'pogodak', 'pogotka', 'pogodaka')}</span>` +
      (pg.note ? `<span class="note">${esc(pg.note)}</span>` : '') + '</div>';
    if (hd) {
      const from = hd.page === g.page ? 'na ovoj stranici' : 'sa ' + pageLabel(b.st[hd.page]);
      html += `<div class="source"><b>Zaglavlje:</b> ${esc(hd.text)} <i>(${esc(from)})</i></div>`;
    }
    windows.slice(0, MAX_SNIPPETS).forEach(w => {
      html += `<div class="snip${mono(b) ? ' mono' : ''}" data-open="${key}" data-line="${w.hitLine}" title="Otvori stranicu na ovom mjestu">`;
      for (let li = w.from; li <= w.to; li++)
        html += `<div class="ln${marks[li] ? '' : ' ctx'}">${renderLine(pg.l[li][4], marks[li])}</div>`;
      html += '</div>';
    });
    const extra = windows.length - MAX_SNIPPETS;
    html += '<div class="ractions">' +
      `<button type="button" class="ghost sm" data-open="${key}">Otvori stranicu</button>` +
      `<button type="button" class="ghost sm" data-quote="${key}" title="Kopira redak s pogotkom i navod izvora">Kopiraj ulomak</button>` +
      `<button type="button" class="ghost sm" data-cite="${key}">Kopiraj citat</button>` +
      (extra > 0 ? `<span class="more-here">+ još ${extra} ${plural(extra, 'mjesto', 'mjesta', 'mjesta')} na ovoj stranici</span>` : '') +
      '</div>';
    card.innerHTML = html;
    return card;
  }
  function parseKey(k) { const i = k.lastIndexOf(':'); return [byId.get(k.slice(0, i)), +k.slice(i + 1)]; }

  // ---------- pregled stranice ----------
  function openViewer(b, idx, focusLine) {
    if (!b || idx < 0 || idx >= b.st.length) return;
    if (view.idx < 0) {
      view.returnFocus = document.activeElement;
      $('viewer').hidden = false; document.body.classList.add('noscroll');
    }
    if (view.book !== b) view.zoom = 1;
    view.book = b; view.idx = idx;
    renderViewer(focusLine);
    writeHash();
    $('vClose').focus({ preventScroll: true });
  }
  function closeViewer(skipHash) {
    if (view.idx < 0) return;
    $('viewer').hidden = true; document.body.classList.remove('noscroll');
    view.idx = -1;
    if (!skipHash) writeHash();
    if (view.returnFocus && document.contains(view.returnFocus)) view.returnFocus.focus({ preventScroll: true });
  }
  function renderViewer(focusLine) {
    const b = view.book, e = engines.get(b.id), pg = b.st[view.idx];
    const hits = (state.query && state.on.has(b.id) && state.hitsByPage.get(b.id + ':' + view.idx)) || [];
    const marks = e.marksForHits(hits);
    view.hits = hits.map(h => ({ h, rects: e.hitRects(h), line: Math.min(...e.hitLines(h)) }));
    view.hitPos = -1;

    $('vTitle').textContent = `${b.prezime} ${b.godina} · ${pageLabel(pg)}`;
    $('vSub').textContent = `${b.kratko} · snimka ${pg.n} / ${b.st.length}` + (pg.note ? ' · ' + pg.note : '');
    const src = imgSrc(b, pg), img = $('vImg');
    $('vSrc').href = pg.u || src;
    $('vSrc').textContent = pg.u ? 'Snimka u NSK ↗' : 'Fotografija ↗';
    img.alt = `Snimka: ${b.kratko}, ${pageLabel(pg)}`;
    $('vImgInner').style.aspectRatio = pg.w + ' / ' + pg.h;
    $('vImgPane').querySelector('.noimg')?.remove();
    img.style.visibility = '';
    img.onerror = () => {
      img.style.visibility = 'hidden';
      const d = document.createElement('div'); d.className = 'noimg';
      d.innerHTML = `<p>Snimka nije pronađena (<code>${esc(src)}</code>).` + (pg.u ? ` <a href="${esc(pg.u)}" target="_blank" rel="noopener">Otvori snimku u NSK ↗</a>` : '') + '</p>';
      $('vImgPane').appendChild(d);
    };
    img.src = src;
    applyZoom();

    const hitLineSet = new Set(Object.keys(marks).map(Number));
    $('vBoxes').innerHTML = pg.l.map((l, li) =>
      `<div class="box" data-li="${li}" title="${esc(l[4])}" style="left:${l[0] / 100}%;top:${l[1] / 100}%;width:${l[2] / 100}%;height:${l[3] / 100}%"></div>`).join('');
    $('vHl').innerHTML = view.hits.map((x, hi) => x.rects.map(o =>
      `<div class="hlw t${o.type}" data-hit="${hi}" style="left:${o.r.x * 100}%;top:${o.r.y * 100}%;width:${o.r.w * 100}%;height:${o.r.h * 100}%"></div>`).join('')).join('');

    let th = '';
    const hd = pg.hd ? null : e.headerFor(view.idx, 0);
    if (hd && hd.page !== view.idx) th += `<div class="vh">Zadnje zaglavlje prije ove stranice (${esc(pageLabel(b.st[hd.page]))}): ${esc(hd.text)}</div>`;
    th += '<div class="vh">OCR tekst stranice, neispravljen. Označite dio teksta i kliknite „Kopiraj ulomak”.</div>';
    th += pg.l.length
      ? pg.l.map((l, li) => `<div class="vl${hitLineSet.has(li) ? ' hitline' : ''}" data-li="${li}">${renderLine(l[4], marks[li])}</div>`).join('')
      : '<p class="vempty">Na ovoj snimci nije prepoznat tekst.</p>';
    $('vText').innerHTML = th;
    $('vText').className = 'vtext' + (mono(b) ? ' mono' : '');
    $('vText').scrollTop = 0;

    const n = view.hits.length;
    $('vHitGroup').style.display = n ? '' : 'none';
    $('vPrev').disabled = view.idx === 0;
    $('vNext').disabled = view.idx === b.st.length - 1;
    $('vGotoInput').value = '';
    let target = focusLine;
    if (target === undefined && n) { view.hitPos = 0; target = view.hits[0].line; }
    else if (target !== undefined && n) view.hitPos = Math.max(0, view.hits.findIndex(x => x.line === target));
    updateHitInfo();
    requestAnimationFrame(() => { if (target !== undefined) gotoLine(target, true); else { $('vImgPane').scrollTop = 0; } });
  }
  function updateHitInfo() {
    const n = view.hits.length;
    if (n) $('vHitInfo').textContent = `pogodak ${view.hitPos >= 0 ? view.hitPos + 1 : '–'} / ${n}`;
    document.querySelectorAll('#vHl .hlw').forEach(el => el.classList.toggle('cur', +el.dataset.hit === view.hitPos));
  }
  function gotoLine(li, flash) {
    const box = $('vBoxes').querySelector(`[data-li="${li}"]`);
    const tl = $('vText').querySelector(`.vl[data-li="${li}"]`);
    const pane = $('vImgPane');
    if (box) {
      pane.scrollTop = Math.max(0, box.offsetTop - pane.clientHeight * 0.35);
      pane.scrollLeft = Math.max(0, box.offsetLeft + box.offsetWidth / 2 - pane.clientWidth / 2);
    }
    if (tl) { const tp = $('vText'); tp.scrollTop = Math.max(0, tl.offsetTop - tp.clientHeight * 0.35); }
    if (flash) [box, tl].forEach(el => { if (!el) return; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); });
  }
  function stepHit(d) {
    const n = view.hits.length; if (!n) return;
    view.hitPos = view.hitPos < 0 ? (d > 0 ? 0 : n - 1) : (view.hitPos + d + n) % n;
    gotoLine(view.hits[view.hitPos].line, true); updateHitInfo();
  }
  const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3];
  function applyZoom() {
    const pg = view.book.st[view.idx], pane = $('vImgPane');
    const fit = Math.min(pane.clientWidth || 600, pg.w * 2);   // 100% = širina okna
    $('vImgInner').style.width = Math.round(fit * view.zoom) + 'px';
    $('vZoomInfo').textContent = Math.round(view.zoom * 100) + '%';
  }
  function zoom(d) {
    const pane = $('vImgPane');
    const cx = (pane.scrollLeft + pane.clientWidth / 2) / pane.scrollWidth;
    const cy = (pane.scrollTop + pane.clientHeight / 2) / pane.scrollHeight;
    view.zoom = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(view.zoom) + d))]; applyZoom();
    pane.scrollLeft = cx * pane.scrollWidth - pane.clientWidth / 2;
    pane.scrollTop = cy * pane.scrollHeight - pane.clientHeight / 2;
  }
  function gotoBookPage(v) {
    v = v.trim().replace(/^(str|s)\.?\s*/i, '');
    if (!v) return;
    const b = view.book;
    let idx = b.st.findIndex(p => p.p && String(p.p).toLowerCase() === v.toLowerCase());
    if (idx < 0 && /^\d+$/.test(v) && (b.nedostaju || []).includes(+v)) { toast(`Stranica ${v} nije snimljena.`); return; }
    if (idx < 0) { toast(`Nema stranice „${v}”.`); return; }
    openViewer(b, idx);
  }
  function copySelection() {
    const b = view.book, pg = b.st[view.idx], sel = window.getSelection();
    const txt = sel ? String(sel).trim() : '';
    if (txt && $('vText').contains(sel.anchorNode)) {
      copyText(`„${joinLines(txt.split(/\n+/))}”\n${citeFor(b, pg)}`, 'Ulomak s navodom kopiran');
    } else if (view.hits.length) {
      const h = view.hits[Math.max(0, view.hitPos)];
      copyText(quoteFor(b, pg, engines.get(b.id).hitLines(h.h)), 'Redak s pogotkom i navod kopirani');
    } else toast('Najprije označite tekst u desnom stupcu.');
  }

  // ---------- događaji ----------
  function bindUi() {
    $('f').addEventListener('submit', e => { e.preventDefault(); doSearch(); });
    document.querySelectorAll('input[name=level]').forEach(r => r.addEventListener('change', () => {
      state.level = +r.value; if ($('q').value.trim()) doSearch();
    }));
    $('sort').addEventListener('change', () => { state.sort = $('sort').value; if (state.query) doSearch(); });
    $('ctx').addEventListener('change', () => { state.ctx = +$('ctx').value; if (state.query) doSearch(); });
    $('any').addEventListener('change', () => { state.any = $('any').checked; if (state.query) doSearch(); });
    $('shelf').addEventListener('click', e => {
      const s = e.target.closest('.spine'); if (!s) return;
      const id = s.dataset.book;
      if (state.on.has(id)) { if (state.on.size > 1) state.on.delete(id); else return toast('Barem jedna knjiga mora biti uključena.'); }
      else state.on.add(id);
      if (state.query) doSearch(); else { renderShelf(); writeHash(); }
    });

    document.addEventListener('click', e => {
      const t = e.target.closest('[data-open],[data-cite],[data-quote],[data-example],[data-level],[data-browse],#moreBtn');
      if (!t || t.closest('#viewer')) return;
      if (t.id === 'moreBtn') { renderMore(); return; }
      if (t.dataset.example) { $('q').value = t.dataset.example; doSearch(); return; }
      if (t.dataset.level) { setLevel(+t.dataset.level); doSearch(); return; }
      if (t.dataset.browse) { const b = byId.get(t.dataset.browse); openViewer(b, Math.max(0, b.st.findIndex(p => p.l.length > 3))); return; }
      if (t.dataset.cite) { const [b, i] = parseKey(t.dataset.cite); copyText(citeFor(b, b.st[i]), 'Citat kopiran'); return; }
      if (t.dataset.quote) {
        const [b, i] = parseKey(t.dataset.quote), hits = state.hitsByPage.get(t.dataset.quote) || [];
        if (hits.length) copyText(quoteFor(b, b.st[i], engines.get(b.id).hitLines(hits[0])), 'Ulomak s navodom kopiran');
        return;
      }
      if (t.dataset.open) {
        if (String(window.getSelection() || '').length > 2) return;   // ne smeta označavanju teksta
        const [b, i] = parseKey(t.dataset.open);
        openViewer(b, i, t.dataset.line !== undefined ? +t.dataset.line : undefined);
      }
    });

    $('vClose').addEventListener('click', () => closeViewer());
    $('vPrev').addEventListener('click', () => openViewer(view.book, view.idx - 1));
    $('vNext').addEventListener('click', () => openViewer(view.book, view.idx + 1));
    $('vHitPrev').addEventListener('click', () => stepHit(-1));
    $('vHitNext').addEventListener('click', () => stepHit(1));
    $('vZoomIn').addEventListener('click', () => zoom(1));
    $('vZoomOut').addEventListener('click', () => zoom(-1));
    $('vCite').addEventListener('click', () => copyText(citeFor(view.book, view.book.st[view.idx]), 'Citat kopiran'));
    $('vCopySel').addEventListener('mousedown', e => e.preventDefault());   // zadrži označeni tekst
    $('vCopySel').addEventListener('click', copySelection);
    $('vGoto').addEventListener('submit', e => { e.preventDefault(); gotoBookPage($('vGotoInput').value); });
    $('vBoxes').addEventListener('click', e => { const b = e.target.closest('.box'); if (b) gotoLine(+b.dataset.li, true); });
    $('vText').addEventListener('click', e => {
      if (String(window.getSelection() || '').length > 1) return;
      const l = e.target.closest('.vl'); if (l) gotoLine(+l.dataset.li, true);
    });
    window.addEventListener('resize', () => { if (view.idx >= 0) applyZoom(); });

    $('infoBtn').addEventListener('click', () => $('info').showModal());
    $('infoClose').addEventListener('click', () => $('info').close());
    $('info').addEventListener('click', e => { if (e.target === $('info')) $('info').close(); });

    document.addEventListener('keydown', e => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
      if (e.key === 'Escape' && view.idx >= 0 && !$('info').open) { closeViewer(); return; }
      if (view.idx >= 0 && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); openViewer(view.book, view.idx - 1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); openViewer(view.book, view.idx + 1); }
        else if (e.key === '+' || e.key === '=') zoom(1);
        else if (e.key === '-') zoom(-1);
        return;
      }
      if (e.key === '/' && !typing) { e.preventDefault(); $('q').focus(); $('q').select(); }
    });
  }
})();
