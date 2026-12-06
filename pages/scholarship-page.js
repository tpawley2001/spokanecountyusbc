// Youth scholarship applications: sign in with an emailed code, fill in the
// application (saved automatically as a draft), upload files, submit.
// Server side: scholarship.js. Scholarships: scholarship-forms/<slug>.json.
(() => {
  const API = '/scholarship/api';
  const root = document.getElementById('sc-root');
  let me = null;          // { email, forms }
  let current = null;     // { form, app, dirty, saving, timer }

  // ── tiny DOM helper: never uses innerHTML with data ──
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  }
  // replaceChildren would print null as text: drop empty slots first
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k != null && k !== false));
  const show = (...kids) => fill(root, ...kids);
  const msg = (text, good) => h('div', { class: 'sc-msg ' + (good ? 'good' : 'bad'), role: good ? 'status' : 'alert' }, text);
  const fmtDate = iso => iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const kb = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

  async function api(method, url, body, raw) {
    const opts = { method, headers: { 'x-scholarship': '1' }, credentials: 'same-origin' };
    if (raw) { opts.body = raw; opts.headers['Content-Type'] = 'application/octet-stream'; }
    else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
    let res, data = {};
    try { res = await fetch(API + url, opts); } catch { return { ok: false, status: 0, data: { error: 'No connection. Check your internet and try again.' } }; }
    try { data = await res.json(); } catch {}
    if (res.status === 401 && me && me.email) { me.email = null; renderSignIn('You were signed out. Please sign in again; your saved work is still there.'); }
    return { ok: res.ok, status: res.status, data };
  }

  // ── start ──
  async function load() {
    const r = await api('GET', '/me');
    if (!r.ok) return show(msg(r.data.error || 'Could not load the page. Please refresh.'));
    me = r.data;
    route();
  }
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', e => { if (current && (current.dirty || current.saving)) { flush(); e.preventDefault(); e.returnValue = ''; } });

  function route() {
    const slug = location.hash.slice(1);
    if (current && current.dirty) flush();
    current = null;
    if (!me.email) return renderSignIn();
    if (slug && me.forms.some(f => f.slug === slug)) return openApp(slug);
    renderHome();
  }

  function scholarshipCards(signedIn) {
    return h('div', { class: 'sc-list' }, me.forms.map(f => {
      const badge = f.status === 'submitted' ? h('span', { class: 'sc-badge done' }, 'Submitted')
        : f.status === 'draft' ? h('span', { class: 'sc-badge draft' }, 'Draft saved') : null;
      const when = f.status === 'submitted' ? `Submitted ${fmtDate(f.submitted)}` : f.updated ? `Last saved ${fmtDate(f.updated)}` : '';
      const label = f.status === 'submitted' ? 'View my application' : f.status ? 'Continue my application' : 'Start an application';
      return h('div', { class: 'sc-card' },
        h('h3', {}, f.title, badge),
        h('div', { class: 'sc-meta' }, [f.amount, f.deadline_text && `Due ${f.deadline_text}`].filter(Boolean).join(' · ')),
        h('p', {}, f.summary),
        signedIn && when ? h('p', { class: 'sc-meta' }, when) : null,
        f.closed && f.status !== 'submitted' ? h('p', { class: 'sc-meta' }, f.closed) : null,
        signedIn ? h('a', { class: 'btn btn-navy', href: '#' + f.slug, style: 'margin-top:.5rem' }, label) : null);
    }));
  }

  // ── sign in ──
  function renderSignIn(note) {
    let stage = 'email', email = '';
    const box = h('div', { class: 'sc-box' });
    const draw = (err, ok) => {
      if (stage === 'email') {
        const input = h('input', { class: 'sc-in', type: 'email', autocomplete: 'email', placeholder: 'you@example.com', value: email, 'aria-label': 'Email address' });
        const btn = h('button', { class: 'btn btn-navy', type: 'submit', style: 'margin-top:.7rem' }, 'Email me a sign-in code');
        fill(box, 
          h('h3', {}, 'Sign in to apply'),
          h('p', {}, 'Use your email address. We\'ll email you a 6-digit code; no password needed. Use the same email each time to come back to your saved application.'),
          err ? msg(err) : null, ok ? msg(ok, true) : null,
          h('form', { onsubmit: async e => {
            e.preventDefault();
            email = input.value.trim();
            btn.disabled = true; btn.textContent = 'Sending…';
            const r = await api('POST', '/login', { email });
            if (!r.ok) { btn.disabled = false; return draw(r.data.error || 'Something went wrong.'); }
            stage = 'code'; draw(null, `We sent a code to ${email}. It can take a minute to arrive; check spam too.`);
          } }, h('label', { style: 'font-weight:600' }, 'Email address'), input, h('br'), btn));
        input.focus();
      } else {
        const input = h('input', { class: 'sc-in sc-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '••••••', 'aria-label': 'Sign-in code' });
        const btn = h('button', { class: 'btn btn-navy', type: 'submit', style: 'margin-left:.6rem' }, 'Sign in');
        fill(box, 
          h('h3', {}, 'Enter your code'),
          err ? msg(err) : null, ok ? msg(ok, true) : null,
          h('form', { onsubmit: async e => {
            e.preventDefault();
            btn.disabled = true;
            const r = await api('POST', '/verify', { email, code: input.value });
            if (!r.ok) { btn.disabled = false; return draw(r.data.error || 'That code did not work.'); }
            const m = await api('GET', '/me'); me = m.data; route();
          } }, input, btn),
          h('p', { style: 'margin-top:.8rem;font-size:.9rem' },
            h('button', { class: 'sc-add', type: 'button', onclick: () => { stage = 'email'; draw(); } }, 'Use a different email'), ' ',
            h('button', { class: 'sc-add', type: 'button', onclick: () => { stage = 'email'; draw(null, null); } }, 'Send a new code')));
        input.focus();
      }
    };
    draw(note);
    show(box,
      h('p', { style: 'margin-top:1.5rem' }, 'Spokane County USBC offers three local scholarships for youth bowlers. Apply online: sign in with your email, fill in the application at your own pace (it saves as you go), upload your report card, recap sheets and essay, and submit when you\'re ready.'),
      scholarshipCards(false),
      h('p', { class: 'sc-meta', style: 'color:var(--muted);font-size:.9rem' }, 'Questions? Contact the Association Manager at ',
        h('a', { href: 'mailto:spokaneusbc.assoc.manager@gmail.com' }, 'spokaneusbc.assoc.manager@gmail.com'), ' or ', h('a', { href: 'tel:5097951845' }, '509-795-1845'), '.'));
  }

  function signedInBar(extra) {
    return h('div', { class: 'sc-bar' },
      h('span', {}, extra || null, extra ? ' · ' : '', 'Signed in as ', h('strong', {}, me.email)),
      h('button', { type: 'button', onclick: async () => { await flush(); await api('POST', '/logout'); me.email = null; current = null; history.replaceState(null, '', location.pathname); renderSignIn(); } }, 'Sign out'));
  }

  async function renderHome() {
    const m = await api('GET', '/me');
    if (m.ok) me = m.data;
    if (!me.email) return renderSignIn();
    show(signedInBar(), h('p', {}, 'Pick a scholarship. You can apply for both; what you type on one is copied into the other when you start it.'), scholarshipCards(true));
  }

  // ── the application ──
  async function openApp(slug) {
    show(signedInBar(), h('p', {}, 'Loading…'));
    const [f, a] = await Promise.all([api('GET', '/form/' + slug), api('GET', '/app/' + slug)]);
    if (!f.ok || !a.ok) return show(signedInBar(), msg((f.data.error || a.data.error) || 'Could not load the application.'));
    current = { form: f.data, app: a.data, dirty: false, saving: false, timer: null, errors: {} };
    renderApp();
  }

  const fieldsOf = form => form.sections.flatMap(s => s.fields);

  function renderApp(banner) {
    const { form, app } = current;
    const ro = app.status === 'submitted';
    const closed = !ro && form.closed;
    const stateEl = h('span', { class: 'state', id: 'sc-state' }, ro ? `Submitted ${fmtDate(app.submitted)}` : app.updated ? `Saved ${fmtDate(app.updated)}` : 'Not started yet');
    const submitBtn = ro || closed ? null : h('button', { class: 'btn btn-primary', type: 'button', onclick: submit }, 'Submit application');
    const formEl = h('div', { class: 'sc-form' + (ro ? ' sc-ro' : '') },
      form.sections.map(s => h('section', {},
        h('h2', {}, s.title),
        s.intro ? h('p', { class: 'sc-intro' }, s.intro) : null,
        h('div', { class: 'sc-grid' }, s.fields.map(f => fieldEl(f, ro))))));
    show(
      signedInBar(h('a', { href: '#' }, '← All scholarships')),
      h('h2', { style: 'color:var(--navy);margin-bottom:.3rem' }, form.title),
      h('div', { class: 'sc-meta', style: 'color:var(--muted)' }, [form.amount, form.deadline_text && `Due ${form.deadline_text}`, form.season].filter(Boolean).join(' · ')),
      banner || null,
      ro && !banner ? msg(`Your application was submitted ${fmtDate(app.submitted)}. A copy was emailed to you. To change something, contact the Association Manager.`, true) : null,
      closed ? msg(form.closed) : null,
      !ro ? h('div', { class: 'sc-box' }, (form.intro || []).map(p => h('p', { style: 'margin:.3rem 0' }, p)),
        h('p', { style: 'margin-top:.6rem;font-weight:600' }, 'Your work saves automatically as you type. You can close this page and come back to it any time before the deadline.')) : null,
      formEl,
      h('div', { class: 'sc-save' }, stateEl, submitBtn));
    showErrors();
  }

  function labelEl(f) {
    return h('label', { for: 'f_' + f.name }, f.label, f.required ? h('span', { class: 'req' }, ' *') : null);
  }

  function fieldEl(f, ro) {
    const v = current.app.values;
    const wrap = h('div', { class: 'sc-f ' + (f.width || ''), 'data-field': f.name });
    if (f.type === 'note') return h('div', { class: 'sc-note' }, f.text);
    if (f.type === 'upload') { wrap.append(labelEl(f), uploadEl(f, ro)); return wrap; }
    if (f.type === 'rows') { wrap.append(labelEl(f), rowsEl(f, ro)); return wrap; }
    let input;
    const common = { id: 'f_' + f.name, disabled: ro, oninput: e => { v[f.name] = f.type === 'check' ? e.target.checked : e.target.value; changed(f.name); } };
    if (f.type === 'select') {
      input = h('select', common, h('option', { value: '' }, 'Choose…'), f.options.map(o => h('option', { value: o, selected: v[f.name] === o }, o)));
      input.addEventListener('change', common.oninput);
    } else if (f.type === 'textarea') {
      input = h('textarea', { ...common, rows: f.rows || 5, maxlength: f.max || 4000 });
      input.value = v[f.name] || '';
    } else if (f.type === 'check') {
      input = h('input', { ...common, type: 'checkbox', checked: !!v[f.name] });
      return h('div', { class: 'sc-f', 'data-field': f.name }, h('label', {}, input, ' ', f.label));
    } else {
      const type = { email: 'email', tel: 'tel', number: 'text' }[f.type] || 'text';
      input = h('input', { ...common, type, maxlength: f.max || 120, placeholder: f.placeholder || '', inputmode: f.type === 'number' ? 'decimal' : null,
        autocomplete: { email: 'email', tel: 'tel', first_name: 'given-name', last_name: 'family-name', address: 'street-address', city: 'address-level2', state: 'address-level1', zip: 'postal-code' }[f.type === 'text' ? f.name : f.type] || 'off' });
      input.value = v[f.name] || '';
    }
    wrap.append(labelEl(f), input);
    return wrap;
  }

  function rowsEl(f, ro) {
    const v = current.app.values;
    if (!Array.isArray(v[f.name])) v[f.name] = [];
    const rows = v[f.name];
    const blank = () => Object.fromEntries(f.columns.map(c => [c.name, '']));
    if (!ro) while (rows.length < (f.min_rows || 1)) rows.push(blank());
    const box = h('div', { class: 'sc-rows', id: 'f_' + f.name });
    const draw = () => {
      fill(box, h('table', {},
        h('thead', {}, h('tr', {}, f.columns.map(c => h('th', {}, c.label)), ro ? null : h('th', {}))),
        h('tbody', {}, rows.map((r, i) => h('tr', {},
          f.columns.map(c => h('td', {}, h('input', { type: 'text', value: r[c.name] || '', maxlength: c.max || 120, disabled: ro, 'aria-label': `${c.label} ${i + 1}`,
            oninput: e => { r[c.name] = e.target.value; changed(f.name); } }))),
          ro ? null : h('td', { class: 'x' }, h('button', { type: 'button', title: 'Remove this line', 'aria-label': 'Remove line', onclick: () => {
            rows.splice(i, 1); if (rows.length < 1) rows.push(blank()); draw(); changed(f.name);
          } }, '×')))))));
    };
    draw();
    const add = ro || rows.length >= (f.max_rows || 30) ? null : h('button', { type: 'button', class: 'sc-add', onclick: () => {
      if (rows.length >= (f.max_rows || 30)) return;
      rows.push(blank()); draw(); box.querySelector('tbody tr:last-child input')?.focus();
    } }, '+ Add a line');
    return h('div', {}, box, add);
  }

  function uploadEl(f, ro) {
    const list = h('ul', { class: 'sc-files' });
    const progress = h('div', { class: 'sc-progress', 'aria-live': 'polite' });
    const drawList = () => fill(list, ...current.app.files.filter(x => x.field === f.name).map(x => h('li', {},
      h('a', { href: `${API}/app/${current.form.slug}/file/${x.id}` }, x.name), h('span', { class: 'sc-progress', style: 'margin:0' }, kb(x.size)),
      ro ? null : h('button', { type: 'button', onclick: async () => {
        if (!confirm(`Remove ${x.name}?`)) return;
        const r = await api('DELETE', `/app/${current.form.slug}/file/${x.id}`);
        if (!r.ok) return alert(r.data.error || 'Could not remove the file.');
        current.app.files = r.data.app.files; drawList(); clearErr(f.name);
      } }, 'Remove'))));
    drawList();
    if (ro) return h('div', {}, list.childNodes.length ? list : h('p', { class: 'sc-progress' }, 'No files'));
    const picker = h('input', { type: 'file', multiple: true, accept: '.pdf,.jpg,.jpeg,.png,.heic,.heif,.webp,.doc,.docx,image/*,application/pdf', style: 'display:none', id: 'f_' + f.name,
      onchange: e => { send([...e.target.files]); e.target.value = ''; } });
    async function send(files) {
      for (const file of files) {
        if (file.size > 10 * 1024 * 1024) { progress.textContent = `${file.name} is over 10 MB. Try a smaller photo or scan.`; continue; }
        progress.textContent = `Uploading ${file.name}…`;
        const r = await api('POST', `/app/${current.form.slug}/upload/${f.name}?name=${encodeURIComponent(file.name)}`, undefined, file);
        if (!r.ok) { progress.textContent = r.data.error || `${file.name} could not be uploaded.`; return; }
        current.app.files = r.data.app.files;
        progress.textContent = `${file.name} uploaded.`; drawList(); clearErr(f.name); setState(`Saved ${fmtDate(r.data.app.updated)}`);
      }
    }
    const drop = h('div', { class: 'sc-drop',
      ondragover: e => { e.preventDefault(); drop.classList.add('over'); },
      ondragleave: () => drop.classList.remove('over'),
      ondrop: e => { e.preventDefault(); drop.classList.remove('over'); send([...e.dataTransfer.files]); } },
      h('button', { type: 'button', class: 'btn btn-navy', onclick: () => picker.click() }, '📎 Add files'),
      h('div', { class: 'sc-progress' }, 'PDF, photo or Word file, up to 10 MB each. Phone photos are fine.'), picker);
    return h('div', {}, drop, progress, list);
  }

  // ── saving ──
  function setState(text, bad) {
    const el = document.getElementById('sc-state');
    if (el) { el.textContent = text; el.className = 'state' + (bad ? ' bad' : ''); }
  }
  function changed(name) {
    if (!current || current.app.status === 'submitted') return;
    current.dirty = true; clearErr(name);
    setState('Saving…');
    clearTimeout(current.timer);
    current.timer = setTimeout(save, 1200);
  }
  async function save() {
    if (!current || !current.dirty) return;
    if (current.saving) { current.timer = setTimeout(save, 500); return; }
    const c = current;
    c.saving = true; c.dirty = false;
    const r = await api('PUT', '/app/' + c.form.slug, { version: c.app.version, values: c.app.values });
    c.saving = false;
    if (current !== c) return;
    if (r.ok) { c.app.version = r.data.version; c.app.updated = r.data.updated; if (!c.dirty) setState(`Saved ${fmtDate(r.data.updated)}`); return; }
    if (r.status === 409 && r.data.app) { c.app = r.data.app; renderApp(msg(r.data.error)); return; }
    c.dirty = true;
    setState(r.status === 0 ? 'Not saved: no connection. Retrying…' : (r.data.error || 'Not saved. Retrying…'), true);
    c.timer = setTimeout(save, 5000);
  }
  async function flush() {
    if (!current) return;
    clearTimeout(current.timer);
    while (current && current.saving) await new Promise(r => setTimeout(r, 100));
    if (current && current.dirty) await save();
  }

  // ── errors and submit ──
  function clearErr(name) {
    if (!current || !current.errors[name]) return;
    delete current.errors[name];
    const el = root.querySelector(`[data-field="${CSS.escape(name)}"]`);
    if (el) { el.classList.remove('err'); el.querySelector('.sc-err')?.remove(); }
  }
  function showErrors() {
    for (const [name, text] of Object.entries(current.errors || {})) {
      const el = root.querySelector(`[data-field="${CSS.escape(name)}"]`);
      if (!el) continue;
      el.classList.add('err');
      el.querySelector('.sc-err')?.remove();
      el.append(h('div', { class: 'sc-err' }, text));
    }
  }
  async function submit(e) {
    const btn = e.target;
    await flush();
    if (current.dirty) return setState('Your latest changes are not saved yet. Check your connection and try again.', true);
    if (!current.app.updated && !(current.app.files || []).length) { setState('Fill in the application first.', true); return alert('Fill in the application first.'); }
    if (!confirm('Submit your application now? After you submit, you can\'t make changes.')) return;
    btn.disabled = true; btn.textContent = 'Submitting…';
    const r = await api('POST', `/app/${current.form.slug}/submit`);
    btn.disabled = false; btn.textContent = 'Submit application';
    if (r.ok) {
      current.app = r.data.app; current.errors = {};
      renderApp(msg('Thank you! Your application was submitted, and a copy was emailed to you.', true));
      return window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    current.errors = r.data.fields || {};
    showErrors();
    const first = root.querySelector('.sc-f.err');
    setState(r.data.error || 'Could not submit.', true);
    if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else alert(r.data.error || 'Could not submit.');
  }

  load();
})();
