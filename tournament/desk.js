// Board desk home (/api/t/): every tournament in the system, and "New tournament".
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    kids.flat().forEach(c => c != null && e.append(c.nodeType ? c : String(c)));
    return e;
  };
  const STATUS = { draft: 'Draft', open: 'Open for entries', live: 'Bowling now', final: 'Final' };
  async function load() {
    const d = await fetch('list', { cache: 'no-store' }).then(r => r.json());
    $('d-who').textContent = 'Signed in as ' + d.who;
    $('d-body').replaceChildren(...d.tournaments.map(t => el('tr', null,
      el('td', null, el('a', { href: encodeURIComponent(t.slug) + '/' }, el('strong', null, t.name)), el('span', { class: 'tm-mem' }, '/t/' + t.slug + (t.public ? '' : ' · not public'))),
      el('td', null, t.dates || ''), el('td', null, t.entries), el('td', null, t.unpaid || ''),
      el('td', null, t.holds ? el('span', { class: 'badge badge-red' }, t.holds + ' online') : ''),
      el('td', null, el('span', { class: 'bd-pill ' + t.status }, STATUS[t.status] || t.status)))));
    if (!d.tournaments.length) $('d-body').replaceChildren(el('tr', null, el('td', { colspan: 6 }, 'No tournaments yet.')));
    $('n-copy').replaceChildren(el('option', { value: '' }, 'Start blank'), ...d.tournaments.map(t => el('option', { value: t.slug }, t.name + (t.dates ? ' (' + t.dates + ')' : ''))));
  }
  $('d-new').addEventListener('submit', async e => {
    e.preventDefault();
    const r = await fetch('new', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: $('n-name').value, slug: $('n-slug').value, copyFrom: $('n-copy').value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('n-msg').className = 'bd-mini warn'; $('n-msg').textContent = d.error || 'Not created.'; return; }
    location.href = encodeURIComponent(d.slug) + '/';
  });
  load();
})();
