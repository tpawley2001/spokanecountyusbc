// Scholarship application MOCKUP: a stand-in for the server (scholarship.js) so the real
// application page (pages/scholarship-page.js) runs on GitHub Pages with no backend.
// It answers the page's /scholarship/api/... requests from this browser's localStorage:
// no email is sent (the sign-in code is always 123456), uploads stay in this browser,
// and "submit" only marks the demo application as submitted. The scholarships come from
// the real definitions in scholarship-forms/*.json, so the mockup always matches them.
(function () {
  'use strict';
  const KEY = 'scusbc-scholarship-mock-v1';
  const CODE = '123456';
  const SLUGS = ['points', 'leadership', 'jarvis'];
  const FORMS_URL = slug => `../../scholarship-forms/${slug}.json`;
  const MAX_FILE = 10 * 1024 * 1024;
  const KEEP_BYTES = 1.5 * 1024 * 1024;   // bigger uploads keep their name only (localStorage is small)
  const realFetch = window.fetch.bind(window);
  const forms = {};

  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || { session: null, apps: {} }; } catch (e) { return { session: null, apps: {} }; } };
  const save = db => { try { localStorage.setItem(KEY, JSON.stringify(db)); return true; } catch (e) { return false; } };
  const reply = (data, status) => Promise.resolve(new Response(JSON.stringify(data), { status: status || 200, headers: { 'Content-Type': 'application/json' } }));
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const fieldsOf = f => f.sections.flatMap(s => s.fields);
  const closedReason = f => f.open === false ? (f.closed_message || 'Applications for this scholarship are not open right now.')
    : f.deadline && today() > f.deadline ? `The deadline for this scholarship (${f.deadline_text || f.deadline}) has passed.` : '';
  const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');

  async function form(slug) {
    if (!SLUGS.includes(slug)) return null;
    if (!forms[slug]) {
      const r = await realFetch(FORMS_URL(slug), { cache: 'no-store' });
      forms[slug] = r.ok ? await r.json() : null;
    }
    return forms[slug];
  }

  function appOf(db, f) {
    const k = `${db.session}|${f.slug}`;
    if (db.apps[k]) return db.apps[k];
    const values = {};   // start with what was typed on the other scholarship, like the real site
    for (const s of SLUGS) {
      const prev = s !== f.slug && db.apps[`${db.session}|${s}`];
      if (!prev) continue;
      for (const fl of fieldsOf(f)) {
        if (!['upload', 'rows', 'note', 'check'].includes(fl.type) && prev.values[fl.name] && !values[fl.name]) values[fl.name] = prev.values[fl.name];
      }
    }
    const em = fieldsOf(f).find(x => x.type === 'email');
    if (em && !values[em.name]) values[em.name] = db.session;
    return { status: 'draft', version: 0, updated: null, submitted: null, values, files: [] };
  }
  const pub = a => ({ ...a, files: a.files.map(({ data, ...rest }) => rest) });

  // Same rules as validate() in scholarship.js
  function validate(f, a) {
    const errors = {}, v = a.values || {};
    const filesFor = n => a.files.filter(x => x.field === n);
    for (const fl of fieldsOf(f)) {
      const x = v[fl.name];
      if (fl.type === 'note') continue;
      if (fl.type === 'upload') { if (fl.required && !filesFor(fl.name).length) errors[fl.name] = `${fl.label}: please upload at least one file`; continue; }
      if (fl.type === 'rows') { if (fl.required && !(x || []).some(r => Object.values(r).some(Boolean))) errors[fl.name] = `${fl.label}: fill in at least one line`; continue; }
      if (fl.type === 'check') { if (fl.required && !x) errors[fl.name] = fl.error || `${fl.label} must be checked`; continue; }
      if (!x) { if (fl.required) errors[fl.name] = `${fl.label} is required`; continue; }
      if (fl.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(x)) errors[fl.name] = 'Enter a valid email address';
      if (fl.type === 'tel' && x.replace(/\D/g, '').length < 7) errors[fl.name] = 'Enter a valid phone number';
      if (fl.type === 'number' && !/^\d+(\.\d+)?$/.test(x)) errors[fl.name] = `${fl.label} must be a number`;
      if (fl.options && !fl.options.includes(x)) errors[fl.name] = `Pick one of the choices for ${fl.label}`;
      if (fl.pattern && !new RegExp(fl.pattern).test(x)) errors[fl.name] = fl.pattern_error || `Check the format of ${fl.label}`;
    }
    for (const one of f.require_one || []) {
      const has = one.fields.some(n => { const fl = fieldsOf(f).find(y => y.name === n); return fl && (fl.type === 'upload' ? filesFor(n).length : v[n]); });
      if (!has && !errors[one.fields[0]]) errors[one.fields[0]] = one.error;
    }
    return errors;
  }

  const fileData = file => new Promise(res => {
    if (file.size > KEEP_BYTES) return res(null);
    const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => res(null); r.readAsDataURL(file);
  });

  async function api(method, path, opts) {
    const url = new URL(path, location.href);
    const p = url.pathname.replace(/^.*\/scholarship\/api/, '');
    const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : {};
    const db = load();
    let m;

    if (p === '/me') {
      const list = [];
      for (const s of SLUGS) {
        const f = await form(s); if (!f) continue;
        const a = db.session && db.apps[`${db.session}|${s}`];
        list.push({ slug: s, title: f.title, summary: f.summary || '', amount: f.amount || '', deadline: f.deadline || '',
          deadline_text: f.deadline_text || '', closed: closedReason(f), status: a ? a.status : null, updated: a ? a.updated : null, submitted: a ? a.submitted : null });
      }
      return reply({ email: db.session, forms: list });
    }
    if (p === '/login') {
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return reply({ error: 'Enter a valid email address.' }, 400);
      return reply({ success: true });
    }
    if (p === '/verify') {
      if (String(body.code || '').replace(/\D/g, '') !== CODE) return reply({ error: 'That code is not right. In this mockup the code is always 123456.' }, 400);
      db.session = String(body.email || '').trim().toLowerCase(); save(db);
      return reply({ success: true, email: db.session });
    }
    if (p === '/logout') { db.session = null; save(db); return reply({ success: true }); }
    if ((m = p.match(/^\/form\/([a-z0-9-]+)$/))) {
      const f = await form(m[1]);
      return f ? reply({ ...f, closed: closedReason(f) }) : reply({ error: 'Scholarship not found' }, 404);
    }
    if (!db.session) return reply({ error: 'Please sign in again.' }, 401);
    if (!(m = p.match(/^\/app\/([a-z0-9-]+)(\/.*)?$/))) return reply({ error: 'Not found' }, 404);
    const f = await form(m[1]);
    if (!f) return reply({ error: 'Scholarship not found' }, 404);
    const rest = m[2] || '', k = `${db.session}|${f.slug}`, a = appOf(db, f);
    const store = () => { db.apps[k] = a; return save(db); };

    if (!rest && method === 'GET') return reply(pub(a));
    if (!rest && method === 'PUT') {
      if (a.status === 'submitted') return reply({ error: 'This application has been submitted and can no longer be changed.', app: pub(a) }, 409);
      if (typeof body.version === 'number' && body.version !== a.version) return reply({ error: 'This application was changed in another window. The latest copy has been loaded.', app: pub(a) }, 409);
      a.values = body.values || {}; a.version++; a.updated = new Date().toISOString();
      return store() ? reply({ success: true, version: a.version, updated: a.updated }) : reply({ error: 'This browser is out of storage space for the demo. Remove an upload or click "Reset the demo".' }, 507);
    }
    if ((m = rest.match(/^\/upload\/([\w-]+)$/))) {
      const fl = fieldsOf(f).find(x => x.name === m[1] && x.type === 'upload');
      const file = opts && opts.body;
      if (!fl || !(file instanceof Blob)) return reply({ error: 'No such upload' }, 404);
      if (a.status === 'submitted') return reply({ error: 'This application has already been submitted.' }, 409);
      if (file.size > MAX_FILE) return reply({ error: 'That file is over 10 MB. Try a smaller photo or scan.' }, 413);
      const name = url.searchParams.get('name') || 'file';
      if (!/\.(pdf|jpe?g|png|heic|heif|webp|docx?)$/i.test(name)) return reply({ error: 'Please upload a PDF, a photo (JPG, PNG, HEIC) or a Word document.' }, 415);
      if (a.files.filter(x => x.field === fl.name).length >= (fl.max_files || 10)) return reply({ error: `Up to ${fl.max_files || 10} files here. Remove one first.` }, 413);
      a.files.push({ id: rid(), field: fl.name, name, size: file.size, type: file.type, at: new Date().toISOString(), data: await fileData(file) });
      a.updated = new Date().toISOString();
      if (!store()) { a.files.pop(); return reply({ error: 'This browser is out of storage space for the demo. Try a smaller file or click "Reset the demo".' }, 507); }
      return reply({ success: true, app: pub(a) });
    }
    if ((m = rest.match(/^\/file\/([a-f0-9]+)$/)) && method === 'DELETE') {
      if (a.status === 'submitted') return reply({ error: 'This application has already been submitted.' }, 409);
      a.files = a.files.filter(x => x.id !== m[1]); store();
      return reply({ success: true, app: pub(a) });
    }
    if (rest === '/submit') {
      if (a.status === 'submitted') return reply({ error: 'This application was already submitted.' }, 409);
      const closed = closedReason(f);
      if (closed) return reply({ error: closed }, 410);
      const errors = validate(f, a);
      if (Object.keys(errors).length) return reply({ error: 'Some required parts are missing. They are marked in red.', fields: errors }, 400);
      a.status = 'submitted'; a.submitted = new Date().toISOString(); a.version++; store();
      return reply({ success: true, app: pub(a) });
    }
    return reply({ error: 'Not found' }, 404);
  }

  window.fetch = (input, opts) => {
    const u = typeof input === 'string' ? input : input.url;
    return u.indexOf('/scholarship/api') !== -1 ? api((opts && opts.method) || 'GET', u, opts) : realFetch(input, opts);
  };

  // Download links point at the server; here they open the copy kept in this browser
  document.addEventListener('click', e => {
    const link = e.target.closest && e.target.closest('a[href*="/scholarship/api/"]');
    if (!link) return;
    e.preventDefault();
    const m = link.getAttribute('href').match(/\/app\/([a-z0-9-]+)\/file\/([a-f0-9]+)/);
    const db = load();
    const file = m && (db.apps[`${db.session}|${m[1]}`] || { files: [] }).files.find(x => x.id === m[2]);
    if (file && file.data) window.open(file.data, '_blank');
    else alert('In this mockup, files over 1.5 MB keep only their name. On the real site every upload can be downloaded.');
  }, true);

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('mock-reset');
    if (btn) btn.addEventListener('click', () => {
      if (!confirm('Clear everything typed and uploaded in this demo?')) return;
      localStorage.removeItem(KEY); location.hash = ''; location.reload();
    });
  });
})();
