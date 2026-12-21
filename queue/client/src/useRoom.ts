import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlaybackState } from '../../shared/aux-core';
import type { ClientMsg, FoundTrack, QueueView, RoomView, ServerMsg, VoteDir } from '../../shared/protocol';
import { identity, rid } from './identity';

export type Status = 'connecting' | 'online' | 'offline';
export type PendingAdd = { itemId: string; msgId: string; track: FoundTrack; error?: string; retryable?: boolean };
type Change = Exclude<ClientMsg, { type: 'hello' | 'ping' }>;

/**
 * The room connection. Changes go into an outbox and stay there until the server
 * acks them, so they survive a dropped connection and are resent on reconnect;
 * the server handles each msgId once. Votes and skips show at once (optimistic)
 * and roll back if the server says no.
 */
export function useRoom(code: string) {
  const me = useRef(identity()).current;
  const [room, setRoom] = useState<RoomView | null>(null);
  const [status, setStatus] = useState<Status>('connecting');
  const [retryIn, setRetryIn] = useState(0);
  const [sync, setSync] = useState<PlaybackState | null>(null);
  const [votes, setVotes] = useState<Record<string, { dir: VoteDir; msgId: string }>>({});
  // the engine takes one skip vote per listener per song and has no way to take it back
  const [skipped, setSkipped] = useState<{ trackId: string; msgId: string | null } | null>(null);
  const [adds, setAdds] = useState<PendingAdd[]>([]);
  const [notice, setNotice] = useState('');

  const ws = useRef<WebSocket | null>(null);
  const outbox = useRef(new Map<string, Change>());
  const offset = useRef<{ rtt: number; offset: number }[]>([]);
  const attempt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const connectRef = useRef<() => void>(() => {});

  /** Server clock minus this clock, from the ping with the shortest round trip. */
  const serverOffset = useCallback(() =>
    offset.current.reduce((a, b) => (b.rtt < a.rtt ? b : a), { rtt: Infinity, offset: 0 }).offset, []);

  const onMessage = useCallback((msg: ServerMsg) => {
    switch (msg.type) {
      case 'welcome':
        attempt.current = 0;
        offset.current = [{ rtt: 1e6, offset: msg.serverNow - Date.now() }]; // rough, until a pong
        for (const m of outbox.current.values()) ws.current?.send(JSON.stringify(m));
        return setStatus('online');
      case 'state': return setRoom(msg.room);
      case 'playback': return setSync(msg.sync);
      case 'pong': {
        const t1 = Date.now(), rtt = t1 - msg.t0;
        offset.current = [...offset.current.slice(-7), { rtt, offset: msg.serverNow + rtt / 2 - t1 }];
        return;
      }
      case 'ack': {
        const sent = outbox.current.get(msg.msgId);
        outbox.current.delete(msg.msgId);
        if (!sent) return;
        if (sent.type === 'vote') setVotes(({ [sent.itemId]: v, ...rest }) => (v?.msgId === msg.msgId ? rest : { ...rest, [sent.itemId]: v }));
        if (sent.type === 'skip')
          setSkipped((s) => (s?.msgId !== msg.msgId ? s : msg.ok ? { ...s, msgId: null } : null));
        if (sent.type === 'add')
          setAdds((a) => msg.ok ? a.filter((x) => x.msgId !== msg.msgId)
            : a.map((x) => x.msgId === msg.msgId ? { ...x, error: msg.error, retryable: msg.retryable } : x));
        if (!msg.ok && sent.type !== 'add') setNotice(msg.error);
        return;
      }
      case 'error': return setNotice(msg.error);
    }
  }, []);

  const connect = useCallback(() => {
    clearTimeout(timer.current);
    ws.current?.close();
    setStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/ws?room=${encodeURIComponent(code)}`);
    ws.current = sock;
    sock.onopen = () => sock.send(JSON.stringify({ type: 'hello', userId: me.id, name: me.name }));
    sock.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch { /* ignore a bad frame */ } };
    sock.onclose = () => {
      if (ws.current !== sock) return; // replaced on purpose
      setStatus('offline');
      // 1 s, 2 s, 4 s ... up to 30 s, with jitter so a room does not reconnect in lockstep
      const wait = Math.min(30, 2 ** attempt.current++) * (0.75 + Math.random() * 0.5);
      const until = Date.now() + wait * 1000;
      const tick = () => {
        const left = Math.ceil((until - Date.now()) / 1000);
        setRetryIn(left);
        timer.current = window.setTimeout(left <= 0 ? connectRef.current : tick, left <= 0 ? 0 : 250);
      };
      tick();
    };
  }, [code, me, onMessage]);
  connectRef.current = connect;

  useEffect(() => {
    connect();
    const ping = setInterval(() => {
      if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify({ type: 'ping', t0: Date.now() }));
    }, 5000);
    const online = () => connectRef.current();
    window.addEventListener('online', online);
    return () => {
      clearInterval(ping);
      clearTimeout(timer.current);
      window.removeEventListener('online', online);
      const s = ws.current;
      ws.current = null;
      s?.close();
    };
  }, [connect]);

  const send = useCallback((m: Change) => {
    outbox.current.set(m.msgId, m);
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m));
  }, []);

  const serverVote = (q: QueueView): VoteDir => (q.up.includes(me.id) ? 'up' : q.down.includes(me.id) ? 'down' : 'clear');
  /** What I voted on an item, my unconfirmed vote first. */
  const myVote = useCallback((q: QueueView): VoteDir => votes[q.id]?.dir ?? serverVote(q), [votes, me.id]);
  /** The net votes as they will be once my unconfirmed vote lands. */
  const net = useCallback((q: QueueView) => {
    const v = (d: VoteDir) => (d === 'up' ? 1 : d === 'down' ? -1 : 0);
    return q.net - v(serverVote(q)) + v(myVote(q));
  }, [myVote, me.id]);

  const vote = useCallback((q: QueueView, dir: 'up' | 'down') => {
    const next: VoteDir = myVote(q) === dir ? 'clear' : dir; // pressing it again takes it back
    const msgId = rid();
    setVotes((v) => ({ ...v, [q.id]: { dir: next, msgId } }));
    send({ type: 'vote', msgId, itemId: q.id, dir: next });
  }, [myVote, send]);

  const nowId = room?.nowPlaying?.id;
  const skipping = !!nowId && skipped?.trackId === nowId;
  const skip = useCallback(() => {
    if (!nowId || skipping) return;
    const msgId = rid();
    setSkipped({ trackId: nowId, msgId });
    send({ type: 'skip', msgId, trackId: nowId });
  }, [nowId, skipping, send]);

  const add = useCallback((track: FoundTrack) => {
    const p = { itemId: rid(), msgId: rid(), track };
    setAdds((a) => [...a, p]);
    send({ type: 'add', msgId: p.msgId, itemId: p.itemId, trackId: track.id });
  }, [send]);
  const retryAdd = useCallback((p: PendingAdd) => {
    setAdds((a) => a.map((x) => (x.msgId === p.msgId ? { ...x, error: undefined } : x)));
    send({ type: 'add', msgId: p.msgId, itemId: p.itemId, trackId: p.track.id });
  }, [send]);
  const dropAdd = useCallback((p: PendingAdd) => {
    outbox.current.delete(p.msgId);
    setAdds((a) => a.filter((x) => x.msgId !== p.msgId));
  }, []);

  // the server's skip count, plus my skip vote while it is on its way
  const skipCount = (room?.skip.count ?? 0) + (skipping && skipped?.msgId ? 1 : 0);

  return { me, room, status, retryIn, retryNow: connect, sync, serverOffset, myVote, net, vote,
    skipping, skipCount, skip, adds, add, retryAdd, dropAdd, notice, clearNotice: () => setNotice('') };
}
