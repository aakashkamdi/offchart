import type { WebSocket } from 'ws';
import { AuxRoomEngine, withRetry } from '../shared/aux-core';
import type { ClientMsg, RoomView, ServerMsg } from '../shared/protocol';
import type { LookupCatalog } from './catalog';

type Ack = Extract<ServerMsg, { type: 'ack' }>;

/**
 * One room: the engine from aux-core, plus what the engine leaves to its host:
 * sockets, display names, the timer that ends each song, and answering each
 * message once.
 */
export class Room {
  readonly engine = new AuxRoomEngine();
  private sockets = new Map<WebSocket, string>(); // socket -> member id
  private names = new Map<string, string>();
  private open = new Map<string, number>(); // member id -> sockets open
  private songOf = new Map<string, string>(); // queue entry id -> catalog id
  private videoOf = new Map<string, string[]>(); // catalog id -> YouTube ids, best first
  private done = new Map<string, Ack | 'pending'>(); // msgId -> answer, for resends
  private endTimer: NodeJS.Timeout | undefined;
  private syncTimer: NodeJS.Timeout;
  private playing: string | null = null; // the track id the end timer is for
  emptySince: number | null = Date.now();

  constructor(readonly code: string, private catalog: LookupCatalog,
    private findVideo: ((artist: string, title: string) => Promise<string[]>) | null = null) {
    // scores age with time and clocks drift, so both are re-sent now and then
    this.syncTimer = setInterval(() => { this.sendPlayback(); this.sendState(); }, 5000).unref();
  }

  get size() { return this.sockets.size; }

  join(ws: WebSocket, id: string, name: string) {
    this.sockets.set(ws, id);
    this.names.set(id, name);
    this.open.set(id, (this.open.get(id) ?? 0) + 1);
    this.engine.join(id);
    this.emptySince = null;
    this.send(ws, { type: 'welcome', you: id, serverNow: Date.now() });
    this.send(ws, { type: 'playback', sync: this.engine.getPlaybackState(), serverNow: Date.now() });
    this.sendState();
  }

  leave(ws: WebSocket) {
    const id = this.sockets.get(ws);
    if (id === undefined) return;
    this.sockets.delete(ws);
    const left = (this.open.get(id) ?? 1) - 1;
    this.open.set(id, left);
    if (left === 0) {
      this.engine.leave(id); // their last tab closed
      // the engine checks the skip count only on a new vote; one listener fewer can
      // already be enough, so check here too
      const s = this.engine.getSnapshot();
      if (s.nowPlaying && s.skipCount >= skipNeeded(s.activeListeners)) this.engine.nextTrack();
    }
    if (!this.sockets.size) this.emptySince = Date.now();
    this.afterChange();
  }

  async handle(ws: WebSocket, msg: ClientMsg) {
    const who = this.sockets.get(ws);
    if (who === undefined) return;
    if (msg.type === 'ping') return this.send(ws, { type: 'pong', t0: msg.t0, serverNow: Date.now() });
    if (msg.type === 'hello') return;

    const seen = this.done.get(msg.msgId);
    if (seen === 'pending') return; // the first copy is still running; its ack reaches every socket of this member
    if (seen) return this.send(ws, seen);
    this.done.set(msg.msgId, 'pending');

    let error: string | null = null, retryable = false;
    if (msg.type === 'vote') {
      if (!this.engine.vote(msg.itemId, who, msg.dir)) error = 'That song is no longer in the queue';
    } else if (msg.type === 'skip') {
      // a skip is for one song: a late vote must not skip the song after it
      if (this.engine.getPlaybackState()?.trackId !== msg.trackId) error = 'That song already ended';
      else this.engine.voteSkip(who);
    } else if (msg.type === 'add') {
      error = await this.add(msg.itemId, msg.trackId, who).catch(() => {
        retryable = true;
        return 'The catalog did not answer';
      });
    }

    const ack: Ack = error === null ? { type: 'ack', msgId: msg.msgId, ok: true }
      : { type: 'ack', msgId: msg.msgId, ok: false, error, retryable };
    if (retryable) this.done.delete(msg.msgId); // so the same msgId can be tried again
    else this.remember(msg.msgId, ack);
    if (error === null) this.afterChange();
    for (const [s, id] of this.sockets) if (id === who) this.send(s, ack);
  }

  /** Each add gets its own Track.id (the client's itemId), because the engine finds,
   *  votes on and removes queue entries by Track.id: two entries sharing one would
   *  share votes and leave the queue together. */
  private async add(itemId: string, catalogId: string, who: string): Promise<string | null> {
    const song = await withRetry(() => this.catalog.get(catalogId));
    if (!song) return 'That track is not in the catalog';
    const np = this.engine.getSnapshot().nowPlaying;
    const waiting = this.engine.getRankedQueue();
    if (np?.id === itemId || waiting.some((q) => q.track.id === itemId)) return null; // already in
    if (np && this.songOf.get(np.id) === song.id) return 'That song is playing now';
    if (waiting.some((q) => this.songOf.get(q.track.id) === song.id)) return 'Already in the queue';
    if (waiting.filter((q) => q.track.addedBy === who).length >= 10) return 'You have 10 songs waiting already';
    this.songOf.set(itemId, song.id);
    this.engine.addTrack({ ...song, id: itemId, addedBy: who, addedAt: Date.now() });
    // found in the background, so a slow or failed lookup never holds up the add
    if (this.findVideo && !this.videoOf.has(song.id)) {
      this.videoOf.set(song.id, []);
      this.findVideo(song.artist, song.title).then((v) => { if (v.length) { this.videoOf.set(song.id, v); this.sendState(); } });
    }
    return null;
  }

  /** The engine decides what plays; this keeps the end timer on the song it chose. */
  private afterChange() {
    const pb = this.engine.getPlaybackState();
    if ((pb?.trackId ?? null) !== this.playing) {
      this.playing = pb?.trackId ?? null;
      clearTimeout(this.endTimer);
      const np = this.engine.getSnapshot().nowPlaying;
      if (pb && np) {
        const left = np.durationMs - (Date.now() - pb.startedAtServerMs + pb.positionOffsetMs);
        this.endTimer = setTimeout(() => { this.engine.nextTrack(); this.afterChange(); }, Math.max(0, left)).unref();
      }
      this.sendPlayback();
    }
    this.sendState();
  }

  view(): RoomView {
    const s = this.engine.getSnapshot();
    const name = (id: string) => this.names.get(id) ?? 'someone';
    return {
      code: this.code,
      queue: this.engine.getRankedQueue().map((q) => ({
        id: q.track.id, title: q.track.title, artist: q.track.artist, durationMs: q.track.durationMs,
        addedBy: q.track.addedBy, addedByName: name(q.track.addedBy),
        score: Number(q.score.toFixed(2)), net: q.votes.size - q.downvotes.size,
        up: [...q.votes], down: [...q.downvotes],
      })),
      nowPlaying: s.nowPlaying && { id: s.nowPlaying.id, title: s.nowPlaying.title, artist: s.nowPlaying.artist,
        durationMs: s.nowPlaying.durationMs, addedByName: name(s.nowPlaying.addedBy),
        youtubeIds: this.videoOf.get(this.songOf.get(s.nowPlaying.id) ?? '') ?? [] },
      skip: { count: s.skipCount, needed: skipNeeded(s.activeListeners) },
      listeners: [...this.open].filter(([, n]) => n > 0).map(([id]) => ({ id, name: name(id) })),
    };
  }

  private remember(msgId: string, ack: Ack) {
    this.done.set(msgId, ack);
    if (this.done.size > 2000) this.done.delete(this.done.keys().next().value!);
  }
  private send(ws: WebSocket, msg: ServerMsg) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }
  private broadcast(msg: ServerMsg) {
    const raw = JSON.stringify(msg);
    for (const ws of this.sockets.keys()) if (ws.readyState === ws.OPEN) ws.send(raw);
  }
  private sendState() { this.broadcast({ type: 'state', room: this.view() }); }
  private sendPlayback() {
    this.broadcast({ type: 'playback', sync: this.engine.getPlaybackState(), serverNow: Date.now() });
  }

  close() {
    clearTimeout(this.endTimer);
    clearInterval(this.syncTimer);
  }
}

/** The engine's skip rule, max(2, ceil(0.5 * active)). The engine keeps its weights
 *  private and reports `needed` only from voteSkip, so the room view repeats it. */
export function skipNeeded(active: number) {
  return Math.max(2, Math.ceil(active * 0.5));
}
