import type { WebSocket } from 'ws';
import * as core from '../shared/aux-core';
import type { ClientMsg, RoomView, ServerMsg } from '../shared/protocol';
import { withRetry, type CatalogAdapter } from './catalog';

type Ack = Extract<ServerMsg, { type: 'ack' }>;

/** One room: its state, its sockets and the timer that ends each song. */
export class Room {
  state: core.RoomState;
  private sockets = new Map<WebSocket, string>(); // socket -> member id
  private done = new Map<string, Ack | 'pending'>(); // msgId -> answer, for resends
  private endTimer: NodeJS.Timeout | undefined;
  private syncTimer: NodeJS.Timeout;
  emptySince: number | null;

  constructor(code: string, private catalog: CatalogAdapter, private now = Date.now) {
    this.state = core.newRoom(code);
    this.emptySince = now();
    // scores age with time and drift creeps, so both are re-sent now and then
    this.syncTimer = setInterval(() => { this.sendPlayback(); this.sendState(); }, 5000).unref();
  }

  get size() { return this.sockets.size; }

  join(ws: WebSocket, id: string, name: string) {
    const m = this.state.members[id] ?? (this.state.members[id] = { id, name, sockets: 0, lastSeenMs: 0 });
    m.name = name;
    m.sockets++;
    m.lastSeenMs = this.now();
    this.sockets.set(ws, id);
    this.emptySince = null;
    this.send(ws, { type: 'welcome', you: id, serverNow: this.now() });
    this.send(ws, { type: 'playback', sync: this.sync(), serverNow: this.now() });
    this.changed();
  }

  leave(ws: WebSocket) {
    const id = this.sockets.get(ws);
    if (id === undefined) return;
    this.sockets.delete(ws);
    const m = this.state.members[id];
    if (m) m.sockets = Math.max(0, m.sockets - 1);
    if (!this.sockets.size) this.emptySince = this.now();
    this.changed(); // one listener fewer can be enough to pass a skip
  }

  async handle(ws: WebSocket, msg: ClientMsg) {
    const who = this.sockets.get(ws);
    if (who === undefined) return;
    this.state.members[who].lastSeenMs = this.now();
    if (msg.type === 'ping') return this.send(ws, { type: 'pong', t0: msg.t0, serverNow: this.now() });
    if (msg.type === 'hello') return;

    const seen = this.done.get(msg.msgId);
    if (seen === 'pending') return; // the first copy is still running; its ack reaches every socket of this member
    if (seen) return this.send(ws, seen);
    this.done.set(msg.msgId, 'pending');

    let error: string | null = null, retryable = false;
    if (msg.type === 'vote') error = core.vote(this.state, msg.itemId, who, msg.value);
    else if (msg.type === 'skip') error = core.voteSkip(this.state, who, msg.on);
    else if (msg.type === 'add') {
      try {
        const track = await withRetry(() => this.catalog.get(msg.trackId));
        if (!track) error = 'That track is not in the catalog';
        else error = core.addItem(this.state, {
          id: msg.itemId, track, addedBy: who, addedAtMs: this.now(), votes: {} });
      } catch {
        error = 'The catalog did not answer';
        retryable = true;
      }
    }
    const ack: Ack = error === null ? { type: 'ack', msgId: msg.msgId, ok: true }
      : { type: 'ack', msgId: msg.msgId, ok: false, error, retryable };
    // a retryable failure is forgotten, so the same msgId can be tried again
    if (retryable) this.done.delete(msg.msgId);
    else this.remember(msg.msgId, ack);
    if (error === null) this.changed();
    for (const [s, id] of this.sockets) if (id === who) this.send(s, ack);
  }

  /** After any change: start a song if the room is idle, honour a passed skip, tell everyone. */
  private changed() {
    const now = this.now();
    if (!this.state.nowPlaying && this.state.queue.length) this.next();
    else if (core.shouldSkip(this.state, now)) this.next();
    else this.sendState();
  }

  private next() {
    core.advance(this.state, this.now());
    clearTimeout(this.endTimer);
    const np = this.state.nowPlaying;
    if (np) {
      const left = np.track.durationMs - core.expectedPosition(this.sync()!, this.now());
      this.endTimer = setTimeout(() => this.next(), Math.max(0, left)).unref();
    }
    this.sendPlayback();
    this.sendState();
  }

  private sync(): core.PlaybackSync | null {
    const np = this.state.nowPlaying;
    return np && { trackId: np.track.id, startedAtServerMs: np.startedAtServerMs, positionOffsetMs: np.positionOffsetMs };
  }

  view(): RoomView {
    const s = this.state, now = this.now();
    const order = core.ranked(s, now);
    const next = core.pickNext(s, now);
    const name = (id: string) => s.members[id]?.name ?? 'someone';
    const active = core.activeListeners(s, now);
    const np = s.nowPlaying;
    return {
      code: s.code,
      queue: order.map(({ item, score }) => ({
        id: item.id, track: item.track, addedBy: item.addedBy, addedByName: name(item.addedBy),
        score: Math.round(score * 100) / 100, net: core.netVotes(item), votes: item.votes,
        next: next?.item === item, fairPick: next?.item === item && next.fairPick,
      })),
      nowPlaying: np && { ...this.sync()!, itemId: np.itemId, track: np.track,
        addedByName: name(np.addedBy), fairPick: np.fairPick },
      skip: { votes: s.skipVotes, count: core.skipCount(s, now), needed: core.skipThreshold(active.length) },
      listeners: active.map((id) => ({ id, name: name(id) })),
      playCount: s.playCount,
      fairTurnNext: core.isFairTurn(s),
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
  private sendPlayback() { this.broadcast({ type: 'playback', sync: this.sync(), serverNow: this.now() }); }

  close() {
    clearTimeout(this.endTimer);
    clearInterval(this.syncTimer);
  }
}
