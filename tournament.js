// ── SCUSBC tournament system ──────────────────────────────────────
// Our own replacement for TournamentBowl: the board desk takes entries (typed in,
// or flowing in from the site's online entry forms), keys in scores on tournament
// day, and the public sees live standings at /t/<slug>.
//
// Board desk: /api/t/... Cloudflare Access gates every /api path, and like the
// check-in desk a request that came through Cloudflare must also carry an
// Access-verified email listed in TOURNAMENT_EMAILS (falls back to CHECKIN_EMAILS;
// set in a systemd drop-in, never committed: the repo is public). Requests made
// straight to the box on the LAN (no cf-connecting-ip) are allowed.
// Public: /t/ (list), /t/<slug> (live results), /t/data/<slug> (public JSON: no
// contacts, USBC numbers, payments or notes). Not under /api/ on purpose.
//
// Data lives in tournament-data/ (gitignored, never served statically):
//   <slug>.json        one tournament: rules, events, squads, bowlers, entries, scores
//   <slug>.log.jsonl   every board change, with who made it and the old and new values
// Standings are figured in the browser (tournament/core.js); handicap is never stored.
const fs = require('fs');
const path = require('path');
const express = require('express');

const DATA_DIR = path.join(__dirname, 'tournament-data');
const ASSET_DIR = path.join(__dirname, 'tournament');
// Cloudflare caches /t/assets for hours: the public pages link them with a content hash, so a fix
// reaches phones on the next page load
const ASSET_V = require('crypto').createHash('sha1')
  .update(['core.js', 'live.js', 'recap.js', 'tm.css'].map(f => fs.readFileSync(path.join(ASSET_DIR, f))).join('')).digest('hex').slice(0, 10);
const ENTRY_DIR = path.join(__dirname, 'entries');
// The scoring math the pages use (tournament/core.js), so the server can check a change keeps a standing the same
const TM = (() => { const ctx = { window: {} }; require('vm').runInNewContext(fs.readFileSync(path.join(ASSET_DIR, 'core.js'), 'utf-8'), ctx); return ctx.window.TM; })();
const SITE_URL = process.env.SITE_URL || 'https://spokanecountyusbc.org';
const ALLOWED = (process.env.TOURNAMENT_EMAILS || process.env.CHECKIN_EMAILS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const SLUG = /^[a-z0-9][a-z0-9-]{1,60}$/;
const ASSETS = { 'core.js': 'application/javascript', 'live.js': 'application/javascript', 'board.js': 'application/javascript', 'qrcode.js': 'application/javascript',
  'desk.js': 'application/javascript', 'recap.js': 'application/javascript', 'tm.css': 'text/css' };
// Recap photos: tournament-data/photos/<slug>/<id>. The desk resizes them in the browser before
// upload (which also drops the camera's EXIF/GPS data); the server only checks the type and size.
const PHOTO_DIR = path.join(DATA_DIR, 'photos');
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const PHOTO_ID = /^[0-9a-f]{16}\.(jpg|png|webp)$/;
const MAX_PHOTOS = 400;

function allowed(req) {
  if (!req.get('cf-connecting-ip')) return true;   // straight to the box on the LAN
  const email = (req.get('cf-access-authenticated-user-email') || '').toLowerCase();
  return !!email && ALLOWED.includes(email);
}
const who = req => req.get('cf-access-authenticated-user-email') || 'lan';
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = (v, max = 100) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ── storage ────────────────────────────────────────────────────────
const file = slug => path.join(DATA_DIR, slug + '.json');
function load(slug) {
  if (!SLUG.test(slug || '')) return null;
  try { return JSON.parse(fs.readFileSync(file(slug), 'utf-8')); } catch { return null; }
}
function save(slug, s) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  s.rev = (s.rev || 0) + 1;
  s.updated = Date.now();
  const tmp = file(slug) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(tmp, file(slug));
}
function audit(slug, req, entry) {
  try {
    fs.appendFileSync(path.join(DATA_DIR, slug + '.log.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), who: req ? who(req) : 'system', ...entry }) + '\n', { mode: 0o600 });
  } catch (e) { console.error('tournament log failed:', e.message); }
}
function slugs() {
  try { return fs.readdirSync(DATA_DIR).filter(f => /^[a-z0-9-]+\.json$/.test(f)).map(f => f.slice(0, -5)); } catch { return []; }
}
function summary(slug, s) {
  const t = s.tournament;
  const live = s.entries.filter(e => !e.withdrawn);
  return { slug, name: t.name, dates: t.dates, start: t.start || '', center: t.center, status: t.status, public: !!t.public,
    entries: live.length, unpaid: live.filter(e => !e.paid).length,
    holds: (s.inbox || []).filter(i => i.status === 'hold').length, tb: t.tb ? t.tb.id : null, recap: !!(s.recap && s.recap.published) };
}
function blankTournament(name) {
  return {
    rev: 0, updated: Date.now(),
    tournament: { name, season: '', center: '', dates: '', start: '', status: 'draft', public: false, showRoster: false,
      hdcp: { base: 220, pct: 90, max: 0, mode: 'bowler' }, prizeRatio: 4, aeRatio: 8, allEvents: false,
      award: 'cash', tieRule: 'scusbc', form: '', formSince: '', formMap: {}, events: [], squads: [], notes: '' },
    bowlers: [], entries: [], scores: {}, final: {}, checkin: {}, inbox: [],
  };
}

// What the public may see: names, averages, entries, lanes, scores. No contact
// details, USBC numbers, payments, notes, check-ins or form submissions.
function publicState(s) {
  const t = s.tournament;
  const started = Object.values(s.scores).some(gs => gs.some(x => x != null));   // a blank totals-only entry is not a start
  const show = t.showRoster || started;
  // a withdrawn entry a later round still leans on (its pins carry, or it was someone's opponent) goes out
  // marked withdrawn, so the public page figures the same totals as the desk
  const need = new Set(s.entries.filter(e => !e.withdrawn && e.from).map(e => e.from));
  for (const m of Object.values(s.matches || {})) for (const g of m.games || []) for (const p of g || []) p.forEach(id => id && need.add(id));
  for (const id of need) { const e = s.entries.find(x => x.id === id); if (e && e.from) need.add(e.from); }   // and their own sources (a Set visits additions)
  const entries = show ? s.entries.filter(e => !e.withdrawn || need.has(e.id)).map(e => ({ id: e.id, ev: e.ev, squad: e.squad, withdrawn: e.withdrawn ? true : undefined,
    lane: t.showLanes === false ? '' : e.lane, name: e.name, members: e.members, avg: e.avg, teamAvg: e.teamAvg, teamHc: e.teamHc,
    seed: e.seed, from: e.from, carry: e.carry })) : [];
  const used = new Set(entries.flatMap(e => e.members));
  const keep = ['name', 'season', 'center', 'dates', 'start', 'status', 'hdcp', 'prizeRatio', 'aeRatio', 'allEvents',
    'award', 'tieRule', 'events', 'squads', 'publicNote', 'showRoster'];
  const pt = {};
  for (const k of keep) if (k in t) pt[k] = t[k];
  pt.entryCount = s.entries.filter(e => !e.withdrawn).length;
  return { rev: s.rev, updated: s.updated, tournament: pt,
    bowlers: s.bowlers.filter(b => used.has(b.id)).map(b => ({ id: b.id, name: b.name, avg: b.avg, aeH: !!(b.aeH || b.ae), aeS: !!(b.aeS || b.ae) })),
    entries, scores: show ? s.scores : {}, matches: show ? s.matches || {} : {}, final: s.final, recap: recapPublic(s) };
}
// The recap (write-up + photos) is public only once the board publishes it; preview shows it anyway.
function recapPublic(s, preview) {
  const r = s.recap;
  if (!r || !(r.published || preview)) return null;
  return { title: r.title || '', intro: r.intro || '', cover: r.cover || '', published: !!r.published,
    photos: (r.photos || []).map(p => ({ id: p.id, caption: p.caption || '', w: p.w || 0, h: p.h || 0 })) };
}
const recapOf = s => (s.recap = s.recap || { published: false, title: '', intro: '', cover: '', photos: [] });

// ── bowlers + entries ──────────────────────────────────────────────
const normName = n => String(n || '').toLowerCase().replace(/[^a-z]/g, '');
const realUsbc = u => /^\d{1,5}-\d{1,8}$/.test(String(u || '').trim());
function avgOf(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 300 ? n : undefined;
}

// Find the bowler in this tournament (by id, real USBC #, or same name), or add them.
function upsertBowler(s, m) {
  let b = m.id && s.bowlers.find(x => x.id === m.id);
  const usbc = clean(m.usbc, 20);
  if (!b && realUsbc(usbc)) b = s.bowlers.find(x => x.usbc === usbc);
  if (!b && m.name) b = s.bowlers.find(x => normName(x.name) === normName(m.name) && (!x.usbc || !realUsbc(usbc) || x.usbc === usbc));
  const avg = avgOf(m.avg);
  if (!b) {
    // all-events per division: aeH handicap, aeS scratch (a desk page from before the split sends ae = both)
    b = { id: newId('b'), name: clean(m.name, 60), usbc, avg: avg ?? null, aeH: !!(m.aeH || m.ae), aeS: !!(m.aeS || m.ae) };
    if (m.gender) b.gender = m.gender;
    s.bowlers.push(b);
  } else {
    if (b.avg == null && avg != null) b.avg = avg;
    if (!b.usbc && usbc) b.usbc = usbc;
    if (m.aeH || m.ae) b.aeH = true;
    if (m.aeS || m.ae) b.aeS = true;
  }
  return b;
}

function addEntry(s, body, src, by) {
  const t = s.tournament;
  const ev = t.events.find(e => e.id === body.ev);
  if (!ev) return { error: 'Pick an event.' };
  const ms = Array.isArray(body.members) ? body.members.filter(m => m && (m.id || clean(m.name))) : [];
  if (ms.length !== ev.size) return { error: `${ev.name} needs ${ev.size} bowler${ev.size > 1 ? 's' : ''}.` };
  for (const [i, m] of ms.entries()) {
    const a = avgOf(m.avg);
    if (a === undefined) return { error: `Bowler ${i + 1}: the average must be a whole number from 0 to 300.` };
    if (!m.id && !clean(m.name)) return { error: `Bowler ${i + 1} needs a name.` };
    if (!m.id && a == null && ev.div !== 'scratch' && !body.allowNoAvg) return { error: `Bowler ${i + 1} needs an average (this event is handicap).` };
  }
  const squads = t.squads.filter(q => (q.events || []).includes(ev.id));
  let sq = body.squad;
  if (!sq && squads.length === 1) sq = squads[0].id;
  if (sq && !t.squads.some(q => q.id === sq)) return { error: 'Unknown squad.' };
  const own = {};
  const members = ms.map(m => {
    const b = upsertBowler(s, m), a = avgOf(m.avg);
    if (a != null && b.avg != null && a !== b.avg) own[b.id] = a;   // a different average for this entry only
    return b.id;
  });
  if (new Set(members).size !== members.length) return { error: 'The same bowler is in this entry twice.' };
  const dupe = s.entries.find(x => !x.withdrawn && x.ev === ev.id && x.members.length === members.length && members.every(m => x.members.includes(m)));
  if (dupe && !body.allowDupe) return { error: `That ${ev.name} entry already exists.`, dupe: dupe.id };
  const e = { id: newId('e'), ev: ev.id, squad: sq || '', lane: clean(body.lane, 8), name: clean(body.name, 60), members,
    paid: !!body.paid, method: clean(body.method, 20), src, note: clean(body.note, 300),
    contact: body.contact ? { name: clean(body.contact.name, 60), email: clean(body.contact.email, 100), phone: clean(body.contact.phone, 30) } : undefined,
    created: new Date().toISOString(), by };
  if (body.formAt) e.formAt = body.formAt;
  if (Object.keys(own).length) e.avg = own;
  s.entries.push(e);
  return { entry: e };
}

// ── online entry forms → entries ───────────────────────────────────
// Each mapper turns one submission into planned entries: {key, members, name, squadHint}.
// The tournament's formMap points each key at one of its events. Anything the rules
// can't settle is held for the board (never guessed), like the TournamentBowl sync did.
class Hold extends Error {}
const one = (name, usbc, avg, extra) => ({ name: clean(name, 60), usbc: clean(usbc, 20), avg: clean(avg, 3), ...extra });
const firstAvg = (...vs) => vs.map(v => clean(v, 3)).find(v => /^\d{1,3}$/.test(v)) || '';
function needAvg(ms) { for (const m of ms) if (!/^\d{1,3}$/.test(m.avg)) throw new Hold(`${m.name}: no average on the form`); }
function seniorBracket(age, name) {
  if (!/^\d+$/.test(String(age).trim())) throw new Hold(`${name}: age "${age}" is not a number`);
  const a = +age;
  if (a < 50) throw new Hold(`${name}: age ${a} is under 50`);
  return a >= 65 ? '65+' : '50-64';
}
function mf(v, name) {
  const g = String(v || '').trim().toUpperCase()[0];
  if (g !== 'M' && g !== 'F') throw new Hold(`${name}: M/F is "${v || ''}"`);
  return g;
}
const MAPPERS = {
  'holiday-smash': (v, rules) => {
    const ms = [one(v.youth_name, v.youth_id, firstAvg(v.youth_avg, v.youth_prev_avg)), one(v.adult_name, v.adult_id, firstAvg(v.adult_avg, v.adult_prev_avg))];
    needAvg(ms);
    const team = ms.reduce((a, m) => a + +m.avg, 0);
    const hint = v.squad_10am && !v.squad_1pm ? '10:00 AM' : v.squad_1pm && !v.squad_10am ? '1:00 PM' : '';
    return [{ key: team >= (rules.div_a_min || 350) ? 'doubles_A' : 'doubles_B', members: ms, squadHint: hint,
      squadNote: v.squad_10am && v.squad_1pm ? 'either time' : '' }];
  },
  'senior-championships': (v, rules) => {
    const out = [], people = [];
    for (const n of [1, 2]) {
      if (!v[`bowler${n}_name`]) continue;
      const b = one(v[`bowler${n}_name`], v[`bowler${n}_id`], firstAvg(v[`bowler${n}_avg`], v[`bowler${n}_jan_avg`]));
      b.g = mf(v[`bowler${n}_mf`], b.name); b.bracket = seniorBracket(v[`bowler${n}_age`], b.name);
      b.singles = !!v[`bowler${n}_singles`]; b.doubles = !!v[`bowler${n}_doubles`];
      people.push(b);
    }
    for (const b of people) if (b.singles) out.push({ key: `singles_${b.g}_${b.bracket}`, members: [b] });
    const dbl = people.filter(b => b.doubles);
    if (dbl.length) {
      if (dbl.length !== 2) throw new Hold('doubles is ticked for only one bowler');
      const g = dbl[0].g === dbl[1].g ? dbl[0].g : rules.doubles_mixed_gender;
      if (!g) throw new Hold('mixed men/women doubles pair (division rule not set)');
      const br = new Set(dbl.map(b => b.bracket));
      const bracket = br.size === 1 ? [...br][0] : rules.doubles_mixed_age === 'younger' ? '50-64' : null;
      if (!bracket) throw new Hold('doubles pair spans 50-64 and 65+ (bracket rule not set)');
      out.push({ key: `doubles_${g}_${bracket}`, members: dbl });
    }
    out.forEach(p => { p.squadHint = v.reserved_time || ''; });
    return out;
  },
  'womens-championships': (v, rules) => {
    const out = [];
    if (v.doubles1_name || v.doubles2_name) {
      const pair = [1, 2].map(n => one(v[`doubles${n}_name`], v[`doubles${n}_usbc`], v[`doubles${n}_avg`]));
      needAvg(pair);
      const tot = pair.reduce((a, m) => a + +m.avg, 0);
      out.push({ key: tot >= (rules.doubles_div_a_min || 360) ? 'hdcp_doubles_A' : 'hdcp_doubles_B', members: pair });
    }
    for (const n of [1, 2]) {
      if (!v[`singles${n}_name`]) continue;
      const b = one(v[`singles${n}_name`], v[`singles${n}_usbc`], v[`singles${n}_avg`]);
      needAvg([b]);
      out.push({ key: +b.avg >= (rules.singles_div_a_min || 180) ? 'hdcp_singles_A' : 'hdcp_singles_B', members: [b] });
    }
    return out;
  },
  'bvl-veterans-doubles': v => [{ key: 'doubles', name: v.team_name, members: [1, 2].map(n => one(v[`bowler${n}_name`], '', v[`bowler${n}_avg`])) }],
  'queens-tournament': v => [{ key: 'singles', members: [one(v.contact_name, v.usbc_number, '')] }],
  'kings-tournament': v => [{ key: 'singles', members: [one(v.contact_name, v.usbc_number, v.average)] }],
  'youth-championships': (v, rules) => {
    const b = one(v.bowler1_name, v.bowler1_id, firstAvg(v.bowler1_avg, v.bowler1_cur_avg));
    const div = /^\d+$/.test(b.avg) ? (+b.avg >= (rules.div_a_min || 160) ? 'A' : 'B') : '';
    const out = [];
    if (v.bowler1_hdcp) { needAvg([b]); out.push({ key: `hdcp_${div}`, members: [b], squadHint: v.reserved_time || '' }); }
    if (v.bowler1_scratch) out.push({ key: 'scratch', members: [b], squadHint: v.reserved_time || '' });
    return out;
  },
  'open-championship': (v, rules = {}) => {
    const out = [];
    // handicap entries go in Div A or B by combined average (rules: team 720, doubles 360, singles 180)
    const div = (ms, min) => { needAvg(ms); return ms.reduce((a, m) => a + +m.avg, 0) >= min ? 'A' : 'B'; };
    const team = [1, 2, 3, 4].filter(n => v[`team${n}_name`]).map(n => one(v[`team${n}_name`], v[`team${n}_usbc`], firstAvg(v[`team${n}_avg`], v[`team${n}_jan_avg`]),
      { aeH: !!v[`team${n}_hdcp_ae`], aeS: !!v[`team${n}_scratch_ae`] }));
    if (team.length) {
      if (v.team_handicap) out.push({ key: `team_hdcp_${div(team, rules.team_div_a_min || 720)}`, name: v.team_name, members: team });
      if (v.team_scratch) out.push({ key: 'team_scratch', name: v.team_name, members: team });
    }
    const ds = n => one(v[`ds${n}_name`], v[`ds${n}_usbc`], firstAvg(v[`ds${n}_avg`], v[`ds${n}_jan_avg`]));
    for (const [a, b] of [[1, 2], [3, 4]]) {
      if (!v[`ds${a}_name`] && !v[`ds${b}_name`]) continue;
      for (const [k, key] of [['hdcp_dbls', 'doubles_hdcp'], ['scratch_dbls', 'doubles_scratch']]) {
        if (v[`ds${a}_${k}`] || v[`ds${b}_${k}`]) {
          if (!v[`ds${a}_name`] || !v[`ds${b}_name`]) throw new Hold(`doubles ticked for D/S bowler ${v[`ds${a}_name`] ? a : b} with no partner`);
          const ms = [ds(a), ds(b)];
          out.push({ key: key === 'doubles_hdcp' ? `${key}_${div(ms, rules.doubles_div_a_min || 360)}` : key, members: ms });
        }
      }
    }
    for (const n of [1, 2, 3, 4]) {
      if (!v[`ds${n}_name`]) continue;
      if (v[`ds${n}_hdcp_sgls`]) out.push({ key: `singles_hdcp_${div([ds(n)], rules.singles_div_a_min || 180)}`, members: [ds(n)] });
      if (v[`ds${n}_scratch_sgls`]) out.push({ key: 'singles_scratch', members: [ds(n)] });
    }
    return out;
  },
};

// What each form's entries can be, for the Setup tab's "goes in event" table
const FORM_KEYS = {
  'holiday-smash': ['doubles_A:Doubles, team average 350 and up (Div A)', 'doubles_B:Doubles, team average 349 and under (Div B)'],
  'senior-championships': ['singles_M_50-64:Men\'s singles 50-64', 'singles_M_65+:Men\'s singles 65+', 'singles_F_50-64:Women\'s singles 50-64', 'singles_F_65+:Women\'s singles 65+',
    'doubles_M_50-64:Men\'s/mixed doubles 50-64', 'doubles_M_65+:Men\'s/mixed doubles 65+', 'doubles_F_50-64:Women\'s doubles 50-64', 'doubles_F_65+:Women\'s doubles 65+'],
  'womens-championships': ['hdcp_doubles_A:Doubles Div A (360+)', 'hdcp_doubles_B:Doubles Div B', 'hdcp_singles_A:Singles Div A (180+)', 'hdcp_singles_B:Singles Div B'],
  'bvl-veterans-doubles': ['doubles:Doubles'],
  'queens-tournament': ['singles:Singles'],
  'kings-tournament': ['singles:Singles'],
  'youth-championships': ['hdcp_A:Handicap singles Div A (160+)', 'hdcp_B:Handicap singles Div B', 'scratch:Scratch singles'],
  'open-championship': ['team_hdcp_A:Team, handicap Div A (720+)', 'team_hdcp_B:Team, handicap Div B', 'team_scratch:Team, scratch',
    'doubles_hdcp_A:Doubles, handicap Div A (360+)', 'doubles_hdcp_B:Doubles, handicap Div B', 'doubles_scratch:Doubles, scratch',
    'singles_hdcp_A:Singles, handicap Div A (180+)', 'singles_hdcp_B:Singles, handicap Div B', 'singles_scratch:Singles, scratch'],
};
// Posted season averages (averages/<season>.json, the newest file; one row per bowler per league).
// The desk checks entry averages against them by USBC #: `best` is the highest average with 21+ games
// (the usual tournament rule, e.g. Holiday Smash: highest 2025-26 league average, 21+ games for adults).
let postedCache = null;
function postedAverages() {
  const dir = path.join(__dirname, 'averages');
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}\.json$/.test(f)).sort(); } catch {}
  const f = files.pop();
  if (!f) return { season: '', rows: {} };
  const full = path.join(dir, f);
  let mt = 0; try { mt = fs.statSync(full).mtimeMs; } catch {}
  if (postedCache && postedCache.file === full && postedCache.mt === mt) return postedCache.data;
  const rows = {};
  try {
    for (const r of JSON.parse(fs.readFileSync(full, 'utf-8'))) {
      const id = String(r.id || '').replace(/\s+/g, '');
      if (!id || !Number.isFinite(r.a)) continue;
      const row = rows[id] || (rows[id] = { n: String(r.n || ''), leagues: [] });
      // S = Sport league on the yearbook (182S): a Sport average isn't compared with a standard one
      row.leagues.push({ a: r.a, g: r.g || 0, l: String(r.l || ''), ...(/S/.test(String(r.t || '')) ? { s: true } : {}) });
    }
    for (const row of Object.values(rows)) {
      row.leagues.sort((x, y) => y.a - x.a || y.g - x.g);
      row.best = row.leagues.find(x => x.g >= 21 && !x.s) || null;    // highest standard-league average
      row.sport = row.leagues.find(x => x.g >= 21 && x.s) || null;    // highest Sport-league average
    }
  } catch {}
  const data = { season: f.slice(0, -5), rows };
  postedCache = { file: full, mt, data };
  return data;
}
const postedName = n => { const p = String(n).split(',').map(x => x.trim()).filter(Boolean); return p.length < 2 ? String(n) : [p[1], p[0], ...p.slice(2)].join(' '); };

function formList() {
  const out = {};
  let files = [];
  try { files = fs.readdirSync(path.join(__dirname, 'entry-forms')).filter(f => f.endsWith('.json')); } catch {}
  for (const f of files) {
    const slug = f.slice(0, -5);
    let name = slug, pay = null;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'entry-forms', f), 'utf-8'));
      name = j.tournament || slug;
      if (j.payment) pay = { venmo: j.payment.venmo || '', paypal: j.payment.paypal || '' };   // desk payment QR codes
    } catch {}
    out[slug] = { name, pay, keys: (FORM_KEYS[slug] || []).map(k => ({ key: k.split(':')[0], label: k.slice(k.indexOf(':') + 1) })) };
  }
  return out;
}

function pickSquad(t, evId, hint) {
  const squads = t.squads.filter(q => (q.events || []).includes(evId));
  if (squads.length === 1) return squads[0].id;
  const m = String(hint || '').toLowerCase().replace(/\./g, '').match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
  if (!m) throw new Hold(`${squads.length} squads and no time on the form to pick one`);
  const re = new RegExp(`\\b${+m[1]}:${m[2] || '00'}\\s*${m[3] || ''}`, 'i');
  const hits = squads.filter(q => re.test(q.label));
  if (hits.length !== 1) throw new Hold(`time "${hint}" matches ${hits.length} of ${squads.length} squads`);
  return hits[0].id;
}

// A submission whose email failed was answered "could not be sent, please try again", so it is not
// an entry: the entrant's retry (or a paper form) is the one that counts.
function readSubmissions(form) {
  try {
    return fs.readFileSync(path.join(ENTRY_DIR, form + '.jsonl'), 'utf-8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(x => x && x.at && x.values && x.emailed !== false);
  } catch { return []; }
}

// Bring in any new online-form submissions. Returns true when the tournament changed.
function intake(slug, s, onlyAt) {
  const t = s.tournament;
  if (!t.form || !MAPPERS[t.form] || t.status === 'final') return false;
  s.inbox = s.inbox || [];
  let changed = false;
  for (const sub of readSubmissions(t.form)) {
    if (t.formSince && sub.at < t.formSince) continue;
    const seen = s.inbox.find(i => i.at === sub.at);
    if (seen && !(onlyAt === sub.at && seen.status === 'hold')) continue;
    const v = sub.values;
    const item = { at: sub.at, status: 'added', reason: '', entries: [], who: clean(v.contact_name, 60) || clean(v.team_name, 60),
      contact: { name: clean(v.contact_name, 60), email: clean(v.contact_email, 100), phone: clean(v.contact_phone, 30) }, values: v };
    try {
      const plans = MAPPERS[t.form](v, t.formRules || {});
      if (!plans.length) throw new Hold('the entry has no events ticked');
      const ready = plans.map(p => {
        const ev = t.formMap && t.formMap[p.key];
        if (!ev || !t.events.some(e => e.id === ev)) throw new Hold(`no event set up for "${p.key}" (Setup → online form)`);
        const evDef = t.events.find(e => e.id === ev);
        if (evDef.div !== 'scratch') needAvg(p.members);
        return { ...p, ev, squad: pickSquad(t, ev, p.squadHint) };
      });
      // Already typed in by hand (same bowlers in the same event)? Then don't add it twice.
      const dupes = ready.filter(p => s.entries.some(e => !e.withdrawn && e.ev === p.ev &&
        p.members.every(m => e.members.some(id => normName((s.bowlers.find(b => b.id === id) || {}).name) === normName(m.name)))));
      if (dupes.length === ready.length) { item.status = 'dupe'; item.reason = 'already entered by hand'; }
      else if (dupes.length) throw new Hold('some of its events are already entered by hand');
      else if (t.formReviewBefore && sub.at < t.formReviewBefore) throw new Hold('sent before the move from TournamentBowl, and not on TournamentBowl: add it if it belongs');
      else {
        const due = sub.due != null ? ` Online form: $${sub.due} due.` : '';
        for (const p of ready) {
          const r = addEntry(s, { ev: p.ev, squad: p.squad, name: p.name, members: p.members, paid: false, formAt: sub.at,
            note: (p.squadNote ? `Form says ${p.squadNote}.` : '') + due, contact: item.contact, allowNoAvg: true }, 'online', 'online form');
          if (r.error) throw new Hold(r.error);
          item.entries.push(r.entry.id);
        }
      }
    } catch (e) {
      if (!(e instanceof Hold)) console.error('tournament intake:', e);
      // roll back any entries this submission added before it hit the hold
      if (item.entries.length) s.entries = s.entries.filter(x => !item.entries.includes(x.id));
      item.status = 'hold'; item.reason = e.message; item.entries = [];
    }
    if (seen) Object.assign(seen, item); else s.inbox.push(item);
    audit(slug, null, { op: 'intake', at_form: sub.at, status: item.status, reason: item.reason, entries: item.entries });
    changed = true;
  }
  return changed;
}

// ── board operations ───────────────────────────────────────────────
const EVENT_FIELDS = ['name', 'size', 'games', 'fee', 'feePer', 'div', 'prizeRatio'];
const T_FIELDS = { name: 80, season: 20, center: 60, dates: 60, start: 10, status: 10, tieRule: 10, award: 10, form: 60, formSince: 30,
  notes: 2000, publicNote: 600 };

// A "maximum score with handicap" rule caps each bowler's own game plus handicap, which a pair or
// team total can't show, so totals only isn't offered under it.
function capRule(s, e) {
  const ev = s.tournament.events.find(x => x.id === e.ev) || {};
  const cfg = ev.hdcp || s.tournament.hdcp || {};
  return ev.div !== 'scratch' && cfg.mode !== 'team' && cfg.maxScore > 0;
}
const CAP_MSG = 'Totals only can\'t be used here: this event has a maximum score with handicap, which needs each bowler\'s own games.';

function score(v, max) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : undefined;
}

// After an average changes: move each entry whose team average no longer fits its division to the
// division it fits (same squad, same bowlers per entry). Scores go with it when the game count matches.
function rediv(s, entries) {
  const moved = [], notes = [];
  for (const e of entries) {
    if (!e || e.withdrawn) continue;
    const to = TM.divEvent(s, e), name = TM.entryName(s, e), ta = TM.teamAvg(s, e);
    if (to === e.ev) continue;
    const from = TM.evOf(s, e.ev), dest = to && TM.evOf(s, to);
    if (!dest) { notes.push(`${name}: team average ${ta} fits no division`); continue; }
    if (s.final && s.final[e.squad]) { notes.push(`${name} belongs in ${dest.name}, but the squad is final`); continue; }
    const keys = Object.keys(s.scores).filter(k => k.startsWith(e.ev + ':' + e.id + ':'));
    if ((dest.games || 3) !== (from.games || 3) && keys.some(k => s.scores[k].some(x => x != null))) { notes.push(`${name} belongs in ${dest.name}; clear its scores to move it`); continue; }
    for (const k of keys) { const v = s.scores[k]; delete s.scores[k]; if ((dest.games || 3) === (from.games || 3)) s.scores[to + k.slice(e.ev.length)] = v; }
    moved.push({ id: e.id, from: e.ev, to, avg: ta });
    notes.push(`${name} moved to ${dest.name} (team average ${ta})`);
    e.ev = to; delete e.divKeep; delete e.divKeepAvg;
  }
  return { moved, note: notes.join('; ') };
}
const withDiv = (r, d) => (r.error ? r : { ...r, log: { ...r.log, ...(d.moved.length ? { moved: d.moved } : {}) }, result: { ...(r.result || {}), ...(d.note ? { note: d.note } : {}) } });

const OPS = {
  'entry.add': (s, b, req) => {
    const r = addEntry(s, b, 'board', who(req));
    return r.error ? r : { log: { after: r.entry }, result: { id: r.entry.id } };
  },
  'entry.update': (s, b) => {
    const e = s.entries.find(x => x.id === b.id);
    if (!e) return { error: 'That entry is gone.' };
    const before = { ...e };
    const set = b.set || {};
    if ('lane' in set) { const l = clean(set.lane, 8); if (l !== e.lane) delete e.order; e.lane = l; }   // a new lane pair starts a new lineup
    if ('paid' in set) { e.paid = !!set.paid; delete e.paidBy; }
    if (set.paidBy && typeof set.paidBy === 'object') {   // per bowler: {bowlerId: true|false}
      if (Object.keys(set.paidBy).some(m => !e.members.includes(m))) return { error: 'That bowler is not in this entry.' };
      const pb = {};
      e.members.forEach(m => { if (e.paid || (e.paidBy && e.paidBy[m])) pb[m] = true; });
      for (const [m, v] of Object.entries(set.paidBy)) { if (v) pb[m] = true; else delete pb[m]; }
      e.paid = e.members.every(m => pb[m]);
      if (e.paid || !Object.keys(pb).length) delete e.paidBy; else e.paidBy = pb;
    }
    if ('method' in set) e.method = clean(set.method, 20);
    if ('note' in set) e.note = clean(set.note, 300);
    if ('name' in set) e.name = clean(set.name, 60);
    if (set.contact && typeof set.contact === 'object') {   // only the parts sent change
      const c = { name: '', email: '', phone: '', ...e.contact };
      for (const [k, max] of [['name', 60], ['email', 100], ['phone', 30]]) if (k in set.contact) c[k] = clean(set.contact[k], max);
      e.contact = c;
    }
    if (set.avg && typeof set.avg === 'object') {   // per-entry average for one bowler: {bowlerId: avg|null}
      e.avg = e.avg || {};
      for (const [m, v] of Object.entries(set.avg)) {
        if (!e.members.includes(m)) return { error: 'That bowler is not in this entry.' };
        const a = avgOf(v);
        if (a === undefined) return { error: 'The average must be a whole number from 0 to 300.' };
        if (a == null) delete e.avg[m]; else e.avg[m] = a;
      }
      if (!Object.keys(e.avg).length) delete e.avg;
    }
    const div = set.avg && typeof set.avg === 'object' && !('ev' in set);
    if ('squad' in set) {
      if (set.squad && !s.tournament.squads.some(q => q.id === set.squad)) return { error: 'Unknown squad.' };
      e.squad = set.squad;
    }
    if ('ev' in set && set.ev !== e.ev) {
      const ev = s.tournament.events.find(x => x.id === set.ev);
      if (!ev || ev.size !== e.members.length) return { error: 'It can only move to an event with the same number of bowlers.' };
      const keys = Object.keys(s.scores).filter(k => k.split(':')[1] === e.id);
      if (keys.some(k => s.scores[k].some(x => x != null))) return { error: 'It has scores; clear them before moving it.' };
      keys.forEach(k => delete s.scores[k]);   // a blank totals-only switch doesn't carry over
      e.ev = set.ev;
      // Put by hand in a division its team average doesn't fit = the board's call: keep it there.
      if (TM.divEvent(s, { ...e, divKeep: undefined }) !== e.ev) { e.divKeep = e.ev; e.divKeepAvg = TM.teamAvg(s, e); } else { delete e.divKeep; delete e.divKeepAvg; }
    }
    const r = { log: { id: e.id, before, after: { ...e } } };
    return div ? withDiv(r, rediv(s, [e])) : r;
  },
  'entry.withdraw': (s, b) => {
    const e = s.entries.find(x => x.id === b.id);
    if (!e) return { error: 'That entry is gone.' };
    e.withdrawn = b.undo ? undefined : new Date().toISOString();
    return { log: { id: e.id, withdrawn: !b.undo } };
  },
  // Swap one bowler in an entry for another (a replacement before bowling).
  'entry.replace': (s, b) => {
    const e = s.entries.find(x => x.id === b.id);
    if (!e || !(b.index >= 0 && b.index < e.members.length)) return { error: 'That entry is gone.' };
    const old = e.members[b.index];
    if (Object.keys(s.scores).some(k => k.endsWith(':' + e.id + ':' + old) && s.scores[k].some(x => x != null))) return { error: 'That bowler already has scores in this entry.' };
    if (avgOf(b.member && b.member.avg) === undefined) return { error: 'The average must be a whole number from 0 to 300.' };
    const nb = upsertBowler(s, b.member || {});
    if (e.members.includes(nb.id)) return { error: 'That bowler is already in this entry.' };
    e.members[b.index] = nb.id;
    if (e.paidBy && e.paidBy[old]) { delete e.paidBy[old]; e.paidBy[nb.id] = true; }   // the sub takes over a paid share
    return withDiv({ log: { id: e.id, out: old, in: nb.id } }, rediv(s, [e]));
  },
  // Move entries entered outside their division's team-average range to the division they fit, scores
  // and all (b.id = one entry, else every entry). Same rules as the move after an average change.
  'entry.rediv': (s, b) => {
    const list = b.id ? s.entries.filter(e => e.id === b.id) : s.entries;
    if (b.id && !list.length) return { error: 'That entry is gone.' };
    const d = rediv(s, list);
    if (!d.moved.length) return { error: d.note || 'Every team is already in its division.' };
    return withDiv({ log: b.id ? { id: b.id } : {} }, d);
  },
  // "Keep as is" on a desk warning, after the board checked it: kind 'div' keeps the entry in its division
  // (no warning, no auto-move); kind 'avg' accepts the bowler's average in this entry as it stands now
  // (the warning comes back only if that average changes). undo takes it back.
  'entry.keep': (s, b) => {
    const e = s.entries.find(x => x.id === b.id);
    if (!e) return { error: 'That entry is gone.' };
    if (b.kind === 'div') {
      if (b.undo) { delete e.divKeep; delete e.divKeepAvg; } else { e.divKeep = e.ev; e.divKeepAvg = TM.teamAvg(s, e); }
      return { log: { id: e.id, kind: 'div', undo: !!b.undo, ev: e.ev, avg: TM.teamAvg(s, e) } };   // undo: the warning (and Move) comes back
    }
    if (b.kind === 'avg') {
      const m = String(b.bowler || '');
      if (!e.members.includes(m)) return { error: 'That bowler isn\'t in this entry.' };
      const a = TM.avgIn(s, e, m);
      if (b.undo) { if (e.avgOk) delete e.avgOk[m]; } else (e.avgOk = e.avgOk || {})[m] = a;
      if (e.avgOk && !Object.keys(e.avgOk).length) delete e.avgOk;
      return { log: { id: e.id, kind: 'avg', undo: !!b.undo, bowler: m, avg: a } };
    }
    return { error: 'Unknown warning.' };
  },
  // Lineup: the bowling order inside an entry (for doubles, first bowler = odd lane, partner = even lane).
  'entry.lineup': (s, b) => {
    const e = s.entries.find(x => x.id === b.id);
    if (!e) return { error: 'That entry is gone.' };
    const m = Array.isArray(b.members) ? b.members.map(String) : [];
    if (m.length !== e.members.length || [...m].sort().join('|') !== [...e.members].sort().join('|')) return { error: 'The lineup changed on another desk. Reload the page.' };
    const before = e.members.slice();
    e.members = m;
    return { log: { id: e.id, before, after: m.slice() } };
  },
  // Team order inside a lane pair (spots A+1, B+2, …): ids in their new order.
  'entry.order': (s, b) => {
    const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
    const list = ids.map(id => s.entries.find(x => x.id === id));
    if (!ids.length || ids.length > 20 || list.some(x => !x) || new Set(ids).size !== ids.length) return { error: 'Those entries changed on another desk. Reload the page.' };
    list.forEach((e, i) => { e.order = i + 1; });
    return { log: { ids } };
  },
  // Recap page: write-up, publish switch, photo captions / order / cover / removal. Uploads go
  // through POST /:slug/photo; a removed photo's file stays on disk (only listed photos are served).
  'recap.set': (s, b) => {
    const r = recapOf(s), set = b.set || {}, before = { published: r.published, title: r.title, intro: r.intro };
    if ('published' in set) r.published = !!set.published;
    if ('title' in set) r.title = clean(set.title, 120);
    if ('intro' in set) r.intro = String(set.intro ?? '').replace(/\r/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, 8000);
    return { log: { before, after: { published: r.published, title: r.title, intro: r.intro } } };
  },
  'recap.photo': (s, b) => {
    const r = recapOf(s), p = r.photos.find(x => x.id === b.id);
    if (!p) return { error: 'That photo is gone. Reload the page.' };
    const before = { caption: p.caption };
    if (b.set && 'caption' in b.set) p.caption = clean(b.set.caption, 300);
    return { log: { id: p.id, before, after: { caption: p.caption } } };
  },
  'recap.photo.move': (s, b) => {
    const r = recapOf(s), i = r.photos.findIndex(x => x.id === b.id);
    if (i < 0) return { error: 'That photo is gone. Reload the page.' };
    const j = Math.max(0, Math.min(r.photos.length - 1, i + (b.by | 0)));
    const [p] = r.photos.splice(i, 1); r.photos.splice(j, 0, p);
    return { log: { id: p.id, from: i + 1, to: j + 1 } };
  },
  'recap.photo.remove': (s, b) => {
    const r = recapOf(s), i = r.photos.findIndex(x => x.id === b.id);
    if (i < 0) return { error: 'That photo is already gone.' };
    const [p] = r.photos.splice(i, 1);
    if (r.cover === p.id) r.cover = '';
    return { log: { id: p.id, caption: p.caption } };
  },
  // Score-sheet photos: uploads go through POST /:slug/sheet; removing one only unlists it.
  'sheet.remove': (s, b) => {
    const i = (s.sheets || []).findIndex(x => x.id === b.id);
    if (i < 0) return { error: 'That score sheet is already gone.' };
    const [p] = s.sheets.splice(i, 1);
    return { log: { id: p.id, squad: p.squad, lanes: p.lanes } };
  },
  'recap.cover': (s, b) => {
    const r = recapOf(s);
    if (b.id && !r.photos.some(x => x.id === b.id)) return { error: 'That photo is gone. Reload the page.' };
    const before = r.cover; r.cover = b.id || '';
    return { log: { before, after: r.cover } };
  },
  'bowler.update': (s, b) => {
    const bw = s.bowlers.find(x => x.id === b.id);
    if (!bw) return { error: 'Unknown bowler.' };
    const before = { ...bw };
    const set = b.set || {};
    if ('name' in set && clean(set.name)) bw.name = clean(set.name, 60);
    if ('usbc' in set) bw.usbc = clean(set.usbc, 20);
    if ('avg' in set) { const a = avgOf(set.avg); if (a === undefined) return { error: 'The average must be a whole number from 0 to 300.' }; bw.avg = a; }
    if ('ae' in set) { bw.aeH = bw.aeS = !!set.ae; delete bw.ae; }
    for (const k of ['aeH', 'aeS']) if (k in set) { if (bw.ae) { bw.aeH = bw.aeS = true; delete bw.ae; } bw[k] = !!set[k]; }
    if ('gender' in set) bw.gender = /^[MF]$/.test(set.gender) ? set.gender : undefined;
    const r = { log: { id: bw.id, before, after: { ...bw } } };
    return 'avg' in set ? withDiv(r, rediv(s, s.entries.filter(e => e.members.includes(bw.id)))) : r;
  },
  // One game. member is a bowler id, or '*' for a pair/team total (houses that only report totals).
  'score': (s, b) => {
    const e = s.entries.find(x => x.id === b.entry);
    if (!e) return { error: 'That entry is gone.' };
    if (s.final[e.squad]) return { error: 'This squad is marked final. Reopen it to change scores.' };
    const ev = s.tournament.events.find(x => x.id === e.ev) || { games: 3 };
    const n = ev.games || 3;
    if (!(Number.isInteger(b.game) && b.game >= 0 && b.game < n)) return { error: 'Unknown game.' };
    const pair = b.member === '*';
    if (!pair && !e.members.includes(b.member)) return { error: 'That bowler is not in this entry.' };
    // only 'score.totals' switches an entry between per-bowler games and totals: a desk still showing
    // the other mode must reload, or its score would be ignored (or flip the entry's mode)
    if (pair !== !!s.scores[`${e.ev}:${e.id}:*`]) return { status: 409, error: `This entry was switched to ${pair ? 'one score per bowler' : 'totals only'} on another desk. Reload the page and type the score again.` };
    if (pair && capRule(s, e)) return { error: CAP_MSG };
    const v = score(b.value, pair ? 300 * e.members.length : 300);
    if (v === undefined) return { error: `Scores are whole numbers from 0 to ${pair ? 300 * e.members.length : 300}.` };
    const k = `${e.ev}:${e.id}:${b.member}`;
    const gs = (s.scores[k] || Array(n).fill(null)).slice();
    const before = gs[b.game];
    gs[b.game] = v;
    // a totals-only entry stays totals only with every box blank; only 'score.totals' switches it back
    if (gs.every(x => x == null) && !pair) delete s.scores[k]; else s.scores[k] = gs;
    return { log: { key: k, game: b.game + 1, before, after: v } };
  },
  // Switch an entry to totals only (houses that report one pair/team total per game) or back to
  // per-bowler games. Switching on makes each game already typed that game's total, leaves games not
  // bowled blank, and removes the per-bowler games (they live on in the totals and the change log) so
  // nothing else (all-events, squad status) keeps counting them. Switching back removes the totals.
  'score.totals': (s, b) => {
    const e = s.entries.find(x => x.id === b.entry);
    if (!e) return { error: 'That entry is gone.' };
    if (s.final[e.squad]) return { error: 'This squad is marked final. Reopen it to change scores.' };
    const n = (s.tournament.events.find(x => x.id === e.ev) || { games: 3 }).games || 3;
    const k = `${e.ev}:${e.id}:*`;
    const before = s.scores[k] || null;
    let members;
    if (b.on) {
      if (before) return { error: 'This entry is already totals only.' };
      if (capRule(s, e)) return { error: CAP_MSG };
      const gs = Array(n).fill(null);
      for (const m of e.members) (s.scores[`${e.ev}:${e.id}:${m}`] || []).forEach((x, i) => { if (x != null && i < n) gs[i] = (gs[i] || 0) + x; });
      // Totals only adds the entry's handicap once per game. With a game only some bowlers have bowled,
      // that would change the standing: refuse instead.
      const was = TM.entryLine(s, e);
      s.scores[k] = gs;
      const now = TM.entryLine(s, e);
      if (['scratch', 'hdcp', 'total', 'done'].some(f => was[f] !== now[f])) {
        delete s.scores[k];
        return { error: `Totals only would change this entry's total (${was.total} → ${now.total}): some games don't have every bowler's score yet. ` +
          'Finish or clear the per-bowler games first.' };
      }
      members = {};
      for (const m of e.members) { const mk = `${e.ev}:${e.id}:${m}`; if (s.scores[mk]) { members[mk] = s.scores[mk]; delete s.scores[mk]; } }
    } else {
      if (!before) return { error: 'This entry is already per bowler.' };
      delete s.scores[k];
    }
    return { log: { key: k, on: !!b.on, before, after: s.scores[k] || null, members } };
  },
  'squad.final': (s, b) => {
    if (!s.tournament.squads.some(q => q.id === b.id)) return { error: 'Unknown squad.' };
    if (b.final) s.final[b.id] = true; else delete s.final[b.id];
    return { log: { squad: b.id, final: !!b.final } };
  },
  'checkin': (s, b) => {
    if (!s.bowlers.some(x => x.id === b.bowler)) return { error: 'Unknown bowler.' };
    s.checkin = s.checkin || {};
    if (b.in) s.checkin[b.bowler] = new Date().toISOString(); else delete s.checkin[b.bowler];
    return { log: { bowler: b.bowler, in: !!b.in } };
  },
  'settings': (s, b) => {
    const t = s.tournament, set = b.set || {};
    const before = JSON.parse(JSON.stringify(t));
    for (const [k, max] of Object.entries(T_FIELDS)) if (k in set) t[k] = clean(set[k], max);
    if (t.status && !['draft', 'open', 'live', 'final'].includes(t.status)) t.status = 'draft';
    for (const k of ['public', 'showRoster', 'allEvents', 'showLanes']) if (k in set) t[k] = !!set[k];
    for (const k of ['prizeRatio', 'aeRatio']) if (k in set) t[k] = Math.max(0, Math.min(50, parseInt(set[k], 10) || 0));
    if (set.hdcp) t.hdcp = hdcpCfg(set.hdcp, t.hdcp);
    if (set.formMap && typeof set.formMap === 'object') t.formMap = Object.fromEntries(Object.entries(set.formMap).map(([k, v]) => [clean(k, 40), clean(v, 40)]).filter(([, v]) => v));
    if (set.formRules && typeof set.formRules === 'object') t.formRules = set.formRules;
    return { log: { before, after: t } };
  },
  'event.save': (s, b) => {
    const t = s.tournament, x = b.event || {};
    let ev = x.id && t.events.find(e => e.id === x.id);
    const name = clean(x.name, 60);
    if (!name) return { error: 'Give the event a name.' };
    const size = parseInt(x.size, 10), games = parseInt(x.games, 10);
    if (!(size >= 1 && size <= 6) || !(games >= 1 && games <= 20)) return { error: 'Bowlers per entry 1–6, games 1–20.' };
    if (ev && ev.size !== size && s.entries.some(e => e.ev === ev.id)) return { error: 'It has entries, so the number of bowlers can\'t change.' };
    const before = ev ? { ...ev } : null;
    if (!ev) { ev = { id: newId('ev') }; t.events.push(ev); }
    Object.assign(ev, { name, size, games, fee: Math.max(0, Number(x.fee) || 0), feePer: x.feePer === 'entry' ? 'entry' : 'bowler',
      div: ['hdcp', 'scratch'].includes(x.div) ? x.div : 'hdcp', prizeRatio: parseInt(x.prizeRatio, 10) || undefined });
    // division by team average (combined entering average), blank = no limit
    for (const k of ['minAvg', 'maxAvg']) { const n = x[k] === '' || x[k] == null ? NaN : Number(x[k]); if (Number.isInteger(n) && n >= 0 && n <= 2000) ev[k] = n; else delete ev[k]; }
    if (ev.minAvg != null && ev.maxAvg != null && ev.minAvg > ev.maxAvg) return { error: 'The lowest team average is above the highest.' };
    // an event's own handicap rules (imported from TB where events differ) stay unless the caller sends new ones or null
    if (x.hdcp) ev.hdcp = hdcpCfg(x.hdcp, ev.hdcp || t.hdcp); else if (x.hdcp === null) delete ev.hdcp;
    const err = roundCfg(s, ev, x);
    if (err) return { error: err };   // nothing is saved when an op refuses
    return { log: { before, after: ev }, result: { id: ev.id } };
  },
  'event.remove': (s, b) => {
    if (s.entries.some(e => e.ev === b.id && !e.withdrawn)) return { error: 'It still has entries.' };
    s.tournament.events = s.tournament.events.filter(e => e.id !== b.id);
    s.tournament.squads.forEach(q => { q.events = (q.events || []).filter(x => x !== b.id); });
    return { log: { removed: b.id } };
  },
  'squad.save': (s, b) => {
    const t = s.tournament, x = b.squad || {};
    const label = clean(x.label, 60);
    if (!label) return { error: 'Give the squad a date and time, e.g. "Sun 12/20 · 10:00 AM".' };
    let q = x.id && t.squads.find(y => y.id === x.id);
    const before = q ? { ...q } : null;
    if (!q) { q = { id: newId('sq') }; t.squads.push(q); }
    q.label = label;
    q.events = (Array.isArray(x.events) ? x.events : []).filter(id => t.events.some(e => e.id === id));
    return { log: { before, after: q }, result: { id: q.id } };
  },
  'squad.remove': (s, b) => {
    if (s.entries.some(e => e.squad === b.id && !e.withdrawn)) return { error: 'It still has entries.' };
    s.tournament.squads = s.tournament.squads.filter(q => q.id !== b.id);
    return { log: { removed: b.id } };
  },
  // A later round (match play, stepladder): the entries picked from the round before, in seed order
  // (b.ids). Entries already in the round for the same bowlers are kept (their id, lane and notes) and
  // re-seeded; ones not picked this time are withdrawn. Refused once the round has scores.
  'round.advance': (s, b, req) => {
    const t = s.tournament, ev = t.events.find(x => x.id === b.ev);
    if (!ev || !ev.from) return { error: 'That event is not a later round (Setup → event → Round before).' };
    const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
    const src = ids.map(id => s.entries.find(e => e.id === id && e.ev === ev.from && !e.withdrawn));
    if (!ids.length || ids.length > 200 || src.some(x => !x) || new Set(ids).size !== ids.length) return { error: 'Those entries changed on another desk. Reload the page.' };
    if (src.some(x => x.members.length !== ev.size)) return { error: `${ev.name} takes ${ev.size} bowler${ev.size > 1 ? 's' : ''} per entry.` };
    if (ev.format === 'ladder' && (ids.length < 2 || ids.length > 12)) return { error: 'A stepladder takes 2 to 12.' };
    // active entries first, so a withdrawn copy of the same bowlers is never picked over a live one
    const cur = s.entries.filter(e => e.ev === ev.id).sort((a, b) => !!a.withdrawn - !!b.withdrawn);
    const sq0 = t.squads.find(q => (q.events || []).includes(ev.id));
    if ((sq0 && s.final[sq0.id]) || cur.some(e => !e.withdrawn && s.final[e.squad])) return { error: 'This round\'s squad is marked final. Reopen it first.' };
    const same = (a, c) => a.members.length === c.members.length && a.members.every(m => c.members.includes(m));
    // With scores in the round only the same entries may advance again, to link and seed them where they
    // have no seed yet (a round imported before rounds existed); anything else would move scores around.
    if (cur.some(e => !e.withdrawn && hasScores(s, e))) {
      const now = cur.filter(e => !e.withdrawn);
      const ok = now.length === src.length && src.every((x, i) => now.some(e => same(e, x) && (e.seed == null || e.seed === i + 1) && (e.from == null || e.from === x.id)));
      if (!ok) return { error: 'This round has scores already. Clear them before changing who advanced.' };
    }
    const sq = t.squads.find(q => (q.events || []).includes(ev.id));
    if (!sq) return { error: `Put ${ev.name} in a squad first (Setup → Squads).` };
    const used = new Set(), seeds = [];
    // a withdrawn entry with scores is never brought back (its old games would count again): a new one is made
    const reusable = c => !used.has(c.id) && !(c.withdrawn && hasScores(s, c));
    const was = new Map(cur.filter(e => !e.withdrawn).map(e => [e.id, { seed: e.seed, from: e.from }]));
    src.forEach((x, i) => {
      let e = cur.find(c => reusable(c) && c.from === x.id) || cur.find(c => reusable(c) && same(c, x));
      if (!e) {
        e = { id: newId('e'), ev: ev.id, squad: sq.id, lane: '', name: x.name || '', members: x.members.slice(), paid: !(ev.fee > 0), method: '', src: 'advance',
          note: '', created: new Date().toISOString(), by: who(req) };
        if (x.avg) e.avg = { ...x.avg };
        s.entries.push(e);
      }
      delete e.withdrawn;
      e.from = x.id; e.seed = i + 1; used.add(e.id);
      seeds.push({ seed: i + 1, id: e.id, from: x.id });
    });
    const out = cur.filter(e => !used.has(e.id) && !e.withdrawn);
    if (out.some(e => hasScores(s, e))) return { error: 'An entry left out has scores in this round. Clear them first.' };
    // a new field, new seeds or a new source entry make the pairings and results by hand stale; the same
    // field keeps them (a first link of an imported round, with no source yet, isn't a change)
    const changed = out.length || [...used].some(id => { const w = was.get(id), e = s.entries.find(x => x.id === id);
      return !w || w.seed !== e.seed || (w.from != null && w.from !== e.from); });
    const m = s.matches && s.matches[ev.id];
    if (changed && m && Object.keys(m.set || {}).length) return { error: 'This round has results set by hand. Clear them before changing who advanced.' };
    out.forEach(e => { e.withdrawn = new Date().toISOString(); });
    if (changed && s.matches) delete s.matches[ev.id];
    if (ev.format === 'ladder') ev.games = Math.max(1, ids.length - 1);
    return { log: { ev: ev.id, seeds, withdrawn: out.map(e => e.id) }, result: { count: ids.length } };
  },
  // Match play pairings: b.games = {gameIndex: [[entryId, entryId|null], …]} (null = a bye). One call can
  // set the whole schedule. Every entry of the round may appear once a game.
  'match.pairs': (s, b) => {
    const ev = s.tournament.events.find(x => x.id === b.ev);
    if (!ev || ev.format !== 'match') return { error: 'That event is not match play.' };
    const n = ev.games || 3, ids = new Set(s.entries.filter(e => e.ev === ev.id && !e.withdrawn).map(e => e.id));
    const set = b.games && typeof b.games === 'object' ? Object.entries(b.games) : [];
    if (!set.length) return { error: 'No pairings sent.' };
    if (s.entries.some(e => e.ev === ev.id && !e.withdrawn && s.final[e.squad])) return { error: 'This squad is marked final. Reopen it to change pairings.' };
    const m = matchesOf(s, ev.id), before = {};
    for (const [k, pairs] of set) {
      const g = Number(k);
      if (!(Number.isInteger(g) && g >= 0 && g < n) || !Array.isArray(pairs) || pairs.length > 100) return { error: 'Unknown game.' };
      const seen = new Set();
      for (const p of pairs) {
        if (!Array.isArray(p) || p.length !== 2 || !p[0] || p[0] === p[1]) return { error: `Game ${g + 1}: each match needs two different entries (or one and a bye).` };
        for (const id of p) if (id != null) { if (!ids.has(id)) return { error: 'An entry in those pairings is not in this round. Reload the page.' }; if (seen.has(id)) return { error: `Game ${g + 1}: an entry is paired twice.` }; seen.add(id); }
      }
    }
    const oppIn = (ps, id) => { const p = (ps || []).find(x => x.includes(id)); return p ? (p[0] === id ? p[1] : p[0]) || '' : undefined; };
    const cleared = [];
    for (const [k, pairs] of set) {
      const g = Number(k), next = pairs.map(p => [String(p[0]), p[1] == null ? null : String(p[1])]);
      before[g] = m.games[g] || null;
      // a result set by hand belongs to its matchup: a new opponent this game clears it
      for (const id of Object.keys(m.set)) if (m.set[id][g] && oppIn(before[g], id) !== oppIn(next, id)) { clearResult(m, id, g); cleared.push({ id, game: g + 1 }); }
      m.games[g] = next;
    }
    for (let g = 0; g < n; g++) if (!m.games[g]) m.games[g] = [];
    return { log: { ev: ev.id, games: Object.fromEntries(set.map(([k]) => [Number(k) + 1, m.games[Number(k)]])), before, ...(cleared.length ? { cleared } : {}) } };
  },
  // A result by hand for one game of match play or a stepladder: 'W' | 'L' | 'T', or null = figure it from
  // the scores again. For a roll-off, or a result kept without its pairing.
  'match.result': (s, b) => {
    const e = s.entries.find(x => x.id === b.entry);
    if (!e) return { error: 'That entry is gone.' };
    const ev = s.tournament.events.find(x => x.id === e.ev) || {};
    if (!['match', 'ladder'].includes(ev.format)) return { error: 'That event is not match play or a stepladder.' };
    if (s.final[e.squad]) return { error: 'This squad is marked final. Reopen it to change results.' };
    if (!(Number.isInteger(b.game) && b.game >= 0 && b.game < (ev.games || 3))) return { error: 'Unknown game.' };
    if (b.value != null && !['W', 'L', 'T'].includes(b.value)) return { error: 'The result is W, L or T.' };
    const m = matchesOf(s, ev.id), g = b.game;
    // the opponent this game: the pairing (match play) or the stepladder game this entry is in
    let opp;
    if (ev.format === 'match') { const o = TM.opponent(s, ev.id, e, g); opp = o ? o.id : ''; }
    else {
      const x = TM.ladder(s, ev.id).games[g];
      if (!x || !x.a || (x.a.id !== e.id && x.b.id !== e.id)) return { error: 'That bowler isn\'t in that stepladder game yet.' };
      opp = x.a.id === e.id ? x.b.id : x.a.id;
    }
    const before = (m.set[e.id] || [])[g] || null;
    clearResult(m, e.id, g);
    if (opp) clearResult(m, opp, g);   // one result per matchup: the entry's own result decides both sides
    if (b.value) { (m.set[e.id] = m.set[e.id] || [])[g] = b.value; (m.vs = m.vs || {}); (m.vs[e.id] = m.vs[e.id] || [])[g] = opp; }
    return { log: { id: e.id, game: g + 1, vs: opp || null, before, after: b.value || null } };
  },
  'inbox.dismiss': (s, b) => {
    const i = (s.inbox || []).find(x => x.at === b.at);
    if (!i) return { error: 'Not found.' };
    i.status = b.undo ? 'hold' : 'dismissed';
    return { log: { at_form: b.at, status: i.status } };
  },
};
function hdcpCfg(x, prev) {
  const p = prev || { base: 220, pct: 90, max: 0, mode: 'bowler' };
  const n = (v, d, lo, hi) => { const k = parseInt(v, 10); return Number.isInteger(k) && k >= lo && k <= hi ? k : d; };
  return { base: n(x.base, p.base, 0, 300), pct: n(x.pct, p.pct, 0, 100), max: n(x.max, p.max, 0, 300), maxScore: n(x.maxScore, p.maxScore || 0, 0, 900), negPct: n(x.negPct, p.negPct || 0, 0, 100),
    min: x.min === '' || x.min == null ? (x.min === '' ? null : (p.min ?? null)) : n(x.min, p.min ?? null, -300, 0), mode: x.mode === 'team' ? 'team' : 'bowler' };
}

const hasScores = (s, e) => Object.keys(s.scores).some(k => k.startsWith(e.ev + ':' + e.id + ':') && s.scores[k].some(x => x != null));
function clearResult(m, id, g) {
  for (const k of ['set', 'vs']) {
    const r = m[k] && m[k][id];
    if (!r) continue;
    r[g] = null;
    while (r.length && r[r.length - 1] == null) r.pop();
    if (!r.length) delete m[k][id];
  }
}
const matchesOf = (s, ev) => { s.matches = s.matches || {}; const m = (s.matches[ev] = s.matches[ev] || { games: [], set: {} }); m.games = m.games || []; m.set = m.set || {}; return m; };
// Rounds on an event (see core.js): format, the round before, how many advance, carried pins, bonus pins.
// Returns an error message, or '' when the settings are fine.
function roundCfg(s, ev, x) {
  const t = s.tournament;
  const f = ['normal', 'match', 'ladder'].includes(x.format) ? x.format : (x.format == null ? ev.format || 'normal' : 'normal');
  if (f === 'normal') delete ev.format; else ev.format = f;
  const from = x.from === undefined ? ev.from : x.from || '';
  if (ev.from && from !== ev.from && s.entries.some(e => e.ev === ev.id && !e.withdrawn)) return 'Entries have advanced to this round already, so the round before can\'t change.';
  if (from) {
    if (from === ev.id || !t.events.some(e => e.id === from)) return 'Pick the round before from this tournament\'s other events.';
    for (let at = from, k = 0; at; k++) { if (at === ev.id || k > 20) return 'Those rounds go in a circle.'; at = (t.events.find(e => e.id === at) || {}).from; }
    ev.from = from;
  } else delete ev.from;
  if (f !== 'normal' && !ev.from) return (f === 'match' ? 'Match play' : 'A stepladder') + ' needs the round before (the one it is cut from).';
  const int = (v, lo, hi) => { const n = v === '' || v == null ? NaN : Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
  for (const [k, lo, hi] of [['take', 1, 200], ['takeRatio', 1, 50], ['bonus', 0, 300], ['bonusTie', 0, 300]]) {
    const v = x[k] === undefined ? ev[k] : int(x[k], lo, hi);
    if (v == null || !ev.from || (f !== 'match' && k.startsWith('bonus'))) delete ev[k]; else ev[k] = v;
  }
  if (ev.take) delete ev.takeRatio;
  const carry = x.carry === undefined ? ev.carry : !!x.carry;
  if (carry && ev.from && f !== 'ladder') ev.carry = true; else delete ev.carry;
  const field = s.entries.filter(e => e.ev === ev.id && !e.withdrawn).length;
  if (f === 'ladder' && field >= 2) ev.games = field - 1;   // one game per match, set by who advanced
  return '';
}

// ── CSV export ─────────────────────────────────────────────────────
function csv(s) {
  const q = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const ev = id => (s.tournament.events.find(e => e.id === id) || {}).name || id;
  const sq = id => (s.tournament.squads.find(e => e.id === id) || {}).label || '';
  const rows = [['Event', 'Squad', 'Lane', 'Team', 'Bowler', 'USBC #', 'Average', 'All-events', 'Paid', 'Method', 'Source', 'Contact', 'Email', 'Phone', 'Note', 'Withdrawn']];
  for (const e of s.entries) for (const m of e.members) {
    const b = s.bowlers.find(x => x.id === m) || {};
    rows.push([ev(e.ev), sq(e.squad), e.lane, e.name, b.name, b.usbc, b.avg, [(b.aeH || b.ae) && 'hdcp', (b.aeS || b.ae) && 'scratch'].filter(Boolean).join(' + '), (e.paid || (e.paidBy && e.paidBy[m])) ? 'yes' : 'no', e.method, e.src,
      e.contact && e.contact.name, e.contact && e.contact.email, e.contact && e.contact.phone, e.note, e.withdrawn ? 'yes' : '']);
  }
  return rows.map(r => r.map(q).join(',')).join('\r\n') + '\r\n';
}

// ── public list page ───────────────────────────────────────────────
function listPage(head) {
  const all = slugs().map(sl => { const s = load(sl); return s && s.tournament.public ? summary(sl, s) : null; }).filter(Boolean);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const upcoming = all.filter(t => t.status !== 'final' && (!t.start || t.start >= today)).sort((a, b) => (a.start || '9').localeCompare(b.start || '9'));
  const done = all.filter(t => !upcoming.includes(t)).sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const row = t => `<tr><td><a href="/t/${esc(t.slug)}"><strong>${esc(t.name)}</strong></a></td><td data-label="Dates">${esc(t.dates)}</td><td data-label="Center">${esc(t.center)}</td>` +
    `<td data-label=""><a class="btn btn-navy" style="padding:0.3rem 0.8rem;font-size:0.82rem;white-space:nowrap" href="/t/${esc(t.slug)}">${t.status === 'final' ? 'Results' : t.status === 'live' ? 'Live scores' : 'Entries &amp; results'}</a>` +
    (t.recap ? ` <a class="btn btn-primary" style="padding:0.3rem 0.8rem;font-size:0.82rem;white-space:nowrap" href="/t/${esc(t.slug)}/recap">Recap &amp; photos</a>` : '') + `</td></tr>`;
  const table = (title, list) => list.length ? `<h2>${title}</h2><div class="divider"></div><div class="table-wrap"><table class="table-stack"><thead><tr><th>Tournament</th><th>Dates</th><th>Center</th><th></th></tr></thead><tbody>${list.map(row).join('')}</tbody></table></div>` : '';
  return head + `<main class="tm-wrap"><section class="section" style="border-top:none;padding-top:0">
  ${table('Upcoming &amp; live', upcoming) || '<h2>Upcoming &amp; live</h2><div class="divider"></div><p>No tournament is open right now. See the <a href="/tournaments.html">tournament schedule</a>.</p>'}
  <div style="height:1.5rem"></div>${table('Results', done)}
  <p class="tm-note" style="margin-top:1rem">Standings are figured live from each game as it is entered. Results are unofficial until the tournament is marked final.</p>
  <p class="tm-note">Tournament board: <a href="/api/t/" rel="nofollow">check entries</a> (sign-in required)</p>
  </section></main>`;
}

function shell(title, canonical, desc) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <title>${esc(title)} | Spokane County USBC</title>
  <meta name="description" content="${esc(desc)}">
  <link rel="canonical" href="${esc(SITE_URL + canonical)}">
  <link rel="stylesheet" href="/style.css">
  <link rel="stylesheet" href="/t/assets/tm.css?v=${ASSET_V}">
</head>
<body>
<nav>
  <div class="nav-inner">
    <a class="nav-brand" href="/">🎳 <span>Spokane County</span> USBC</a>
    <button class="nav-toggle" aria-label="Toggle menu" data-nav-toggle>☰</button>
    <ul class="nav-links">
      <li><a href="/">Home</a></li>
      <li><a href="/tournaments.html">Tournaments</a></li>
      <li><a href="/t/" class="active">Results</a></li>
      <li><a href="/leagues.html">Leagues</a></li>
      <li><a href="/contact.html">Contact</a></li>
    </ul>
  </div>
</nav>
`;
}
const LIVE_BODY = `<main class="tm-wrap" id="tm-app" data-slug="">
  <div class="tm-head">
    <div>
      <div id="tm-live"></div>
      <h1 id="tm-name">Loading…</h1>
      <div class="tm-sub" id="tm-sub"></div>
    </div>
    <div class="tm-updated" id="tm-updated"></div>
  </div>
  <div class="tm-pubnote" id="tm-pubnote" hidden></div>
  <div class="tm-squads" id="tm-squads"></div>
  <div class="tm-controls">
    <div class="tm-tabs" id="tm-events" role="group" aria-label="Event"></div>
    <div class="tm-seg" id="tm-div" role="group" aria-label="Division">
      <button type="button" data-div="hdcp" aria-pressed="true">Handicap</button>
      <button type="button" data-div="scratch" aria-pressed="false">Scratch</button>
    </div>
    <select id="tm-squad-filter" aria-label="Squad"></select>
    <input type="search" id="tm-search" placeholder="Find a bowler or team…" aria-label="Find a bowler or team">
  </div>
  <div class="tm-note" id="tm-note"></div>
  <div class="table-wrap">
    <table class="tm-table">
      <thead id="tm-thead"></thead>
      <tbody id="tm-body"></tbody>
    </table>
  </div>
  <div class="tm-legend"><span>Currently in the money</span><em>Tap a row to see each bowler's games. Standings are unofficial until the tournament is marked final.</em></div>
  <p class="tm-note" style="margin-top:1.5rem"><a href="/t/">← All tournament results</a>
    <span class="tm-board-link">· Tournament board: <a href="/api/t/{SLUG}/" rel="nofollow">check entries</a> (sign-in required)</span></p>
</main>`;
const FOOT = '\n<script src="/site.js"></script>\n</body>\n</html>\n';
// Recap page (/t/<slug>/recap, and the board's preview at /api/t/<slug>/recap): the same template for
// every tournament. recap.js fills it from the tournament data: final standings for each event,
// highlights, the board's write-up and the photo gallery.
function recapPage(slug, s, preview) {
  const t = s.tournament, r = s.recap || {};
  const title = r.title || t.name + ' Recap';
  const desc = `${t.name}${t.dates ? ', ' + t.dates : ''}${t.center ? ' at ' + t.center : ''}: final standings, highlights and photos.`;
  const cover = (r.photos || []).find(p => p.id === r.cover) || (r.photos || [])[0];
  const og = `\n  <meta property="og:type" content="article">\n  <meta property="og:title" content="${esc(title)}">\n  <meta property="og:description" content="${esc(desc)}">` +
    `\n  <meta property="og:url" content="${esc(SITE_URL + '/t/' + slug + '/recap')}">` +
    (cover ? `\n  <meta property="og:image" content="${esc(SITE_URL + '/t/photo/' + slug + '/' + cover.id)}">\n  <meta name="twitter:card" content="summary_large_image">` : '') +
    (preview ? '\n  <meta name="robots" content="noindex, nofollow">' : '') + '\n</head>';
  return shell(title, '/t/' + slug + '/recap', desc).replace('\n</head>', og) +
    `<main class="tm-wrap rp-wrap" id="rp-app" data-slug="${esc(slug)}" data-src="${preview ? './recap-data' : '/t/data/' + esc(slug)}" data-photo="${preview ? './photo/' : '/t/photo/' + esc(slug) + '/'}">
  ${preview ? `<div class="rp-preview">Preview: ${r.published ? 'this recap is published.' : 'only the board can see this. Publish it on the desk\'s Recap tab.'}</div>` : ''}
  <div id="rp-hero"><h1>${esc(title)}</h1></div>
  <div id="rp-intro"></div>
  <div id="rp-highlights"></div>
  <div id="rp-standings"></div>
  <div id="rp-gallery"></div>
  <p class="tm-note rp-foot"><a href="/t/${esc(slug)}">Every game, bowler by bowler →</a> · <a href="/t/">All tournament results</a></p>
</main>
<div class="rp-lightbox" id="rp-lightbox" hidden role="dialog" aria-label="Photo"></div>
<script src="/t/assets/core.js?v=${ASSET_V}"></script>
<script src="/t/assets/recap.js?v=${ASSET_V}"></script>` + FOOT;
}
function sendPhoto(res, slug, id, cache) {
  const f = path.join(PHOTO_DIR, slug, id);
  if (!PHOTO_ID.test(id) || !fs.existsSync(f)) return res.status(404).type('text').send('Not found');
  res.set('Cache-Control', cache).sendFile(f);
}

function mount(app) {
  // ── public ──
  const pub = express.Router();
  pub.get('/assets/:f', (req, res) => {
    const type = ASSETS[req.params.f];
    if (!type || req.params.f === 'board.js' || req.params.f === 'desk.js') return res.status(404).type('text').send('Not found');
    res.set('Cache-Control', 'public, max-age=300').type(type).sendFile(path.join(ASSET_DIR, req.params.f));
  });
  pub.get('/', (req, res) => {
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(301, '/t/');
    res.type('html').send(listPage(shell('Tournament Results', '/t/', 'Live scores and results for Spokane County USBC tournaments.')) + FOOT);
  });
  pub.get('/data/:slug', (req, res) => {
    const s = load(req.params.slug);
    if (!s || !s.tournament.public) return res.status(404).json({ error: 'Not found' });
    res.set('Cache-Control', 'no-store');
    if (String(s.rev) === req.query.since) return res.json({ rev: s.rev });
    res.json(publicState(s));
  });
  pub.get('/photo/:slug/:id', (req, res) => {
    const s = load(req.params.slug), r = s && recapPublic(s);
    if (!s || !s.tournament.public || !r || !r.photos.some(p => p.id === req.params.id)) return res.status(404).type('text').send('Not found');
    sendPhoto(res, req.params.slug, req.params.id, 'public, max-age=3600');
  });
  pub.get('/:slug/recap', (req, res, next) => {
    const s = load(req.params.slug);
    if (!s || !s.tournament.public || !recapPublic(s)) return next();
    res.type('html').send(recapPage(req.params.slug, s, false));
  });
  pub.get('/:slug', (req, res, next) => {
    const s = load(req.params.slug);
    if (!s || !s.tournament.public) return next();
    const t = s.tournament;
    res.type('html').send(shell(t.name, '/t/' + req.params.slug, `${t.name}: ${t.dates || ''} at ${t.center || ''}. Live standings and results.`) +
      LIVE_BODY.replace('data-slug=""', `data-slug="${esc(req.params.slug)}"`).replace('{SLUG}', esc(req.params.slug)) +
      `\n<script src="/t/assets/core.js?v=${ASSET_V}"></script>\n<script src="/t/assets/live.js?v=${ASSET_V}"></script>` + FOOT);
  });
  app.use('/t', pub);

  // ── board desk ──
  const board = express.Router();
  board.use((req, res, next) => {
    if (!allowed(req)) return res.status(404).type('text').send('Not found');
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  board.get('/', (req, res) => {
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(301, req.originalUrl.replace(/(\?|$)/, '/$1'));
    res.type('html').sendFile(path.join(ASSET_DIR, 'desk.html'));
  });
  // the guide's screenshots (made-up demo data) and diagrams
  board.get('/img/:f', (req, res) => {
    const m = /^[a-z0-9-]+\.(png|svg)$/.exec(req.params.f);
    const f = m && path.join(ASSET_DIR, 'img', req.params.f);
    if (!f || !fs.existsSync(f)) return res.status(404).type('text').send('Not found');
    res.type(m[1] === 'svg' ? 'image/svg+xml' : 'image/png').sendFile(f);
  });
  board.get('/assets/:f', (req, res) => {
    const type = ASSETS[req.params.f];
    if (!type) return res.status(404).type('text').send('Not found');
    res.type(type).sendFile(path.join(ASSET_DIR, req.params.f));
  });
  board.get('/list', (req, res) => {
    res.json({ who: who(req), tournaments: slugs().map(sl => { const s = load(sl); return s ? summary(sl, s) : null; }).filter(Boolean)
      .sort((a, b) => (b.start || '').localeCompare(a.start || '')) });
  });
  board.post('/new', (req, res) => {
    const name = clean((req.body || {}).name, 80);
    let slug = clean((req.body || {}).slug, 60).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!name) return res.status(400).json({ error: 'Give the tournament a name.' });
    if (!slug) slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (!SLUG.test(slug)) return res.status(400).json({ error: 'The web address may use a-z, 0-9 and dashes.' });
    if (fs.existsSync(file(slug))) return res.status(409).json({ error: `/t/${slug} is taken. Pick another web address.` });
    const s = blankTournament(name);
    const from = req.body.copyFrom && load(req.body.copyFrom);
    if (from) {   // copy the setup (events, squads, rules, online form) from another tournament, not its entries
      const keep = JSON.parse(JSON.stringify(from.tournament));
      delete keep.tb;
      Object.assign(s.tournament, keep, { name, status: 'draft', public: false, dates: '', start: '', formSince: new Date().toISOString().slice(0, 10) });
      s.tournament.squads = [];
    }
    save(slug, s);
    audit(slug, req, { op: 'create', name, copyFrom: from ? req.body.copyFrom : null });
    res.json({ success: true, slug });
  });
  board.get('/guide', (req, res) => res.type('html').sendFile(path.join(ASSET_DIR, 'guide.html')));
  board.get('/forms', (req, res) => res.json({ forms: formList() }));
  board.get('/posted-avgs', (req, res) => res.json(postedAverages()));
  // Look a bowler up by USBC # or name across every tournament in the system (newest wins)
  board.get('/bowler', (req, res) => {
    const u = clean(req.query.usbc, 20), n = normName(req.query.name);
    if (!u && n.length < 3) return res.json({ hits: [] });
    const hits = [];
    for (const sl of slugs()) {
      const s = load(sl);
      if (!s) continue;
      for (const b of s.bowlers) {
        if ((u && b.usbc === u) || (!u && normName(b.name).includes(n))) hits.push({ name: b.name, usbc: b.usbc, avg: b.avg, tournament: s.tournament.name, start: s.tournament.start || '' });
      }
    }
    hits.sort((a, b) => b.start.localeCompare(a.start));
    const pa = postedAverages(), pr = u ? pa.rows[u.replace(/\s+/g, '')] : null;
    res.json({ hits: hits.slice(0, 12), posted: pr ? { season: pa.season, name: postedName(pr.n), best: pr.best, leagues: pr.leagues } : null });
  });
  board.get('/:slug/', (req, res, next) => {
    if (!load(req.params.slug)) return next();
    res.type('html').sendFile(path.join(ASSET_DIR, 'board.html'));
  });
  board.get('/:slug', (req, res, next) => load(req.params.slug) ? res.redirect(301, req.originalUrl.replace(/(\?|$)/, '/$1')) : next());
  board.get('/:slug/state', (req, res) => {
    const slug = req.params.slug;
    const s = load(slug);
    if (!s) return res.status(404).json({ error: 'Not found' });
    if (intake(slug, s)) save(slug, s);
    if (String(s.rev) === req.query.since) return res.json({ rev: s.rev });
    res.json(s);
  });
  board.get('/:slug/log', (req, res) => {
    if (!SLUG.test(req.params.slug)) return res.status(404).json({ error: 'Not found' });
    let lines = [];
    try { lines = fs.readFileSync(path.join(DATA_DIR, req.params.slug + '.log.jsonl'), 'utf-8').split('\n').filter(Boolean).slice(-400); } catch {}
    res.json({ log: lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse() });
  });
  board.get('/:slug/entries.csv', (req, res) => {
    const s = load(req.params.slug);
    if (!s) return res.status(404).type('text').send('Not found');
    res.set('Content-Disposition', `attachment; filename="${req.params.slug}-entries.csv"`).type('text/csv').send(csv(s));
  });
  board.get('/:slug/recap', (req, res, next) => {
    const s = load(req.params.slug);
    if (!s) return next();
    res.type('html').send(recapPage(req.params.slug, s, true));
  });
  board.get('/:slug/recap-data', (req, res) => {
    const s = load(req.params.slug);
    if (!s) return res.status(404).json({ error: 'Not found' });
    const p = publicState(s);
    p.recap = recapPublic(s, true);
    res.set('Cache-Control', 'no-store').json(p);
  });
  board.get('/:slug/photo/:id', (req, res) => sendPhoto(res, req.params.slug, req.params.id, 'private, max-age=86400'));
  board.post('/:slug/photo', express.raw({ type: Object.keys(PHOTO_TYPES), limit: '15mb' }), (req, res) => {
    const slug = req.params.slug, s = load(slug);
    if (!s) return res.status(404).json({ error: 'Not found' });
    const ext = PHOTO_TYPES[(req.get('content-type') || '').split(';')[0].trim()];
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Send a JPEG, PNG or WebP photo.' });
    const r = recapOf(s);
    if (r.photos.length >= MAX_PHOTOS) return res.status(400).json({ error: 'This recap already has ' + MAX_PHOTOS + ' photos.' });
    const id = require('crypto').randomBytes(8).toString('hex') + '.' + ext;
    const dir = path.join(PHOTO_DIR, slug);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, id), req.body, { mode: 0o600 });
    const dim = v => Math.max(0, Math.min(20000, parseInt(v, 10) || 0));
    const p = { id, caption: clean(req.query.caption, 300), w: dim(req.query.w), h: dim(req.query.h), at: new Date().toISOString(), by: who(req) };
    r.photos.push(p);
    save(slug, s);
    audit(slug, req, { op: 'recap.photo.add', id, bytes: req.body.length });
    res.json({ success: true, state: s, result: { id } });
  });
  // Score-sheet photos (the lane recap sheets as bowled): board-only, never in publicState or the
  // public photo route (that one serves recap.photos ids only). ?squad=<id>&lanes=15-16[&note=]
  board.post('/:slug/sheet', express.raw({ type: Object.keys(PHOTO_TYPES), limit: '15mb' }), (req, res) => {
    const slug = req.params.slug, s = load(slug);
    if (!s) return res.status(404).json({ error: 'Not found' });
    const ext = PHOTO_TYPES[(req.get('content-type') || '').split(';')[0].trim()];
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Send a JPEG, PNG or WebP photo.' });
    if (!s.tournament.squads.some(q => q.id === req.query.squad)) return res.status(400).json({ error: 'Pick the squad this sheet is from.' });
    const m = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(String(req.query.lanes || '').trim());
    const a = m && +m[1], z = m && +(m[2] || m[1]);
    if (!m || z < a || z - a > 3) return res.status(400).json({ error: 'Lanes must look like 15 or 15-16.' });
    s.sheets = s.sheets || [];
    if (s.sheets.length >= MAX_PHOTOS) return res.status(400).json({ error: 'This tournament already has ' + MAX_PHOTOS + ' score sheets.' });
    const id = require('crypto').randomBytes(8).toString('hex') + '.' + ext;
    const dir = path.join(PHOTO_DIR, slug);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, id), req.body, { mode: 0o600 });
    const lanes = Array.from({ length: z - a + 1 }, (_, i) => String(a + i));
    const p = { id, squad: req.query.squad, lanes, note: clean(req.query.note, 100), at: new Date().toISOString(), by: who(req) };
    s.sheets.push(p);
    save(slug, s);
    audit(slug, req, { op: 'sheet.add', id, squad: p.squad, lanes, note: p.note, bytes: req.body.length });
    res.json({ success: true, state: s, result: { id } });
  });
  board.post('/:slug/op', (req, res) => {
    const slug = req.params.slug;
    const s = load(slug);
    if (!s) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {};
    if (b.op === 'inbox.retry') {
      intake(slug, s, b.at);
      save(slug, s);
      return res.json({ success: true, state: s });
    }
    const fn = OPS[b.op];
    if (!fn) return res.status(400).json({ error: 'Unknown change.' });
    const r = fn(s, b, req) || {};
    if (r.error) return res.status(r.status || 400).json({ error: r.error, dupe: r.dupe });
    save(slug, s);
    audit(slug, req, { op: b.op, ...r.log });
    res.json({ success: true, state: s, result: r.result });
  });
  app.use('/api/t', board);

  // Pick up online entries even when nobody has the desk open.
  setInterval(() => {
    for (const sl of slugs()) {
      const s = load(sl);
      try { if (s && intake(sl, s)) save(sl, s); } catch (e) { console.error('tournament intake', sl, e.message); }
    }
  }, 120000).unref();
}

module.exports = { mount, publicState, MAPPERS, intake, OPS, blankTournament };
