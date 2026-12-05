// Director's review list for scholarship applications (served under /api/, so Cloudflare Access gates it)
(async () => {
  const root = document.getElementById('sa-root');
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) k.startsWith('on') ? el.addEventListener(k.slice(2), v) : el.setAttribute(k, v);
    for (const kid of kids.flat()) if (kid != null) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  };
  const when = iso => iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const r = await fetch('/api/scholarship/list', { credentials: 'same-origin' });
  if (!r.ok) { root.textContent = 'Could not load the list.'; return; }
  const { live, rows } = await r.json();
  document.getElementById('sa-live').textContent = live
    ? 'The application page is public at /scholarship/.'
    : 'Not public yet (SCHOLARSHIP_LIVE is off): /scholarship/ only works on the LAN.';
  if (!rows.length) { root.textContent = 'No applications yet.'; return; }
  root.replaceChildren(h('table', {},
    h('thead', {}, h('tr', {}, ['Applicant', 'Scholarship', 'Status', 'Files', ''].map(t => h('th', {}, t)))),
    h('tbody', {}, rows.map(x => h('tr', {},
      h('td', {}, h('strong', {}, x.name || '(no name yet)'), h('br'), x.email),
      h('td', {}, x.form),
      h('td', {}, h('span', { class: x.status === 'submitted' ? 'sub' : 'draft' }, x.status === 'submitted' ? 'Submitted' : 'Draft'), h('br'),
        x.status === 'submitted' ? when(x.submitted) : `saved ${when(x.updated)}`,
        x.emailed && x.emailed.skipped && x.emailed.skipped.length ? h('div', {}, `Too big to email: ${x.emailed.skipped.join(', ')}`) : null),
      h('td', {}, h('ul', {}, x.files.map(f => h('li', {}, h('a', { href: `/api/scholarship/file/${x.id}/${x.slug}/${f.id}` }, f.name))))),
      h('td', {}, h('a', { href: `/api/scholarship/pdf/${x.id}/${x.slug}`, target: '_blank' }, 'Application PDF'),
        x.status === 'submitted' ? h('div', { style: 'margin-top:.4rem' }, h('button', { onclick: async () => {
          if (!confirm(`Let ${x.name || x.email} edit and re-submit their ${x.form} application?`)) return;
          const res = await fetch(`/api/scholarship/reopen/${x.id}/${x.slug}`, { method: 'POST', headers: { 'x-scholarship': '1' }, credentials: 'same-origin' });
          if (res.ok) location.reload(); else alert('Could not reopen it.');
        } }, 'Reopen for edits')) : null))))));
})();
