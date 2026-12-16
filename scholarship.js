// ── Youth scholarship applications ────────────────────────────────
// Applicants sign in with their email (a 6-digit code is emailed to them, no
// passwords), fill in the application at their own pace (every change is saved
// as a draft), upload their report card, recap sheets, essay and so on, and
// submit. A submission is emailed to the association manager with a summary PDF
// and the uploaded files attached, and the application is then locked.
//
// Each scholarship is scholarship-forms/<slug>.json: its sections and fields,
// drawn by pages/scholarship-page.js and validated here. "open": false (or a
// past "deadline", Pacific time) stops new submissions; drafts stay readable.
//
// Not under /api/ because Cloudflare Access gates that for the admin panel.
// Until SCHOLARSHIP_LIVE=1, every /scholarship route 404s for requests that came
// through Cloudflare, so it can be tested on the LAN before it goes public.
//
// Review page for the director: /api/scholarship/ (Cloudflare Access, plus the
// same email allowlist as the check-in desk: SCHOLARSHIP_ADMIN_EMAILS, falling
// back to CHECKIN_EMAILS). The LAN can reach it directly.
//
// Environment (systemd drop-in, never committed: the repo is public):
//   SCHOLARSHIP_LIVE         1 = open to the public
//   SCHOLARSHIP_TO           where submissions go (default the association manager)
//   SCHOLARSHIP_CC           optional extra recipients, comma-separated
//   SMTP_*                   the same mail account as the online entry forms
//
// Data (gitignored, never served statically): scholarship-data/
//   .secret                     signs the sign-in cookie
//   applicants.json             email -> applicant id
//   applicants/<id>/<slug>.json one application: values, files, status, version
//   applicants/<id>/files/      uploads, stored under random names
//   applicants/<id>/<slug>-submitted.pdf  the summary PDF that was emailed
//   log.jsonl                   sign-ins, submissions, admin actions
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const FORMS_DIR = path.join(__dirname, 'scholarship-forms');
const DATA_DIR = path.join(__dirname, 'scholarship-data');
const APPLICANTS_FILE = path.join(DATA_DIR, 'applicants.json');
const LOG_FILE = path.join(DATA_DIR, 'log.jsonl');
const PAGE_FILE = path.join(__dirname, 'pages', 'scholarship.html');
const SCRIPT_FILE = path.join(__dirname, 'pages', 'scholarship-page.js');
const ADMIN_FILE = path.join(__dirname, 'pages', 'scholarship-admin.html');
const ADMIN_SCRIPT = path.join(__dirname, 'pages', 'scholarship-admin.js');
const SLUG = /^[a-z0-9-]{1,40}$/;
const ID = /^[a-f0-9]{16}$/;
const FILE_ID = /^[a-f0-9]{24}$/;
const COOKIE = 'usbc_schol';
const SESSION_DAYS = 30;
const MAX_FILE = 10 * 1024 * 1024;      // per upload
const MAX_FILES = 20;                    // per application
const MAX_TOTAL = 80 * 1024 * 1024;      // per applicant, all applications
const MAIL_ATTACH_MAX = 18 * 1024 * 1024;  // Gmail's limit is 25 MB after base64 encoding
const ADMINS = (process.env.SCHOLARSHIP_ADMIN_EMAILS || process.env.CHECKIN_EMAILS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// Accepted uploads, by their first bytes (the browser's type and the file name aren't trusted)
const FILE_TYPES = [
  { ext: 'pdf', type: 'application/pdf', test: b => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { ext: 'jpg', type: 'image/jpeg', test: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', type: 'image/png', test: b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', type: 'image/webp', test: b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { ext: 'heic', type: 'image/heic', test: b => b.subarray(4, 8).toString('latin1') === 'ftyp' && /^(heic|heix|mif1|msf1|hevc)$/.test(b.subarray(8, 12).toString('latin1')) },
  { ext: 'docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    test: (b, name) => b[0] === 0x50 && b[1] === 0x4b && /\.docx$/i.test(name) },
  { ext: 'doc', type: 'application/msword',
    test: b => b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) },
];

// ── Helpers ───────────────────────────────────────────────────────
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function log(entry) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    fs.appendFileSync(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch (e) { console.error('scholarship log failed:', e.message); }
}
function clean(v, max) {
  return String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}
function cleanText(v, max) {   // multi-line answers keep their line breaks
  return String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
}
const ip = req => req.get('cf-connecting-ip') || req.ip;
const viaCloudflare = req => !!req.get('cf-connecting-ip');
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const nowPacific = () => new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' });
const htmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function secret() {
  const file = path.join(DATA_DIR, '.secret');
  try { return fs.readFileSync(file, 'utf-8').trim(); } catch {}
  const s = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, s + '\n', { mode: 0o600 });
  return s;
}
const hmac = data => crypto.createHmac('sha256', secret()).update(data).digest('hex');
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

// ── Forms ─────────────────────────────────────────────────────────
function loadForm(slug) {
  if (!SLUG.test(slug || '')) return null;
  return readJson(path.join(FORMS_DIR, `${slug}.json`), null);
}
function allForms() {
  let names = [];
  try { names = fs.readdirSync(FORMS_DIR).filter(f => f.endsWith('.json')); } catch {}
  return names.map(f => loadForm(f.slice(0, -5))).filter(f => f && !f.hidden)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
}
function fieldsOf(form) {
  return form.sections.flatMap(s => s.fields);
}
// Submissions close when the form says so or the day after its deadline (Pacific)
function closedReason(form) {
  if (form.open === false) return form.closed_message || 'Applications for this scholarship are not open right now.';
  if (form.deadline && today() > form.deadline) return `The deadline for this scholarship (${form.deadline_text || form.deadline}) has passed.`;
  return '';
}

// Values as the applicant left them: unknown names dropped, everything trimmed
// to size. Required fields are only checked on submit, so drafts can be partial.
function sanitize(form, body) {
  const out = {};
  for (const f of fieldsOf(form)) {
    const v = body[f.name];
    if (f.type === 'upload' || f.type === 'note') continue;
    if (f.type === 'check') { out[f.name] = !!v; continue; }
    if (f.type === 'rows') {
      const cols = f.columns.map(c => c.name);
      const rows = Array.isArray(v) ? v.slice(0, f.max_rows || 30) : [];
      out[f.name] = rows.map(r => Object.fromEntries(cols.map((c, i) =>
        [c, clean(r && r[c], f.columns[i].max || 120)])));
      continue;
    }
    out[f.name] = f.type === 'textarea' ? cleanText(v, f.max || 4000) : clean(v, f.max || 120);
  }
  return out;
}

function validate(form, app) {
  const errors = {};
  const values = app.values || {};
  const filesFor = name => (app.files || []).filter(x => x.field === name);
  for (const f of fieldsOf(form)) {
    const v = values[f.name];
    if (f.type === 'note') continue;
    if (f.type === 'upload') {
      if (f.required && !filesFor(f.name).length) errors[f.name] = `${f.label}: please upload at least one file`;
      continue;
    }
    if (f.type === 'rows') {
      const filled = (v || []).filter(r => Object.values(r).some(Boolean));
      if (f.required && !filled.length) errors[f.name] = `${f.label}: fill in at least one line`;
      continue;
    }
    if (f.type === 'check') { if (f.required && !v) errors[f.name] = f.error || `${f.label} must be checked`; continue; }
    if (!v) { if (f.required) errors[f.name] = `${f.label} is required`; continue; }
    if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) errors[f.name] = 'Enter a valid email address';
    if (f.type === 'tel' && v.replace(/\D/g, '').length < 7) errors[f.name] = 'Enter a valid phone number';
    if (f.type === 'number' && !/^\d+(\.\d+)?$/.test(v)) errors[f.name] = `${f.label} must be a number`;
    if (f.options && !f.options.includes(v)) errors[f.name] = `Pick one of the choices for ${f.label}`;
    if (f.pattern && !new RegExp(f.pattern).test(v)) errors[f.name] = f.pattern_error || `Check the format of ${f.label}`;
  }
  // At least one of several fields (e.g. type the essay or upload it)
  for (const one of form.require_one || []) {
    const has = one.fields.some(n => {
      const f = fieldsOf(form).find(x => x.name === n);
      return f && (f.type === 'upload' ? filesFor(n).length : (Array.isArray(values[n]) ? values[n].length : values[n]));
    });
    if (!has && !errors[one.fields[0]]) errors[one.fields[0]] = one.error;
  }
  return errors;
}

// ── Applicants and their applications ─────────────────────────────
function applicantId(email, create) {
  const map = readJson(APPLICANTS_FILE, {});
  if (map[email]) return map[email];
  if (!create) return null;
  const id = crypto.randomBytes(8).toString('hex');
  map[email] = id;
  writeJson(APPLICANTS_FILE, map);
  return id;
}
function emailOf(id) {
  const map = readJson(APPLICANTS_FILE, {});
  return Object.keys(map).find(e => map[e] === id) || '';
}
const appDir = id => path.join(DATA_DIR, 'applicants', id);
const appFile = (id, slug) => path.join(appDir(id), `${slug}.json`);
function readApp(id, slug) { return readJson(appFile(id, slug), null); }
function saveApp(id, slug, app) { writeJson(appFile(id, slug), app); }

// A new application starts with what the applicant already typed on another
// one (name, address, school...), plus their sign-in email.
function newApp(id, form, email) {
  const values = {};
  for (const other of allForms()) {
    const prev = other.slug !== form.slug && readApp(id, other.slug);
    if (!prev) continue;
    for (const f of fieldsOf(form)) {
      if (f.prefill !== false && !['upload', 'rows', 'note', 'check'].includes(f.type) && prev.values[f.name] && !values[f.name]) values[f.name] = prev.values[f.name];
    }
  }
  const emailField = fieldsOf(form).find(f => f.type === 'email');
  if (emailField && !values[emailField.name]) values[emailField.name] = email;
  return { slug: form.slug, status: 'draft', version: 0, created: new Date().toISOString(), updated: null, values, files: [] };
}

function usedBytes(id) {
  return allForms().reduce((sum, f) => sum + ((readApp(id, f.slug) || {}).files || []).reduce((s, x) => s + x.size, 0), 0);
}

function publicApp(app) {
  return {
    status: app.status, version: app.version, updated: app.updated, submitted: app.submitted || null,
    values: app.values, files: app.files.map(({ id, field, name, size, type, at }) => ({ id, field, name, size, type, at })),
  };
}

// ── Sign-in: emailed 6-digit code, then a signed cookie ───────────
const codes = new Map();           // email -> { hash, exp, tries }
const sends = new Map();           // key -> [timestamps]
function limited(key, max, windowMs) {
  const now = Date.now();
  const list = (sends.get(key) || []).filter(t => now - t < windowMs);
  if (list.length >= max) { sends.set(key, list); return true; }
  list.push(now); sends.set(key, list);
  return false;
}
function cookieValue(id) {
  const exp = Date.now() + SESSION_DAYS * 86400e3;
  return `${id}.${exp}.${hmac(`${id}.${exp}`)}`;
}
function session(req) {
  const raw = (req.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [id, exp, sig] = decodeURIComponent(raw.slice(COOKIE.length + 1)).split('.');
  if (!ID.test(id || '') || !/^\d+$/.test(exp || '') || +exp < Date.now()) return null;
  if (!safeEqual(sig || '', hmac(`${id}.${exp}`))) return null;
  const email = emailOf(id);
  return email ? { id, email } : null;
}
function setCookie(req, res, value, maxAge) {
  const secure = viaCloudflare(req) ? '; Secure' : '';   // the LAN test path is plain http
  res.set('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/scholarship; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

// ── Mail ──────────────────────────────────────────────────────────
// Same account and IPv4 pinning as the entry forms (see entries.js)
async function mailer() {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  const nodemailer = require('nodemailer');
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = +(process.env.SMTP_PORT || 465);
  const { address } = await require('dns').promises.lookup(host, { family: 4 });
  return nodemailer.createTransport({
    host: address, port, secure: port === 465, tls: { servername: host },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}
const FROM = () => ({ name: 'Spokane County USBC Scholarships', address: process.env.SMTP_USER });

// ── Summary PDF ───────────────────────────────────────────────────
function displayRows(form, app) {
  const out = [];   // [{section}] or [{label, value}] or [{label, table:{cols, rows}}]
  for (const s of form.sections) {
    out.push({ section: s.title });
    for (const f of s.fields) {
      if (f.type === 'note') continue;
      const v = app.values[f.name];
      if (f.type === 'upload') {
        const files = app.files.filter(x => x.field === f.name);
        out.push({ label: f.label, value: files.length ? files.map(x => x.name).join(', ') : '—' });
      } else if (f.type === 'rows') {
        const rows = (v || []).filter(r => Object.values(r).some(Boolean));
        out.push({ label: f.label, table: { cols: f.columns.map(c => c.label), rows: rows.map(r => f.columns.map(c => r[c.name] || '')) } });
      } else if (f.type === 'check') {
        out.push({ label: f.label, value: v ? 'Yes' : 'No' });
      } else {
        out.push({ label: f.label, value: v || '—' });
      }
    }
  }
  return out;
}

async function summaryPdf(form, app, email, when) {
  const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 50;
  let page, y;
  const navy = rgb(0.04, 0.14, 0.26);
  // Standard fonts only cover WinAnsi: swap anything else for '?'
  const safe = s => String(s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e\xa0-\xff\n]/g, '?');
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const need = h => { if (y - h < M) newPage(); };
  const wrap = (text, f, size, width) => {
    const lines = [];
    for (const para of safe(text).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const t = line ? `${line} ${word}` : word;
        if (f.widthOfTextAtSize(t, size) <= width) { line = t; continue; }
        if (line) lines.push(line);
        line = word;
        while (f.widthOfTextAtSize(line, size) > width) {   // one very long word
          let cut = line.length;
          while (cut > 1 && f.widthOfTextAtSize(line.slice(0, cut), size) > width) cut--;
          lines.push(line.slice(0, cut)); line = line.slice(cut);
        }
      }
      lines.push(line);
    }
    return lines;
  };
  const text = (s, x, f, size, color) => page.drawText(safe(s), { x, y, size, font: f, color: color || rgb(0, 0, 0) });

  newPage();
  text('Spokane County USBC', M, bold, 11, navy); y -= 18;
  text(form.title, M, bold, 16, navy); y -= 18;
  text(`${form.season ? form.season + ' - ' : ''}submitted online ${when} by ${email}`, M, font, 9); y -= 10;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.5, color: navy }); y -= 16;

  const labelW = 170, valX = M + labelW + 8, valW = W - M - valX;
  for (const r of displayRows(form, app)) {
    if (r.section) {
      need(30); y -= 6;
      text(r.section, M, bold, 12, navy); y -= 4;
      page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: rgb(0.7, 0.7, 0.7) }); y -= 14;
      continue;
    }
    if (r.table) {
      const label = wrap(r.label, bold, 9, W - 2 * M);
      need(label.length * 12 + 14);
      for (const l of label) { text(l, M, bold, 9); y -= 12; }
      if (!r.table.rows.length) { text('-', M + 10, font, 9); y -= 14; continue; }
      const n = r.table.cols.length;
      const colW = (W - 2 * M - 10) / n;
      need(12);
      r.table.cols.forEach((c, i) => text(c, M + 10 + i * colW, bold, 8, rgb(0.35, 0.35, 0.35)));
      y -= 11;
      for (const row of r.table.rows) {
        const cells = row.map(v => wrap(v || '-', font, 9, colW - 6));
        const h = Math.max(...cells.map(c => c.length)) * 11;
        need(h + 2);
        const top = y;
        cells.forEach((c, i) => { y = top; for (const l of c) { text(l, M + 10 + i * colW, font, 9); y -= 11; } });
        y = top - h - 2;
      }
      y -= 6;
      continue;
    }
    const label = wrap(r.label, bold, 9, labelW);
    const value = wrap(r.value, font, 10, valW);
    const h = Math.max(label.length * 11, value.length * 12.5);
    if (h > H - 2 * M) {   // a long answer: label above, value across the page
      need(24);
      for (const l of label) { text(l, M, bold, 9); y -= 11; }
      for (const l of wrap(r.value, font, 10, W - 2 * M)) { need(13); text(l, M, font, 10); y -= 12.5; }
      y -= 5;
      continue;
    }
    need(h + 5);
    const top = y;
    label.forEach(l => { text(l, M, bold, 9); y -= 11; });
    y = top;
    value.forEach(l => { text(l, valX, font, 10); y -= 12.5; });
    y = top - h - 5;
  }
  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(safe(`${form.title} - page ${i + 1} of ${pages.length}`), { x: M, y: 25, size: 8, font, color: rgb(0.45, 0.45, 0.45) }));
  return Buffer.from(await doc.save());
}

function applicantName(form, app) {
  const v = app.values;
  if (v.last_name || v.first_name) return [v.first_name, v.last_name].filter(Boolean).join(' ');
  return v.name || '';
}

// ── Routes ────────────────────────────────────────────────────────
function mount(app) {
  const live = () => process.env.SCHOLARSHIP_LIVE === '1';
  // While dark, the public gets the site's normal "page not found" page (API calls get plain text)
  const visible = (req, res, next) => (live() || !viaCloudflare(req)) ? next()
    : req.path.includes('/api/') || req.method !== 'GET' ? res.status(404).type('text').send('Not found')
    : res.status(404).sendFile(path.join(__dirname, 'pages', '404.html'));
  const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
  // Applications being submitted right now ("<id>:<slug>"). Submitting waits on the PDF and the
  // email, so changes during that time are refused: they would be lost when the submitted copy is saved.
  const sending = new Set();
  const busy = (req, res) => sending.has(req.applicant.id + ':' + req.form.slug) &&
    res.status(409).json({ error: 'This application is being submitted right now. Try again in a moment.' });
  // State changes need this header: a plain cross-site form post can't send it
  const xhr = (req, res, next) => req.get('x-scholarship') === '1' ? next() : res.status(403).json({ error: 'Bad request' });
  const signedIn = (req, res, next) => {
    req.applicant = session(req);
    return req.applicant ? next() : res.status(401).json({ error: 'Please sign in again.' });
  };
  const withForm = (req, res, next) => {
    req.form = loadForm(req.params.slug);
    return req.form && !req.form.hidden ? next() : res.status(404).json({ error: 'Scholarship not found' });
  };
  const S = '/scholarship';

  // Express matches /scholarship and /scholarship/ alike: send the bare one to the slash
  app.get(S + '/', visible, noStore, (req, res) => {
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(301, S + '/');
    fs.readFile(PAGE_FILE, 'utf-8', (err, html) => {
      if (err) return res.status(500).type('text').send('Page missing');
      if (!live()) html = html.replace('</head>', '  <meta name="robots" content="noindex">\n</head>');
      res.type('html').send(html);
    });
  });
  app.get(S + '/scholarship-page.js', visible, (req, res) => res.type('js').sendFile(SCRIPT_FILE));

  // Who's signed in, and the scholarships with this applicant's status on each
  app.get(S + '/api/me', visible, noStore, (req, res) => {
    const me = session(req);
    const forms = allForms().map(f => {
      const a = me && readApp(me.id, f.slug);
      return { slug: f.slug, title: f.title, summary: f.summary || '', amount: f.amount || '', deadline: f.deadline || '',
        deadline_text: f.deadline_text || '', closed: closedReason(f),
        status: a ? a.status : null, updated: a ? a.updated : null, submitted: a ? a.submitted || null : null };
    });
    res.json({ email: me ? me.email : null, forms });
  });

  app.post(S + '/api/login', visible, xhr, async (req, res) => {
    const email = clean((req.body || {}).email, 120).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (limited('ip:' + ip(req), 10, 3600e3) || limited('em:' + email, 5, 3600e3) || limited('all', 200, 3600e3)) {
      return res.status(429).json({ error: 'Too many sign-in codes requested. Please wait a while and try again.' });
    }
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    codes.set(email, { hash: hmac(`code:${email}:${code}`), exp: Date.now() + 20 * 60e3, tries: 0 });
    let t = null;
    try { t = await mailer(); } catch (e) { console.error('scholarship mail lookup failed:', e.message); }
    if (!t) return res.status(502).json({ error: 'Sign-in email is not working right now. Please try again later.' });
    try {
      await t.sendMail({
        from: FROM(), to: email,
        subject: `${code} is your Spokane County USBC scholarship sign-in code`,
        text: `Your sign-in code is ${code}\n\nType it on the scholarship application page to sign in. It works for 20 minutes.\n\nIf you didn't ask for this, you can ignore this email.\n\nSpokane County USBC`,
        html: `<p>Your sign-in code is</p><p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p>` +
          '<p>Type it on the scholarship application page to sign in. It works for 20 minutes.</p>' +
          "<p style=\"color:#666\">If you didn't ask for this, you can ignore this email.</p><p>Spokane County USBC</p>",
      });
    } catch (e) {
      console.error('scholarship code email failed:', e.message);
      return res.status(502).json({ error: 'The sign-in email could not be sent. Please check the address and try again.' });
    }
    log({ event: 'code_sent', email, ip: ip(req) });
    res.json({ success: true });
  });

  app.post(S + '/api/verify', visible, xhr, (req, res) => {
    const email = clean((req.body || {}).email, 120).toLowerCase();
    const code = clean((req.body || {}).code, 12).replace(/\D/g, '');
    const c = codes.get(email);
    if (!c || c.exp < Date.now()) return res.status(400).json({ error: 'That code has expired. Ask for a new one.' });
    if (++c.tries > 5) { codes.delete(email); return res.status(400).json({ error: 'Too many wrong tries. Ask for a new code.' }); }
    if (!safeEqual(c.hash, hmac(`code:${email}:${code}`))) return res.status(400).json({ error: 'That code is not right. Check the email and try again.' });
    codes.delete(email);
    const id = applicantId(email, true);
    setCookie(req, res, cookieValue(id), SESSION_DAYS * 86400);
    log({ event: 'signed_in', email, ip: ip(req) });
    res.json({ success: true, email });
  });

  app.post(S + '/api/logout', visible, xhr, (req, res) => {
    setCookie(req, res, '', 0);
    res.json({ success: true });
  });

  app.get(S + '/api/form/:slug', visible, noStore, withForm, (req, res) => {
    res.json({ ...req.form, closed: closedReason(req.form) });
  });

  app.get(S + '/api/app/:slug', visible, noStore, signedIn, withForm, (req, res) => {
    const a = readApp(req.applicant.id, req.form.slug) || newApp(req.applicant.id, req.form, req.applicant.email);
    res.json(publicApp(a));
  });

  // Autosave. The version guards against two open tabs overwriting each other.
  app.put(S + '/api/app/:slug', visible, xhr, signedIn, withForm, (req, res) => {
    const { id, email } = req.applicant;
    const body = req.body || {};
    if (busy(req, res)) return;
    const a = readApp(id, req.form.slug) || newApp(id, req.form, email);
    if (a.status === 'submitted') return res.status(409).json({ error: 'This application has been submitted and can no longer be changed.', app: publicApp(a) });
    if (typeof body.version === 'number' && body.version !== a.version) {
      return res.status(409).json({ error: 'This application was changed in another window. The latest copy has been loaded.', app: publicApp(a) });
    }
    a.values = sanitize(req.form, body.values || {});
    a.version++;
    a.updated = new Date().toISOString();
    saveApp(id, req.form.slug, a);
    res.json({ success: true, version: a.version, updated: a.updated });
  });

  app.post(S + '/api/app/:slug/upload/:field', visible, xhr, signedIn, withForm,
    express.raw({ type: () => true, limit: MAX_FILE }), (req, res) => {
      const { id, email } = req.applicant;
      const field = fieldsOf(req.form).find(f => f.name === req.params.field && f.type === 'upload');
      if (!field) return res.status(404).json({ error: 'No such upload' });
      if (busy(req, res)) return;
      const a = readApp(id, req.form.slug) || newApp(id, req.form, email);
      if (a.status === 'submitted') return res.status(409).json({ error: 'This application has already been submitted.' });
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const name = clean(req.query.name, 120).replace(/[\\/]/g, '_') || 'file';
      if (!buf.length) return res.status(400).json({ error: 'That file is empty.' });
      const kind = FILE_TYPES.find(t => t.test(buf, name));
      if (!kind) return res.status(415).json({ error: 'Please upload a PDF, a photo (JPG, PNG, HEIC) or a Word document.' });
      if (a.files.length >= MAX_FILES) return res.status(413).json({ error: `An application can have up to ${MAX_FILES} files. Remove one first.` });
      if (a.files.filter(x => x.field === field.name).length >= (field.max_files || 10)) return res.status(413).json({ error: `Up to ${field.max_files || 10} files here. Remove one first.` });
      if (usedBytes(id) + buf.length > MAX_TOTAL) return res.status(413).json({ error: 'You have uploaded the most we can take. Remove a file or two first.' });
      const fileId = crypto.randomBytes(12).toString('hex');
      const dir = path.join(appDir(id), 'files');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, `${fileId}.${kind.ext}`), buf, { mode: 0o600 });
      const shown = /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}.${kind.ext}`;
      a.files.push({ id: fileId, field: field.name, name: shown, size: buf.length, type: kind.type, ext: kind.ext, at: new Date().toISOString() });
      // No version bump: the version only guards the typed answers, and an upload
      // running while the applicant types must not turn their next save into a conflict
      a.updated = new Date().toISOString();
      saveApp(id, req.form.slug, a);
      log({ event: 'upload', email, slug: req.form.slug, field: field.name, name: shown, size: buf.length });
      res.json({ success: true, app: publicApp(a) });
    });

  app.delete(S + '/api/app/:slug/file/:fileId', visible, xhr, signedIn, withForm, (req, res) => {
    const { id } = req.applicant;
    if (busy(req, res)) return;
    const a = readApp(id, req.form.slug);
    const f = a && FILE_ID.test(req.params.fileId) && a.files.find(x => x.id === req.params.fileId);
    if (!f) return res.status(404).json({ error: 'File not found' });
    if (a.status === 'submitted') return res.status(409).json({ error: 'This application has already been submitted.' });
    a.files = a.files.filter(x => x !== f);
    try { fs.unlinkSync(path.join(appDir(id), 'files', `${f.id}.${f.ext}`)); } catch {}
    a.updated = new Date().toISOString();
    saveApp(id, req.form.slug, a);
    res.json({ success: true, app: publicApp(a) });
  });

  // Downloads are always attachments with a fixed type, so an uploaded file can't run as a page
  const sendUpload = (res, id, f) => {
    res.set({ 'Content-Type': f.type, 'Content-Disposition': `attachment; filename="${f.name.replace(/[^\w.\- ]+/g, '_')}"`, 'Cache-Control': 'no-store' });
    res.sendFile(path.join(appDir(id), 'files', `${f.id}.${f.ext}`));
  };
  app.get(S + '/api/app/:slug/file/:fileId', visible, signedIn, withForm, (req, res) => {
    const a = readApp(req.applicant.id, req.form.slug);
    const f = a && FILE_ID.test(req.params.fileId) && a.files.find(x => x.id === req.params.fileId);
    if (!f) return res.status(404).type('text').send('Not found');
    sendUpload(res, req.applicant.id, f);
  });

  app.post(S + '/api/app/:slug/submit', visible, xhr, signedIn, withForm, async (req, res) => {
    if (busy(req, res)) return;
    const key = req.applicant.id + ':' + req.form.slug;
    sending.add(key);
    try { await submit(req, res); } finally { sending.delete(key); }
  });
  async function submit(req, res) {
    const { id, email } = req.applicant;
    const form = req.form;
    const a = readApp(id, form.slug);
    if (!a) return res.status(400).json({ error: 'Fill in the application first.' });
    if (a.status === 'submitted') return res.status(409).json({ error: 'This application was already submitted.' });
    const closed = closedReason(form);
    if (closed) return res.status(410).json({ error: closed });
    const errors = validate(form, a);
    if (Object.keys(errors).length) return res.status(400).json({ error: 'Some required parts are missing. They are marked in red.', fields: errors });
    if (limited('submit:' + id, 5, 3600e3)) return res.status(429).json({ error: 'Please wait a little and try again.' });

    const when = nowPacific();
    const who = applicantName(form, a) || email;
    let pdf;
    try { pdf = await summaryPdf(form, a, email, when); } catch (e) {
      console.error('scholarship pdf failed:', e.message);
      return res.status(500).json({ error: 'Your application could not be put together right now. It is saved; please try submitting again later.' });
    }
    const slugName = who.replace(/[^\w-]+/g, '-').slice(0, 40);
    const attachments = [{ filename: `${form.slug}-application-${slugName}.pdf`, content: pdf }];
    const skipped = [];
    let total = pdf.length;
    for (const f of a.files) {
      if (total + f.size > MAIL_ATTACH_MAX) { skipped.push(f.name); continue; }
      total += f.size;
      attachments.push({ filename: f.name, path: path.join(appDir(id), 'files', `${f.id}.${f.ext}`), contentType: f.type });
    }
    const files = a.files.map(f => `${f.name} (${Math.round(f.size / 1024)} KB)`);
    const to = (process.env.SCHOLARSHIP_TO || 'spokaneusbc.assoc.manager@gmail.com');
    const cc = (process.env.SCHOLARSHIP_CC || '').split(',').map(s => s.trim()).filter(Boolean);
    const note = skipped.length ? `\n\nToo large to attach (download them from the scholarship review page): ${skipped.join(', ')}` : '';
    const summaryRows = displayRows(form, a).filter(r => r.label && !r.table).slice(0, 12);

    let t = null;
    try { t = await mailer(); } catch (e) { console.error('scholarship mail lookup failed:', e.message); }
    if (!t) return res.status(502).json({ error: 'Your application could not be sent right now. It is saved; please try submitting again in a few minutes.' });
    let info;
    try {
      info = await t.sendMail({
        from: FROM(), to, cc: cc.length ? cc : undefined,
        replyTo: { name: who, address: email },
        subject: `Scholarship Application: ${form.title} - ${who}`,
        text: `${form.title} application submitted online ${when}\nApplicant: ${who} (${email})\n\n` +
          summaryRows.map(r => `${r.label}: ${r.value}`).join('\n') +
          `\n\nThe full application is the attached PDF. Uploaded files:\n${files.map(f => `- ${f}`).join('\n') || '- none'}${note}\n\nReply to this email to reach the applicant.\n`,
        html: `<p><strong>${htmlEsc(form.title)}</strong> application submitted online ${htmlEsc(when)}</p>` +
          `<p>Applicant: <strong>${htmlEsc(who)}</strong> (${htmlEsc(email)})</p>` +
          '<table cellpadding="6" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">' +
          summaryRows.map(r => `<tr><td style="border:1px solid #ccc;background:#f5f7fa"><b>${htmlEsc(r.label)}</b></td><td style="border:1px solid #ccc">${htmlEsc(r.value)}</td></tr>`).join('') +
          `</table><p>The full application is the attached PDF. Uploaded files:</p><ul>${files.map(f => `<li>${htmlEsc(f)}</li>`).join('') || '<li>none</li>'}</ul>` +
          (skipped.length ? `<p><b>Too large to attach</b> (download them from the scholarship review page): ${htmlEsc(skipped.join(', '))}</p>` : '') +
          '<p>Reply to this email to reach the applicant.</p>',
        attachments,
      });
    } catch (e) {
      console.error('scholarship submit email failed:', e.message);
      log({ event: 'submit_failed', email, slug: form.slug, error: e.message });
      return res.status(502).json({ error: 'Your application could not be sent right now. It is saved; please try submitting again in a few minutes.' });
    }
    a.status = 'submitted';
    a.submitted = new Date().toISOString();
    a.mail = { to, cc, message_id: info.messageId, response: info.response, skipped };
    a.version++;
    saveApp(id, form.slug, a);
    try { fs.writeFileSync(path.join(appDir(id), `${form.slug}-submitted.pdf`), pdf, { mode: 0o600 }); } catch {}
    log({ event: 'submitted', email, slug: form.slug, name: who, files: a.files.length, message_id: info.messageId });

    // A copy for the applicant; the submission already went through if this fails
    try {
      await t.sendMail({
        from: FROM(), to: email, replyTo: to,
        subject: `We received your ${form.title} application`,
        text: `Hi ${who},\n\nThanks for applying for the ${form.title}. Your application was received ${when}. A copy is attached.\n\n` +
          `${form.after_submit || 'The scholarship committee will be in touch.'}\n\nQuestions? Reply to this email.\n\nSpokane County USBC`,
        attachments: [{ filename: `${form.slug}-application.pdf`, content: pdf }],
      });
    } catch (e) { console.error('scholarship receipt email failed:', e.message); }
    res.json({ success: true, app: publicApp(a) });
  }

  // ── Director's review page (Cloudflare Access + allowlist; LAN allowed) ──
  const admin = (req, res, next) => {
    if (!viaCloudflare(req)) return next();
    const e = (req.get('cf-access-authenticated-user-email') || '').toLowerCase();
    return e && ADMINS.includes(e) ? next() : res.status(404).type('text').send('Not found');
  };
  // One route: Express matches '/api/scholarship' with or without the slash, so a separate redirect route looped
  app.get('/api/scholarship/', admin, noStore, (req, res) => {
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(301, req.originalUrl.replace(/(\?|$)/, '/$1'));
    res.type('html').sendFile(ADMIN_FILE);
  });
  app.get('/api/scholarship/admin.js', admin, (req, res) => res.type('js').sendFile(ADMIN_SCRIPT));
  app.get('/api/scholarship/list', admin, noStore, (req, res) => {
    const map = readJson(APPLICANTS_FILE, {});
    const forms = allForms();
    const rows = [];
    for (const [email, id] of Object.entries(map)) {
      for (const f of forms) {
        const a = readApp(id, f.slug);
        if (!a) continue;
        rows.push({ id, email, slug: f.slug, form: f.title, name: applicantName(f, a), status: a.status,
          updated: a.updated, submitted: a.submitted || null, files: a.files.map(({ id: fid, name, size, field }) => ({ id: fid, name, size, field })),
          emailed: a.mail ? { to: a.mail.to, skipped: a.mail.skipped } : null });
      }
    }
    rows.sort((x, y) => String(y.submitted || y.updated).localeCompare(String(x.submitted || x.updated)));
    res.json({ live: live(), rows });
  });
  app.get('/api/scholarship/app/:id/:slug', admin, noStore, (req, res) => {
    const f = loadForm(req.params.slug);
    const a = ID.test(req.params.id) && f && readApp(req.params.id, f.slug);
    if (!a) return res.status(404).json({ error: 'Not found' });
    res.json({ form: f, app: publicApp(a), email: emailOf(req.params.id) });
  });
  app.get('/api/scholarship/file/:id/:slug/:fileId', admin, (req, res) => {
    const f = loadForm(req.params.slug);
    const a = ID.test(req.params.id) && f && readApp(req.params.id, f.slug);
    const file = a && a.files.find(x => x.id === req.params.fileId);
    if (!file) return res.status(404).type('text').send('Not found');
    sendUpload(res, req.params.id, file);
  });
  app.get('/api/scholarship/pdf/:id/:slug', admin, async (req, res) => {
    const f = loadForm(req.params.slug);
    const a = ID.test(req.params.id) && f && readApp(req.params.id, f.slug);
    if (!a) return res.status(404).type('text').send('Not found');
    const saved = path.join(appDir(req.params.id), `${f.slug}-submitted.pdf`);
    const pdf = a.status === 'submitted' && fs.existsSync(saved) ? fs.readFileSync(saved)
      : await summaryPdf(f, a, emailOf(req.params.id), `(draft, ${nowPacific()})`);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${f.slug}-application.pdf"`, 'Cache-Control': 'no-store' });
    res.send(pdf);
  });
  // Let an applicant fix something after submitting (the director asked them to)
  app.post('/api/scholarship/reopen/:id/:slug', admin, xhr, (req, res) => {
    const f = loadForm(req.params.slug);
    const a = ID.test(req.params.id) && f && readApp(req.params.id, f.slug);
    if (!a) return res.status(404).json({ error: 'Not found' });
    if (sending.has(req.params.id + ':' + f.slug)) return res.status(409).json({ error: 'The applicant is submitting this application right now. Reload in a moment.' });
    if (a.status !== 'submitted') return res.status(409).json({ error: 'This application is not submitted, so there is nothing to reopen. Reload the list.' });
    a.status = 'draft';
    a.reopened = new Date().toISOString();
    a.version++;
    saveApp(req.params.id, f.slug, a);
    log({ event: 'reopened', by: req.get('cf-access-authenticated-user-email') || 'lan', email: emailOf(req.params.id), slug: f.slug });
    res.json({ success: true });
  });
  // express.raw's own errors (file over the limit) as JSON the page can show
  app.use(S + '/api', (err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is over 10 MB. Try a smaller photo or scan.' });
    next(err);
  });
}

module.exports = { mount, _test: { sanitize, validate, summaryPdf, FILE_TYPES } };
