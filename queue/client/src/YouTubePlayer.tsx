import { useEffect, useRef, useState } from 'react';
import { syncAudioElement, type PlaybackState } from '../../shared/aux-core';

// The few parts of YouTube's IFrame Player API used here.
type YTPlayer = {
  loadVideoById(o: { videoId: string; startSeconds: number }): void;
  getCurrentTime(): number; seekTo(s: number, allowSeekAhead: boolean): void;
  getPlayerState(): number; destroy(): void;
};
declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, o: object) => YTPlayer };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let api: Promise<void> | undefined;
const loadApi = () => (api ??= new Promise<void>((done, fail) => {
  window.onYouTubeIframeAPIReady = () => done();
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  s.onerror = () => { api = undefined; fail(new Error('YouTube did not load')); };
  document.head.append(s);
}));

const PLAYING = 1;

/**
 * Plays the room's song from YouTube on this device, held to the room's clock by the
 * same syncAudioElement the playhead uses: the player is wrapped so that reading
 * currentTime asks YouTube and setting it seeks. Off until the listener turns it on,
 * because browsers only allow sound after a tap, and a party wants one speaker, not ten.
 */
export function YouTubePlayer({ videoIds, sync, serverOffset }:
  { videoIds: string[]; sync: PlaybackState; serverOffset: () => number }) {
  const [on, setOn] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const loaded = useRef('');
  const [refused, setRefused] = useState(0); // videos of this song YouTube would not embed
  const videoId = videoIds[refused] ?? null;
  const expectedSec = () => (Date.now() + serverOffset() - sync.startedAtServerMs + sync.positionOffsetMs) / 1000;

  // create the player when turned on, and remove it when turned off
  useEffect(() => {
    if (!on) return;
    let gone = false;
    loadApi().then(() => {
      if (gone || !box.current) return;
      const el = document.createElement('div');
      box.current.replaceChildren(el);
      player.current = new window.YT!.Player(el, {
        width: '100%', height: '100%',
        playerVars: { autoplay: 1, controls: 0, disablekb: 1, playsinline: 1, rel: 0 },
        events: {
          onReady: () => { loaded.current = ''; setError(''); },
          // 100: gone, 101 and 150: its owner blocks embedding; try the next video
          onError: (e: { data: number }) => { if ([100, 101, 150].includes(e.data)) setRefused((n) => n + 1); },
        },
      });
    }, (e: Error) => { setError(e.message); setOn(false); });
    return () => { gone = true; player.current?.destroy(); player.current = null; loaded.current = ''; };
  }, [on]);

  useEffect(() => setRefused(0), [sync.trackId]);

  // load each new song at the room's position, then pull back past 250 ms of drift
  useEffect(() => {
    if (!on) return;
    const head = {
      get currentTime() { return player.current!.getCurrentTime(); },
      set currentTime(s: number) { player.current!.seekTo(s, true); },
    } as unknown as HTMLAudioElement;
    const tick = () => {
      const p = player.current;
      if (!p?.loadVideoById || !videoId) return;
      const key = sync.trackId + videoId;
      if (loaded.current !== key) { loaded.current = key; p.loadVideoById({ videoId, startSeconds: Math.max(0, expectedSec()) }); }
      else if (p.getPlayerState() === PLAYING) syncAudioElement(head, sync, serverOffset());
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [on, videoId, sync, serverOffset]);

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-3">
        <button className={`border border-line px-3 py-1.5 font-mono text-sm font-bold uppercase tracking-widest transition hover:border-acc hover:text-acc active:translate-y-[1px] ${on ? 'bg-panel' : 'btn-on'}`}
          aria-pressed={on} onClick={() => setOn(!on)}>{on ? 'Stop playing here' : 'Play here'}</button>
        <span className="text-sm">
          {error || (videoId ? 'Plays from YouTube, in step with everyone in the room.'
            : refused ? 'YouTube will not play this song here.' : 'No YouTube video for this song yet.')}
        </span>
      </div>
      {on && <div ref={box} className="mt-3 aspect-video w-full max-w-md border border-line bg-black" />}
    </div>
  );
}
