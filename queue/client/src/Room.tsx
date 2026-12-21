import { useEffect, useRef, useState } from 'react';
import type { Track } from '../../shared/aux-core';
import { findTracks } from './api';
import { PlaybackBar } from './PlaybackBar';
import { useRoom } from './useRoom';

const box = 'border-[3px] border-black bg-white shadow-[5px_5px_0_0_#000]';
const btn = 'border-[3px] border-black px-3 py-1.5 font-bold uppercase tracking-wide active:translate-x-[2px] active:translate-y-[2px] disabled:opacity-40';
const label = 'font-mono text-xs uppercase tracking-widest';

export function Room({ code }: { code: string }) {
  const r = useRoom(code);
  const { room } = r;
  const [copied, setCopied] = useState(false);

  return (
    <div className="mx-auto max-w-3xl px-4 pb-24 pt-6">
      <header className="flex flex-wrap items-center gap-3">
        <a href="/" className="text-2xl font-black tracking-tight">QUEUE</a>
        <span className={`${label} border-[3px] border-black px-2 py-1`}>room {code}</span>
        <button className={`${btn} bg-white`} onClick={() => {
          navigator.clipboard?.writeText(location.href).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
        }}>{copied ? 'Copied' : 'Copy link'}</button>
        <span className="ml-auto font-mono text-xs">you are <b>{r.me.name}</b></span>
      </header>

      {r.status !== 'online' && (
        <div role="status" className={`${box} mt-4 flex items-center gap-3 bg-[#ffe500] p-3`}>
          <span className="font-bold">
            {r.status === 'connecting' ? 'Connecting…' : `Offline. Retrying in ${r.retryIn}s.`}
          </span>
          <span className="text-sm">Your votes and adds are kept and sent when you are back.</span>
          {r.status === 'offline' && <button className={`${btn} ml-auto bg-white`} onClick={r.retryNow}>Retry now</button>}
        </div>
      )}
      {r.notice && (
        <div role="alert" className={`${box} mt-4 flex items-center gap-3 p-3`}>
          <span>{r.notice}</span>
          <button className={`${btn} ml-auto`} onClick={r.clearNotice}>OK</button>
        </div>
      )}

      <section className={`${box} mt-6 p-4`} aria-label="Now playing">
        <p className={label}>Now playing{room?.nowPlaying?.fairPick ? ' · fair pick' : ''}</p>
        {room?.nowPlaying && r.sync ? (
          <>
            <h1 className="mt-2 text-3xl font-black leading-tight sm:text-5xl">{room.nowPlaying.track.title}</h1>
            <p className="mb-4 text-lg">{room.nowPlaying.track.artist} <span className="text-sm">· added by {room.nowPlaying.addedByName}</span></p>
            <PlaybackBar sync={r.sync} durationMs={room.nowPlaying.track.durationMs} serverNow={r.serverNow} />
            <div className="mt-4 flex items-center gap-3">
              <button className={`${btn} ${r.skipping ? 'bg-black text-white' : 'bg-white'}`}
                aria-pressed={r.skipping} onClick={r.toggleSkip}>
                {r.skipping ? 'Voted skip' : 'Vote skip'}
              </button>
              <span className="font-mono text-sm">{r.skipCount} / {room.skip.needed} to skip</span>
            </div>
          </>
        ) : (
          <p className="mt-2 text-2xl font-black">{room ? 'Silence. Add a song.' : '…'}</p>
        )}
      </section>

      <AddTracks onAdd={r.add} />

      {r.adds.length > 0 && (
        <ul className="mt-4 space-y-2" aria-label="Songs being added">
          {r.adds.map((p) => (
            <li key={p.msgId} className={`${box} flex flex-wrap items-center gap-3 p-3 ${p.error ? 'bg-[#ffd6d6]' : 'opacity-70'}`}>
              <span className="font-bold">{p.track.title}</span><span className="text-sm">{p.track.artist}</span>
              {p.error ? (
                <span className="ml-auto flex items-center gap-2">
                  <span className="text-sm">{p.error}</span>
                  {p.retryable && <button className={`${btn} bg-white`} onClick={() => r.retryAdd(p)}>Retry</button>}
                  <button className={`${btn} bg-white`} onClick={() => r.dropAdd(p)}>Dismiss</button>
                </span>
              ) : <span className={`${label} ml-auto`}>adding…</span>}
            </li>
          ))}
        </ul>
      )}

      <section className="mt-8" aria-label="Queue">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-xl font-black uppercase">Up next</h2>
          {room && <span className={label}>{room.fairTurnNext ? 'next pick is a fair pick' : `fair pick every 4th song`}</span>}
        </div>
        {room && !room.queue.length && <p className="font-mono text-sm">Queue is empty.</p>}
        <ol className="space-y-3">
          {room?.queue.map((q, i) => {
            const mine = r.myVote(q.id, q.votes);
            const net = q.net - (q.votes[r.me.id] ?? 0) + mine;
            return (
              <li key={q.id} className={`${box} flex items-center gap-3 p-3 ${q.next ? 'bg-[#ffe500]' : ''}`}>
                <span className="w-6 text-right font-mono text-sm">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold">{q.track.title}</p>
                  <p className="truncate text-sm">{q.track.artist} · {q.addedByName}</p>
                  <p className={`${label} mt-0.5`}>
                    score {q.score.toFixed(2)}{q.next ? (q.fairPick ? ' · plays next: fair pick' : ' · plays next') : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <button aria-label={`Vote up ${q.track.title}`} aria-pressed={mine === 1}
                    className={`${btn} px-2 ${mine === 1 ? 'bg-black text-white' : 'bg-white'}`} onClick={() => r.vote(q.id, q.votes, 1)}>▲</button>
                  <span className="w-8 text-center font-mono font-bold" aria-label="net votes">{net}</span>
                  <button aria-label={`Vote down ${q.track.title}`} aria-pressed={mine === -1}
                    className={`${btn} px-2 ${mine === -1 ? 'bg-black text-white' : 'bg-white'}`} onClick={() => r.vote(q.id, q.votes, -1)}>▼</button>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {room && (
        <p className={`${label} mt-8`}>
          {room.listeners.length} listening: {room.listeners.map((l) => l.name).join(', ')}
        </p>
      )}
    </div>
  );
}

function AddTracks({ onAdd }: { onAdd: (t: Track) => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ tracks?: Track[]; error?: string; loading?: boolean }>({});
  const ctl = useRef<AbortController | undefined>(undefined);

  const run = (query: string) => {
    ctl.current?.abort();
    const c = (ctl.current = new AbortController());
    setRes((r) => ({ ...r, loading: true, error: undefined }));
    findTracks(query, c.signal)
      .then((tracks) => setRes({ tracks }))
      .catch((e) => { if (e.name !== 'AbortError') setRes({ error: e.message }); });
  };
  useEffect(() => {
    if (!q.trim()) { ctl.current?.abort(); setRes({}); return; }
    const t = setTimeout(() => run(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <section className={`${box} mt-6 p-4`} aria-label="Add songs">
      <form onSubmit={(e) => { e.preventDefault(); run(q); }}>
        <label className={label} htmlFor="q">Add a song: search, or paste a link</label>
        <input id="q" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off"
          placeholder="Search title or artist, or mock:… / …/track/…"
          className="mt-2 w-full border-[3px] border-black px-3 py-2 text-lg outline-none focus:bg-[#ffe500]/20" />
      </form>
      {res.error && (
        <div className="mt-3 flex items-center gap-3 border-[3px] border-black bg-[#ffd6d6] p-2" role="alert">
          <span>{res.error}</span>
          <button className={`${btn} ml-auto bg-white`} onClick={() => run(q)}>Retry</button>
        </div>
      )}
      <ul className={`mt-3 divide-y-[3px] divide-black ${res.loading ? 'opacity-50' : ''}`}>
        {res.tracks?.map((t) => (
          <li key={t.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate font-bold">{t.title}</p>
              <p className="truncate text-sm">{t.artist}</p>
            </div>
            <button className={`${btn} bg-[#ffe500]`} onClick={() => onAdd(t)} aria-label={`Add ${t.title}`}>Add</button>
          </li>
        ))}
        {res.tracks && !res.tracks.length && <li className="py-2 font-mono text-sm">No match.</li>}
      </ul>
    </section>
  );
}
