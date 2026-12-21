# Queue

A shared music queue for one room link, `/room/:code`. No accounts: each browser
gets a random name. Everyone adds songs, votes them up or down, and votes to skip.

```
queue/
  shared/aux-core.ts          the rules: state, scoring, fairness, skip consensus, drift sync (pure, no I/O)
  shared/protocol.ts          WebSocket messages, both directions
  server/catalog.ts           CatalogAdapter interface, mock catalog, withRetry (exponential backoff)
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

`MOCK_FAIL_RATE=0.5 npm start` makes the mock catalog fail half its calls, to show
the retries and the inline Retry button.

## The rules (`shared/aux-core.ts`)

`score = 2.0·netVotes + 0.4·recencyBoost − 3.0·recentArtistPenalty + 1.0·energyFit`

- `recencyBoost = 1 / (1 + ageMinutes / 10)`
- `recentArtistPenalty = (lastIndexInLast5Plays + 1) / 5`, 0 if not in the last 5.
  The last five plays are a window of five slots, oldest in slot 0 and newest in
  slot 4, so the artist who just played always costs 1.0, even with a short history.
- `energyFit = 1 − |energy − targetEnergy|`; a track with no energy counts as 0.5.
  `targetEnergy` is the mean energy of the last 3 plays, 0.5 before any play.
- Fairness: the 4th, 8th, 12th... play is the highest-scored song of the contributor
  who has waited longest, counted from when their last song started, or from their
  first waiting add if none of theirs has played.
- Skip when votes ≥ max(2, ceil(0.5 · activeListeners)). Only active listeners'
  votes count, so leaving takes your vote with you. With one listener a skip never
  passes, because the minimum is 2.
- Playback: the server sends `{ trackId, startedAtServerMs, positionOffsetMs }`.
  Clients estimate server time from ping round trips (the shortest of the last 8),
  compute `expectedPos = now − startedAt + offset`, and seek only past 250 ms.

## Offline and retries

- Every change carries a `msgId` and stays in the client's outbox until acked. It is
  resent after a reconnect, and the server handles each `msgId` once.
- Votes and skips show at once and roll back with a notice if the server refuses.
- The socket reconnects at 1, 2, 4 ... 30 s with jitter, and on the browser's
  `online` event; "Retry now" skips the wait.
- Catalog calls retry 4 times with backoff on the server. If they still fail, search
  shows the error with Retry, and a failed add keeps its row with Retry and Dismiss.

## Limits

- Rooms live in memory: a restart empties them. A Durable Object or a store would keep them.
- One process: two server instances do not share rooms.
- Identity is a random id in localStorage. Anyone can claim another id, so votes are
  as trustworthy as a show of hands.
- The mock catalog has no audio. The playhead is a clock, ready for an audio element.
