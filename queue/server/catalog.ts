import type { Track } from '../shared/aux-core';

/** Where tracks come from. Swap the mock for a real catalog by implementing this. */
export interface CatalogAdapter {
  search(query: string): Promise<Track[]>;
  get(id: string): Promise<Track | null>;
  /** A pasted link, or null when it is not one of this catalog's links. */
  resolveLink(link: string): Promise<Track | null>;
}

export class UpstreamError extends Error {}

/** Exponential backoff with full jitter: waits up to 200, 400, 800 ms between tries. */
export async function withRetry<T>(fn: () => Promise<T>,
  { tries = 4, baseMs = 200, maxMs = 2000, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)) } = {}): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < tries - 1) await sleep(Math.random() * Math.min(maxMs, baseMs * 2 ** i));
    }
  }
  throw last;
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
export const MOCK_TRACKS: Track[] = MOCK.map(([artist, title, sec, energy]) => ({
  id: (artist + '-' + title).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  artist, title, durationMs: sec * 1000, energy,
}));

/** Answers from MOCK_TRACKS. failRate makes calls fail on purpose, to show retries. */
export class MockCatalog implements CatalogAdapter {
  constructor(private opts: { failRate?: number; latencyMs?: number } = {}) {}
  private async upstream() {
    await new Promise((r) => setTimeout(r, this.opts.latencyMs ?? 120));
    if (Math.random() < (this.opts.failRate ?? 0)) throw new UpstreamError('mock catalog is down');
  }
  async search(query: string) {
    await this.upstream();
    const q = query.trim().toLowerCase();
    return MOCK_TRACKS.filter((t) => !q || (t.title + ' ' + t.artist).toLowerCase().includes(q)).slice(0, 12);
  }
  async get(id: string) {
    await this.upstream();
    return MOCK_TRACKS.find((t) => t.id === id) ?? null;
  }
  async resolveLink(link: string) {
    // accepts mock:<id> or any URL ending in /track/<id>
    const m = link.trim().match(/^mock:([a-z0-9-]+)$|\/track\/([a-z0-9-]+)\/?$/);
    return m ? this.get(m[1] ?? m[2]) : null;
  }
}
