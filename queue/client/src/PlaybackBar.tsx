import { useEffect, useRef, useState } from 'react';
import { syncAudioElement, type PlaybackState } from '../../shared/aux-core';

const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

/**
 * A playhead that runs on its own and is pulled back to the server's clock by
 * aux-core's syncAudioElement, which seeks only past 250 ms of drift.
 * The playhead is a plain object with the one field syncAudioElement reads and writes
 * (currentTime, in seconds), so the bar keeps the room's time even when nothing plays
 * here; YouTubePlayer holds the actual sound to the same clock.
 */
export function PlaybackBar({ sync, durationMs, serverOffset }:
  { sync: PlaybackState; durationMs: number; serverOffset: () => number }) {
  const head = useRef({ currentTime: 0, track: '', last: 0 });
  const [pos, setPos] = useState(0);
  const [seeks, setSeeks] = useState(0);

  useEffect(() => {
    let raf = 0, lastCheck = -Infinity;
    const asAudio = head.current as unknown as HTMLAudioElement;
    const frame = (t: number) => {
      const h = head.current;
      if (h.track !== sync.trackId) {
        h.track = sync.trackId;
        h.currentTime = 0;
        h.last = t;
        lastCheck = -Infinity; // a new song: the first sync below is its start, not a correction
      }
      h.currentTime += (t - h.last) / 1000;
      h.last = t;
      if (t - lastCheck > 1000) { // check drift once a second, not every frame
        const before = h.currentTime;
        syncAudioElement(asAudio, sync, serverOffset());
        if (h.currentTime !== before && lastCheck !== -Infinity) setSeeks((n) => n + 1);
        lastCheck = t;
      }
      setPos(Math.min(durationMs, h.currentTime * 1000));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [sync, durationMs, serverOffset]);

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
