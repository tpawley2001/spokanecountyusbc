// SCUSBC tournament system: scoring math shared by the public results page and the board desk.
// Grew out of the mockup (mockup/tournament/mock.js). Handicap is never stored with a score:
// every standing is figured here from the raw games, the entering averages and the rules.
(function () {
  'use strict';

  // Per-game handicap for one average. cfg = {base, pct, max}. null when the average is unknown.
  function hdcp(avg, cfg) {
    if (avg == null || avg === '' || !cfg || !cfg.pct) return avg == null || avg === '' ? null : 0;
    if (avg > cfg.base && cfg.negPct > 0) {
      // negative handicap for bowlers over the base (e.g. the 2025 Open: 90%, no floor); fractions dropped
      let n = -Math.floor((avg - cfg.base) * cfg.negPct / 100);
      if (cfg.min != null && cfg.min !== '') n = Math.max(n, cfg.min);
      return n === 0 ? 0 : n;
    }
    let h = Math.max(0, Math.floor((cfg.base - avg) * cfg.pct / 100));
    if (cfg.max > 0) h = Math.min(h, cfg.max);
    return h;
  }

  const PAIR = '*';
  // Handicap for one game, under a "maximum score with handicap" rule (cfg.maxScore, 0 = none)
  function capped(h, game, cfg) { return cfg && cfg.maxScore > 0 && h > 0 ? Math.max(0, Math.min(h, cfg.maxScore - game)) : h; }
  const evOf = (s, id) => s.tournament.events.find(e => e.id === id) || { id, name: id, size: 1, games: 3 };
  const nGames = (s, ev) => evOf(s, ev).games || 3;
  const evHdcp = (s, ev) => evOf(s, ev).hdcp || s.tournament.hdcp || { base: 220, pct: 0, max: 0 };
  const isScratchEvent = (s, ev) => evOf(s, ev).div === 'scratch';

  // An entry may carry its own entering average for a bowler (e.avg[bowlerId]); TournamentBowl
  // kept one per entry, e.g. a re-rate between a 10 AM and a 1 PM Holiday Smash entry.
  function avgIn(s, e, m) { return e && e.avg && e.avg[m] != null ? e.avg[m] : bowler(s, m).avg; }
  // Divisions by team average: an event may set minAvg / maxAvg for the entry's combined entering
  // average (Holiday Smash: Div A 350 and up, Div B 349 and under).
  function teamAvg(s, e) {
    const a = e.members.map(m => avgIn(s, e, m));
    return a.some(x => x == null || x === '') ? null : a.reduce((t, x) => t + Number(x), 0);
  }
  const hasRange = ev => !!ev && (ev.minAvg != null || ev.maxAvg != null);
  const fitsDiv = (ev, a) => (ev.minAvg == null || a >= ev.minAvg) && (ev.maxAvg == null || a <= ev.maxAvg);
  // The event this entry belongs in by its team average: its own when it fits (or has no range, or an
  // average is missing), else the event of its squad with the same bowlers and type whose range fits;
  // null when none does.
  // e.divKeep = the event the board kept it in on purpose ("Keep as is") at team average e.divKeepAvg: it stays
  // there until an average changes; then the range decides again (Tyson 12-20: an average change that moves
  // divisions is applied).
  const divKept = (s, e) => !!e.divKeep && e.divKeep === e.ev && e.divKeepAvg === teamAvg(s, e);
  function divEvent(s, e) {
    const ev = evOf(s, e.ev), a = teamAvg(s, e);
    if (divKept(s, e) || isRound(s, e.ev)) return e.ev;   // later rounds are filled by advancing, never by average
    if (!hasRange(ev) || a == null || fitsDiv(ev, a)) return e.ev;
    const q = squad(s, e.squad), inSq = q.events && q.events.length ? q.events : null;
    const to = s.tournament.events.find(x => x.id !== e.ev && x.size === ev.size && (x.div || 'hdcp') === (ev.div || 'hdcp')
      && hasRange(x) && fitsDiv(x, a) && !isRound(s, x.id) && (!inSq || inSq.includes(x.id)));
    return to ? to.id : null;
  }
  function bowler(s, id) { return s.bowlers.find(b => b.id === id) || { id, name: '?', avg: null }; }
  function squad(s, id) { return s.tournament.squads.find(q => q.id === id) || { id, label: id || 'No squad', events: [] }; }
  function blank(n) { return Array.from({ length: n }, () => null); }
  function games(s, ev, e, m) { return s.scores[ev + ':' + e.id + ':' + m] || blank(nGames(s, ev)); }
  function pairGames(s, e) { return s.scores[e.ev + ':' + e.id + ':' + PAIR] || null; }

  // Handicap per game for a whole entry. Team mode (e.g. Holiday Smash: 100% of 440 minus the
  // team's combined average) figures it once from the combined average; bowler mode adds up
  // each bowler's own handicap (what TournamentBowl did for the 2026 Seniors).
  function entryHc(s, e) {
    if (isScratchEvent(s, e.ev)) return 0;
    const cfg = evHdcp(s, e.ev);
    const avgs = e.members.map(m => avgIn(s, e, m));
    if (avgs.some(a => a == null || a === '')) return e.teamHc != null ? e.teamHc : 0;
    if (cfg.mode === 'team') return hdcp(avgs.reduce((a, x) => a + x, 0), { base: cfg.base * e.members.length, pct: cfg.pct, max: cfg.max });
    return avgs.reduce((a, x) => a + hdcp(x, cfg), 0);
  }
  function memberHc(s, e, b) {
    if (isScratchEvent(s, e.ev)) return 0;
    const cfg = evHdcp(s, e.ev);
    return cfg.mode === 'team' ? null : hdcp(avgIn(s, e, b.id), cfg);
  }

  function entryLine(s, e) {
    const n = nGames(s, e.ev);
    const g = blank(n).map(() => 0);
    let scratch = 0, done = n, any = false;
    const hcGame = entryHc(s, e);
    const members = e.members.map(m => {
      const b0 = bowler(s, m), a = avgIn(s, e, m);
      const b = a === b0.avg ? b0 : Object.assign({}, b0, { avg: a });
      const gs = games(s, e.ev, e, m);
      const h = memberHc(s, e, b);
      let k = 0;
      gs.forEach((x, i) => { if (x != null) { g[i] += x; scratch += x; k++; any = true; } });
      done = Math.min(done, gs.filter(x => x != null).length);
      return { b, gs, h, scratch: gs.reduce((a, x) => a + (x || 0), 0), n: k };
    });
    const pg = pairGames(s, e);
    if (pg) {
      const k = pg.filter(x => x != null).length, sc = pg.reduce((a, x) => a + (x || 0), 0);
      return { e, members, pair: true, games: pg.slice(), scratch: sc, hdcp: hcGame * k, total: sc + hcGame * k, done: k, started: k > 0, hcGame };
    }
    const gameCols = g.map((x, i) => (members.some(m => m.gs[i] != null) ? x : null));
    const played = gameCols.filter(x => x != null).length;
    if (!any) done = 0;
    let hc = hcGame * played;
    const cfg = evHdcp(s, e.ev);
    if (cfg.mode !== 'team' && !isScratchEvent(s, e.ev)) {
      // each bowler's handicap counts for the games they've bowled; with a "max score with
      // handicap" rule (e.g. 300), a game plus handicap never goes over it
      hc = 0;
      members.forEach(m => { m.hc = 0; m.gs.forEach(x => { if (x != null) { const k = capped(m.h || 0, x, cfg); m.hc += k; hc += k; } }); });
    }
    return { e, members, games: gameCols, scratch, hdcp: hc, total: scratch + hc, done, started: any, hcGame };
  }

  // ── Rounds: qualifying → cut → match play → stepladder finals ─────────────────────────────────
  // An event with `from` is a later round. Its entries are advanced from that event's standings (op
  // round.advance): e.from = the entry it came from, e.seed = its place there. ev.take = how many advance
  // (or ev.takeRatio: 1 in N of the round before's entries, e.g. Queens "1 in 4 make the cut").
  // format 'match' = match play: each game is head to head (s.matches[ev].games[g] = [[idA, idB|null], …]);
  // a win earns ev.bonus pins and a tie ev.bonusTie (default half); with ev.carry the round starts from the
  // entry's total in the round before (Kings: qualifying pins carry, 30 bonus pins a win; TournamentBowl's
  // "Match Play Bonus Pins"). format 'ladder' = stepladder finals: game 1 is the lowest seed against the
  // next lowest, the winner meets the next seed up each game, the last game is against seed 1.
  // s.matches[ev].set[entryId][g] = 'W' | 'L' | 'T' entered by hand (a roll-off, or a result kept without
  // the pairing) beats the result figured from the scores.
  const fmt = (s, ev) => evOf(s, ev).format || 'normal';
  const isRound = (s, ev) => fmt(s, ev) !== 'normal' || !!evOf(s, ev).from;
  const mstate = (s, ev) => { const m = (s.matches && s.matches[ev]) || {}; return { games: m.games || [], set: m.set || {}, vs: m.vs || {} }; };
  const nextRounds = (s, ev) => s.tournament.events.filter(x => x.from === ev);
  function takeCount(s, ev) {
    const x = evOf(s, ev);
    if (x.take > 0) return x.take;
    if (x.takeRatio > 0 && x.from) return Math.ceil(s.entries.filter(e => e.ev === x.from && live(e)).length / x.takeRatio);
    return 0;
  }
  // One game for a whole entry, handicap added in a handicap event; null until every bowler has it.
  function gameScore(s, e, i) {
    const hd = !isScratchEvent(s, e.ev), pg = pairGames(s, e);
    if (pg) return pg[i] == null ? null : pg[i] + (hd ? entryHc(s, e) : 0);
    const cfg = evHdcp(s, e.ev);
    let t = 0;
    for (const m of e.members) {
      const x = games(s, e.ev, e, m)[i];
      if (x == null) return null;
      t += x;
      if (hd && cfg.mode !== 'team') t += capped(memberHc(s, e, { id: m }) || 0, x, cfg);
    }
    return hd && cfg.mode === 'team' ? t + entryHc(s, e) : t;
  }
  // A result set by hand counts only against the opponent it was set against (m.vs[id][g]; '' = no opponent):
  // after a pairing change, or an earlier stepladder game that sends someone else up, it no longer applies.
  // Results kept from before m.vs existed (none recorded) always count.
  function setResult(s, ev, id, i, opp) {
    const m = mstate(s, ev), r = m.set && m.set[id] && m.set[id][i];
    if (!r) return null;
    const vs = m.vs[id] ? m.vs[id][i] : null;   // null/undefined: not recorded (an import, or a gap JSON filled)
    return vs == null || vs === (opp || '') ? r : null;
  }
  function opponent(s, ev, e, i) {
    const p = (mstate(s, ev).games[i] || []).find(x => x.includes(e.id));
    if (!p) return undefined;   // not paired this game
    const o = p[0] === e.id ? p[1] : p[0];
    return o ? s.entries.find(x => x.id === o) || null : null;   // null = a bye
  }
  function matchResult(s, ev, e, i) {
    const o = opponent(s, ev, e, i);
    const own = setResult(s, ev, e.id, i, o && o.id);
    if (own) return own;
    if (!o) return null;
    const theirs = setResult(s, ev, o.id, i, e.id);
    if (theirs) return theirs === 'W' ? 'L' : theirs === 'L' ? 'W' : 'T';
    const a = gameScore(s, e, i), b = gameScore(s, o, i);
    if (a == null || b == null) return null;
    return a > b ? 'W' : a < b ? 'L' : 'T';
  }
  // Pins an entry brings into this round: its total in the round before (its own carry and bonus included),
  // or e.carry when the board set it by hand (e.g. a round imported without the round before).
  function carryOf(s, e, depth) {
    if (e.carry != null) return e.carry;
    const ev = evOf(s, e.ev);
    if (!ev.carry || !e.from || depth > 6) return 0;
    const src = s.entries.find(x => x.id === e.from && x.ev === ev.from);
    return src ? roundLine(s, src, depth + 1).grand : 0;
  }
  // entryLine plus the round's extras: carry (pins brought in), res (W/L/T per game), w/l/t, bonus, and
  // grand = carry + this round's pins (with handicap in a handicap event) + bonus.
  function roundLine(s, e, depth) {
    const l = entryLine(s, e), ev = evOf(s, e.ev), hd = !isScratchEvent(s, e.ev);
    l.carry = 0; l.bonus = 0; l.w = l.l = l.t = 0;
    if (fmt(s, e.ev) === 'match' || ev.from) l.carry = carryOf(s, e, depth || 0);
    if (fmt(s, e.ev) === 'match') {
      l.res = blank(nGames(s, e.ev)).map((_, i) => matchResult(s, e.ev, e, i));
      l.res.forEach(r => { if (r === 'W') l.w++; else if (r === 'L') l.l++; else if (r === 'T') l.t++; });
      const win = ev.bonus || 0, tie = ev.bonusTie != null ? ev.bonusTie : win / 2;
      l.bonus = l.w * win + l.t * tie;
    }
    l.grand = l.carry + (hd ? l.total : l.scratch) + l.bonus;
    return l;
  }
  // Stepladder: seeds from e.seed. Returns the games in order ({game, a, b, sa, sb, win, tie}; a = null
  // while the game before is undecided) and lines with places (loser of game i places n - i).
  function ladder(s, ev) {
    const list = s.entries.filter(e => e.ev === ev && live(e)).sort((a, b) => (a.seed || 99) - (b.seed || 99));
    const n = list.length;
    const lines = list.map(e => Object.assign(entryLine(s, e), { seed: e.seed, place: null, tie: false, rolloff: false, onScratch: false, sharedPlace: null }));
    const lineOf = e => lines[list.indexOf(e)];
    const out = [];
    let cur = list[n - 1] || null;
    for (let i = 0; i < n - 1; i++) {
      const a = cur, b = list[n - 2 - i];
      const sa = a ? gameScore(s, a, i) : null, sb = gameScore(s, b, i);
      let win = null;
      if (a) {
        const ra = setResult(s, ev, a.id, i, b.id), rb = setResult(s, ev, b.id, i, a.id);
        if (ra === 'W' || rb === 'L') win = a;
        else if (rb === 'W' || ra === 'L') win = b;
        else if (sa != null && sb != null && sa !== sb) win = sa > sb ? a : b;
      }
      out.push({ game: i, a, b, sa, sb, win, tie: !!a && sa != null && sa === sb && !win });
      if (!win) { cur = null; continue; }   // the games after wait for this one
      lineOf(win === a ? b : a).place = n - i;
      cur = win;
      if (i === n - 2) lineOf(win).place = 1;
    }
    if (n === 1) lines[0].place = 1;
    lines.forEach(l => { l.sharedPlace = l.place; });
    lines.sort((x, y) => (x.place || 99) - (y.place || 99) || (x.seed || 99) - (y.seed || 99));
    return { lines, cash: 0, games: out };
  }
  // Round robin by the circle method, seeds in order (seed 1 stays put, the rest turn one place a game).
  // An odd count gets a bye (null) each game. Past n-1 games the schedule starts over.
  function roundRobin(ids, nGames) {
    const a = ids.slice();
    if (a.length % 2) a.push(null);
    const n = a.length, out = [];
    if (n < 2) return out;
    for (let g = 0; g < nGames; g++) {
      const r = g % (n - 1), rest = a.slice(1);
      const rot = [a[0]].concat(rest.slice(rest.length - r), rest.slice(0, rest.length - r));
      const pairs = [];
      for (let i = 0; i < n / 2; i++) {
        const p = [rot[i], rot[n - 1 - i]];
        if (p[0] || p[1]) pairs.push(p[0] ? p : [p[1], null]);
      }
      out.push(pairs);
    }
    return out;
  }

  // SCUSBC tie rule (on every SCUSBC tournament's rules since 2026-12-02): unless the tournament's
  // rules say another way, a tie on handicap total goes to the higher scratch score; a tie in a
  // scratch standing, or one still tied on scratch, shares the place (the tied entries split the
  // prizes for the places they fill). tieRule: 'scusbc' (default) | 'cochamp' (a tie for 1st =
  // co-champions, e.g. Holiday Smash) | 'rolloff' (ties settled by a roll-off, e.g. Queens) | 'share'
  // (every tie shares the place, no scratch tiebreak: how TournamentBowl placed results before the rule).
  function rank(lines, div, t) {
    const rule = (t && t.tieRule) || 'scusbc';
    const hd = div !== 'scratch';
    const key = l => (l.key != null ? l.key : hd ? l.total : l.scratch);   // l.key: a round's grand total
    lines.sort((a, b) => (b.started - a.started) || (key(b) - key(a)) || (hd ? b.scratch - a.scratch : 0) || (b.done - a.done));
    let shared = 0;
    lines.forEach((l, i) => {
      if (!l.started) { l.sharedPlace = null; return; }
      if (i === 0 || key(l) !== key(lines[i - 1])) shared = i + 1;
      l.sharedPlace = shared;
    });
    const byScratch = l => hd && (rule === 'scusbc' || (rule === 'cochamp' && l.sharedPlace !== 1));
    const tieKey = l => (byScratch(l) ? key(l) + '|' + l.scratch : String(key(l)));
    const same = (a, b) => b && b.started && tieKey(a) === tieKey(b);
    let place = 0;
    lines.forEach((l, i) => {
      l.tie = l.rolloff = l.onScratch = false;
      if (!l.started) { l.place = null; return; }
      if (i === 0 || !same(l, lines[i - 1])) place = i + 1;
      l.place = place;
      l.tie = same(l, lines[i - 1]) || same(l, lines[i + 1]);
      l.rolloff = l.tie && rule === 'rolloff';
      const near = [lines[i - 1], lines[i + 1]].filter(o => o && o.started && key(o) === key(l));
      l.onScratch = byScratch(l) && near.some(o => o.scratch !== l.scratch);
    });
    return lines;
  }

  const live = e => !e.withdrawn;
  function standings(s, ev, div) {
    if (fmt(s, ev) === 'ladder') return ladder(s, ev);
    const round = isRound(s, ev);
    const lines = s.entries.filter(e => e.ev === ev && live(e)).map(e => {
      if (!round) return entryLine(s, e);
      const l = roundLine(s, e, 0);
      l.key = l.grand;
      if (l.carry || l.w + l.l + l.t) l.started = true;   // carried pins (or a result by hand) rank it before its first game
      return l;
    });
    const ratio = evOf(s, ev).prizeRatio || (round ? 0 : s.tournament.prizeRatio);
    const cash = ratio ? Math.ceil(lines.length / ratio) : 0;
    return { lines: rank(lines, isScratchEvent(s, ev) ? 'scratch' : div, s.tournament), cash };
  }

  // All-events is sold per division: aeH = handicap, aeS = scratch (an older bowler record's ae = both).
  const inAE = (b, div) => !!(div === 'scratch' ? b.aeS || b.ae : b.aeH || b.ae);
  // A bowler's all-events games come from one slot per event size (team, doubles, singles), so the
  // optional scratch side events (the same games scored scratch, as in the Open) never count twice.
  // Within a size each game is taken from the handicap entry when it has that game, else from a
  // scratch side entry, so nothing scored is dropped. Handicap pins always use the bowler's
  // handicap from a handicap entry, even for a game that was only keyed on the scratch side.
  function aeSlots(s, b) {
    // later rounds (match play, stepladder) are not all-events games
    const mine = s.entries.filter(e => live(e) && e.members.includes(b.id) && !isRound(s, e.ev));
    const bySize = {};
    mine.forEach(e => { (bySize[e.members.length] = bySize[e.members.length] || []).push(e); });
    return Object.values(bySize).map(list => {
      const order = list.filter(e => !isScratchEvent(s, e.ev)).concat(list.filter(e => isScratchEvent(s, e.ev)));
      const main = order[0], hcFrom = order.find(e => !isScratchEvent(s, e.ev));
      const n = Math.max(...order.map(e => nGames(s, e.ev)));
      const gs = blank(n).map((_, i) => {
        for (const e of order) { const x = games(s, e.ev, e, b.id)[i]; if (x != null) return x; }
        return null;
      });
      // No handicap entry of this size (e.g. scratch singles only): the tournament's own
      // handicap rule applies, never another event's cap.
      const cfg = hcFrom ? evHdcp(s, hcFrom.ev) : (s.tournament.hdcp || { base: 220, pct: 0, max: 0 });
      const mh = hcFrom ? memberHc(s, hcFrom, b) || 0 : (cfg.mode === 'team' ? 0 : hdcp(avgIn(s, main, b.id), cfg) || 0);
      return { e: main, gs, mh, cfg };
    });
  }
  function allEvents(s, div) {
    // only bowlers with a live entry that counts (the public copy also holds withdrawn entries a later round needs)
    const lines = s.bowlers.filter(b => inAE(b, div) && s.entries.some(e => live(e) && e.members.includes(b.id) && !isRound(s, e.ev))).map(b => {
      const per = {};
      let scratch = 0, n = 0, hc = 0, h = null, of = 0;
      aeSlots(s, b).forEach(({ e, gs: all, mh, cfg }) => {
        of += all.length;
        const gs = all.filter(x => x != null);
        per[e.ev] = gs.length ? gs.reduce((a, x) => a + x, 0) : null;
        h = h == null ? mh : h;
        scratch += gs.reduce((a, x) => a + x, 0); n += gs.length; hc += gs.reduce((a, x) => a + capped(mh, x, cfg), 0);
      });
      return { b, per, scratch, hdcp: hc, total: scratch + hc, done: n, of, started: n > 0, h: h || 0 };
    });
    const cash = Math.ceil(lines.length / (s.tournament.aeRatio || 8));
    return { lines: rank(lines, div, s.tournament), cash };
  }

  function squadState(s, id) {
    if (s.final[id]) return 'final';
    const any = s.entries.some(e => e.squad === id && live(e) && ((pairGames(s, e) || []).some(x => x != null) ||
      e.members.some(m => games(s, e.ev, e, m).some(x => x != null))));
    return any ? 'live' : 'upcoming';
  }
  function entryName(s, e) {
    if (e.name && evOf(s, e.ev).size > 2) return e.name;
    const names = e.members.map(m => bowler(s, m).name).join(' & ');
    return e.name && evOf(s, e.ev).size === 2 ? e.name + ' (' + names + ')' : names || e.name || 'Entry';
  }
  function feeFor(s, e) {
    const ev = evOf(s, e.ev);
    return ev.feePer === 'entry' ? (ev.fee || 0) : (ev.fee || 0) * e.members.length;
  }
  // Paid per bowler: e.paid is the whole entry; e.paidBy {bowlerId: true} holds bowlers who paid their
  // share of an entry not yet paid in full. Each bowler's share is the fee split evenly.
  const memberPaid = (e, m) => !!(e.paid || (e.paidBy && e.paidBy[m]));
  const shareFor = (s, e) => feeFor(s, e) / (e.members.length || 1);
  const paidAmount = (s, e) => shareFor(s, e) * e.members.filter(m => memberPaid(e, m)).length;

  // Tiny DOM helper: h('td', {class: 'x'}, 'text', childNode)
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (attrs[k] == null || attrs[k] === false) continue;
      if (k === 'class') el.className = attrs[k];
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), attrs[k]);
      else if (k === 'value') el.value = attrs[k];
      else el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    kids.flat().forEach(c => { if (c != null && c !== false) el.append(c.nodeType ? c : String(c)); });
    return el;
  }

  window.TM = { fmt, isRound, mstate, nextRounds, takeCount, gameScore, opponent, matchResult, carryOf, roundLine, ladder, roundRobin, PAIR, inAE, avgIn, hdcp, evOf, nGames, games, pairGames, entryHc, memberHc, entryLine, rank, standings, allEvents,
    bowler, squad, squadState, entryName, feeFor, memberPaid, shareFor, paidAmount, isScratchEvent, teamAvg, fitsDiv, divEvent, divKept, h };
})();
