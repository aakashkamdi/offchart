/** The first three video ids in a YouTube search page. */
export function topVideos(html: string): string[] {
  return [...new Set([...html.matchAll(/"videoRenderer":\{"videoId":"([\w-]{11})"/g)].map((m) => m[1]))].slice(0, 3);
}

/**
 * Videos to play a song with, best first: the top results of YouTube's public search page for
 * artist + title, the same lookup the charts build uses. Unofficial, with no key and
 * no promise it keeps working, so [] (no video) is a normal answer. The player
 * moves to the next one when YouTube refuses to embed a video (often official ones, by country).
 * shortcut: the first result can be a cover or a live take; YouTube's Data API with
 * a key would allow filtering by channel or length.
 */
export async function youtubeId(artist: string, title: string): Promise<string[]> {
  try {
    const res = await fetch('https://www.youtube.com/results?search_query=' + encodeURIComponent(`${artist} ${title}`),
      { headers: { 'accept-language': 'en' }, signal: AbortSignal.timeout(6000) });
    return res.ok ? topVideos(await res.text()) : [];
  } catch {
    return [];
  }
}
