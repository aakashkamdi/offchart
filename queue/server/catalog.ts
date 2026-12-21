import type { CatalogAdapter, Track } from '../shared/aux-core';

export class UpstreamError extends Error {}

/** A catalog track: the queue's Track before anyone has added it. */
export type CatalogTrack = Omit<Track, 'addedBy' | 'addedAt'>;

/** CatalogAdapter only searches; adding by id or by pasted link also needs a lookup. */
export interface LookupCatalog extends CatalogAdapter {
  get(id: string): Promise<CatalogTrack | null>;
}

// Made-up artists and titles, so the demo plays nobody's real catalogue.
const MOCK: [string, string, number, number][] = [
  ['Neon Tiffin', 'Glass Monsoon', 214, 0.82], ['Neon Tiffin', 'Late Auto', 187, 0.64],
  ['Neon Tiffin', 'Chai at 4am', 241, 0.31], ['The Paper Kites Club', 'Rooftop Static', 199, 0.71],
  ['The Paper Kites Club', 'Slow Signal', 263, 0.28], ['Mira Dash', 'Overdrive Mehfil', 176, 0.93],
  ['Mira Dash', 'Holding Pattern', 222, 0.47], ['Mira Dash', 'Velvet Traffic', 205, 0.66],
  ['Bassline Babu', 'Dhol Machine', 168, 0.97], ['Bassline Babu', 'Ringroad', 192, 0.88],
  ['Lo Sun', 'Window Seat', 248, 0.22], ['Lo Sun', 'Sand Clock', 231, 0.35],
  ['Hexa Garden', 'Cyan Bloom', 210, 0.58], ['Hexa Garden', 'Moss Protocol', 284, 0.41],
  ['Kavya & The Loops', 'Echo Bazaar', 197, 0.76], ['Kavya & The Loops', 'Second Chorus', 183, 0.69],
  ['Static Prince', 'Fuse Box', 159, 0.91], ['Static Prince', 'Brightline', 201, 0.85],
  ['Orbit Rani', 'Satellite Heart', 236, 0.53], ['Orbit Rani', 'Low Orbit', 255, 0.38],
  ['Tin Roof Choir', 'Rain on Tin', 272, 0.18], ['Tin Roof Choir', 'Lantern Walk', 229, 0.26],
  ['Grid Sundar', 'Metro Lines', 188, 0.79], ['Grid Sundar', 'Platform 9', 174, 0.74],
];
export const MOCK_TRACKS: CatalogTrack[] = MOCK.map(([artist, title, sec, energy]) => ({
  id: (artist + '-' + title).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  artist, title, durationMs: sec * 1000, energy,
}));

/** Answers from MOCK_TRACKS. failRate makes calls fail on purpose, to show retries. */
export class MockCatalog implements LookupCatalog {
  constructor(private opts: { failRate?: number; latencyMs?: number } = {}) {}
  private async upstream() {
    await new Promise((r) => setTimeout(r, this.opts.latencyMs ?? 120));
    if (Math.random() < (this.opts.failRate ?? 0)) throw new UpstreamError('mock catalog is down');
  }
  async search(query: string): Promise<Track[]> {
    await this.upstream();
    const q = query.trim().toLowerCase();
    return MOCK_TRACKS.filter((t) => !q || (t.title + ' ' + t.artist).toLowerCase().includes(q))
      .slice(0, 12).map((t) => ({ ...t, addedBy: '', addedAt: 0 }));
  }
  async get(id: string) {
    await this.upstream();
    return MOCK_TRACKS.find((t) => t.id === id) ?? null;
  }
}

/** mock:<id>, or any URL ending in /track/<id> (a Deezer link); null when it is not a link at all. */
export function linkId(link: string): string | null {
  const m = link.trim().match(/^mock:([a-z0-9-]+)$|\/track\/([a-z0-9-]+)\/?(?:[?#].*)?$/);
  return m ? (m[1] ?? m[2]) : null;
}

type DeezerTrack = { id: number; title: string; duration: number; artist: { name: string } };
const asTrack = (t: DeezerTrack): CatalogTrack =>
  ({ id: String(t.id), title: t.title, artist: t.artist.name, durationMs: t.duration * 1000 });

/** Real songs from Deezer's free public API (no key). Energy is unknown, so the score uses 0.5. */
export class DeezerCatalog implements LookupCatalog {
  // search results are kept so that adding a song just found costs no second call
  // shortcut: one in-memory map cleared at 5000 songs, use an LRU if rooms get busy
  private seen = new Map<string, CatalogTrack>();
  constructor(private base = 'https://api.deezer.com') {}

  private async call(path: string): Promise<any> {
    const res = await fetch(this.base + path, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new UpstreamError(`deezer answered ${res.status}`);
    const body = await res.json();
    // Deezer reports errors with status 200; 800 means "no such track"
    if (body?.error) { if (body.error.code === 800) return null; throw new UpstreamError(body.error.message); }
    return body;
  }
  private keep(t: CatalogTrack) {
    if (this.seen.size >= 5000) this.seen.clear();
    this.seen.set(t.id, t);
    return t;
  }
  async search(query: string): Promise<Track[]> {
    const q = query.trim();
    if (!q) return [];
    const body = await this.call(`/search/track?limit=12&q=${encodeURIComponent(q)}`);
    return (body?.data ?? []).map((t: DeezerTrack) => ({ ...this.keep(asTrack(t)), addedBy: '', addedAt: 0 }));
  }
  async get(id: string) {
    if (!/^\d{1,15}$/.test(id)) return null;
    if (this.seen.has(id)) return this.seen.get(id)!;
    const t = await this.call(`/track/${id}`);
    return t?.id ? this.keep(asTrack(t)) : null;
  }
}
