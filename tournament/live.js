// Public live results: /t/<slug>. Polls /t/data/<slug>?since=<rev> (every 5 s while a squad is
// bowling, every 30 s otherwise) and re-figures the standings with core.js.
(function () {
  'use strict';
  const { h } = TM;
  const $ = id => document.getElementById(id);
  const slug = $('tm-app').dataset.slug;
  let s = null;
  const ui = { ev: '', div: 'hdcp', squad: '', q: '', open: new Set() };
  let lastTotals = new Map();

  const smart = () => s.tournament.award === 'smart';
  const cashWord = () => (smart() ? 'earn SMART scholarship money' : 'cash');
  const cashLine = n => (smart() ? '▲ earning SMART scholarship money (top ' + n + ')' : '▲ in the money (top ' + n + ')');
  const cell = (v, cls) => h('td', { class: 'num ' + (cls || '') }, v == null ? h('span', { class: 'tm-dim' }, '–') : v);
  function chip(done, games, started) {
    if (!started) return h('span', { class: 'tm-chip wait' }, 'Not started');
    if (done >= games) return h('span', { class: 'tm-chip final' }, 'Final');
    return h('span', { class: 'tm-chip thru' }, 'Thru ' + done);
  }
  const anyLive = () => s.tournament.squads.some(q => TM.squadState(s, q.id) === 'live');

  function header() {
    const t = s.tournament;
    document.title = t.name + ' | Spokane County USBC';
    $('tm-name').textContent = t.name;
    const allScratch = t.events.length && t.events.every(e => TM.isScratchEvent(s, e.id));
    const hc = allScratch ? ' · Scratch' : t.hdcp && t.hdcp.pct ? ' · Handicap ' + t.hdcp.pct + '% of ' + (t.hdcp.mode === 'team' ? t.hdcp.base * 2 + ' (team average)' : t.hdcp.base) +
      (t.hdcp.max ? ' (max ' + t.hdcp.max + ')' : '') : '';
    $('tm-sub').textContent = [t.dates, t.center].filter(Boolean).join(' · ') + hc;
    const allFinal = t.status === 'final' || (t.squads.length && t.squads.every(q => TM.squadState(s, q.id) === 'final'));
    $('tm-live').replaceChildren(anyLive() ? h('span', { class: 'tm-live' }, 'LIVE') :
      h('span', { class: 'tm-chip ' + (allFinal ? 'final' : 'wait') }, allFinal ? 'Final results' : 'No squad bowling right now'));
    $('tm-updated').textContent = 'Updated ' + new Date(s.updated).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    if (t.publicNote) { $('tm-pubnote').hidden = false; $('tm-pubnote').textContent = t.publicNote; }
    let rl = $('tm-recaplink');
    if (s.recap && !rl) $('tm-pubnote').before(h('a', { id: 'tm-recaplink', class: 'tm-recaplink', href: '/t/' + encodeURIComponent(slug) + '/recap' }, '📸 Tournament recap: champions, highlights & photos →'));
    else if (!s.recap && rl) rl.remove();
    $('tm-squads').replaceChildren(...t.squads.map(q => {
      const st = TM.squadState(s, q.id);
      const evs = (q.events || []).map(e => TM.evOf(s, e).name).join(' + ');
      return h('div', { class: 'tm-squad' }, h('strong', null, q.label), evs + ' ',
        h('span', { class: 'tm-state ' + st }, st === 'live' ? '● bowling now' : st));
    }));
    const evTabs = t.events.map(e => [e.id, e.name]).concat(t.allEvents ? [['ae', 'All-Events']] : []);
    if (!evTabs.some(x => x[0] === ui.ev)) ui.ev = evTabs.length ? evTabs[0][0] : '';
    $('tm-events').replaceChildren(...evTabs.map(([id, name]) =>
      h('button', { type: 'button', class: 'tm-tab', 'aria-pressed': String(ui.ev === id), onclick: () => { ui.ev = id; ui.open.clear(); lastTotals = new Map(); render(); } }, name)));
    const sel = $('tm-squad-filter');
    const opts = [['', 'All squads']].concat(t.squads.filter(q => ui.ev === 'ae' || (q.events || []).includes(ui.ev)).map(q => [q.id, q.label]));
    if (!opts.some(o => o[0] === ui.squad)) ui.squad = '';
    sel.replaceChildren(...opts.map(([v, l]) => h('option', { value: v, selected: v === ui.squad }, l)));
    sel.hidden = ui.ev === 'ae' || opts.length <= 2;
    const scratchOnly = ui.ev !== 'ae' && (TM.isScratchEvent(s, ui.ev) || TM.isRound(s, ui.ev));
    $('tm-div').hidden = scratchOnly;
  }

  const matches = names => !ui.q || names.some(n => n.toLowerCase().includes(ui.q.toLowerCase()));

  // The round after this event (match play, stepladder). Once entries have advanced, the rows that went
  // through are marked (a roll-off at the cut can make that differ from the places); before that, a line
  // under the top N, drawn only in the event's own standing (handicap or scratch) and only once scores are in.
  function cutInfo(evId, lines, div) {
    const next = TM.nextRounds(s, evId)[0];
    if (!next) return null;
    const went = new Set(s.entries.filter(e => e.ev === next.id && !e.withdrawn && e.from).map(e => e.from));
    if (went.size) return { next, went };
    const own = TM.isRound(s, evId) || (TM.isScratchEvent(s, evId) ? 'scratch' : 'hdcp') === div;
    const n = TM.takeCount(s, next.id), started = lines.filter(l => l.started);
    if (!own || !n || started.length <= n) return null;
    const tied = started[n].place === started[n - 1].place;
    return { next, n, label: '▲ top ' + n + ' advance to ' + next.name + (tied ? ' (tied at the cut: roll-off)' : '') };
  }
  const wentMark = (cut, l) => (cut && cut.went && cut.went.has(l.e.id) ? h('span', { class: 'tm-adv' }, ' → ' + cut.next.name) : null);

  function tieMark(l) {
    if (l.tie) return h('span', { class: 'tm-tie', title: l.rolloff ? 'Tied: settled by a roll-off' : 'Tied: shares the place; the prizes for the places they fill are split equally' }, l.rolloff ? ' RO' : ' T');
    if (l.onScratch) return h('span', { class: 'tm-tie', title: 'Tied on handicap total; placed by the higher scratch score' }, ' s');
    return null;
  }
  const tieNote = lines => (lines.some(l => l.onScratch) ? ' · s = tied on total, placed by higher scratch' : '') +
    (lines.some(l => l.tie && !l.rolloff) ? ' · T = tie, prizes split' : '') + (lines.some(l => l.rolloff) ? ' · RO = roll-off' : '');

  function renderEvent() {
    const ev = TM.evOf(s, ui.ev);
    const div = TM.isScratchEvent(s, ui.ev) ? 'scratch' : ui.div;
    const hd = div === 'hdcp';
    const { lines, cash } = TM.standings(s, ui.ev, div);
    const n = ev.games || 3;
    const shown = n <= 6;   // long blocks (e.g. 8-game Queens qualifying) show totals only on phones anyway
    const ratio = ev.prizeRatio || s.tournament.prizeRatio;
    $('tm-note').textContent = lines.length + ' ' + ev.name + ' entr' + (lines.length === 1 ? 'y' : 'ies') + ' · ' + n + ' games' +
      (ratio ? ' · prize ratio 1 in ' + ratio + ' → top ' + cash + ' ' + cashWord() : '') + (hd ? '' : ' · scratch (no handicap)') + tieNote(lines);
    const gcols = Array.from({ length: n }, (_, i) => i);
    $('tm-thead').replaceChildren(h('tr', null, h('th', null, 'Pl'), h('th', null, ev.size > 2 ? 'Team' : ev.size === 2 ? 'Pair' : 'Bowler'),
      ...gcols.map(i => h('th', { class: 'num hide-sm' + (shown ? '' : ' hide-md') }, 'G' + (i + 1))),
      h('th', { class: 'num' + (hd ? ' hide-sm' : '') }, 'Scratch'), hd ? h('th', { class: 'num hide-sm' }, 'Hdcp') : null,
      hd ? h('th', { class: 'num' }, 'Total') : null, h('th', null, 'Status')));
    const cols = 4 + n + (hd ? 2 : 0);
    const rows = [];
    const totals = new Map();
    let cashDrawn = false, cutDrawn = false;
    const cut = cutInfo(ui.ev, lines, div);
    if (!s.entries.length && !s.tournament.showRoster) {
      $('tm-note').textContent = '';
      $('tm-body').replaceChildren(h('tr', null, h('td', { colspan: cols }, s.tournament.entryCount ?
        s.tournament.entryCount + ' entries so far. The entry list shows here once bowling starts.' : 'No entries yet.')));
      return;
    }
    lines.forEach(l => {
      totals.set(l.e.id, l.scratch);
      if (ui.squad && l.e.squad !== ui.squad) return;
      if (!matches(l.members.map(m => m.b.name).concat(l.e.name || []))) return;
      const cashing = l.place != null && l.place <= cash;
      if (cut && cut.n && !cutDrawn && !ui.q && !ui.squad && rows.length && !(l.started && l.place <= cut.n)) {
        rows.push(h('tr', { class: 'cutline' }, h('td', { colspan: cols }, cut.label)));
        cutDrawn = true;
      }
      if (cash && !cashing && !cashDrawn && !ui.q && !ui.squad && rows.length) {
        rows.push(h('tr', { class: 'cashline' }, h('td', { colspan: cols }, cashLine(cash))));
        cashDrawn = true;
      }
      const sq = TM.squad(s, l.e.squad);
      const nameCell = h('td', null, h('strong', null, TM.entryName(s, l.e)), wentMark(cut, l),
        h('span', { class: 'tm-mem' }, (ev.size > 2 ? l.members.map(m => m.b.name).join(', ') + ' · ' : '') +
          (s.tournament.squads.length > 1 ? sq.label : '') + (l.e.lane ? ' · Lane ' + l.e.lane : '')));
      const changed = lastTotals.size && lastTotals.get(l.e.id) !== l.scratch;
      rows.push(h('tr', { class: 'row' + (cashing ? ' cashing' : '') + (changed ? ' flash' : ''), onclick: () => toggle(l.e.id) },
        h('td', { class: 'pl' }, l.place == null ? '–' : l.place, tieMark(l)), nameCell,
        ...gcols.map(i => cell(l.games[i], 'hide-sm' + (shown ? '' : ' hide-md'))),
        cell(l.started ? l.scratch : null, hd ? 'hide-sm' : ''), hd ? cell(l.started ? l.hdcp : null, 'hide-sm') : null,   // phones: handicap standings show the total only
        hd ? cell(l.started ? l.total : null, 'tot') : null, h('td', null, chip(l.done, n, l.started))));
      if (!ui.open.has(l.e.id)) return;
      if (l.pair) {
        rows.push(h('tr', { class: 'members' }, h('td', null), h('td', { class: 'who', colspan: cols - 1 },
          l.members.map(m => m.b.name + (m.b.avg == null ? '' : ' · avg ' + m.b.avg)).join(' · ') + ' · handicap ' + l.hcGame + ' a game')));
        return;
      }
      const cfg = TM.evOf(s, l.e.ev).hdcp || s.tournament.hdcp || {};
      if (hd && cfg.mode === 'team') {
        rows.push(h('tr', { class: 'members' }, h('td', null), h('td', { class: 'who', colspan: cols - 1 }, 'Team handicap ' + l.hcGame + ' a game')));
      }
      l.members.forEach(m => rows.push(h('tr', { class: 'members' }, h('td', null),
        h('td', { class: 'who' }, m.b.name + (m.b.avg == null ? '' : ' · avg ' + m.b.avg) + (hd && m.h != null ? ' · hdcp ' + m.h : '')),
        ...gcols.map(i => cell(m.gs[i], 'hide-sm' + (shown ? '' : ' hide-md'))), cell(m.n ? m.scratch : null),
        hd ? cell(m.n && m.h != null ? (m.hc ?? m.h * m.n) : null, 'hide-sm') : null, hd ? cell(m.n && m.h != null ? m.scratch + (m.hc ?? m.h * m.n) : null) : null, h('td', null))));
    });
    lastTotals = totals;
    if (cut && cut.n && !cutDrawn && !ui.q && !ui.squad && rows.length) rows.push(h('tr', { class: 'cutline' }, h('td', { colspan: cols }, cut.label)));   // everyone shown is above it (a tie at the cut)
    if (!rows.length) rows.push(h('tr', null, h('td', { colspan: cols }, lines.length ? 'No matches.' : 'No entries in this event.')));
    $('tm-body').replaceChildren(...rows);
  }

  function renderAE() {
    const { lines, cash } = TM.allEvents(s, ui.div);
    const evs = s.tournament.events;
    const hd = ui.div === 'hdcp';
    $('tm-note').textContent = lines.length + ' bowlers entered all-events · prize ratio 1 in ' + (s.tournament.aeRatio || 8) + ' → top ' + cash + ' ' + cashWord() + tieNote(lines);
    $('tm-thead').replaceChildren(h('tr', null, h('th', null, 'Pl'), h('th', null, 'Bowler'),
      ...evs.map(e => h('th', { class: 'num hide-sm' }, e.name)), h('th', { class: 'num' }, 'Scratch'),
      hd ? h('th', { class: 'num hide-sm' }, 'Hdcp') : null, hd ? h('th', { class: 'num' }, 'Total') : null, h('th', null, 'Status')));
    const cols = 4 + evs.length + (hd ? 2 : 0);
    const rows = [];
    let cashDrawn = false;
    lines.forEach(l => {
      if (!matches([l.b.name])) return;
      const cashing = l.place != null && l.place <= cash;
      if (!cashing && !cashDrawn && !ui.q && rows.length) { rows.push(h('tr', { class: 'cashline' }, h('td', { colspan: cols }, cashLine(cash)))); cashDrawn = true; }
      rows.push(h('tr', { class: cashing ? 'cashing' : '' },
        h('td', { class: 'pl' }, l.place == null ? '–' : l.place, tieMark(l)),
        h('td', null, h('strong', null, l.b.name), h('span', { class: 'tm-mem' }, l.b.avg == null ? '' : 'avg ' + l.b.avg + (hd ? ' · hdcp ' + l.h + '/game' : ''))),
        ...evs.map(e => cell(l.per[e.id], 'hide-sm')), cell(l.started ? l.scratch : null),
        hd ? cell(l.started ? l.hdcp : null, 'hide-sm') : null, hd ? cell(l.started ? l.total : null, 'tot') : null,
        h('td', null, chip(l.done, l.of, l.started))));
    });
    if (!rows.length) rows.push(h('tr', null, h('td', { colspan: cols }, 'No all-events entries.')));
    $('tm-body').replaceChildren(...rows);
  }

  // Later rounds: match play (pins carried in, each game with W/L/T, won-lost, bonus pins, total), or a
  // standard round cut from the one before (carried pins + this round's games).
  function renderMatch() {
    const ev = TM.evOf(s, ui.ev), n = ev.games || 3, hd = !TM.isScratchEvent(s, ui.ev), mp = ev.format === 'match';
    const { lines } = TM.standings(s, ui.ev, hd ? 'hdcp' : 'scratch');
    const gcols = Array.from({ length: n }, (_, i) => i);
    $('tm-note').textContent = lines.length + ' in ' + ev.name + ' · ' + n + ' games' + (mp ? ' head to head' : '') + (mp && ev.bonus ? ' · ' + ev.bonus + ' bonus pins a win' : '') +
      (ev.carry ? ' · pins carry over from ' + TM.evOf(s, ev.from).name : '') + (hd ? ' · games shown scratch; totals include handicap' : '') + tieNote(lines);
    $('tm-thead').replaceChildren(h('tr', null, h('th', null, 'Pl'), h('th', null, ev.size > 1 ? 'Entry' : 'Bowler'),
      ev.carry ? h('th', { class: 'num hide-sm' }, 'Carried') : null, ...gcols.map(i => h('th', { class: 'num hide-sm hide-md' }, 'G' + (i + 1))),
      mp ? h('th', { class: 'num' }, 'W-L') : null, hd ? h('th', { class: 'num hide-sm' }, 'Hdcp') : null, mp ? h('th', { class: 'num hide-sm' }, 'Bonus') : null, h('th', { class: 'num' }, 'Total')));
    const cols = 3 + n + (ev.carry ? 1 : 0) + (hd ? 1 : 0) + (mp ? 2 : 0);
    const cut = cutInfo(ui.ev, lines, hd ? 'hdcp' : 'scratch');
    const rows = [];
    let cutDrawn = false;
    lines.forEach(l => {
      if (!matches(l.members.map(m => m.b.name).concat(l.e.name || []))) return;
      if (cut && cut.n && !cutDrawn && !ui.q && rows.length && !(l.started && l.place <= cut.n)) {
        rows.push(h('tr', { class: 'cutline' }, h('td', { colspan: cols }, cut.label))); cutDrawn = true;
      }
      const r = i => (l.res && l.res[i]) || null;
      const g = i => l.games[i] == null ? (r(i) ? h('span', { class: 'tm-wl ' + r(i) }, r(i)) : h('span', { class: 'tm-dim' }, '–')) : [String(l.games[i]), r(i) ? h('span', { class: 'tm-wl ' + r(i) }, r(i)) : null];
      rows.push(h('tr', { class: 'row' },
        h('td', { class: 'pl' }, l.place == null ? '–' : l.place, tieMark(l)),
        h('td', null, h('strong', null, TM.entryName(s, l.e)), wentMark(cut, l), h('span', { class: 'tm-mem' }, l.e.seed ? 'Seed ' + l.e.seed : '')),
        ev.carry ? cell(l.carry, 'hide-sm') : null, ...gcols.map(i => h('td', { class: 'num hide-sm hide-md' }, g(i))),
        mp ? cell(l.w + '-' + l.l + (l.t ? '-' + l.t : '')) : null, hd ? cell(l.hdcp, 'hide-sm') : null, mp ? cell(l.bonus, 'hide-sm') : null, cell(l.grand, 'tot')));
    });
    if (cut && cut.n && !cutDrawn && !ui.q && rows.length) rows.push(h('tr', { class: 'cutline' }, h('td', { colspan: cols }, cut.label)));
    if (!rows.length) rows.push(h('tr', null, h('td', { colspan: cols }, lines.length ? 'No matches.' : ev.name + ' starts once the cut is made.')));
    $('tm-body').replaceChildren(...rows);
  }
  // Stepladder: each game in order, then the places.
  function renderLadder() {
    const ev = TM.evOf(s, ui.ev), hd = !TM.isScratchEvent(s, ui.ev);
    const { lines, games } = TM.ladder(s, ui.ev);
    $('tm-note').textContent = lines.length + ' in the stepladder · one game a match, the winner moves up to meet the next seed' + (hd ? ' · scores include handicap' : '');
    $('tm-thead').replaceChildren(h('tr', null, h('th', null, 'Game'), h('th', null, 'Match'), h('th', null, 'Winner')));
    const side = (e, sc, x) => e ? [h('strong', null, '#' + e.seed + ' ' + TM.entryName(s, e)), ' ' + (sc == null ? '' : sc), x.win === e ? h('span', { class: 'tm-wl W' }, 'W') : null] : h('span', { class: 'tm-dim' }, 'winner of game ' + x.game);
    const rows = games.map(x => h('tr', { class: 'row' }, h('td', { class: 'pl' }, x.game + 1),
      h('td', null, side(x.a, x.sa, x), h('span', { class: 'tm-dim' }, '  vs  '), side(x.b, x.sb, x)),
      h('td', null, x.win ? TM.entryName(s, x.win) : x.tie ? 'Tied: roll-off' : h('span', { class: 'tm-dim' }, '–'))));
    const placed = lines.filter(l => l.place);
    if (placed.length) {
      rows.push(h('tr', { class: 'cutline' }, h('td', { colspan: 3 }, 'Final places')));
      placed.forEach(l => rows.push(h('tr', { class: l.place === 1 ? 'cashing' : '' }, h('td', { class: 'pl' }, l.place), h('td', { colspan: 2 }, h('strong', null, TM.entryName(s, l.e)), l.place === 1 ? ' 🏆' : ''))));
    }
    if (!rows.length) rows.push(h('tr', null, h('td', { colspan: 3 }, 'The stepladder starts once the finalists are set.')));
    $('tm-body').replaceChildren(...rows);
  }

  function toggle(id) { ui.open.has(id) ? ui.open.delete(id) : ui.open.add(id); render(); }
  function render() {
    if (!s) return;
    document.querySelector('.tm-legend span').textContent = smart() ? 'Currently earning SMART scholarship money' : 'Currently in the money';
    header();
    if (!ui.ev) { $('tm-thead').replaceChildren(); $('tm-body').replaceChildren(); $('tm-note').textContent = 'Events have not been set up yet.'; return; }
    const f = ui.ev === 'ae' ? '' : TM.fmt(s, ui.ev);
    ui.ev === 'ae' ? renderAE() : f === 'ladder' ? renderLadder() : TM.isRound(s, ui.ev) ? renderMatch() : renderEvent();
  }

  $('tm-div').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    ui.div = b.dataset.div;
    $('tm-div').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    render();
  });
  $('tm-squad-filter').addEventListener('change', e => { ui.squad = e.target.value; render(); });
  $('tm-search').addEventListener('input', e => { ui.q = e.target.value.trim(); render(); });

  let timer = null;
  async function poll() {
    clearTimeout(timer);
    try {
      const r = await fetch('/t/data/' + encodeURIComponent(slug) + (s ? '?since=' + s.rev : ''), { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        if (d.tournament) { s = d; render(); }
      }
    } catch (e) { /* offline for a moment: try again next tick */ }
    timer = setTimeout(poll, document.hidden ? 60000 : s && anyLive() ? 5000 : 30000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  poll();
})();
