// Tournament recap page: /t/<slug>/recap (and the board's preview). One template for every
// tournament: the board's write-up, highlights, final standings for each event and the photo
// gallery, all figured from the tournament data with core.js (the same math as the live page).
(function () {
  'use strict';
  const { h } = TM;
  const app = document.getElementById('rp-app');
  const $ = id => document.getElementById(id);
  const SRC = app.dataset.src, PHOTO = app.dataset.photo;
  let s = null, shown = -1;

  const smart = () => s.tournament.award === 'smart';
  const allFinal = () => s.tournament.status === 'final' || (s.tournament.squads.length > 0 && s.tournament.squads.every(q => TM.squadState(s, q.id) === 'final'));
  const divOf = ev => (TM.isScratchEvent(s, ev) ? 'scratch' : 'hdcp');
  const names = l => l.members.map(m => m.b.name);
  const who = l => TM.entryName(s, l.e);
  // members under the name only when the shown name doesn't already list them
  const memLine = l => (l.members.length > 1 && !who(l).includes(l.members[0].b.name) ? names(l).join(', ') : '');
  const photos = () => (s.recap && s.recap.photos) || [];
  const src = p => PHOTO + encodeURIComponent(p.id);

  function hero() {
    const t = s.tournament, r = s.recap || {};
    const cover = photos().find(p => p.id === r.cover) || photos()[0];
    document.title = (r.title || t.name + ' Recap') + ' | Spokane County USBC';
    $('rp-hero').replaceChildren(
      h('div', { class: 'rp-kicker' }, 'Tournament recap'),
      h('h1', null, r.title || t.name + ' Recap'),
      h('div', { class: 'tm-sub' }, [t.dates, t.center].filter(Boolean).join(' · ')),
      allFinal() ? null : h('div', { class: 'tm-pubnote rp-unofficial' }, 'Unofficial: the board has not marked these results final yet.'),
      cover ? h('button', { type: 'button', class: 'rp-cover', onclick: () => open(photos().indexOf(cover)), 'aria-label': 'Open the cover photo' },
        h('img', { src: src(cover), alt: cover.caption || t.name, width: cover.w || null, height: cover.h || null })) : null);
  }

  function intro() {
    const txt = ((s.recap || {}).intro || '').trim();
    $('rp-intro').replaceChildren(...txt.split(/\n\s*\n/).filter(Boolean).map(par =>
      h('p', null, ...par.split('\n').flatMap((line, i) => (i ? [h('br'), line] : [line])))));
  }

  // champions of each event, then high game and high series (scratch, every bowler)
  function highlights() {
    const t = s.tournament, cards = [];
    for (const ev of t.events) {
      if (TM.nextRounds(s, ev.id).length) continue;   // qualifying / match play leaders aren't champions: the last round decides
      const { lines } = TM.standings(s, ev.id, divOf(ev.id));
      const top = lines.filter(l => l.started && l.place === 1);
      if (!top.length) continue;
      cards.push(h('div', { class: 'rp-card champ' }, h('div', { class: 'rp-card-h' }, '🏆 ' + ev.name + (top.length > 1 ? ' co-champions' : ' champion' + (ev.size > 1 ? 's' : ''))),
        ...top.map(l => h('div', { class: 'rp-champ' }, h('strong', null, who(l)), memLine(l) ? h('div', { class: 'rp-mem' }, memLine(l)) : null,
          h('div', { class: 'rp-score' }, TM.fmt(s, ev.id) === 'ladder' ? 'Won the stepladder finals' : l.grand != null ? l.grand + ' total pins' + (l.carry ? ' (' + l.carry + ' carried in)' : '') :
            divOf(ev.id) === 'hdcp' ? l.total + ' (' + l.scratch + ' scratch + ' + l.hdcp + ' handicap)' : l.scratch + ' scratch')))));
    }
    const games = [], series = [];
    for (const e of s.entries) {
      if (e.withdrawn) continue;
      const l = TM.entryLine(s, e), n = TM.nGames(s, e.ev);
      if (l.pair) continue;
      for (const m of l.members) {
        m.gs.forEach(g => { if (g != null) games.push({ name: m.b.name, v: g }); });
        if (m.gs.filter(g => g != null).length === n && n > 1) series.push({ name: m.b.name, v: m.scratch, n });
      }
    }
    const best = (list, k) => {
      list.sort((a, b) => b.v - a.v);
      const out = [];
      for (const x of list) { if (out.length >= k && x.v < out[out.length - 1].v) break; out.push(x); }
      return out;
    };
    const board = (title, list, unit) => (list.length ? h('div', { class: 'rp-card' }, h('div', { class: 'rp-card-h' }, title),
      h('ol', { class: 'rp-top' }, ...list.map(x => h('li', null, h('span', null, x.name), h('b', null, x.v + (unit ? ' ' + unit(x) : '')))))) : null);
    cards.push(board('High game (scratch)', best(games, 3)), board('High series (scratch)', best(series, 3), x => '(' + x.n + ' games)'));
    const list = cards.filter(Boolean);
    $('rp-highlights').replaceChildren(...(list.length ? [h('h2', null, 'Highlights'), h('div', { class: 'rp-cards' }, ...list)] : []));
  }

  function table(evId, div) {
    const ev = TM.evOf(s, evId), hd = div === 'hdcp';
    const { lines, cash } = TM.standings(s, evId, div);
    const n = ev.games || 3, gcols = Array.from({ length: n }, (_, i) => i);
    const done = lines.filter(l => l.started);
    if (!done.length) return h('p', { class: 'tm-note' }, 'No scores yet.');
    const cell = (v, cls) => h('td', { class: 'num ' + (cls || '') }, v == null ? '–' : v);
    if (TM.isRound(s, evId)) return roundTable(ev, lines, done, gcols, cell);
    return h('div', { class: 'table-wrap' }, h('table', { class: 'tm-table rp-table' },
      h('thead', null, h('tr', null, h('th', null, 'Pl'), h('th', null, ev.size > 2 ? 'Team' : ev.size === 2 ? 'Pair' : 'Bowler'),
        ...gcols.map(i => h('th', { class: 'num hide-sm' }, 'G' + (i + 1))), h('th', { class: 'num' + (hd ? ' hide-sm' : '') }, 'Scratch'),
        hd ? h('th', { class: 'num hide-sm' }, 'Hdcp') : null, hd ? h('th', { class: 'num' }, 'Total') : null)),
      h('tbody', null, ...done.map(l => {
        const prize = cash && l.place != null && l.place <= cash;
        return h('tr', { class: prize ? 'cashing' : '' },
          h('td', { class: 'pl' }, l.place == null ? '–' : l.place, l.tie ? h('span', { class: 'tm-tie' }, ' T') : null),
          h('td', null, h('strong', null, who(l)), memLine(l) ? h('span', { class: 'tm-mem' }, memLine(l)) : null,
            prize ? h('span', { class: 'rp-prize' }, smart() ? 'SMART scholarship' : 'Prize winner') : null),
          ...gcols.map(i => cell(l.games[i], 'hide-sm')), cell(l.scratch, hd ? 'hide-sm' : ''), hd ? cell(l.hdcp, 'hide-sm') : null, hd ? cell(l.total, 'tot') : null);
      }))));
  }

  // Later rounds: match play shows pins carried in, W-L, bonus pins and the grand total; a stepladder its games.
  function roundTable(ev, lines, done, gcols, cell) {
    const ladder = TM.fmt(s, ev.id) === 'ladder', match = TM.fmt(s, ev.id) === 'match';
    return h('div', { class: 'table-wrap' }, h('table', { class: 'tm-table rp-table' },
      h('thead', null, h('tr', null, h('th', null, 'Pl'), h('th', null, ev.size > 1 ? 'Entry' : 'Bowler'), ...gcols.map(i => h('th', { class: 'num hide-sm' }, 'G' + (i + 1))),
        ladder ? null : h('th', { class: 'num hide-sm' }, 'Carried'), match ? h('th', { class: 'num' }, 'W-L') : null, match ? h('th', { class: 'num hide-sm' }, 'Bonus') : null,
        ladder ? null : h('th', { class: 'num' }, 'Total'))),
      h('tbody', null, ...done.map(l => h('tr', { class: l.place === 1 ? 'cashing' : '' },
        h('td', { class: 'pl' }, l.place == null ? '–' : l.place, l.tie ? h('span', { class: 'tm-tie' }, ' T') : null), h('td', null, h('strong', null, who(l))),
        ...gcols.map(i => cell(l.games[i], 'hide-sm')), ladder ? null : cell(l.carry, 'hide-sm'), match ? cell(l.w + '-' + l.l + (l.t ? '-' + l.t : '')) : null,
        match ? cell(l.bonus, 'hide-sm') : null, ladder ? null : cell(l.grand, 'tot'))))));
  }

  function standings() {
    const t = s.tournament, parts = [h('h2', null, allFinal() ? 'Final standings' : 'Standings')];
    for (const ev of t.events) {
      const div = divOf(ev.id), ratio = ev.prizeRatio || t.prizeRatio;
      const { lines, cash } = TM.standings(s, ev.id, div);
      parts.push(h('section', { class: 'rp-event' }, h('h3', null, ev.name),
        h('div', { class: 'tm-note' }, lines.length + ' entr' + (lines.length === 1 ? 'y' : 'ies') + ' · ' + (ev.games || 3) + ' games · ' +
          (div === 'hdcp' ? 'handicap' : 'scratch') + (ratio && cash ? ' · top ' + cash + (smart() ? ' earn SMART scholarship money' : ' cash') : '')),
        table(ev.id, div),
        cash && lines.some(l => l.started) ? h('div', { class: 'tm-legend' }, h('span', null, 'Green bar = prize place: the top ' + cash +
          (smart() ? ' earn SMART scholarship money' : ' win cash') + (allFinal() ? '' : ' (standings not final yet)'))) : null));
    }
    if (t.allEvents) {
      const { lines } = TM.allEvents(s, 'hdcp');
      const done = lines.filter(l => l.started);
      if (done.length) parts.push(h('section', { class: 'rp-event' }, h('h3', null, 'All-Events'),
        h('div', { class: 'table-wrap' }, h('table', { class: 'tm-table rp-table' },
          h('thead', null, h('tr', null, h('th', null, 'Pl'), h('th', null, 'Bowler'), h('th', { class: 'num hide-sm' }, 'Scratch'), h('th', { class: 'num hide-sm' }, 'Hdcp'), h('th', { class: 'num' }, 'Total'))),
          h('tbody', null, ...done.map(l => h('tr', null, h('td', { class: 'pl' }, l.place ?? '–'), h('td', null, h('strong', null, l.b.name)),
            h('td', { class: 'num hide-sm' }, l.scratch), h('td', { class: 'num hide-sm' }, l.hdcp), h('td', { class: 'num tot' }, l.total))))))));
    }
    $('rp-standings').replaceChildren(...parts);
  }

  function gallery() {
    const list = photos();
    $('rp-gallery').replaceChildren(...(list.length ? [h('h2', null, 'Photos'), h('div', { class: 'rp-grid' },
      ...list.map((p, i) => h('button', { type: 'button', class: 'rp-thumb', onclick: () => open(i), 'aria-label': 'Open photo ' + (i + 1) + (p.caption ? ': ' + p.caption : '') },
        h('img', { src: src(p), alt: p.caption || 'Photo ' + (i + 1), loading: 'lazy', width: p.w || null, height: p.h || null }),
        p.caption ? h('span', null, p.caption) : null)))] : []));
  }

  // full-screen viewer: arrows / swipe to move, Escape or the backdrop to close
  function open(i) {
    const list = photos();
    if (!list.length) return;
    shown = (i + list.length) % list.length;
    const p = list[shown], lb = $('rp-lightbox');
    lb.replaceChildren(h('figure', null, h('img', { src: src(p), alt: p.caption || 'Photo ' + (shown + 1) }),
      h('figcaption', null, (p.caption ? p.caption + ' · ' : '') + (shown + 1) + ' of ' + list.length)),
      h('button', { type: 'button', class: 'rp-lb-btn prev', 'aria-label': 'Previous photo', onclick: ev => { ev.stopPropagation(); open(shown - 1); } }, '‹'),
      h('button', { type: 'button', class: 'rp-lb-btn next', 'aria-label': 'Next photo', onclick: ev => { ev.stopPropagation(); open(shown + 1); } }, '›'),
      h('button', { type: 'button', class: 'rp-lb-btn close', 'aria-label': 'Close', onclick: close }, '×'));
    lb.hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function close() { $('rp-lightbox').hidden = true; shown = -1; document.body.style.overflow = ''; }
  $('rp-lightbox').addEventListener('click', e => { if (e.target.id === 'rp-lightbox' || e.target.tagName === 'FIGURE') close(); });
  document.addEventListener('keydown', e => {
    if (shown < 0) return;
    if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') open(shown - 1); else if (e.key === 'ArrowRight') open(shown + 1);
  });
  let x0 = null;
  $('rp-lightbox').addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
  $('rp-lightbox').addEventListener('touchend', e => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 50) open(shown + (dx < 0 ? 1 : -1));
  });

  function render() { hero(); intro(); highlights(); standings(); gallery(); }
  let timer;
  async function load() {
    clearTimeout(timer);
    try {
      const r = await fetch(SRC + (s ? '?since=' + s.rev : ''), { cache: 'no-store' });
      if (r.ok) { const d = await r.json(); if (d.tournament) { s = d; if (shown < 0) render(); } }
    } catch (e) { /* try again later */ }
    if (!s || !allFinal()) timer = setTimeout(load, 60000);   // still bowling: keep the standings fresh
  }
  load();
})();
