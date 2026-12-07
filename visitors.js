// Live visitor counter (admin → Visitors).
//
// Public pages (site.js) POST /hello when they load and once a minute while the tab
// is visible (/hello, not /api/*: Cloudflare Access gates /api/* for the public, and
// ad blockers drop names like /track or /collect). Bots rarely run page scripts, so pings ≈ real people. Everything lives in
// memory only: it resets on a restart and at the 04:00 nightly reboot, and history is
// Cloudflare Web Analytics' job. Visitors are keyed by a hash of IP + browser with a
// random per-process salt; raw IPs are never stored, and there are no cookies.
//
// GET /api/visitors answers with the admin token, or from the box itself (loopback and
// no cf-connecting-ip, i.e. not through the Cloudflare tunnel), e.g.
//   curl -s localhost/api/visitors
const crypto = require('crypto');

const ACTIVE_MS = 150 * 1000;        // seen in the last 2.5 min = "on the site now"
const FORGET_MS = 30 * 60 * 1000;    // drop idle visitors after 30 min
const MAX_VISITORS = 5000;           // memory caps against junk pings
const MAX_PAGES = 400;
const MAX_REFS = 100;
const BOT_UA = /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse|curl|wget|python|java\/|go-http|axios|node-fetch/i;
const SALT = crypto.randomBytes(16);
const STARTED = Date.now();

const visitors = new Map();          // key -> { first, last, page, title, views, device, country, ref }
let today = newDay();

function pacificDate(t = Date.now()) {
  return new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}
function newDay() {
  return { date: pacificDate(), views: 0, visitors: new Set(), phones: 0, pages: new Map(), refs: new Map() };
}
function str(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
function device(ua) {
  if (/iPad|Tablet/i.test(ua)) return 'tablet';
  if (/Mobi|Android|iPhone/i.test(ua)) return 'phone';
  return 'computer';
}
function refHost(ref, req) {
  try {
    const h = new URL(ref).hostname.replace(/^www\./, '');
    return h && h !== (req.hostname || '').replace(/^www\./, '') ? h : '';
  } catch { return ''; }
}
function bump(map, key, max, extra) {
  const cur = map.get(key);
  if (cur) { cur.n++; if (extra) Object.assign(cur, extra); return; }
  if (map.size >= max) return;
  map.set(key, { n: 1, ...extra });
}
function prune(now) {
  for (const [k, v] of visitors) if (now - v.last > FORGET_MS) visitors.delete(k);
}

function mount(app, auth) {
  app.post('/hello', (req, res) => {
    res.status(204).end();
    const ua = str(req.headers['user-agent'], 300);
    if (!ua || BOT_UA.test(ua)) return;
    const body = req.body || {};
    const page = str(body.page, 200);
    if (!page.startsWith('/')) return;
    const title = str(body.title, 120).replace(/\s*[|–—-]\s*Spokane County USBC.*$/i, '').trim();
    const now = Date.now();

    if (pacificDate(now) !== today.date) today = newDay();
    const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '';
    const key = crypto.createHmac('sha256', SALT).update(ip + '|' + ua).digest('base64').slice(0, 16);

    let v = visitors.get(key);
    if (!v) {
      if (visitors.size >= MAX_VISITORS) prune(now);
      if (visitors.size >= MAX_VISITORS) return;
      v = { first: now, views: 0, device: device(ua), country: str(req.headers['cf-ipcountry'], 2), ref: '' };
      visitors.set(key, v);
    }
    v.last = now;
    v.page = page;
    v.title = title;
    if (body.view === true) {
      v.views++;
      today.views++;
      if (!today.visitors.has(key)) {
        today.visitors.add(key);
        if (v.device === 'phone') today.phones++;
      }
      bump(today.pages, page, MAX_PAGES, { title });
      const ref = refHost(str(body.ref, 300), req);
      if (ref) {
        if (!v.ref) v.ref = ref;
        bump(today.refs, ref, MAX_REFS);
      }
    }
  });

  app.get('/api/visitors', (req, res, next) => {
    const ip = req.socket.remoteAddress || '';
    const local = !req.headers['cf-connecting-ip'] && /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ip);
    if (local) return next();
    auth(req, res, next);
  }, (req, res) => {
    const now = Date.now();
    prune(now);
    if (pacificDate(now) !== today.date) today = newDay();
    const active = [...visitors.values()]
      .filter(v => now - v.last < ACTIVE_MS)
      .sort((a, b) => b.last - a.last)
      .map(v => ({ page: v.page, title: v.title, device: v.device, country: v.country, ref: v.ref,
                   onSiteSec: Math.round((now - v.first) / 1000), idleSec: Math.round((now - v.last) / 1000), views: v.views }));
    const top = (map, n) => [...map.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, n);
    res.set('Cache-Control', 'no-store').json({
      now: active.length,
      active,
      today: {
        date: today.date,
        visitors: today.visitors.size,
        phones: today.phones,
        views: today.views,
        topPages: top(today.pages, 10).map(([page, p]) => ({ page, title: p.title, views: p.n })),
        referrers: top(today.refs, 10).map(([host, r]) => ({ host, visits: r.n })),
      },
      countingSince: new Date(STARTED).toISOString(),
    });
  });
}

module.exports = { mount };
