// Room state and the rules: scoring, fairness, skip consensus, drift sync.
// Pure functions over plain data, no I/O, so the server and the tests share it.

export type Track = {
  id: string;
  title: string;
  artist: string;
  durationMs: number;
  energy?: number; // 0..1
};

export type Vote = 1 | -1;

export type QueueItem = {
  id: string; // chosen by the client, so a resent add is not added twice
  track: Track;
  addedBy: string;
  addedAtMs: number;
  votes: Record<string, Vote>;
};

export type Play = {
  itemId: string;
  track: Track;
  addedBy: string;
  startedAtMs: number;
  fairPick: boolean;
};

export type Member = { id: string; name: string; sockets: number; lastSeenMs: number };

export type NowPlaying = Play & { startedAtServerMs: number; positionOffsetMs: number };

export type RoomState = {
  code: string;
  queue: QueueItem[];
  history: Play[]; // oldest first
  nowPlaying: NowPlaying | null;
  skipVotes: string[]; // member ids, for the track now playing
  members: Record<string, Member>;
  playCount: number;
  lastPlayedAtBy: Record<string, number>; // contributor id -> when their last song started
};

export const WEIGHTS = { votes: 2.0, recency: 0.4, artist: 3.0, energy: 1.0 };
export const FAIR_EVERY = 4;
export const DRIFT_MS = 250;
export const ACTIVE_MS = 45_000;
const DEFAULT_ENERGY = 0.5;

export function newRoom(code: string): RoomState {
  return { code, queue: [], history: [], nowPlaying: null, skipVotes: [],
    members: {}, playCount: 0, lastPlayedAtBy: {} };
}

// ---- scoring

export function netVotes(item: QueueItem): number {
  let n = 0;
  for (const v of Object.values(item.votes)) n += v;
  return n;
}

export function recencyBoost(item: QueueItem, nowMs: number): number {
  const ageMinutes = Math.max(0, nowMs - item.addedAtMs) / 60_000;
  return 1 / (1 + ageMinutes / 10);
}

const norm = (s: string) => s.trim().toLowerCase();

// The last five plays as a window of five slots, oldest in slot 0, newest in slot 4,
// so the song that just played costs (4 + 1) / 5 = 1.0 however short the history is.
export function recentArtistPenalty(track: Track, history: Play[]): number {
  const last5 = history.slice(-5);
  const at = last5.map((p) => norm(p.track.artist)).lastIndexOf(norm(track.artist));
  if (at < 0) return 0;
  return (5 - last5.length + at + 1) / 5;
}

// The room's energy: the mean of the last three plays, 0.5 before anything has played.
export function targetEnergy(history: Play[]): number {
  const last = history.slice(-3);
  if (!last.length) return DEFAULT_ENERGY;
  return last.reduce((s, p) => s + (p.track.energy ?? DEFAULT_ENERGY), 0) / last.length;
}

export function energyFit(track: Track, target: number): number {
  return 1 - Math.abs((track.energy ?? DEFAULT_ENERGY) - target);
}

export function score(item: QueueItem, state: RoomState, nowMs: number): number {
  return WEIGHTS.votes * netVotes(item)
    + WEIGHTS.recency * recencyBoost(item, nowMs)
    - WEIGHTS.artist * recentArtistPenalty(item.track, state.history)
    + WEIGHTS.energy * energyFit(item.track, targetEnergy(state.history));
}

/** The queue, best first. Ties go to the older add, then to the id, so order is stable. */
export function ranked(state: RoomState, nowMs: number): { item: QueueItem; score: number }[] {
  return state.queue
    .map((item) => ({ item, score: score(item, state, nowMs) }))
    .sort((a, b) => b.score - a.score || a.item.addedAtMs - b.item.addedAtMs
      || (a.item.id < b.item.id ? -1 : 1));
}

// ---- fairness

/** True when the next play is the 4th, 8th, 12th... */
export function isFairTurn(state: RoomState): boolean {
  return (state.playCount + 1) % FAIR_EVERY === 0;
}

/** The contributor with a queued song who has waited longest: since their last song
 *  started, or since their first song still waiting if none of theirs has played. */
export function longestWaiting(state: RoomState): string | null {
  const since: Record<string, number> = {};
  for (const it of state.queue) {
    const s = state.lastPlayedAtBy[it.addedBy] ?? it.addedAtMs;
    since[it.addedBy] = Math.min(since[it.addedBy] ?? Infinity, s);
  }
  let best: string | null = null;
  for (const [who, s] of Object.entries(since))
    if (best === null || s < since[best] || (s === since[best] && who < best)) best = who;
  return best;
}

export function pickNext(state: RoomState, nowMs: number): { item: QueueItem; fairPick: boolean } | null {
  const order = ranked(state, nowMs);
  if (!order.length) return null;
  if (isFairTurn(state)) {
    const who = longestWaiting(state);
    const theirs = order.find((r) => r.item.addedBy === who);
    if (theirs) return { item: theirs.item, fairPick: theirs.item !== order[0].item };
  }
  return { item: order[0].item, fairPick: false };
}

// ---- skip consensus

export function activeListeners(state: RoomState, nowMs: number): string[] {
  return Object.values(state.members)
    .filter((m) => m.sockets > 0 && nowMs - m.lastSeenMs < ACTIVE_MS)
    .map((m) => m.id);
}

export function skipThreshold(active: number): number {
  return Math.max(2, Math.ceil(0.5 * active));
}

/** Only votes from people still listening count, so leaving takes your vote with you. */
export function skipCount(state: RoomState, nowMs: number): number {
  const active = new Set(activeListeners(state, nowMs));
  return state.skipVotes.filter((id) => active.has(id)).length;
}

export function shouldSkip(state: RoomState, nowMs: number): boolean {
  return !!state.nowPlaying
    && skipCount(state, nowMs) >= skipThreshold(activeListeners(state, nowMs).length);
}

// ---- drift sync

export type PlaybackSync = { trackId: string; startedAtServerMs: number; positionOffsetMs: number };

export function expectedPosition(sync: PlaybackSync, nowServerMs: number): number {
  return nowServerMs - sync.startedAtServerMs + sync.positionOffsetMs;
}

export function needsSeek(localPosMs: number, expectedPosMs: number): boolean {
  return Math.abs(localPosMs - expectedPosMs) > DRIFT_MS;
}

// ---- changes. Each returns an error string, or null when it applied.

export function addItem(state: RoomState, item: QueueItem): string | null {
  if (state.queue.some((q) => q.id === item.id) || state.history.some((p) => p.itemId === item.id)
      || state.nowPlaying?.itemId === item.id) return null; // already in: a resend
  if (state.queue.some((q) => q.track.id === item.track.id)) return 'Already in the queue';
  if (state.queue.filter((q) => q.addedBy === item.addedBy).length >= 10)
    return 'You have 10 songs waiting already';
  state.queue.push(item);
  return null;
}

export function vote(state: RoomState, itemId: string, who: string, value: Vote | 0): string | null {
  const it = state.queue.find((q) => q.id === itemId);
  if (!it) return 'That song is no longer in the queue';
  if (value === 0) delete it.votes[who];
  else it.votes[who] = value;
  return null;
}

export function voteSkip(state: RoomState, who: string, on: boolean): string | null {
  if (!state.nowPlaying) return 'Nothing is playing';
  state.skipVotes = state.skipVotes.filter((id) => id !== who);
  if (on) state.skipVotes.push(who);
  return null;
}

/** Ends the current song (if any) and starts the next pick. */
export function advance(state: RoomState, nowMs: number): NowPlaying | null {
  if (state.nowPlaying) {
    const { startedAtServerMs, positionOffsetMs, ...play } = state.nowPlaying;
    state.history.push(play);
    if (state.history.length > 50) state.history.shift();
    state.playCount++;
  }
  state.skipVotes = [];
  const next = pickNext(state, nowMs);
  if (!next) return (state.nowPlaying = null);
  state.queue = state.queue.filter((q) => q !== next.item);
  state.lastPlayedAtBy[next.item.addedBy] = nowMs;
  state.nowPlaying = {
    itemId: next.item.id, track: next.item.track, addedBy: next.item.addedBy,
    startedAtMs: nowMs, fairPick: next.fairPick, startedAtServerMs: nowMs, positionOffsetMs: 0,
  };
  return state.nowPlaying;
}
