import { useEffect, useRef, useState } from 'react';
import { expectedPosition, needsSeek, type PlaybackSync } from '../../shared/aux-core';

const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

/**
 * A local playhead that runs on its own and is pulled back to the server's clock
 * only when it is more than 250 ms off.
 * shortcut: the mock catalog has no audio, so the playhead is a clock; with real
 * audio, read audio.currentTime as `local` and set it on a seek.
 */
export function PlaybackBar({ sync, durationMs, serverNow }:
  { sync: PlaybackSync; durationMs: number; serverNow: () => number }) {
  const head = useRef({ pos: 0, at: 0, track: '' });
  const [pos, setPos] = useState(0);
  const [seeks, setSeeks] = useState(0);

  useEffect(() => {
    let raf = 0, lastCheck = 0;
    const frame = (t: number) => {
      const h = head.current;
      if (h.track !== sync.trackId) {
        h.track = sync.trackId;
        h.pos = expectedPosition(sync, serverNow());
        h.at = t;
      }
      const local = h.pos + (t - h.at);
      if (t - lastCheck > 1000) { // check drift once a second, not every frame
        lastCheck = t;
        const expected = expectedPosition(sync, serverNow());
        if (needsSeek(local, expected)) {
          h.pos = expected;
          h.at = t;
          setSeeks((n) => n + 1);
        }
      }
      setPos(Math.min(durationMs, h.pos + (t - h.at)));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [sync, durationMs, serverNow]);

  const pct = Math.min(100, (100 * pos) / durationMs);
  return (
    <div>
      <div className="h-5 border-[3px] border-black bg-white" role="progressbar"
        aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={Math.round(pos)} aria-label="Song progress">
        <div className="h-full bg-black" style={{ width: pct + '%' }} />
      </div>
      <div className="mt-1 flex justify-between font-mono text-xs">
        <span>{fmt(pos)}</span>
        <span title="Times this screen was pulled back to the room's clock">synced{seeks ? ` · ${seeks} correction${seeks > 1 ? 's' : ''}` : ''}</span>
        <span>{fmt(durationMs)}</span>
      </div>
    </div>
  );
}
