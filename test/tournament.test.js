// Regression tests for the tournament system. Run: npm test (node --test, no extra packages).
// Made-up data only: the repo is public.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { publicState, OPS, blankTournament } = require('../tournament.js');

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
