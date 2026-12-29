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

Answers are kept in `data/gender.json`, so a daily run only asks MusicBrainz about
credits it has not seen, and asks again after a week where the answer was empty. To
correct a wrong tag, delete its line from that file.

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
| Party shelves | Deezer genre charts and artist top songs, ListenBrainz listening data | free, no key |
| 30 second previews | iTunes lookup; Deezer for shelf songs, asked for as they play | free, no key |
| YouTube video ids | YouTube's public search page | free, no key, unofficial |

Nothing paid, no accounts, no API keys, no database. `build.py` is stdlib-only Python:
it fetches, computes and writes the site into `public/`. A scheduled GitHub Action runs
it daily, commits the snapshot under `data/`, and deploys `public/` to GitHub Pages.

## Playlists in one click

- **Open as YouTube playlist** on every list: one link that YouTube turns into a
  playlist of up to 50 videos, which your own YouTube account can then save.
- **+** on every track, and **Add all** on every list, put songs in **My playlist** on
  the Playlists page. It is kept in the browser's local storage: no account, nothing
  uploaded. It opens on YouTube in one click too, or exports as a tracklist or m3u.
- The cover of a track plays its 30 second preview.

The YouTube id of a song is the first video on YouTube's public search page for its
artist and title. That is not an API: it can pick the wrong video, and it can stop
working, in which case the buttons simply do not appear. Ids are kept in
`data/youtube.json` so a daily run only looks up songs it has not seen.

There is no one-click save to Spotify or Apple Music. Both need a registered developer
app and a signed-in user, and this project has neither.

## Set

`/set/` lines up a set for a room from the day's charts. You pick whose charts
(World, India), what kind (the genre tags on those charts), from when (release
decade), a guest list (artists with more than one song there), how long, and whether
the biggest song opens or closes, or the set warms up, peaks and winds down. `web/set.js` then:

- pools the chosen charts, one entry per song, at its best chart position;
- keeps the kinds and decades you ticked;
- puts guest list songs first and the rest after, by chart position;
- never plays the same lead artist twice in a row while another song is left;
- for "Warm up, peak, wind down", keeps those songs and lines them up by energy, with
  the peak about two thirds in;
- shows the reason beside every song.

Energy is 1 to 10, worked out in `build.py` (`energy_of`) from Deezer's loudness and
tempo for the song. It is a rough estimate: Deezer has a tempo for about a quarter of the
songs, old recordings read low, and a song Deezer does not have sits in the middle.

**Play the set** plays each song's 30 second preview back to back, each fading into
the next over three seconds. No video plays on the page; "Play full" and "Open as
YouTube playlist" open the songs on YouTube. The picks live in the page address, so
the link can be shared; it rebuilds from that day's charts.

**Party screen** puts the same player full screen: two decks with their state, the
song large on a spinning record, a progress bar, a "booth" line that says what the
player is doing (starting, fading, skipping a song with no preview), Skip, Play full
(on YouTube) and Stop. "Request a song" puts any song on the charts or shelves next in
the set. There is no server, so requests come from this browser only, not guests' phones.

Shortcuts above the form ("Christmas party?", "Bollywood night?", "Tamil night?") fill
it in, and each shows only while its chart holds at least five songs of that kind.
Every chart page has a "Play as a set" button, and songs out in the 14 days before the
snapshot carry a "Just dropped" sticker. All motion is switched off for people whose
system asks for reduced motion.

Check the ordering with `node test_set.js`.

### Party shelves

`SHELVES` in `build.py` lists 14 shelves (Bollywood, Punjabi, Tamil, Telugu, Dance and so
on), about 1,250 songs in all. Tick any of them on the Set page, or open its ready-made
playlist under Playlists. Genre shelves are Deezer's own genre charts. The Indian ones are
the most played songs of a short list of artists, because Deezer has no chart for those
scenes; edit the list to change the shelf. "Most listened" is ListenBrainz's last month.

`data/deezer.json` keeps what Deezer said about each song, so a daily run asks only about
new ones; from nothing it takes about five minutes at Deezer's rate limit. If a source is
down, that shelf keeps yesterday's songs. Deezer's preview links stop working after 15
minutes, so the page asks Deezer for one as a song plays. The shelves use nothing from
`data/seed.json`.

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
