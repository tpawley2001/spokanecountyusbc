// Board desk for one tournament (/api/t/<slug>/). Every change is one POST to ./op; the server
// applies it, logs it, and answers with the whole new state. Other desks pick changes up by
// polling ./state?since=<rev> every 4 seconds.
(function () {
  'use strict';
  const { h } = TM;
  const $ = id => document.getElementById(id);
  const slug = decodeURIComponent(location.pathname.replace(/\/+$/, '').split('/').pop());
  let s = null, forms = {}, posted = { season: '', rows: {} };
  const ui = { openEdit: new Set(), tab: 'entries', filter: 'all', q: '', unpaid: false, gone: false, squad: '', sev: '', lsquad: '', lq: '', lnotin: false, lunpaid: false };
  const SRC = { online: ['Online form', 'badge-blue'], paper: ['Paper form', 'badge-gold'], board: ['Board', 'badge-green'],
    tb: ['TournamentBowl', 'badge-blue'], walkin: ['Walk-in', 'badge-gold'] };
  const money = n => '$' + (Math.round(n * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: n % 1 ? 2 : 0 });

  function toast(msg, bad) {
    const t = $('bd-toast'); t.textContent = msg; t.style.background = bad ? 'var(--red)' : ''; t.classList.add('on');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), bad ? 4000 : 1800);
  }
  async function op(body, okMsg) {
    try {
      const r = await fetch('op', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast(d.error || 'Not saved (' + r.status + ')', true); return null; }
      s = d.state; if (okMsg || (d.result && d.result.note)) toast([okMsg, d.result && d.result.note].filter(Boolean).join(' · '));
      render();
      return d;
    } catch (e) { toast('Not saved: no connection. Try again.', true); return null; }
  }
  const evName = id => TM.evOf(s, id).name;
  const active = () => s.entries.filter(e => !e.withdrawn);
  // Doubles lineup: partners bowl across a lane pair. Teams of a pair in spot order (A+1, B+2, …):
  // a set order first (entry.order), then the odd lane's teams, then the even lane's.
  const laneNum = e => parseInt(e.lane, 10) || 0;
  const pairKey = e => { const n = laneNum(e); return n > 0 ? String(n % 2 ? n : n - 1) : ''; };
  const pairSort = (a, b) => (a.order ?? 999) - (b.order ?? 999) || laneNum(a) - laneNum(b) || a.ev.localeCompare(b.ev) || TM.entryName(s, a).localeCompare(TM.entryName(s, b));
  const isDoubles = list => list.length > 0 && list.every(e => e.members.length === 2);
  const pairTeams = (list, key) => list.filter(e => pairKey(e) === key).sort(pairSort);
  const letter = i => String.fromCharCode(65 + i);
  // ---------- check against the posted season averages (by USBC #) ----------
  // Flags every bowler whose entering average isn't their highest posted average with 21+ games.
  // Lower than posted, or 10+ pins off, is red; a few pins higher (maybe a league outside the county) is amber.
  const postedFor = b => { const u = String(b.usbc || '').replace(/\s+/g, ''); return u ? posted.rows[u] || null : null; };
  // Sport leagues (S on the yearbook) are compared only with Sport: a standard entry is checked against the
  // highest standard average; a Sport average entered in place of it is red; a bowler with only a Sport
  // average is flagged to rerate with the USBC Sport chart (a rerate can't be lower than the Sport average).
  const fmtL = l => l.a + (l.s ? ' Sport' : '') + ' (' + l.l + ', ' + l.g + ' g)';
  function avgIssue(e, m) {
    const b = TM.bowler(s, m), p = postedFor(b);
    if (!p) return null;
    const a = TM.avgIn(s, e, m), blank = a == null || a === '';
    if (avgKept(e, m)) return null;
    if (p.best) {
      if (a === p.best.a) return null;
      if (p.sport && a === p.sport.a) return { e, m, b, a, p, ref: p.best, kind: 'sport', bad: true };
      return { e, m, b, a, p, ref: p.best, bad: blank || a < p.best.a || Math.abs(a - p.best.a) >= 10 };
    }
    if (!p.sport) return null;
    return { e, m, b, a, p, ref: p.sport, kind: 'sportOnly', bad: blank || a < p.sport.a };
  }
  // "Keep as is": the board checked it. Division: e.divKeep; average: e.avgOk[bowler] = the average accepted
  // (a later change to it brings the warning back).
  const avgKept = (e, m) => !!e.avgOk && m in e.avgOk && e.avgOk[m] === (TM.avgIn(s, e, m) ?? null);
  const keepBtn = (label, title, body, msg) => h('button', { type: 'button', class: 'bd-btn small', title,
    onclick: () => confirm(title + '?') && op({ op: 'entry.keep', ...body }, msg) }, label);
  const keepAvg = x => keepBtn('Keep as is', 'Keep ' + x.b.name + '\'s average at ' + (x.a ?? 'blank') + ' (checked)', { id: x.e.id, kind: 'avg', bowler: x.m }, x.b.name + ': average kept');
  const avgIssues = () => active().flatMap(e => e.members.map(m => avgIssue(e, m)).filter(Boolean));
  function usePosted(x) {
    if (!x.p.best) return;
    const own = x.e.avg && x.e.avg[x.m] != null;
    op(own ? { op: 'entry.update', id: x.e.id, set: { avg: { [x.m]: x.p.best.a } } } : { op: 'bowler.update', id: x.m, set: { avg: x.p.best.a } },
      x.b.name + ': average set to ' + x.p.best.a);
  }
  const avgBadge = x => h('span', { class: 'badge ' + (x.bad ? 'badge-red' : 'badge-gold'), title: 'Posted ' + posted.season + ': ' + x.p.leagues.map(fmtL).join(', ') },
    x.kind === 'sport' ? 'Avg ' + x.a + ' is the Sport avg · standard ' + x.p.best.a
      : x.kind === 'sportOnly' ? 'Avg ' + (x.a ?? '?') + ' · Sport only ' + x.p.sport.a + ': rerate'
      : 'Avg ' + (x.a ?? '?') + ' · posted ' + x.p.best.a);
  // An entry whose team average is outside its division's range (moves on its own when an average changes;
  // this catches the ones entered that way).
  function divIssue(e) {
    const to = TM.divEvent(s, e);
    return to === e.ev ? null : { e, to, a: TM.teamAvg(s, e) };
  }
  const divBadge = x => [h('span', { class: 'badge badge-red', title: x.to ? 'Team average ' + x.a + ' fits ' + evName(x.to) : 'No division fits a team average of ' + x.a },
      'Team avg ' + x.a + (x.to ? ': belongs in ' + (TM.evOf(s, x.to).short || evName(x.to)) : ': fits no division')),
    x.to ? [' ', h('button', { type: 'button', class: 'bd-btn small', onclick: () => op({ op: 'entry.rediv', id: x.e.id }, TM.entryName(s, x.e) + ' moved to ' + evName(x.to)) }, 'Move to ' + evName(x.to))] : null,
    ' ', keepBtn('Keep as is', 'Keep ' + TM.entryName(s, x.e) + ' in ' + evName(x.e.ev) + ' (checked)', { id: x.e.id, kind: 'div' }, TM.entryName(s, x.e) + ' kept in ' + evName(x.e.ev))];
  function renderAvgCheck() {
    const box = $('e-avgcheck');
    if (!posted.season) { box.replaceChildren(); return; }
    const divs = active().map(divIssue).filter(Boolean);
    const divBox = divs.length ? h('div', { class: 'bd-avgcheck tm-note' }, h('strong', null, '⚠ ' + divs.length + ' team' + (divs.length === 1 ? ' is' : 's are') + ' outside their division\'s team-average range'),
      divs.filter(x => x.to).length > 1 ? [' ', h('button', { type: 'button', class: 'bd-btn small', onclick: () => confirm('Move all ' + divs.filter(x => x.to).length + ' teams to the division their team average fits? Their scores go with them.') && op({ op: 'entry.rediv' }, 'Teams moved') }, 'Move all')] : null,
      ...divs.map(x => h('div', null, TM.entryName(s, x.e) + ' · ' + evName(x.e.ev) + (x.e.squad ? ' · ' + TM.squad(s, x.e.squad).label : '') + ' ', ...divBadge(x)))) : null;
    const kept = active().flatMap(e => [
      ...(TM.divKept(s, e) ? [{ e, label: TM.entryName(s, e) + ': kept in ' + evName(e.ev) + ' (team avg ' + TM.teamAvg(s, e) + ')', body: { id: e.id, kind: 'div' } }] : []),
      ...e.members.filter(m => avgKept(e, m)).map(m => ({ e, label: TM.bowler(s, m).name + ': average ' + (TM.avgIn(s, e, m) ?? 'blank') + ' kept (' + TM.entryName(s, e) + ')', body: { id: e.id, kind: 'avg', bowler: m } }))]);
    const keptBox = kept.length ? h('details', { class: 'bd-avgcheck' }, h('summary', null, '✓ Kept as is after checking (' + kept.length + ')'),
      ...kept.map(k => h('div', null, k.label + ' ', h('button', { type: 'button', class: 'bd-btn small', onclick: () => op({ op: 'entry.keep', ...k.body, undo: true }, 'Warning back on') }, 'Undo')))) : null;
    const list = avgIssues().sort((a, b) => b.bad - a.bad || Math.abs((b.a || 0) - b.ref.a) - Math.abs((a.a || 0) - a.ref.a));
    const onList = new Set(active().flatMap(e => e.members).filter(m => postedFor(TM.bowler(s, m))));
    if (!list.length) { box.replaceChildren(...[divBox, h('p', { class: 'tm-note' }, '✓ Every bowler on the posted ' + posted.season + ' averages list (' + onList.size + ') is entered at their highest 21+ game average.'), keptBox].filter(Boolean)); return; }
    const red = list.filter(x => x.bad).length;
    box.replaceChildren(...[divBox].filter(Boolean), h('details', { class: 'bd-avgcheck', open: ui.avgOpen, ontoggle: ev => { ui.avgOpen = ev.target.open; } },
      h('summary', null, '⚠ ' + list.length + ' average' + (list.length === 1 ? '' : 's') + ' differ from the posted ' + posted.season + ' list' + (red ? ' (' + red + ' lower or 10+ pins off)' : '')),
      h('p', { class: 'tm-note' }, 'Matched by USBC #. "Posted" is the bowler\'s highest ' + posted.season + ' standard-league average with 21+ games. Sport leagues (S on the posted list) are kept apart: a Sport average entered in place of the standard one is red, and a bowler with only a Sport average is flagged to rerate with the USBC Sport chart. Youth bowlers can qualify with 12 games, and leagues outside the county aren\'t on the list, so check before changing. Changing an average changes the handicap.'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tm-table' },
        h('thead', null, h('tr', null, h('th', null, 'Bowler'), h('th', null, 'Entry'), h('th', null, 'Entered'), h('th', null, 'Posted (league, games)'), h('th', null, ''))),
        h('tbody', null, ...list.map(x => h('tr', null,
          h('td', null, h('strong', null, x.b.name), h('div', { class: 'bd-mini' }, x.b.usbc)),
          h('td', null, TM.entryName(s, x.e), h('div', { class: 'bd-mini' }, evName(x.e.ev) + (x.e.squad ? ' · ' + TM.squad(s, x.e.squad).label : ''))),
          h('td', null, h('span', { class: 'badge ' + (x.bad ? 'badge-red' : 'badge-gold') }, x.a ?? '–')),
          h('td', null, h('strong', null, x.ref.a), (x.ref.s ? ' Sport' : '') + ' (' + x.ref.l + ', ' + x.ref.g + ' g)',
            x.kind === 'sport' ? h('div', { class: 'bd-mini' }, 'Entered at their Sport average ' + x.p.sport.a + ' (' + x.p.sport.l + ')') : null,
            x.kind === 'sportOnly' ? h('div', { class: 'bd-mini' }, 'Sport league only: rerate with the USBC Sport chart') : null,
            x.p.leagues.length > 1 ? h('div', { class: 'bd-mini' }, 'All: ' + x.p.leagues.map(l => l.a + (l.s ? 'S' : '') + ' ' + l.l + ' ' + l.g + 'g').join(' · ')) : null),
          h('td', null, !x.p.best ? '' : [h('button', { type: 'button', class: 'bd-btn small', onclick: () => { if (confirm('Change ' + x.b.name + '\'s average from ' + (x.a ?? 'blank') + ' to ' + x.p.best.a + '? The handicap changes with it.')) usePosted(x); } }, 'Use ' + x.p.best.a), ' '], keepAvg(x)))))))), keptBox);
  }

  // ---------- tabs ----------
  function showTab(tab) {
    const b = $('bd-tabs').querySelector('button[data-tab="' + tab + '"]'); if (!b) return false;
    ui.tab = tab;
    $('bd-tabs').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    document.querySelectorAll('.bd-panel').forEach(p => p.classList.toggle('on', p.id === 'p-' + ui.tab));
    return true;
  }
  $('bd-tabs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    showTab(b.dataset.tab);
    render(true);
  });
  // A reload keeps the tab and the squads picked on Check-in and Scores (this browser tab only).
  const UI_KEY = 'bd-ui:' + location.pathname, UI_KEEP = ['tab', 'squad', 'sev', 'lsquad'];
  window.addEventListener('pagehide', () => {
    try { sessionStorage.setItem(UI_KEY, JSON.stringify(Object.fromEntries(UI_KEEP.map(k => [k, ui[k]])))); } catch (_) { /* private mode */ }
  });
  try {
    const saved = JSON.parse(sessionStorage.getItem(UI_KEY) || '{}');
    if (saved.tab) showTab(String(saved.tab));
    for (const k of ['squad', 'sev', 'lsquad']) if (typeof saved[k] === 'string') ui[k] = saved[k];
  } catch (_) { /* nothing saved */ }

  // ---------- add-entry form ----------
  function formEvent() { return s.tournament.events.find(e => e.id === $('f-ev').value); }
  function buildForm(keep) {
    const t = s.tournament;
    const cur = $('f-ev').value;
    $('f-ev').replaceChildren(...t.events.map(e => h('option', { value: e.id, selected: e.id === cur }, e.name + (e.size > 1 ? ' (' + e.size + ' bowlers)' : ''))));
    if (!keep || cur !== $('f-ev').value) onEventChange();
  }
  function onEventChange(prefill) {
    const ev = formEvent();
    if (!ev) { $('f-bowlers').replaceChildren(h('p', { class: 'tm-note' }, 'Add events on the Setup tab first.')); return; }
    $('f-team-wrap').style.display = ev.size > 1 ? '' : 'none';
    $('f-bowlers').replaceChildren(...Array.from({ length: ev.size }, (_, i) => bowlerBox(i, prefill && prefill.members && prefill.members[i])));
    const sqs = s.tournament.squads.filter(q => (q.events || []).includes(ev.id));
    $('f-squad').replaceChildren(...(sqs.length === 1 ? [] : [h('option', { value: '' }, sqs.length ? 'Pick a squad…' : 'No squad yet')]),
      ...sqs.map(q => h('option', { value: q.id }, q.label)));
    fee();
  }
  function bowlerBox(i, pre) {
    pre = pre || {};
    const msg = h('div', { class: 'bd-mini' });
    const usbc = h('input', { placeholder: 'USBC # (1234-56789)', 'data-k': 'usbc', value: pre.usbc || '' });
    const name = h('input', { placeholder: 'First Last', 'data-k': 'name', value: pre.name || '' });
    const avg = h('input', { type: 'number', min: 0, max: 300, placeholder: 'Avg', 'data-k': 'avg', value: pre.avg || '' });
    const look = h('button', { type: 'button', class: 'bd-btn small', onclick: () => lookup(usbc, name, avg, msg) }, 'Look up');
    return h('div', { class: 'bd-bowler' }, h('div', { class: 'bd-bowler-h' }, 'Bowler ' + (i + 1)),
      h('div', { class: 'bd-row three' }, usbc, avg, look), h('div', { class: 'bd-row', style: 'grid-template-columns:1fr' }, name), msg);
  }
  // Looks the bowler up in every tournament already in the system (by USBC #, else by name).
  async function lookup(usbc, name, avg, msg) {
    const u = usbc.value.trim(), n = name.value.trim();
    if (!u && n.length < 3) { msg.className = 'bd-mini warn'; msg.textContent = 'Type a USBC # or at least part of a name.'; return; }
    msg.className = 'bd-mini'; msg.textContent = 'Looking…';
    try {
      const r = await fetch('../bowler?' + (u ? 'usbc=' + encodeURIComponent(u) : 'name=' + encodeURIComponent(n)));
      const d = await r.json();
      const pb = d.posted && d.posted.best;
      const ps = d.posted && d.posted.sport;
      const pnote = d.posted ? ' Posted ' + d.posted.season + ' list: ' + (pb ? 'highest standard ' + pb.a + ' (' + pb.l + ', ' + pb.g + ' games)' : 'no standard league with 21+ games (' + d.posted.leagues.map(x => x.a + (x.s ? 'S' : '') + ' in ' + x.g + ' g').join(', ') + ')') + '.'
        + (ps ? ' Sport ' + ps.a + ' (' + ps.l + ')' + (pb ? ', not used in place of the standard average.' : ': Sport only, rerate it with the USBC Sport chart.') : '') : '';
      if ((!d.hits || !d.hits.length) && d.posted) {
        if (!name.value) name.value = d.posted.name;
        if (!avg.value && pb) avg.value = pb.a;
        msg.className = 'bd-mini ok'; msg.textContent = 'From the posted averages.' + pnote + ' Check it is the average this tournament uses.'; return;
      }
      if (!d.hits || !d.hits.length) { msg.className = 'bd-mini warn'; msg.textContent = 'Not in any tournament here yet. Type the name and average from bowl.com or the entry form.'; return; }
      const hit = d.hits[0];
      if (u || d.hits.length === 1) {
        name.value = hit.name; if (!usbc.value) usbc.value = hit.usbc || ''; if (!avg.value && hit.avg != null) avg.value = hit.avg;
        msg.className = 'bd-mini ok'; msg.textContent = 'Found in ' + hit.tournament + ' (avg ' + (hit.avg ?? '?') + ').' + pnote + ' Check the average is the one this tournament uses.';
      } else {
        msg.className = 'bd-mini'; msg.replaceChildren('Pick: ', ...d.hits.slice(0, 6).map(x => h('button', { type: 'button', class: 'bd-btn small', style: 'margin:0.1rem',
          onclick: () => { name.value = x.name; usbc.value = x.usbc || ''; avg.value = x.avg ?? ''; msg.className = 'bd-mini ok'; msg.textContent = 'From ' + x.tournament + '.'; } },
          x.name + (x.usbc ? ' · ' + x.usbc : '') + ' · ' + (x.avg ?? '?'))));
      }
    } catch (e) { msg.className = 'bd-mini warn'; msg.textContent = 'Lookup failed.'; }
  }
  function fee() {
    const ev = formEvent(); if (!ev) return;
    const f = ev.fee || 0;
    const total = ev.feePer === 'entry' ? f : f * ev.size;
    $('f-fee').textContent = f ? 'Fee: ' + money(total) + (ev.feePer === 'entry' ? ' per entry' : ' (' + ev.size + ' × ' + money(f) + ')') : '';
  }
  $('f-ev').addEventListener('change', () => onEventChange());
  $('bd-form').addEventListener('submit', async e => {
    e.preventDefault();
    const ev = formEvent(); if (!ev) return;
    const msg = $('f-msg');
    const members = [...$('f-bowlers').children].map(b => ({ usbc: b.querySelector('[data-k=usbc]').value.trim(),
      name: b.querySelector('[data-k=name]').value.trim(), avg: b.querySelector('[data-k=avg]').value.trim(), aeH: $('f-aeh').checked, aeS: $('f-aes').checked }));
    const d = await op({ op: 'entry.add', ev: ev.id, squad: $('f-squad').value, lane: $('f-lane').value, name: $('f-team').value,
      members, paid: $('f-paid').checked, method: $('f-method').value, note: $('f-note').value, formAt: $('bd-form').dataset.formAt || undefined });
    if (!d) { msg.className = 'bd-mini warn'; msg.textContent = 'Not added. See the message at the bottom.'; return; }
    msg.className = 'bd-mini ok';
    msg.textContent = 'Added. ' + active().filter(x => x.ev === ev.id).length + ' ' + ev.name + ' entries now.';
    $('bd-form').reset(); delete $('bd-form').dataset.formAt; buildForm(); onEventChange();
  });

  // ---------- entries list ----------
  function entryRow(e) {
    const t = s.tournament;
    const paid = h('input', { type: 'checkbox', checked: e.paid, 'aria-label': 'Paid', onchange: ev => op({ op: 'entry.update', id: e.id, set: { paid: ev.target.checked } }, ev.target.checked ? 'Marked paid' : 'Marked unpaid') });
    const edit = h('details', { class: 'bd-edit', open: ui.openEdit.has(e.id), ontoggle: ev => { ev.target.open ? ui.openEdit.add(e.id) : ui.openEdit.delete(e.id); } }, h('summary', null, 'Edit'),
      ...e.members.map((m, i) => {
        const b = TM.bowler(s, m);
        const nm = h('input', { value: b.name, 'aria-label': 'Name' }), us = h('input', { value: b.usbc || '', placeholder: 'USBC #', 'aria-label': 'USBC #' });
        const own = e.avg && e.avg[m] != null;
        const av = h('input', { type: 'number', value: TM.avgIn(s, e, m) ?? '', placeholder: 'avg', 'aria-label': 'Average', title: own ? 'Average for this entry only' : 'Average (all their entries)' });
        return [h('div', { class: 'bd-row' }, nm, us, av, h('button', { type: 'button', class: 'bd-btn small', onclick: async () => {
          const set = { name: nm.value, usbc: us.value };
          if (!own) set.avg = av.value;
          const ok = await op({ op: 'bowler.update', id: b.id, set }, 'Bowler saved');
          if (ok && own) op({ op: 'entry.update', id: e.id, set: { avg: { [m]: av.value } } }, 'Saved (average for this entry)');
        } }, 'Save'),
          h('button', { type: 'button', class: 'bd-btn small', onclick: () => replace(e, i) }, 'Replace…')),
          // all-events is per bowler and per division (sold separately)
          h('div', { class: 'bd-check', style: 'gap:1.2rem' }, ...[['aeH', 'hdcp', 'Handicap'], ['aeS', 'scratch', 'Scratch']].map(([k, div, label]) => h('label', null,
            h('input', { type: 'checkbox', checked: TM.inAE(b, div), onchange: ev => op({ op: 'bowler.update', id: b.id, set: { [k]: ev.target.checked } }, label + ' all-events ' + (ev.target.checked ? 'on' : 'off')) }),
            ' ' + label + ' all-events')))];
      }),
      h('div', { class: 'bd-row' },
        h('select', { 'aria-label': 'Squad', onchange: ev => op({ op: 'entry.update', id: e.id, set: { squad: ev.target.value } }, 'Squad changed') },
          h('option', { value: '' }, 'No squad'), ...t.squads.filter(q => (q.events || []).includes(e.ev)).map(q => h('option', { value: q.id, selected: q.id === e.squad }, q.label))),
        h('select', { 'aria-label': 'Event', onchange: ev => op({ op: 'entry.update', id: e.id, set: { ev: ev.target.value } }, 'Moved') },
          ...t.events.filter(x => x.size === e.members.length).map(x => h('option', { value: x.id, selected: x.id === e.ev }, x.name)))),
      h('div', { class: 'bd-row' },
        h('input', { value: e.name || '', placeholder: 'Team name', 'aria-label': 'Team name', onchange: ev => op({ op: 'entry.update', id: e.id, set: { name: ev.target.value } }, 'Saved') }),
        h('select', { 'aria-label': 'Paid by', onchange: ev => op({ op: 'entry.update', id: e.id, set: { method: ev.target.value } }, 'Saved') },
          ...['', 'Cash', 'Check', 'Card', 'PayPal/Venmo'].map(x => h('option', { value: x, selected: x === (e.method || '') }, x || 'Paid by…')))),
      h('div', { class: 'bd-row', style: 'grid-template-columns:1fr' },
        h('input', { value: e.note || '', placeholder: 'Board note', 'aria-label': 'Note', onchange: ev => op({ op: 'entry.update', id: e.id, set: { note: ev.target.value } }, 'Note saved') })),
      e.contact && (e.contact.name || e.contact.email) ? h('div', { class: 'bd-mini' }, 'Contact: ' + [e.contact.name, e.contact.email, e.contact.phone].filter(Boolean).join(' · ')) : null);
    return h('tr', { class: e.withdrawn ? 'bd-withdrawn' : '' },
      h('td', null, h('strong', null, TM.entryName(s, e)), h('span', { class: 'tm-mem' }, e.members.map(m => {
        const b = TM.bowler(s, m), a = TM.avgIn(s, e, m); return b.name.split(' ')[0] + ': ' + (b.usbc || 'no USBC #') + ' · ' + (a == null ? 'avg ?' : 'avg ' + a + (a !== b.avg ? ' (this entry)' : '')) + (TM.inAE(b, 'hdcp') ? ' · A/E hdcp' : '') + (TM.inAE(b, 'scratch') ? ' · A/E scratch' : '');
      }).join(' / ')), e.note ? h('span', { class: 'tm-mem' }, '📝 ' + e.note) : null, e.withdrawn ? null : edit),
      h('td', null, evName(e.ev)),
      h('td', { class: 'hide-sm' }, (e.squad ? TM.squad(s, e.squad).label : h('span', { class: 'badge badge-red' }, 'no squad')), e.lane ? ' · L' + e.lane : ''),
      h('td', null, h('span', { class: 'badge ' + (SRC[e.src] || SRC.board)[1] }, (SRC[e.src] || SRC.board)[0])),
      h('td', null, e.withdrawn ? '' : paid, e.paid && e.method ? h('span', { class: 'tm-mem' }, e.method) : null,
        !e.paid && e.paidBy ? h('span', { class: 'tm-mem' }, e.members.filter(m => TM.memberPaid(e, m)).map(m => TM.bowler(s, m).name.split(' ')[0]).join(', ') + ' paid') : null),
      h('td', null, h('button', { type: 'button', class: 'bd-btn small', onclick: () => {
        if (!e.withdrawn && !confirm('Withdraw ' + TM.entryName(s, e) + ' from ' + evName(e.ev) + '? It drops off the standings (you can undo this).')) return;
        op({ op: 'entry.withdraw', id: e.id, undo: !!e.withdrawn }, e.withdrawn ? 'Entry put back' : 'Entry withdrawn');
      } }, e.withdrawn ? 'Undo withdraw' : 'Withdraw')));
  }
  function replace(e, i) {
    const old = TM.bowler(s, e.members[i]);
    const name = prompt('Replace ' + old.name + ' in this entry. New bowler\'s name (First Last):');
    if (!name) return;
    const usbc = prompt('USBC # for ' + name + ' (leave blank if unknown):') || '';
    const avg = prompt('Entering average for ' + name + ':') || '';
    op({ op: 'entry.replace', id: e.id, index: i, member: { name, usbc, avg } }, old.name + ' replaced by ' + name);
  }
  function renderEntries() {
    const opts = [['all', 'All']].concat(s.tournament.events.map(e => [e.id, e.name]));
    $('e-filter').replaceChildren(...opts.map(([id, n]) => h('button', { type: 'button', 'aria-pressed': String(ui.filter === id),
      onclick: () => { ui.filter = id; renderEntries(); } }, n)));
    const q = ui.q.toLowerCase();
    const list = s.entries.filter(e => (ui.gone || !e.withdrawn) && (ui.filter === 'all' || e.ev === ui.filter) && (!ui.unpaid || !e.paid) &&
      (!q || TM.entryName(s, e).toLowerCase().includes(q) || (e.name || '').toLowerCase().includes(q) || e.members.some(m => (TM.bowler(s, m).usbc || '').includes(q))));
    const act = active();
    const owed = act.reduce((a, e) => a + TM.feeFor(s, e), 0);
    const paid = act.reduce((a, e) => a + TM.paidAmount(s, e), 0);
    const bowlers = new Set(act.flatMap(e => e.members)).size;
    $('e-totals').replaceChildren(
      h('span', null, h('b', null, act.length), ' entries'), h('span', null, h('b', null, bowlers), ' bowlers'),
      h('span', null, h('b', null, act.filter(e => !e.paid).length), ' unpaid'),
      owed ? h('span', null, 'Fees ', h('b', null, money(paid)), ' of ' + money(owed) + ' paid') : null,
      ...s.tournament.events.map(ev => h('span', null, ev.name + ' ', h('b', null, act.filter(e => e.ev === ev.id).length))));
    renderAvgCheck();
    $('e-body').replaceChildren(...list.slice().reverse().map(entryRow));
    if (!list.length) $('e-body').replaceChildren(h('tr', null, h('td', { colspan: 6 }, s.entries.length ? 'No entries match.' : 'No entries yet.')));
  }
  $('e-search').addEventListener('input', e => { ui.q = e.target.value.trim(); renderEntries(); });
  $('e-unpaid').addEventListener('change', e => { ui.unpaid = e.target.checked; renderEntries(); });
  $('e-gone').addEventListener('change', e => { ui.gone = e.target.checked; renderEntries(); });

  // ---------- online-form inbox ----------
  function renderInbox() {
    const items = (s.inbox || []).slice().reverse();
    const holds = items.filter(i => i.status === 'hold');
    $('inbox-count').textContent = holds.length || '';
    if (ui.tab !== 'inbox') return;
    const t = s.tournament;
    $('i-help').textContent = t.form ? 'Entries sent on the site\'s "' + ((forms[t.form] || {}).name || t.form) + '" online form' + (t.formSince ? ' since ' + t.formSince : '') +
      '. Most go straight in as unpaid entries. One that needs a person (no average, a squad the form doesn\'t say, a rule the board hasn\'t set) waits here: add it with "Fill the add form", or set the rule and "Try again".' :
      'No online form is linked to this tournament (Setup → Online entry form).';
    if (!items.length) { $('i-list').replaceChildren(h('p', { class: 'tm-note' }, 'Nothing from the online form yet.')); return; }
    const raw = v => Object.entries(v || {}).filter(([, x]) => x).map(([k, x]) => k.replace(/_/g, ' ') + ': ' + x).join(' · ');
    $('i-list').replaceChildren(...items.map(i => h('div', { class: 'bd-inbox' + (i.status === 'hold' ? ' hold' : '') },
      h('div', null, h('strong', null, i.who || 'Entry'), ' · sent ' + new Date(i.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) + ' · ',
        i.status === 'added' ? h('span', { class: 'badge badge-green' }, 'Added') : i.status === 'dupe' ? h('span', { class: 'badge badge-blue' }, 'Already entered by hand') :
          i.status === 'dismissed' ? h('span', { class: 'badge badge-gold' }, 'Dismissed') : h('span', { class: 'badge badge-red' }, 'Waiting: ' + i.reason)),
      i.entries && i.entries.length ? h('div', { class: 'bd-mini' }, i.entries.map(id => { const e = s.entries.find(x => x.id === id); return e ? evName(e.ev) + ': ' + TM.entryName(s, e) + (e.withdrawn ? ' (withdrawn)' : '') : ''; }).join(' · ')) : null,
      h('div', { class: 'bd-raw' }, raw(i.values)),
      i.status === 'hold' || i.status === 'dismissed' ? h('div', { class: 'bd-actions' },
        i.status === 'hold' ? h('button', { type: 'button', class: 'bd-btn small primary', onclick: () => prefill(i) }, 'Fill the add form') : null,
        i.status === 'hold' ? h('button', { type: 'button', class: 'bd-btn small', onclick: () => op({ op: 'inbox.retry', at: i.at }, 'Tried again') }, 'Try again') : null,
        h('button', { type: 'button', class: 'bd-btn small', onclick: () => op({ op: 'inbox.dismiss', at: i.at, undo: i.status === 'dismissed' }, 'Saved') },
          i.status === 'dismissed' ? 'Undo dismiss' : 'Dismiss (entered another way)')) : null)));
  }
  // Copy what the form says into the add-entry form, so a person can finish the entry.
  function prefill(i) {
    const v = i.values || {};
    const names = Object.keys(v).filter(k => /_name$/.test(k) && k !== 'contact_name' && k !== 'team_name' && v[k]);
    const base = k => k.replace(/_name$/, '');
    const pick = (b, ...ks) => ks.map(k => v[b + '_' + k]).find(x => x) || '';
    let members = names.map(k => ({ name: v[k], usbc: pick(base(k), 'id', 'usbc'), avg: pick(base(k), 'avg', 'prev_avg', 'cur_avg', 'jan_avg') }));
    if (!members.length && v.contact_name) members = [{ name: v.contact_name, usbc: v.usbc_number || '', avg: v.average || '' }];
    document.querySelector('[data-tab=entries]').click();
    const ev = s.tournament.events.find(e => e.size === members.length) || formEvent();
    if (ev) $('f-ev').value = ev.id;
    onEventChange({ members });
    $('f-team').value = v.team_name || '';
    $('f-note').value = 'Online form ' + new Date(i.at).toLocaleDateString() + (v.contact_name ? ', from ' + v.contact_name : '') + (v.contact_phone ? ' ' + v.contact_phone : '');
    $('bd-form').dataset.formAt = i.at;
    $('f-msg').className = 'bd-mini warn'; $('f-msg').textContent = 'Filled from the online form (' + i.reason + '). Check the event, squad and averages, then Add.';
    $('bd-form').scrollIntoView({ behavior: 'smooth' });
  }

  // ---------- squads, lanes, check-in ----------
  function squadOptions(sel, cur) {
    sel.replaceChildren(...s.tournament.squads.map(q => h('option', { value: q.id, selected: q.id === cur }, q.label + ' — ' + TM.squadState(s, q.id))),
      ...(s.entries.some(e => !e.squad && !e.withdrawn) ? [h('option', { value: '', selected: cur === '' }, 'No squad')] : []));
  }
  function renderLanes() {
    if (!ui.lsquad && s.tournament.squads.length) ui.lsquad = s.tournament.squads[0].id;
    squadOptions($('l-squad'), ui.lsquad);
    const ck = s.checkin || {};
    const q = ui.lq.toLowerCase();
    const inSquad = active().filter(e => e.squad === ui.lsquad);
    const dbl = isDoubles(inSquad);
    const spotOf = new Map();   // entry id → index in its lane pair (doubles)
    if (dbl) [...new Set(inSquad.map(pairKey).filter(Boolean))].forEach(k => pairTeams(inSquad, k).forEach((e, i) => spotOf.set(e.id, i)));
    const list = active().filter(e => e.squad === ui.lsquad && (!q || TM.entryName(s, e).toLowerCase().includes(q)) && (!ui.lnotin || e.members.some(m => !ck[m])) && (!ui.lunpaid || !e.paid))
      .sort(dbl ? (a, b) => (parseInt(pairKey(a), 10) || 999) - (parseInt(pairKey(b), 10) || 999) || (spotOf.get(a.id) ?? 99) - (spotOf.get(b.id) ?? 99) || pairSort(a, b)
        : (a, b) => (parseInt(a.lane, 10) || 999) - (parseInt(b.lane, 10) || 999) || a.ev.localeCompare(b.ev) || TM.entryName(s, a).localeCompare(TM.entryName(s, b)));
    const moveTeam = (e, d) => {
      const teams = pairTeams(inSquad, pairKey(e)), i = teams.indexOf(e), j = i + d;
      if (i < 0 || j < 0 || j >= teams.length) return;
      [teams[i], teams[j]] = [teams[j], teams[i]];
      op({ op: 'entry.order', ids: teams.map(x => x.id) }, 'Lineup saved');
    };
    const moveBowler = (e, i) => {   // bowler i goes up one (for doubles: swap partners between the lanes)
      const m = e.members.slice(); [m[i - 1], m[i]] = [m[i], m[i - 1]];
      op({ op: 'entry.lineup', id: e.id, members: m }, 'Lineup saved');
    };
    const rename = id => {
      const b = TM.bowler(s, id);
      const name = (prompt('Correct the name for ' + b.name + ':', b.name) || '').trim();
      if (name && name !== b.name) op({ op: 'bowler.update', id, set: { name } }, 'Name saved');
    };
    const setAvg = (e, m) => {   // entering average from check-in; the handicap follows it
      const b = TM.bowler(s, m), cur = TM.avgIn(s, e, m), p = postedFor(b);
      const hint = p ? '\nPosted ' + posted.season + ': ' + p.leagues.map(fmtL).join(', ') : '';
      const v = prompt('Average for ' + b.name + ' (now ' + (cur ?? 'blank') + '):' + hint, cur ?? (p && p.best ? p.best.a : ''));
      if (v == null || v.trim() === '' || +v === cur) return;
      const a = Number(v.trim());
      if (!Number.isInteger(a) || a < 0 || a > 300) { alert('The average must be a whole number from 0 to 300.'); return; }
      const own = e.avg && e.avg[m] != null;
      if (p && p.sport && a === p.sport.a && p.best && !confirm(a + ' is ' + b.name + '\'s Sport-league average. Their standard average is ' + p.best.a + '. Use the Sport average anyway?')) return;
      const after = e.members.map(x => x === m ? a : TM.avgIn(s, e, x));
      op(own ? { op: 'entry.update', id: e.id, set: { avg: { [m]: a } } } : { op: 'bowler.update', id: m, set: { avg: a } },
        b.name + ': average ' + a + (e.members.length > 1 && after.every(x => x != null && x !== '') ? ' · team average now ' + after.reduce((t, x) => t + +x, 0) : ''));
    };
    const small = (label, title, fn, off) => h('button', { type: 'button', class: 'bd-btn small', title, 'aria-label': title, disabled: off, onclick: fn }, label);
    const people = [...new Set(inSquad.flatMap(e => e.members))];
    $('l-totals').replaceChildren(h('span', null, h('b', null, inSquad.length), ' entries'),
      h('span', null, h('b', null, people.filter(p => ck[p]).length), ' of ' + people.length + ' bowlers checked in'),
      h('span', null, h('b', null, inSquad.filter(e => !e.paid).length), ' unpaid'),
      h('span', null, h('b', null, inSquad.filter(e => !e.lane).length), ' without a lane'));
    $('l-body').replaceChildren(...list.map(e => { const sp = spotOf.get(e.id), n = laneNum(e), pk = pairKey(e);
      const spots = sp == null ? [] : [letter(sp), String(sp + 1)];
      const pairLen = pk ? pairTeams(inSquad, pk).length : 0;
      return h('tr', null,
      h('td', null, h('input', { class: 'bd-lane-input', value: e.lane || '', maxlength: 8, 'aria-label': 'Lane', onchange: ev => op({ op: 'entry.update', id: e.id, set: { lane: ev.target.value } }, 'Lane saved') })),
      h('td', { class: 'bd-lineup' }, sp == null ? (dbl ? '–' : '') : h('div', null, h('b', { class: 'bd-spot' }, spots[0] + ' + ' + spots[1]),
        h('div', { class: 'bd-mini' }, small('↑', 'Move team up a spot', () => moveTeam(e, -1), sp === 0), ' ',
          small('↓', 'Move team down a spot', () => moveTeam(e, 1), sp >= pairLen - 1)))),
      h('td', null, h('strong', null, TM.entryName(s, e)), h('div', { class: 'bd-mini' }, evName(e.ev) + (TM.teamAvg(s, e) != null && e.members.length > 1 ? ' · team avg ' + TM.teamAvg(s, e) : '')),
        (x => (x ? h('div', null, ...divBadge(x)) : null))(divIssue(e))),
      h('td', null, ...e.members.map((m, i) => h('div', { class: 'bd-ckrow' },
        dbl && spots.length ? h('b', { class: 'bd-spot', title: 'Lane ' + (pk ? (+pk + i) : '') }, spots[i]) : null,
        h('label', { class: 'bd-check', style: 'margin:0' }, h('input', { type: 'checkbox', checked: !!ck[m],
          onchange: ev => op({ op: 'checkin', bowler: m, in: ev.target.checked }, ev.target.checked ? 'Checked in' : 'Check-in removed') }), TM.bowler(s, m).name),
        ' ', small('Avg ' + (TM.avgIn(s, e, m) ?? '?'), 'Change ' + TM.bowler(s, m).name + '\'s average', () => setAvg(e, m)),
        (x => (x ? [' ', avgBadge(x), ' ', keepAvg(x)] : null))(avgIssue(e, m)),
        ' ', small('✎', 'Fix the spelling of ' + TM.bowler(s, m).name, () => rename(m)), ' ',
        small('Sub', 'Replace ' + TM.bowler(s, m).name + ' with another bowler', () => replace(e, i)), ' ',
        h('button', { type: 'button', class: 'bd-btn small bd-pay ' + (TM.memberPaid(e, m) ? 'paid' : 'owes'),
          title: TM.memberPaid(e, m) ? 'Paid. Click to mark ' + TM.bowler(s, m).name + ' unpaid' : 'Click when ' + TM.bowler(s, m).name + ' pays',
          onclick: () => op({ op: 'entry.update', id: e.id, set: { paidBy: { [m]: !TM.memberPaid(e, m) } } }, TM.bowler(s, m).name + (TM.memberPaid(e, m) ? ' marked unpaid' : ' marked paid')) },
          TM.memberPaid(e, m) ? '✓ Paid' : 'Owes ' + money(TM.shareFor(s, e))),
        i > 0 ? [' ', small(dbl ? '⇅ Swap' : '↑', dbl ? 'Swap partners between the two lanes' : 'Move ' + TM.bowler(s, m).name + ' up in the lineup', () => moveBowler(e, i))] : null))),
      h('td', null, h('label', { class: 'bd-check', style: 'margin:0' }, h('input', { type: 'checkbox', checked: e.paid, onchange: ev => op({ op: 'entry.update', id: e.id, set: { paid: ev.target.checked } }, ev.target.checked ? 'Marked paid' : 'Marked unpaid') }),
        e.paid ? h('span', { class: 'badge badge-green' }, 'Paid') : h('span', { class: 'badge badge-red' }, 'Owes ' + money(TM.feeFor(s, e) - TM.paidAmount(s, e)))),
        e.paid ? null : [' ', small('QR', 'Show Venmo and PayPal QR codes for ' + TM.entryName(s, e), () => payQR(e))]));
    }));
    if (!list.length) $('l-body').replaceChildren(h('tr', null, h('td', { colspan: 5 }, ui.lnotin || ui.lunpaid ? 'No entries match the filters.' : 'No entries in this squad.')));
  }
  $('l-squad').addEventListener('change', e => { ui.lsquad = e.target.value; renderLanes(); });
  $('l-search').addEventListener('input', e => { ui.lq = e.target.value.trim(); renderLanes(); });
  $('l-notin').addEventListener('change', e => { ui.lnotin = e.target.checked; renderLanes(); });
  $('l-unpaid').addEventListener('change', e => { ui.lunpaid = e.target.checked; renderLanes(); });
  $('l-auto').addEventListener('click', async () => {
    const sq = TM.squad(s, ui.lsquad);
    const first = parseInt(prompt('Start at lane number:', '1'), 10);
    if (!first) return;
    const evs = sq.events || [];
    const lead = evs.map(id => TM.evOf(s, id)).sort((a, b) => b.size - a.size)[0];
    if (!lead) return;
    const list = active().filter(e => e.squad === ui.lsquad && e.ev === lead.id);
    const taken = new Set(list.map(e => e.lane).filter(Boolean));
    let lane = first, n = 0;
    const perLane = lead.size >= 3 ? 1 : 2;
    for (const e of list.filter(e => !e.lane)) {
      while (taken.has(String(lane))) lane++;
      await op({ op: 'entry.update', id: e.id, set: { lane: String(lane) } });
      if (++n % perLane === 0) lane++;
    }
    // other events in the squad follow the lane of an entry that shares a bowler
    for (const e of active().filter(e => e.squad === ui.lsquad && e.ev !== lead.id && !e.lane)) {
      const m = list.find(x => x.lane && e.members.some(b => x.members.includes(b)));
      if (m) await op({ op: 'entry.update', id: e.id, set: { lane: m.lane } });
    }
    toast('Lanes assigned');
  });
  $('l-print').addEventListener('click', () => window.print());

  // Recap sheets: one block per lane, two lanes to a printed page, with each bowler's spot, name, lane and
  // average and blank boxes for every game, a total, and a team-total row for doubles and teams.
  // Lanes with fewer entries than the busiest lane get blank rows for a walk-in.
  function buildRecap() {
    const sq = TM.squad(s, ui.lsquad), t = s.tournament;
    const inSquad = active().filter(e => e.squad === ui.lsquad);
    const nG = Math.max(3, ...inSquad.map(e => TM.nGames(s, e.ev)));
    const byLane = new Map(), loose = [];
    inSquad.forEach(e => { if (!e.lane) loose.push([e]); else { if (!byLane.has(e.lane)) byLane.set(e.lane, []); byLane.get(e.lane).push(e); } });
    const order = [...byLane.keys()].sort((a, b) => (parseInt(a, 10) || 999) - (parseInt(b, 10) || 999) || a.localeCompare(b));
    const most = Math.max(1, ...[...byLane.values()].map(l => l.length));
    const size = Math.max(1, ...inSquad.map(e => TM.evOf(s, e.ev).size || 1));
    const boxes = () => Array.from({ length: nG + 1 }, () => h('td', { class: 'rc-box' }));
    // bowler spots: A, B, C, D… on odd lanes and 1, 2, 3, 4… on even lanes (blank when the lane isn't a number)
    const spot = (lane, i) => { const n = parseInt(lane, 10); return !n ? '' : n % 2 ? String.fromCharCode(65 + i) : String(i + 1); };
    const groups = (lane, list) => {
      const rows = [];
      let pos = 0;
      list.sort((a, b) => a.ev.localeCompare(b.ev) || TM.entryName(s, a).localeCompare(TM.entryName(s, b))).forEach(e => {
        const ev = TM.evOf(s, e.ev);
        e.members.forEach((m, i) => rows.push(h('tr', { class: i ? '' : 'rc-first' },
          h('td', { class: 'rc-lane' }, lane || ''), h('td', { class: 'rc-spot' }, spot(lane, pos++)),
          h('td', null, h('strong', null, TM.bowler(s, m).name), i ? null : h('div', { class: 'rc-ev' }, (e.members.length > 1 && e.name ? e.name + ' · ' : '') + ev.name)),
          h('td', { class: 'rc-avg' }, TM.avgIn(s, e, m) ?? ''), ...boxes())));
        if (e.members.length > 1) rows.push(h('tr', { class: 'rc-team' }, h('td'), h('td', { colspan: 3 }, 'Team total'), ...boxes()));
      });
      for (let k = list.length; k < (lane ? most : 1); k++) {
        for (let i = 0; i < size; i++) rows.push(h('tr', { class: i ? '' : 'rc-first' }, h('td', { class: 'rc-lane' }, lane || ''), h('td', { class: 'rc-spot' }, spot(lane, pos++)), h('td'), h('td', { class: 'rc-avg' }), ...boxes()));
        if (size > 1) rows.push(h('tr', { class: 'rc-team' }, h('td'), h('td', { colspan: 3 }, 'Team total'), ...boxes()));
      }
      return rows;
    };
    const sheet = (lane, list) => h('section', { class: 'rc-sheet' },
      h('div', { class: 'rc-head' }, h('img', { class: 'rc-logo', src: '/images/entry/scusbc-logo-black.png', alt: 'Spokane County USBC' }),
        h('div', { class: 'rc-big' }, lane ? 'Lane ' + lane : 'Lane ______'),
        h('div', { class: 'rc-meta' }, h('strong', null, t.name), h('div', null, sq.label + (t.center ? ' · ' + t.center : '')))),
      h('table', { class: 'rc-table' },
        h('thead', null, h('tr', null, h('th', { class: 'rc-lane' }, 'Lane'), h('th', { class: 'rc-spot' }, 'Spot'), h('th', null, 'Bowler'), h('th', { class: 'rc-avg' }, 'Avg'),
          ...Array.from({ length: nG }, (_, i) => h('th', { class: 'rc-box' }, 'Game ' + (i + 1))), h('th', { class: 'rc-box' }, 'Total'))),
        h('tbody', null, ...groups(lane, list))),
      h('div', { class: 'rc-sign' }, 'Scorekeeper: ______________________'));
    if (isDoubles(inSquad)) return pairRecap(inSquad, sq, t, nG, boxes);
    const sheets = order.map(k => sheet(k, byLane.get(k))).concat(loose.map(l => sheet('', l)));
    sheets.forEach((x, i) => { if (i % 2 === 1 && i < sheets.length - 1) x.classList.add('rc-break'); });
    $('recap').replaceChildren(...sheets);
    return sheets.length;
  }
  // Doubles: partners bowl across from each other, so one page per lane pair. The first bowler of
  // each team is on the odd lane (A, B, C, D…) and the partner on the even lane (1, 2, 3, 4…): A↔1, B↔2.
  // Teams on the odd lane come first, then the even lane's. A team-totals table closes the page.
  // Pairs with fewer teams than the busiest pair get blank spots for a walk-in.
  function pairRecap(inSquad, sq, t, nG, boxes) {
    const pairs = new Map();
    inSquad.forEach((e, i) => {
      const n = parseInt(e.lane, 10);
      const key = n > 0 ? String(n % 2 ? n : n - 1) : 'x' + i;
      if (!pairs.has(key)) pairs.set(key, []);
      pairs.get(key).push(e);
    });
    const num = k => (k[0] === 'x' ? 9999 : parseInt(k, 10));
    const keys = [...pairs.keys()].sort((a, b) => num(a) - num(b));
    const most = Math.max(...keys.filter(k => k[0] !== 'x').map(k => pairs.get(k).length), 1);
    const pages = keys.map(k => {
      const known = k[0] !== 'x', odd = known ? +k : 0, even = odd + 1;
      const L = n => (known ? String(n) : '');
      const teams = pairs.get(k).sort(pairSort);
      const slots = Math.max(teams.length, known ? most : 1);
      const nameOf = (e, j) => (e ? TM.bowler(s, e.members[j]).name : '');
      const laneRows = side => Array.from({ length: slots }, (_, i) => {
        const e = teams[i], me = side ? String(i + 1) : letter(i), mate = side ? letter(i) : String(i + 1);
        return h('tr', null, h('td', { class: 'rc-lane' }, L(side ? even : odd)), h('td', { class: 'rc-spot' }, me),
          h('td', null, h('strong', null, nameOf(e, side)),
            h('div', { class: 'rc-ev' }, 'Partner: ' + mate + (e ? ' · ' + nameOf(e, 1 - side) + ' · ' + TM.evOf(s, e.ev).name : ''))),
          h('td', { class: 'rc-avg' }, e ? TM.avgIn(s, e, e.members[side]) ?? '' : ''), ...boxes());
      });
      const head = () => h('thead', null, h('tr', null, h('th', { class: 'rc-lane' }, 'Lane'), h('th', { class: 'rc-spot' }, 'Spot'), h('th', null, 'Bowler'), h('th', { class: 'rc-avg' }, 'Avg'),
        ...Array.from({ length: nG }, (_, i) => h('th', { class: 'rc-box' }, 'Game ' + (i + 1))), h('th', { class: 'rc-box' }, 'Total')));
      const laneBlock = side => h('div', { class: 'rc-block' }, h('div', { class: 'rc-lh' }, known ? 'Lane ' + (side ? even : odd) : 'Lane ______'),
        h('table', { class: 'rc-table' }, head(), h('tbody', null, ...laneRows(side))));
      const totals = h('div', { class: 'rc-block' }, h('div', { class: 'rc-lh' }, 'Team totals'),
        h('table', { class: 'rc-table rc-totals' },
          h('thead', null, h('tr', null, h('th', { class: 'rc-pair' }, 'Spots'), h('th', null, 'Team'),
            ...Array.from({ length: nG }, (_, i) => h('th', { class: 'rc-box' }, 'Game ' + (i + 1))), h('th', { class: 'rc-box' }, 'Total'))),
          h('tbody', null, ...Array.from({ length: slots }, (_, i) => { const e = teams[i];
            return h('tr', null, h('td', { class: 'rc-pair' }, letter(i) + ' + ' + (i + 1)),
              h('td', null, e ? nameOf(e, 0) + ' & ' + nameOf(e, 1) : '', e ? h('div', { class: 'rc-ev' }, TM.evOf(s, e.ev).name) : null), ...boxes()); }))));
      return h('section', { class: 'rc-sheet rc-page' },
        h('div', { class: 'rc-head' }, h('img', { class: 'rc-logo', src: '/images/entry/scusbc-logo-black.png', alt: 'Spokane County USBC' }),
          h('div', { class: 'rc-big' }, known ? 'Lanes ' + odd + ' & ' + even : 'Lanes ____ & ____'),
          h('div', { class: 'rc-meta' }, h('strong', null, t.name), h('div', null, sq.label + (t.center ? ' · ' + t.center : '')))),
        laneBlock(0), laneBlock(1), totals,
        h('div', { class: 'rc-sign' }, 'Scorekeeper: ______________________'));
    });
    pages.forEach((x, i) => { if (i < pages.length - 1) x.classList.add('rc-break'); });
    $('recap').replaceChildren(...pages);
    return pages.length;
  }
  // ---------- recap page: write-up, publish, photos ----------
  function renderRecap() {
    const r = s.recap || { photos: [] }, t = s.tournament;
    const keep = el => document.activeElement === el;
    if (!keep($('r-title'))) $('r-title').value = r.title || '';
    $('r-title').placeholder = t.name + ' Recap';
    if (!keep($('r-intro'))) $('r-intro').value = r.intro || '';
    $('r-pub').checked = !!r.published;
    $('r-public').hidden = !(r.published && t.public);
    $('r-public').href = '/t/' + encodeURIComponent(slug) + '/recap';
    $('r-state').textContent = r.published ? (t.public ? 'Published.' : 'Published, but the tournament itself is not public yet (Setup tab), so nobody can see it.') : 'Not published: only the board can see the preview.';
    const list = r.photos || [];
    const cover = r.cover || (list[0] && list[0].id);
    if (busy0('#r-photos')) return;
    $('r-photos').replaceChildren(...list.map((p, i) => h('div', { class: 'bd-photo' + (p.id === cover ? ' cover' : '') },
      h('a', { href: 'photo/' + encodeURIComponent(p.id), target: '_blank', rel: 'noopener' }, h('img', { src: 'photo/' + encodeURIComponent(p.id), alt: p.caption || 'Photo ' + (i + 1), loading: 'lazy' })),
      h('input', { value: p.caption || '', placeholder: 'Caption (optional)', maxlength: 300, 'aria-label': 'Caption for photo ' + (i + 1),
        onchange: ev => op({ op: 'recap.photo', id: p.id, set: { caption: ev.target.value } }, 'Caption saved') }),
      h('div', { class: 'bd-photo-btns' },
        h('button', { type: 'button', class: 'bd-btn small', disabled: i === 0, 'aria-label': 'Move earlier', onclick: () => op({ op: 'recap.photo.move', id: p.id, by: -1 }) }, '←'),
        h('button', { type: 'button', class: 'bd-btn small', disabled: i === list.length - 1, 'aria-label': 'Move later', onclick: () => op({ op: 'recap.photo.move', id: p.id, by: 1 }) }, '→'),
        h('button', { type: 'button', class: 'bd-btn small', 'aria-pressed': String(p.id === cover), title: 'Use as the cover photo',
          onclick: () => op({ op: 'recap.cover', id: p.id }, 'Cover photo set') }, p.id === cover ? '★ Cover' : '☆ Cover'),
        h('button', { type: 'button', class: 'bd-btn small', onclick: () => { if (confirm('Remove this photo from the recap?')) op({ op: 'recap.photo.remove', id: p.id }, 'Photo removed'); } }, 'Remove')))));
    if (!list.length) $('r-photos').replaceChildren(h('p', { class: 'tm-note' }, 'No photos yet.'));
  }
  const busy0 = id => document.activeElement && document.activeElement.closest && document.activeElement.closest(id) && document.activeElement.matches('input');
  $('r-title').addEventListener('change', e => op({ op: 'recap.set', set: { title: e.target.value } }, 'Title saved'));
  $('r-intro').addEventListener('change', e => op({ op: 'recap.set', set: { intro: e.target.value } }, 'Write-up saved'));
  $('r-pub').addEventListener('change', e => {
    if (e.target.checked && !confirm('Publish the recap page on the public site?' + (s.tournament.public ? '' : '\n\nThe tournament itself is not public yet, so it will not show until it is.'))) { e.target.checked = false; return; }
    op({ op: 'recap.set', set: { published: e.target.checked } }, e.target.checked ? 'Recap published' : 'Recap unpublished');
  });
  // Shrink on this device: ~2000 px long side, JPEG. Re-drawing also drops EXIF (GPS) data.
  async function shrink(file) {
    let img;
    try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) {
      img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = URL.createObjectURL(file); });
    }
    const W = img.width || img.naturalWidth, H = img.height || img.naturalHeight;
    const k = Math.min(1, 2000 / Math.max(W, H)), w = Math.round(W * k), hh = Math.round(H * k);
    const c = document.createElement('canvas'); c.width = w; c.height = hh;
    c.getContext('2d').drawImage(img, 0, 0, w, hh);
    if (img.close) img.close();
    const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.85));
    if (!blob) throw new Error('could not encode');
    return { blob, w, h: hh };
  }
  $('r-files').addEventListener('change', async e => {
    const files = [...e.target.files]; e.target.value = '';
    const msg = $('r-upmsg'), bad = [];
    let ok = 0;
    for (let i = 0; i < files.length; i++) {
      msg.textContent = 'Uploading ' + (i + 1) + ' of ' + files.length + '…';
      try {
        const p = await shrink(files[i]);
        const r = await fetch('photo?w=' + p.w + '&h=' + p.h, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: p.blob });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { bad.push(files[i].name + ' (' + (d.error || r.status) + ')'); continue; }
        s = d.state; ok++; render();
      } catch (err) { bad.push(files[i].name + ' (this device could not read it)'); }
    }
    msg.textContent = ok + ' photo' + (ok === 1 ? '' : 's') + ' uploaded.' + (bad.length ? ' Not uploaded: ' + bad.join(', ') : '');
    msg.className = 'bd-mini' + (bad.length ? ' warn' : ' ok');
  });

  // ---------- QR codes: payment (Venmo / PayPal, amount filled in) and the live results page ----------
  const PUBLIC_ORIGIN = 'https://spokanecountyusbc.org';
  const payTo = () => Object.assign({ venmo: 'Spokane-USBC', paypal: 'SCUSBC' }, ((forms[s.tournament.form] || {}).pay) || {});
  const venmoUrl = (amt, note) => 'https://venmo.com/' + encodeURIComponent(payTo().venmo) + '?txn=pay' + (amt ? '&amount=' + amt : '') + (note ? '&note=' + encodeURIComponent(note) : '');
  const paypalUrl = amt => 'https://paypal.me/' + encodeURIComponent(payTo().paypal) + (amt ? '/' + amt : '');
  function qrSvg(text, cls) {
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount(), pad = 3, N = n + pad * 2, NS = 'http://www.w3.org/2000/svg';
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + (c + pad) + ' ' + (r + pad) + 'h1v1h-1z';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + N + ' ' + N); svg.setAttribute('shape-rendering', 'crispEdges'); svg.setAttribute('class', cls || 'bd-qr');
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'QR code: ' + text);
    const bg = document.createElementNS(NS, 'rect'); bg.setAttribute('width', N); bg.setAttribute('height', N); bg.setAttribute('fill', '#fff');
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('fill', '#000');
    svg.append(bg, p);
    return svg;
  }
  function closeOverlay() { const o = $('bd-ov'); if (o) o.remove(); }
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeOverlay(); });
  // Full-screen pay panel for one entry: the whole amount still owed, or one bowler's share.
  function payQR(e0) {
    closeOverlay();
    let pick = 'all';
    const ov = h('div', { id: 'bd-ov', class: 'bd-ov', onclick: ev => { if (ev.target.id === 'bd-ov') closeOverlay(); } });
    const draw = () => {
      const e = s.entries.find(x => x.id === e0.id) || e0;
      const unpaid = e.members.filter(m => !TM.memberPaid(e, m));
      if (pick !== 'all' && !unpaid.includes(pick)) pick = 'all';
      const amt = Math.round((pick === 'all' ? TM.feeFor(s, e) - TM.paidAmount(s, e) : TM.shareFor(s, e)) * 100) / 100;
      const who = pick === 'all' ? TM.entryName(s, e) : TM.bowler(s, pick).name;
      const note = (s.tournament.name || 'Tournament') + ' - ' + who;
      const done = () => op({ op: 'entry.update', id: e.id, set: pick === 'all' ? { paid: true, method: 'PayPal/Venmo' } : { paidBy: { [pick]: true }, method: 'PayPal/Venmo' } },
        who + ' marked paid').then(r => { if (r) closeOverlay(); });
      ov.replaceChildren(h('div', { class: 'bd-ov-box', role: 'dialog', 'aria-label': 'Pay by Venmo or PayPal' },
        h('div', { class: 'bd-ov-head' }, h('div', null, h('strong', null, TM.entryName(s, e)), h('div', { class: 'bd-mini' }, evName(e.ev))),
          h('button', { type: 'button', class: 'bd-btn small', onclick: closeOverlay }, 'Close')),
        unpaid.length > 1 ? h('div', { class: 'tm-seg bd-ov-seg', role: 'group', 'aria-label': 'Who is paying' },
          h('button', { type: 'button', 'aria-pressed': String(pick === 'all'), onclick: () => { pick = 'all'; draw(); } }, 'Whole team ' + money(TM.feeFor(s, e) - TM.paidAmount(s, e))),
          ...unpaid.map(m => h('button', { type: 'button', 'aria-pressed': String(pick === m), onclick: () => { pick = m; draw(); } }, TM.bowler(s, m).name + ' ' + money(TM.shareFor(s, e))))) : null,
        h('div', { class: 'bd-amt' }, money(amt)),
        h('div', { class: 'bd-qr-row' },
          h('div', { class: 'bd-qr-card' }, h('div', { class: 'bd-qr-name venmo' }, 'Venmo'), qrSvg(venmoUrl(amt, note)), h('div', null, '@' + payTo().venmo)),
          h('div', { class: 'bd-qr-card' }, h('div', { class: 'bd-qr-name paypal' }, 'PayPal'), qrSvg(paypalUrl(amt)), h('div', null, 'paypal.me/' + payTo().paypal))),
        h('p', { class: 'tm-note', style: 'text-align:center' }, 'Scan with the phone camera. The amount is filled in; for PayPal, put "' + note + '" in the note.'),
        h('div', { class: 'bd-ov-foot' }, h('button', { type: 'button', class: 'bd-btn', onclick: done }, 'Mark ' + (pick === 'all' ? 'paid' : TM.bowler(s, pick).name + ' paid') + ' (Venmo/PayPal)'))));
    };
    draw();
    document.body.append(ov);
  }
  // Printed signs: page 1 a large code for the live results page, page 2 Venmo / PayPal for entry fees.
  $('l-qrsign').addEventListener('click', () => {
    const t = s.tournament, url = PUBLIC_ORIGIN + '/t/' + encodeURIComponent(slug);
    const logo = () => h('img', { class: 'qs-logo', src: '/images/entry/scusbc-logo-black.png', alt: 'Spokane County USBC' });
    $('recap').replaceChildren(
      h('section', { class: 'qs-page rc-break' }, logo(), h('div', { class: 'qs-title' }, 'Live Scores & Results'), h('div', { class: 'qs-sub' }, t.name),
        h('div', { class: 'qs-big' }, qrSvg(url, 'qs-qr')), h('div', { class: 'qs-url' }, url.replace(/^https:\/\//, '')),
        h('div', { class: 'qs-sub' }, 'Scan with your phone camera to follow the standings live.')),
      h('section', { class: 'qs-page' }, logo(), h('div', { class: 'qs-title' }, 'Pay Your Entry Fee'), h('div', { class: 'qs-sub' }, t.name),
        h('div', { class: 'qs-row' },
          h('div', null, h('div', { class: 'qs-name' }, 'Venmo'), qrSvg(venmoUrl(0, t.name || ''), 'qs-pay'), h('div', { class: 'qs-url' }, '@' + payTo().venmo)),
          h('div', null, h('div', { class: 'qs-name' }, 'PayPal'), qrSvg(paypalUrl(0), 'qs-pay'), h('div', { class: 'qs-url' }, 'paypal.me/' + payTo().paypal))),
        h('div', { class: 'qs-sub' }, 'Put your name(s) and team in the payment note, then show the desk.')));
    document.body.classList.add('print-recap');
    Promise.all([...$('recap').querySelectorAll('img')].map(i => i.decode().catch(() => {}))).then(() => window.print());
  });
  $('l-recap').addEventListener('click', () => {
    if (!ui.lsquad) return toast('Pick a squad first', true);
    if (!buildRecap()) return toast('No entries in this squad', true);
    document.body.classList.add('print-recap');
    // wait for the logo so it is on every page of the printout
    Promise.all([...$('recap').querySelectorAll('img')].map(i => i.decode().catch(() => {}))).then(() => window.print());
  });
  window.addEventListener('afterprint', () => document.body.classList.remove('print-recap'));

  // ---------- scores ----------
  function renderScores() {
    const t = s.tournament;
    if (!ui.squad && t.squads.length) ui.squad = (t.squads.find(q => TM.squadState(s, q.id) === 'live') || t.squads[0]).id;
    squadOptions($('s-squad'), ui.squad);
    const sq = TM.squad(s, ui.squad);
    const evs = ui.squad ? (sq.events || []) : t.events.map(e => e.id);
    if (!evs.includes(ui.sev)) ui.sev = evs[0];
    $('s-ev').replaceChildren(...evs.map(id => h('button', { type: 'button', 'aria-pressed': String(id === ui.sev), onclick: () => { ui.sev = id; renderScores(); } }, evName(id))));
    const fin = !!s.final[ui.squad];
    $('s-final').textContent = fin ? 'Reopen squad' : 'Mark squad final';
    $('s-final').disabled = !ui.squad;
    const entries = active().filter(e => e.squad === ui.squad && e.ev === ui.sev);
    const round = !!(ui.sev && TM.isRound(s, ui.sev));
    $('s-help').hidden = round;
    $('s-lanes').classList.toggle('bd-roundview', round);
    if (round) { renderSheets([]); $('s-lanes').replaceChildren(...renderRound(ui.sev, fin)); return; }
    const lanes = new Map();
    entries.forEach(e => { const k = e.lane || '?'; if (!lanes.has(k)) lanes.set(k, []); lanes.get(k).push(e); });
    const order = [...lanes.keys()].sort((a, b) => (parseInt(a, 10) || 999) - (parseInt(b, 10) || 999));
    // score-sheet photos for this squad, newest first; each lane links its newest sheet
    const sheets = (s.sheets || []).filter(p => p.squad === ui.squad).sort((a, b) => (a.at < b.at ? 1 : -1));
    const sheetLink = (p, label) => h('a', { href: 'photo/' + encodeURIComponent(p.id), target: '_blank', rel: 'noopener', title: 'Score sheet photo' + (p.note ? ' (' + p.note + ')' : '') + ', added ' + sheetTime(p) }, label);
    renderSheets(sheets);
    $('s-lanes').replaceChildren(...order.map(k => h('div', { class: 'bd-lane' },
      h('div', { class: 'bd-lane-h' }, h('span', null, k === '?' ? 'Lane not recorded' : 'Lane ' + k),
        h('span', null, ...(() => { const p = sheets.find(x => x.lanes.includes(String(k))); return p ? [sheetLink(p, '📄 Sheet'), ' · '] : []; })(),
          lanes.get(k).length + ' entr' + (lanes.get(k).length === 1 ? 'y' : 'ies'))),
      ...lanes.get(k).sort((a, b) => TM.entryName(s, a).localeCompare(TM.entryName(s, b))).map(e => scoreEntry(e, fin)))));
    if (!entries.length) $('s-lanes').replaceChildren(h('p', { class: 'tm-note' }, 'No entries in this squad for this event.'));
  }
  // ---------- later rounds: cut, match play, stepladder ----------
  const divOf = ev => (TM.isScratchEvent(s, ev) ? 'scratch' : 'hdcp');
  const lineKey = l => (l.key != null ? l.key : divOf(l.e.ev) === 'scratch' ? l.scratch : l.total);
  function renderRound(evId, fin) {
    const ev = TM.evOf(s, evId), out = [advanceCard(ev, fin)];
    const inRound = active().filter(e => e.ev === evId).sort((a, b) => (a.seed || 99) - (b.seed || 99));
    if (!inRound.length) return out;
    if (ev.format === 'match') out.push(matchCard(ev, inRound, fin));
    else if (ev.format === 'ladder') out.push(ladderCard(ev, fin));
    else out.push(h('div', { class: 'bd-card' }, h('p', { class: 'tm-note' }, 'Type this round\'s games below.'), ...inRound.map(e => scoreEntry(e, fin))));
    return out;
  }
  // Who advances: the round before's standings, the top N ticked; a tie across the cut line is flagged
  // (Kings/Queens settle it with a roll-off, then the board ticks the winner).
  function advanceCard(ev, fin) {
    const src = TM.standings(s, ev.from, divOf(ev.from)).lines.filter(l => l.started);
    const n = TM.takeCount(s, ev.id) || (ev.format === 'ladder' ? 5 : 0);
    const inRound = active().filter(e => e.ev === ev.id).sort((a, b) => (a.seed || 99) - (b.seed || 99));
    const scored = inRound.some(e => TM.entryLine(s, e).started);
    const card = h('div', { class: 'bd-card', style: 'margin-bottom:0.8rem' }, h('h3', null, ev.name + ': who advances'));
    if (inRound.length && !ui.advOpen) {
      card.append(h('p', { class: 'tm-note' }, inRound.length + ' advanced from ' + evName(ev.from) + ', seeded by their place there' + (ev.carry ? '; their pins carry over' : '') + '.'),
        h('div', { class: 'bd-mini' }, inRound.map(e => '#' + e.seed + ' ' + TM.entryName(s, e) + (ev.carry ? ' (' + TM.carryOf(s, e, 0) + ')' : '')).join(' · ')),
        scored || fin ? h('p', { class: 'bd-mini' }, 'This round has scores, so who advanced can\'t change.') :
          h('button', { type: 'button', class: 'bd-btn small', style: 'margin-top:0.5rem', onclick: () => { ui.advOpen = true; ui.pick = null; renderScores(); } }, 'Change who advanced'));
      return card;
    }
    if (!src.length) { card.append(h('p', { class: 'tm-note' }, evName(ev.from) + ' has no scores yet. Its top ' + (n || 'entries') + ' advance here once it\'s bowled.')); return card; }
    // Until the board changes something here, the picks follow the standings as scores come in (auto).
    // Seeds go in list order; ↑ moves an entry above the one it is tied with (a roll-off for the seed).
    const ids = src.map(l => l.e.id);
    if (!ui.pick || ui.pick.ev !== ev.id || ui.pick.auto) ui.pick = { ev: ev.id, auto: true, order: ids.slice(), ids: new Set(ids.slice(0, n || ids.length)) };
    ui.pick.order = ui.pick.order.filter(id => ids.includes(id)).concat(ids.filter(id => !ui.pick.order.includes(id)));
    const lineOf = id => src.find(l => l.e.id === id), list = ui.pick.order.map(lineOf);
    const edit = () => { ui.pick.auto = false; renderScores(); };
    const cutTie = n && src[n] && src[n].place === src[n - 1].place;
    card.append(h('p', { class: 'tm-note' }, 'The top ' + (n || '?') + ' of ' + evName(ev.from) + ' are ticked. Seeds follow this list. Untick or tick to change who advances, and ↑ to put one of a tie ahead (a roll-off).'),
      cutTie ? h('p', { class: 'bd-mini warn' }, '⚠ Tied at the cut: ' + src.filter(l => l.place === src[n - 1].place).map(l => TM.entryName(s, l.e)).join(', ') + ' (' + lineKey(src[n - 1]) + '). Settle it by the rules (roll-off), then tick the one who advances.') : null);
    const rows = list.map((l, i) => h('tr', { class: i === n - 1 ? 'bd-cutrow' : '' },
      h('td', null, h('input', { type: 'checkbox', checked: ui.pick.ids.has(l.e.id), 'aria-label': 'Advance ' + TM.entryName(s, l.e),
        onchange: x => { x.target.checked ? ui.pick.ids.add(l.e.id) : ui.pick.ids.delete(l.e.id); edit(); } })),
      h('td', null, l.place, l.tie ? (l.rolloff ? ' RO' : ' T') : '',
        i && list[i - 1].place === l.place ? h('button', { type: 'button', class: 'bd-btn small', style: 'margin-left:0.3rem', title: 'Put ahead of the entry it is tied with',
          onclick: () => { const o = ui.pick.order, j = o.indexOf(l.e.id); [o[j - 1], o[j]] = [o[j], o[j - 1]]; edit(); } }, '↑') : null),
      h('td', null, TM.entryName(s, l.e)), h('td', { class: 'num' }, lineKey(l))));
    const k = list.filter(l => ui.pick.ids.has(l.e.id)).length;
    card.append(h('div', { class: 'table-wrap', style: 'max-height:22rem;overflow:auto' }, h('table', { class: 'tm-table' },
      h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Pl'), h('th', null, 'Entry'), h('th', { class: 'num' }, 'Total'))), h('tbody', null, ...rows))),
      h('div', { class: 'tm-controls', style: 'margin-top:0.6rem' },
        h('button', { type: 'button', class: 'bd-btn primary', disabled: fin || !k, onclick: async () => {
          const ids = ui.pick.order.filter(id => ui.pick.ids.has(id));
          if (n && ids.length !== n && !confirm(ids.length + ' ticked, but the rule is the top ' + n + '. Advance ' + ids.length + ' anyway?')) return;
          if (await op({ op: 'round.advance', ev: ev.id, ids }, ids.length + ' advanced to ' + ev.name)) { ui.advOpen = false; ui.pick = null; renderScores(); }
        } }, 'Advance ' + k + ' to ' + ev.name),
        inRound.length ? h('button', { type: 'button', class: 'bd-btn', onclick: () => { ui.advOpen = false; ui.pick = null; renderScores(); } }, 'Cancel') : null));
    return card;
  }
  // One side of a match: the entry, a box per bowler for this game, and its result.
  function gameInputs(e, g, fin) {
    if (TM.pairGames(s, e)) return [h('input', { class: 'bd-gin', inputmode: 'numeric', disabled: fin, value: TM.pairGames(s, e)[g] ?? '', title: 'Total for the ' + (e.members.length === 2 ? 'pair' : 'team'),
      'aria-label': TM.entryName(s, e) + ' total, game ' + (g + 1), onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); ev.target.blur(); } }, onchange: ev => setScore(e, TM.PAIR, g, ev.target) })];
    return e.members.map(m => h('input', { class: 'bd-gin', inputmode: 'numeric', disabled: fin, value: TM.games(s, e.ev, e, m)[g] ?? '',
      'aria-label': TM.bowler(s, m).name + ' game ' + (g + 1), title: e.members.length > 1 ? TM.bowler(s, m).name : null,
      onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); ev.target.blur(); } }, onchange: ev => setScore(e, m, g, ev.target) }));
  }
  function resultSelect(e, g, fin, shown) {
    const m = TM.mstate(s, e.ev), own = (m.set[e.id] || [])[g] || '', o = TM.opponent(s, e.ev, e, g);
    const theirs = o && (m.set[o.id] || [])[g];   // set by hand on the opponent's side
    return h('select', { class: 'bd-res', disabled: fin, 'aria-label': 'Result for ' + TM.entryName(s, e) + ', game ' + (g + 1), title: 'Blank = from the scores; pick W, L or T to set it by hand (e.g. a roll-off)',
      onchange: async x => { await op({ op: 'match.result', entry: e.id, game: g, value: x.target.value || null }, 'Result saved'); x.target.blur(); renderScores(); } },
      h('option', { value: '' }, shown ? shown + (theirs ? ' (by hand, other side)' : ' (scores)') : '—'), ...['W', 'L', 'T'].map(v => h('option', { value: v, selected: own === v }, v + ' (by hand)')));
  }
  function matchCard(ev, inRound, fin) {
    const n = ev.games || 3, m = TM.mstate(s, ev.id);
    if (!(ui.mg >= 0 && ui.mg < n)) ui.mg = 0;
    const g = ui.mg, pairs = (m.games[g] || []).map(p => p.slice());
    const byId = id => inRound.find(e => e.id === id);
    const send = (games, msg) => op({ op: 'match.pairs', ev: ev.id, games }, msg);
    const any = m.games.some(x => x && x.length);
    const card = h('div', { class: 'bd-card' }, h('h3', null, ev.name + ': match play'),
      h('p', { class: 'tm-note' }, 'Each game is head to head. ' + (ev.bonus ? 'A win earns ' + ev.bonus + ' bonus pins' + ', a tie ' + (ev.bonusTie ?? ev.bonus / 2) + '. ' : '') +
        'Results come from the scores' + (divOf(ev.id) === 'hdcp' ? ' with handicap' : '') + '; set one by hand only for a roll-off or a correction.'),
      h('div', { class: 'tm-controls' },
        h('button', { type: 'button', class: 'bd-btn', disabled: fin, onclick: () => {
          if (any && !confirm('Replace every game\'s pairings with a round-robin schedule by seed?')) return;
          const sched = TM.roundRobin(inRound.map(e => e.id), n);
          send(Object.fromEntries(sched.map((p, i) => [i, p])), 'Round-robin schedule made');
        } }, 'Round-robin schedule (all games)'),
        h('button', { type: 'button', class: 'bd-btn', disabled: fin, title: 'Pairs 1 v 2, 3 v 4… by the standings right now (a position round)', onclick: () => {
          if (pairs.length && !confirm('Replace game ' + (g + 1) + '\'s pairings with 1 v 2, 3 v 4… by the standings now?')) return;
          const ids = TM.standings(s, ev.id, divOf(ev.id)).lines.map(l => l.e.id), p = [];
          for (let i = 0; i < ids.length; i += 2) p.push([ids[i], ids[i + 1] || null]);
          send({ [g]: p }, 'Game ' + (g + 1) + ' paired by standings');
        } }, 'Pair game ' + (g + 1) + ' by standings')),
      h('div', { class: 'tm-seg', style: 'margin:0.6rem 0', role: 'group', 'aria-label': 'Game' },
        ...Array.from({ length: n }, (_, i) => h('button', { type: 'button', 'aria-pressed': String(i === g), onclick: () => { ui.mg = i; renderScores(); } }, 'G' + (i + 1)))));
    // swap in a different entry: one already paired this game trades places with the one replaced
    const pick = (pi, side, cur) => h('select', { class: 'bd-pick', disabled: fin, 'aria-label': 'Match ' + (pi + 1) + (side ? ' opponent' : ' entry'),
      onchange: x => {
        const v = x.target.value || null, np = pairs.map(p => p.slice());
        np.forEach((p, i) => p.forEach((id, j) => { if (id && id === v && !(i === pi && j === side)) np[i][j] = cur; }));
        np[pi][side] = v;
        const clean = np.map(p => (p[0] ? p : [p[1], null])).filter(p => p[0]);
        send({ [g]: clean }, 'Game ' + (g + 1) + ' pairings saved');
      } }, h('option', { value: '' }, side ? 'Bye' : '—'), ...inRound.map(e => h('option', { value: e.id, selected: e.id === cur }, '#' + e.seed + ' ' + TM.entryName(s, e))));
    pairs.forEach((p, pi) => {
      const a = byId(p[0]), b = p[1] && byId(p[1]);
      const side = (e, si) => h('div', { class: 'bd-side' }, pick(pi, si, e ? e.id : null),
        ...(e ? gameInputs(e, g, fin) : []), e ? resultSelect(e, g, fin, TM.matchResult(s, ev.id, e, g)) : null);
      card.append(h('div', { class: 'bd-match' }, h('span', { class: 'bd-mno' }, (pi + 1) + '.'), side(a, 0), h('span', { class: 'bd-vs' }, 'vs'),
        b ? side(b, 1) : h('div', { class: 'bd-side' }, pick(pi, 1, null), h('span', { class: 'bd-mini' }, 'Bye: set W by hand if the rules give the win'))));
    });
    const paired = new Set(pairs.flat());
    const left = inRound.filter(e => !paired.has(e.id));
    if (left.length) {
      card.append(h('div', { class: 'bd-mini warn', style: 'margin-top:0.5rem' }, left.length + ' not paired in game ' + (g + 1) + ' (their results count only when set by hand) ',
        fin ? null : h('button', { type: 'button', class: 'bd-btn small', onclick: () => send({ [g]: pairs.concat([[left[0].id, left[1] ? left[1].id : null]]) }, 'Match added') }, '+ Add a match')));
      left.forEach(e => card.append(h('div', { class: 'bd-match' }, h('span', { class: 'bd-mno' }, '–'),
        h('div', { class: 'bd-side' }, h('strong', null, '#' + e.seed + ' ' + TM.entryName(s, e)), ...gameInputs(e, g, fin), resultSelect(e, g, fin, TM.matchResult(s, ev.id, e, g))))));
    }
    if (!pairs.length && !left.length) card.append(h('p', { class: 'tm-note' }, 'No entries.'));
    // standings so far
    const { lines } = TM.standings(s, ev.id, divOf(ev.id));
    card.append(h('div', { class: 'table-wrap', style: 'margin-top:0.8rem' }, h('table', { class: 'tm-table' },
      h('thead', null, h('tr', null, ...['Pl', 'Entry', ev.carry ? 'Carried' : null, 'Pins', 'W-L-T', 'Bonus', 'Total'].filter(Boolean).map((x, i) => h('th', { class: i > 1 ? 'num' : '' }, x)))),
      h('tbody', null, ...lines.map(l => h('tr', null, h('td', null, l.place ?? '–', l.tie ? (l.rolloff ? ' RO' : ' T') : ''), h('td', null, TM.entryName(s, l.e)),
        ev.carry ? h('td', { class: 'num' }, l.carry) : null, h('td', { class: 'num' }, divOf(ev.id) === 'hdcp' ? l.total : l.scratch),
        h('td', { class: 'num' }, l.w + '-' + l.l + '-' + l.t), h('td', { class: 'num' }, l.bonus), h('td', { class: 'num' }, h('strong', null, l.grand))))))));
    return card;
  }
  function ladderCard(ev, fin) {
    const { games, lines } = TM.ladder(s, ev.id);
    const card = h('div', { class: 'bd-card' }, h('h3', null, ev.name + ': stepladder'),
      h('p', { class: 'tm-note' }, 'One game a match. The lowest seeds bowl first; the winner moves up to meet the next seed. A tie: hold the roll-off, then press "Won roll-off" for the winner.'));
    games.forEach(x => {
      const side = (e, sc, other) => e ? h('div', { class: 'bd-side' }, h('strong', null, '#' + e.seed + ' ' + TM.entryName(s, e)), ...gameInputs(e, x.game, fin),
        x.win === e ? h('span', { class: 'badge badge-green' }, 'Won') : null,
        x.tie && !fin ? h('button', { type: 'button', class: 'bd-btn small', onclick: () => op({ op: 'match.result', entry: e.id, game: x.game, value: 'W' }, TM.entryName(s, e) + ' won the roll-off') }, 'Won roll-off') : null)
        : h('div', { class: 'bd-side' }, h('span', { class: 'bd-mini' }, 'Winner of game ' + x.game));
      card.append(h('div', { class: 'bd-match' }, h('span', { class: 'bd-mno' }, 'G' + (x.game + 1)), side(x.a), h('span', { class: 'bd-vs' }, 'vs'), side(x.b),
        x.win && !fin && ((TM.mstate(s, ev.id).set || {})[x.win.id] || [])[x.game] ? h('button', { type: 'button', class: 'bd-btn small', onclick: () => op({ op: 'match.result', entry: x.win.id, game: x.game, value: null }, 'Roll-off result cleared') }, 'Undo roll-off') : null));
    });
    card.append(h('p', { class: 'bd-mini', style: 'margin-top:0.6rem' }, 'Places: ' + (lines.filter(l => l.place).map(l => l.place + '. ' + TM.entryName(s, l.e)).join(' · ') || 'none yet')));
    return card;
  }
  function sheetTime(p) { return new Date(p.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  // One line per lane pair: the newest photo ("final") plus any earlier ones, each removable.
  function renderSheets(sheets) {
    const groups = new Map();
    sheets.forEach(p => { const k = p.lanes.length > 1 ? p.lanes[0] + '–' + p.lanes[p.lanes.length - 1] : p.lanes[0]; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); });
    const keys = [...groups.keys()].sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    const link = (p, label) => h('a', { href: 'photo/' + encodeURIComponent(p.id), target: '_blank', rel: 'noopener', title: 'Added ' + sheetTime(p) + (p.by && p.by !== 'lan' ? ' by ' + p.by : '') }, label);
    const tag = p => p.note || sheetTime(p);
    const del = p => h('button', { type: 'button', class: 'bd-btn small', title: 'Remove this photo from the desk', 'aria-label': 'Remove score sheet photo from ' + sheetTime(p),
      onclick: () => { if (confirm('Remove this score sheet photo (' + sheetTime(p) + ')? The scores stay as they are.')) op({ op: 'sheet.remove', id: p.id }, 'Score sheet removed'); } }, '×');
    $('s-sheets').hidden = !keys.length;
    $('s-sheets').replaceChildren(...(keys.length ? [h('div', { class: 'bd-lane-h' }, h('span', null, 'Score sheet photos'), h('span', null, sheets.length + ' photo' + (sheets.length === 1 ? '' : 's')))] : []),
      ...keys.map(k => { const [last, ...older] = groups.get(k);
        return h('div', { class: 'bd-mini' }, h('strong', null, 'Lanes ' + k + ': '), link(last, '📄 ' + tag(last)), ' ', del(last),
          ...older.flatMap(p => [' · earlier ', link(p, tag(p)), ' ', del(p)])); }));
  }
  function scoreGrid(n) { return 'grid-template-columns: 1fr repeat(' + n + ', 3.3rem) 3.6rem'; }
  function scoreEntry(e, fin) {
    const line = TM.entryLine(s, e);
    const n = TM.nGames(s, e.ev);
    const gi = Array.from({ length: n }, (_, i) => i);
    const wrap = h('div', { class: 'bd-entry' }, e.members.length > 1 ? h('div', { class: 'bd-entry-name' }, TM.entryName(s, e)) : null,
      h('div', { class: 'bd-score hd', style: scoreGrid(n) }, h('span'), ...gi.map(i => h('span', null, 'G' + (i + 1))), h('span', null, 'Total')));
    const input = (val, label, member, i) => h('input', { inputmode: 'numeric', value: val == null ? '' : val, disabled: fin, 'aria-label': label,
      onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); ev.target.blur(); } },
      onchange: ev => setScore(e, member, i, ev.target) });
    if (line.pair) {
      wrap.append(h('div', { class: 'bd-score', style: scoreGrid(n) }, h('span', { class: 'nm' }, 'Totals', h('small', null, 'hdcp ' + line.hcGame + '/game')),
        ...gi.map(i => input(line.games[i], 'Total game ' + (i + 1), TM.PAIR, i)), h('span', { class: 't' }, line.started ? line.total : '–')));
      if (!fin) wrap.append(h('div', { class: 'bd-mini' }, h('button', { type: 'button', class: 'bd-btn small', onclick: () => {
        if (confirm('Go back to one score per bowler for this entry? The totals typed here are removed (the change log keeps them), and each bowler\'s games are typed again.'))
          op({ op: 'score.totals', entry: e.id, on: false }, 'Per bowler');
      } }, 'Per bowler')));
      return wrap;
    }
    line.members.forEach(m => {
      wrap.append(h('div', { class: 'bd-score', style: scoreGrid(n) }, h('span', { class: 'nm' }, m.b.name, h('small', null, (m.b.avg == null ? 'no avg' : 'avg ' + m.b.avg) + (m.h != null ? ' · hdcp ' + m.h : ''))),
        ...gi.map(i => input(m.gs[i], m.b.name + ' game ' + (i + 1), m.b.id, i)), h('span', { class: 't' }, m.n ? m.scratch : '–')));
    });
    if (e.members.length > 1) wrap.append(h('div', { class: 'bd-mini' }, 'Scratch ' + line.scratch + (line.hcGame ? ' + hdcp ' + line.hdcp + ' = ' + line.total : ''),
      fin ? null : h('button', { type: 'button', class: 'bd-btn small', style: 'margin-left:0.5rem', onclick: () => {
        if (confirm('Switch this entry to totals only (one score per game for the whole ' + (e.members.length === 2 ? 'pair' : 'team') + ')? Use this when the house only reports totals.'))
          op({ op: 'score.totals', entry: e.id, on: true }, 'Totals only');
      } }, 'Totals only')));
    return wrap;
  }
  async function setScore(e, member, i, input) {
    const raw = input.value.trim();
    input.classList.remove('bad', 'saved');
    // only a blank box clears a score: anything else must be a whole number (the server checks the range)
    if (raw !== '' && !/^\d{1,4}$/.test(raw)) { input.classList.add('bad'); toast('Not saved: type the score as a whole number, e.g. 187.', true); return; }
    const d = await op({ op: 'score', entry: e.id, member, game: i, value: raw === '' ? null : Number(raw) }, raw === '' ? 'Score cleared' : 'G' + (i + 1) + ': ' + raw + ' saved');
    if (!d) input.classList.add('bad');
  }
  $('s-squad').addEventListener('change', e => { ui.squad = e.target.value; renderScores(); });
  // The scores area isn't redrawn while a box in it has focus; once focus leaves it, catch up (totals, W/L).
  $('s-lanes').addEventListener('focusout', ev => {
    if (ev.relatedTarget && $('s-lanes').contains(ev.relatedTarget)) return;
    setTimeout(() => { if (ui.tab === 'scores' && !$('s-lanes').contains(document.activeElement)) renderScores(); }, 0);
  });
  $('s-final').addEventListener('click', () => {
    const fin = !s.final[ui.squad];
    if (fin && !confirm('Mark ' + TM.squad(s, ui.squad).label + ' final? Its scores lock (you can reopen it).')) return;
    op({ op: 'squad.final', id: ui.squad, final: fin }, fin ? 'Squad final; scores locked' : 'Squad reopened');
  });

  // ---------- setup ----------
  const T = { 'c-name': 'name', 'c-center': 'center', 'c-dates': 'dates', 'c-start': 'start', 'c-season': 'season', 'c-status': 'status',
    'c-award': 'award', 'c-ties': 'tieRule', 'c-pubnote': 'publicNote', 'c-notes': 'notes', 'c-ratio': 'prizeRatio', 'c-aeratio': 'aeRatio',
    'c-form': 'form', 'c-since': 'formSince' };
  const CB = { 'c-public': 'public', 'c-roster': 'showRoster', 'c-ae': 'allEvents' };
  const HC = { 'c-base': 'base', 'c-pct': 'pct', 'c-max': 'max', 'c-maxscore': 'maxScore', 'c-negpct': 'negPct', 'c-min': 'min', 'c-mode': 'mode' };
  function renderSettings() {
    const t = s.tournament;
    for (const id in T) if (document.activeElement !== $(id)) $(id).value = t[id === 'c-since' ? 'formSince' : T[id]] ?? '';
    for (const id in CB) $(id).checked = !!t[CB[id]];
    for (const id in HC) $(id).value = (t.hdcp || {})[HC[id]] ?? '';
    $('c-events').replaceChildren(...t.events.map(e => h('tr', null, h('td', null, h('strong', null, e.name)), h('td', null, e.size), h('td', null, e.games),
      h('td', null, e.fee ? money(e.fee) + '/' + (e.feePer === 'entry' ? 'entry' : 'bowler') : '–'), h('td', null, e.div === 'scratch' ? 'Scratch' : 'Handicap'),
      h('td', null, e.prizeRatio ? '1 in ' + e.prizeRatio : '–'),
      h('td', null, e.minAvg != null && e.maxAvg != null ? e.minAvg + '–' + e.maxAvg : e.minAvg != null ? e.minAvg + ' and up' : e.maxAvg != null ? e.maxAvg + ' and under' : '–'),
      h('td', null, formatText(e)),
      h('td', null, h('button', { type: 'button', class: 'bd-btn small', onclick: () => editEvent(e) }, 'Edit'), ' ',
        h('button', { type: 'button', class: 'bd-btn small', onclick: () => confirm('Remove ' + e.name + '?') && op({ op: 'event.remove', id: e.id }, 'Event removed') }, 'Remove')))));
    $('c-squads').replaceChildren(...t.squads.map(q => h('tr', null, h('td', null, q.label),
      h('td', null, (q.events || []).map(evName).join(' + ') || h('span', { class: 'badge badge-red' }, 'no events')), h('td', null, TM.squadState(s, q.id)),
      h('td', null, h('button', { type: 'button', class: 'bd-btn small', onclick: () => editSquad(q) }, 'Edit'), ' ',
        h('button', { type: 'button', class: 'bd-btn small', onclick: () => confirm('Remove ' + q.label + '?') && op({ op: 'squad.remove', id: q.id }, 'Squad removed') }, 'Remove')))));
    if (!$('cs-id').value) squadEventBoxes([]);
    if (document.activeElement !== $('ce-from')) fromOptions($('ce-id').value, $('ce-from').value);
    // online form
    const sel = $('c-form');
    sel.replaceChildren(h('option', { value: '' }, 'None'), ...Object.entries(forms).map(([k, f]) => h('option', { value: k, selected: k === t.form }, f.name)));
    const keys = (forms[t.form] || {}).keys || [];
    $('c-map').replaceChildren(...keys.map(k => h('tr', null, h('td', null, k.label),
      h('td', null, h('select', { onchange: ev => op({ op: 'settings', set: { formMap: Object.assign({}, t.formMap, { [k.key]: ev.target.value }) } }, 'Saved') },
        h('option', { value: '' }, '— not taken here (hold) —'), ...t.events.map(e => h('option', { value: e.id, selected: (t.formMap || {})[k.key] === e.id }, e.name)))))));
    if (!keys.length) $('c-map').replaceChildren(h('tr', null, h('td', { colspan: 2 }, t.form ? 'This form has no automatic mapping; its entries wait on the Online forms tab.' : 'Pick a form above.')));
  }
  for (const id in T) $(id).addEventListener('change', e => op({ op: 'settings', set: { [T[id]]: e.target.value } }, 'Saved'));
  for (const id in CB) $(id).addEventListener('change', e => op({ op: 'settings', set: { [CB[id]]: e.target.checked } }, 'Saved'));
  for (const id in HC) $(id).addEventListener('change', () => op({ op: 'settings', set: { hdcp: { base: $('c-base').value, pct: $('c-pct').value, max: $('c-max').value, maxScore: $('c-maxscore').value, negPct: $('c-negpct').value, min: $('c-min').value, mode: $('c-mode').value } } }, 'Rules saved; standings re-figured'));
  function editEvent(e) {
    $('ce-id').value = e.id; $('ce-name').value = e.name; $('ce-size').value = e.size; $('ce-games').value = e.games; $('ce-fee').value = e.fee || 0;
    $('ce-feeper').value = e.feePer || 'bowler'; $('ce-div').value = e.div || 'hdcp'; $('ce-ratio').value = e.prizeRatio || '';
    $('ce-minavg').value = e.minAvg ?? ''; $('ce-maxavg').value = e.maxAvg ?? '';
    $('ce-format').value = e.format || 'normal'; fromOptions(e.id, e.from || ''); $('ce-take').value = e.take ?? ''; $('ce-takeratio').value = e.takeRatio ?? '';
    $('ce-carry').checked = !!e.carry; $('ce-bonus').value = e.bonus ?? ''; $('ce-bonustie').value = e.bonusTie ?? ''; roundFields();
    $('ce-save').textContent = 'Save event'; $('ce-cancel').hidden = false; $('ce-name').focus();
  }
  function resetEv() { $('c-evform').reset(); $('ce-id').value = ''; fromOptions('', ''); roundFields(); $('ce-save').textContent = 'Add event'; $('ce-cancel').hidden = true; }
  // Later rounds: a match play or stepladder event is cut from the round before (see core.js).
  function formatText(e) {
    if (!e.from && !e.format) return 'Standard';
    const kind = e.format === 'match' ? 'Match play' : e.format === 'ladder' ? 'Stepladder' : 'Standard round';
    const take = e.take ? 'top ' + e.take : e.takeRatio ? '1 in ' + e.takeRatio : '';
    return [kind, e.from ? 'from ' + evName(e.from) + (take ? ' (' + take + ')' : '') : '', e.carry ? 'pins carry' : '',
      e.format === 'match' && e.bonus ? e.bonus + ' bonus pins a win' : ''].filter(Boolean).join(' · ');
  }
  function fromOptions(id, cur) {
    $('ce-from').replaceChildren(h('option', { value: '' }, '— none (first round) —'),
      ...s.tournament.events.filter(e => e.id !== id).map(e => h('option', { value: e.id, selected: e.id === cur }, e.name)));
  }
  function roundFields() {
    const f = $('ce-format').value, later = f !== 'normal' || !!$('ce-from').value;
    document.querySelectorAll('#c-evform .ce-round').forEach(x => { x.hidden = !later; });
    document.querySelectorAll('#c-evform .ce-match').forEach(x => { x.hidden = f !== 'match'; });
    document.querySelector('#c-evform .ce-carry').hidden = !later || f === 'ladder';
  }
  roundFields();
  $('ce-format').addEventListener('change', roundFields);
  $('ce-from').addEventListener('change', roundFields);
  $('ce-cancel').addEventListener('click', resetEv);
  $('c-evform').addEventListener('submit', async ev => {
    ev.preventDefault();
    const d = await op({ op: 'event.save', event: { id: $('ce-id').value || undefined, name: $('ce-name').value, size: $('ce-size').value, games: $('ce-games').value,
      fee: $('ce-fee').value, feePer: $('ce-feeper').value, div: $('ce-div').value, prizeRatio: $('ce-ratio').value,
      minAvg: $('ce-minavg').value, maxAvg: $('ce-maxavg').value, format: $('ce-format').value, from: $('ce-from').value,
      take: $('ce-take').value, takeRatio: $('ce-takeratio').value, carry: $('ce-carry').checked, bonus: $('ce-bonus').value, bonusTie: $('ce-bonustie').value } }, 'Event saved');
    if (d) { resetEv(); buildForm(); }
  });
  function squadEventBoxes(cur) {
    $('cs-events').replaceChildren(h('span', { class: 'bd-mini' }, 'Events bowled in this squad'),
      ...s.tournament.events.map(e => h('label', { class: 'bd-check' }, h('input', { type: 'checkbox', value: e.id, checked: cur.includes(e.id) }), e.name)));
  }
  function editSquad(q) {
    $('cs-id').value = q.id; $('cs-label').value = q.label; squadEventBoxes(q.events || []);
    $('cs-save').textContent = 'Save squad'; $('cs-cancel').hidden = false; $('cs-label').focus();
  }
  function resetSq() { $('c-sqform').reset(); $('cs-id').value = ''; squadEventBoxes([]); $('cs-save').textContent = 'Add squad'; $('cs-cancel').hidden = true; }
  $('cs-cancel').addEventListener('click', resetSq);
  $('c-sqform').addEventListener('submit', async ev => {
    ev.preventDefault();
    const events = [...$('cs-events').querySelectorAll('input:checked')].map(x => x.value);
    const d = await op({ op: 'squad.save', squad: { id: $('cs-id').value || undefined, label: $('cs-label').value, events } }, 'Squad saved');
    if (d) resetSq();
  });

  // ---------- log ----------
  async function renderLog() {
    const d = await fetch('log').then(r => r.json()).catch(() => ({ log: [] }));
    // plain-English line for each change; anything unknown falls back to the raw record
    const ent = id => { const e = s.entries.find(x => x.id === id); return e ? TM.entryName(s, e) + ' (' + evName(e.ev) + ')' : 'an entry since removed'; };
    const bwl = id => (s.bowlers.find(b => b.id === id) || {}).name || 'a bowler';
    const sqd = id => (s.tournament.squads.find(q => q.id === id) || {}).label || 'a squad';
    const v = x => (x == null || x === '' ? '(blank)' : x === true ? 'yes' : x === false ? 'no' : typeof x === 'object' ? JSON.stringify(x) : String(x));
    const diff = (a, b, skip) => Object.keys(Object.assign({}, a, b)).filter(k => !(skip || []).includes(k) && JSON.stringify((a || {})[k]) !== JSON.stringify((b || {})[k]))
      .map(k => k + ': ' + v((a || {})[k]) + ' → ' + v((b || {})[k])).join(', ');
    const desc = l => {
      try {
        switch (l.op) {
          case 'score': { const [, eid, m] = l.key.split(':'); const e = s.entries.find(x => x.id === eid);
            return 'Score: ' + ent(eid) + (m === '*' ? ', entry total' : e && e.members.length === 1 ? '' : ', ' + bwl(m)) + ', game ' + l.game + ': ' + v(l.before) + ' → ' + v(l.after); }
          case 'entry.add': return 'Added ' + ent(l.after.id) + (l.after.paid ? ', paid' : ', unpaid');
          case 'entry.update': {
            const mp = (x, m) => !!(x.paid || (x.paidBy && x.paidBy[m]));
            const ms = l.after.members || [], ch = ms.filter(m => mp(l.before, m) !== mp(l.after, m));
            const pay = !ch.length ? '' : ch.length === ms.length && ms.length > 1 ? (l.after.paid ? 'paid in full' : 'marked unpaid')
              : ch.map(m => bwl(m) + (mp(l.after, m) ? ' paid' : ' unpaid')).join(', ');
            return 'Changed ' + ent(l.id) + ': ' + ([pay, diff(l.before, l.after, ['created', 'by', 'members', 'tb', 'paid', 'paidBy'])].filter(Boolean).join(', ') || 'no visible change'); }
          case 'entry.withdraw': return (l.withdrawn ? 'Withdrew ' : 'Un-withdrew ') + ent(l.id);
          case 'entry.replace': return 'Replaced ' + bwl(l.out) + ' with ' + bwl(l.in) + ' in ' + ent(l.id);
          case 'entry.lineup': return 'Lineup of ' + ent(l.id) + ': ' + l.after.map(bwl).join(', then ');
          case 'entry.order': return 'Spot order: ' + l.ids.map((id, i) => letter(i) + '+' + (i + 1) + ' ' + ent(id)).join('; ');
          case 'recap.set': return 'Recap: ' + (diff(l.before, l.after) || 'no visible change');
          case 'sheet.add': return 'Score sheet photo added: lanes ' + (l.lanes || []).join('–') + (l.note ? ' (' + l.note + ')' : '');
          case 'sheet.remove': return 'Score sheet photo removed: lanes ' + (l.lanes || []).join('–');
          case 'recap.photo.add': return 'Recap: added a photo';
          case 'recap.photo': return 'Recap photo caption: ' + v(l.before.caption) + ' → ' + v(l.after.caption);
          case 'recap.photo.move': return 'Recap: moved photo ' + l.from + ' to ' + l.to;
          case 'recap.photo.remove': return 'Recap: removed a photo' + (l.caption ? ' (' + l.caption + ')' : '');
          case 'recap.cover': return 'Recap: ' + (l.after ? 'new cover photo' : 'cover photo cleared');
          case 'entry.keep': return (l.undo ? 'Warning back on: ' : 'Kept as is: ') + (l.kind === 'div' ? ent(l.id) + ' stays in ' + evName(l.ev) + ' (team avg ' + l.avg + ')' : bwl(l.bowler) + ' average ' + v(l.avg) + ' in ' + ent(l.id));
          case 'entry.rediv': return 'Moved ' + (l.moved || []).length + ' team' + ((l.moved || []).length === 1 ? '' : 's') + ' to the division their team average fits';
          case 'bowler.update': return 'Changed bowler ' + bwl(l.id) + ': ' + (diff(l.before, l.after) || 'no visible change');
          case 'checkin': return (l.in ? 'Checked in ' : 'Un-checked ') + bwl(l.bowler);
          case 'score.totals': return (l.on ? 'Totals only: ' : 'Back to per bowler: ') + ent(l.key.split(':')[1]);
          case 'squad.final': return (l.final ? 'Marked final: ' : 'Reopened: ') + sqd(l.squad);
          case 'settings': return 'Setup: ' + (diff(l.before, l.after, ['events', 'squads', 'formMap']) || 'no visible change');
          case 'event.save': return (l.before ? 'Changed event ' : 'Added event ') + l.after.name + (l.before ? ': ' + (diff(l.before, l.after) || 'no visible change') : '');
          case 'event.remove': return 'Removed an event';
          case 'round.advance': return 'Advanced ' + (l.seeds || []).length + ' to ' + evName(l.ev) + ': ' + (l.seeds || []).map(x => '#' + x.seed + ' ' + ent(x.id)).join(', ') +
            ((l.withdrawn || []).length ? '; dropped ' + l.withdrawn.map(ent).join(', ') : '');
          case 'match.pairs': return evName(l.ev) + ' pairings: ' + Object.entries(l.games || {}).map(([g, ps]) => 'G' + g + ' ' + ps.map(p => p.map(id => id ? ent(id).replace(/ \(.*\)$/, '') : 'bye').join(' v ')).join(', ')).join('; ');
          case 'match.result': return 'Result by hand, ' + ent(l.id) + ' game ' + l.game + ': ' + (l.after || 'back to the scores') + (l.before ? ' (was ' + l.before + ')' : '');
          case 'squad.save': return (l.before ? 'Changed squad ' : 'Added squad ') + l.after.label;
          case 'squad.remove': return 'Removed a squad';
          case 'intake': return 'Online form (' + new Date(l.at_form).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) + '): ' +
            ({ added: 'added ' + (l.entries || []).map(ent).join(', '), dupe: 'already entered by hand', hold: 'waiting for a person: ' + l.reason }[l.status] || l.status);
          case 'inbox.dismiss': return 'Online form entry ' + (l.status === 'dismissed' ? 'dismissed' : 'brought back');
          case 'inbox.retry': return 'Online form entry tried again: ' + l.status;
          case 'create': return 'Created the tournament' + (l.copyFrom ? ' (copied from ' + l.copyFrom + ')' : '');
        }
      } catch {}
      const x = Object.assign({}, l); delete x.at; delete x.who; delete x.op;
      return l.op + ' ' + JSON.stringify(x).slice(0, 400);
    };
    $('g-body').replaceChildren(...d.log.map(l => h('tr', null, h('td', null, new Date(l.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'medium' })),
      h('td', null, l.who), h('td', null, desc(l) + (l.moved && l.moved.length ? '. Division: ' + l.moved.map(x => ent(x.id).replace(/ \(.*\)$/, '') + ' ' + evName(x.from) + ' → ' + evName(x.to) + ' (team avg ' + x.avg + ')').join('; ') : '')))));
  }

  // ---------- header + poll ----------
  function header() {
    const t = s.tournament;
    document.title = t.name + ' — Board Desk';
    $('bd-name').textContent = t.name;
    $('bd-sub').textContent = [t.dates, t.center, t.tb ? 'imported from TournamentBowl #' + t.tb.id : ''].filter(Boolean).join(' · ');
    $('bd-public').href = '/t/' + slug;
    $('bd-public').parentElement.hidden = !t.public;
    $('bd-status').replaceChildren(h('span', { class: 'bd-pill ' + t.status }, { draft: 'Draft', open: 'Open for entries', live: 'Bowling now', final: 'Final' }[t.status] || t.status),
      ' ', t.public ? h('span', { class: 'bd-pill open' }, 'Public') : h('span', { class: 'bd-pill' }, 'Not public'));
    $('bd-updated').textContent = 'Saved ' + new Date(s.updated).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  }
  function render(tabChange) {
    if (!s) return;
    header(); renderInbox();
    const busy = id => document.activeElement && document.activeElement.closest && document.activeElement.closest(id) && document.activeElement.matches('input:not([type=checkbox]),select,textarea');
    if (ui.tab === 'entries') { if (!busy('#bd-form')) buildForm(true); if (!busy('#e-body')) renderEntries(); }
    if (ui.tab === 'lanes' && !busy('#l-body')) renderLanes();
    if (ui.tab === 'scores' && (tabChange || !busy('#s-lanes'))) renderScores();
    if (ui.tab === 'settings' && (tabChange || !busy('#p-settings'))) renderSettings();
    if (ui.tab === 'log' && tabChange) renderLog();
    if (ui.tab === 'recap' && (tabChange || !busy('#p-recap'))) renderRecap();
  }
  let timer;
  async function poll() {
    clearTimeout(timer);
    try {
      const r = await fetch('state' + (s ? '?since=' + s.rev : ''), { cache: 'no-store' });
      if (r.ok) { const d = await r.json(); if (d.tournament) { const first = !s; s = d;
        if (first) for (const k of ['squad', 'lsquad']) if (ui[k] && !s.tournament.squads.some(q => q.id === ui[k])) ui[k] = '';   // a saved squad since removed
        first ? (buildForm(), render(true)) : render(); } }
      else if (r.status === 401 || r.status === 403 || r.status === 404) toast('Signed out? Reload the page.', true);
    } catch (e) { /* try again next tick */ }
    timer = setTimeout(poll, document.hidden ? 30000 : 4000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  fetch('../forms').then(r => r.json()).then(d => { forms = d.forms || {}; render(); }).catch(() => {});
  fetch('../posted-avgs').then(r => r.json()).then(d => { posted = d && d.rows ? d : posted; render(); }).catch(() => {});
  poll();
})();
