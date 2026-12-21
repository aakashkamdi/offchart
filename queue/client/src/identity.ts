// No accounts: a random id and display name, kept in this browser.
const ADJ = ['Loud', 'Sleepy', 'Neon', 'Cosmic', 'Tiny', 'Brave', 'Fuzzy', 'Electric', 'Velvet', 'Rapid', 'Quiet', 'Golden'];
const NOUN = ['Otter', 'Tabla', 'Comet', 'Mango', 'Falcon', 'Bassline', 'Panda', 'Lantern', 'Rickshaw', 'Pixel', 'Tiger', 'Koel'];
const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)];

export function rid(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}

export function identity(): { id: string; name: string } {
  try {
    const saved = JSON.parse(localStorage.getItem('queue-me') ?? 'null');
    if (saved && typeof saved.id === 'string' && typeof saved.name === 'string') return saved;
  } catch { /* fall through to a new one */ }
  const me = { id: rid(), name: pick(ADJ) + ' ' + pick(NOUN) };
  try { localStorage.setItem('queue-me', JSON.stringify(me)); } catch { /* private mode: this tab only */ }
  return me;
}

export function newRoomCode(): string {
  return (pick(ADJ) + '-' + pick(NOUN)).toLowerCase() + '-' + Math.floor(10 + Math.random() * 90);
}
