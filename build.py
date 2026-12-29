#!/usr/bin/env python3
"""
Offchart - place-first music charts.

Stdlib only. Fetches free, keyless sources, computes four lists per place,
writes a static site into public/ plus export files (txt, csv, m3u).

Sources
  Apple Marketing Tools RSS   country charts (free, no key)
  Deezer public API           ISRC + artist listener counts (free, no key)
  MusicBrainz                 artists by area, latest release (free, no key)
  LRCLIB                      one lyric line (free, no key)
  iTunes lookup               30 second previews (free, no key)
  YouTube search page         video ids, unofficial: a public page, not an API
"""

import functools
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.abspath(__file__))
PUB = os.path.join(ROOT, "public")
DATA = os.path.join(ROOT, "data")
CACHE = os.path.join(ROOT, ".cache")
WEB = os.path.join(ROOT, "web")

UA = "offchart/1.0 (chart aggregator; offchart@users.noreply.github.com)"
USE_CACHE = "--cache" in sys.argv

# Countries we read a chart from. The world list is computed across all of them.
COUNTRIES = [
    ("us", "United States"), ("gb", "United Kingdom"), ("ca", "Canada"),
    ("au", "Australia"), ("de", "Germany"), ("fr", "France"), ("es", "Spain"),
    ("it", "Italy"), ("br", "Brazil"), ("mx", "Mexico"), ("jp", "Japan"),
    ("kr", "South Korea"), ("id", "Indonesia"), ("ng", "Nigeria"),
    ("za", "South Africa"), ("in", "India"),
]

MB = {
    "india": "d31a9a15-537f-3669-ad53-25753ddd2772",
    "pune": "b8c7dbf2-3b35-46ab-b2ec-3e8b7934ef55",
    "mumbai": "e24de96f-81de-4021-8af3-1b656b6b1e42",
    "delhi": "ae724c3f-35ab-41f6-aa97-07c63f778fca",
}

PLACES = [
    {"slug": "world", "name": "World", "kind": "world"},
    {"slug": "india", "name": "India", "kind": "country", "cc": "in"},
    {"slug": "pune", "name": "Pune", "kind": "city"},
    {"slug": "mumbai", "name": "Mumbai", "kind": "city"},
    {"slug": "delhi", "name": "Delhi", "kind": "city"},
]

NOW = datetime.now(timezone.utc)
FAILED = []  # urls given up on this run, so nothing built on a failed fetch is remembered


# ---------------------------------------------------------------- fetching

def _cache_path(url):
    key = re.sub(r"[^a-zA-Z0-9]+", "_", url)[-120:]
    return os.path.join(CACHE, key + ".json")


def get_json(url, headers=None, tries=4, timeout=35, polite=0.0, parse=json.loads):
    if USE_CACHE:
        p = _cache_path(url)
        if os.path.exists(p):
            try:
                with open(p, encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                pass
    hdrs = {"User-Agent": UA, "Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    last = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read().decode("utf-8", "replace")
            data = parse(body)
            if USE_CACHE:
                os.makedirs(CACHE, exist_ok=True)
                with open(_cache_path(url), "w", encoding="utf-8") as f:
                    json.dump(data, f)
            if polite:
                time.sleep(polite)
            return data
        except Exception as e:  # noqa: BLE001 - any transport error is retryable here
            last = e
            time.sleep(min(12, 2.5 * (attempt + 1)))
    log("  ! failed: %s (%s)" % (url, last))
    FAILED.append(url)
    return None


def log(msg):
    print(msg, flush=True)


def pmap(fn, items, workers=8):
    """Run fn over items in a small thread pool, keeping input order."""
    items = list(items)
    if not items:
        return []
    with ThreadPoolExecutor(max_workers=workers) as ex:
        return list(ex.map(fn, items))


# ---------------------------------------------------------------- helpers

def norm(s):
    s = unicodedata.normalize("NFKD", s or "").lower()
    s = re.sub(r"\s*\(feat[^)]*\)|\s*\[[^\]]*\]", " ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def song_key(artist, title):
    return norm(artist) + "|" + norm(title)


def art(url, size=200):
    if not url:
        return ""
    return re.sub(r"/\d+x\d+bb\.(jpg|png)$", "/%dx%dbb.\\1" % (size, size), url)


def spotify_search(artist, title):
    q = urllib.parse.quote("%s %s" % (artist, title))
    return "https://open.spotify.com/search/" + q


def esc(s):
    return (str(s or "")
            .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


# ---------------------------------------------------------------- charts

def fetch_charts():
    charts = {}

    def one(item):
        cc, name = item
        url = ("https://rss.applemarketingtools.com/api/v2/%s/music/"
               "most-played/50/songs.json" % cc)
        return cc, name, get_json(url)

    for cc, name, d in pmap(one, COUNTRIES, workers=6):
        rows = []
        if d and d.get("feed"):
            for i, s in enumerate(d["feed"].get("results", []), start=1):
                rows.append({
                    "rank": i,
                    "title": s.get("name", ""),
                    "artist": s.get("artistName", ""),
                    "apple_id": str(s.get("id", "")),
                    "apple_url": s.get("url", ""),
                    "artwork": art(s.get("artworkUrl100", "")),
                    "genre": (s.get("genres") or [{}])[0].get("name", ""),
                    "released": s.get("releaseDate", ""),
                    "album": "",
                })
        charts[cc] = {"country": name, "updated": (d or {}).get("feed", {}).get("updated", ""),
                      "songs": rows}
        log("chart %s: %d songs" % (cc, len(rows)))
    return charts


def world_list(charts):
    """Rank songs by how many of the tracked countries they chart in, then by best position."""
    songs = {}
    for cc, _ in COUNTRIES:
        for s in charts.get(cc, {}).get("songs", []):
            k = song_key(s["artist"], s["title"])
            e = songs.setdefault(k, {"song": s, "countries": {}, "best": 999})
            e["countries"][cc] = s["rank"]
            e["best"] = min(e["best"], s["rank"])
    rows = []
    for k, e in songs.items():
        rows.append({
            "key": k,
            "song": e["song"],
            "countries": e["countries"],
            "n": len(e["countries"]),
            "best": e["best"],
        })
    rows.sort(key=lambda r: (-r["n"], r["best"]))
    for i, r in enumerate(rows, start=1):
        r["rank"] = i
    return rows


def only_one_place(world_rows):
    return [r for r in world_rows if r["n"] == 1][:20]


# ---------------------------------------------------------------- enrichment

def deezer_get(url, polite=0.0):
    """Deezer answers a call over its quota (50 in 5 seconds) with an error body, so wait and ask again."""
    for _ in range(3):
        d = get_json(url, tries=2, polite=polite)
        if not (isinstance(d, dict) and (d.get("error") or {}).get("code") == 4):
            return d if isinstance(d, dict) else {}
        time.sleep(2)
    return {}


def deezer_track(artist, title):
    # Deezer's exact search often comes back empty for a song it has, so ask again in
    # plain words: the lead artist and the title without its brackets. That search is
    # loose, so its answer must also carry the lead artist's name.
    lead = re.split(r",\s+|\s+&\s+", artist)[0]
    plain = re.sub(r"\s*[(\[].*$", "", title) or title
    exact = 'artist:"%s" track:"%s"' % (artist.replace('"', ""), title.replace('"', ""))
    for q, want, who in ((exact, title, ""), ("%s %s" % (lead, plain), plain, lead)):
        if q != exact and not (norm(want) and norm(who)):
            break  # a name or title we cannot compare, such as one not in Latin script
        d = deezer_get("https://api.deezer.com/search?" + urllib.parse.urlencode({"q": q, "limit": 3}))
        # an exact title before a longer one, so the song wins over its remix
        for t in sorted(d.get("data", []) or [], key=lambda t: norm(t.get("title", "")) != norm(want)):
            if norm(want) in norm(t.get("title", "")) and \
                    norm(who) in norm((t.get("artist") or {}).get("name", "")):
                return {
                    "isrc": t.get("isrc") or "",
                    "deezer": t.get("link") or "",
                    "album": (t.get("album") or {}).get("title", ""),
                }
    return {"isrc": "", "deezer": "", "album": ""}


def energy_of(bpm, gain):
    """1 (quiet and slow) to 10 (loud and fast) from Deezer's tempo and loudness; 0 if unknown.

    shortcut: a rough stand-in for how a song feels. Loudness follows the mastering era,
    so old recordings read low, and Deezer has a tempo for only about a quarter of the songs.
    Upgrade when a free source gives a real energy figure."""
    if gain is None:
        return 0
    loud = min(1.0, max(0.0, (gain + 18) / 12))  # -18 dB is a quiet old record, -6 a loud new one
    if not bpm:
        return round(1 + 9 * loud)
    while bpm < 80:  # half-time and double-time readings are the same beat
        bpm *= 2
    while bpm > 160:
        bpm /= 2
    return round(1 + 9 * (loud + (bpm - 80) / 80) / 2)


def deezer_energy(link):
    d = deezer_get("https://api.deezer.com/track/" + link.rsplit("/", 1)[-1]) if link else {}
    return {"bpm": d.get("bpm") or 0, "energy": energy_of(d.get("bpm"), d.get("gain"))}


# ---------------------------------------------------------------- the party shelves
# More songs than two charts hold, from public APIs that need no key: Deezer's genre
# charts, the most played songs of a few artists where Deezer has no chart for the scene,
# and ListenBrainz's open listening data. Nothing here comes from data/seed.json.
SHELVES = [
    ("bollywood", "Bollywood", ["Arijit Singh", "Pritam", "Shreya Ghoshal", "Vishal-Shekhar", "A.R. Rahman",
                                "Badshah", "Neha Kakkar", "Sachin-Jigar", "Amit Trivedi", "Mika Singh",
                                "Sunidhi Chauhan", "Yo Yo Honey Singh"]),
    ("punjabi", "Punjabi", ["Diljit Dosanjh", "Karan Aujla", "AP Dhillon", "Sidhu Moose Wala", "Guru Randhawa",
                            "Shubh", "Jazzy B", "Harrdy Sandhu", "Ammy Virk", "Daler Mehndi", "Jasmine Sandlas"]),
    ("tamil", "Tamil", ["Anirudh Ravichander", "Yuvan Shankar Raja", "Harris Jayaraj", "Santhosh Narayanan",
                        "Sai Abhyankkar", "G. V. Prakash", "Hiphop Tamizha", "Vijay Antony", "D. Imman"]),
    ("telugu", "Telugu", ["Devi Sri Prasad", "Thaman S", "Mickey J. Meyer", "M.M. Keeravani",
                          "Anurag Kulkarni", "Ram Miriyala", "Mangli"]),
    ("dance", "Dance", 113), ("electro", "Electro", 106), ("pop", "Pop", 132),
    ("hiphop", "Hip-hop", 116), ("rnb", "R&B", 165), ("reggaeton", "Reggaeton", 122),
    ("afro", "Afro", 2), ("kpop", "K-pop and Asian", 16), ("rock", "Rock", 152),
    ("listened", "Most listened", "listenbrainz"),
]
TRACKS = os.path.join(DATA, "deezer.json")          # what Deezer said about each song, kept between runs
CATALOGUE = os.path.join(PUB, "data", "catalogue.json")


def shelf_ids(source):
    """Deezer track ids for one shelf, most played first."""
    if source == "listenbrainz":
        d = get_json("https://api.listenbrainz.org/1/stats/sitewide/recordings?range=month&count=100", tries=2)
        rows = ((d or {}).get("payload") or {}).get("recordings") or []
        found = pmap(lambda r: deezer_track(r.get("artist_name", ""), r.get("track_name", "")), rows, workers=3)
        return [f["deezer"].rsplit("/", 1)[-1] for f in found if f["deezer"]]
    if isinstance(source, int):
        tracks = deezer_get("https://api.deezer.com/chart/%d/tracks?limit=100" % source).get("data") or []
        return [str(t["id"]) for t in tracks]
    tracks = {}
    for a in filter(None, pmap(deezer_artist, source, workers=3)):
        top = deezer_get("https://api.deezer.com/artist/%s/top?limit=15" % a["url"].rsplit("/", 1)[-1])
        tracks.update({str(t["id"]): t.get("rank") or 0 for t in top.get("data") or []})
    return sorted(tracks, key=lambda i: -tracks[i])


def deezer_record(tid):
    """One song as the site shows it, or None. The preview is a token, not a link: Deezer's
    preview links stop working after 15 minutes, so web/app.js asks for one when it plays."""
    d = deezer_get("https://api.deezer.com/track/" + tid, polite=0.3)
    if not d.get("title") or not d.get("preview"):
        return None
    who = list(dict.fromkeys(c["name"] for c in d.get("contributors") or [d["artist"]]))  # Deezer repeats some
    return {"title": d["title"], "artist": " & ".join(filter(None, [", ".join(who[:-1]), who[-1]])),
            "artwork": (d.get("album") or {}).get("cover_medium") or "", "preview": "deezer:" + tid,
            "deezer": d.get("link") or "", "isrc": d.get("isrc") or "", "released": d.get("release_date") or "",
            "album": (d.get("album") or {}).get("title") or "", "energy": energy_of(d.get("bpm"), d.get("gain"))}


def shelve(records, name, limit=100, per_artist=8):
    """Drop repeats of a song, cap each lead artist, number what is left."""
    out, seen, lead = [], set(), {}
    for r in filter(None, records):
        k, who = song_key(r["artist"], r["title"]), re.split(r",\s+|\s+&\s+", r["artist"])[0]
        if k in seen or lead.get(who, 0) >= per_artist or len(out) == limit:
            continue
        seen.add(k)
        lead[who] = lead.get(who, 0) + 1
        out.append(dict(r, genre=name, rank=len(out) + 1, spotify=spotify_search(r["artist"], r["title"])))
    return out


def load_catalogue():
    if not os.path.exists(CATALOGUE):
        return []
    with open(CATALOGUE, encoding="utf-8") as f:
        return json.load(f)["shelves"]


def build_catalogue():
    known = {}
    if os.path.exists(TRACKS):
        with open(TRACKS, encoding="utf-8") as f:
            known = json.load(f)
    old = {s["slug"]: s for s in load_catalogue()}
    ids = {slug: shelf_ids(source) for slug, _, source in SHELVES}
    new = sorted({i for v in ids.values() for i in v} - set(known))
    log("party shelves: %d new songs to ask Deezer about" % len(new))
    # three at a time with a pause each keeps under Deezer's 50 calls in 5 seconds
    known.update({i: r for i, r in zip(new, pmap(deezer_record, new, workers=3)) if r})
    shelves = []
    for slug, name, _ in SHELVES:
        songs = shelve([known.get(i) for i in ids[slug]], name)
        if len(songs) >= 20:
            shelves.append({"slug": slug, "name": name, "songs": songs})
        elif slug in old:  # the source was down today: yesterday's shelf beats an empty one
            log("  ! shelf %s: only %d songs, keeping the last one" % (slug, len(songs)))
            shelves.append(old[slug])
    used = {s["preview"].split(":")[1] for sh in shelves for s in sh["songs"]} | {i for v in ids.values() for i in v}
    with open(TRACKS, "w", encoding="utf-8") as f:
        json.dump({i: r for i, r in sorted(known.items()) if i in used}, f, ensure_ascii=False, indent=0)
    with open(CATALOGUE, "w", encoding="utf-8") as f:
        json.dump({"generated": NOW.isoformat(timespec="seconds"), "shelves": shelves}, f,
                  ensure_ascii=False, separators=(",", ":"))
    log("party shelves: %s" % ", ".join("%s %d" % (s["slug"], len(s["songs"])) for s in shelves))


def shelf_playlists(shelves):
    """A ready-made playlist per shelf: its 30 most played songs, two per lead artist."""
    sources = {slug: source for slug, _, source in SHELVES}
    return [{"slug": "party-" + s["slug"], "title": s["name"] + " party", "place": "Party shelf", "shelf": s["slug"],
             "why": ("The most played songs of the last month on ListenBrainz, an open listening log, where Deezer has them."
                     if s["slug"] == "listened" else "From Deezer's %s, at most two per artist." % (
                         "%s chart" % s["name"] if isinstance(sources[s["slug"]], int)
                         else "most played songs by %d %s artists we picked" % (len(sources[s["slug"]]), s["name"]))),
             "songs": shelve(s["songs"], s["name"], 30, 2)} for s in shelves]


def lrclib_line(artist, title):
    params = {"track_name": title, "artist_name": artist}
    url = "https://lrclib.net/api/search?" + urllib.parse.urlencode(params)
    d = get_json(url, tries=2, polite=0.2)
    if not isinstance(d, list):
        return None
    for rec in d:
        plain = rec.get("plainLyrics") or ""
        if not plain.strip():
            continue
        lines = [l.strip() for l in plain.splitlines() if l.strip()]
        bad = ("के बोल", "lyrics", "lyric", "song:", "song :", "read more",
               "all rights", "copyright", "www.", "http")
        clean = [l for l in lines
                 if not any(b in l.lower() for b in bad)
                 and not re.match(r"^[\[(]", l)
                 and not re.search(r'"[^"]*"\s*(के बोल|lyrics)', l)]
        lines = clean or lines
        pick = ""
        for l in lines:
            if 30 <= len(l) <= 92:
                pick = l
                break
        if not pick:
            pick = max(lines, key=len)
        if len(pick) > 110:
            pick = pick[:107].rstrip() + "..."
        if not pick:
            continue
        return {"line": pick, "track": rec.get("trackName", title),
                "artist": rec.get("artistName", artist),
                "instrumental": bool(rec.get("instrumental"))}
    return None


def itunes_previews(songs):
    """A 30 second preview per song: one batched iTunes lookup per storefront."""
    by_cc = {}
    for s in songs:
        m = re.search(r"music\.apple\.com/(\w\w)/", s.get("apple_url", ""))
        if m and s.get("apple_id"):
            by_cc.setdefault(m.group(1), []).append(s)
    for cc, group in by_cc.items():
        d = get_json("https://itunes.apple.com/lookup?id=%s&country=%s"
                     % (",".join(s["apple_id"] for s in group), cc), tries=2)
        got = {str(r.get("trackId")): r for r in (d or {}).get("results", [])}
        for s in group:
            s["preview"] = got.get(s["apple_id"], {}).get("previewUrl", "")


def yt_first_video(html):
    m = re.search(r'"videoRenderer":\{"videoId":"([\w-]{11})"', html)
    return m.group(1) if m else ""


def youtube_id(artist, title):
    """The first video YouTube's public search page returns for artist + title.
    Unofficial: no key and no promise it keeps working, so an empty answer is normal."""
    url = "https://www.youtube.com/results?" + urllib.parse.urlencode(
        {"search_query": "%s %s" % (artist, title)})
    return get_json(url, tries=2, polite=1.0, parse=yt_first_video) or ""


# ---------------------------------------------------------------- cuts
# Hook cuts: where a track should start and stop so it lands on the part people
# wait for. Derived from LRCLIB's synced lyrics, which time every sung line.
# Nothing here is copied from another site: the lines come from LRCLIB and the
# rule below is ours. A track we cannot place confidently gets no cut at all and
# goes to the correction queue on /tune, where listeners vote on it.

CUTS = os.path.join(DATA, "cuts.json")
CUT_TARGET = 56        # seconds of song a cut should hold, about a minute
CUT_MIN = 30           # a window shorter than this is not a cut
CUT_LEAD = 3           # do not start on the first breath of the track


def lrclib_synced(artist, title):
    """Synced lyric lines for a track, timed, or None.

    LRCLIB is free and keyless. A miss here is normal: the track has no timed
    lyrics in their database, and we say so rather than guessing a position."""
    url = "https://lrclib.net/api/search?" + urllib.parse.urlencode(
        {"track_name": title, "artist_name": artist})
    d = get_json(url, tries=3, polite=0.4)
    if d is None:
        # a failed fetch is not the same as "no lyrics": leave the track alone and
        # ask again next run rather than marking it unsure for good
        return {"status": "failed"}
    if not isinstance(d, list):
        return {"status": "none"}
    best = None
    for rec in d:
        s = rec.get("syncedLyrics") or ""
        if rec.get("instrumental"):
            continue
        lines = []
        for m in re.finditer(r"\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)", s):
            text = m.group(3).strip()
            if not text or text.startswith("["):
                continue
            lines.append((int(m.group(1)) * 60 + float(m.group(2)), text))
        lines.sort(key=lambda x: x[0])
        if len(lines) >= 6 and (best is None or len(lines) > len(best["lines"])):
            best = {"status": "ok", "lines": lines, "duration": rec.get("duration") or 0,
                    "track": rec.get("trackName", title), "artist": rec.get("artistName", artist)}
    return best or {"status": "none"}


def _line_id(text):
    """A line reduced to something comparable, so a chorus matches itself."""
    t = unicodedata.normalize("NFKD", text or "").lower()
    t = re.sub(r"[^\w\s]", " ", t, flags=re.UNICODE)
    return re.sub(r"\s+", " ", t).strip()


def pick_cut(lines, duration):
    """Entry and exit for one track, or a reason we will not place it.

    The hook is the line the song keeps coming back to: the one whose text repeats
    most. Its first appearance, once past the opening bar, is where the track
    starts. The exit is the start of the first line at or past a minute of song,
    so the cut ends on a phrase rather than mid-word."""
    if not lines:
        return {"unsure": True, "why": "no synced lyrics"}
    if not duration or not (45 <= duration <= 900):
        return {"unsure": True, "why": "no usable duration"}

    seen = {}
    for t, text in lines:
        k = _line_id(text)
        if len(k) < 8:          # "oh", "yeah", ad libs, do not make a hook
            continue
        seen.setdefault(k, []).append(t)
    if not seen:
        return {"unsure": True, "why": "no usable lyric lines"}

    # the most repeated line is the chorus; ties go to the one that comes first
    best_key, best_at = None, []
    for k, at in seen.items():
        if len(at) >= 2 and (best_key is None or len(at) > len(best_at)
                             or (len(at) == len(best_at) and at[0] < best_at[0])):
            best_key, best_at = k, at
    if best_key is None:
        return {"unsure": True, "why": "nothing repeats, so no hook to find"}

    entry = min(t for t in best_at if t >= CUT_LEAD) if any(
        t >= CUT_LEAD for t in best_at) else best_at[0]
    if entry < CUT_LEAD:
        return {"unsure": True, "why": "hook starts before the track does"}

    # end on the last line that begins inside the target window
    target = min(duration - 2, entry + CUT_TARGET)
    inside = [t for t, _ in lines if entry + CUT_MIN <= t <= target]
    exit_at = round(max(inside)) if inside else round(target)
    if exit_at - entry < CUT_MIN:
        return {"unsure": True, "why": "the hook runs too short to cut"}

    confidence = "high" if (len(best_at) >= 3 and len(lines) >= 12) else "medium"
    return {"unsure": False, "entry": int(round(entry)), "exit": int(exit_at),
            "confidence": confidence, "hook_repeats": len(best_at),
            "lines": len(lines), "why": ""}


def load_cuts():
    if os.path.exists(CUTS):
        with open(CUTS, encoding="utf-8") as f:
            return json.load(f)
    return {}


def worker_cuts(base):
    """Accepted cuts from the vote store, if it is reachable.

    The site is static: this runs at build time only. If the Worker is down or slow
    the build keeps the cuts already committed, so a page never breaks over it."""
    if not base:
        return {}
    try:
        d = get_json(base.rstrip("/") + "/cuts", tries=1, timeout=10)
    except Exception as e:
        log("cuts worker unreachable (%s), keeping the committed cuts" % e)
        return {}
    out = {}
    for k, v in (d or {}).get("cuts", {}).items():
        if isinstance(v, dict) and isinstance(v.get("entry"), (int, float)):
            out[k] = v
    log("cuts worker: %d accepted cuts" % len(out))
    return out


# ---------------------------------------------------------------- party catalogue
# A party catalogue of our own: the one-time seed, the charts, and the mashups and
# mixes that only exist on YouTube. Mashups never show up on a chart feed, so they
# are found by search and kept in data/mashups.json between runs.

SEED = os.path.join(DATA, "seed.json")
MASH = os.path.join(DATA, "mashups.json")
WORKER = os.environ.get("CUTS_WORKER", "")

# Indian first, then the rest of the world. Kept short on purpose: each query is one
# page of YouTube results, and the point is a starter shelf the crowd can extend.
MASH_QUERIES = [
    "punjabi mashup", "bollywood party mashup", "hindi remix mashup",
    "punjabi party mix dj", "bollywood dj remix party", "tamil kuthu mashup",
    "telugu mass mashup", "marathi party mashup", "gujarati garba mashup",
    "bhojpuri party mashup", "hindi party mashup 2026", "punjabi mashup 2026",
    "party mashup", "throwback party mashup", "hip hop party mix",
]


def load_seed():
    """The one-time seed, keyed the same way as everything else in this build."""
    if not os.path.exists(SEED):
        return {}
    with open(SEED, encoding="utf-8") as f:
        raw = json.load(f)
    out = {}
    for sid, s in (raw.get("songs") or {}).items():
        if not s.get("title") or not s.get("artist"):
            continue
        out[song_key(s["artist"], s["title"])] = {
            "id": sid, "title": s["title"], "artist": s["artist"],
            "youtube": (s.get("youtube_ids") or [""])[0],
            "duration": s.get("duration_sec") or 0,
            "entry": s.get("entry_sec"), "exit": s.get("exit_sec"),
            "unsure": bool(s.get("unsure")), "language": s.get("language") or "",
            "subtype": s.get("subtype") or "", "energy": s.get("energy") or 0,
            "era": s.get("era") or "", "style": s.get("style") or "",
            "tags": s.get("tags") or [], "heat": s.get("heat") or [],
            "source": "seed",
        }
    return out


def _yt_text(raw):
    """Undo the JSON escaping YouTube puts inside its own page."""
    def sub(m):
        try:
            return chr(int(m.group(1), 16))
        except Exception:
            return m.group(0)
    raw = re.sub(r"\\u([0-9a-fA-F]{4})", sub, raw)
    return raw.replace('\\"', '"').replace("\\\\", "\\").strip()


def yt_search_items(html):
    """Video id, title, channel and length from a YouTube results page."""
    out = []
    for part in html.split('"videoRenderer":{')[1:]:
        chunk = part[:3000]
        v = re.search(r'"videoId":"([\w-]{11})"', chunk)
        if not v:
            continue
        t = re.search(r'"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"', chunk)
        ch = re.search(r'"ownerText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"', chunk)
        ln = re.search(r'"simpleText":"(\d+:\d+(?::\d+)?)"', chunk)
        secs = 0
        if ln:
            for p in [int(x) for x in ln.group(1).split(":")]:
                secs = secs * 60 + p
        if not t:
            continue
        out.append({"video": v.group(1), "title": _yt_text(t.group(1)),
                    "channel": _yt_text(ch.group(1)) if ch else "", "duration": secs})
    return out


def split_title(raw):
    """A YouTube title is usually 'Artist - Song' or 'Song | Artist'. Try both."""
    for sep in (" - ", " \u2013 ", " | ", " by "):
        if sep in raw:
            a, _, b = raw.partition(sep)
            if a.strip() and b.strip():
                return b.strip(), a.strip()
    return raw.strip(), ""


def fetch_mashups(known_videos):
    """Mashups and party mixes, found on YouTube and cached between runs.

    A mashup has no released track behind it, so it never reaches the charts and
    LRCLIB has no lyrics for it. That is why these carry a default start and are
    marked unsure from the first build: the crowd queue is the only thing that can
    place them honestly."""
    cache = {}
    if os.path.exists(MASH):
        with open(MASH, encoding="utf-8") as f:
            cache = json.load(f)
    new = 0
    for q in MASH_QUERIES:
        if q in cache:
            continue
        url = "https://www.youtube.com/results?" + urllib.parse.urlencode({"search_query": q})
        items = get_json(url, tries=2, polite=0.8, parse=yt_search_items) or []
        cache[q] = [i for i in items if i.get("video") and 60 <= (i.get("duration") or 0) <= 900][:20]
        new += len(cache[q])
        log("  mashups: %-28s %d" % (q, len(cache[q])))
    with open(MASH, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, indent=1)
    out = {}
    seen = set(known_videos)
    for q, items in cache.items():
        for i in items:
            v = i["video"]
            if v in seen:
                continue
            seen.add(v)
            title, artist = split_title(i["title"])
            if not artist:
                artist = i.get("channel") or "YouTube"
            out["yt|" + v] = {
                "id": "yt-" + v, "title": title.strip() or i["title"], "artist": artist.strip(),
                "youtube": v, "duration": i["duration"], "entry": None, "exit": None,
                "unsure": True, "language": "mashup", "subtype": "mashup",
                "energy": 7, "era": "post2020", "style": "mashup", "tags": [q],
                "heat": [], "source": "youtube",
            }
    return out


def cut_for_seed(rec):
    """The seed already carries a cut, including the ones marked unsure there."""
    if rec.get("entry") is None:
        return {"unsure": True, "why": "seed carries no cut", "source": "seed"}
    return {"unsure": bool(rec.get("unsure")), "entry": rec["entry"], "exit": rec["exit"],
            "confidence": "low" if rec.get("unsure") else "high", "source": "seed"}


def cut_for_lyrics(song, cache):
    """A cut from LRCLIB's timed lyrics, for a chart song the seed does not cover."""
    k = song_key(song["artist"], song["title"])
    if k in cache:
        return cache[k]
    got = lrclib_synced(song["artist"], song["title"])
    if got.get("status") == "failed":
        return {"unsure": True, "why": "lookup failed, retry next run", "source": "lyrics",
                "retry": True}
    if got.get("status") != "ok":
        return {"unsure": True, "why": "no synced lyrics", "source": "lyrics"}
    out = pick_cut(got["lines"], got["duration"])
    out["source"] = "lyrics"
    return out


def cut_for_mashup(rec):
    """A mashup gets a default start, not a detected one.

    There is no audio analysis in this build and no lyrics for a mix, so we cannot
    know where the drop is. A fixed offset, marked unsure, is the honest placeholder:
    the tune page is where it gets fixed by listeners."""
    dur = rec.get("duration") or 0
    if dur < 90:
        return {"unsure": True, "why": "too short to place", "source": "default"}
    entry = min(20, max(5, dur // 8))
    exit_at = min(dur - 2, entry + CUT_TARGET)
    return {"unsure": True, "entry": entry, "exit": exit_at, "confidence": "default",
            "source": "default", "why": "no lyrics for a mix, default start"}


def deezer_artist(name):
    url = "https://api.deezer.com/search/artist?" + urllib.parse.urlencode(
        {"q": name, "limit": 3})
    d = get_json(url, tries=2)
    for a in (d or {}).get("data", []) or []:
        if norm(a.get("name", "")) == norm(name):
            return {"fans": a.get("nb_fan") or 0, "albums": a.get("nb_album") or 0,
                    "url": a.get("link", "")}
    return None


def mb_artists(area_id, limit=100):
    url = ("https://musicbrainz.org/ws/2/artist?area=%s&limit=%d&fmt=json"
           % (area_id, limit))
    d = get_json(url, tries=6, polite=1.4, timeout=45)
    out = []
    for a in (d or {}).get("artists", []) or []:
        if a.get("type") not in ("Person", "Group"):
            continue
        dis = (a.get("disambiguation") or "").lower()
        if any(w in dis for w in ("speaker", "philosopher", "politician", "actor")):
            continue
        out.append({"id": a["id"], "name": a.get("name", ""), "type": a.get("type", ""),
                    "dis": a.get("disambiguation", "")})
    return out


@functools.lru_cache(maxsize=None)
def mb_artist_place(name):
    """Where MusicBrainz records this artist, and their gender. None when it has no match."""
    url = ("https://musicbrainz.org/ws/2/artist?query=%s&limit=1&fmt=json"
           % urllib.parse.quote('artist:"%s"' % name.replace('"', "")))
    d = get_json(url, tries=5, polite=1.4, timeout=40)
    arts = (d or {}).get("artists", []) or []
    if not arts:
        return None
    a = arts[0]
    if int(a.get("score") or 0) < 90 or norm(a.get("name", "")) != norm(name):
        return None
    area = a.get("area") or {}
    gender = (a.get("gender") or "").lower()
    return {"place": area.get("name") or "", "type": a.get("type", ""),
            "id": a.get("id", ""), "gender": "" if gender == "not applicable" else gender}


def credit_gender(credit, lookup=mb_artist_place):
    """The gender MusicBrainz records for an artist credit. "male" or "female" only
    when every credited artist is a person recorded with it, "female + male" as soon
    as both appear, otherwise empty: a band carries no gender there, an artist it
    does not know could be anyone, and nothing is inferred from a name."""
    # shortcut: the top exact-name hit decides, so a namesake can lend the wrong gender;
    # upgrade to artist ids (ISRC -> recording -> artist) if a wrong tag shows up
    # the whole credit first, so "Simon & Garfunkel" stays one act and not two people
    hits = [lookup(credit)]
    if not hits[0]:
        hits = [lookup(n) for n in re.split(r",\s+|\s+&\s+", credit)]
    found = {h["gender"] if h else "" for h in hits}
    known = sorted(found - {""})
    return " + ".join(known) if len(known) > 1 or found == set(known) else ""


GENDER = os.path.join(DATA, "gender.json")


def load_gender():
    """Credit -> [tag, day it was looked up], from earlier runs."""
    if not os.path.exists(GENDER):
        return {}
    with open(GENDER, encoding="utf-8") as f:
        return json.load(f)


def gender_due(credits, known, stale):
    """Credits with no stored answer, or an empty one from before the day `stale`."""
    return [c for c in credits if c not in known or (not known[c][0] and known[c][1] < stale)]


def gender_block(songs):
    """Is a chart credited to male artists, female artists or both: a verdict, a split
    bar and the count behind every segment. Empty when no song carries a tag."""
    tags = [s["gender"] for s in songs if s.get("gender")]
    if not tags:
        return ""
    male, female, both = tags.count("male"), tags.count("female"), sum("+" in t for t in tags)
    parts = [("m", "Male", male), ("f", "Female", female), ("b", "Both", both),
             ("o", "Other", len(tags) - male - female - both),
             ("n", "Not counted", len(songs) - len(tags))]
    parts = [p for p in parts if p[2] or p[0] in "mfb"]
    if male * 2 > len(tags):
        lean, why = "Leans male", "Male artists alone hold more than half"
    elif female * 2 > len(tags):
        lean, why = "Leans female", "Female artists alone hold more than half"
    else:
        lean, why = "Both", "Neither male nor female artists alone hold more than half"
    counts = ", ".join("%d %s" % (n, name.lower()) for _, name, n in parts)
    bar = "".join('<span class="g-%s" style="flex:%d" title="%s: %d of %d songs"></span>'
                  % (c, n, name, n, len(songs)) for c, name, n in parts if n)
    legend = "".join('<li><i class="g-%s"></i>%s <b>%d</b></li>' % (c, name, n)
                     for c, name, n in parts)
    return ('<div class="gs"><p class="gv"><strong>%s.</strong> %s of the %d songs counted.</p>'
            '<div class="gbar" role="img" aria-label="Artist gender on this chart: %s">%s</div>'
            '<ul class="gl">%s</ul>'
            '<p class="gn">Artist gender as MusicBrainz records it. Not counted: a band or '
            'an artist with no recorded gender is on the credit.</p></div>'
            % (lean, why, len(tags), counts, bar, legend))


def mb_release_groups(artist_id, limit=100):
    url = ("https://musicbrainz.org/ws/2/release-group?artist=%s&limit=%d&fmt=json"
           % (artist_id, limit))
    d = get_json(url, tries=5, polite=1.4, timeout=45)
    return (d or {}).get("release-groups", []) or []


def deezer_artist_albums(artist_url):
    m = re.search(r"/artist/(\d+)", artist_url or "")
    if not m:
        return []
    d = get_json("https://api.deezer.com/artist/%s/albums?limit=100" % m.group(1), tries=2)
    return [a.get("title", "") for a in (d or {}).get("data", []) or []]


def place_artists(slug, floor, keep=14):
    area = MB.get(slug)
    if not area:
        return []
    cands = mb_artists(area)
    log("  mb artists %s: %d" % (slug, len(cands)))
    found = pmap(lambda a: (a, deezer_artist(a["name"])), cands, workers=8)
    scored = []
    for a, dz in found:
        if not dz:
            continue
        scored.append({**a, "fans": dz["fans"], "albums": dz["albums"], "deezer": dz["url"]})
    scored.sort(key=lambda a: -a["fans"])
    picked = [a for a in scored if a["fans"] >= floor][:keep]
    if len(picked) < 5:
        picked = scored[:keep]

    out = []
    for a in picked:
        groups = mb_release_groups(a["id"])
        dated = [g for g in groups if g.get("first-release-date")]
        if not dated:
            continue
        dated.sort(key=lambda g: g["first-release-date"], reverse=True)
        g = dated[0]
        a["latest"] = {"title": g.get("title", ""), "date": g.get("first-release-date", ""),
                       "type": g.get("primary-type", "")}
        # The name match alone is not proof: check that the Deezer artist actually
        # carries a release MusicBrainz attributes to this artist. Without this, a
        # local band called Albatross would be shown with another band's listeners.
        dz_titles = [norm(t) for t in deezer_artist_albums(a["deezer"])]
        mb_titles = [norm(x.get("title", "")) for x in groups]
        overlap = any(m and m == d for m in mb_titles for d in dz_titles)
        if dz_titles and not overlap:
            log("    drop %s (no catalogue overlap)" % a["name"])
            continue
        out.append(a)
    out.sort(key=lambda a: (a["latest"] or {}).get("date", ""), reverse=True)
    return out


# ---------------------------------------------------------------- build

def build():
    os.makedirs(PUB, exist_ok=True)
    os.makedirs(DATA, exist_ok=True)
    os.makedirs(os.path.join(PUB, "export"), exist_ok=True)
    os.makedirs(os.path.join(PUB, "data"), exist_ok=True)

    log("fetching charts")
    charts = fetch_charts()
    missing = [cc for cc, _ in COUNTRIES if not charts.get(cc, {}).get("songs")]
    world_rows = world_list(charts)
    world_keys = {r["key"] for r in world_rows[:50]}
    india_songs = charts.get("in", {}).get("songs", [])

    # ---- enrich every song once (ISRC, links, album)
    pool = {}
    for r in world_rows[:50]:
        pool.setdefault(r["key"], r["song"])
    for s in india_songs:
        pool.setdefault(song_key(s["artist"], s["title"]), s)
    spread = {r["key"]: r["n"] for r in world_rows}
    for k, song in pool.items():
        song["n_countries"] = spread.get(k, 1)
    keys = list(pool.keys())
    log("enriching %d songs" % len(keys))
    got = pmap(lambda k: deezer_track(pool[k]["artist"], pool[k]["title"]), keys, workers=8)
    for k, dz in zip(keys, got):
        s = pool[k]
        s["isrc"] = dz["isrc"]
        s["deezer"] = dz["deezer"]
        if not s.get("album"):
            s["album"] = dz["album"]
        s["spotify"] = spotify_search(s["artist"], s["title"])
    # tempo and loudness for the Set page's energy order; few workers, Deezer allows 50 calls in 5 seconds
    for k, e in zip(keys, pmap(lambda k: deezer_energy(pool[k]["deezer"]), keys, workers=3)):
        pool[k].update(e)

    # ---- artist gender per credit; one at a time, MusicBrainz allows one call a second.
    # Answers are kept between runs, or this alone takes the build from 6 minutes to 30.
    # An empty answer is asked again after a week, in case MusicBrainz has learned more;
    # to correct a wrong tag, delete its line from data/gender.json.
    known = load_gender()
    today = NOW.strftime("%Y-%m-%d")
    stale = (NOW - timedelta(days=7)).strftime("%Y-%m-%d")
    credits = sorted({pool[k]["artist"] for k in keys})
    ask = gender_due(credits, known, stale)
    log("artist gender: %d credits, %d to look up" % (len(credits), len(ask)))
    for c in ask:
        failed = len(FAILED)
        tag = credit_gender(c)
        if len(FAILED) == failed:
            known[c] = [tag, today]
        else:
            known.setdefault(c, [tag, ""])  # this run only: a failed fetch proves nothing
    for k in keys:
        pool[k]["gender"] = known[pool[k]["artist"]][0]
    with open(GENDER, "w", encoding="utf-8") as f:
        json.dump({c: v for c, v in sorted(known.items()) if v[1]}, f, ensure_ascii=False, indent=1)

    # ---- previews, and YouTube ids kept between runs so a day only looks up new songs
    itunes_previews(pool.values())
    yt_path = os.path.join(DATA, "youtube.json")
    yt = {}
    if os.path.exists(yt_path):
        with open(yt_path, encoding="utf-8") as f:
            yt = json.load(f)
    log("youtube ids: %d to look up" % sum(1 for k in keys if not yt.get(k)))
    for k in keys:
        if not yt.get(k):
            yt[k] = youtube_id(pool[k]["artist"], pool[k]["title"])
        pool[k]["youtube"] = yt[k]
    with open(yt_path, "w", encoding="utf-8") as f:
        json.dump({k: v for k, v in sorted(yt.items()) if v}, f, ensure_ascii=False, indent=1)

    # ---- cuts, and the party catalogue built on top of them
    seed = load_seed()
    log("seed: %d tracks" % len(seed))
    chart_keys = [song_key(pool[k]["artist"], pool[k]["title"]) for k in keys]
    known_videos = {pool[k].get("youtube") for k in keys if pool[k].get("youtube")}
    known_videos |= {s["youtube"] for s in seed.values() if s.get("youtube")}
    mash = fetch_mashups(known_videos)
    log("mashups: %d videos on the shelf" % len(mash))

    cuts = {}
    for k, s in seed.items():
        cuts[k] = cut_for_seed(s)
    need = [k for k in chart_keys if k not in cuts]
    log("cuts from timed lyrics: %d chart tracks the seed does not cover" % len(need))
    for k, c in pmap(lambda k: (k, cut_for_lyrics(pool[k], {})), need, workers=2):
        cuts[k] = c
    for k, rec in mash.items():
        cuts[k] = cut_for_mashup(rec)
    for k, v in worker_cuts(WORKER).items():
        cuts[k] = {"unsure": False, "entry": v["entry"], "exit": v.get("exit"),
                   "confidence": "voted", "source": "vote", "votes": v.get("votes")}
    with open(CUTS, "w", encoding="utf-8") as f:
        json.dump({k: v for k, v in sorted(cuts.items())}, f, ensure_ascii=False, indent=1)
    placed = sum(1 for c in cuts.values() if not c.get("unsure"))
    log("cuts: %d placed, %d unsure" % (placed, len(cuts) - placed))
    for k in keys:
        c = cuts.get(song_key(pool[k]["artist"], pool[k]["title"])) or {}
        pool[k]["entry"] = c.get("entry")
        pool[k]["exit"] = c.get("exit")
        pool[k]["cut_unsure"] = bool(c.get("unsure", True))

    # ---- one lyric line for the top of each chart, once
    targets = {}
    for r in world_rows[:12]:
        targets.setdefault(r["key"], r["song"])
    for s in india_songs[:24]:
        targets.setdefault(song_key(s["artist"], s["title"]), s)
    tkeys = list(targets.keys())
    log("lyric lookup for %d tracks" % len(tkeys))
    lyr = pmap(lambda k: lrclib_line(targets[k]["artist"], targets[k]["title"]),
               tkeys, workers=4)
    lyrics_by_key = {k: v for k, v in zip(tkeys, lyr) if v}

    places_out = []

    for place in PLACES:
        slug = place["slug"]
        log("place %s" % slug)
        if place["kind"] == "world":
            rows = world_rows[:50]
            chart_label = "Computed from %d Apple Music country charts" % len(COUNTRIES)
            chart_source = "Apple Music country charts"
            only = only_one_place(world_rows)
            only_label = "Charting in exactly one of the %d countries we read" % len(COUNTRIES)
        elif place["kind"] == "country":
            rows = [{"key": song_key(s["artist"], s["title"]), "song": s, "rank": s["rank"]}
                    for s in india_songs]
            chart_label = "Apple Music Top 50: India"
            chart_source = "Apple Music India chart"
            only = [r for r in rows if r["song"].get("n_countries", 1) <= 1]
            only_label = "On the India chart, and on no other country's chart we read"
        else:
            rows = [{"key": song_key(s["artist"], s["title"]), "song": s, "rank": s["rank"]}
                    for s in india_songs]
            chart_label = ("India-wide chart. No %s city chart is published anywhere "
                           "free, so this is the nearest real data" % place["name"])
            chart_source = "Apple Music India chart"
            only = [r for r in rows if r["song"].get("n_countries", 1) <= 1]
            only_label = "On the India chart, and on no other country's chart we read"

        off = {"world": 0, "india": 0, "pune": 4, "mumbai": 8, "delhi": 12}.get(slug, 0)
        lines = []
        for r in rows[off:off + 8]:
            got_line = lyrics_by_key.get(r["key"])
            if got_line:
                lines.append({"line": got_line["line"], "track": r["song"]["title"],
                              "artist": r["song"]["artist"],
                              "apple_url": r["song"].get("apple_url", ""),
                              "link": "https://lrclib.net/search?" + urllib.parse.urlencode(
                                  {"q": "%s %s" % (r["song"]["artist"], r["song"]["title"])})})
            if len(lines) >= 6:
                break

        if place["kind"] == "city":
            artists = place_artists(slug, floor=250)
            artists_label = "Artists MusicBrainz places in %s, ranked by Deezer listeners" % place["name"]
        elif place["kind"] == "country":
            counts = {}
            for r in rows:
                a = r["song"]["artist"]
                counts[a] = counts.get(a, 0) + 1
            top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:12]
            artists = []
            for a, c in top:
                pl = mb_artist_place(a) or {}
                artists.append({"name": a, "songs": c, "latest": None, "fans": None,
                                "deezer": "", "place": pl.get("place", "")})
            artists_label = ("Artists on the India chart, with the place MusicBrainz "
                             "records for them")
        else:
            counts = {}
            for r in rows:
                a = r["song"]["artist"]
                counts[a] = counts.get(a, 0) + 1
            top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:12]
            artists = []
            for a, c in top:
                pl = mb_artist_place(a) or {}
                artists.append({"name": a, "songs": c, "latest": None, "fans": None,
                                "deezer": "", "place": pl.get("place", "")})
            artists_label = "Artists on this chart, with the place MusicBrainz records for them"

        cap = 20 if place["kind"] in ("world", "country") else 10
        places_out.append({
            "slug": slug, "name": place["name"], "kind": place["kind"],
            "chart_label": chart_label, "chart_source": chart_source,
            "songs": [r["song"] for r in rows],
            "only": [r["song"] for r in only[:cap]],
            "only_total": len(only), "chart_total": len(rows),
            "multi_country": sum(1 for r in rows if r["song"].get("n_countries", 1) > 1),
            "only_label": only_label,
            "artists": artists, "artists_label": artists_label,
            "lines": lines,
        })

    payload = {
        "generated": NOW.isoformat(timespec="seconds"),
        "countries": [{"code": cc, "name": n, "updated": charts.get(cc, {}).get("updated", "")}
                      for cc, n in COUNTRIES],
        "missing": missing,
        "places": places_out,
    }

    with open(os.path.join(DATA, NOW.strftime("%Y-%m-%d") + ".json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    with open(os.path.join(PUB, "data", "latest.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)

    for p in places_out:
        write_exports(p)
    build_catalogue()
    render_site(payload)
    party = write_party(seed, mash, places_out, cuts)
    render_tune(party)

    log("done: %d places, %d countries, %d party tracks" % (len(places_out),
        len(COUNTRIES) - len(missing), len(party)))


# ---------------------------------------------------------------- exports

def write_exports(p):
    slug = p["slug"]
    base = os.path.join(PUB, "export", slug)
    txt = "\n".join("%s - %s" % (s["artist"], s["title"]) for s in p["songs"])
    with open(base + ".txt", "w", encoding="utf-8") as f:
        f.write(txt + "\n")

    rows = ["Artist,Title,Album,ISRC,Apple Music,Spotify,Chart position"]
    for i, s in enumerate(p["songs"], start=1):
        cells = [s["artist"], s["title"], s.get("album", ""), s.get("isrc", ""),
                 s.get("apple_url", ""), s.get("spotify", ""), str(i)]
        rows.append(",".join('"%s"' % str(c).replace('"', '""') for c in cells))
    with open(base + ".csv", "w", encoding="utf-8") as f:
        f.write("\n".join(rows) + "\n")

    m3u = ["#EXTM3U"]
    for s in p["songs"]:
        m3u.append("#EXTINF:-1,%s - %s" % (s["artist"], s["title"]))
        m3u.append("%s - %s.mp3" % (s["artist"], s["title"]))
    with open(base + ".m3u", "w", encoding="utf-8") as f:
        f.write("\n".join(m3u) + "\n")


# ---------------------------------------------------------------- site

ROW_FIELDS = ("artist", "title", "artwork", "apple_url", "spotify", "youtube", "deezer", "preview")


def one_click(songs):
    """The one-click buttons for a list: open it on YouTube, keep it in My playlist."""
    # unofficial: YouTube turns this URL into a playlist of up to 50 videos, no key
    ids = [s["youtube"] for s in songs if s.get("youtube")][:50]
    yt = ('<a class="btn" href="https://www.youtube.com/watch_videos?video_ids=%s" '
          'target="_blank" rel="noopener">Open as YouTube playlist</a>' % ",".join(ids)
          if len(ids) > 1 else "")
    return yt + '<button class="btn ghost" data-addall>Add all to my playlist</button>'


def just_dropped(s, days=14):
    """True when the song came out in the `days` before the snapshot was taken."""
    try:
        age = (datetime.fromisoformat(BUILD_STAMP.replace("Z", "+00:00")).date()
               - datetime.fromisoformat(s.get("released", "")[:10]).date()).days
    except ValueError:
        return False
    return 0 <= age <= days


def track_rows(songs, show_rank=True, limit=None):
    out = []
    for i, s in enumerate(songs[:limit] if limit else songs, start=1):
        art_url = s.get("artwork", "")
        img = ('<img src="%s" alt="" loading="lazy" width="52" height="52">' % esc(art_url)
               if art_url else '')
        if s.get("preview"):
            cov = ('<button class="cov" data-preview="%s" aria-label="Play a 30 second '
                   'preview of %s">%s</button>' % (esc(s["preview"]), esc(s["title"]), img))
        else:
            cov = '<span class="cov">%s</span>' % img
        links = []
        if s.get("apple_url"):
            links.append('<a class="lnk" href="%s" target="_blank" rel="noopener">Apple</a>'
                         % esc(s["apple_url"]))
        if s.get("spotify"):
            links.append('<a class="lnk" href="%s" target="_blank" rel="noopener">Spotify</a>'
                         % esc(s["spotify"]))
        if s.get("youtube"):
            links.append('<a class="lnk" href="https://www.youtube.com/watch?v=%s" '
                         'target="_blank" rel="noopener">YouTube</a>' % esc(s["youtube"]))
        if s.get("deezer") and not s.get("apple_url"):
            links.append('<a class="lnk" href="%s" target="_blank" rel="noopener">Deezer</a>'
                         % esc(s["deezer"]))
        links.append('<button class="add" aria-label="Add %s to my playlist">+</button>'
                     % esc(s["title"]))
        meta = " &middot; ".join(x for x in [esc(s.get("genre", "")),
                                             esc(s.get("released", "")[:4]),
                                             esc(s.get("gender", ""))] if x)
        out.append(
            '<li class="tr%s" data-s="%s">' % (
                '' if show_rank else ' norank',
                esc(json.dumps({k: s.get(k, "") for k in ROW_FIELDS})))
            + ('<span class="rk">%d</span>' % i if show_rank else '')
            + cov
            + '<span class="tx"><span class="ti">%s%s</span><span class="ar">%s</span>'
              '<span class="mt">%s</span></span>' % (
                  esc(s["title"]), ' <span class="new">Just dropped</span>' if just_dropped(s) else "",
                  esc(s["artist"]), meta)
            + '<span class="lk">%s</span>' % "".join(links)
            + '</li>')
    return "\n".join(out)


def artist_cards(artists):
    out = []
    for a in artists:
        bits = []
        if a.get("place"):
            bits.append("MusicBrainz: %s" % esc(a["place"]))
        if a.get("type") or a.get("dis"):
            tag = a.get("type") or ""
            if a.get("dis"):
                tag = (tag + ": " + a["dis"]) if tag else a["dis"]
            bits.append(esc(tag))
        if a.get("fans"):
            bits.append("{:,} Deezer listeners".format(a["fans"]))
        if a.get("songs"):
            bits.append("%d song%s on the chart" % (a["songs"], "" if a["songs"] == 1 else "s"))
        latest = a.get("latest") or {}
        if latest.get("date"):
            bits.append("latest: %s (%s)" % (esc(latest.get("title", "")), latest["date"][:4]))
        links = []
        if a.get("deezer"):
            links.append('<a class="lnk" href="%s" target="_blank" rel="noopener">Deezer</a>'
                         % esc(a["deezer"]))
        links.append('<a class="lnk" href="https://open.spotify.com/search/%s" target="_blank" '
                     'rel="noopener">Spotify</a>' % urllib.parse.quote(a["name"]))
        out.append(
            '<li class="ac"><span class="an">%s</span><span class="am">%s</span>'
            '<span class="lk">%s</span></li>'
            % (esc(a["name"]), " &middot; ".join(bits), "".join(links)))
    return "\n".join(out)


def lyric_list(lines):
    out = []
    for l in lines:
        out.append(
            '<li class="ly"><p class="lq">&ldquo;%s&rdquo;</p>'
            '<p class="ls">%s &mdash; <a href="%s" target="_blank" rel="noopener">%s</a>'
            '<span class="sep">/</span><a href="%s" target="_blank" rel="noopener">lyrics</a></p></li>'
            % (esc(l["line"]), esc(l["artist"]), esc(l["apple_url"]), esc(l["track"]),
               esc(l["link"])))
    return "\n".join(out)


def nav(active):
    items = []
    for p in PLACES:
        cls = ' class="on"' if p["slug"] == active else ""
        href = "/" if p["slug"] == "world" else "/%s/" % p["slug"]
        items.append('<a href="%s"%s>%s</a>' % (href, cls, p["name"]))
    for slug, label in (("playlists", "Playlists"), ("set", "Set"), ("tune", "Tune"),
                        ("engine", "Engine")):
        cls = ' class="on"' if slug == active else ""
        items.append('<a href="/%s/"%s>%s</a>' % (slug, cls, label))
    return "\n".join(items)


def ist_human(iso):
    try:
        t = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except Exception:
        return iso
    t = t.astimezone(timezone(timedelta(hours=5, minutes=30)))
    return t.strftime("%d %b %Y, %H:%M IST")


BUILD_STAMP = NOW.isoformat(timespec="seconds")


def page_shell(title, desc, body, active, root="", extra_script=""):
    built = BUILD_STAMP
    built_human = ist_human(built)
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}">
<link rel="stylesheet" href="{root}style.css">
<link rel="icon" href="{root}favicon.svg" type="image/svg+xml">
</head>
<body>
<header class="top">
  <a class="mark" href="{root}/">offchart<span class="dot">.</span></a>
  <nav class="pl">{nav(active)}</nav>
  <span class="stamp" data-built="{built}">Refreshed {built_human}</span>
</header>
<main>
{body}
</main>
<footer class="foot">
  <p><strong>What this is.</strong> A place-first chart reader. Every list is built from
  free, public data, refreshed by a scheduled job, and nothing here is guessed.</p>
  <p><strong>Where it comes from.</strong> Charts: Apple Music country charts (marketing
  tools feed). Track metadata and ISRC: Deezer. Artist places, gender and releases: MusicBrainz.
  Lyric lines: LRCLIB. Previews: iTunes lookup. YouTube links: the first result of a
  public YouTube search, unofficial and now and then the wrong video. No account, no
  key, no paid tier.</p>
  <p><strong>What does not exist.</strong> No city-level listening chart is published for
  any Indian city, and no state-level chart exists at all, free or paid. City pages say so
  rather than inventing a number. Spotify and Apple links are search links unless noted.</p>
  <p class="tiny">Built {NOW.strftime('%d %b %Y, %H:%M UTC')}. One lyric line per track,
  linked, never full lyrics.</p>
</footer>
<script src="{root}app.js" defer></script>
{extra_script}
</body>
</html>
"""


def build_playlists(payload):
    """Playlists are derived from the same snapshot the pages use, on every run."""
    places = {p["slug"]: p for p in payload["places"]}
    try:
        gen = datetime.fromisoformat(payload["generated"].replace("Z", "+00:00"))
    except Exception:
        gen = NOW
    out = []
    world = places["world"]
    multi = [x for x in world["songs"] if x.get("n_countries", 1) > 1]
    out.append({
        "slug": "everywhere", "title": "Everywhere at once", "place": "World",
        "why": "Songs on more than one of the %d country charts we read, ranked by how many."
               % len(payload["countries"]),
        "songs": multi[:15],
    })

    fresh, seen = [], set()
    for slug in ("world", "india"):
        for x in places[slug]["songs"]:
            k = (x.get("artist"), x.get("title"))
            d = x.get("released") or ""
            if k in seen or len(d) < 10:
                continue
            try:
                rd = datetime.fromisoformat(d)
                if rd.tzinfo is None:
                    rd = rd.replace(tzinfo=timezone.utc)
            except Exception:
                continue
            if 0 <= (gen - rd).days <= 45:
                seen.add(k)
                fresh.append(x)
    fresh.sort(key=lambda x: x.get("released", ""), reverse=True)
    out.append({
        "slug": "new-this-week", "title": "New this week", "place": "World and India",
        "why": "Tracks released in the last 45 days that are already on a chart, newest first.",
        "songs": fresh[:15],
    })

    for slug in ("india", "pune", "mumbai", "delhi"):
        pl = places[slug]
        city = pl["kind"] == "city"
        if city:
            why_only = ("No %s city chart is published anywhere free. These are songs on the "
                        "India-wide chart that appear on no other country's chart we read: the "
                        "nearest real data for a city." % pl["name"])
            why_now = ("No %s city chart exists. This is the top of the India-wide chart, "
                       "labelled for what it is." % pl["name"])
        else:
            why_only = ("Songs on the India chart that appear on no other country's chart "
                        "we read.")
            why_now = "The top of the India chart right now."
        if pl["only"]:
            out.append({
                "slug": slug + "-only", "title": "%s only" % pl["name"], "place": pl["name"],
                "why": why_only, "songs": pl["only"][:15],
            })
        out.append({
            "slug": slug + "-now", "title": "%s now" % pl["name"], "place": pl["name"],
            "why": why_now, "songs": pl["songs"][:15],
        })
    return out


def render_site(payload):
    global BUILD_STAMP
    BUILD_STAMP = payload.get("generated") or NOW.isoformat(timespec="seconds")
    places = {p["slug"]: p for p in payload["places"]}
    world = places["world"]
    playlists = build_playlists(payload) + shelf_playlists(load_catalogue())
    payload["playlists"] = [{"slug": p["slug"], "title": p["title"], "place": p["place"],
                             "why": p["why"], "count": len(p["songs"])} for p in playlists]

    cards = []
    for p in payload["places"]:
        if p["slug"] == "world":
            continue
        top = p["songs"][0] if p["songs"] else None
        stat = "%d songs &middot; %d only here" % (len(p["songs"]), p["only_total"])
        line = "%s — %s" % (top["artist"], top["title"]) if top else ""
        if p["kind"] == "city" and p["artists"]:
            # every city reads the India chart, so lead with what differs: who is from there
            stat = "India-wide chart &middot; %d artists from here" % len(p["artists"])
            line = "From here: " + ", ".join(a["name"] for a in p["artists"][:3])
        cards.append(
            '<a class="card" href="/%s/">'
            '<span class="cn">%s</span>'
            '<span class="cc2">%s</span>'
            '<span class="ct">%s</span>'
            '</a>' % (p["slug"], esc(p["name"]), stat, esc(line)))
    hero_top = world["songs"][0] if world["songs"] else None
    tops = [(p["name"], x) for i in range(6) for p in payload["places"]
            if p["kind"] != "city" and i < len(p["songs"]) for x in [p["songs"][i]]]
    tick = "".join('<span><b>#%d %s</b> %s &middot; %s</span>'
                   % (x["rank"], esc(n), esc(x["title"]), esc(x["artist"])) for n, x in tops)
    body = f"""
<div class="ticker" aria-label="Top of the charts"><div class="tk">{tick}</div><div class="tk" aria-hidden="true">{tick}</div></div>
<section class="hero">
  <p class="kick">Place-first music</p>
  <h1>What a place is<br>actually playing.</h1>
  <p class="sub">Pick a place. Get four lists: what is charting there now, what is charting
  there and nowhere else, who is actually from there, and one line from the songs.
  Copy any list out as a tracklist, a CSV with ISRC, or an m3u.</p>
  <a class="now" href="/world/">
    {'<img src="%s" alt="" width="64" height="64">' % esc(hero_top['artwork']) if hero_top and hero_top.get('artwork') else ''}
    <span class="nw">
      <span class="nl">Number one, worldwide</span>
      <span class="nt">{esc(hero_top['title'] if hero_top else '')}</span>
      <span class="na">{esc(hero_top['artist'] if hero_top else '')}</span>
    </span>
  </a>
</section>
<section class="grid two">
{''.join(cards)}
<a class="card wide" href="/world/">
  <span class="cn">World</span>
  <span class="cc2">{len(world['songs'])} songs &middot; {len(payload['countries'])} countries read</span>
  <span class="ct">The list nobody publishes: songs ranked by how many countries they chart in.</span>
</a>
</section>
<section class="grid two">
  <a class="card" href="/playlists/">
    <span class="cn">Playlists</span>
    <span class="cc2">{len(playlists)} built from this run</span>
    <span class="ct">Every mix is generated from the same data as the pages, and rebuilt
    daily. Pick a city, take the mix, import it anywhere.</span>
  </a>
  <a class="card" href="/engine/">
    <span class="cn">Engine</span>
    <span class="cc2">Seed: a song, an artist, a city or a gender</span>
    <span class="ct">Returns what this data can actually support, and says why for every
    pick. No taste profile, no account.</span>
  </a>
</section>
<section class="note">
  <h2>How the four lists work</h2>
  <ol class="how">
    <li><strong>Playing here now.</strong> The Apple Music chart for that place. Real
    positions, refreshed daily.</li>
    <li><strong>Only here.</strong> That chart minus everything on the world list. The
    songs a place has to itself.</li>
    <li><strong>From here.</strong> Artists MusicBrainz places in that city or country,
    ranked by Deezer listeners, newest release first.</li>
    <li><strong>One line.</strong> A single line from a lyric, linked to the track. Not the
    whole song.</li>
  </ol>
</section>
"""
    write_page("index.html", page_shell(
        "offchart - what a place is actually playing",
        "Place-first music charts: what is playing in a city or country now, what is charting there and nowhere else, and who is from there.",
        body, "world", root=""))

    for p in payload["places"]:
        slug = p["slug"]
        os.makedirs(os.path.join(PUB, slug), exist_ok=True)
        root = "../"
        if p["only_total"] == 0:
            only_note = "Nothing on this chart is unique to it right now."
        elif p["only_total"] >= p["chart_total"]:
            only_note = ("Every one of the %d songs on this chart charts in none of the other "
                         "countries we read. This chart is almost entirely its own."
                         % p["chart_total"])
        else:
            only_note = "Showing the first %d of %d." % (len(p["only"]), p["only_total"])
        missing_note = ""
        if payload["missing"]:
            missing_note = ('<p class="warn">Some country charts did not load this run: %s. '
                            'Lists that depend on them are shorter than usual.</p>'
                            % ", ".join(payload["missing"]))
        pl_links = [x for x in playlists if x["place"] == p["name"]]
        pl_block = ""
        if pl_links:
            pl_block = ('<div class="ex">' + "".join(
                '<a class="btn ghost" href="/playlists/%s/">Playlist: %s</a>' % (x["slug"], esc(x["title"]))
                for x in pl_links) + "</div>")
        body = f"""
<section class="phead">
  <p class="kick">{'Place' if p['kind'] != 'world' else 'Everything'}</p>
  <h1>{esc(p['name'])}</h1>
  <p class="sub">{esc(p['chart_label'])}</p>
  {missing_note}
</section>

<section class="block">
  <div class="bh">
    <h2>Playing here now</h2>
    <span class="cnt">{len(p['songs'])} songs</span>
  </div>
  {gender_block(p['songs'])}
  <ul class="tracks">
    {track_rows(p['songs'], limit=30)}
  </ul>
  <div class="ex" data-slug="{slug}">
    <a class="btn" href="{root}set/?c={'india' if p['kind'] == 'city' else slug}">Play as a set</a>
    {one_click(p['songs'][:30])}
    <button class="btn ghost" data-copy="txt">Copy tracklist</button>
    <button class="btn ghost" data-copy="csv">Copy CSV (ISRC)</button>
    <a class="btn ghost" href="{root}export/{slug}.m3u" download>Download m3u</a>
    <a class="btn ghost" href="{root}export/{slug}.csv" download>CSV file</a>
  </div>
  {pl_block}
</section>

<section class="block">
  <div class="bh">
    <h2>Only here</h2>
    <span class="cnt">{p['only_total']} of {p['chart_total']}</span>
  </div>
  <p class="bl">{esc(p['only_label'])}. {only_note}</p>
  <ul class="tracks">
    {track_rows(p['only'], show_rank=False) or '<li class="empty">Nothing unique this run. Every song on this chart is also charting somewhere else.</li>'}
  </ul>
</section>

<section class="block">
  <div class="bh">
    <h2>From here</h2>
    <span class="cnt">{len(p['artists'])} artists</span>
  </div>
  <p class="bl">{esc(p['artists_label'])}.</p>
  <ul class="artists">
    {artist_cards(p['artists']) or '<li class="empty">No artist data for this place this run.</li>'}
  </ul>
</section>

<section class="block">
  <div class="bh">
    <h2>One line</h2>
    <span class="cnt">{len(p['lines'])} tracks</span>
  </div>
  <p class="bl">A single line from a song on this chart, linked. Never the full lyric.</p>
  <ul class="lyrics">
    {lyric_list(p['lines']) or '<li class="empty">No lyric lines matched this run.</li>'}
  </ul>
</section>

<section class="src">
  <p><strong>Source this page:</strong> {esc(p['chart_source'])}. Artists: MusicBrainz
  area lookup. ISRC and listener counts: Deezer. Lyric lines: LRCLIB. Refreshed by a
  scheduled job; the raw snapshot for this run is at
  <a href="{root}data/latest.json">data/latest.json</a>.</p>
</section>
"""
        write_page(os.path.join(slug, "index.html"), page_shell(
            "%s - offchart" % p["name"],
            "What %s is playing now, what it alone is playing, who is from there, and one line from the songs." % p["name"],
            body, slug, root=root))

    render_playlists(playlists)
    render_engine(payload, playlists)
    render_set(payload)

    # the published snapshot carries the playlists too, so everything a page shows
    # can be read back from one file
    for target in (os.path.join(PUB, "data", "latest.json"),
                   os.path.join(DATA, (payload.get("generated") or BUILD_STAMP)[:10] + ".json")):
        with open(target, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=1)

    for name in ("style.css", "app.js", "engine.js", "set.js", "tune.js", "favicon.svg"):
        src = os.path.join(WEB, name)
        if os.path.exists(src):
            with open(src, encoding="utf-8") as f:
                content = f.read()
            with open(os.path.join(PUB, name), "w", encoding="utf-8") as f:
                f.write(content)

    with open(os.path.join(PUB, ".nojekyll"), "w", encoding="utf-8") as f:
        f.write("")


def render_playlists(playlists):
    cards = []
    for pl in playlists:
        cards.append(
            '<a class="card" href="/playlists/%s/">'
            '<span class="cn">%s</span>'
            '<span class="cc2">%s &middot; %d tracks</span>'
            '<span class="ct">%s</span></a>'
            % (pl["slug"], esc(pl["title"]), esc(pl["place"]), len(pl["songs"]), esc(pl["why"])))
    body = f"""
<section class="phead">
  <p class="kick">Built every run</p>
  <h1>Playlists</h1>
  <p class="sub">Every mix here is computed in the same scheduled run as the pages: from
  the country charts, or for the party shelves from Deezer and ListenBrainz. Nothing is hand-curated and nothing needs an account. Take the m3u
  or the CSV into whatever you listen on, or copy the tracklist.</p>
</section>
<section class="block" id="mine">
  <div class="bh">
    <h2>My playlist</h2>
    <span class="cnt" id="mine-count">0 songs</span>
  </div>
  <p class="bl">Press + on any track on this site, or Add all on any list, and it lands
  here. It is kept in this browser only: no account, nothing uploaded.</p>
  <ul class="tracks" id="mine-out"></ul>
  <div class="ex" id="mine-actions" hidden>
    <a class="btn" id="mine-yt" target="_blank" rel="noopener">Open as YouTube playlist</a>
    <button class="btn ghost" id="mine-copy">Copy tracklist</button>
    <a class="btn ghost" id="mine-m3u" download="offchart-my-playlist.m3u">Download m3u</a>
    <button class="btn ghost" id="mine-clear">Clear</button>
  </div>
</section>
<section class="grid" style="margin-top:36px">{''.join(cards)}</section>
"""
    write_page(os.path.join("playlists", "index.html"), page_shell(
        "Playlists - offchart",
        "Playlists generated from live chart data: everywhere at once, new this week, and each city's only-here mix.",
        body, "playlists", root="../"))

    for pl in playlists:
        slug = pl["slug"]
        os.makedirs(os.path.join(PUB, "playlists", slug), exist_ok=True)
        write_exports({"slug": "playlist-" + slug, "songs": pl["songs"]})
        body = f"""
<section class="phead">
  <p class="kick">{esc(pl['place'])}</p>
  <h1>{esc(pl['title'])}</h1>
  <p class="sub">{esc(pl['why'])}</p>
</section>
<section class="block">
  <div class="bh">
    <h2>Tracks</h2>
    <span class="cnt">{len(pl['songs'])} songs</span>
  </div>
  <ul class="tracks">{track_rows(pl['songs'])}</ul>
  <div class="ex" data-slug="playlist-{slug}">
    {'<a class="btn" href="/set/?c=%s&amp;n=20&amp;o=arc">Play as a set</a>' % pl["shelf"] if pl.get("shelf") else ""}
    {one_click(pl['songs'])}
    <button class="btn ghost" data-copy="txt">Copy tracklist</button>
    <button class="btn ghost" data-copy="csv">Copy CSV (ISRC)</button>
    <a class="btn ghost" href="/export/playlist-{slug}.m3u" download>Download m3u</a>
    <a class="btn ghost" href="/export/playlist-{slug}.csv" download>CSV file</a>
  </div>
  <p class="bl" style="margin-top:18px">One click opens the list on YouTube as a playlist,
  where your own account can save it. Elsewhere: most players take an m3u or a CSV with
  ISRC. Nothing is saved to an account from here, because that would need a login.</p>
</section>
"""
        write_page(os.path.join("playlists", slug, "index.html"), page_shell(
            "%s - offchart" % pl["title"], pl["why"], body, "playlists", root="../../"))


def render_engine(payload, playlists):
    opts = []
    for p in payload["places"]:
        opts.append('<option value="place:%s">%s</option>' % (p["slug"], esc(p["name"])))
    for p in payload["places"]:
        for x in p["songs"][:20]:
            opts.append('<option value="song:%s|%s">%s — %s</option>'
                        % (esc(x["artist"]), esc(x["title"]), esc(x["title"]), esc(x["artist"])))
    for p in payload["places"]:
        for a in p["artists"]:
            opts.append('<option value="artist:%s">%s</option>' % (esc(a["name"]), esc(a["name"])))
    for g in ("male", "female", "both"):
        for p in payload["places"]:
            opts.append('<option value="%s in %s"></option>' % (g, esc(p["name"])))
    body = f"""
<section class="phead">
  <p class="kick">From this data only</p>
  <h1>Engine</h1>
  <p class="sub">Give it a song, an artist or a city, or ask for male, female or both.
  It answers from the charts, the MusicBrainz artist list and the release dates we
  already hold, and every pick carries the reason it is there. It does not know your
  taste and will not pretend to.</p>
</section>
<section class="block">
  <form class="eng" id="eng-form">
    <input id="eng-input" list="eng-list" placeholder="Song, artist, city, or male / female / both" autocomplete="off" required>
    <datalist id="eng-list">{''.join(opts)}</datalist>
    <button class="btn" type="submit">Run it</button>
  </form>
  <p class="chips">Try
    <a class="lnk" href="?seed=female">female</a>
    <a class="lnk" href="?seed=male">male</a>
    <a class="lnk" href="?seed=both">both</a>
    <a class="lnk" href="?seed=both+in+India">both in India</a>
    <a class="lnk" href="?seed=Mumbai">Mumbai</a>
  </p>
  <p class="bl" id="eng-status">Waiting for a seed.</p>
  <ul class="tracks" id="eng-out"></ul>
  <div class="ex" id="eng-actions" hidden>
    <a class="btn" id="eng-yt" target="_blank" rel="noopener" hidden>Open as YouTube playlist</a>
    <button class="btn ghost" data-addall>Add all to my playlist</button>
    <button class="btn ghost" id="eng-copy">Copy tracklist</button>
    <a class="btn ghost" id="eng-m3u" download>Download m3u</a>
  </div>
</section>
<section class="src">
  <p><strong>What it can answer:</strong> same artist, same genre tag, songs charting in
  the same place, other artists MusicBrainz puts in the same city, release dates, and
  songs credited to male artists, female artists or both, by the gender MusicBrainz
  records for them.
  <strong>What it cannot:</strong> anything about what you personally like, anything
  outside these charts, any audio similarity, because we hold no audio features, and
  what men or women listen to, because no free source publishes a listener's gender.</p>
</section>
"""
    write_page(os.path.join("engine", "index.html"), page_shell(
        "Engine - offchart",
        "Seed a song, artist or city and get picks from the chart data, each with the reason it was chosen.",
        body, "engine", root="../",
        extra_script='<script src="../engine.js" defer></script>'))


def render_set(payload):
    """The room picker. web/set.js orders the set and plays it; this is its form."""
    def pick(kind, name, value, label, on):
        return ('<label class="pick"><input type="%s" name="%s" value="%s"%s><span>%s</span>'
                '</label>' % (kind, name, esc(value), " checked" if on else "", label))
    # a city page reads the India chart, so only the charts that differ are offered
    charts = "".join(pick("checkbox", "c", p["slug"], "%s <b>%d</b>" % (esc(p["name"]), len(p["songs"])), True)
                     for p in payload["places"] if p["kind"] != "city")
    shelves = "".join(pick("checkbox", "c", s["slug"], "%s <b>%d</b>" % (esc(s["name"]), len(s["songs"])), False)
                      for s in load_catalogue())
    sizes = "".join(pick("radio", "n", n, "%d songs" % n, n == 20) for n in (10, 20, 30))
    # a shortcut is offered only while the charts hold enough songs for it
    kinds = {(p["slug"], x.get("genre")) for p in payload["places"] for x in p["songs"]}
    count = lambda c, k: sum(1 for p in payload["places"] if p["slug"] == c
                             for x in p["songs"] if x.get("genre") == k)
    occasions = "".join(
        '<a class="occ occ-%s" href="?c=%s&amp;k=%s&amp;n=20">%s <b>%d songs</b> &rarr;</a>'
        % (cls, c, urllib.parse.quote_plus(k), label, count(c, k))
        for cls, label, c, k in (("xmas", "Christmas party?", "world", "Holiday"),
                                 ("bolly", "Bollywood night?", "india", "Bollywood"),
                                 ("tamil", "Tamil night?", "india", "Tamil"))
        if (c, k) in kinds and count(c, k) >= 5)
    body = f"""
<section class="phead">
  <p class="kick">From this data only</p>
  <h1>Set</h1>
  <p class="sub">Tell it the room and it lines up a set from today's charts: whose
  charts, what kind, who has to be on it, how long. Every song carries the reason it
  is there. Party shelves add songs beyond the charts. Then it plays the 30 second previews back to back, each one fading into
  the next.</p>
  <p class="occs">{occasions}</p>
</section>
<section class="block">
  <form class="setf" id="set-form">
    <fieldset><legend>1 &middot; Whose charts <span>and party shelves, tick any</span></legend>{charts}{shelves}</fieldset>
    <fieldset><legend>2 &middot; What kind <span>optional</span></legend><div id="set-kinds"></div></fieldset>
    <fieldset><legend>3 &middot; From when <span>optional</span></legend><div id="set-eras"></div></fieldset>
    <fieldset><legend>4 &middot; Guest list <span>optional, their songs go in first</span></legend><div id="set-guests"></div></fieldset>
    <fieldset><legend>5 &middot; How long</legend>{sizes}</fieldset>
    <fieldset><legend>6 &middot; Which way</legend>{pick("radio", "o", "down", "Biggest song first", True)}
      {pick("radio", "o", "up", "Biggest song last", False)}
      {pick("radio", "o", "arc", "Warm up, peak, wind down", False)}</fieldset>
  </form>
  <p class="bl" id="set-status" aria-live="polite">Loading the charts.</p>
  <div class="ex" id="set-actions" hidden>
    <button class="btn" id="set-party">Party screen</button>
    <button class="btn ghost" id="set-play">Play the set</button>
    <button class="btn ghost" id="set-next" hidden>Next</button>
    <a class="btn ghost" id="set-yt" target="_blank" rel="noopener" hidden>Open as YouTube playlist</a>
    <button class="btn ghost" data-addall>Add all to my playlist</button>
    <button class="btn ghost" id="set-share">Copy link to this set</button>
  </div>
  <ol class="tracks" id="set-out"></ol>
</section>
<div class="party" id="party" role="dialog" aria-modal="true" aria-label="Party screen" hidden>
  <div class="lights" aria-hidden="true"><i></i><i></i><i></i><i></i><b></b><b></b></div>
  <div class="pt">
    <span class="mark">offchart<span class="dot">.</span></span>
    <span class="pill" id="p-sum"></span>
    <button class="x" id="p-exit" aria-label="Close the party screen">&times;</button>
  </div>
  <div class="decks"><span id="p-da">Deck A</span><span id="p-db">Deck B</span></div>
  <div class="stage">
    <div class="disc"><img id="p-art" alt=""></div>
    <div class="np">
      <p class="np-n" id="p-pos"></p>
      <h2 id="p-ti"></h2>
      <p class="np-a" id="p-ar"></p>
      <p class="np-w" id="p-why"></p>
      <div class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
    </div>
  </div>
  <div class="prog"><i id="p-bar"></i></div>
  <p class="booth"><b>Booth</b> <span id="p-log" aria-live="polite"></span></p>
  <p class="upn" id="p-next"></p>
  <div class="pbtn">
    <button class="btn big" id="p-go">Play</button>
    <button class="btn ghost big" id="p-skip">Skip</button>
    <a class="btn ghost big" id="p-full" target="_blank" rel="noopener">Play full</a>
  </div>
  <form class="req" id="p-req">
    <input id="p-req-in" list="p-req-list" placeholder="Request a song from the charts or shelves" autocomplete="off">
    <datalist id="p-req-list"></datalist>
    <button class="btn ghost" type="submit">Plays next</button>
  </form>
</div>
<section class="src">
  <p><strong>How the set is ordered:</strong> songs from the charts you pick, filtered by
  the genre tag and release decade Apple gives them. Guest list songs go in first, the
  rest follow by chart position, and no lead artist plays twice in a row while another
  song is left. The link in the address bar holds your picks, not the songs, so a
  shared link builds from that day's charts.
  <strong>The party shelves</strong> are rebuilt daily from Deezer: its genre charts, the
  most played songs of a dozen artists for each Indian scene, and, for "Most listened",
  ListenBrainz's open listening data. Their previews come from Deezer as you play them.
  <strong>Warm up, peak, wind down</strong> keeps the same songs and lines them up by an
  energy figure from 1 to 10, with the peak about two thirds in. The figure is a rough
  estimate from Deezer's loudness for the song and, where Deezer has one, its tempo;
  old recordings read low, and a song Deezer does not have sits in the middle.
  <strong>What it cannot do:</strong> hear the songs, match beats or know how big the
  room is. The excerpt you hear is the 30 seconds Apple or Deezer chose for the preview; full
  songs open on YouTube. A request on the party screen goes into this browser's set
  only: there is no server, so guests cannot send one from their phones.</p>
</section>
"""
    write_page(os.path.join("set", "index.html"), page_shell(
        "Set - offchart",
        "Pick charts, kinds, decades and artists, and get an ordered set from today's charts with crossfaded previews.",
        body, "set", root="../",
        extra_script='<script src="../set.js" defer></script>'))


def write_party(seed, mash, places_out, cuts):
    """The party catalogue: seed, mashups and chart songs, each with its cut.

    This is what /set/ and /tune read. It is written once per run and served as a
    static file, so nothing on the site ever calls another service at page time."""
    tracks = {}
    counts = {"seed": 0, "youtube": 0, "charts": 0}
    for k, s in seed.items():
        c = cuts.get(k, {})
        tracks[k] = {"key": k, "title": s["title"], "artist": s["artist"],
                     "youtube": s["youtube"], "duration": s["duration"],
                     "entry": c.get("entry"), "exit": c.get("exit"),
                     "unsure": bool(c.get("unsure")), "language": s["language"],
                     "subtype": s["subtype"], "energy": s["energy"], "era": s["era"],
                     "source": "seed"}
        counts["seed"] += 1
    for k, r in mash.items():
        c = cuts.get(k, {})
        tracks[k] = {"key": k, "title": r["title"], "artist": r["artist"],
                     "youtube": r["youtube"], "duration": r["duration"],
                     "entry": c.get("entry"), "exit": c.get("exit"),
                     "unsure": bool(c.get("unsure")), "language": r["language"],
                     "subtype": r["subtype"], "energy": r["energy"], "era": r["era"],
                     "source": "youtube"}
        counts["youtube"] += 1
    for p in places_out:
        for s in p["songs"]:
            k = song_key(s["artist"], s["title"])
            if k in tracks:
                continue
            c = cuts.get(k, {})
            tracks[k] = {"key": k, "title": s["title"], "artist": s["artist"],
                         "youtube": s.get("youtube", ""), "preview": s.get("preview", ""),
                         "duration": 0, "entry": c.get("entry"), "exit": c.get("exit"),
                         "unsure": bool(c.get("unsure")), "language": "chart",
                         "subtype": s.get("genre", ""), "energy": 7,
                         "era": "pre2020" if (s.get("released") or "2")[:4] < "2020" else "post2020",
                         "source": "charts"}
            counts["charts"] += 1
    unsure = sum(1 for t in tracks.values() if t["unsure"])
    payload = {"generated": NOW.isoformat(timespec="seconds"),
               "counts": dict(counts, total=len(tracks), placed=len(tracks) - unsure,
                              unsure=unsure),
               "tracks": [tracks[k] for k in sorted(tracks)]}
    with open(os.path.join(PUB, "data", "party.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    log("party catalogue: %d tracks (%d seed, %d youtube, %d charts), %d unsure"
        % (len(tracks), counts["seed"], counts["youtube"], counts["charts"], unsure))
    return payload


def render_tune(party):
    """The correction queue. Only tracks the machine could not place.

    A vote here changes nothing on its own: five listeners have to agree before a cut
    moves, and until then the proposed cut stays exactly as it is."""
    queue = [t for t in party["tracks"] if t["unsure"] and t.get("youtube")]
    offered = queue[:600]
    # the page can only hand out the tracks it is given, so it says what it is given
    if len(queue) > len(offered):
        kick = "%d of %d tracks waiting" % (len(offered), len(queue))
        more = (" This page offers the first %d of them; the rest are not open for voting "
                "yet." % len(offered))
    else:
        kick = "%d tracks waiting" % len(queue)
        more = ""
    with open(os.path.join(PUB, "data", "config.json"), "w", encoding="utf-8") as f:
        json.dump({"cuts_worker": WORKER}, f)
    with open(os.path.join(PUB, "data", "tune.json"), "w", encoding="utf-8") as f:
        json.dump({"generated": party["generated"], "waiting": len(queue),
                   "offered": len(offered), "tracks": offered},
                  f, ensure_ascii=False, separators=(",", ":"))
    body = f"""
<section class="phead">
  <p class="kick">{kick}</p>
  <h1>Tune</h1>
  <p class="sub">These are the tracks the build could not place: no timed lyrics, or a
  mashup with nothing to read. Listen, then say where it should start and where it should
  stop. A cut only moves when five listeners agree, and until then nothing changes.{more}</p>
</section>
<section class="block">
  <div id="tune" class="tune">
    <p class="bl" id="tune-status">Loading the queue.</p>
    <div id="tune-card" hidden>
      <p class="np-n" id="t-pos"></p>
      <h2 id="t-title"></h2>
      <p class="np-a" id="t-artist"></p>
      <div class="tune-frame"><div id="t-player"></div></div>
      <div class="prog"><i id="t-bar"></i></div>
      <p class="bl" id="t-where">Listen first.</p>
      <div class="tune-btns">
        <button class="btn" id="t-play">Start listening</button>
        <button class="btn ghost" id="t-yes" disabled>That's the start</button>
        <button class="btn ghost" id="t-fix" disabled>Not quite, drag it</button>
        <button class="btn ghost" id="t-skip">Next track</button>
      </div>
      <input type="range" id="t-scrub" min="0" max="100" value="0" hidden>
      <p class="tune-vote" id="t-vote"></p>
    </div>
  </div>
</section>
<section class="src">
  <p><strong>How this works.</strong> A cut is two numbers: where the track starts and
  where it stops, about a minute apart. Five listeners agreeing on a change is what
  moves it; one vote on its own does not. Nothing here is guessed: a track with no timed
  lyrics and no votes keeps the cut it came with, and the page says so.
  <strong>What it cannot do:</strong> hear the audio itself. There is no audio analysis
  in this build, so a mashup starts from a fixed offset until people fix it by ear.</p>
</section>
"""
    write_page(os.path.join("tune", "index.html"), page_shell(
        "Tune - offchart",
        "Help place the tracks the build could not: listen, then say where each one should start and stop.",
        body, "tune", root="../",
        extra_script='<script src="../tune.js" defer></script>'))


def write_page(rel, html):
    path = os.path.join(PUB, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(html)


def render_from(path):
    with open(path, encoding="utf-8") as f:
        payload = json.load(f)
    os.makedirs(os.path.join(PUB, "export"), exist_ok=True)
    os.makedirs(os.path.join(PUB, "data"), exist_ok=True)
    with open(os.path.join(PUB, "data", "latest.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    for pl in payload["places"]:
        write_exports(pl)
    render_site(payload)
    log("re-rendered from %s" % path)


if __name__ == "__main__":
    if "--from-data" in sys.argv:
        render_from(sys.argv[sys.argv.index("--from-data") + 1])
    else:
        build()
