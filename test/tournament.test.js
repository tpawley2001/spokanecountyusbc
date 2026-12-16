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
  const before = TM.entryLine(s, s.entries[0]).scratch;
  const r = run(s, 'score.totals', { entry: 'e1', on: true });
  assert.ok(!r.error, r.error);
  assert.deepStrictEqual(s.scores['ev1:e1:*'], [330, 340, null]);
  const line = TM.entryLine(s, s.entries[0]);
  assert.strictEqual(line.scratch, before);
  assert.strictEqual(line.done, 2);
  // back to per bowler: the bowlers' own games show again
  assert.ok(!run(s, 'score.totals', { entry: 'e1', on: false }).error);
  assert.strictEqual(s.scores['ev1:e1:*'], undefined);
  assert.strictEqual(TM.entryLine(s, s.entries[0]).scratch, before);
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
