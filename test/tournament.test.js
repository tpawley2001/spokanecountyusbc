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
