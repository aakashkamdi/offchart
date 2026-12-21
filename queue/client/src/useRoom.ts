import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlaybackSync, Track, Vote } from '../../shared/aux-core';
import type { ClientMsg, RoomView, ServerMsg } from '../../shared/protocol';
import { identity, rid } from './identity';

export type Status = 'connecting' | 'online' | 'offline';
export type PendingAdd = { itemId: string; msgId: string; track: Track; error?: string; retryable?: boolean };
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
  const [sync, setSync] = useState<PlaybackSync | null>(null);
  const [votes, setVotes] = useState<Record<string, { value: Vote | 0; msgId: string }>>({});
  const [skipMine, setSkipMine] = useState<{ on: boolean; msgId: string } | null>(null);
  const [adds, setAdds] = useState<PendingAdd[]>([]);
  const [notice, setNotice] = useState('');

  const ws = useRef<WebSocket | null>(null);
  const outbox = useRef(new Map<string, Change>());
  const offset = useRef<{ rtt: number; offset: number }[]>([]);
  const attempt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const connectRef = useRef<() => void>(() => {});

  /** Server time: this clock plus the offset from the ping with the shortest round trip. */
  const serverNow = useCallback(() => {
    const best = offset.current.reduce((a, b) => (b.rtt < a.rtt ? b : a), { rtt: Infinity, offset: 0 });
    return Date.now() + best.offset;
  }, []);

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
        if (sent.type === 'skip') setSkipMine((s) => (s?.msgId === msg.msgId ? null : s));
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

  /** What I voted on an item, my unconfirmed vote first. */
  const myVote = useCallback((itemId: string, server: Record<string, Vote>): Vote | 0 =>
    votes[itemId]?.value ?? server[me.id] ?? 0, [votes, me.id]);

  const vote = useCallback((itemId: string, server: Record<string, Vote>, value: Vote) => {
    const next = myVote(itemId, server) === value ? 0 : value; // pressing it again takes it back
    const msgId = rid();
    setVotes((v) => ({ ...v, [itemId]: { value: next, msgId } }));
    send({ type: 'vote', msgId, itemId, value: next });
  }, [myVote, send]);

  const skipping = skipMine ? skipMine.on : !!room?.skip.votes.includes(me.id);
  const toggleSkip = useCallback(() => {
    const msgId = rid();
    setSkipMine({ on: !skipping, msgId });
    send({ type: 'skip', msgId, on: !skipping });
  }, [skipping, send]);

  const add = useCallback((track: Track) => {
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

  // the server's skip count, with my unconfirmed skip vote folded in
  const serverMine = !!room?.skip.votes.includes(me.id);
  const skipCount = (room?.skip.count ?? 0) + (skipping === serverMine ? 0 : skipping ? 1 : -1);

  return { me, room, status, retryIn, retryNow: connect, sync, serverNow, myVote, vote,
    skipping, skipCount, toggleSkip, adds, add, retryAdd, dropAdd, notice, clearNotice: () => setNotice('') };
}
