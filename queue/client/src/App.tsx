import { useState } from 'react';
import { ROOM_CODE } from '../../shared/protocol';
import { newRoomCode } from './identity';
import { Room } from './Room';

const box = 'border-[3px] border-black bg-white shadow-[5px_5px_0_0_#000]';
const btn = 'border-[3px] border-black px-4 py-2 font-bold uppercase tracking-wide active:translate-x-[2px] active:translate-y-[2px]';

export function App() {
  const m = location.pathname.match(/^\/room\/([^/]+)\/?$/);
  if (m) {
    const code = decodeURIComponent(m[1]).toLowerCase();
    if (ROOM_CODE.test(code)) return <Room code={code} />;
  }
  return <Home bad={!!m} />;
}

function Home({ bad }: { bad: boolean }) {
  const [code, setCode] = useState('');
  const go = (c: string) => { location.href = '/room/' + encodeURIComponent(c); };
  const ok = ROOM_CODE.test(code.trim().toLowerCase());
  return (
    <main className="mx-auto max-w-xl px-4 pt-20">
      <h1 className="text-6xl font-black tracking-tight">QUEUE</h1>
      <p className="mt-3 text-lg">One link. Everyone adds songs, votes them up or down, and votes to skip. No sign-up.</p>
      {bad && <p className={`${box} mt-6 bg-[#ffd6d6] p-3`}>That room code is not valid. Use 3 to 32 letters, digits or dashes.</p>}
      <button className={`${btn} ${box} mt-8 w-full bg-[#ffe500] py-4 text-xl`} onClick={() => go(newRoomCode())}>Start a room</button>
      <form className="mt-6 flex gap-3" onSubmit={(e) => { e.preventDefault(); if (ok) go(code.trim().toLowerCase()); }}>
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="or join: room code" aria-label="Room code"
          className="min-w-0 flex-1 border-[3px] border-black px-3 py-2 text-lg outline-none" />
        <button className={`${btn} bg-white disabled:opacity-40`} disabled={!ok}>Join</button>
      </form>
    </main>
  );
}
