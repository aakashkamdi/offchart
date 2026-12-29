"""Self-check for the artist gender logic. Run: python3 test_build.py"""
import json
import os
import tempfile
import build

MB = {"Shreya Ghoshal": "female", "Arijit Singh": "male",
      "Simon & Garfunkel": "", "Sachin-Jigar": ""}


def lookup(name):
    return {"gender": MB[name]} if name in MB else None


def g(credit):
    return build.credit_gender(credit, lookup)


assert g("Arijit Singh") == "male"
assert g("Arijit Singh & Shreya Ghoshal") == "female + male"
assert g("Arijit Singh, Shreya Ghoshal & Nobody Known") == "female + male"
assert g("Arijit Singh & Nobody Known") == ""  # the unknown one could be anyone
assert g("Sachin-Jigar & Arijit Singh") == ""  # a band has no gender on record
assert g("Simon & Garfunkel") == ""  # a band: found whole, never split into two people
assert g("Nobody Known") == ""

songs = [{"gender": "male"}] * 3 + [{"gender": "female"}, {"gender": "female + male"}, {}]
note = build.gender_block(songs)
assert "3 male, 1 female, 1 both, 1 not counted" in note, note
assert "<strong>Leans male.</strong>" in note and "the 5 songs counted" in note, note
assert 'class="g-m" style="flex:3"' in note and "Other" not in note, note
assert "Leans female" in build.gender_block([{"gender": "female"}])
assert 'class="g-f" style' not in build.gender_block([{"gender": "male"}])  # zero draws nothing
assert "<strong>Both.</strong>" in build.gender_block([{"gender": "male"}, {"gender": "female"}])
assert build.gender_block([{}]) == ""  # an old snapshot with no tags prints nothing
# stored answers: only new credits and week-old empty answers are asked again
kept = {"A": ["male", "2026-01-01"], "B": ["", "2026-12-01"], "C": ["", "2026-12-19"]}
assert build.gender_due(["A", "B", "C", "D"], kept, "2026-12-13") == ["B", "D"]

# one-click YouTube: ids come off a public search page, the list opens as one URL
# Deezer: an empty exact search falls back to a plain one, which must carry the lead
# artist and takes the exact title before a remix
asked = []
def fake_deezer(url):
    asked.append(url)
    if "artist%3A" in url:
        return {"data": []}
    return {"data": [{"title": "Song", "artist": {"name": "Other"}, "link": "wrong artist"},
                     {"title": "Song (Lofi)", "artist": {"name": "Asha"}, "link": "remix"},
                     {"title": "Song", "artist": {"name": "Asha"}, "link": "good"}]}
real_deezer, build.deezer_get = build.deezer_get, fake_deezer
assert build.deezer_track("Asha & Bela", 'Song (From "Film")')["deezer"] == "good" and len(asked) == 2
assert build.deezer_track("\u5c71\u4e0b\u9054\u90ce", "Song")["deezer"] == ""  # no name to compare: no loose search
build.deezer_get = real_deezer
# party shelves: repeats go, a lead artist is capped, ranks close up, a missing record is skipped
rec = lambda a, t: {"artist": a, "title": t, "preview": "deezer:1"}
got = build.shelve([rec("Asha", "One"), None, rec("Asha", "One (feat. Bela)"), rec("Asha & Bela", "Two"),
                    rec("Asha", "Three"), rec("Chen", "Four")], "Dance", limit=3, per_artist=2)
assert [(s["title"], s["rank"], s["genre"]) for s in got] == [("One", 1, "Dance"), ("Two", 2, "Dance"), ("Four", 3, "Dance")]
# a source that is down keeps yesterday's shelf
real = build.shelf_ids, build.TRACKS, build.CATALOGUE
with tempfile.TemporaryDirectory() as tmp:
    build.TRACKS, build.CATALOGUE = os.path.join(tmp, "t.json"), os.path.join(tmp, "c.json")
    with open(build.CATALOGUE, "w") as f:
        json.dump({"shelves": [{"slug": "dance", "name": "Dance", "songs": got}]}, f)
    build.shelf_ids = lambda source: []
    build.build_catalogue()
    assert [s["slug"] for s in build.load_catalogue()] == ["dance"]
build.shelf_ids, build.TRACKS, build.CATALOGUE = real
# energy: loud and fast is high, quiet and slow is low, a half-time tempo counts as its double
assert build.energy_of(160, -6) == 10 and build.energy_of(80, -18) == 1
assert build.energy_of(0, -12) == build.energy_of(None, -12) == 6  # no tempo: loudness alone
assert build.energy_of(60, -12) == build.energy_of(120, -12) == 6
assert build.energy_of(120, None) == 0  # Deezer did not have the song
assert build.yt_first_video('x"videoRenderer":{"videoId":"Pd1yGW_g2T8","thumb') == "Pd1yGW_g2T8"
assert build.yt_first_video("<html>captcha</html>") == ""
two = [{"youtube": "aaaaaaaaaaa"}, {"youtube": ""}, {"youtube": "bbbbbbbbbbb"}]
assert "watch_videos?video_ids=aaaaaaaaaaa,bbbbbbbbbbb" in build.one_click(two)
assert "watch_videos" not in build.one_click(two[:2])  # one video is not a playlist
assert len(build.one_click([{"youtube": "a" * 11}] * 80).split(",")) == 50  # YouTube's cap

import html, json
row = build.track_rows([{"artist": 'A "B" & C', "title": "T<1>", "preview": "https://p/x.m4a"}])
assert json.loads(html.unescape(row.split('data-s="')[1].split('"')[0]))["artist"] == 'A "B" & C'
assert 'data-preview="https://p/x.m4a"' in row and "T&lt;1&gt;" in row
print("ok")
