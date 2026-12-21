# cuts-worker

The vote and cut store behind `/tune`. A Cloudflare Worker in front of D1, on the free
plan. The site itself stays static: `build.py` reads `/cuts` at build time and writes the
result into `data/cuts.json`, so no page waits on this and a page never breaks when it is
down.

## What it holds

- `proposals` — a suggested start and end for one track, keyed by `artist|title`.
- `votes` — one row per browser per proposal. Proposing counts as agreeing.
- `cuts` — the proposals that reached five votes, which is the only thing the build reads.

A voter is a random string the browser makes up and keeps in its own storage. No names,
no accounts, no listening history, no IP addresses.

## Deploy

```
wrangler d1 create offchart-cuts          # put the id it prints into wrangler.toml
wrangler d1 execute offchart-cuts --remote --file=./schema.sql
wrangler deploy
```

Then set the Worker's URL on the build so the site knows where to send votes:

```
CUTS_WORKER=https://offchart-cuts.<account>.workers.dev python build.py
```

The GitHub Action passes the same value from a repository variable of the same name, so
the URL is not in the code. With it unset the build still works: it keeps the cuts already
committed, and `/tune` says plainly that voting is not connected.

## Endpoints

- `GET /cuts` — every accepted cut. The only endpoint the build calls.
- `GET /votes?keys=a,b,c` — how many agree on the open proposals for those tracks.
- `POST /propose` — `{key, entry, exit, voter}`. Records the vote, and settles the cut at five.
- `GET /health` — `{db:"ok"}`.

## The threshold

Five distinct voters. One browser cannot push a cut over the line by voting repeatedly,
because `votes` is keyed on `(proposal_id, voter)`. A newer proposal for the same track
replaces an older open one, so the queue never stacks rival ideas for the same song.
