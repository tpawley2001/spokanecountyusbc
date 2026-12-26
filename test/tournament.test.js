// Regression tests for the tournament system. Run: npm test (node --test, no extra packages).
// Made-up data only: the repo is public.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { publicState, OPS, blankTournament, MAPPERS } = require('../tournament.js');

// tournament/core.js is a browser script that sets window.TM
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'tournament', 'core.js'), 'utf-8'), ctx);
const TM = ctx.window.TM;

function demo() {
  const s = blankTournament('Demo Open');
  s.tournament.public = true;
  s.tournament.events = [{ id: 'ev1', name: 'Doubles', size: 2, games: 3, div: 'hdcp' }];
  s.tournament.squads = [{ id: 'sq1', label: 'Sun 10:00 AM', events: ['ev1'] }];
  s.tournament.hdcp = { base: 220, pct: 90, max: 0, mode: 'bowler' };
  s.bowlers = [{ id: 'b1', name: 'Alex Example', avg: 150 }, { id: 'b2', name: 'Sam Sample', avg: 180 },
    { id: 'b3', name: 'Pat Person', avg: 170 }, { id: 'b4', name: 'Lee Lane', avg: 160 }];
  s.entries = [{ id: 'e1', ev: 'ev1', squad: 'sq1', members: ['b1', 'b2'] },
    { id: 'e2', ev: 'ev1', squad: 'sq1', members: ['b3', 'b4'], avg: { b3: 200 } }];   // b3 re-rated for this entry
  return s;
}
const run = (s, op, body) => OPS[op](s, body, { get: () => '' });
const places = st => TM.standings(st, 'ev1', 'hdcp').lines.map(l => [l.e.id, l.place, l.total]);

test('public standings use per-entry averages, same as the desk', () => {
  const s = demo();
  for (const [m, g] of [['b1', 150], ['b2', 180], ['b3', 170], ['b4', 160]]) for (let i = 0; i < 3; i++) run(s, 'score', { entry: m < 'b3' ? 'e1' : 'e2', member: m, game: i, value: g });
  const pub = publicState(JSON.parse(JSON.stringify(s)));
  assert.deepStrictEqual(pub.entries.find(e => e.id === 'e2').avg, { b3: 200 });
  assert.deepStrictEqual(places(pub), places(s));
});

test('totals only keeps every game typed and leaves unbowled games blank', () => {
  const s = demo();
  run(s, 'score', { entry: 'e1', member: 'b1', game: 0, value: 150 });
  run(s, 'score', { entry: 'e1', member: 'b2', game: 0, value: 180 });
  run(s, 'score', { entry: 'e1', member: 'b1', game: 1, value: 140 });
  run(s, 'score', { entry: 'e1', member: 'b2', game: 1, value: 200 });
  const sum = l => [l.scratch, l.hdcp, l.total, l.done];
  const before = sum(TM.entryLine(s, s.entries[0]));
  const r = run(s, 'score.totals', { entry: 'e1', on: true });
  assert.ok(!r.error, r.error);
  assert.deepStrictEqual(s.scores['ev1:e1:*'], [330, 340, null]);
  const line = TM.entryLine(s, s.entries[0]);
  assert.strictEqual(line.pair, true);
  assert.deepStrictEqual(sum(line), before);   // scratch, handicap, total and games done all unchanged
  // the per-bowler games now live only in the totals, so nothing else counts them twice
  assert.strictEqual(s.scores['ev1:e1:b1'], undefined);
  assert.strictEqual(s.scores['ev1:e1:b2'], undefined);
  // back to per bowler: the totals go and the entry starts blank
  assert.ok(!run(s, 'score.totals', { entry: 'e1', on: false }).error);
  assert.strictEqual(s.scores['ev1:e1:*'], undefined);
  assert.strictEqual(TM.entryLine(s, s.entries[0]).started, false);
});

test('clearing every total after a switch leaves no score anywhere', () => {
  const s = demo();
  s.bowlers.forEach(b => { b.ae = true; });
  for (const m of ['b1', 'b2']) run(s, 'score', { entry: 'e1', member: m, game: 0, value: 150 });
  assert.ok(!run(s, 'score.totals', { entry: 'e1', on: true }).error);
  run(s, 'score', { entry: 'e1', member: '*', game: 0, value: null });
  assert.strictEqual(TM.entryLine(s, s.entries[0]).started, false);
  assert.strictEqual(TM.squadState(s, 'sq1'), 'upcoming');
  assert.ok(TM.allEvents(s, 'hdcp').lines.every(l => l.scratch === 0 && !l.started));
  assert.strictEqual(publicState(s).entries.length, 0);
});

test('totals only is not offered under a maximum-score rule, even on a blank entry', () => {
  const s = demo();
  s.tournament.hdcp.maxScore = 300;
  assert.ok(run(s, 'score.totals', { entry: 'e1', on: true }).error);
  assert.strictEqual(s.scores['ev1:e1:*'], undefined);
  // an entry already totals only when the rule was added takes no more totals (it can switch back)
  s.scores['ev1:e2:*'] = [null, null, null];
  assert.ok(run(s, 'score', { entry: 'e2', member: '*', game: 0, value: 600 }).error);
  assert.ok(!run(s, 'score.totals', { entry: 'e2', on: false }).error);
});

// Totals only figures handicap once per game for the whole entry, so a switch that would change
// the standing (a game only some bowlers have bowled, or a capped handicap) is refused.
for (const [name, setup, want] of [
  ['a game only one bowler has bowled', s => { run(s, 'score', { entry: 'e1', member: 'b1', game: 0, value: 150 }); }, [150, 63, 213, 0]],
  ['a handicap held down by the max-score rule', s => {
    s.tournament.hdcp.maxScore = 300;
    run(s, 'score', { entry: 'e1', member: 'b1', game: 0, value: 290 });
    run(s, 'score', { entry: 'e1', member: 'b2', game: 0, value: 180 });
  }, [470, 46, 516, 1]],
]) {
  test('totals only is refused when it would change the standing: ' + name, () => {
    const s = demo();
    setup(s);
    const l0 = TM.entryLine(s, s.entries[0]);
    assert.deepStrictEqual([l0.scratch, l0.hdcp, l0.total, l0.done], want);
    const r = run(s, 'score.totals', { entry: 'e1', on: true });
    assert.ok(r.error, 'switch should be refused');
    assert.strictEqual(s.scores['ev1:e1:*'], undefined);
    const l1 = TM.entryLine(s, s.entries[0]);
    assert.deepStrictEqual([l1.scratch, l1.hdcp, l1.total, l1.done], want);
  });
}

test('a score from a desk showing the other mode is refused, so the desk reloads', () => {
  const s = demo();
  // per bowler: a stale totals-only box can't switch the entry
  let r = run(s, 'score', { entry: 'e1', member: '*', game: 0, value: 330 });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(s.scores['ev1:e1:*'], undefined);
  // totals only: a stale per-bowler box can't save a game the standings ignore
  run(s, 'score.totals', { entry: 'e1', on: true });
  r = run(s, 'score', { entry: 'e1', member: 'b1', game: 0, value: 150 });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(s.scores['ev1:e1:b1'], undefined);
  assert.ok(!run(s, 'score', { entry: 'e1', member: '*', game: 0, value: 330 }).error);
});

test('totals only on an entry with no games records no score', () => {
  const s = demo();
  assert.ok(!run(s, 'score.totals', { entry: 'e2', on: true }).error);
  const line = TM.entryLine(s, s.entries[1]);
  assert.strictEqual(line.pair, true);
  assert.strictEqual(line.started, false);
  assert.strictEqual(publicState(s).entries.length, 0);   // roster stays hidden until a real score
  // clearing the only total keeps the entry totals only
  run(s, 'score', { entry: 'e2', member: '*', game: 0, value: 400 });
  run(s, 'score', { entry: 'e2', member: '*', game: 0, value: null });
  assert.deepStrictEqual(s.scores['ev1:e2:*'], [null, null, null]);
});

// An Open-style tournament: team, doubles and singles (handicap), plus optional scratch doubles and
// singles that are the same games scored scratch.
function openDemo() {
  const s = blankTournament('Demo Open');
  s.tournament.allEvents = true;
  s.tournament.hdcp = { base: 220, pct: 90, max: 0, mode: 'bowler' };
  const ev = (id, size, div) => ({ id, name: id, size, games: 3, div });
  s.tournament.events = [ev('team', 4, 'hdcp'), ev('dbl', 2, 'hdcp'), ev('sgl', 1, 'hdcp'), ev('dbl_s', 2, 'scratch'), ev('sgl_s', 1, 'scratch')];
  s.bowlers = [{ id: 'b1', name: 'Alex Example', avg: 180, aeH: true, aeS: true }, { id: 'b2', name: 'Sam Sample', avg: 200, aeH: true },
    { id: 'b3', name: 'Pat Person', avg: 190, aeS: true }, { id: 'b4', name: 'Lee Lane', avg: 170 }];
  const E = (id, ev, members) => ({ id, ev, squad: '', members });
  s.entries = [E('t1', 'team', ['b1', 'b2', 'b3', 'b4']), E('d1', 'dbl', ['b1', 'b2']), E('s1', 'sgl', ['b1']),
    E('d1s', 'dbl_s', ['b1', 'b2']), E('s1s', 'sgl_s', ['b1'])];
  for (const e of s.entries) for (const m of e.members) s.scores[`${e.ev}:${e.id}:${m}`] = [200, 200, 200];
  return s;
}

test('all-events counts team + doubles + singles once, not the scratch side entries again', () => {
  const s = openDemo();
  for (const div of ['hdcp', 'scratch']) {
    const l = TM.allEvents(s, div).lines.find(x => x.b.id === 'b1');
    assert.strictEqual(l.done, 9);
    assert.strictEqual(l.of, 9);
    assert.strictEqual(l.scratch, 1800);
  }
  // handicap = 90% of (220 - 180) = 36 a game, for the 9 games
  assert.strictEqual(TM.allEvents(s, 'hdcp').lines.find(x => x.b.id === 'b1').total, 1800 + 9 * 36);
});

test('handicap and scratch all-events each list only the bowlers who paid for them', () => {
  const s = openDemo();
  const ids = div => TM.allEvents(s, div).lines.map(l => l.b.id).sort();
  assert.deepStrictEqual(ids('hdcp'), ['b1', 'b2']);
  assert.deepStrictEqual(ids('scratch'), ['b1', 'b3']);
  // the public page gets the same lists
  const pub = publicState(JSON.parse(JSON.stringify(s)));
  assert.deepStrictEqual(TM.allEvents(pub, 'hdcp').lines.map(l => l.b.id).sort(), ['b1', 'b2']);
  assert.deepStrictEqual(TM.allEvents(pub, 'scratch').lines.map(l => l.b.id).sort(), ['b1', 'b3']);
  // an older bowler record with ae = true is in both
  s.bowlers[3].ae = true;
  assert.ok(ids('hdcp').includes('b4') && ids('scratch').includes('b4'));
});

test('the Open entry form maps handicap and scratch all-events separately', () => {
  const plans = MAPPERS['open-championship']({ team_name: 'Demo Team', team_handicap: 'on',
    team1_name: 'Alex Example', team1_avg: '180', team1_hdcp_ae: 'on',
    team2_name: 'Sam Sample', team2_avg: '200', team2_scratch_ae: 'on' });
  const [a, b] = plans[0].members;
  assert.deepStrictEqual([a.aeH, a.aeS, b.aeH, b.aeS], [true, false, false, true]);
});

test('all-events uses the scratch entry when only it has the bowler\'s games', () => {
  const s = openDemo();
  for (const k of Object.keys(s.scores)) if (!k.startsWith('sgl_s:')) delete s.scores[k];   // only scratch singles bowled
  const l = TM.allEvents(s, 'scratch').lines.find(x => x.b.id === 'b1');
  assert.strictEqual(l.scratch, 600);
  assert.strictEqual(l.done, 3);
});

test('the desk can set handicap or scratch all-events on one bowler', () => {
  const s = openDemo();
  assert.ok(!run(s, 'bowler.update', { id: 'b2', set: { aeS: true } }).error);
  assert.ok(!run(s, 'bowler.update', { id: 'b1', set: { aeH: false } }).error);
  const ids = div => TM.allEvents(s, div).lines.map(l => l.b.id).sort();
  assert.deepStrictEqual(ids('hdcp'), ['b2']);
  assert.deepStrictEqual(ids('scratch'), ['b1', 'b2', 'b3']);
  // an older record's ae = both: turning one division off keeps the other
  s.bowlers[3].ae = true;
  run(s, 'bowler.update', { id: 'b4', set: { aeS: false } });
  assert.deepStrictEqual([TM.inAE(s.bowlers[3], 'hdcp'), TM.inAE(s.bowlers[3], 'scratch')], [true, false]);
});

test('all-events keeps handicap pins for games keyed only on the scratch side', () => {
  const s = openDemo();
  for (const k of Object.keys(s.scores)) if (!k.startsWith('sgl_s:')) delete s.scores[k];   // only scratch singles bowled
  const l = TM.allEvents(s, 'hdcp').lines.find(x => x.b.id === 'b1');
  assert.strictEqual(l.scratch, 600);
  assert.strictEqual(l.total, 600 + 3 * 36);   // 90% of (220 - 180) = 36 a game
});

test('all-events takes each game from whichever entry has it scored', () => {
  const s = openDemo();
  s.scores['sgl:s1:b1'] = [200, null, null];   // handicap singles: only game 1 keyed so far
  s.scores['sgl_s:s1s:b1'] = [200, 200, 200];  // scratch singles: all three
  for (const div of ['hdcp', 'scratch']) {
    const l = TM.allEvents(s, div).lines.find(x => x.b.id === 'b1');
    assert.strictEqual(l.done, 9);
    assert.strictEqual(l.scratch, 1800);
  }
});

test('a scratch-only singles entry still earns handicap pins from the tournament rule', () => {
  const s = openDemo();
  s.entries = s.entries.filter(e => e.id === 's1s');                  // only scratch singles entered
  s.tournament.events.find(e => e.id === 'team').hdcp = { base: 220, pct: 90, max: 0, mode: 'bowler', maxScore: 250 };
  s.scores = { 'sgl_s:s1s:b1': [240, 240, 240] };
  const l = TM.allEvents(s, 'hdcp').lines.find(x => x.b.id === 'b1');
  assert.strictEqual(l.total, 720 + 3 * 36);                           // no other event's 250 cap
});

test('a shorter handicap event does not cut games off the scratch side', () => {
  const s = openDemo();
  s.tournament.events.find(e => e.id === 'sgl').games = 2;
  s.scores['sgl:s1:b1'] = [null, null];
  s.scores['sgl_s:s1s:b1'] = [240, 240, 240];
  const l = TM.allEvents(s, 'scratch').lines.find(x => x.b.id === 'b1');
  assert.strictEqual(l.done, 9);
  assert.strictEqual(l.scratch, 1200 + 720);
});

test('recap: hidden until published; photo order, cover and removal', () => {
  const s = demo();
  assert.strictEqual(publicState(s).recap, null);
  run(s, 'recap.set', { set: { title: 'Demo Recap', intro: 'Line one\n\nLine two' } });
  assert.strictEqual(publicState(s).recap, null, 'a written but unpublished recap stays private');
  s.recap.photos.push({ id: 'aaaaaaaaaaaaaaaa.jpg', caption: '' }, { id: 'bbbbbbbbbbbbbbbb.jpg', caption: '' });
  run(s, 'recap.set', { set: { published: true } });
  run(s, 'recap.photo', { id: 'bbbbbbbbbbbbbbbb.jpg', set: { caption: 'Champs' } });
  run(s, 'recap.photo.move', { id: 'bbbbbbbbbbbbbbbb.jpg', by: -1 });
  run(s, 'recap.cover', { id: 'aaaaaaaaaaaaaaaa.jpg' });
  let r = publicState(s).recap;
  assert.deepStrictEqual(r.photos.map(p => [p.id[0], p.caption]), [['b', 'Champs'], ['a', '']]);
  assert.strictEqual(r.cover, 'aaaaaaaaaaaaaaaa.jpg');
  assert.strictEqual(r.intro, 'Line one\n\nLine two');
  run(s, 'recap.photo.remove', { id: 'aaaaaaaaaaaaaaaa.jpg' });
  r = publicState(s).recap;
  assert.strictEqual(r.cover, '', 'removing the cover photo clears the cover');
  assert.strictEqual(r.photos.length, 1);
  assert.ok(run(s, 'recap.photo', { id: 'nope', set: { caption: 'x' } }).error);
  assert.ok(!('at' in r.photos[0]) && !('by' in r.photos[0]), 'who uploaded stays off the public page');
});

test('an average change moves a doubles team to the division its team average fits', () => {
  const s = blankTournament('Div test');
  s.tournament.events = [
    { id: 'A', name: 'Div A', size: 2, games: 3, div: 'hdcp', minAvg: 350 },
    { id: 'B', name: 'Div B', size: 2, games: 3, div: 'hdcp', maxAvg: 349 }];
  s.tournament.squads = [{ id: 'q1', label: 'Sun 10 AM', events: ['A', 'B'] }];
  s.bowlers = [{ id: 'b1', name: 'Pat Example', avg: 180 }, { id: 'b2', name: 'Sam Example', avg: 175 }, { id: 'b3', name: 'Lee Example', avg: 150 }];
  s.entries = [{ id: 'e1', ev: 'A', squad: 'q1', members: ['b1', 'b2'] }, { id: 'e2', ev: 'B', squad: 'q1', members: ['b3', 'b2'] }];
  s.scores['A:e1:b1'] = [190, null, null];
  // 180 + 175 = 355 (A) → 170 + 175 = 345: e1 goes to B with its game; e2 (150 + 165 = 315) stays in B
  let r = OPS['bowler.update'](s, { id: 'b1', set: { avg: 170 } });
  assert.strictEqual(s.entries[0].ev, 'B');
  assert.deepStrictEqual(s.scores['B:e1:b1'], [190, null, null]);
  assert.ok(!s.scores['A:e1:b1']);
  assert.match(r.result.note, /moved to Div B \(team average 345\)/);
  assert.deepStrictEqual(r.log.moved, [{ id: 'e1', from: 'A', to: 'B', avg: 345 }]);
  // a per-entry average moves it back up
  r = OPS['entry.update'](s, { id: 'e1', set: { avg: { b1: 190 } } });
  assert.strictEqual(s.entries[0].ev, 'A');
  // an exact boundary stays: 349 is B
  r = OPS['entry.update'](s, { id: 'e2', set: { avg: { b3: 174 } } });
  assert.strictEqual(s.entries[1].ev, 'B');
  r = OPS['entry.update'](s, { id: 'e2', set: { avg: { b3: 175 } } });
  assert.strictEqual(s.entries[1].ev, 'A');
  // a final squad is left alone, with a note
  s.final = { q1: true };
  r = OPS['entry.update'](s, { id: 'e2', set: { avg: { b3: 100 } } });
  assert.strictEqual(s.entries[1].ev, 'A');
  assert.match(r.result.note, /squad is final/);
  // event.save keeps the range; blank clears it
  OPS['event.save'](s, { event: { id: 'A', name: 'Div A', size: 2, games: 3, div: 'hdcp', minAvg: '360', maxAvg: '' } });
  assert.strictEqual(s.tournament.events[0].minAvg, 360);
  assert.ok(!('maxAvg' in s.tournament.events[0]));
});

// ── later rounds: cut → match play (carry + bonus pins) → stepladder ──
function roundsDemo(n) {
  const s = blankTournament('Demo Masters');
  s.tournament.tieRule = 'rolloff';
  s.tournament.events = [{ id: 'q', name: 'Qualifying', size: 1, games: 2, div: 'scratch' },
    { id: 'mp', name: 'Match Play', size: 1, games: 3, div: 'scratch' }, { id: 'sl', name: 'Stepladder', size: 1, games: 1, div: 'scratch' }];
  s.tournament.squads = [{ id: 'sq1', label: 'Sat', events: ['q'] }, { id: 'sq2', label: 'Sun', events: ['mp'] }, { id: 'sq3', label: 'Sun pm', events: ['sl'] }];
  for (let i = 1; i <= n; i++) {
    s.bowlers.push({ id: 'b' + i, name: 'Bowler ' + i, avg: 200 });
    s.entries.push({ id: 'e' + i, ev: 'q', squad: 'sq1', members: ['b' + i] });
    run(s, 'score', { entry: 'e' + i, member: 'b' + i, game: 0, value: 250 - i * 10 });   // Bowler 1 leads
    run(s, 'score', { entry: 'e' + i, member: 'b' + i, game: 1, value: 200 });
  }
  const ev = (id, x) => { const e = s.tournament.events.find(y => y.id === id); return run(s, 'event.save', { event: { ...e, ...x } }); };
  ev('mp', { format: 'match', from: 'q', takeRatio: 2, carry: true, bonus: 30 });
  ev('sl', { format: 'ladder', from: 'mp', take: 3 });
  return s;
}
const top = (s, ev, k) => TM.standings(s, ev, 'scratch').lines.slice(0, k).map(l => l.e.id);

test('event.save checks rounds: a round needs the round before, no circles', () => {
  const s = roundsDemo(2);
  const q = s.tournament.events.find(e => e.id === 'q');
  assert.match(run(s, 'event.save', { event: { ...q, from: 'sl' } }).error, /circle/);
  assert.match(run(s, 'event.save', { event: { id: 'x', name: 'Lone ladder', size: 1, games: 1, format: 'ladder' } }).error, /round before/);
  assert.strictEqual(TM.takeCount(s, 'mp'), 1);   // 1 in 2 of 2 entries
});

test('match play: cut 1 in 2, carried pins, results from the round-robin pairings, bonus pins and ties', () => {
  const s = roundsDemo(8);
  assert.strictEqual(TM.takeCount(s, 'mp'), 4);
  const ids = top(s, 'q', 4);
  assert.deepStrictEqual(ids, ['e1', 'e2', 'e3', 'e4']);
  run(s, 'round.advance', { ev: 'mp', ids });
  const mp = s.entries.filter(e => e.ev === 'mp');
  assert.deepStrictEqual(mp.map(e => e.seed), [1, 2, 3, 4]);
  const sched = TM.roundRobin(mp.map(e => e.id), 3);
  // everyone meets everyone once in 3 games
  const met = new Set(sched.flat().map(p => p.slice().sort().join('-')));
  assert.strictEqual(met.size, 6);
  assert.ok(!run(s, 'match.pairs', { ev: 'mp', games: Object.fromEntries(sched.map((p, i) => [i, p])) }).error);
  // game 1: seed 1 bowls 200 against seed 4's 210; the other match ties at 190
  const byId = id => mp.find(e => e.id === id);
  sched[0].forEach(([a, b]) => {
    const [x, y] = [byId(a), byId(b)].sort((p, q) => p.seed - q.seed);
    const sc = x.seed === 1 ? [200, 210] : [190, 190];
    run(s, 'score', { entry: x.id, member: x.members[0], game: 0, value: sc[0] });
    run(s, 'score', { entry: y.id, member: y.members[0], game: 0, value: sc[1] });
  });
  const line = seed => TM.standings(s, 'mp', 'scratch').lines.find(l => l.e.seed === seed);
  assert.strictEqual(line(1).carry, 440);
  assert.deepStrictEqual([line(1).w, line(1).l, line(1).bonus, line(1).grand], [0, 1, 0, 440 + 200]);
  assert.deepStrictEqual([line(4).w, line(4).bonus, line(4).grand], [1, 30, 410 + 210 + 30]);
  assert.deepStrictEqual([line(2).t, line(2).bonus], [1, 15]);   // a tie = half a win
  // a result by hand (e.g. a roll-off) beats the scores, and the opponent gets the other side of it
  run(s, 'match.result', { entry: line(1).e.id, game: 0, value: 'W' });
  assert.strictEqual(line(1).bonus, 30);
  assert.strictEqual(line(4).bonus, 0);
  // all-events never counts later rounds
  s.bowlers.forEach(b => { b.aeS = true; });
  s.tournament.allEvents = true;
  const ae = TM.allEvents(s, 'scratch').lines.find(l => l.b.id === 'b1');
  assert.strictEqual(ae.done, 2);
  // once the round has scores, who advanced can't change
  assert.match(run(s, 'round.advance', { ev: 'mp', ids: top(s, 'q', 3) }).error, /scores/);
  // the public page gets the pairings and seeds
  const pub = publicState(JSON.parse(JSON.stringify(s)));
  assert.ok(pub.matches.mp.games[0].length === 2 && pub.entries.find(e => e.ev === 'mp').seed);
});

test('advance keeps entries already in the round, re-seeds them, and withdraws ones left out', () => {
  const s = roundsDemo(8);
  run(s, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e4'] });
  const first = s.entries.filter(e => e.ev === 'mp').map(e => e.id);
  run(s, 'round.advance', { ev: 'mp', ids: ['e2', 'e1', 'e3', 'e5'] });   // e.g. a roll-off at the cut
  const now = s.entries.filter(e => e.ev === 'mp' && !e.withdrawn);
  assert.deepStrictEqual(now.map(e => [e.from, e.seed]).sort(), [['e1', 2], ['e2', 1], ['e3', 3], ['e5', 4]]);
  assert.ok(now.filter(e => first.includes(e.id)).length === 3);
  assert.ok(s.entries.find(e => e.ev === 'mp' && e.from === 'e4').withdrawn);
});

test('stepladder: lowest seeds first, winner moves up, a tie waits for the roll-off', () => {
  const s = roundsDemo(8);
  run(s, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e4'] });
  run(s, 'round.advance', { ev: 'sl', ids: top(s, 'mp', 3) });
  const sl = s.entries.filter(e => e.ev === 'sl').sort((a, b) => a.seed - b.seed);
  assert.strictEqual(s.tournament.events.find(e => e.id === 'sl').games, 2);
  const sc = (e, g, v) => run(s, 'score', { entry: e.id, member: e.members[0], game: g, value: v });
  sc(sl[2], 0, 200); sc(sl[1], 0, 200);   // seed 3 v seed 2: tied
  let L = TM.ladder(s, 'sl');
  assert.ok(L.games[0].tie && !L.games[0].win && L.games[1].a === null);
  run(s, 'match.result', { entry: sl[2].id, game: 0, value: 'W' });   // seed 3 wins the roll-off
  sc(sl[2], 1, 180); sc(sl[0], 1, 220);
  L = TM.ladder(s, 'sl');
  assert.deepStrictEqual(L.lines.map(l => [l.e.seed, l.place]), [[1, 1], [3, 2], [2, 3]]);
  assert.deepStrictEqual(TM.standings(s, 'sl', 'scratch').lines[0].e.id, sl[0].id);
});

test('a result by hand decides both sides of the match and goes when the pairing changes', () => {
  const s = roundsDemo(8);
  run(s, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e4'] });
  const [a, b, c, d] = s.entries.filter(e => e.ev === 'mp').sort((x, y) => x.seed - y.seed);
  run(s, 'match.pairs', { ev: 'mp', games: { 0: [[a.id, b.id], [c.id, d.id]] } });
  run(s, 'match.result', { entry: a.id, game: 0, value: 'W' });
  run(s, 'match.result', { entry: b.id, game: 0, value: 'W' });   // the other side wins instead: not both
  assert.deepStrictEqual([TM.matchResult(s, 'mp', a, 0), TM.matchResult(s, 'mp', b, 0)], ['L', 'W']);
  // same field advanced again: pairings and results stay
  run(s, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e4'] });
  assert.strictEqual(TM.matchResult(s, 'mp', b, 0), 'W');
  // a different field while a result by hand stands: refused
  assert.match(run(s, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e5'] }).error, /by hand/);
  // b now meets c: the result set against a no longer counts
  run(s, 'match.pairs', { ev: 'mp', games: { 0: [[b.id, c.id], [a.id, d.id]] } });
  assert.strictEqual(TM.matchResult(s, 'mp', b, 0), null);
});

test('public page carries the same pins as the desk when a qualifier is withdrawn after the cut', () => {
  const s = roundsDemo(8);
  run(s, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e4'] });
  run(s, 'entry.withdraw', { id: 'e1' });
  const lead = st => TM.standings(st, 'mp', 'scratch').lines.map(l => [l.e.id, l.grand]);
  assert.deepStrictEqual(lead(publicState(JSON.parse(JSON.stringify(s)))), lead(s));
  assert.strictEqual(TM.standings(s, 'q', 'scratch').lines.some(l => l.e.id === 'e1'), false);
});

test('stepladder: a roll-off result stays with its matchup when an earlier game is corrected', () => {
  const s = roundsDemo(8);
  run(s, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e4'] });
  run(s, 'round.advance', { ev: 'sl', ids: ['e1', 'e2', 'e3'].map(f => s.entries.find(e => e.ev === 'mp' && e.from === f).id) });
  const [s1, s2, s3] = s.entries.filter(e => e.ev === 'sl').sort((x, y) => x.seed - y.seed);
  const sc = (e, g, v) => run(s, 'score', { entry: e.id, member: e.members[0], game: g, value: v });
  sc(s3, 0, 210); sc(s2, 0, 200);       // seed 3 moves up
  sc(s3, 1, 190); sc(s1, 1, 190);       // tied final
  run(s, 'match.result', { entry: s1.id, game: 1, value: 'W' });   // seed 1 wins the roll-off
  assert.strictEqual(TM.ladder(s, 'sl').lines[0].e.id, s1.id);
  sc(s3, 0, 190);                        // correction: seed 2 won game 1 after all
  const L = TM.ladder(s, 'sl');
  assert.strictEqual(L.games[1].a.id, s2.id);
  assert.strictEqual(L.games[1].win, null);   // the roll-off was against seed 3, not seed 2
});

test('results by hand without pairings survive saving (JSON) and a later result; no advancing into a final squad', () => {
  let s = roundsDemo(8);
  run(s, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e4'] });
  const a = s.entries.find(e => e.ev === 'mp' && e.seed === 1);
  run(s, 'match.result', { entry: a.id, game: 2, value: 'W' });
  s.matches.mp.set[a.id][0] = 'W';            // an imported result with no recorded opponent
  s = JSON.parse(JSON.stringify(s));
  const a2 = s.entries.find(e => e.id === a.id);
  assert.deepStrictEqual([TM.matchResult(s, 'mp', a2, 0), TM.matchResult(s, 'mp', a2, 2)], ['W', 'W']);
  delete s.matches.mp.games;                   // a results-only record never crashes
  assert.strictEqual(TM.standings(s, 'mp', 'scratch').lines[0].w, 2);
  const s2 = roundsDemo(8);
  run(s2, 'squad.final', { id: 'sq2', final: true });
  assert.match(run(s2, 'round.advance', { ev: 'mp', ids: ['e1', 'e2', 'e3', 'e4'] }).error, /final/);
});

test('entry.update changes only the contact parts it is sent, and contacts stay off the public page', () => {
  const s = roundsDemo(8), e = s.entries[0];
  e.contact = { name: 'Pat Example', email: '', phone: '' };
  const r = run(s, 'entry.update', { id: e.id, set: { contact: { phone: ' 509-555-0100 ' } } });
  assert.ok(!r.error);
  assert.deepStrictEqual(e.contact, { name: 'Pat Example', email: '', phone: '509-555-0100' });
  assert.strictEqual(r.log.before.contact.phone, '');
  run(s, 'entry.update', { id: e.id, set: { note: 'x' } });
  assert.strictEqual(e.contact.phone, '509-555-0100');
  assert.ok(!JSON.stringify(publicState(s)).includes('555-0100'));
});

test('the Open entry form puts handicap entries in Div A or B by combined average', () => {
  const v = { team_name: 'Demo', team_handicap: 'X', team_scratch: 'X' };
  [180, 180, 180, 180].forEach((a, i) => { v[`team${i + 1}_name`] = 'Team Bowler' + i; v[`team${i + 1}_avg`] = String(a); });
  Object.assign(v, { ds1_name: 'Alex Example', ds1_avg: '179', ds1_hdcp_dbls: 'X', ds1_hdcp_sgls: 'X', ds1_scratch_sgls: 'X',
    ds2_name: 'Sam Sample', ds2_avg: '', ds2_jan_avg: '180', ds2_hdcp_dbls: 'X', ds2_hdcp_sgls: 'X' });
  const keys = () => MAPPERS['open-championship'](v).map(p => p.key);
  assert.deepStrictEqual(keys(), ['team_hdcp_A', 'team_scratch', 'doubles_hdcp_B', 'singles_hdcp_B', 'singles_scratch', 'singles_hdcp_A']);
  v.team1_avg = '179'; v.ds1_avg = '180';
  assert.deepStrictEqual(keys(), ['team_hdcp_B', 'team_scratch', 'doubles_hdcp_A', 'singles_hdcp_A', 'singles_scratch', 'singles_hdcp_A']);
  v.ds2_jan_avg = '';
  assert.throws(keys, /no average/);
});
