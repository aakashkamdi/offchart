# offchart

Place-first music charts. Pick a place, get four lists.

- **Playing here now** - the Apple Music chart for that place, real positions.
- **Only here** - that chart minus the world list: the songs a place has to itself.
- **From here** - artists MusicBrainz places in that city or country, ranked by Deezer
  listeners, newest release first.
- **One line** - a single lyric line per track, linked. Never the full lyric.

Every list exports as a plain tracklist, a CSV with ISRC, and an m3u. Each track links
out to Apple Music and to Spotify.

## Artist gender

Every charting song is tagged with the gender MusicBrainz records for its credited
artists: `male`, `female`, or both (`female + male`). Each place page says which way its
chart leans, and the engine takes `male`, `female` or `both`, optionally `in <place>`.
A song is tagged `male` or `female` only when every artist on its credit is a person
recorded with that gender. Bands carry no gender in MusicBrainz and nothing is inferred
from a name, so a credit with a band or an unknown artist on it is left untagged and not
counted. This is who is on the chart, not who is listening: no free source publishes a
listener's gender. Check the logic with `python3 test_build.py`.

## Places

World, India, Pune, Mumbai, Delhi. World is computed: songs ranked by how many of the
16 tracked country charts they appear in.

## Data

| What | Source | Cost |
| --- | --- | --- |
| Country charts | Apple Marketing Tools RSS feed | free, no key |
| Track metadata, ISRC, artist listeners | Deezer public API | free, no key |
| Artist place and releases | MusicBrainz | free, no key |
| Lyric lines | LRCLIB | free, no key |

Nothing paid, no accounts, no API keys, no database. `build.py` is stdlib-only Python:
it fetches, computes and writes the site into `public/`. A scheduled GitHub Action runs
it daily, commits the snapshot under `data/`, and deploys `public/` to GitHub Pages.

## What does not exist

No city-level listening chart is published for any Indian city, free or paid, and no
state-level chart exists at all. City pages show the India-wide chart and say so. The
"only here" list on a city page is therefore the India chart's difference from the world
list, labelled as such. Nothing is fabricated to fill the gap.

Spotify links are search links: Spotify's API is not used anywhere in this project, and
its current developer terms require an owner with a paid subscription for anything
beyond a private personal app.

## Run it

```
python3 build.py            # full fetch
python3 build.py --cache    # reuse the last fetched responses
```

Then open `public/index.html`.

## Licence

MIT. See LICENSE.
