"""Self-check for the artist gender logic. Run: python3 test_build.py"""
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
print("ok")
