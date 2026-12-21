# Queue

A shared music queue for one room link, `/room/:code`. No accounts: each browser
gets a random name. Everyone adds songs, votes them up or down, and votes to skip.

```
queue/
  shared/aux-core.ts          the reference engine: scoring, fairness, skip consensus, drift sync, retry
  shared/protocol.ts          WebSocket messages, both directions
  server/catalog.ts           Deezer and mock catalogs behind CatalogAdapter, plus a get(id) for adds and links
  server/youtube.ts           finds YouTube videos for a song (public search page, no key)
  server/room.ts              the room actor: one per code, holds state, sockets and the song timer
  server/index.ts             HTTP (/api/search, /api/resolve, the built client) and the /ws wiring
  client/src/useRoom.ts       connection, reconnect with backoff, outbox, optimistic votes, clock offset
  client/src/Room.tsx         the room screen
  client/src/PlaybackBar.tsx  clock-synced playhead, seeks only past 250 ms drift
  client/src/App.tsx          home (start or join a room) and the /room/:code route
  test/                       the rules, a real server with two sockets, retry
```

## Run

```
npm install
npm run dev                  # vite on :5173, room server on :8787
npm test
npm run build && npm start   # one process on :8787
```

Songs come from Deezer's free public API (no key): search by title or artist, or paste a
`deezer.com/track/<id>` link. Deezer gives no energy value, so every song scores 0.5 on energy fit.

When a song is added, the server looks up its top three YouTube search results in the background.
**Play here** on the now-playing card plays the song from YouTube on that device, kept in step with
the room clock by the same `syncAudioElement` (it seeks only past 250 ms of drift). Each person
chooses, so a party can have one speaker. If YouTube refuses to embed a video, the player tries the next.

`CATALOG=mock npm start` uses 24 made-up songs instead (the tests do), and
`CATALOG=mock MOCK_FAIL_RATE=0.5 npm start` fails half their calls, to show the retries and the
inline Retry button.

## The rules (`shared/aux-core.ts`)

`shared/aux-core.ts` is the reference engine, `AuxRoomEngine`, used as given. The
server keeps one engine per room and adds only what the engine leaves to its host:
sockets, names, the timer that ends each song, and handling each message once.

`score = 2.0·netVotes + 0.4·recencyBoost − 3.0·recentArtistPenalty + 1.0·energyFit`

- `netVotes`: up minus down. Adding a song counts as the adder's up vote.
- `recencyBoost = 1 / (1 + ageMinutes / 10)`
- `recentArtistPenalty = (lastIndexInLast5Plays + 1) / 5` over the last five
  finished songs, oldest first.
- `energyFit = 1 − |energy − 0.7|`, or 0.5 for a track with no energy.
- Every 4th pick goes to the contributor whose last song finished longest ago
  (never played counts as longest), their highest-scored song.
- Skip at max(2, ceil(0.5 · listeners)), one vote per listener per song; leaving
  drops your vote. With one listener a skip never passes.
- Playback: the server sends `{ trackId, startedAtServerMs, positionOffsetMs }`;
  the client's `syncAudioElement` seeks only past 250 ms of drift. The client
  estimates the server clock from ping round trips (the shortest of the last 8).

What the room adds around the engine:

- Each add gets its own `Track.id` (the client's item id). The engine finds, votes on
  and removes entries by `Track.id`, so two entries sharing an id would share votes
  and leave the queue together. The same song twice is refused.
- A skip vote names the song it is for, so a late vote cannot skip the next song.
- When a listener leaves, the room checks the skip count again; the engine checks it
  only on a new vote.

## Offline and retries

- Every change carries a `msgId` and stays in the client's outbox until acked. It is
  resent after a reconnect, and the server handles each `msgId` once.
- Votes and skips show at once and roll back with a notice if the server refuses.
- The socket reconnects at 1, 2, 4 ... 30 s with jitter, and on the browser's
  `online` event; "Retry now" skips the wait.
- Catalog calls go through `withRetry` (3 tries, 400/800/1600 ms) on the server. If they still fail, search
  shows the error with Retry, and a failed add keeps its row with Retry and Dismiss.

## Limits

- Rooms live in memory: a restart empties them. A Durable Object or a store would keep them.
- One process: two server instances do not share rooms.
- Identity is a random id in localStorage. Anyone can claim another id, so votes are
  as trustworthy as a show of hands.
- Video lookup reads YouTube's public search page: unofficial, no key, and it can stop working. The
  first result can be a cover or a live take, and a video's length can differ from the song's, so a
  long intro may be cut off when the room moves on.
- The browser needs a tap before sound, so nobody hears anything until they press Play here.
- Deezer allows about 50 calls per 5 seconds per server; past that, search shows Retry.
