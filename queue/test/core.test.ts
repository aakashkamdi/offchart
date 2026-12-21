import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { AuxRoomEngine, computeDriftMs, syncAudioElement, withRetry, type Track } from '../shared/aux-core';

// the engine reads Date.now itself, so the tests set the clock
beforeEach(() => { mock.timers.reset(); mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 }); });
const tick = (ms: number) => mock.timers.tick(ms);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.006, `${a} != ${b}`);

let n = 0;
const T = (artist: string, by: string, energy?: number): Track =>
  ({ id: 'id' + n++, title: 't' + n, artist, addedBy: by, addedAt: Date.now(), energy, durationMs: 1000 });
const score = (e: AuxRoomEngine, id: string) => e.getRankedQueue().find((q) => q.track.id === id)!.score;

test('score = 2·net + 0.4·recency − 3·artist + 1·energyFit, target energy 0.7', () => {
  const e = new AuxRoomEngine();
  e.addTrack(T('Playing', 'a')); // starts at once
  const t = T('X', 'a', 0.5);
  e.addTrack(t); // the adder's own up vote: net 1
  near(score(e, t.id), 2 * 1 + 0.4 * 1 + 1 * (1 - 0.2));
  tick(10 * 60_000);
  near(score(e, t.id), 2 + 0.4 * 0.5 + 0.8);
  e.vote(t.id, 'b', 'down'); e.vote(t.id, 'c', 'down');
  near(score(e, t.id), 2 * -1 + 0.4 * 0.5 + 0.8);
  e.vote(t.id, 'c', 'clear');
  near(score(e, t.id), 0 + 0.2 + 0.8);
});

test('a track with no energy gets energyFit 0.5', () => {
  const e = new AuxRoomEngine();
  e.addTrack(T('P', 'a'));
  const t = T('X', 'a');
  e.addTrack(t);
  near(score(e, t.id), 2 + 0.4 + 0.5);
});

test('artist penalty = (lastIndexInLast5Plays + 1) / 5', () => {
  const e = new AuxRoomEngine();
  for (const a of ['A', 'B', 'C']) e.addTrack(T(a, 'u'));
  const x = T('A', 'v', 0.7), y = T('B', 'v', 0.7), z = T('Q', 'v', 0.7);
  // play A, then B, then C: history [A, B] once C is playing
  e.nextTrack(); e.nextTrack();
  for (const t of [x, y, z]) e.addTrack(t);
  near(score(e, z.id) - score(e, x.id), 3 * (1 / 5)); // A is index 0 of [A, B]
  near(score(e, z.id) - score(e, y.id), 3 * (2 / 5)); // B is index 1
});

test('the artist playing now is penalised, and only once', () => {
  const e = new AuxRoomEngine();
  e.addTrack(T('Same', 'a', 0.7)); // playing now, nothing finished yet
  const again = T('Same', 'b', 0.7), other = T('Other', 'b', 0.7);
  e.addTrack(again); e.addTrack(other);
  near(score(e, other.id) - score(e, again.id), 3 * (1 / 5)); // [Same]: index 0
  assert.notEqual(e.nextTrack()!.id, again.id); // it does not follow itself
  // now [Same(finished), Other(playing)]: Same is index 0, not counted again
  const late = T('Same', 'c', 0.7), fresh = T('New', 'c', 0.7);
  e.addTrack(late); e.addTrack(fresh);
  near(score(e, fresh.id) - score(e, late.id), 3 * (1 / 5));
});

test('every 4th pick goes to whoever waited longest', () => {
  const e = new AuxRoomEngine();
  e.addTrack(T('A', 'loud')); // pick 1
  for (let i = 0; i < 3; i++) e.addTrack(T('L' + i, 'loud'));
  tick(1000);
  const quiet = T('Q', 'quiet');
  e.addTrack(quiet);
  e.vote(quiet.id, 'quiet', 'down'); e.vote(quiet.id, 'x', 'down'); // lowest score in the room
  e.nextTrack(); e.nextTrack(); // picks 2 and 3: loud's songs, by score
  assert.equal(e.getSnapshot().nowPlaying!.addedBy, 'loud');
  e.nextTrack(); // pick 4: quiet has never played, so has waited longest
  assert.equal(e.getSnapshot().nowPlaying!.id, quiet.id);
});

test('skip at max(2, ceil(0.5 · listeners)); leaving drops your vote', () => {
  const e = new AuxRoomEngine();
  for (const u of ['a', 'b', 'c', 'd', 'e']) e.join(u);
  e.addTrack(T('A', 'a')); e.addTrack(T('B', 'b'));
  assert.deepEqual(e.voteSkip('a'), { skipped: false, count: 1, needed: 3 });
  assert.deepEqual(e.voteSkip('a'), { skipped: false, count: 1, needed: 3 }); // once per person
  e.voteSkip('b');
  e.leave('b');
  assert.equal(e.getSnapshot().skipCount, 1);
  // 4 listeners left: 2 needed. The skip passes; count reads 0 because nextTrack()
  // clears the votes before voteSkip reports them
  assert.deepEqual(e.voteSkip('c'), { skipped: true, count: 0, needed: 2 });
  assert.equal(e.getSnapshot().skipCount, 0);
  const solo = new AuxRoomEngine();
  solo.join('only');
  solo.addTrack(T('A', 'only'));
  assert.equal(solo.voteSkip('only').skipped, false); // one listener can never reach 2
});

test('drift: seek only past 250 ms, to the expected position', () => {
  const el = { currentTime: 2 } as unknown as HTMLAudioElement;
  const state = { trackId: 't', startedAtServerMs: Date.now() - 2200, positionOffsetMs: 0 };
  near(computeDriftMs(el, state), 200);
  syncAudioElement(el, state);
  assert.equal(el.currentTime, 2); // 200 ms: left alone
  tick(100);
  syncAudioElement(el, state);
  near(el.currentTime, 2.3); // 300 ms: pulled to the expected 2.3 s
  syncAudioElement(el, state, -1000); // a server clock 1 s behind
  near(el.currentTime, 1.3);
});

test('withRetry: backs off 400, 800, 1600 ms and rethrows the last error', async () => {
  let calls = 0;
  const p = withRetry(async () => { calls++; throw new Error('down ' + calls); });
  const out = p.catch((e) => e.message);
  for (const ms of [400, 800, 1600]) { await Promise.resolve(); await Promise.resolve(); tick(ms); }
  assert.equal(await out, 'down 3');
  assert.equal(calls, 3);
});
