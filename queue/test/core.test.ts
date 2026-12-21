import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as c from '../shared/aux-core';

const T = (id: string, artist: string, energy?: number): c.Track => ({ id, title: id, artist, durationMs: 1000, energy });
const item = (id: string, by: string, at: number, track = T(id, 'A' + id), votes: Record<string, c.Vote> = {}): c.QueueItem =>
  ({ id, track, addedBy: by, addedAtMs: at, votes });
const play = (artist: string, energy?: number, by = 'x'): c.Play =>
  ({ itemId: artist + Math.random(), track: T('p', artist, energy), addedBy: by, startedAtMs: 0, fairPick: false });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('recencyBoost = 1 / (1 + ageMinutes / 10)', () => {
  near(c.recencyBoost(item('a', 'u', 0), 0), 1);
  near(c.recencyBoost(item('a', 'u', 0), 10 * 60_000), 0.5);
  near(c.recencyBoost(item('a', 'u', 0), 30 * 60_000), 0.25);
});

test('recentArtistPenalty = (lastIndexInLast5 + 1) / 5, newest play in slot 4', () => {
  const h = ['A', 'B', 'C', 'D', 'E', 'F'].map((a) => play(a)); // last five: B C D E F
  near(c.recentArtistPenalty(T('t', 'F'), h), 1.0);
  near(c.recentArtistPenalty(T('t', 'B'), h), 0.2);
  near(c.recentArtistPenalty(T('t', 'A'), h), 0); // six plays ago
  near(c.recentArtistPenalty(T('t', 'b '), h), 0.2); // case and spaces ignored
  near(c.recentArtistPenalty(T('t', 'X'), [play('X'), play('Y')]), 0.8); // short history, still right-aligned
});

test('energyFit = 1 - |energy - target|, 0.5 when missing', () => {
  near(c.targetEnergy([]), 0.5);
  near(c.energyFit(T('t', 'a'), 0.5), 1);
  near(c.energyFit(T('t', 'a', 0.9), c.targetEnergy([play('a', 0.1), play('b', 0.2), play('c', 0.3)])), 0.3);
});

test('score uses the four weights', () => {
  const s = c.newRoom('r');
  s.history = [play('Z', 0.8)];
  const it = item('a', 'u', 0, T('a', 'Z', 0.6), { p: 1, q: 1, r: -1 });
  // 2*1 + 0.4*0.5 - 3*0.2... last5 has one play, so Z sits in slot 4: penalty 1.0
  near(c.score(it, s, 10 * 60_000), 2 * 1 + 0.4 * 0.5 - 3 * 1.0 + 1 * (1 - 0.2));
});

test('votes beat recency; a repeat artist sinks', () => {
  const s = c.newRoom('r');
  s.queue = [item('old', 'u', 0, undefined, { a: 1 }), item('new', 'v', 9 * 60_000)];
  assert.equal(c.pickNext(s, 10 * 60_000)!.item.id, 'old');
  s.history = [play('Aold')];
  assert.equal(c.pickNext(s, 10 * 60_000)!.item.id, 'new');
});

test('every 4th play goes to the longest-waiting contributor', () => {
  const s = c.newRoom('r');
  s.queue = [item('hot', 'loud', 5000, undefined, { a: 1, b: 1 }), item('meh', 'shy', 6000), item('meh2', 'shy', 7000, undefined, { a: 1 })];
  s.lastPlayedAtBy = { loud: 4000, shy: 1000 }; // shy has waited longer
  s.playCount = 2;
  assert.equal(c.isFairTurn(s), false);
  assert.deepEqual(c.pickNext(s, 8000), { item: s.queue[0], fairPick: false });
  s.playCount = 3; // next is the 4th play
  const p = c.pickNext(s, 8000)!;
  assert.equal(p.item.id, 'meh2'); // shy's highest-scored song, not shy's oldest
  assert.equal(p.fairPick, true);
  s.playCount = 7;
  assert.equal(c.isFairTurn(s), true);
});

test('a contributor who never played waits from their first add', () => {
  const s = c.newRoom('r');
  s.queue = [item('a', 'new1', 3000), item('b', 'veteran', 9000)];
  s.lastPlayedAtBy = { veteran: 2000 };
  assert.equal(c.longestWaiting(s), 'veteran');
  s.lastPlayedAtBy = { veteran: 4000 };
  assert.equal(c.longestWaiting(s), 'new1');
});

test('skip needs max(2, ceil(0.5 * active)) votes from active listeners', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(c.skipThreshold), [2, 2, 2, 2, 2, 3, 5]);
  const s = c.newRoom('r');
  for (const id of ['a', 'b', 'c', 'd', 'e']) s.members[id] = { id, name: id, sockets: 1, lastSeenMs: 0 };
  s.queue = [item('x', 'a', 0)];
  c.advance(s, 0);
  c.voteSkip(s, 'a', true); c.voteSkip(s, 'b', true);
  assert.equal(c.shouldSkip(s, 1), false); // 2 of 3 needed
  s.members.e.sockets = 0; // one leaves: 4 active, need 2
  assert.equal(c.shouldSkip(s, 1), true);
  s.members.b.sockets = 0; // a voter leaves: their vote stops counting
  assert.equal(c.skipCount(s, 1), 1);
});

test('advance moves the song to history and clears skip votes', () => {
  const s = c.newRoom('r');
  s.queue = [item('x', 'a', 0), item('y', 'b', 0)];
  c.advance(s, 100);
  s.skipVotes = ['a'];
  c.advance(s, 200);
  assert.equal(s.history.length, 1);
  assert.equal(s.playCount, 1);
  assert.deepEqual(s.skipVotes, []);
  assert.equal(c.advance(s, 300), null);
  assert.equal(s.nowPlaying, null);
});

test('adds are idempotent by id; votes toggle', () => {
  const s = c.newRoom('r');
  assert.equal(c.addItem(s, item('x', 'a', 0)), null);
  assert.equal(c.addItem(s, item('x', 'a', 0)), null);
  assert.equal(s.queue.length, 1);
  assert.equal(c.addItem(s, item('y', 'a', 0, s.queue[0].track)), 'Already in the queue');
  c.vote(s, 'x', 'b', 1); c.vote(s, 'x', 'c', -1); c.vote(s, 'x', 'd', 1);
  assert.equal(c.netVotes(s.queue[0]), 1);
  c.vote(s, 'x', 'd', 0);
  assert.equal(c.netVotes(s.queue[0]), 0);
});

test('drift: expectedPos = now - startedAt + offset; seek only past 250 ms', () => {
  const sync = { trackId: 't', startedAtServerMs: 10_000, positionOffsetMs: 500 };
  assert.equal(c.expectedPosition(sync, 12_000), 2500);
  assert.equal(c.needsSeek(2700, 2500), false);
  assert.equal(c.needsSeek(2751, 2500), true);
  assert.equal(c.needsSeek(2249, 2500), true);
});
