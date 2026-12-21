import type { FoundTrack } from '../../shared/protocol';

/** Search or resolve a link. The server already retries the catalog with backoff;
 *  a failure that survives that is thrown, and the UI shows it with a retry button. */
export async function findTracks(input: string, signal?: AbortSignal): Promise<FoundTrack[]> {
  const link = /^(https?:\/\/|mock:)/i.test(input.trim());
  const url = link ? '/api/resolve?link=' + encodeURIComponent(input.trim()) : '/api/search?q=' + encodeURIComponent(input);
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new Error('You look offline. Check the connection and retry.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? 'Search failed');
  if (link && !body.tracks.length) throw new Error('That link is not a track this catalog knows');
  return body.tracks;
}
