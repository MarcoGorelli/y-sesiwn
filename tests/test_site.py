"""The site itself, in a headless browser: every tune draws, the searches find what
they should, and the chords, map, phone layout, offline copy and microphone work."""
import math
import os
import random
import re
import struct
import urllib.request
import wave

import pytest
from pathlib import Path

pytestmark = pytest.mark.browser

# The checks of every tune go in this many pieces, each a test of its own: run in parallel,
# no one of them holds up the rest (the tests run alone wait for the longest running).
PIECES = 16
in_pieces = pytest.mark.parametrize("piece", range(PIECES))


@in_pieces
def test_every_tune_draws(page, piece):
    # Every tune and version, with each playback setting, through the same steps as
    # drawScore(): a tune that comes out with no notes shows a blank score. And a part
    # repeated on its own is at least a bar of music: Angharad Siân's lead-in "a" was its
    # part A, played over and over.
    page.goto_site()
    empty, short = page.evaluate("""([piece, pieces]) => {
      const empty = [], short = [];
      for (const tune of state.data.tunes.filter((_, i) => i % pieces === piece)) {
        for (const play of ["tune", "both", "chords"]) {
          const abc = accompaniment(setTempo(stripFields(tune.abc, "SZBNAH"), tune.beat, tune.bpm), play);
          const drawn = ABCJS.renderAbc("*", abc)[0];
          const notes = drawn.lines.flatMap((l) => l.staff?.[0].voices[0] ?? []).filter((e) => e.el_type === "note");
          if (!notes.length) empty.push(`${tune.slug} (${play})`);
          if (play === "tune" && tuneParts(drawn).some((p) => notes.filter((n) => n.startChar >= p.from && n.startChar < p.to)
              .reduce((sum, n) => sum + n.duration, 0) < drawn.getBarLength() - 1e-6)) short.push(tune.slug);
        }
      }
      return [empty, short];
    }""", [piece, PIECES])
    assert empty == []
    assert short == []


# Bars that don't fill the time signature, other than a lead-in and the short bars at
# the end of a part, are usually a slip (a bar line missing or one too many).
EXPECTED_ODD_BARS = {
    "ar-fore-dydd-nadolig": "in free metre (M:none): bar lines only at the ends of its lines",
    "ar-gyfer-heddiw-r-bore": "the score bars each pause, and the lead-in after it, as half bars",
    # A note short in Brian Martin's file, and in the tune's N: line; the right note isn't known.
    "castell-aberystwyth": "bar 4 of part B is a quaver short",
    "megan-a-gollodd-ei-gardas-version-3": "two bars are a quaver short",
    "plygiad-y-bedol": "bar 8 is two quavers short",
    # The same in Peter Dunk's transcription of Davidson's 250 Welsh Airs.
    "hoffedd-howell": "bar 21 is two quavers short",
    "sion-ab-ifan-version-2": "bar 6 is two quavers long",
    "the-vale-of-clwyd": "bar 5 is a quaver short",
    "y-berllan": "bar 12 is a quaver long",
}


def test_bars_fill_the_time_signature(page):
    page.goto_site()
    odd = page.evaluate("""() => state.data.tunes.map((t) => {
      const v = ABCJS.renderAbc('*', t.abc)[0];
      let { num, den } = v.getMeterFraction();
      // Follow metre changes, an M: line or an inline [M:].
      const setMeter = (m) => {
        if (m?.type === 'common_time') [num, den] = [4, 4];
        else if (m?.type === 'cut_time') [num, den] = [2, 2];
        else if (m?.value?.length) [num, den] = [+m.value[0].num, +m.value[0].den];
      };
      const bars = [];
      let length = 0, tuplet = 1;
      for (const line of v.lines) for (const item of (setMeter(line.staff?.[0]?.meter), line.staff?.[0]?.voices?.[0] ?? [])) {
        if (item.el_type === 'timeSignature') setMeter(item);
        else if (item.el_type === 'note') {
          if (item.startTriplet) tuplet = item.tripletMultiplier ?? 1;
          length += (item.duration ?? 0) * tuplet;
          if (item.endTriplet) tuplet = 1;
        } else if (item.el_type === 'bar') {
          if (length > 1e-6) bars.push({ length, full: num / den, type: item.type });
          length = 0;
        }
      }
      const partEnd = (type) => /repeat|thin_thin|thin_thick/.test(type ?? '');
      return [t.slug, bars.filter((b, i) => i > 0 && i < bars.length - 1 && Math.abs(b.length - b.full) > 1e-6
        && !partEnd(b.type) && !partEnd(bars[i - 1].type)).length];
    }).filter(([, n]) => n).map(([slug]) => slug)""")
    assert sorted(odd) == sorted(EXPECTED_ODD_BARS)


def test_the_lit_notes_end_with_the_sound(page):
    # abcjs plays and lights the notes from two readings of the repeats, which can differ: a
    # :| with no |: after a part with endings (the lit notes went back for it, the sound
    # didn't), or a :|: (the sound didn't know it). The notes went on lighting up in silence.
    page.goto_site()
    late = page.evaluate("""() => state.data.tunes.map((t) => {
      const v = ABCJS.renderAbc('*', t.abc)[0];
      const notes = v.setUpAudio({}).tracks.flat().filter((n) => n.duration);
      const sound = Math.max(...notes.map((n) => n.start + n.duration));  // in whole notes
      const last = new ABCJS.TimingCallbacks(v, {}).noteTimings.filter((e) => e.type === 'event').at(-1);
      const { num, den } = v.getMeterFraction();
      const lit = (last.milliseconds / last.millisecondsPerMeasure) * num / den;
      return [t.slug, lit - sound > num / den];  // more than a bar after the sound ends
    }).filter(([, late]) => late).map(([slug]) => slug)""")
    assert late == []


# The tunes whose D.C. or D.S. sends playback back (a Fine with nothing sending it back,
# as in Y Facsen Felen, does nothing).
FOLLOWED_DIRECTIONS = {
    "craig-y-bwlch", "dawns-y-glocsen", "deio-i-dywyn", "delights-of-glamorgan",
    "difyrrwch-bleddyn-ap-cynfyn-version-2", "difyrrwch-gwyr-caernarfon-version-2", "galar-gwyr-ffrainc",
    "hafod-y-wraig-lawn-version-2", "man-ddarlun-version-2", "merch-y-tafarnwr-version-2",
    "mursen-yn-ei-menyg-version-2", "polca-r-cymro", "polca-redowa-version-2", "polca-r-pryf-tan",
    "quadrille-barwn-merthyr", "sion-ab-ifan", "tafarn-y-wheatsheaf-version-2", "taith-i-ddenmarc",
    "walts-senghennydd", "ymdaith-gyflym-cyfeiliog",
}


def test_directions_lengthen_the_sound_and_the_lit_notes_alike(page):
    # Every tune with a D.C. or D.S. plays on past it, and its notes are lit as long as
    # they sound (not ending a time through early, nor lighting on in silence).
    page.goto_site()
    found = page.evaluate("""() => state.data.tunes.map((t) => {
      const v = ABCJS.renderAbc('*', t.abc)[0];
      const length = () => {
        const notes = v.setUpAudio({}).tracks.flat().filter((n) => n.duration);
        const last = new ABCJS.TimingCallbacks(v, {}).noteTimings.filter((e) => e.type === 'event').at(-1);
        const { num, den } = v.getMeterFraction();
        return [Math.max(...notes.map((n) => n.start + n.duration)), (last.milliseconds / last.millisecondsPerMeasure) * num / den];
      };
      const [written] = length();
      followDirections(v);
      const [sound, lit] = length();
      return [t.slug, sound > written, Math.abs(sound - lit) < 1];
    }).filter(([, longer]) => longer)""")
    assert {slug for slug, _, _ in found} == FOLLOWED_DIRECTIONS
    assert [slug for slug, _, together in found if not together] == []


# What's played, note by note: the second time through, repeats aren't taken, and of a
# part's endings only the last is played (or the one with the Fine).
@pytest.mark.parametrize("abc, played", [
    # D.C. al Fine: A twice, B, A to the Fine.
    ('|: CD | "^Fine"EF :| GA | "^D.C. al Fine"Bc |]', "CD EF CD EF GA Bc CD EF"),
    # As decorations; the Fine on the bar line.
    ("CD | EF !fine!|| GA | Bc !D.C.!|]", "CD EF GA Bc CD EF"),
    # D.S.: back to the segno, past a first ending to the second, which has the Fine.
    ('C |: !segno! DE |1 FG :|2 "^Fine" AB || cd | "^D.S." ef |]', "C DE FG DE AB cd ef DE AB"),
    ('C |: S DE |1 FG :|2 AB || cd | "^D.S. al Fine" ef |]', "C DE FG DE AB cd ef DE AB cd ef"),
    # D.C. with no Fine: to the end once more; a Fine with no D.C. does nothing.
    ('|: CD :| EF | "^D.C." GA |]', "CD CD EF GA CD EF GA"),
    ('|: CD | "^Fine" EF :| GA |]', "CD EF CD EF GA"),
    # A D.S. with no segno: back to the start.
    ('CD | "^D.S." EF |]', "CD EF CD EF"),
])
def test_directions_are_followed(page, abc, played):
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    tune = f"X:1\nM:2/4\nL:1/4\nK:C\n{abc}\n"
    heard = page.evaluate("""(a) => {
      const v = ABCJS.renderAbc('*', a)[0];
      followDirections(v);
      const notes = v.setUpAudio({}).tracks[0].filter((e) => e.cmd === 'note');
      const lit = new ABCJS.TimingCallbacks(v, {}).noteTimings.filter((e) => e.type === 'event');
      const letter = (from, to) => a.slice(from, to).replace(/"[^"]*"|![^!]*!|[^A-Ga-g]/g, '');
      return [notes.map((n) => letter(n.startChar, n.endChar)).join(''), lit.map((e) => letter(e.startChar, e.endChar)).join('')];
    }""", tune)
    assert heard == [played.replace(" ", "")] * 2  # the sound, and the notes lit


def test_da_capo_lights_the_notes_played(browser, site):
    # Polca'r Cymro: "D.C." at the end of part B, "Fine" at the end of part A. Playback goes
    # from the end of B back to the start, the notes lit with it, and stops at the Fine.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(site + "alaw/polca-r-cymro/?tempo=200")
    page.wait_for_selector(".score .abcjs-staff")
    fine, end = page.evaluate("""() => { const v = state.synth.visualObj, notes = v.lines.flatMap((l) => l.staff?.[0].voices[0] ?? []);
      const at = (word) => notes.find((n) => n.chord?.some((c) => c.name === word)).startChar;
      return [at('Fine'), at('D.C.')]; }""")
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    # The last note of part B, then part A's first: the notes lit go back to the start.
    timings = page.evaluate("state.synth.timer.noteTimings.filter((e) => e.type === 'event').map((e) => [e.milliseconds, e.startChar])")
    dc = next(i for i, (_, char) in enumerate(timings) if char == end)
    assert timings[-1][1] == fine and timings[dc + 1][1] < fine
    page.evaluate(f"state.synth.seek(({timings[dc][0]} - 600) / 1000, 'seconds')")
    first = "document.querySelector('.abcjs-note_playing') === document.querySelector('.score .abcjs-note')"
    page.wait_for_function(first, timeout=10000)
    page.wait_for_function("!state.synth.isStarted", timeout=30000)  # and stops at the Fine
    assert not errors, errors
    context.close()


@pytest.mark.parametrize("slug", ["pibddawns-gwyr-gwrecsam", "glandyfi", "nyth-y-gog", "erddigan-y-pibydd-coch"])
def test_tune_page(page, slug):
    page.goto_site(f"?tune={slug}")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".score .abcjs-note").count() > 20
    assert page.locator(".abcjs-inline-audio").count() == 1


def test_details(page):
    # The source (S:) is a link; notes (N:) aren't shown.
    page.goto_site("?tune=glwysen&v=2")
    page.wait_for_selector(".card dl")
    dts = page.locator(".card dt").all_inner_texts()
    assert "Source" in dts and "Notes" not in dts
    link = page.locator(".card dd a")
    assert link.get_attribute("href") == "https://trillian.mit.edu/~jc/music/abc/mirror/BrianMartin/msg/welsh_tunes_1.abc"
    assert "Transcribed by Brian Martin" not in page.locator(".card dl").inner_text()
    # With nothing to say that isn't said elsewhere on the page, no empty Details card.
    page.goto_site("alaw/difyrrwch-y-capten/")
    page.wait_for_selector(".tune-side")
    assert page.locator(".tune-side .card h2:text-is('Details')").count() == 0


def test_recently_opened(page):
    # The home page lists the last five tunes opened here, most recent first.
    page.goto_site()
    assert page.locator(".recent").count() == 0  # none yet
    for slug in ["glandyfi", "machynlleth", "nyth-y-gog", "llancesau-trefaldwyn", "cawl-cennin", "sawdl-y-fuwch", "machynlleth"]:
        page.goto_site(f"alaw/{slug}/")
        page.wait_for_selector(".score .abcjs-staff")
    page.click(".brand")
    assert page.locator(".recent a").all_inner_texts() == [
        "Machynlleth", "Sawdl y Fuwch", "Cawl Cennin", "Llancesau Trefaldwyn", "Nyth y Gog"]


def test_your_sets_on_home(page):
    # The sets made here are on the home page too, newest first, three of them and then all.
    page.goto_site()
    page.evaluate("""() => localStorage.setItem('sets', JSON.stringify([
      {id: 'a1', name: 'Tuesday', c: '', updated: 3}, {id: 'a2', name: 'Class 2', c: '', updated: 1},
      {id: 'a3', name: 'Ffair', c: '', updated: 2}, {id: 'a4', name: 'Old', c: '', updated: 0}]))""")
    page.goto_site()
    assert page.locator(".recent a").all_text_contents() == [
        "Tuesday · 0 tunes", "Ffair · 0 tunes", "Class 2 · 0 tunes", "All 4 sets"]


def test_markdown_reader_only_for_its_pages(page):
    # The Markdown reader is only loaded for About and the guides.
    requests = []
    page.on("request", lambda r: requests.append(r.url))
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert not [u for u in requests if "marked" in u]
    page.click(".sidebar-links a[href='am/']")
    page.wait_for_selector("main h1:text-is('About Y Sesiwn')")
    assert [u for u in requests if "marked" in u]


def test_history_in_details_not_on_the_score(page):
    # A long H: (history) would run off the edge of the score; it's in Details instead.
    page.goto_site("alaw/gorhoffedd-gwyr-harlech/")
    page.wait_for_selector(".score .abcjs-staff")
    assert "facsimile" not in page.inner_text(".score")
    assert "facsimile" in page.inner_text(".tune-side .card dl")


def test_transposing(page):
    page.goto_site("?tune=glandyfi")
    page.wait_for_selector(".chart .bar")
    first = lambda: page.locator(".chart .beats span").first.inner_text()
    assert first() == "G"
    page.click("#key-select [data-shift='2']")  # up a tone: G major -> A major
    page.wait_for_function("document.querySelector('.chart .beats span').textContent === 'A'")
    assert "F♯m" in page.locator(".chart").inner_text()  # Em -> F#m


@pytest.mark.parametrize("before, after", [
    ("{^F}G2", "{^G}A2"), ("{=F}G2", "{=G}A2"), ("{/^F}G2", "{/^G}A2"), ("!trill!{^F}G2", "!trill!{^G}A2"),
    ("{^FG}A2", "{^GA}B2"), ("{_G/A/}A2", "{_A/B/}B2"), ("{F}G2", "{G}A2"),
    # and the ones a first fix got wrong: two groups on one note (Diddanwch Gruffydd ap
    # Cynan), three grace notes, a grace note's length
    ("{DE}{D}D4", "{EF}{E}E4"), ("{B,DF}c2", "{CEG}d2"), ("{A/}G4", "{B/}A4"),
])
def test_transposing_grace_notes(page, before, after):
    # abcjs lost a grace note's closing brace, or a grace note, when one had an accidental:
    # Hud y Bibell's last bar, {^F}G6, came out {^GA6 in A minor. Fixed in our copy of
    # abcjs (PATCHES in download_assets.py): this fails if an update loses the fix.
    page.goto_site()
    abc = f"X:1\nL:1/8\nK:G\n{before}|\n"
    out = page.evaluate("(abc) => ABCJS.strTranspose(abc, ABCJS.renderAbc('*', abc), 2)", abc)
    assert out.split("\n")[3] == f"{after}|"


@pytest.mark.parametrize("key, before, shift, new_key, after", [
    # a mode written out: renamed as if major (Gb dorian), the notes written for F# dorian
    ("G dorian", "A2", -1, "F# dorian", "G2"), ("D dorian", "e", -1, "C# dorian", "d"),
    # a bar's accidentals: ^G made a later g sharp too
    ("D", "A ^G a g", -11, "Eb", "B, =A, B A"),
    # and a note below the middle octave lost the flat or natural it needed
    ("F", "^F A =F", -7, "Bb", "=B, D _B,"), ("Am", "^G A =G", -8, "C#m", "^B, C =B,"),
])
def test_transposing_accidentals(page, key, before, shift, new_key, after):
    # abcjs got these wrong (Cwympiad y Dail in F# dorian, Yr Hen Don in Bb, Polka'r
    # Rheilffordd in Eb). Fixed in our copy of abcjs (PATCHES in download_assets.py).
    page.goto_site()
    abc = f"X:1\nL:1/8\nK:{key}\n{before}|\n"
    out = page.evaluate("([abc, k]) => ABCJS.strTranspose(abc, ABCJS.renderAbc('*', abc), k)", [abc, shift])
    assert out.split("\n")[2:4] == [f"K:{new_key}", f"{after}|"]


@pytest.mark.parametrize("notes, played", [
    ("TE4", [2, 0]), ("TF4", [1, 0]), ("Tc4", [1, 0]),  # a trill: up to F#, G and D in D
    ("=F TE4", [1, 0]), ("=F TE4 | TE4", [2, 0]),  # a bar's accidental, until the bar line
    ("!turn!c4", [1, 0, -2]), ("!mordent!G4", [0, -1]), ("PF4", [0, 1]),
])
def test_ornaments_keep_to_the_scale(page, notes, played):
    # abcjs played a trill, turn or mordent a whole tone away (a turn: up a tone, down a
    # semitone) whatever the key. Fixed in our copy of abcjs (PATCHES in download_assets.py).
    page.goto_site()
    abc = f"X:1\nL:1/8\nK:D\n{notes}|\n"
    out = page.evaluate("""(abc) => { const v = ABCJS.renderAbc('*', abc)[0];
      const notes = v.setUpAudio().tracks.flat().filter((e) => e.cmd === 'note');
      const last = v.lines[0].staff[0].voices[0].filter((el) => el.el_type === 'note').at(-1).midiPitches[0];
      return [...new Set(notes.filter((e) => e.start >= last.start).map((e) => e.pitch - last.pitch))]; }""", abc)
    assert out == played


def drawn_range(page, abc_js):
    # The lowest and highest MIDI pitch of a tune's notes, as abcjs reads them.
    return page.evaluate("""(abc) => { const v = ABCJS.renderAbc('*', abc)[0]; v.setUpAudio();
      const p = v.lines.flatMap((l) => l.staff?.[0]?.voices?.[0] ?? []).flatMap((e) => (e.midiPitches || []).map((m) => m.pitch));
      return [Math.min(...p), Math.max(...p)]; }""", abc_js)


def test_transposing_keeps_a_sensible_range(page):
    # A key is reached up or down, whichever keeps the notes on the stave: Tros y Garreg
    # (A below middle C up to D) goes up a fifth to A minor, not down a fourth.
    page.goto_site("alaw/tros-y-garreg/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("semitones(state.bySlug.get('tros-y-garreg'), -5)") == 7
    page.click("#key-select [data-shift='-5']")
    page.wait_for_function("document.querySelector('#key-select').dataset.value === '-5'")
    assert page.get_attribute("#key-select [aria-checked=true]", "aria-label") == "A minor"
    abc = page.evaluate("""() => { const t = state.bySlug.get('tros-y-garreg');
      return ABCJS.strTranspose(t.abc, ABCJS.renderAbc('*', t.abc), semitones(t, -5)); }""")
    low, high = drawn_range(page, abc)
    assert 59 <= low and high <= 81  # E4 to A5, on the stave
    # Where the shorter way already fits, it's still the shorter way.
    assert page.evaluate("semitones(state.bySlug.get('glandyfi'), 2)") == 2
    assert page.evaluate("semitones(state.bySlug.get('glandyfi'), 0)") == 0


def test_transposing_a_part_for_voices_keeps_to_the_upper_voices(page):
    # A carol in three parts, its bass on a bass stave: a key a semitone down is a semitone
    # down, the bass line not counted as notes under the treble stave.
    page.goto_site("alaw/ar-gyfer-heddiw-r-bore/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("semitones(state.bySlug.get('ar-gyfer-heddiw-r-bore'), -1)") == -1


def test_key_arrowed_to_then_chosen_is_drawn(page):
    # The arrow keys wait a moment before drawing the key stopped on; chosen straight
    # away (Enter), it's drawn then, not left in the key before.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.focus("#key-select [aria-checked=true]")
    page.keyboard.press("ArrowRight")
    page.keyboard.press("Enter")
    page.wait_for_timeout(600)
    assert page.evaluate("document.querySelector('#key-select').dataset.value") == "1"
    assert page.evaluate("state.synth.visualObj.getKeySignature().root") == "A"  # from G


def test_abc_notation_follows_the_key(page):
    page.goto_site("alaw/glandyfi/?key=A")
    page.wait_for_selector(".score .abcjs-staff")
    page.click("details.abc summary")
    # The text is written out on the toggle event, which fires a moment after the click.
    page.wait_for_function("document.querySelector('details.abc pre').textContent.includes('\\nK:A')")
    page.click("#key-select [data-shift='0']")
    page.wait_for_function("document.querySelector('details.abc pre').textContent.includes('\\nK:G')")


def test_tempo_changes_in_the_music_follow_the_tempo(page):
    # A Q: in the music (a slower last part) is made faster or slower with the tune.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    abc = "X:1\nM:4/4\nL:1/8\nQ:1/4=100\nK:C\nCDEF GABc|\nQ:1/4=50\ncBAG FEDC|\n[Q:1/4=80] C8|]\n"
    out = page.evaluate("(a) => setTempo(a, '1/4', 120, '', 100)", abc)
    assert "Q:1/4=120\nK:C" in out and "\nQ:1/4=60\n" in out and "[Q:1/4=96]" in out
    assert page.evaluate("(a) => setTempo(a, '1/4', 100)", abc).count("Q:1/4=100") == 1
    # Against the tune's own first tempo, whatever note it counts in; a bare number is a
    # crotchet's, and is written as one (abcjs took a bare Q: for the opening tempo).
    abc = "X:1\nM:6/8\nL:1/8\nQ:3/8=60\nK:C\nCDE FGA|\nQ:90\ncBA GFE|]\n"
    assert "\nQ:1/4=60\n" in page.evaluate("(a) => setTempo(a, '3/8', 40, '', 100)", abc)
    # A Q: after the K: but before the music is the opening tempo, its words kept.
    abc = "X:1\nM:C\nL:1/8\nK:C\nQ:1/4=130 \"Maestoso\"\nK:Am\nCDEF GABc|]\n"
    assert page.evaluate("(a) => setTempo(a, '1/4', 66, '', 66)", abc) == \
        "X:1\nM:C\nL:1/8\nQ:\"Maestoso\" 1/4=66\nK:C\nK:Am\nCDEF GABc|]\n"


@pytest.mark.parametrize("slug", ["erddigan-caer-waen", "the-norman"])
def test_tempo_heard_is_the_tempo_chosen(page, slug):
    # Erddigan Caer Waen's last part has a Q:120 (Q:140 at the top): abcjs took it for the
    # tempo of the whole tune, played at 120 whatever the tempo said. The Norman's Q:1/4=130
    # after its K: played it at 130. Both play at the tempo chosen, sound and lit notes.
    page.goto_site(f"alaw/{slug}/?tempo=40")
    page.wait_for_selector(".score .abcjs-staff")
    sound, lit = page.evaluate("""() => {
      const v = state.synth.visualObj, audio = v.setUpAudio({});
      const notes = audio.tracks[0].filter((e) => e.cmd === 'note');
      const [a, b] = new ABCJS.TimingCallbacks(v, {}).noteTimings.filter((e) => e.type === 'event');
      return [audio.tempo, 60000 / ((b.milliseconds - a.milliseconds) / ((notes[1].start - notes[0].start) * 4))];
    }""")
    assert sound == 40 and round(lit) == 40


def test_chord_chart(page):
    page.goto_site("alaw/glandyfi/?v=1")  # Alawon Cymru's score
    page.open_tools()
    page.wait_for_selector(".chart .bar")
    # Two chords in a bar each get half of it (G on beat 1, D on beat 2 of 6/8).
    halves = page.evaluate("""() => [...document.querySelectorAll('.chart .beats')].filter((b) => b.children.length === 2)
      .map((b) => Math.round(100 * (b.children[1].getBoundingClientRect().left - b.getBoundingClientRect().left) / b.getBoundingClientRect().width))""")
    assert halves and all(48 <= h <= 52 for h in halves)
    assert page.locator(".chart .repeat-start").count() == 2 and page.locator(".chart .repeat-end").count() == 2
    # Chords on the score only when asked for; playback options set abcjs's switches.
    assert page.locator(".score .hide-chords").count() == 1
    page.check("text=Show chords on sheet music")
    page.wait_for_function("!document.querySelector('.score .hide-chords')")
    page.select_option("#chord-playback", "chords")
    volumes = page.evaluate("""() => { const [melody, chords] = state.synth.visualObj.setUpAudio({ voicesOff: true }).tracks
      .map((t) => [...new Set(t.filter((e) => e.cmd === 'note').map((e) => e.volume))]); return { melody, chords }; }""")
    assert volumes["melody"] == [0] and max(volumes["chords"]) > 0


def test_chords_carried_say_so(page):
    # A book's version with Alawon Cymru's chords: the chord card says where they're from.
    page.goto_site("alaw/nyth-y-gog/")
    page.wait_for_selector(".chart .bar")
    card = page.locator(".card.chords")
    assert card.locator("h2").inner_text() == "Example chords"
    assert "From Alawon Cymru's version of this tune." in card.inner_text()
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_selector(".chart .bar")
    assert card.locator("h2").inner_text() == "Cordiau enghreifftiol"
    assert "O fersiwn Alawon Cymru o'r alaw hon." in card.inner_text()


def chart_rows(page):
    """The chord chart as text: one string per row, "_" for a blank (indent) cell."""
    page.wait_for_selector(".chart .bar")
    return page.evaluate("""() => [...document.querySelectorAll('.chart-row')].map((r) => [...r.children]
      .filter((c) => !c.classList.contains('bar-no')).map((c) => c.classList.contains('spacer') ? '_' : c.innerText.replace(/\\s+/g, '')).join(' '))""")


@pytest.mark.parametrize("slug", ["ffaniglen", "glandyfi", "machynlleth", "morgawr", "ty-a-gardd", "dic-y-cymro"])
def test_chord_chart_rows_of_four(page, slug):
    # Even rows of 4 bars, whatever the lines of the sheet music (Ffaniglen's has 5 and 3).
    page.goto_site(f"alaw/{slug}/?v=1")  # version 1: Alawon Cymru's, with its chords
    assert {len(row.split()) for row in chart_rows(page)} == {4}


def test_chord_chart_endings(page):
    # Yr Eingion Dur's A part: 4 bars with a first-time ending, then the second-time
    # ending (different chords) on its own row, under the first.
    page.goto_site("?tune=yr-eingion-dur")
    rows = chart_rows(page)
    assert rows[:2] == ["DG DG DG 1.DA", "_ _ _ 2.AD"]


@pytest.mark.parametrize("slug, first_rows", [
    ("llancesau-trefaldwyn", ["DA D G A", "DA D GA D"]),
    ("byth-adre", ["A DA A AE", "A D AE A"]),
])
def test_chord_chart_same_endings(page, slug, first_rows):
    # Endings whose chords are the same (only the melody differs) become a plain repeat.
    page.goto_site(f"alaw/{slug}/?v=1")
    rows = chart_rows(page)
    assert rows[:2] == first_rows
    assert not any("1." in r or "2." in r for r in rows)
    assert "repeat-end" in page.locator(".chart-row").nth(1).locator(".bar").last.get_attribute("class")


@pytest.mark.parametrize("mode, score, chords_on_score, chart", [
    ("Print the sheet music", True, False, False),
    ("Print with chords", True, True, False),
    ("Print the chord chart", False, False, True),
])
def test_print(page, mode, score, chords_on_score, chart):
    page.goto_site("?tune=glandyfi")
    page.wait_for_selector(".chart .bar")
    # The real print dialog can't be driven: just what printing starts with (the score drawn again).
    page.evaluate("window.print = () => dispatchEvent(new Event('beforeprint'))")
    page.click("#key-select [data-shift='2']")  # prints in the key chosen on the page
    page.click("text=Print / save")
    page.click(f"[id^=print-menu] >> text='{mode}'")
    page.emulate_media(media="print")
    assert page.locator(".score").is_visible() == score
    assert page.locator(".score .abcjs-chord").first.is_visible() == chords_on_score
    assert page.locator(".chart").is_visible() == chart
    if chart:
        assert page.locator(".print-key").inner_text() == "Key: A major"
        assert page.locator("main > h1").is_visible()
    assert not page.locator(".nav").is_visible() and not page.locator(".controls").is_visible()
    assert not page.locator(".tab-line").is_visible()  # the holes or tabs menu: for playing
    # Afterwards the page is as it was.
    page.emulate_media(media="screen")
    page.evaluate("window.dispatchEvent(new Event('afterprint'))")
    assert page.evaluate("document.body.dataset.print") is None
    assert page.locator(".score .hide-chords").count() == 1


def test_print_menu(page):
    page.goto_site("?tune=glandyfi")
    page.click("text=Print / save")
    assert page.locator("[id^=print-menu]").is_visible()
    page.mouse.click(5, 900)  # clicking elsewhere closes it
    assert not page.locator("[id^=print-menu]").is_visible()
    page.goto_site("?tune=cawl-cennin")  # no chords: no chord printing, but still saving
    page.click("text=Print / save")
    assert page.locator("[id^=print-menu] button").all_inner_texts() == ["Print the sheet music", "Save as ABC", "Save as MIDI"]


SPY_SWING = """() => {
  window.swings = [];
  const Player = ABCJS.synth.SynthController;
  ABCJS.synth.SynthController = function () {
    const player = new Player(), setTune = player.setTune;
    player.setTune = (tune, userAction, params) => { window.swings.push(params.swing ?? null); return setTune.call(player, tune, userAction, params); };
    return player;
  };
}"""


def test_swing(page):
    # Hornpipes are played swung, with a switch by the key and tempo; a polka in 2/4 can be
    # (said in a phone's one line once it is); a jig in 6/8 can't.
    page.goto_site()
    page.evaluate(SPY_SWING)
    page.evaluate("navigate('alaw/pibddawns-abertawe/')")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".swing input").is_checked()
    # Swung, the score says so in its tempo mark (printed too), and to a screen reader.
    assert page.text_content(".score .abcjs-tempo").startswith("Swing")
    assert "swung" in page.get_attribute(".score svg[role=img]", "aria-label")
    page.uncheck(".swing input")
    assert page.evaluate("window.swings") == [62, None]
    assert "Swing" not in page.text_content(".score .abcjs-tempo")
    assert "swung" not in page.get_attribute(".score svg[role=img]", "aria-label")
    page.evaluate("navigate('alaw/abaty-waltham/')")  # a polka in 2/4: can swing, but doesn't to start with
    page.wait_for_selector(".score .abcjs-staff")
    assert not page.locator(".swing input").is_checked()
    assert "swung" not in page.inner_text(".controls-summary .now")
    page.check(".swing input")
    assert "swung" in page.inner_text(".controls-summary .now")
    page.evaluate("navigate('alaw/cawl-cennin/')")  # a jig in 6/8
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".swing").count() == 0


def test_words(page):
    # A song's words are shown, with a switch to hide them, off to start with, kept for that
    # tune (in "tunes", as swing is) and said in a phone's one line; a tune without words
    # has no switch.
    page.goto_site("?tune=dacw-nghariad-i-lawr-yn-y-berllan")
    page.wait_for_selector(".score .abcjs-lyric")
    assert not page.locator(".hide-words input").is_checked()
    assert "lyrics hidden" not in page.inner_text(".controls-summary .now")
    page.check(".hide-words input")
    page.wait_for_function("!document.querySelector('.score .abcjs-lyric')")
    assert "lyrics hidden" in page.inner_text(".controls-summary .now")
    assert page.evaluate("JSON.parse(localStorage.getItem('tunes'))['dacw-nghariad-i-lawr-yn-y-berllan']") == {"words": False}
    page.reload()
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".hide-words input").is_checked()
    assert page.locator(".score .abcjs-lyric").count() == 0
    page.uncheck(".hide-words input")  # back as written: forgotten
    page.wait_for_selector(".score .abcjs-lyric")
    assert page.evaluate("localStorage.getItem('tunes')") == "{}"
    page.evaluate("navigate('alaw/pontypridd/')")  # verses after the music (W:): a switch too
    page.wait_for_selector(".score .abcjs-staff")
    assert "Ym Mhontypridd" in page.inner_text(".score")
    page.check(".hide-words input")
    page.wait_for_function("!document.querySelector('.score').innerText.includes('Ym Mhontypridd')")
    page.evaluate("navigate('alaw/cawl-cennin/')")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".hide-words").count() == 0


# The holes take the words' place under the notes: with them, a song with its words only
# there has none to hide, so no switch; one with verses after the music keeps it.
def test_no_words_switch_under_holes(page):
    page.goto_site("?tune=dacw-nghariad-i-lawr-yn-y-berllan")
    page.wait_for_selector(".score .abcjs-lyric")
    page.select_option("#tab-select", "whistle-D")
    page.wait_for_selector(".score g.holes", state="attached")
    assert page.locator(".hide-words").is_hidden()
    page.select_option("#tab-select", "none")
    page.wait_for_function("!document.querySelector('.score g.holes')")
    assert page.locator(".hide-words").is_visible()
    page.select_option("#tab-select", "whistle-D")
    page.evaluate("navigate('alaw/pontypridd/')")  # verses after the music (W:)
    page.wait_for_selector(".score g.holes", state="attached")
    assert "Ym Mhontypridd" in page.inner_text(".score")
    assert page.locator(".hide-words").count() == 1 and not page.locator(".hide-words").evaluate("e => e.hidden")


def test_whistle_fingerings(page):
    page.goto_site()
    f = lambda midi, instrument="whistle-D": page.evaluate(
        "([m, w]) => { const r = fingering(m, FINGERED[w]); return r && [r.holes, r.high, ...(r.up ? ['up'] : [])]; }", [midi, instrument])
    assert f(62) == ["●●●●●●", False]   # D: all covered
    assert f(66) == ["●●●●○○", False]   # F sharp
    assert f(73) == ["○○○○○○", False]   # C sharp: all open
    assert f(74) == ["●●●●●●", True]    # D, second octave: blow harder
    assert f(72) == ["○●●○○○", False]   # C natural, cross-fingered
    assert f(61) is None and f(86) is None  # below and above a D whistle
    assert f(60, "whistle-C") == ["●●●●●●", False]
    assert f(60, "recorder") == ["●●●●●●●●", False]  # recorder: thumb and all seven covered
    assert f(65, "recorder") == ["●●●●●○●●", False]  # F, forked
    assert f(76, "recorder") == ["◐●●●●●○○", False]  # E, second octave: thumb pinched
    assert f(59, "recorder") == ["●●○○○○○○", False, "up"] and f(88, "recorder") is None  # too low: an octave up
    # Lined up under their notes, a tied note's continuation included (blank: "." in each row);
    # rests take none. Each ends in the row of room below the holes (".", blanked once drawn).
    rows = page.evaluate("""() => { const v = ABCJS.renderAbc('*', withFingerings('X:1\\nM:6/8\\nL:1/8\\nK:D\\nD3- D2 E | F2 z G z A|', FINGERED['whistle-D']))[0];
      return v.lines[0].staff[0].voices[0].filter((e) => e.el_type === 'note' && !e.rest).map((n) => (n.lyric || []).map((l) => l.syllable).join('')); }""")
    assert rows == ["●●●●●●.", ".......", "●●●●●○.", "●●●●○○.", "●●●○○○.", "●●○○○○."]
    # Two octaves below the recorder: two up, and said so.
    assert f(47, "recorder") == ["●●○○○○○○", False, "up"] and page.evaluate("fingering(47, FINGERED.recorder).up") == 2


# Every note's signs and holes are its own, in every tune, as written and in other keys: a
# note with nothing in a row has a blank there that a rest can't take (abcjs's "*" was taken
# by a rest before it, and the notes after it each got the next note's "+" or holes).
@in_pieces
def test_fingerings_under_their_own_notes(page, piece):
    page.goto_site()
    wrong = page.evaluate("""([piece, pieces]) => {
      const wrong = [];
      const said = (f) => f === null ? "?" : f === "tied" ? "" : (OCTAVES_UP[f.up] ?? "") + (f.high ? "+" : "") + f.holes;
      for (const tune of state.data.tunes.filter((_, i) => i % pieces === piece)) {
        for (const [tab, key] of [["whistle-D", 0], ["recorder", 5]]) {
          const voice = melodyVoice(tune.abc);
          const abc = withFingerings(transposeAbc(tune, tune.abc, key), FINGERED[tab], 11, voice);
          const drawn = ABCJS.renderAbc("*", abc)[0];
          drawn.setUpAudio();
          const notes = melodyNotes(abc, drawn, voice).map(({ note }) => note);
          const off = notes.findIndex((note) => {
            const f = note.midiPitches?.length ? fingering(Math.max(...note.midiPitches.map((m) => m.pitch)), FINGERED[tab]) : "tied";
            return (note.lyric ?? []).map((l) => l.syllable).join("").replaceAll(".", "") !== said(f);
          });
          if (off >= 0) { wrong.push(`${tune.slug} ${tab} ${key}: note ${off}`); break; }
        }
      }
      return wrong;
    }""", [piece, PIECES])
    assert wrong == []


# The case found: a "+" with a rest before the note without one, and after it.
def test_fingerings_around_a_rest(page):
    page.goto_site()
    rows = page.evaluate("""() => ABCJS.renderAbc('*', withFingerings('X:1\\nL:1/8\\nK:D\\nD2 z2 E2 d2|]', FINGERED['whistle-D']))[0]
      .lines[0].staff[0].voices[0].filter((e) => e.el_type === 'note' && !e.rest).map((n) => n.lyric[0].syllable)""")
    assert rows == [".", ".", "+"]


# A part for several voices: the holes, and the notes not on the whistle, are the tune's
# (the voice named Alaw, or the one its words are under), not the first voice's.
def test_fingerings_follow_the_melody_voice(page):
    page.goto_site()
    assert page.evaluate("melodyVoice(state.bySlug.get('ar-gyfer-heddiw-r-bore').abc)") == "2"  # nm="Alaw"
    assert page.evaluate("melodyVoice(state.bySlug.get('mae-gwahoddiad-version-2').abc)") == "2"  # its words
    assert page.evaluate("melodyVoice('X:1\\nK:D\\nDEF|')") is None
    # The tune's "G D G A" in its first line, not the tenor's "G D B d".
    assert page.evaluate("pitchesOf(state.bySlug.get('ar-gyfer-heddiw-r-bore')).slice(5, 9)") == [67, 62, 67, 69]
    page.goto_site("alaw/ar-gyfer-heddiw-r-bore/?tab=whistle-G")
    page.wait_for_selector(".score g.holes", state="attached")
    # The holes are under the second voice (abcjs counts from 0), and the note above says
    # how many of its notes have a "?".
    staves = page.evaluate("""() => [...document.querySelectorAll('.score .abcjs-lyric')]
      .map((t) => [...t.classList].find((c) => /^abcjs-v\\d+$/.test(c)))""")
    assert staves and set(staves) == {"abcjs-v1"}
    marks = page.evaluate("[...document.querySelectorAll('.score .abcjs-lyric .sign')].filter((t) => t.textContent === '?').length")
    assert marks > 0 and page.inner_text(".fit-note").startswith(f"{marks} notes aren't on this whistle (?).")


# Each note's box, holes and all, is where the note is: following the music while it plays
# goes by it. (A recorder note's holes, with no "8va" to say, left an empty text behind,
# boxed at the top of the music, so following scrolled the page up there.)
def test_fingered_notes_box_where_they_are(page):
    page.goto_site("alaw/walts-dinefwr/?tab=recorder")
    page.wait_for_selector(".score .holes")
    tops = page.evaluate("""() => [...document.querySelectorAll('.score .abcjs-note')].map((n) =>
      n.getBoundingClientRect().top - n.querySelector('.abcjs-notehead').getBoundingClientRect().top)""")
    assert tops and min(tops) > -60


# The holes or tabs: a menu just above the music, never folded away, so at a session it's
# found as the tune starts; the music alone is the first choice, and the one chosen at first.
@pytest.mark.parametrize("width", [390, 1280])
def test_tab_line(page, width):
    page.set_viewport_size({"width": width, "height": 844})
    page.goto_site("alaw/llancesau-trefaldwyn/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".tab-line").bounding_box()["y"] < page.locator(".score").bounding_box()["y"]
    assert page.locator("#tab-select").is_visible() and page.input_value("#tab-select") == "none"
    assert page.inner_text("#tab-select option:checked") == "Just the music"
    # Chosen, the music is drawn again under it: the menu doesn't move, the tools stay folded.
    top = page.locator("#tab-select").bounding_box()["y"]
    page.select_option("#tab-select", "whistle-D")
    page.wait_for_selector(".score .abcjs-lyric")
    assert page.locator("#tab-select").bounding_box()["y"] == top
    assert page.locator(".practice-tools").evaluate("d => !d.open")
    page.wait_for_timeout(100)  # (a toggle event would come a moment after)
    assert page.evaluate("state.practice") == {"tab": "whistle-D", "countIn": False, "click": False, "chordsOnScore": False, "open": None, "tabKnown": True, "heard": 0, "versionsSeen": False, "timesThrough": 1}
    page.reload()
    page.wait_for_selector(".score .abcjs-lyric")
    assert page.input_value("#tab-select") == "whistle-D"


# Someone who reads the music isn't asked on the home page again once they've answered on a
# tune: choosing the music alone in the menu, or playing three tunes with the music alone.
@pytest.mark.parametrize("how", ["menu", "played"])
def test_tab_question_answered_by_reading(page, how):
    page.goto_site("alaw/llancesau-trefaldwyn/")
    page.wait_for_selector(".score .abcjs-staff")
    if how == "menu":
        page.select_option("#tab-select", "whistle-D")
        page.evaluate("state.practice.tabKnown = false")
        page.select_option("#tab-select", "none")
    else:
        page.evaluate("[...state.bySlug.values()].slice(0, 2).forEach(heardWithTheMusic)")
        assert page.evaluate("state.practice.tabKnown") is False
        page.evaluate("[...state.bySlug.values()].slice(0, 2).forEach(heardWithTheMusic)")  # the same two: once each
        assert page.evaluate("state.practice.heard") == 2
        page.evaluate("heardWithTheMusic([...state.bySlug.values()][2])")
    page.wait_for_timeout(100)
    assert page.evaluate("JSON.parse(localStorage.getItem('practice')).tabKnown") is True


# A tune that goes beyond the whistle says how many notes aren't on it, and offers the
# nearest key where every note is, which the Key menu then has.
def test_whistle_out_of_range(page):
    page.goto_site()
    page.evaluate("localStorage.setItem('practice', JSON.stringify({tab: 'whistle-D', open: null, tabKnown: true}))")
    page.goto_site("alaw/tros-y-garreg/")
    page.wait_for_selector(".score g.holes", state="attached")
    # (C minor, a tone down, is drawn an octave up: every note on the whistle.)
    assert page.inner_text(".fit-note") == "10 notes aren't on this whistle (?). In C minor, every note is there."
    page.click(".fit-note .link-button")
    page.wait_for_function("document.querySelector('.fit-note').hidden")
    assert page.get_attribute("#key-select", "data-value") == "-2"
    assert page.evaluate("[...document.querySelectorAll('.score .abcjs-lyric .sign')].filter((t) => t.textContent === '?').length") == 0
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score g.holes", state="attached")
    assert page.locator(".fit-note").is_hidden()


def test_whistle_fit_note_follows_the_octave_drawn(page):
    # A key a few semitones up may be drawn an octave down, to sit on the stave (semitones):
    # what the note says isn't on the whistle is what's drawn with a "?".
    page.goto_site()
    page.evaluate("localStorage.setItem('practice', JSON.stringify({tab: 'whistle-D', open: null, tabKnown: true}))")
    page.goto_site("alaw/a-ei-di-r-deryn-du/?key=D%23")
    page.wait_for_selector(".score g.holes", state="attached")
    assert page.evaluate("semitones(state.bySlug.get('a-ei-di-r-deryn-du'), 3)") == -9  # drawn lower
    marks = page.evaluate("[...document.querySelectorAll('.score .abcjs-lyric .sign')].filter((t) => t.textContent === '?').length")
    assert marks > 0
    assert page.inner_text(".fit-note").startswith(f"{marks} notes aren't on this whistle (?).")


def test_whistle_fit_note_without_a_key(page):
    # A tune with no key (K: missing or not understood) has its "?" marks counted too; it
    # has no Key menu, so no other key is offered.
    page.goto_site()
    page.evaluate("localStorage.setItem('practice', JSON.stringify({tab: 'whistle-D', open: null, tabKnown: true}))")
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score g.holes", state="attached")
    page.evaluate("async () => { await state.loaded; state.bySlug.get('tros-y-garreg').key = null; navigate('alaw/tros-y-garreg/'); }")
    page.wait_for_function("document.querySelector('h1').textContent.includes('Tros')")
    page.wait_for_selector(".score g.holes", state="attached")
    marks = page.evaluate("[...document.querySelectorAll('.score .abcjs-lyric .sign')].filter((t) => t.textContent === '?').length")
    assert marks > 0
    assert page.inner_text(".fit-note").startswith(f"{marks} notes aren't on this whistle (?).")
    assert " In " not in page.inner_text(".fit-note")


# Above tablature, its tuning alone: players know how to read tabs.
def test_tab_key_is_the_tuning(page):
    page.goto_site()
    page.evaluate("localStorage.setItem('practice', JSON.stringify({tab: 'mandolin', open: null, tabKnown: true}))")
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text(".fingering-key").strip() == "Tuning: GDAE"
    page.select_option("#tab-select", "guitar")
    assert page.inner_text(".fingering-key").strip() == "Tuning: EADGBE"


def test_whistle_on_a_tune(page):
    page.goto_site("alaw/llancesau-trefaldwyn/")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".fingering-key").is_hidden()
    page.select_option("#tab-select", "whistle-D")
    page.wait_for_selector(".score .abcjs-lyric")
    assert page.locator(".fingering-key").is_hidden()  # every note on the whistle: nothing to say
    lyrics = lambda: "".join(page.locator(".score .abcjs-lyric").all_text_contents())
    in_d = lyrics()
    assert "?" not in in_d and "+" in in_d  # all on a D whistle, some in the second octave
    page.click("#key-select [data-shift='-5']")  # down to A: its lowest notes are below the whistle
    page.wait_for_function("(before) => [...document.querySelectorAll('.score .abcjs-lyric')].map((e) => e.textContent).join('') !== before", arg=in_d)
    assert "?" in lyrics()
    in_a = lyrics()
    page.select_option("#tab-select", "recorder")  # its lowest note is C: in A, some go an octave up
    page.wait_for_function("(before) => [...document.querySelectorAll('.score .abcjs-lyric')].map((e) => e.textContent).join('') !== before", arg=in_a)
    assert "?" not in lyrics() and "8va" in lyrics()
    assert page.locator(".score .octave-up").count() > 0  # "8va", in red
    # Drawn as circles, thumb | left hand | right hand: a wider step between the hands
    gaps = page.evaluate("""() => [...document.querySelector('.score g.holes').querySelectorAll('circle')]
      .map((c) => +c.getAttribute('cy')).map((y, i, all) => i ? Math.round(y - all[i - 1]) : 0).slice(1)""")
    assert len(gaps) == 7 and gaps[0] == gaps[3] > gaps[1] == gaps[2] == gaps[4]
    page.click("#key-select [data-shift='0']")  # back to D: all where they're written
    page.wait_for_function("() => !document.querySelector('.score .octave-up')")
    page.select_option("#tab-select", "none")
    page.wait_for_function("!document.querySelector('.score .abcjs-lyric')")
    assert page.locator(".fingering-key").is_hidden()


@pytest.mark.parametrize("path", ["alaw/llancesau-trefaldwyn/", "alaw/pibddawns-abertawe/", "alaw/tom-jones/", "",
                                  "?page=sets", "?page=set&s=bne0o", "?page=map", "?page=notes&q=D%20E%20F"])
def test_no_stray_null(page, path):
    # A missing optional part must leave nothing behind, not the word "null" or "undefined".
    page.goto_site(path)
    page.wait_for_function("document.querySelector('#main h1') && !document.querySelector('#main .loading')")
    page.wait_for_timeout(300)
    text = page.inner_text("main")
    assert "null" not in text and "undefined" not in text


def test_source_as_text_or_link(page):
    # A source that's a web address is a link; a description (a recording) is text.
    page.goto_site("alaw/unwaith-eto/")
    page.wait_for_selector(".score .abcjs-staff")
    source = page.locator(".tune-side .card dd").filter(has_text="recording of Rowan Kodratoff")
    assert source.count() == 1 and source.locator("a").count() == 0
    page.goto_site("alaw/glandyfi/?v=1")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text(".tune-side .card dd a") == "Alawon Cymru, CLERA's collection (alawoncymru.com)"  # named, not the whole address
    assert page.get_attribute(".tune-side .card dd a", "href").startswith("http://alawoncymru.com/")


def test_tunes_from_the_session(page):
    # Tunes from thesession.org: the setting's link as the source, then who added it there.
    page.goto_site("alaw/y-drochfa/")
    page.wait_for_selector(".score .abcjs-staff")
    source = page.locator(".tune-side .card dd").filter(has_text="thesession.org")
    assert source.inner_text() == "The Session (thesession.org) (added by Rowan Folk)"
    assert source.locator("a").get_attribute("href") == "https://thesession.org/tunes/17046#setting32566"
    assert "From the setting on The Session" in page.inner_text("main")  # where its chords come from
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_selector(".score .abcjs-staff")
    assert "O'r gosodiad ar The Session" in page.inner_text("main")
    # A tune already on the site gets The Session's setting as another version, so named.
    page.goto_site("alaw/deildy-aberteifi/?v=2")
    page.wait_for_selector(".score .abcjs-staff")
    assert "The Session" in page.inner_text("nav.versions")
    assert page.evaluate("search('basket of eggs')[0].slug") == "y-fasged-wyau"
    assert page.evaluate("search('bois y cware')[0].slug") == "bois-y-chwarel"


def test_say_it(page):
    # How to say a Welsh tune name, for English readers; not for English names, nor in Welsh.
    page.goto_site("alaw/machynlleth/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text(".say-words") == "ma-KHUHN-hleth"
    page.click(".say-key summary")
    assert "ch in loch" in page.inner_text(".say-key")
    page.goto_site("alaw/tom-jones/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".say").count() == 0
    page.goto_site("alaw/machynlleth/")
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".say").count() == 0


def test_save_abc_and_midi(page):
    # The tune as a file, in the key chosen on the page; the MIDI plays what the Play
    # choice says (the tune, or the tune and its chords).
    page.goto_site("alaw/glandyfi/")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    page.click("#key-select [data-shift='2']")  # G major -> A major
    page.click("text=Print / save")
    with page.expect_download() as info:
        page.click("[id^=print-menu] >> text='Save as ABC'")
    abc = open(info.value.path(), encoding="utf-8").read()
    assert info.value.suggested_filename == "glandyfi-in-A.abc"
    assert "\nK:A" in abc and "T:Glandyfi" in abc
    sizes = {}
    for play in ["Tune only", "Tune and chords"]:
        page.select_option("#chord-playback", label=play)
        page.click("text=Print / save")
        with page.expect_download() as info:
            page.click("[id^=print-menu] >> text='Save as MIDI'")
        data = open(info.value.path(), "rb").read()
        assert data[:4] == b"MThd" and info.value.suggested_filename == "glandyfi-in-A.mid"
        sizes[play] = len(data)
    assert sizes["Tune and chords"] > sizes["Tune only"]
    # A version other than the first is named as its tab is, not by its folder's number.
    page.goto_site("alaw/glandyfi/?v=1")
    page.wait_for_selector(".score .abcjs-staff")
    page.click("text=Print / save")
    with page.expect_download() as info:
        page.click("[id^=print-menu] >> text='Save as ABC'")
    assert info.value.suggested_filename == "glandyfi-version-3.abc"
    assert "\nT:Glandyfi (version 3)\n" in open(info.value.path(), encoding="utf-8").read()


def test_no_chord_box_without_chords(page):
    page.goto_site("?tune=cawl-cennin")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".card.chords").count() == 0


@pytest.mark.parametrize("query, expected", [
    ("llancesau trefalwdyn", "Llancesau Trefaldwyn"),  # a typo
    ("fran", None),                                    # accents: "Frân"
    ("mon", "Môn"),                                    # the exact name first, not "harMONi"
    ("helfa'r sgwarnog", "Hel y Sgwarnog"),            # y / yr / 'r
    ("risiart annwyl", "Rhisiart Annwyl"),             # another spelling
    ("y pyby", "Erddigan y Pibydd Coch"),              # y for i, half typed (Y Pibydd Du too: A to Z after it)
    ("pont", "Pont Cleddau"),                          # a name that starts with it, before another name of a tune ("The Pontnewydd Quickstep")
    ("pwt ar y bys", "Pwt ar y Bys"),                  # the exact name of a tune, before the same as another's other name
    ("car gwyllt", "Y Car Gwyllt"),                    # its "Y" doesn't count: before "Jig y Car Gwyllt"
    ("llwyn onn version 2", "Llwyn Onn"),              # a version, as a tune's page names it
    ("llwyn-onn-version-2", "Llwyn Onn"),              # a folder's name
    ("llwytcoed-version-3", "Jig Llwydcoed"),          # a folder's name, renamed since (moved.json)
    ("meillionen", "Meillionen Meirionnydd"),          # before "Meillionen (minor)": a name in brackets is another version
])
def test_search_by_name(page, query, expected):
    page.goto_site()
    page.fill("#hero-search", query)
    first = page.locator("#hero-suggestions li > span[lang]").first.inner_text()
    if expected:
        assert first == expected
    else:
        assert "Frân" in first


def test_search_says_the_other_name_it_found(page):
    # Found by another of its names: the list says which, beside the tune's own; not when
    # the tune's own name has it too.
    page.goto_site()
    page.fill("#hero-search", "pontnewydd quickstep")
    first = page.locator("#hero-suggestions li").first
    assert first.locator(":scope > span[lang]").inner_text() == "Cwicstep y Bontnewydd"
    assert first.locator(".aka").inner_text() == "(The Pontnewydd Quickstep)"
    page.fill("#hero-search", "pont cleddau")
    assert page.locator("#hero-suggestions li").first.locator(".aka").count() == 0
    page.fill("#hero-search", "pwt ar y bys")  # Pibddawns Pwt ar y Bys has it in its own name
    assert page.locator("#hero-suggestions .aka").count() == 0
    page.goto_site("?page=search&q=pontnewydd+quickstep")
    assert page.locator(".search-part .tune-list li").first.locator(".aka").inner_text() == "(The Pontnewydd Quickstep)"


def test_search_marks_the_types_welsh(page):
    # The types' names are Welsh in both languages, as Browse marks them, so a screen
    # reader says "Walts" and "Pibddawns" as Welsh; Other is English.
    page.goto_site()
    page.fill("#hero-search", "walts")
    page.wait_for_selector("#hero-suggestions li .what")
    assert "Walts" in page.locator("#hero-suggestions li .what [lang=cy]").all_inner_texts()
    page.goto_site("?page=search&q=pibddawns")
    page.wait_for_selector(".search-part .tune-key")
    assert "Pibddawns" in page.locator(".search-part .tune-key [lang=cy]").all_inner_texts()
    assert page.locator(".search-part .tune-key [lang=cy]:text-is('Other')").count() == 0


def test_tunes_sharing_a_name(page):
    # Different tunes with the same name are separate tunes, told apart by their source;
    # searching the name finds them all.
    page.goto_site()
    page.fill("#hero-search", "Morfa Rhuddlan")
    found = page.locator("#hero-suggestions li > span[lang]").all_inner_texts()
    assert {"Morfa Rhuddlan", "Morfa Rhuddlan (Mary Richards)", "Morfa Rhuddlan (Robin Huw Bowen)"} <= set(found)
    versions = page.evaluate("state.groups.get('morfa-rhuddlan').versions.map((v) => v.source)")
    assert versions == ["51 Welsh Airs", "Antient British Music (John Parry and Evan Williams, 1742)", "Alawon Cymru"]  # Alawon Cymru's last


def test_search_keys(page):
    # The first match is picked as the list opens (Enter opens it), and a screen reader
    # is told so; ↓ goes on to the second, and Escape closes the list.
    page.goto_site()
    page.fill("#hero-search", "llongau")
    box = page.locator("#hero-search")
    assert box.get_attribute("aria-activedescendant") == "hero-search-option-0"
    assert page.locator("#hero-search-option-0").get_attribute("aria-selected") == "true"
    page.keyboard.press("ArrowDown")
    assert box.get_attribute("aria-activedescendant") == "hero-search-option-1"
    page.keyboard.press("Escape")
    assert box.get_attribute("aria-activedescendant") is None
    page.fill("#hero-search", "xqzxqz")  # nothing found: nothing picked
    assert box.get_attribute("aria-activedescendant") is None


def test_piano_keys_in_pitch_order(page):
    # Tab and a screen reader go up the keyboard a semitone at a time.
    page.goto_site("?page=notes")
    labels = page.locator(".piano .key").evaluate_all("(keys) => keys.map((k) => k.getAttribute('aria-label'))")
    assert labels[:4] == ["G3", "G sharp 3", "A3", "A sharp 3"] and labels[-1] == "A5" and len(labels) == 27


@pytest.mark.parametrize("notes, group, how", [
    ("G B D C B G A", "glandyfi", "starts like this"),                # without its lead-in
    ("D G B D C B G A", "glandyfi", "starts like this"),              # with it
    ("G A B C E D C B", "pibddawns-caerfyrddin", "starts like this"),  # 3-note lead-in, in C
    ("D E B G F# G B G F# G", "ty-a-gardd", "after a different lead-in"),
    ("G4 F#4 G4 F#4 E4 E5 D5 B4", "nyth-y-gog", "starts like this"),  # with octaves
    ("D G B E C B G A G", "glandyfi", "close: 1 note different"),     # a wrong note
    ("B C D E C B C B A G", "machynlleth", "close: 1 note different"),  # a note missed
    ("F# E D F# G A B A F# A D", "dic-y-cymro", "close: 1 note different"),  # an extra note
])
def test_search_by_notes(page, notes, group, how):
    page.goto_site()
    results = page.evaluate("(n) => searchByNotes(n).map((r) => [r.tune.group, matchText(r)])", notes)
    # Among the first few: another tune may start the same way (listed alphabetically).
    assert any(g == group and how in h for g, h in results[:3]), results[:3]


def test_search_by_notes_counts_repeated_notes(page):
    # Typed twice, a repeated note has to be repeated in the tune; left out, it needn't be.
    page.goto_site()
    groups = lambda notes: page.evaluate("(n) => searchByNotes(n).filter((r) => !r.close).map((r) => r.tune.group)", notes)
    assert groups("F#4 A4 A4 C5 B4 B4") == ["ymgyrchdon-y-waunlwyd"]
    assert "ymgyrchdon-y-waunlwyd" in groups("F#4 A4 C5 B4") and len(groups("F#4 A4 C5 B4")) > 1


def test_search_by_notes_never_empty(page):
    page.goto_site("?page=notes")
    page.fill("#notes-search", "C C# D D# E F F# G G# A")
    assert page.locator(".notes-results li").count() == 5
    assert "nearest" in page.locator("#notes-help").inner_text()


def test_map(page):
    page.goto_site("?page=map")
    page.wait_for_selector(".wales-map .merged circle")
    # Every place is a dot of its own, or one of those merged into a dot with their number on it.
    dots = page.locator(".wales-map circle:not(.target):not(.off)").count() - page.locator(".merged text").count()
    merged = sum(int(n) for n in page.locator(".merged text").all_text_contents())
    assert dots + merged == page.locator(".place-list li").count() > 50
    caernarfon = page.evaluate("state.data.places.findIndex((p) => p.name === 'Caernarfon')")
    # Its own dot, or the numbered one it's merged into with places nearby (Llanfaglan).
    page.hover(f".target[data-place='{caernarfon}']:not(.off), .merged .target[data-places~='{caernarfon}']", force=True)
    assert "Castell Caernarfon" in page.locator(".map-popup").inner_text()
    page.goto_site("?tune=machynlleth")
    assert page.locator(".card.place h2").inner_text() == "On the map"  # not "Machynlleth" twice
    page.goto_site("alaw/llancesau-trefaldwyn/")
    assert page.locator(".card.place h2").inner_text() == "Trefaldwyn"


def test_phone_menu(browser, site):
    # On a phone the sidebar's links fold away behind Menu, and the music starts on the
    # first screen; loop, count-in, click and tablature are folded away under it.
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert not page.locator(".sidebar-links").is_visible()
    assert page.get_attribute("#menu-button", "aria-expanded") == "false"
    assert page.evaluate("document.querySelector('.score .abcjs-staff').getBoundingClientRect().top") < 844
    assert not page.locator(".practice-row").is_visible()
    page.click("#menu-button")
    assert page.locator(".sidebar-links").is_visible()
    assert page.get_attribute("#menu-button", "aria-expanded") == "true"
    page.focus(".sidebar-links a[href='map/']")
    page.keyboard.press("Escape")  # as every menu closes, back to its button
    assert not page.locator(".sidebar-links").is_visible()
    assert page.get_attribute("#menu-button", "aria-expanded") == "false"
    assert page.evaluate("document.activeElement.id") == "menu-button"
    page.click("#menu-button")
    page.click(".sidebar-links a[href='map/']")  # opening a page closes the menu
    page.wait_for_selector(".wales-map .merged circle")
    assert not page.locator(".sidebar-links").is_visible()
    context.close()


def test_focus_not_under_the_phone_top_bar(browser, site):
    # Tabbed to, a button is scrolled into sight below the pinned top bar, not under it.
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    # Through the page to Take it with you (on a phone, Share is tabbed to from the chords,
    # below it on the screen, so the page is scrolled up to it)
    # The bar where it is at each step: at the page's top it's lower, under the carthen strip.
    seen = []
    while "Add to set" not in seen and len(seen) < 60:
        page.keyboard.press("Tab")
        if page.evaluate("document.activeElement.closest('main') !== null"):
            seen.append(page.evaluate("document.activeElement.textContent.trim()"))
            top, bar = page.evaluate("[document.activeElement.getBoundingClientRect().top, document.querySelector('.topbar').getBoundingClientRect().bottom]")
            assert top >= bar, (seen[-1], top, bar)
    assert "Share" in seen and "Print / save" in seen
    context.close()


def test_short_phone_on_its_side_while_playing(browser, site):
    # A phone on its side has little height: while the player is pinned, the top bar isn't
    # pinned over it too, and the player has the top of the screen.
    context = browser.new_context(viewport={"width": 740, "height": 360}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("getComputedStyle(document.querySelector('.topbar')).position") == "sticky"
    page.evaluate("document.querySelector('.score > .audio').classList.add('playing')")
    assert page.evaluate("getComputedStyle(document.querySelector('.topbar')).position") != "sticky"
    assert page.evaluate("getComputedStyle(document.querySelector('.score > .audio')).top") == "0px"
    context.close()


def test_music_readable_on_a_phone(browser, site):
    # On a phone the music is laid out again in shorter lines, at a readable size, not
    # the tune's own lines shrunk to fit; turned on its side, it's laid out again.
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site + "alaw/a-honeyed-lip/")
    page.wait_for_selector(".score .abcjs-staff")
    scale = "(() => { const s = document.querySelector('.score [data-layout] svg'); return s.getBoundingClientRect().width / s.viewBox.baseVal.width; })()"
    assert page.evaluate(scale) > 0.65
    assert page.locator(".score .abcjs-staff").count() > 3  # three lines in the tune's own layout
    page.set_viewport_size({"width": 1300, "height": 800})
    page.wait_for_function("document.querySelectorAll('.score .abcjs-staff').length === 3")
    context.close()


def test_long_credit_on_a_phone(browser, site):
    # A long credit (C:) is split over two lines on a narrow score, and the tune type (R:,
    # shown under Details) isn't printed on the score to crowd it.
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, service_workers="block")
    page = context.new_page()
    page.goto(site + "alaw/dyffryn-clydach/")
    page.wait_for_selector(".score .abcjs-staff")
    lines = page.evaluate("[...document.querySelectorAll('.score [data-layout] svg .abcjs-composer tspan')].map((t) => t.textContent)")
    assert lines == ["Trefniant Meurig Williams", "o alaw Alyson a Ken Thomas"]
    assert page.locator(".score [data-layout] svg .abcjs-rhythm").count() == 0
    assert "ymdeithdon" not in page.inner_text(".score [data-layout]")
    context.close()


def test_practice_tools_folded_at_first(browser, site, page):
    page.goto_site("?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    assert not page.locator("#loop-select").is_visible()  # folded on a wide screen too, so the music is the page
    assert page.locator("#tab-select").is_visible()  # the holes or tabs: above the music, never folded
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    phone = context.new_page()
    phone.goto(site + "alaw/glandyfi/")
    phone.wait_for_selector(".score .abcjs-staff")
    assert not phone.locator("#loop-select").is_visible()
    # The holes or tabs, above the music, on the first screen
    assert phone.evaluate("""document.querySelector('#tab-select').getBoundingClientRect().bottom
      < Math.min(document.querySelector('.score').getBoundingClientRect().top + 1, innerHeight)""")
    phone.click(".practice-tools summary")
    assert phone.locator("#loop-select").is_visible()
    phone.click(".brand")
    phone.go_back()
    phone.wait_for_selector(".score .abcjs-staff")
    assert phone.locator("#loop-select").is_visible()  # left open
    # Under the music on a phone too, so the music starts on the first screen
    assert phone.evaluate("""document.querySelector('.practice-tools').getBoundingClientRect().top
      > document.querySelector('.score').getBoundingClientRect().bottom - 1""")
    context.close()
    page.click(".practice-tools summary")
    page.wait_for_function("state.practice.open")  # the toggle event comes a moment after the click
    page.evaluate("navigate('alaw/abaty-waltham/')")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator("#loop-select").is_visible()


def test_embed_code(page, site):
    # A tune's Share menu gives the code to put it on another website: the tune as it is on
    # the page (version, key, holes), in the page's language, as tall as its preview.
    page.goto_site("alaw/glandyfi/?v=3&key=A&tab=whistle-D")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".tune-actions .print-wrap > button:has-text('Share')")
    page.click(".print-menu button:has-text('Put it on a website')")
    page.wait_for_selector(".embed-dialog")
    preview = page.frame_locator(".embed-preview")
    preview.locator(".abcjs-staff").first.wait_for()
    page.wait_for_function("!document.getElementById('embed-code').value.includes('height=\"480\"')")  # measured
    code = page.input_value("#embed-code")
    assert code.startswith('<iframe src="https://ysesiwn.cymru/embed/glandyfi/?v=3&amp;key=A&amp;tab=whistle-D&amp;lang=en" ')
    assert 'title="Glandyfi: sheet music and playback (Y Sesiwn)"' in code and 'max-width: 720px;' in code
    height = int(code.split('height="')[1].split('"')[0])
    assert abs(height - page.evaluate("document.querySelector('.embed-preview').contentDocument.body.offsetHeight") - 8) <= 1
    assert "in A major, with tablature" in page.inner_text(".embed-dialog p")
    # The step-by-step guide, from the dialog.
    page.click(".embed-dialog a[href='mewnosod/']")
    page.wait_for_selector("article.guide h1")
    assert page.inner_text("article.guide h1") == "Put a tune on your website" and not page.locator(".embed-dialog").count()


def test_share_boxes_give_the_focus_back(page):
    # The QR code and "Put it on a website", opened from the keyboard: closed, the focus
    # is back on the Share menu's button, not lost to the page.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    share = ".tune-actions .print-wrap > button:has-text('Share')"
    for item, box in [("QR code", "dialog.qr-dialog svg.qr"), ("Put it on a website", "dialog.embed-dialog")]:
        page.focus(share)
        page.keyboard.press("Enter")
        page.focus(f".print-menu button:text-is('{item}')")
        page.keyboard.press("Enter")
        page.wait_for_selector(box)
        page.keyboard.press("Escape")
        page.wait_for_selector("dialog", state="detached")
        assert page.evaluate("document.activeElement.matches('.tune-actions .print-wrap > button')"), item
        assert page.evaluate("document.activeElement.textContent").startswith("Share")
    # The preview scrolls sideways on a small screen: by the keyboard too, as a named region.
    page.click(share)
    page.click(".print-menu button:has-text('Put it on a website')")
    box = page.locator(".embed-preview-box")
    assert box.get_attribute("tabindex") == "0" and box.get_attribute("role") == "region"
    assert page.inner_text(f"#{box.get_attribute('aria-labelledby')}") == "How it will look"


def test_embedded_tune(page, site):
    # embed/<folder>/: one tune, nothing of the site around it, as the address says (key,
    # version, holes, language); its name opens it on Y Sesiwn, in a new tab, as chosen here.
    page.goto(site + "embed/glandyfi/?v=3&key=A&tab=whistle-D&lang=cy")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("EMBED") and not page.locator(".nav, .sidebar, .site-footer").count()
    assert page.locator(".embed-brand").bounding_box()["height"] >= 24  # a target big enough to hit
    assert page.locator(".abcjs-lyric").count() > 0  # the whistle's holes
    assert page.evaluate("document.documentElement.lang") == "cy" and page.inner_text("label[for=key-select]") == "Cywair"
    assert page.input_value("#key-select") == "2" and "Chwisl" in page.inner_text(".fingering-key")
    link = page.locator("h1 a")
    assert link.get_attribute("target") == "_blank"
    assert link.get_attribute("href") == "https://ysesiwn.cymru/alaw/glandyfi/?v=3&key=A&tab=whistle-D"
    page.select_option("#key-select", "0")
    page.wait_for_function("!document.querySelector('h1 a').href.includes('key=')")
    page.fill("#tempo", "80")
    page.dispatch_event("#tempo", "change")
    assert link.get_attribute("href") == "https://ysesiwn.cymru/alaw/glandyfi/?v=3&tempo=80&tab=whistle-D"
    assert "80" in page.text_content(".score .abcjs-tempo")
    # An Alawon Cymru tune: who arranged it is on the score, and where it came from under
    # it, in the page's language. (This version is from The Session: neither.)
    assert page.locator(".embed-source").count() == 0
    page.goto(site + "embed/glandyfi/?v=1&lang=cy")
    page.wait_for_selector(".score .abcjs-staff")
    assert "Meurig Williams" in page.text_content(".score")
    source = page.locator(".embed-source a")
    assert page.inner_text(".embed-source") == "O Alawon Cymru, casgliad CLERA"
    assert source.get_attribute("href").startswith("http://alawoncymru.com/") and source.get_attribute("target") == "_blank"
    # Nothing of the reader's own: no service worker, no kept key (this page sets none).
    assert page.evaluate("'serviceWorker' in navigator ? navigator.serviceWorker.getRegistrations().then((r) => r.length) : 0") == 0
    assert page.evaluate("localStorage.getItem('tunes')") is None


def test_upcoming_sessions(page):
    # The home page lists the next few sessions in order; then, under "Also coming up: one-off dates", ones
    # on announced dates that aren't among them (up to four weeks ahead: the occasional
    # ones, easy to miss); then how many more there are in the next seven days.
    page.goto_site()
    page.wait_for_selector(".coming-up li")
    soon = page.evaluate("""async () => { const { sessions } = await loadSessions();
      const { soon, later } = comingUp(sessions); return [soon.length, later.length]; }""")
    assert soon[0] > 0  # there are weekly sessions, so the list is never empty
    # A made-up fortnight: four weekly sessions in the next few days, one on announced dates
    # among them, and another in three weeks.
    texts = page.evaluate("""() => {
      const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
      const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const weekday = (n) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day(n).getDay()];
      const at = (n, more = {}) => ({ venue: `Venue ${n}`, town: "Llandeilo", start: "19:30", id: `v${n}`,
        repeat: "weekly", day: weekday(n), ...more });
      const sessions = [at(0), at(1), at(2), at(3), at(4), at(5, { repeat: "dates", dates: [iso(day(5))] }),
        at(21, { repeat: "dates", dates: [iso(day(21))] }), at(40, { repeat: "dates", dates: [iso(day(40))] })];
      state.sessionData = Promise.resolve({ sessions });
      const box = upcomingSessions(); document.body.append(box);
      return new Promise((done) => setTimeout(() => {
        done([...box.querySelectorAll("li, p")].map((x) => x.textContent)); box.remove(); }, 50));
    }""")
    venue = lambda t: t.split(" · ")[1].split(",")[0]
    assert [venue(t) for t in texts[:3]] == ["Venue 0", "Venue 1", "Venue 2"]  # the next three, in order
    assert texts[3] == "Also coming up: one-off dates" and [venue(t) for t in texts[4:6]] == ["Venue 5", "Venue 21"]  # not 40: too far
    assert texts[6].startswith("And 2 more in the next seven days")  # Venue 3 and 4
    page.click(".coming-up a[href='sesiynau/']")
    page.wait_for_selector(".card.session")


def test_coming_up_on_the_sessions_page(page):
    # The sessions page lists every session in the next seven days at the top, then ones on
    # announced dates further ahead, each a link down to its card, even when the filters
    # had hidden it.
    page.goto_site("sesiynau/")
    page.wait_for_selector(".card.session")
    soon, later = page.evaluate("async () => { const { soon, later } = comingUp((await loadSessions()).sessions); return [soon.length, later.length]; }")
    assert page.locator(".coming-up li").count() == soon + later and soon > 0
    text = page.text_content(".coming-up")  # (the labels are shown in capitals)
    assert "Next seven days" in text and ("Further ahead" in text) == (later > 0)
    link = page.locator(".coming-up li a").first
    card = link.get_attribute("href")[1:]
    day = page.evaluate(f"async () => (await loadSessions()).sessions.find((s) => 'session-' + s.id === '{card}').day")
    page.locator(f".pills [data-day]:not([data-day='{day}'], [data-day='']):not([disabled])").first.click()  # another day: its card is hidden
    assert page.locator(f"#{card}").count() == 0
    link.click()
    page.wait_for_function(f"document.activeElement.id === '{card}'")
    assert page.url.endswith("sesiynau/")


def test_home_page_on_a_phone(browser, site):
    # The search is near the top (no pictures above it), and "What you can do" is short
    # enough to show whole.
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site)
    page.wait_for_selector(".features")
    assert not page.locator(".instruments.at-top").is_visible()
    assert page.locator("#hero-search").bounding_box()["y"] < 844 / 2
    # The picture comes near the end instead, after "What you can do".
    assert page.locator(".instruments.at-end").bounding_box()["y"] > page.locator(".features").bounding_box()["y"]
    assert page.locator(".features li").count() == 3 and page.locator(".features li").last.is_visible()
    # Surprise me is folded in the menu, so the home page's own line keeps it in sight.
    assert page.locator(".home-more button:has-text('surprise me')").is_visible()
    # Play it to me keeps its comma, so no line starts with ", or type the notes".
    if page.locator(".notes-invite .listen-start").count():
        assert page.locator(".notes-invite .listen-start").evaluate("(b) => b.parentElement.textContent.endsWith(',')")
        assert page.locator(".notes-invite .listen-start").evaluate("(b) => getComputedStyle(b.parentElement).whiteSpace") == "nowrap"
    context.close()


def test_keys_in_even_rows_on_a_tablet(browser, site):
    # A tablet upright hasn't the room for the twelve keys in a row: two rows of six, not
    # ten and two.
    context = browser.new_context(viewport={"width": 820, "height": 1180}, service_workers="block")
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    tops = page.eval_on_selector_all(".key-strip button", "(bs) => bs.map((b) => Math.round(b.getBoundingClientRect().top))")
    assert len(tops) == 12 and sorted(tops.count(t) for t in set(tops)) == [6, 6]
    context.close()


MAP_SCALE = "Number((document.querySelector('.map-canvas').style.transform.match(/scale\\(([\\d.]+)\\)/) || [0, 1])[1])"
MAP_SHIFT = "document.querySelector('.map-canvas').style.transform.match(/translate\\(([^)]*)\\)/)[1]"
DOT_SIZE = "document.querySelector('.wales-map circle:not(.target):not(.off)').getBoundingClientRect().width"


def test_map_zoom(page):
    page.goto_site("?page=map")
    page.wait_for_selector(".wales-map .merged circle")
    zoom_in, zoom_out, reset = (page.locator(".map-zoom button").nth(i) for i in range(3))
    assert zoom_out.is_disabled() and reset.is_disabled()
    size = page.evaluate(DOT_SIZE)
    zoom_in.click()
    zoom_in.click()
    assert page.evaluate(MAP_SCALE) > 3
    assert abs(page.evaluate(DOT_SIZE) - size) < 0.5  # dots keep their size on screen
    # Dragging moves about, and a drag that ends on a dot doesn't open it.
    before = page.evaluate(MAP_SHIFT)
    box = page.locator(".map-view").bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(cx, cy)
    page.mouse.down()
    page.mouse.move(cx + 60, cy + 40, steps=5)
    page.mouse.up()
    assert page.evaluate(MAP_SHIFT) != before
    assert page.locator(".map-popup").is_hidden()
    # Clicking a dot still opens its popup, next to the dot.
    merthyr = page.evaluate("state.data.places.findIndex((p) => p.name === 'Merthyr Tudful')")
    # Scrolling a dot into view once scrolled the zoomed map's own (clipped) view,
    # which then threw every zoom off; the view can't be scrolled now.
    page.locator(".target").nth(merthyr).scroll_into_view_if_needed()
    reset.click()
    assert page.evaluate(MAP_SCALE) == 1 and reset.is_disabled()
    # Merthyr, Cyfarthfa, Cefn Coed and Dowlais are one dot at first, which lists them all...
    assert page.locator(f".target[data-place='{merthyr}']").is_hidden()
    dot = page.locator(f".target[data-places~='{merthyr}']").bounding_box()
    page.mouse.click(dot["x"] + dot["width"] / 2, dot["y"] + dot["height"] / 2)
    assert all(name in page.inner_text(".map-popup") for name in ["Merthyr Tudful", "Cyfarthfa", "Dowlais"])
    page.click("h1")
    # ...and come apart when zoomed in.
    page.mouse.move(dot["x"] + dot["width"] / 2, dot["y"] + dot["height"] / 2)
    page.keyboard.down("Control")
    page.mouse.wheel(0, -300)  # a trackpad pinch
    page.keyboard.up("Control")
    assert page.evaluate(MAP_SCALE) > 1
    assert page.locator(f".target[data-places~='{merthyr}']").count() == 0
    dot = page.locator(f".target[data-place='{merthyr}']").bounding_box()
    page.mouse.click(dot["x"] + dot["width"] / 2, dot["y"] + dot["height"] / 2)
    assert "Merthyr Tudful" in page.inner_text(".map-popup")
    popup = page.locator(".map-popup").bounding_box()
    assert abs(popup["x"] + popup["width"] / 2 - (dot["x"] + dot["width"] / 2)) < popup["width"]
    # A plain wheel scrolls the page, not the map.
    reset.click()
    page.mouse.wheel(0, 200)
    assert page.evaluate(MAP_SCALE) == 1
    # The keyboard: + zooms, the arrows move about, 0 shows all of Wales.
    page.focus(".map-view")
    page.keyboard.press("+")
    assert page.evaluate(MAP_SCALE) > 1
    before = page.evaluate(MAP_SHIFT)
    page.keyboard.press("ArrowRight")
    assert page.evaluate(MAP_SHIFT) != before
    page.keyboard.press("0")
    assert page.evaluate(MAP_SCALE) == 1
    # Dragging a box with the mouse zooms to it, centred there, and doesn't open a dot.
    box = page.locator(".map-view").bounding_box()
    left, top = box["x"] + box["width"] * 0.3, box["y"] + box["height"] * 0.6
    page.mouse.move(left, top)
    page.mouse.down()
    page.mouse.move(left + box["width"] / 4, top + box["height"] / 4, steps=5)
    assert page.locator(".map-box").is_visible()
    page.mouse.up()
    assert page.locator(".map-box").is_hidden()
    assert 3.5 < page.evaluate(MAP_SCALE) < 4.5  # a quarter of the map, so about 4 times
    assert page.locator(".map-popup").is_hidden()
    # Its centre is the view's centre now.
    tx, ty = (float(v.strip("px")) for v in page.evaluate(MAP_SHIFT).split(","))
    scale = page.evaluate(MAP_SCALE)
    cx, cy = box["width"] * (0.3 + 1 / 8), box["height"] * (0.6 + 1 / 8)
    assert abs(tx + cx * scale - box["width"] / 2) < 2 and abs(ty + cy * scale - box["height"] / 2) < 2
    # Zoomed in, a plain drag moves about; Shift + drag draws another box.
    mx, my = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(mx - 20, my - 20)
    page.keyboard.down("Shift")
    page.mouse.down()
    page.mouse.move(mx + 20, my + 20, steps=5)
    page.mouse.up()
    page.keyboard.up("Shift")
    assert page.evaluate(MAP_SCALE) == 8  # as far as it goes
    reset.click()


def test_map_pinch_on_a_phone(browser, site):
    # A real two-finger pinch, one-finger drag and double-tap (Chrome's touch emulation).
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site + "?page=map")
    page.wait_for_selector(".wales-map .merged circle")
    cdp = context.new_cdp_session(page)
    box = page.locator(".map-view").bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    touch = lambda kind, points: cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})
    fingers = lambda gap: [{"x": cx - gap, "y": cy, "id": 0}, {"x": cx + gap, "y": cy, "id": 1}]
    touch("touchStart", fingers(20))
    for gap in range(25, 90, 5):
        touch("touchMove", fingers(gap))
    touch("touchEnd", [])
    scale = page.evaluate(MAP_SCALE)
    assert scale > 2
    before = page.evaluate(MAP_SHIFT)
    touch("touchStart", [{"x": cx, "y": cy, "id": 0}])
    for d in range(5, 60, 5):
        touch("touchMove", [{"x": cx + d, "y": cy + d, "id": 0}])
    touch("touchEnd", [])
    assert page.evaluate(MAP_SHIFT) != before and page.evaluate(MAP_SCALE) == scale
    page.wait_for_timeout(600)  # after a swipe, Chrome takes the next tap as "stop scrolling", not a click
    page.locator(".map-zoom button").nth(2).tap()  # all of Wales again
    assert page.evaluate(MAP_SCALE) == 1
    # A double-tap zooms in. Away from the dots (the centre is on Aberystwyth's): a tap on one
    # opens its popup too, which on a busy machine could push the second tap out of time.
    ty = box["y"] + box["height"] * 0.6
    assert page.evaluate(f"!document.elementFromPoint({cx}, {ty}).closest('.target')")
    for _ in range(2):
        touch("touchStart", [{"x": cx, "y": ty, "id": 0}])
        touch("touchEnd", [])
        page.wait_for_timeout(80)
    assert page.evaluate(MAP_SCALE) == 2
    context.close()


def test_drags_on_a_phone(browser, site):
    # A real one-finger drag (Chrome's touch emulation) along the player's position bar,
    # before anything has played, then Play: it starts there, not at the beginning. And
    # the piano's keys, wider than a phone, scroll sideways in their strip, not the page.
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    cdp = context.new_cdp_session(page)
    touch = lambda kind, points: cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})

    def drag(x, y, dx):
        touch("touchStart", [{"x": x, "y": y, "id": 0}])
        for d in range(5, abs(dx), 5):
            touch("touchMove", [{"x": x + (d if dx > 0 else -d), "y": y, "id": 0}])
        touch("touchEnd", [])

    page.goto(site + "?tune=glandyfi")
    page.locator(".seek-track").scroll_into_view_if_needed()
    box = page.locator(".seek").bounding_box()
    drag(box["x"] + 5, box["y"] + box["height"] / 2, int(box["width"] * .6))
    at = int(page.input_value(".seek"))
    assert 40 <= at <= 80 and page.evaluate("scrollX") == 0
    page.wait_for_timeout(600)  # after a swipe, Chrome takes the next tap as "stop scrolling", not a click
    page.locator(".abcjs-midi-start").tap()
    page.wait_for_function("document.querySelector('.abcjs-midi-start').classList.contains('abcjs-pushed')")
    assert page.evaluate("state.synth.percent") * 100 >= at - 5
    page.locator(".abcjs-midi-start").tap()  # pause

    page.goto(site + "?page=notes")
    strip = page.locator(".piano-wrap")
    strip.scroll_into_view_if_needed()
    box = strip.bounding_box()
    drag(box["x"] + box["width"] - 30, box["y"] + box["height"] * .85, -200)
    page.wait_for_timeout(600)
    assert page.eval_on_selector(".piano-wrap", "e => e.scrollLeft") > 100
    assert page.evaluate("scrollX") == 0 and page.input_value(".notes-search input") == ""  # scrolled, no key played
    context.close()


def test_map_on_a_phone(browser, site):
    # Tapping a dot opens its popup, which stays open after the finger lifts (issue #8);
    # tapping elsewhere closes it.
    context = browser.new_context(viewport={"width": 390, "height": 800}, has_touch=True, is_mobile=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site + "?page=map")
    page.wait_for_selector(".wales-map .merged .target")
    caernarfon = page.evaluate("state.data.places.findIndex((p) => p.name === 'Caernarfon')")
    page.tap(f".target[data-place='{caernarfon}']:not(.off), .merged .target[data-places~='{caernarfon}']", force=True)
    page.wait_for_timeout(600)  # longer than the delay before a mouse-out closes it
    assert page.locator(".map-popup").is_visible()
    assert "Castell Caernarfon" in page.locator(".map-popup").inner_text()
    page.tap("h1")
    assert not page.locator(".map-popup").is_visible()
    context.close()


@pytest.mark.parametrize("lang", ["en", "cy"])  # Welsh labels are often longer
@pytest.mark.parametrize("path", ["", "?page=browse", "?tune=glandyfi", "?tune=llancesau-trefaldwyn", "?page=map",
                                  "?page=offline", "?page=about", "?page=add", "?page=embed", "?page=contact",
                                  "?page=notes&q=D%20G%20B%20D%20C%20B%20G%20A", "embed/glandyfi/?tab=whistle-D",
                                  # a set's name of one long word
                                  "?set=3Uh10k~c4hhw&n=Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch"])
def test_fits_a_phone(browser, site, path, lang):
    context = browser.new_context(viewport={"width": 360, "height": 800}, service_workers="block")
    page = context.new_page()
    page.goto(site)
    page.evaluate(f"localStorage.setItem('lang', '{lang}')")
    page.goto(site + path)
    page.wait_for_timeout(700)
    assert page.evaluate("document.documentElement.scrollWidth") <= 360
    context.close()


@pytest.mark.parametrize("path", ["?tune=glandyfi", "?tune=llancesau-trefaldwyn"])
def test_fits_a_phone_with_everything_open(browser, site, path):
    # The folds (the ABC, how to say it, the practice tools) open: still no sideways scroll.
    context = browser.new_context(viewport={"width": 360, "height": 800}, service_workers="block")
    page = context.new_page()
    page.goto(site + path)
    page.wait_for_selector(".score .abcjs-staff")
    page.evaluate("document.querySelectorAll('details').forEach((d) => { d.open = true; })")
    page.wait_for_timeout(300)
    assert page.evaluate("document.documentElement.scrollWidth") <= 360
    context.close()


def test_home_page(page):
    page.goto_site()
    features = page.locator(".features li").all_inner_texts()
    assert len(features) == 3 and any(f.startswith("Chords\n") for f in features)
    # No red button competes with the search: Surprise me is a plain one, and finding a
    # tune by its notes is a line of text.
    assert page.locator("main button.primary:visible").count() == 0
    assert page.locator(".notes-invite a[href='nodau/']").is_visible()  # and, with a microphone, Play it to me
    assert page.locator(".offline-card").is_visible()
    # One Surprise me, where it is on every other page: the sidebar's, not the home page's line too.
    assert page.locator("#surprise-sidebar").is_visible() and not page.locator(".home-more button:has-text('surprise me')").is_visible()
    # One search box on the home page: its own big one, not the sidebar's too.
    assert page.locator("#hero-search").is_visible() and not page.locator("#search-input").is_visible()
    # Browsing every tune has its own page; the home page links to it.
    assert page.locator(".tune-list").count() == 0
    page.click(".home-more a:has-text('browse all')")
    page.wait_for_selector(".tune-list li", state="attached")
    assert page.locator("details.all-tunes").evaluate("d => d.open")  # all of them, as it says
    assert page.locator(".tune-list li").count() == len(page.evaluate("state.groupList"))


# The Welsh year: around Calan Gaeaf, the Mari Lwyd, Calennig and the other old feast days,
# the carthen is in the season's colours and the home page says what the day is, with its
# tunes; the rest of the year, neither.
def test_seasons(page, site):
    def on(day):
        page.clock.set_fixed_time(f"{day}T12:00:00")
        page.goto_site()
        return page.evaluate("document.documentElement.dataset.season ?? null")
    assert on("2026-10-31") == "calan-gaeaf"
    assert page.locator(".season h2").inner_text() == "Calan Gaeaf, the first day of winter"
    assert "Gwrachod Llanddona" in page.locator(".season li").all_inner_texts()
    assert "carthen-calan-gaeaf.svg" in page.evaluate("getComputedStyle(document.body).backgroundImage")
    page.click(".season li a >> nth=0")  # its tunes are links to them
    page.wait_for_selector(".score svg")
    # On every page: the carthen, and the season's token pinned on after the site's name (not
    # in full screen, where the name isn't).
    assert "carthen-calan-gaeaf.svg" in page.evaluate("getComputedStyle(document.body).backgroundImage")
    assert page.locator(".brand .brand-season[src$='hwch-ddu-gwta.svg']").is_visible()
    assert page.locator(".brand").get_attribute("href") and page.locator(".brand").inner_text().strip() == "Y Sesiwn"
    assert on("2026-12-25") == "nadolig"
    # Where to find a plygain this year: a link out, in a new tab.
    link = page.locator(".season p a")
    assert link.get_attribute("href") == "https://www.plygain.cymru/" and link.get_attribute("target") == "_blank"
    assert on("2026-12-31") == "calennig" and on("2027-01-01") == "calennig"  # New Year's Eve, in the Mari Lwyd's weeks
    assert on("2027-01-02") == "mari-lwyd"
    assert on("2027-01-13") == "calennig"  # the Hen Galan
    assert on("2027-03-01") == "gwyl-dewi" and on("2028-02-29") == "gwyl-dewi"
    assert on("2027-06-13") is None
    assert page.locator(".season").count() == 0 and page.locator(".brand-season").count() == 0
    assert 'carthen.svg' in page.evaluate("getComputedStyle(document.body).backgroundImage")
    # Every season's tunes are on the site (a renamed tune would quietly drop out of its list).
    missing = page.evaluate("SEASONS.flatMap((s) => s.tunes.filter((slug) => !state.groups.has(slug)))")
    assert missing == []
    # And any season can be seen at any time, with ?season=, Welsh and all.
    page.goto_site("?season=mari-lwyd")
    page.click(".lang-switch [data-lang=cy]")
    assert page.locator(".season h2").inner_text() == "Mae'r Fari Lwyd wrth y drws"
    assert page.locator(".season img").get_attribute("alt").startswith("Y Fari Lwyd")


# The holes or tabs can be chosen on the home page, before the first tune; the music alone
# is chosen at first, and is a choice like the others.
def test_tablature_chosen_on_the_home_page(page):
    page.goto_site()
    page.wait_for_selector(".features")
    assert page.locator(".tab-choice [aria-checked=true]").inner_text() == "Just the music"
    page.click(".tab-choice button:has-text('Descant recorder')")
    assert page.inner_text(".tab-said") == "Descant recorder under the notes, on every tune. Kept on this device."
    assert page.evaluate("state.practice") == {"tab": "recorder", "countIn": False, "click": False, "chordsOnScore": False, "open": None, "tabKnown": True, "heard": 0, "versionsSeen": False, "timesThrough": 1}
    page.goto_site("alaw/llancesau-trefaldwyn/")
    page.wait_for_selector(".score g.holes", state="attached")
    assert page.locator(".tab-invite").is_hidden() and page.input_value("#tab-select") == "recorder"
    # And in the practice tools' menu, the music alone is named as it is in the pills.
    assert page.locator("#tab-select option[value=none]").text_content() == "Just the music"


# The holes or tabs are one choice of several: radio buttons, one tab stop, and the arrow
# keys choose the next (and the language switch the same).
def test_tablature_choice_is_radio_buttons(page):
    page.goto_site()
    page.wait_for_selector(".tab-welcome")
    group = page.locator(".tab-choice")
    assert group.get_attribute("role") == "radiogroup" and group.locator("[role=radio]").count() == 5
    assert group.locator("[tabindex='0']").inner_text() == "Just the music"
    group.locator("[aria-checked=true]").focus()
    page.keyboard.press("ArrowRight")
    assert page.evaluate("document.activeElement.textContent") == "Whistle in D"
    assert group.locator("[aria-checked=true]").inner_text() == "Whistle in D" and group.locator("[tabindex='0']").count() == 1
    assert page.evaluate("state.practice.tab") == "whistle-D"
    page.keyboard.press("End")
    assert page.evaluate("state.practice.tab") == "guitar"
    page.keyboard.press("ArrowRight")  # round to the first
    assert page.evaluate("state.practice.tab") == "none"
    assert page.get_attribute(".lang-switch", "role") == "radiogroup"
    page.focus(".lang-switch [aria-checked=true]")
    page.keyboard.press("ArrowLeft")
    assert page.inner_text("h1") == "Croeso i'r Sesiwn!"
    assert page.evaluate("document.activeElement.dataset.lang") == "cy"


# On the home page the holes or tabs come just after the ways in, on a first visit; once
# there's anything of yours they step aside, as What you can do does (the tune has its own).
def test_tablature_welcome_on_a_first_visit(page):
    page.goto_site()
    page.wait_for_selector(".tab-welcome")
    assert page.locator(".tab-welcome").bounding_box()["y"] < page.locator(".features").bounding_box()["y"]
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.goto_site()
    page.wait_for_selector(".recent-list")
    assert page.locator(".tab-welcome").count() == 0 and page.locator(".features").count() == 0


# Coming up, beside the left column, doesn't push the offline card away from what's above it.
def test_home_no_gap_above_the_offline_card(browser, site):
    context = browser.new_context(viewport={"width": 1440, "height": 900}, service_workers="block")
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.evaluate("localStorage.setItem('practice', JSON.stringify({tab: 'none', open: null, tabKnown: true}))")
    page.goto(site + "?season=calan-gaeaf")  # a season's card, too, whatever the date
    page.wait_for_selector(".recent-list")
    above = page.locator(".season").bounding_box()
    card = page.locator(".offline-card").bounding_box()
    assert card["y"] - (above["y"] + above["height"]) < 60
    context.close()


# A page's text, sidebar and footer as the reader sees them, except what is English on
# purpose: the "English" button, browsers' own menu names, and code examples.
VISIBLE_TEXT = """() => {
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement.closest('.lang-switch, .suggestions, strong[lang="en"], pre, code, style, .abcjs-css-warning')) texts.push(walker.currentNode.textContent.trim());
  }
  for (const n of document.querySelectorAll('[placeholder], [title]')) {
    if (!n.closest('.lang-switch')) texts.push(n.getAttribute('placeholder') ?? '', n.getAttribute('title') ?? '');
  }
  return texts.filter(Boolean).join('\\n');
}"""


def test_welsh_home_page(page):
    import re
    page.goto_site("?season=calan-gaeaf")  # with a season's card, whatever the date
    assert page.locator(".season").is_visible()
    assert page.evaluate("document.documentElement.lang") == "en"
    assert page.get_attribute(".lang-switch [data-lang=en]", "aria-checked") == "true"
    english = page.evaluate(VISIBLE_TEXT)
    page.click(".lang-switch [data-lang=cy]")
    assert page.inner_text("h1") == "Croeso i'r Sesiwn!"
    assert page.evaluate("document.documentElement.lang") == "cy"
    assert page.get_attribute(".lang-switch [data-lang=cy]", "aria-checked") == "true"
    assert page.inner_text("#surprise-sidebar") == "Alaw ar hap"
    assert page.get_attribute("#search-input", "placeholder") == "Chwilio am alaw…"
    assert page.locator(".features li").count() == 3
    # Nothing left in English: no sentence of the English page shows up in the Welsh one.
    welsh = page.evaluate(VISIBLE_TEXT)
    # Sessions' own names stay as they are, as do the Welsh words in the English (a season's verse, tune names).
    names = set(page.locator(".coming-up li a").all_inner_texts()) | set(page.locator("main [lang=cy]").all_inner_texts())
    # Nor a place's name and a time, as in "Coming up" (", Llanfyllin, 7", of 7:30): some towns
    # are called the same in both, and the list changes with the date.
    just_names = lambda f: all(word[0].isupper() for word in re.findall(r"[^\W\d_]+", f))
    fragments = {f.strip() for f in re.split(r"[.:;?!()\n]", english) if len(f.strip()) >= 12 and not any(f.strip() in n for n in names)}
    assert fragments and not [f for f in fragments if f in welsh and not just_names(f)]
    # The choice is remembered.
    page.reload()
    page.wait_for_function("typeof state !== 'undefined' && state.data")
    assert page.inner_text("h1") == "Croeso i'r Sesiwn!"
    assert page.evaluate("location.pathname") == "/cy/"  # the address says it's Welsh: the one to send
    page.click(".sidebar-links a[href='cy/pori/']")
    page.wait_for_selector(".tune-list li", state="attached")
    assert page.evaluate("location.pathname") == "/cy/pori/"
    assert page.get_attribute("#main", "lang") == "cy"
    assert page.inner_text("main h1") == "Pori yn ôl math a chywair"
    page.click(".brand")
    page.click(".lang-switch [data-lang=en]")
    assert page.evaluate("location.pathname") == "/"
    assert page.inner_text("h1").replace("\u00a0", " ") == "Croeso! Welcome to Y Sesiwn"
    assert page.inner_text("#surprise-sidebar") == "Surprise me"
    assert page.evaluate(VISIBLE_TEXT) == english


# GitHub's and other tools' own names, left in English in the Welsh guides.
ENGLISH_ON_PURPOSE = {"abcjs Quick Editor", "Add file → Create new file", "Commit changes…", "Propose changes",
                      "Create pull request", "Edit this file", "pull request", "Add to Home Screen",
                      "Windows, Mac, Linux", "F2 F GFG | AFD DFA | …", "Google Sites",  # the platforms' own names
                      # Welsh on the English pages too
                      "Diolch yn fawr", "Cymdeithas Offerynnau Traddodiadol Cymru", "Alawon Sesiwn",  # and CLERA's tune books
                      "Nadolig Llawen", "Blwyddyn Newydd Dda"}  # the season's token's greeting, in December and at New Year


@pytest.mark.parametrize("path", [
    "?page=browse", "?page=browse&type=Jig&key=D%20major", "?page=notes&q=D%20G%20B%20D%20C%20B%20G%20A",
    "?tune=glandyfi&v=2", "?tune=machynlleth", "?tune=llancesau-trefaldwyn", "?page=map", "?page=offline",
    "?page=about", "?page=add", "?page=fix", "?page=embed", "?page=contact&about=glandyfi-version-2",
    "?page=set&s=bne0o.6m42r~2&name=Nos%20Iau", "?page=sets",
])
def test_every_page_in_welsh(page, path):
    # Switching to Welsh on a page redraws it, with no English left: no sentence of the
    # English page shows up in the Welsh one, except the tunes' own words (titles,
    # sources, notes), which stay as written.
    import re
    ready = "typeof state !== 'undefined' && state.data && document.querySelector('#main h1') && !document.querySelector('#main .loading')"
    page.goto_site(path)
    page.wait_for_function(ready)
    english = page.evaluate(VISIBLE_TEXT)
    data = page.evaluate("JSON.stringify(state.data)")
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_function(f"document.querySelector('#main').lang === 'cy' && {ready}")
    welsh = page.evaluate(VISIBLE_TEXT)
    fragments = {f.strip() for f in re.split(r"[.:;?!()\n]", english) if len(f.strip()) >= 12}
    tune_words = lambda f: re.sub(r" · \d+$", "", f) in data  # e.g. a type, "Pibddawns · 29"
    # The phone's one line, a key in short and the tempo, reads the same in Welsh ("G, 112 bpm")
    key_line = lambda f: re.fullmatch(r"[A-G][#b]?( [a-z]{3})?( → [A-G][#b]?( [a-z]{3})?)?, \d+ bpm", f)
    # A version's note is its source and time signature (and keys, in Welsh): "Alawon Cymru · 4/4"
    version_note = lambda f: all(p in data or re.fullmatch(r"\d+/\d+|C\|?", p) for p in f.strip("· ").split(" · "))
    left = [f for f in fragments if f in welsh and not tune_words(f) and not key_line(f) and not version_note(f)
            and f not in ENGLISH_ON_PURPOSE]
    assert len(fragments) > 5 and not left, left


def test_welsh_browser_gets_welsh(browser, site):
    context = browser.new_context(locale="cy-GB", service_workers="block")
    page = context.new_page()
    page.goto(site)
    page.wait_for_selector("h1")
    assert page.inner_text("h1") == "Croeso i'r Sesiwn!"
    context.close()


@pytest.mark.parametrize("user_agent, touch, says", [
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
     False, "File → Add to Dock"),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0", False, "Firefox can't install"),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36",
     False, "install icon at the right-hand end of the address bar"),
    ("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36",
     True, "Add to Home screen"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
     True, "Add to Home Screen"),
])
def test_install_card(browser, site, user_agent, touch, says):
    # How to install depends on the device and browser; the card should say the right thing.
    context = browser.new_context(user_agent=user_agent, has_touch=touch, service_workers="block")
    page = context.new_page()
    page.goto(site + "?page=offline")  # the home page's card only links here
    assert says in page.locator("main").inner_text()  # the card, or the list of steps under it
    context.close()


def test_install_button(page):
    # Chrome and Edge offer their own install dialog; the card's button opens it.
    page.goto_site()
    page.evaluate("""() => { const e = new Event("beforeinstallprompt");
      e.prompt = () => { window.prompted = true; }; e.userChoice = Promise.resolve({ outcome: "accepted" });
      window.dispatchEvent(e); }""")
    page.click("text=Install the app")
    assert page.evaluate("window.prompted")


def test_works_offline(browser, site):
    context = browser.new_context()  # service worker allowed
    page = context.new_page()
    page.goto(site)
    page.wait_for_function("navigator.serviceWorker.controller !== null", timeout=30000)
    context.set_offline(True)
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".score .abcjs-note").count() > 20
    # A tune's own page isn't kept offline: the app stands in for it.
    page.goto(site + "alaw/llancesau-trefaldwyn/?v=1")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text("main h1") == "Llancesau Trefaldwyn"
    page.click(".sidebar-links a[href='map/']")
    page.wait_for_selector(".wales-map .merged circle")
    assert page.url == site + "map/"
    context.close()


def test_with_the_offline_copy(browser, site):
    # Once sw.js answers for the site: tunes.json is fetched once a visit, not twice
    # (as a <link rel="preload"> was), and an address with no page says so (the server's
    # 404), rather than showing the home page as if the address were right.
    context = browser.new_context()  # service worker allowed
    page = context.new_page()
    page.goto(site)
    page.wait_for_function("navigator.serviceWorker.controller !== null", timeout=30000)
    requests = []
    page.on("request", lambda r: requests.append(r.url) if r.url.endswith("tunes.json") else None)
    page.reload()
    page.wait_for_selector(".features")
    page.wait_for_timeout(300)
    assert len(requests) == 1
    answer = page.goto(site + "no-such-page/")
    assert answer.status == 404 and not page.locator(".features").count()
    context.close()


SAVED_SOUNDS = """async () => (await Promise.all((await caches.keys()).filter((k) => k.startsWith("sounds-"))
  .map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat()"""


@pytest.mark.parametrize("phone", [False, True])
def test_piano_sounds_offline(browser, site, phone):
    # On a computer every piano note is saved for offline playback once something has
    # been played (none for someone who only reads the music); on a phone's data, only
    # when asked (the offline card's Save them now).
    android = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36"
    context = browser.new_context(**({"user_agent": android, "is_mobile": True, "has_touch": True,
                                       "viewport": {"width": 390, "height": 844}} if phone else {}))
    page = context.new_page()
    page.goto(site + "?page=offline")
    page.wait_for_function("state.sounds !== null", timeout=30000)
    all_saved = "state.sounds.saved === state.sounds.total"
    page.wait_for_timeout(1000)
    assert not page.evaluate(SAVED_SOUNDS)  # nothing played yet: no sounds
    if phone:
        page.click("button.save-sounds")
    else:
        page.goto(site + "?page=notes")
        page.click(".piano [data-midi='67']")  # a key of the keyboard
        page.goto(site + "?page=offline")
        page.wait_for_function("state.sounds !== null", timeout=30000)
    page.wait_for_function(all_saved, timeout=30000)
    assert "Saved on this device" in page.inner_text(".offline-card")
    context.close()


def test_new_version_straight_away(browser, site):
    # Someone who has used the site before opens a link after an update: online, they get
    # the new version at once, not their saved copy (which may not know a new kind of
    # link); offline, the saved copy.
    import build_site
    app = build_site.OUT / "app.js"
    original = app.read_text(encoding="utf-8")
    context = browser.new_context()  # service worker allowed
    page = context.new_page()
    try:
        page.goto(site)
        # Polled on a timer: this page gets no animation frames, which wait_for_function polls on by default.
        page.wait_for_function("navigator.serviceWorker.controller !== null", polling=100, timeout=30000)
        saved_at = app.stat().st_mtime
        app.write_text(original + "\nwindow.newVersion = true;\n", encoding="utf-8")  # a deploy
        # The test server's "last modified" is to the second: written in the same second
        # as the copy just saved, the server would answer "not modified".
        os.utime(app, (saved_at + 2, saved_at + 2))
        page.goto(site + "?set=5A3V~h&n=Nos%20Iau")
        page.wait_for_selector(".set-list li", state="attached")
        assert page.evaluate("window.newVersion") is True
        context.set_offline(True)
        page.goto(site + "?set=5A3V~h&n=Nos%20Iau")
        page.wait_for_selector(".set-list li", state="attached")
        assert page.evaluate("window.newVersion") is None  # offline: the saved copy
    finally:
        app.write_text(original, encoding="utf-8")
        context.close()


def test_first_visit_downloads_once(browser, site):
    # The offline copy is saved without downloading again what the page has just loaded
    # (the server answers "not modified").
    from conftest import SERVED
    context = browser.new_context()  # service worker allowed
    page = context.new_page()
    SERVED.clear()
    page.goto(site)
    page.wait_for_function("navigator.serviceWorker.controller !== null", timeout=30000)
    for path in ["/tunes.json", "/app.js", "/style.css"]:
        assert [status for p, status in SERVED if p == path].count(200) == 1, path
    context.close()


def test_a_deploy_updates_the_offline_copy(browser, site):
    # Someone who has visited before comes back after a deploy: the files that changed
    # are saved anew, even with the old ones still in the browser's own cache.
    import time
    import build_site
    out = build_site.OUT
    originals = {name: (out / name).read_text(encoding="utf-8") for name in ["app.js", "style.css", "sw.js"]}
    context = browser.new_context()  # service worker allowed
    page = context.new_page()
    try:
        page.goto(site)
        # Polled on a timer: this page gets no animation frames, which wait_for_function polls on by default.
        page.wait_for_function("navigator.serviceWorker.controller !== null", polling=100, timeout=30000)
        page.goto(site + "?tune=glandyfi")
        page.wait_for_selector(".score .abcjs-staff")
        time.sleep(1.1)  # the test server's "last modified" is to the second
        (out / "app.js").write_text(originals["app.js"] + "\nwindow.deployed = 2;\n", encoding="utf-8")
        (out / "style.css").write_text(originals["style.css"] + "\n/* deployed */\n", encoding="utf-8")
        (out / "sw.js").write_text(re.sub(r'const VERSION = "[^"]+"', 'const VERSION = "deployed"', originals["sw.js"]), encoding="utf-8")
        page.reload()
        for _ in range(150):  # until the new copy is saved and the old one gone
            keys = page.evaluate("caches.keys()")
            if "site-deployed" in keys and not [k for k in keys if k.startswith("site-") and k != "site-deployed"]:
                break
            page.wait_for_timeout(200)
        else:
            raise AssertionError(f"the new copy wasn't saved: {keys}")
        context.set_offline(True)
        page.goto(site + "?tune=glandyfi")
        page.wait_for_selector(".score .abcjs-staff")
        assert page.evaluate("window.deployed") == 2
        assert page.evaluate("caches.match('style.css').then((r) => r.text())").endswith("/* deployed */\n")
    finally:
        for name, text in originals.items():
            (out / name).write_text(text, encoding="utf-8")
        context.close()


def test_a_page_left_open_gets_a_deploy(browser, site):
    # A page left open (the app on a phone) picks up a deploy: not by reloading the page
    # being read, but on the next page opened; that page comes from the new saved copy,
    # even with no signal by then.
    import time
    import build_site
    out = build_site.OUT
    originals = {name: (out / name).read_text(encoding="utf-8") for name in ["app.js", "sw.js"]}
    context = browser.new_context()  # service worker allowed
    page = context.new_page()
    try:
        page.goto(site + "?tune=glandyfi")
        # Polled on a timer: this page gets no animation frames, which wait_for_function polls on by default.
        page.wait_for_function("navigator.serviceWorker.controller !== null", polling=100, timeout=30000)
        page.wait_for_selector(".score .abcjs-staff")
        page.evaluate("window.oldPage = true")
        time.sleep(1.1)  # the test server's "last modified" is to the second
        (out / "app.js").write_text(originals["app.js"] + "\nwindow.deployed = 2;\n", encoding="utf-8")
        (out / "sw.js").write_text(re.sub(r'const VERSION = "[^"]+"', 'const VERSION = "deployed"', originals["sw.js"]), encoding="utf-8")
        # What coming back into view does, without its ten minutes' wait.
        page.evaluate("navigator.serviceWorker.getRegistration().then((r) => r.update())")
        page.wait_for_function("state.updated", polling=100, timeout=30000)
        assert page.evaluate("window.oldPage") is True  # still the same page
        context.set_offline(True)
        page.click(".sidebar-links a[href='pori/']")
        page.wait_for_selector(".tune-list li", state="attached", timeout=10000)
        assert page.evaluate("window.oldPage") is None
        assert page.evaluate("window.deployed") == 2
    finally:
        for name, text in originals.items():
            (out / name).write_text(text, encoding="utf-8")
        context.close()


@pytest.mark.parametrize("junk, opens, address", [
    ("alaw/glandyfi/%C2%A0", "Glandyfi", "alaw/glandyfi/"),      # a non-breaking space, pasted with the link
    ("alaw/glandyfi/%20", "Glandyfi", "alaw/glandyfi/"),
    ("alaw/glandyfi.", "Glandyfi", "alaw/glandyfi/"),            # the full stop of the sentence it was in
    ("alaw/glandyfi/)", "Glandyfi", "alaw/glandyfi/"),
    ("sesiynau/%C2%A0", "Active sessions", "sesiynau/"),
])
def test_address_with_something_stuck_to_it(page, site, junk, opens, address):
    # On a phone the offline copy opens the app at whatever address was pasted: it should
    # find the page, and put the address right.
    page.goto_site()
    page.evaluate(f"history.pushState(null, '', '{junk}'); render()")
    page.wait_for_function(f"document.querySelector('main h1')?.textContent === {opens!r}")
    assert page.url == site + address


def test_not_found_page_takes_junk_off(page, site):
    # On a computer GitHub Pages shows 404.html for such an address: it goes on to the page.
    import build_site
    body = (build_site.OUT / "404.html").read_text(encoding="utf-8")
    page.route(site + "alaw/glandyfi/%C2%A0", lambda route: route.fulfill(status=404, body=body, content_type="text/html"))
    page.goto(site + "alaw/glandyfi/%C2%A0")
    page.wait_for_url(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text("main h1") == "Glandyfi"


def test_share_in_a_key(page, site):
    # ?key=A opens the tune in A; changing the key changes the address (and so the link
    # that Share and the QR code give). So does a tempo other than the tune's own, so
    # "learn it at 70" can be sent too.
    page.goto_site("alaw/glandyfi/?key=A")  # Glandyfi is in G
    page.wait_for_selector(".score .abcjs-staff")
    assert page.get_attribute("#key-select", "data-value") == "2"
    page.click("#key-select [data-shift='-2']")
    assert page.url == site + "alaw/glandyfi/?key=F"
    page.fill("#tempo", "150")
    page.dispatch_event("#tempo", "change")
    assert page.url == site + "alaw/glandyfi/?key=F&tempo=150"
    page.click("#key-select [data-shift='0']")
    assert page.url == site + "alaw/glandyfi/?tempo=150"
    page.goto_site("alaw/glandyfi/?v=1&key=Bb&tempo=70&bpm=120")  # ?tempo= opens it at that tempo; anything else is ignored
    page.wait_for_selector(".score .abcjs-staff")
    assert page.get_attribute("#key-select", "data-value") == "3" and page.input_value("#tempo") == "70"
    assert page.url == site + "alaw/glandyfi/?v=1&key=Bb&tempo=70"
    page.goto_site("alaw/hud-y-bibell/?key=Am")  # typed with its mode: Hud y Bibell is in G minor
    page.wait_for_selector(".score .abcjs-staff")
    assert page.get_attribute("#key-select", "data-value") == "2"
    assert page.url == site + "alaw/hud-y-bibell/?key=A"
    page.goto_site("?tune=glandyfi&key=D")  # an older link: moves to the tune's address, key kept
    page.wait_for_selector(".score .abcjs-staff")
    assert page.url == site + "alaw/glandyfi/?key=D&tempo=150"  # at the tempo kept for it (chosen above)


def test_keyboard_shortcuts(page):
    # "?" lists the shortcuts; Esc closes the list; the footer's link opens it too.
    page.goto_site()
    page.keyboard.press("?")
    assert page.locator("dialog.shortcuts").is_visible()
    assert "Search for a tune by name" in page.inner_text("dialog.shortcuts")
    page.keyboard.press("Escape")
    page.wait_for_selector("dialog.shortcuts", state="detached")  # removed once its close event has run
    page.click("#shortcuts-button")
    assert page.locator("dialog.shortcuts").is_visible()


def test_focus_on_new_page(page):
    # Moving to another page puts the focus on its heading, so screen readers say where you are.
    page.goto_site()
    page.click(".sidebar-links a[href='pori/']")
    page.wait_for_function("document.activeElement?.matches('main h1')")
    assert page.evaluate("document.activeElement.textContent") == "Browse by type and key"
    page.go_back()
    page.wait_for_function("document.activeElement?.matches('main h1')")


def test_search_count_said(page):
    # How many tunes the search finds, for screen readers.
    page.goto_site("?page=browse")
    page.fill("#search-input", "tirgwegrydd")
    page.wait_for_function("document.querySelector('.search [role=status]').textContent.startsWith('1 tune')")
    page.fill("#search-input", "zzzqqq")
    page.wait_for_function("document.querySelector('.search [role=status]').textContent === 'No tune, book or arranger by that name.'")


def test_search_finds_books_and_arrangers(page):
    # A book or an arranger finds its tunes, with the credit that matched; more than fit
    # under the box, and the last of the list opens the page of all of them.
    page.goto_site("?page=browse")
    page.fill("#search-input", "meurig")
    page.wait_for_selector("#suggestions li.all")
    # The credit most of them share is said once, over them; they say their type and key.
    first = page.locator("#suggestions li:first-child")
    assert first.get_attribute("data-label") == "By book or arranger · Trefniant Meurig Williams"
    assert "major" in first.inner_text() or "minor" in first.inner_text()
    assert page.locator("#suggestions li").count() == 21
    page.click("#suggestions li.all")
    page.wait_for_selector("main h1:has-text('Tunes for')")
    assert "q=meurig" in page.url
    # The page keeps the words searched in its box, says the shared credit once, and groups the
    # tunes by type, as Browse does; close spellings are counted apart.
    assert page.input_value("main #hero-search") == "meurig"
    assert page.inner_text(".search-credit") == "“Trefniant Meurig Williams”, unless another is shown."
    assert page.locator(".search-part .type-group h3").count() > 3
    assert page.locator("main .tune-list li").count() > 20
    assert "close spelling" in page.inner_text("main .lead")
    credits = page.eval_on_selector_all(".search-part .tune-credit", "cs => cs.map((c) => c.textContent)")
    assert credits and "Trefniant Meurig Williams" not in credits


def test_search_page_says_a_books_name_once(page):
    # Blodau'r Grug's three volumes: the book named once, each tune saying which volume.
    page.goto_site("?page=search&q=blodau%20grug")
    page.wait_for_selector(".search-part")
    assert page.inner_text(".search-credit") == "“Blodau'r Grug Collection …”"
    assert page.locator(".search-part .tune-credit").first.inner_text().startswith("Vol. ")


def test_chord_chart_bar_numbers(page):
    # Each row of the chord chart starts with its first bar's number, as printed music does.
    page.goto_site("alaw/aberdaugleddau/")
    page.wait_for_selector(".chart .bar")
    numbers = page.eval_on_selector_all(".chart-row .bar-no", "ns => ns.map((n) => n.textContent)")
    assert numbers[:3] == ["1", "5", "9"]
    assert page.get_attribute(".chart-row .bar-no", "aria-hidden") == "true"  # the words version says the bars


def test_no_ending_left_hanging_on_a_phone(browser, site):
    # A tune on a phone: a second-time ending at the start of a line of the ABC isn't an
    # empty bar of its own (lines a bar short, its bracket at the end of a line), and no bar
    # is left alone in the middle of the music.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/codi-yn-y-bore/")
    page.wait_for_selector(".score .abcjs-staff")
    # abcjs marks each bar line and ending bracket with its line (abcjs-l2) and its place
    # on it (abcjs-m1).
    bars, endings = page.evaluate("""() => {
      const at = (e) => e.getAttribute('class').match(/abcjs-l(\\d+) abcjs-m(\\d+)/).slice(1).map(Number);
      return [[...document.querySelectorAll('.score svg .abcjs-bar')].map(at),
        [...document.querySelectorAll('.score svg .abcjs-ending')].map(at)]; }""")
    per_line = {}
    for line, _ in bars:
        per_line[line] = per_line.get(line, 0) + 1
    assert len(per_line) > 4
    assert min(per_line.values()) >= 2, per_line
    assert endings and all(place < per_line[line] - 1 for line, place in endings), (endings, per_line)
    context.close()


def test_pickups_on_the_line_of_their_bar_on_a_phone(browser, site):
    # A tune whose bars fill a phone's line one at a time: its pickups (the G it starts with,
    # the E F before the second part) aren't left at the end of a line, or on one of their own,
    # but start the line of the bar they lead into.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/meillionen-meirionnydd/")
    page.wait_for_selector(".score .abcjs-staff")
    # abcjs marks each note with its line (abcjs-l2) and its bar in the tune (abcjs-mm5).
    line_of = page.evaluate("""() => Object.fromEntries([...document.querySelectorAll('.score svg .abcjs-note')]
      .map((n) => n.getAttribute('class').match(/abcjs-l(\\d+) .*abcjs-mm(\\d+)/).slice(1).map(Number)).map(([l, m]) => [m, l]))""")
    lines = set(line_of.values())
    assert len(lines) > 4
    assert line_of["0"] == line_of["1"] and line_of["5"] == line_of["6"], line_of
    context.close()


def test_no_line_of_just_a_bar_line_on_a_phone(browser, site):
    # A tune of long bars (9/8), laid out a bar a line on a phone: the |: each part starts
    # with starts the line of its first bar, not a line of its own (just the clef, the key
    # and the 9/8), or the end of the line before.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/y-tebot/")
    page.wait_for_selector(".score .abcjs-staff")
    lines = page.evaluate("""() => {
      const line = (e) => Number(e.getAttribute('class').match(/abcjs-l(\\d+)/)[1]);
      return [new Set([...document.querySelectorAll('.score svg .abcjs-staff')].map(line)).size,
        new Set([...document.querySelectorAll('.score svg .abcjs-note')].map(line)).size]; }""")
    assert lines == [8, 8], lines  # eight bars, each on its own line, every line with notes
    context.close()


@pytest.mark.parametrize("width", [390, 1280])
def test_a_parts_repeat_starts_its_line(browser, site, width):
    # Made bigger (125%) the music is laid out again in shorter lines: the |: the second part
    # starts with begins the line of its first bar, not left at the end of the line before,
    # after the :|. (There a bar line is drawn before the first note of the line.)
    context = browser.new_context(service_workers="block", viewport={"width": width, "height": 900})
    context.add_init_script("localStorage.setItem('musicSize', '2')")
    page = context.new_page()
    page.goto(site + "alaw/mynydd-yr-heliwr/")
    page.wait_for_selector(".score .abcjs-staff")
    before = page.evaluate("""() => {
      const line = (e) => e.getAttribute('class').match(/abcjs-l\\d+/)[0];
      const note = document.querySelectorAll('.score svg .abcjs-note')[35];  // the B part's first note (~A3)
      const x = note.getBBox().x;
      return [...document.querySelectorAll('.score svg .abcjs-bar.' + line(note))].some((b) => b.getBBox().x < x); }""")
    assert before
    context.close()


def test_a_slow_air_fits_a_phone_in_full_screen(browser, site):
    # In full screen a phone shows the whole of a slow air under its name: the lines closer
    # together, and the hidden chords not keeping room above every line.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/agoriad-y-blodau/")
    page.wait_for_selector(".score .abcjs-inline-audio")
    page.click(".practice-toggle")
    page.wait_for_function("document.body.classList.contains('practice')")
    page.wait_for_selector(".score .abcjs-staff")
    bottom, screen = page.evaluate("""() => [document.querySelector('.score .abcjs-container').getBoundingClientRect().bottom, innerHeight]""")
    assert bottom <= screen, (bottom, screen)
    context.close()


LAPTOP = {"viewport": {"width": 1366, "height": 768}}
STAND_MUSIC = """() => { const svg = document.querySelector('.score .abcjs-container svg');
  return [svg.getBoundingClientRect().bottom, innerHeight, document.querySelectorAll('.score .abcjs-staff').length,
    svg.getBoundingClientRect().width / svg.viewBox.baseVal.width]; }"""


def full_screen_on_a_laptop(browser, site, slug):
    context = browser.new_context(service_workers="block", **LAPTOP)
    page = context.new_page()
    page.goto(site + f"alaw/{slug}/")
    page.wait_for_selector(".score .abcjs-staff")
    lines = page.locator(".score .abcjs-staff").count()
    page.click(".practice-toggle")
    page.wait_for_function("document.body.classList.contains('practice')")
    page.wait_for_selector(".score .abcjs-staff")
    return context, page, lines


def test_a_tune_fits_a_laptop_in_full_screen(browser, site):
    # Drawn to fill a laptop's width, Blodeu Gwynedd came out a little taller than the screen:
    # in full screen it's drawn a little smaller to fit it, in its own lines, still bigger
    # than on its page.
    context, page, lines = full_screen_on_a_laptop(browser, site, "blodeu-cwynedd")
    bottom, screen, staves, scale = page.evaluate(STAND_MUSIC)
    assert bottom <= screen and staves == lines and scale > 1.3, (bottom, screen, staves, lines, scale)
    page.click(".music-size button[aria-label='Bigger music']")  # bigger than fits: the reader's choice
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate(STAND_MUSIC)[0] > screen
    context.close()


def test_a_long_tune_is_left_big_in_full_screen(browser, site):
    # A tune that would have to be drawn small to fit the screen is left as big as it was,
    # to be read scrolling.
    context, page, _ = full_screen_on_a_laptop(browser, site, "o-uchel-dras-oedd-siencyn")
    bottom, screen, _, scale = page.evaluate(STAND_MUSIC)
    assert bottom > screen and scale > 1.6, (bottom, screen, scale)
    context.close()


def test_a_sets_tunes_fit_a_laptop_in_full_screen(browser, site):
    # A set in full screen: each tune fits the screen under its own strip and name.
    context = browser.new_context(service_workers="block", **LAPTOP)
    page = context.new_page()
    page.goto(site + "?set=5A3V~h&n=Nos%20Iau")
    page.wait_for_selector(".set-tune .abcjs-staff")
    page.click(".practice-toggle")
    page.wait_for_function("document.body.classList.contains('practice')")
    for tune in page.locator(".set-tune").all():
        tune.scroll_into_view_if_needed()
        page.wait_for_function("t => t.querySelector('.set-paper svg')", arg=tune.element_handle())
        tall = tune.evaluate("t => [...t.querySelectorAll('.set-paper svg')].at(-1).getBoundingClientRect().bottom - t.getBoundingClientRect().top")
        assert tall <= 768, tall
    context.close()


def test_a_32_bar_reel_fits_a_phone(browser, site):
    # At a session a phone shows the whole of Rhiwfelen (32 bars, no repeats) under the
    # pinned top bar: its lines closer together, as on the music stand.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/rhiwfelen/")
    page.wait_for_selector(".score .abcjs-staff")
    music, bar, screen = page.evaluate("""() => [document.querySelector('.score .abcjs-container').getBoundingClientRect().height,
      document.querySelector('.topbar').offsetHeight, innerHeight]""")
    assert music + bar <= screen, (music, bar, screen)
    page.click(".practice-toggle")  # and in full screen, under its name, from the top
    page.wait_for_function("document.body.classList.contains('practice')")
    page.wait_for_selector(".score .abcjs-staff")
    bottom = page.evaluate("document.querySelector('.score .abcjs-container').getBoundingClientRect().bottom")
    assert bottom <= screen, (bottom, screen)
    context.close()


def test_the_player_is_pinned_only_while_playing(browser, site):
    # Stopped, the player scrolls away with the page, so it isn't pressed by mistake while
    # reading, and leaves the room to the notes; playing, it's pinned, in reach to stop.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/walts-dinefwr/")
    page.wait_for_selector(".score .abcjs-inline-audio")
    page.evaluate("window.scrollTo(0, document.querySelector('.score').getBoundingClientRect().top + scrollY + 400)")
    assert page.locator(".score > .audio").bounding_box()["y"] < 0  # scrolled away
    page.evaluate("document.querySelector('.score .abcjs-midi-start').click()")
    page.wait_for_function("document.querySelector('.score > .audio.playing')")
    page.evaluate("window.scrollBy(0, 1)")
    assert page.locator(".score > .audio").bounding_box()["y"] >= 0  # pinned under the top bar
    context.close()


def test_a_links_holes_are_for_its_page_only(page):
    # ?tab= shows those holes on that tune, not saved over the reader's own (the music alone).
    page.goto_site("alaw/glandyfi/?tab=whistle-D")
    page.wait_for_selector(".score .abcjs-staff")
    assert "tab=whistle-D" in page.url
    assert page.evaluate("state.practice.tab") == "whistle-D"
    page.goto_site("alaw/gower-reel/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("state.practice.tab") == "none"


def test_theme_chosen_on_the_site(page):
    # Dark chosen on the site wins over a light device, and is kept for the next visit.
    page.goto_site("")
    page.click(".theme-switch [data-theme=dark]")
    assert page.evaluate("getComputedStyle(document.body).backgroundColor") == "rgb(17, 20, 24)"
    page.goto_site("?page=about")
    assert page.evaluate("document.documentElement.dataset.theme") == "dark"
    page.click(".theme-switch [data-theme=auto]")
    assert page.evaluate("document.documentElement.dataset.theme") is None


def test_tune_names_marked_welsh_or_english(page):
    # Screen readers say each tune's name in its own language.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.get_attribute("main h1", "lang") == "cy"
    page.goto_site("?page=browse")
    page.wait_for_selector(".tune-list li", state="attached")
    assert page.get_attribute(".tune-list a[href='alaw/gower-reel/'] span", "lang") == "en"
    assert page.get_attribute(".tune-list a[href='alaw/glandyfi/'] span", "lang") == "cy"


def test_keys_spelt_as_players_write_them(page):
    # The fewest sharps or flats, and sharps when it's six either way; the music is written
    # in the key the menu says (abcjs's Gb major comes out as F# major, notes and chords).
    page.goto_site("alaw/glandyfi/?key=F%23")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator("#key-select [role=radio]").evaluate_all("rs => rs.map((r) => r.getAttribute('aria-label'))") == [
        "D major", "Eb major", "E major", "F major", "F# major", "G major (original)",
        "Ab major", "A major", "Bb major", "B major", "C major", "Db major"]
    assert page.locator("#key-select [role=radio]").all_inner_texts() == [
        "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B", "C", "Db"]
    assert page.inner_text(".key-now") == "Key: F# major" and page.inner_text(".usual-key") == "Original: G major"
    assert page.evaluate("""() => respell('X:1\\nK:Gb\\n"Gb"GABc =Bd|"Cb"e_f|]')""") == 'X:1\nK:F#\n"F#"FGAB ^^Ac|"B"d=e|]'
    assert page.evaluate("""() => respell('X:1\\nK:Ab\\n"Ab"ABc|]')""") == 'X:1\nK:Ab\n"Ab"ABc|]'  # 4 flats: as it is


def test_keys_by_keyboard(page, site):
    # The keys are radio buttons: one tab stop, the chosen one, and the arrows go through
    # them; the music is drawn for the one stopped on, and the address follows.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.focus("#key-select [aria-checked=true]")
    assert page.locator("#key-select [tabindex='0']").count() == 1
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowRight")
    assert page.evaluate("document.activeElement.getAttribute('aria-label')") == "A major"
    page.wait_for_function("location.search === '?key=A'")
    page.wait_for_function("document.querySelector('.print-key')?.textContent.endsWith('A major')")
    page.keyboard.press("End")
    assert page.get_attribute("#key-select", "data-value") == "6"


def test_usual_key_remembered(page, site):
    # The key chosen for a tune is kept on the device and used next time (and said so, then,
    # not as it's chosen); a shared link's key wins without replacing it.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    # A key moved says the written one (as a phone's line does), wherever it was chosen.
    page.click("#key-select [data-shift='2']")
    assert page.inner_text(".usual-key") == "Original: G major"
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.get_attribute("#key-select", "data-value") == "2" and page.url == site + "alaw/glandyfi/?key=A"
    assert page.inner_text(".usual-key") == "Your key last time · original G major"
    page.click("#key-select [data-shift='3']")
    assert page.inner_text(".usual-key") == "Original: G major"
    page.click("#key-select [data-shift='2']")  # back to it: it is last time's key
    assert page.inner_text(".usual-key") == "Your key last time · original G major"
    page.goto_site("alaw/glandyfi/?key=C")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.get_attribute("#key-select", "data-value") == "5" and page.inner_text(".usual-key") == "Original: G major"
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.get_attribute("#key-select", "data-value") == "2"
    page.click("#key-select [data-shift='0']")  # back to the written key: nothing kept, nothing said
    assert page.evaluate("localStorage.getItem('tunes')") == "{}" and page.inner_text(".usual-key") == ""


def test_a_note_jumps_there_while_playing(page):
    # Tapping a note while the tune plays jumps there (and the notes aren't Tab stops);
    # stopped, it doesn't start the sound: at a session the music is read, not played.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".score [data-layout] svg [tabindex]").count() == 0
    page.evaluate("""() => { window.seeks = []; const s = state.synth.seek.bind(state.synth);
      state.synth.seek = (t, u) => { seeks.push([t, u]); return s(t, u); }; }""")
    note = page.locator(".score [data-layout] .abcjs-l1 .abcjs-note").first
    box = note.bounding_box()
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_timeout(300)
    assert page.evaluate("window.seeks") == [] and not page.evaluate("state.synth.isStarted")
    page.click(".score .abcjs-midi-start")
    page.wait_for_function("state.synth.isStarted")
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_function("window.seeks.some(([t, u]) => u === 'seconds')")
    page.evaluate("window.seeks = window.seeks.filter(([t, u]) => u === 'seconds')")
    (seconds, units), = page.evaluate("window.seeks")
    assert units == "seconds" and seconds > 1  # the second line, not the start


def test_tune_page_address(page, site):
    # Each tune has its own page, alaw/<folder>/, which opens straight into the app.
    failed = []
    page.on("response", lambda r: failed.append(r.url) if r.status >= 400 else None)
    page.on("requestfailed", lambda r: failed.append(r.url))
    page.goto(site + "alaw/glandyfi/?v=1")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text("main h1") == "Glandyfi"
    assert page.title() == "Glandyfi · Welsh jig · Y Sesiwn"  # as its page is written, for search results
    assert page.locator(".versions a.active span").inner_text() == "Version 3"  # Alawon Cymru's, shown last
    assert failed == []  # every file found from two folders down
    # Links from it lead back to the site's root, and to the other tunes' own pages.
    page.click(".versions a >> nth=0")
    assert page.url == site + "alaw/glandyfi/"
    page.click(".card.place a")
    page.wait_for_selector(".place-list a")
    assert page.url == site + "map/"
    page.click(".place-list a span:text-is('Machynlleth')")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.url == site + "alaw/machynlleth/"
    page.reload()  # a real page: reloading (or sharing the link) works
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text("main h1") == "Machynlleth"
    page.go_back()
    page.wait_for_selector(".place-list a")
    assert failed == []


@pytest.mark.parametrize("old, new", [
    ("?tune=glandyfi", "alaw/glandyfi/"),
    ("?tune=glandyfi&v=1", "alaw/glandyfi/?v=1"),
    ("?tune=glandyfi&v=2", "alaw/glandyfi/"),  # the version it opens on (the book's)
    ("?tune=glandyfi-version-3", "alaw/glandyfi/?v=3"),  # a version's own folder
    ("?tune=glandyfi-version-2", "alaw/glandyfi/"),
])
def test_old_tune_links(page, site, old, new):
    page.goto_site(old)
    page.wait_for_selector(".score .abcjs-staff")
    assert page.url == site + new


def fiddle_recording(path, notes, seconds_per_note=0.13, rate=48000):
    """A made-up fiddle (harmonics, vibrato) playing MIDI `notes` at reel speed, with
    silence around it and a little noise: a stand-in for the microphone."""
    rng = random.Random(1)
    samples = [0.0] * int(2.0 * rate)
    for midi in notes:
        f, n = 440 * 2 ** ((midi - 69) / 12), int(seconds_per_note * rate)
        for i in range(n):
            t = i / rate
            # Vibrato: the pitch swings ±0.6% (about 10 cents), 5.5 times a second. This is
            # the phase of that frequency (its integral), so the swing doesn't grow with time.
            phase = 2 * math.pi * f * t - f * 0.006 / 5.5 * math.cos(2 * math.pi * 5.5 * t)
            envelope = min(1, t / 0.01) * min(1, (n - i) / (0.005 * rate))
            samples.append(envelope * sum(math.sin(k * phase) / k for k in (1, 2, 3, 4, 5)) * 0.3)
    samples += [0.0] * int(3.2 * rate)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(20000 * (x + rng.gauss(0, 0.004)))) for x in samples))


@pytest.mark.alone
@pytest.mark.parametrize("slow", [1, 6])
def test_microphone(playwright_instance, site, tmp_path, slow):
    # Machynlleth's first ten notes, played a tone higher than written, fast: every note
    # heard, also on a slow, busy device (the page six times slower) that redraws the
    # screen less often.
    notes = [71, 72, 74, 76, 74, 72, 71, 72, 71, 69]
    fiddle_recording(tmp_path / "fiddle.wav", [n + 2 for n in notes])
    browser = playwright_instance.chromium.launch(args=[
        "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
        f"--use-file-for-fake-audio-capture={tmp_path / 'fiddle.wav'}%noloop",
    ])
    page = browser.new_context(service_workers="block", permissions=["microphone"]).new_page()
    if slow > 1:
        page.context.new_cdp_session(page).send("Emulation.setCPUThrottlingRate", {"rate": slow})
    # The page's sound (to say how far it got, if it doesn't stop).
    page.add_init_script("""window.contexts = []; window.AudioContext = class extends AudioContext {
      constructor(...a) { super(...a); contexts.push(this); } };""")
    # From the home page: "Play it to me" opens the notes page and starts listening.
    # (Beside it, "type the notes" just opens the page.)
    page.goto(site)
    assert page.inner_text(".notes-invite") == "Know the tune but not its name? Play it to me, or type the notes"
    assert page.get_attribute(".notes-invite a", "href") == "nodau/"
    page.click("button.listen-start")
    page.wait_for_selector("button.listen.on")
    started = page.evaluate("performance.now()")
    try:
        page.wait_for_function("!document.querySelector('button.listen').classList.contains('on')", timeout=30000)
    except Exception as e:
        raise AssertionError(page.evaluate("""(started) => ({ heard: document.querySelector('#notes-search').value,
          seconds: (performance.now() - started) / 1000, contexts: contexts.map((c) => ({ state: c.state,
          time: c.currentTime, rate: c.sampleRate, latency: c.outputLatency, base: c.baseLatency })) })""", started)) from e
    heard = page.input_value("#notes-search")
    assert heard == "C# D E F# E D C# D C# B"
    assert page.locator(".notes-results li a").first.inner_text() == "Machynlleth"
    # The previews (skipped while listening, so no notes are missed) appear once it stops.
    page.wait_for_selector(".notes-results .preview .abcjs-staff")
    browser.close()


@pytest.mark.alone
def test_microphone_without_audio_worklet(playwright_instance, site, tmp_path):
    # Browsers without AudioWorklet look at the sound once a screen redraw instead: still
    # fine for notes played at a steady pace.
    notes = [71, 72, 74, 76, 74, 72, 71, 72, 71, 69]
    fiddle_recording(tmp_path / "fiddle.wav", [n + 2 for n in notes], seconds_per_note=0.3)
    browser = playwright_instance.chromium.launch(args=[
        "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
        f"--use-file-for-fake-audio-capture={tmp_path / 'fiddle.wav'}%noloop",
    ])
    page = browser.new_context(service_workers="block", permissions=["microphone"]).new_page()
    page.add_init_script("Object.defineProperty(BaseAudioContext.prototype, 'audioWorklet', { get: () => undefined })")
    page.goto(site + "?page=notes")
    page.click("button.listen")
    page.wait_for_selector("button.listen.on")
    page.wait_for_function("!document.querySelector('button.listen').classList.contains('on')", timeout=30000)
    assert page.input_value("#notes-search") == "C# D E F# E D C# D C# B"
    browser.close()


def test_leaving_while_the_microphone_is_asked_for(playwright_instance, site):
    # Leaving the notes page while the browser asks for the microphone: once it's allowed,
    # nothing listens, and the page left for keeps its own address.
    browser = playwright_instance.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
    page = browser.new_context(service_workers="block", permissions=["microphone"]).new_page()
    page.add_init_script("""const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (c) => new Promise((r) => setTimeout(r, 1000)).then(() => ask(c));""")
    page.goto(site)
    page.click("button.listen-start")
    page.wait_for_selector("button.listen.on")
    page.click(".sidebar-links a[href='pori/']")
    page.wait_for_timeout(2000)  # the microphone allowed meanwhile
    assert page.evaluate("state.listening") is None
    assert page.evaluate("location.pathname + location.search") == "/pori/"
    browser.close()


# ---- Practice: parts, looping, speed-up, count-in, click, tablature ------------------

@pytest.mark.parametrize("slug, parts", [("glandyfi", 2), ("machynlleth", 4), ("ffaniglen", 2), ("morgawr", 3)])
def test_loop_parts(page, slug, parts):
    page.goto_site(f"?tune={slug}")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    options = page.eval_on_selector_all("#loop-select option", "os => os.map((o) => o.textContent)")
    assert options == ["Off", "The whole tune"] + [f"Part {chr(65 + i)}" for i in range(parts)]
    page.select_option("#loop-select", "-1")
    assert page.locator(".speed-up").is_visible()
    page.select_option("#loop-select", "0")
    assert page.locator(".speed-up").is_visible()


@pytest.mark.parametrize("abc, parts", [
    ("|: CDEF | GABc :| defg | abc'2 :|", ["|: CDEF | GABc ", ":| defg | abc'2 :|"]),
    ("CDEF | GABc || defg | abc'2 |]", ["CDEF | GABc ", "|| defg | abc'2 |]"]),
    # A second ending stays with its part; the lead-in after a double bar starts the next.
    ("|: CDEF |1 GABc :|2 GAB2 || d | efga | bc'2 |]", ["|: CDEF |1 GABc :|2 GAB2 ", "|| d | efga | bc'2 |]"]),
    ("|: CDEF |1 GABc :| [2 GAB2 || defg | abc'2 |]", ["|: CDEF |1 GABc :| [2 GAB2 ", "|| defg | abc'2 |]"]),
    # A lead-in before the first |:, or between a :| and the next |:, goes with the part after.
    ("G |: CDEF | GABc :| d |: efga | bc'2 :|", ["G |: CDEF | GABc ", ":| d |: efga | bc'2 :|"]),
])
def test_parts_start_at_their_bar_line(page, abc, parts):
    # A part starts at a repeat sign or at the double bar line before it, not a bar later.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    tune = f"X:1\nM:4/4\nL:1/4\nK:C\n{abc}\n"
    found = page.evaluate("""(a) => tuneParts(ABCJS.renderAbc('*', a)[0])
      .map((p) => a.slice(Math.max(p.from, a.indexOf('K:C') + 4), Math.min(p.to, a.length)).trim())""", tune)
    assert found == [p.strip() for p in parts]


def test_angharad_sian_loops_its_two_parts(page):
    page.goto_site("alaw/angharad-sian/")
    page.wait_for_selector(".score .abcjs-staff")
    options = page.eval_on_selector_all("#loop-select option", "os => os.map((o) => o.textContent)")
    assert options == ["Off", "The whole tune", "Part A", "Part B"]


def test_loop_part_and_speed_up(browser, site):
    # Loop Glandyfi's part B slowly, speeding up: each time playback reaches the end of
    # the tune it comes back to part B (not A), 5% faster.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".practice-tools summary")  # folded at first
    page.fill("#tempo", "60")
    page.dispatch_event("#tempo", "change")
    page.select_option("#loop-select", "1")
    page.check("text=Speed up each time")
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    for bpm in [63, 66]:
        # Jump to just before the end of the tune and wait to come back round.
        page.evaluate("() => { const e = state.synth.timer.noteTimings.filter((e) => e.type === 'event'); "
                      "state.synth.seek((e.at(-1).milliseconds - 800) / 1000, 'seconds'); }")
        page.wait_for_function(f"document.querySelector('.speed-note').textContent === 'now {bpm} of 112 bpm'", timeout=15000)
        # Back in part B (not part A), still playing.
        page.wait_for_function(f"(() => {{ const n = document.querySelector('.abcjs-note_playing'); "
                               f"return n && state.synth.isStarted && "
                               f"[...document.querySelectorAll('.score .abcjs-note')].indexOf(n) >= 30; }})()", timeout=15000)
    page.click(".abcjs-midi-start")  # pause
    assert not errors, errors
    context.close()


# Where the sound is that's being heard against where the lit notes are, in seconds. Heard:
# abcjs's audio clock, less the time the sound takes to come out of the speakers (as the
# page has it, which the lit notes keep to): 0.4 s on some computers.
HEARD_AND_LIT = """() => { const c = ABCJS.synth.activeAudioContext(), out = c.getOutputTimestamp?.().contextTime;
  const heard = out > 0 && out > c.currentTime - 1 ? out : c.currentTime - (c.outputLatency || c.baseLatency || 0);
  return [heard - state.synth.midiBuffer.startTimeSec, state.synth.timer.currentMillisecond() / 1000]; }"""


@pytest.mark.alone
def test_paused_after_a_jump_plays_on_from_the_lit_notes(browser, site):
    # Moved on while playing, then paused and played again, the sound carries on from
    # the notes that are lit (abcjs's own would carry on from where it was before the jump).
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    page.evaluate("state.synth.seek(.6)")
    page.click(".abcjs-midi-start")  # pause
    page.wait_for_function("!state.synth.isStarted")
    page.click(".abcjs-midi-start")  # play
    page.wait_for_function("state.synth.isStarted && state.synth.timer.isRunning")
    sound, notes = page.evaluate(HEARD_AND_LIT)
    assert notes > 5 and abs(sound - notes) < .25, (sound, notes)
    page.click(".abcjs-midi-start")  # pause
    context.close()


@pytest.mark.alone
def test_lit_notes_wait_for_a_slow_sound(browser, site):
    # The sound slow to get going after Play (its clock held up, as by speakers waking): the
    # lit notes wait for it, rather than running on ahead by the page's clock.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    page.evaluate("ABCJS.synth.activeAudioContext().suspend()")
    page.wait_for_timeout(1500)
    page.evaluate("ABCJS.synth.activeAudioContext().resume()")
    page.wait_for_timeout(1000)
    sound, notes = page.evaluate(HEARD_AND_LIT)
    assert abs(sound - notes) < .25, (sound, notes)
    page.click(".abcjs-midi-start")  # pause
    context.close()


def test_other_sound_pauses_the_tune(browser, site):
    # A phone pausing the page's silent <audio> (another tab or app has started playing)
    # pauses the tune too; pausing the tune lets the <audio> go.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && audioFocus.playing")
    page.evaluate("audioFocus.element.pause()")
    page.wait_for_function("!state.synth.isStarted && !document.querySelector('.abcjs-midi-start.abcjs-pushed')")
    assert not page.evaluate("audioFocus.playing")
    page.click(".abcjs-midi-start")  # plays again at the first press
    page.wait_for_function("audioFocus.playing && !audioFocus.element.paused && state.synth.timer.isRunning")
    page.click(".abcjs-midi-start")  # pause
    page.wait_for_function("!audioFocus.playing && audioFocus.element.paused")
    context.close()


def tap_a_note(page, n):
    # In the middle of the page, out from under the player pinned at the top as it plays.
    note = page.locator(".score .abcjs-note").nth(n)
    note.evaluate("(n) => n.scrollIntoView({ block: 'center' })")
    box = note.bounding_box()
    page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)


def test_speed_up_not_for_a_jump_back(browser, site):
    # Only playback coming round makes it faster: going back by hand (a note tapped, the
    # slider, Back to the start) used to count as a time round, from late in the tune.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".practice-tools summary")  # folded at first
    page.check("text=Speed up each time")  # the whole tune
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    late = "() => { const s = document.querySelector('.seek'); s.value = 70; s.dispatchEvent(new Event('input')); }"
    page.evaluate(late)
    tap_a_note(page, 2)  # on the first line
    page.wait_for_timeout(500)
    page.evaluate(late)
    page.click(".abcjs-midi-reset")
    page.wait_for_timeout(500)
    page.evaluate(late)
    page.evaluate("() => { const s = document.querySelector('.seek'); s.value = 5; s.dispatchEvent(new Event('input')); }")
    page.wait_for_timeout(1000)
    assert page.evaluate("state.synth.warp") == 100 and page.inner_text(".speed-note").startswith("Starting at 78 bpm")
    # Repeating part B: a note tapped in part A goes back to B, no faster.
    page.select_option("#loop-select", "1")
    page.wait_for_function("state.synth.isStarted && document.querySelector('.abcjs-note_playing')")
    tap_a_note(page, 2)
    page.wait_for_function("[...document.querySelectorAll('.score .abcjs-note')].indexOf(document.querySelector('.abcjs-note_playing')) >= 30")
    page.wait_for_timeout(500)
    assert page.evaluate("state.synth.warp") == 100
    page.click(".abcjs-midi-start")  # pause
    assert not errors, errors
    context.close()


def test_speed_up_arrives(browser, site):
    # Sped up to the tune's usual tempo (112 bpm, a jig's, from 107), the note says so: "da iawn".
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".practice-tools summary")  # folded at first
    page.fill("#tempo", "107")
    page.dispatch_event("#tempo", "change")
    page.select_option("#loop-select", "1")
    page.check("text=Speed up each time")
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    page.evaluate("() => { const e = state.synth.timer.noteTimings.filter((e) => e.type === 'event'); "
                  "state.synth.seek((e.at(-1).milliseconds - 800) / 1000, 'seconds'); }")
    page.wait_for_function("document.querySelector('.speed-note.arrived')", timeout=15000)
    assert page.inner_text(".speed-note") == "Reached 112 bpm. Da iawn!"
    assert page.get_attribute(".speed-note strong", "lang") == "cy"
    assert page.text_content(".bar-pace.arrived") == "Da iawn! 112 bpm"  # in the pinned player too, where it's seen
    page.click(".abcjs-midi-start")  # pause
    context.close()


@pytest.mark.alone
@pytest.mark.parametrize("loop", ["-1", "0", "1"])
def test_repeating_comes_round_with_no_gap(browser, site, loop):
    # Each time round starts on the sound's clock the moment the last one ends: the whole
    # tune, a part followed by another (what's after it not played), and the last part.
    # abcjs started it once the lit notes got there, a little after what was heard.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    # Every sound started: when (on the sound's clock), and from how far into it.
    page.add_init_script("""window.starts = []; const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (when, offset) {
        if (this.buffer?.duration > 10) starts.push([Math.max(when ?? 0, this.context.currentTime), offset ?? 0]);
        return start.apply(this, arguments); };""")
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".practice-tools summary")  # folded at first
    page.select_option("#loop-select", loop)
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    # A second before the part (or the tune) ends: when it does, and where it goes back to.
    end, first = page.evaluate("""() => {
      const t = state.synth.timer, part = state.synth.cursorControl.part;
      const events = t.noteTimings.filter((e) => e.type === 'event' && e.startChar != null);
      const inPart = (e) => part.whole || (e.startChar >= part.from && e.startChar < part.to);
      const last = events.filter(inPart).at(-1);
      const end = events.find((e) => e.milliseconds > last.milliseconds && !inPart(e))?.milliseconds ?? t.lastMoment;
      state.synth.seek((end - 1000) / 1000, 'seconds');
      return [end / 1000, events.find(inPart).milliseconds / 1000]; }""")
    page.wait_for_timeout(2000)
    starts = page.evaluate("starts")
    (when, offset), (again, at) = starts[-2:]
    assert abs(offset - (end - 1)) < .01, starts
    assert abs(again - (when + 1)) < .005 and abs(at - first) < .001, starts
    # The lit notes go round with it.
    assert page.evaluate("state.synth.timer.currentMillisecond()") / 1000 < first + 1.5
    page.click(".abcjs-midi-start")  # pause
    assert not errors, errors
    context.close()


@pytest.mark.alone
def test_speed_up_starts_each_time_round_at_the_start(browser, site):
    # Each time faster, the sound is made again and goes on from the start of the time
    # round: it used to go on from the end of the last one (where abcjs still said it was),
    # play the tune's last notes, end and race the player's own loop, and once at the "to"
    # (nothing made again) the tune played on doubled, out of time with the notes. With the
    # click on, as it was found.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    # Every sound started: from how far into it.
    page.add_init_script("""window.offsets = []; const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (when, offset) {
        if (this.buffer?.duration > 10) offsets.push(offset ?? 0); return start.apply(this, arguments); };""")
    page.goto(site + "?tune=ffidl-ffadl&tempo=95")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".practice-tools summary")  # folded at first
    page.check(".practice-row label:has-text('Click · on every beat')")
    page.check("text=Speed up each time")  # the whole tune, from 95 to 100 bpm: one step
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    page.evaluate("() => { const e = state.synth.timer.noteTimings.filter((e) => e.type === 'event'); "
                  "state.synth.seek((e.at(-1).milliseconds - 800) / 1000, 'seconds'); offsets.length = 0; }")
    page.wait_for_function("document.querySelector('.speed-note.arrived') && state.synth?.timer?.currentMillisecond() > 1500",
                           timeout=15000)
    assert page.evaluate("state.synth.warp") == 105
    assert page.evaluate("offsets") and max(page.evaluate("offsets")) < 1, page.evaluate("offsets")
    # The lit notes and the sound together.
    sound, notes = page.evaluate(HEARD_AND_LIT)
    assert abs(sound - notes) < .25, (sound, notes)
    page.click(".abcjs-midi-start")  # pause
    assert not errors, errors
    context.close()


def test_speed_up_the_whole_tune(browser, site):
    # Repeating the whole tune speeds up each time it comes round, up to the "to" bpm; a
    # "to" no faster than the tempo says what to do instead.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".practice-tools summary")  # folded at first
    # Ticked with nothing repeating and the tempo at the tune's own: it works at once, the
    # whole tune from 70% of the tempo up to it.
    page.check("text=Speed up each time")
    assert page.input_value("#loop-select") == "-1"
    assert " ".join(page.text_content(".speed-range").split()) == "from to bpm"
    assert page.input_value("#speed-from") == "78" and page.input_value("#speed-to") == "112"
    assert page.input_value("#tempo") == "78"
    assert page.inner_text(".speed-note") == "Starting at 78 bpm, repeating the whole tune."  # said beside it, as the tempo is up above
    assert page.inner_text(".usual-key >> nth=-1") == "Original: 112 bpm"  # the written tempo, said once it's moved
    assert page.get_attribute("#tempo", "aria-valuetext") == "78 bpm"
    page.uncheck("text=Speed up each time")  # unticked straight after: both go back
    assert page.input_value("#tempo") == "112" and page.input_value("#loop-select") == "-2"
    assert page.inner_text(".speed-note") == "Back to 112 bpm." and page.locator(".speed-range").is_hidden()
    page.check("text=Speed up each time")
    assert page.evaluate("localStorage.getItem('tunes')") is None  # speed up, and its slower start, aren't kept
    page.fill("#tempo", "120")  # faster than the goal: says what to do
    page.dispatch_event("#tempo", "change")
    assert page.inner_text(".speed-note").startswith("To speed up, set a slower “from”")
    page.fill("#speed-from", "90")  # "from" is the tempo, typed
    page.dispatch_event("#speed-from", "change")
    assert page.input_value("#tempo") == "90" and page.inner_text("label[for=tempo]") == "Tempo: 90 bpm"
    page.fill("#speed-to", "99")
    page.dispatch_event("#speed-to", "change")
    assert page.inner_text(".speed-note") == ""
    page.click(".abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing') && state.synth.timer")
    page.evaluate("() => { const e = state.synth.timer.noteTimings.filter((e) => e.type === 'event'); "
                  "state.synth.seek((e.at(-1).milliseconds - 800) / 1000, 'seconds'); }")
    page.wait_for_function("document.querySelector('.speed-note').textContent === 'now 95 of 99 bpm'", timeout=15000)
    # The pinned player says it too (the note above has scrolled away as the page follows the music)
    assert page.text_content(".bar-pace") == "95 / 99 bpm" and page.locator(".abcjs-midi-clock").is_hidden()
    page.click(".abcjs-midi-start")  # pause
    page.fill("#speed-to", "1000")  # out of range: the fastest allowed, and it says so
    page.dispatch_event("#speed-to", "change")
    assert page.input_value("#speed-to") == "240" and page.inner_text(".speed-note") == "240 bpm is the fastest."
    page.fill("#speed-from", "10")  # and "from" as "to": kept as it was, and says so
    page.dispatch_event("#speed-from", "change")
    assert page.input_value("#speed-from") == "90" and page.input_value("#tempo") == "90"
    assert page.inner_text(".speed-note") == "Between 30 and 240 bpm."
    context.close()


def test_count_in_and_click(page):
    page.goto_site("?tune=glandyfi")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    drum = """() => { const p = { ...AUDIO_PARAMS, ...clickParams(state.synth.visualObj, state.bySlug.get('glandyfi')) };
      const [melody, , drums] = state.synth.visualObj.setUpAudio(p).tracks.map((t) => t.filter((e) => e.cmd === 'note'));
      return { melodyStarts: melody[0].start, drums: drums ? drums.length : 0 }; }"""
    assert page.evaluate(drum)["drums"] == 0
    page.check(".practice-row label:has-text('Count-in')")
    count_in = page.evaluate(drum)
    assert count_in["melodyStarts"] > 0 and count_in["drums"] == 2  # one 6/8 bar: two dotted-crotchet clicks
    page.check(".practice-row label:has-text('Click · on every beat')")
    assert page.evaluate(drum)["drums"] > 50  # a click on every beat of the tune


def test_click_keeps_the_beat_across_a_lead_in(page):
    # The tune starts with a lead-in, and part A ends on a short bar and part B starts with
    # one, the two making one 6/8 bar: the clicks carry on every dotted crotchet through
    # them, none doubled or off the beat. The count-in alone is a bar, less the lead-in.
    page.goto_site("?tune=y-nant-wrth-fy-nhy")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    clicks = """() => {
      const p = { ...AUDIO_PARAMS, ...clickParams(state.synth.visualObj, state.bySlug.get('y-nant-wrth-fy-nhy')) };
      const [melody, drums] = state.synth.visualObj.setUpAudio(p).tracks.map((t) => t.filter((e) => e.cmd === 'note'));
      return { melodyStarts: melody[0].start, starts: drums ? drums.map((e) => e.start) : [] }; }"""
    page.check(".practice-row label:has-text('Count-in')")
    count_in = page.evaluate(clicks)
    assert count_in == {"melodyStarts": 5 / 8, "starts": [0, 3 / 8]}
    page.uncheck(".practice-row label:has-text('Count-in')")
    page.check(".practice-row label:has-text('Click · on every beat')")
    starts = page.evaluate(clicks)["starts"]
    gaps = [b - a for a, b in zip(starts, starts[1:])]
    assert len(gaps) > 30 and all(abs(g - 3 / 8) < 1e-3 for g in gaps), " ".join(f"{g * 8:g}" for g in gaps)


@pytest.mark.parametrize("slug, beat, bars", [
    ("blwyddyn-newydd-dda", 3 / 8, {9 / 8, 6 / 8}),  # 9/8, two bars of [M:6/8] near the end
    ("jig-y-ddwy-goes-chwith-version-2", 3 / 8, {6 / 8, 9 / 8}),  # a jig with a bar of 9/8
    ("llongau-caernarfon", 1 / 2, {1, 3 / 2}),  # 4/4 counted in minims, with a bar of 6/4
])
def test_click_follows_the_time_signature(page, slug, beat, bars):
    # The click kept the first time signature's beats, stretched over a bar of another:
    # two clicks in a bar of 9/8, three in one of 6/8. Every beat now, of every bar.
    page.goto_site(f"?tune={slug}")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    page.check(".practice-row label:has-text('Click · on every beat')")
    clicks = page.evaluate(f"""() => {{
      const p = {{ ...AUDIO_PARAMS, ...clickParams(state.synth.visualObj, state.bySlug.get('{slug}')) }};
      const drums = state.synth.visualObj.setUpAudio(p).tracks.at(-1).filter((e) => e.cmd === 'note');
      return drums.map((e) => [e.start, Number(e.pitch) === 76]); }}""")
    starts = [start for start, _ in clicks]
    assert all(abs(b - a - beat) < 1e-3 for a, b in zip(starts, starts[1:]))
    firsts = [start for start, first in clicks if first]
    assert bars <= {round(b - a, 3) for a, b in zip(firsts, firsts[1:])}


def test_strum_follows_the_time_signature(page):
    # A jig's strum is on every quaver of a 6/8 bar; it was laid over Jig y Ddwy Goes
    # Chwith's bar of 9/8 too, so its last three quavers went unstrummed.
    page.goto_site("?tune=jig-y-ddwy-goes-chwith-version-2")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    page.select_option("#chord-playback", "both")
    quavers = page.evaluate("""() => [...new Set(state.synth.visualObj.setUpAudio({ ...AUDIO_PARAMS }).tracks[1]
      .filter((e) => e.cmd === 'note').map((e) => Math.round(e.start * 8)))].sort((a, b) => a - b)""")
    assert quavers == list(range(quavers[0], quavers[-1] + 1))


def test_count_in_lights_the_notes_after_it(browser, site):
    # The count-in is a bar of clicks before the tune, less its lead-in (Glandyfi's, after
    # "|:", is a quaver of a 6/8 bar): the notes are lit that much later too, in time with
    # the sound (not ahead of it, nor a quaver behind).
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.add_init_script("localStorage.setItem('practice', JSON.stringify({ countIn: true, click: true }))")
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".abcjs-midi-start")
    page.wait_for_function("state.synth.timer && state.synth.timer.noteTimings.length")
    first, bar = page.evaluate("""() => [state.synth.timer.noteTimings.find((e) => e.type === 'event').milliseconds,
      state.synth.visualObj.millisecondsPerMeasure(state.synth.timer.qpm)]""")
    assert abs(first - bar * 5 / 6) < 5, (first, bar)
    page.click(".abcjs-midi-start")  # pause
    context.close()


def test_practice_tools_remembered(page):
    # How a tune is played is kept on the device for that tune only: its tempo and the chords
    # heard. Repeat and speed up are chosen afresh each time, never kept. How the reader practises is kept for every tune: the count-in, the
    # click, chords on the music, the tablature (their instrument; one since taken out:
    # none) and the tools open or folded.
    page.goto_site("?tune=glandyfi")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    page.check(".practice-row label:has-text('Count-in')")
    page.check(".practice-row label:has-text('Click · on every beat')")
    page.select_option("#tab-select", "mandolin")
    page.check(".card.chords label:has-text('Show chords on sheet music')")
    page.select_option("#chord-playback", "both")
    page.select_option("#loop-select", "-1")
    page.fill("#tempo", "90")
    page.dispatch_event("#tempo", "change")
    page.goto_site("?tune=cawl-cennin")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".practice-tools").get_attribute("open") is not None
    assert page.is_checked(".practice-row label:has-text('Count-in') input")
    assert page.is_checked(".practice-row label:has-text('Click · on every beat') input")
    assert page.input_value("#loop-select") == "-2"
    assert page.input_value("#tab-select") == "mandolin"
    assert page.inner_text(".sound-on") == "Plays with count-in, click · Change"  # never a surprise
    assert page.evaluate("state.practice") == {"tab": "mandolin", "countIn": True, "click": True, "chordsOnScore": True, "open": True,
                                               "tabKnown": True, "heard": 0, "versionsSeen": False, "timesThrough": 1}
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.is_checked(".practice-row label:has-text('Count-in') input")
    assert page.is_checked(".practice-row label:has-text('Click · on every beat') input")
    assert page.is_checked(".card.chords label:has-text('Show chords on sheet music') input")
    assert page.input_value("#chord-playback") == "both"
    assert page.input_value("#loop-select") == "-2" and page.input_value("#tempo") == "90"  # repeat not kept
    assert page.inner_text(".usual-key >> nth=-1") == "Your tempo last time · original 112"
    # Said by Play, where it's pressed, with the way to the tools that change it; the chords
    # heard are up with the key and tempo, and in a phone's one line.
    assert page.inner_text(".sound-on") == "Plays with count-in, click · Change"
    assert "with chords" in page.inner_text(".controls-summary .now")
    page.click(".sound-on .link-button")
    assert page.evaluate("document.activeElement.matches('.practice-tools > summary')")
    # Turn all off: the clicks; how the tune plays (its tempo, the chords heard) stays, and the
    # holes or tabs, above the music, and the chords on the music, under the example chords.
    page.click(".kept-note .link-button")
    assert page.locator(".sound-on").is_hidden()
    assert not page.is_checked(".practice-row label:has-text('Click · on every beat') input")
    assert page.evaluate("[state.practice.countIn, state.practice.click]") == [False, False]
    assert page.input_value("#loop-select") == "-2" and page.input_value("#tab-select") == "mandolin"
    assert page.evaluate("state.practice.chordsOnScore") is True
    assert page.evaluate("JSON.parse(localStorage.getItem('tunes'))") == {"glandyfi-version-2": {"bpm": 90, "play": "both"}}  # the version it opens on
    assert page.locator(".kept-note .link-button").is_hidden()
    page.evaluate("localStorage.setItem('practice', JSON.stringify({ tab: 'treble-recorder', open: 'yes' }))")
    page.goto_site("?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("state.practice") == {"tab": "none", "countIn": False, "click": False, "chordsOnScore": False, "open": None,
                                               "tabKnown": False, "heard": 0, "versionsSeen": False, "timesThrough": 1}


def test_controls_not_refilled_going_back(page):
    # Gone back to a tune, the browser doesn't put back the Repeat and Speed up chosen last
    # time (they aren't kept): the controls say what's playing, so "The whole tune" repeats it.
    page.goto_site("alaw/glandyfi/")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    page.select_option("#loop-select", "-1")
    page.check("text=Speed up each time")
    page.goto_site("?page=about")
    page.go_back()
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("state.settings.get('glandyfi-version-2').loop") == -2  # the version it opens on
    assert page.input_value("#loop-select") == "-2"
    assert not page.is_checked("text=Speed up each time")


@pytest.mark.parametrize("tab, first", [("mandolin", "0"), ("guitar", "0")])
@pytest.mark.parametrize("width", [1280, 390])
def test_tablature(page, tab, first, width):
    # Glandyfi starts on D above middle C: the open D string on a mandolin and on a guitar.
    # On a phone too, where the music is laid out again in shorter lines (abcjs leaves the
    # tablature behind then, unless given it back: see drawScore).
    page.set_viewport_size({"width": width, "height": 900})
    page.goto_site("?tune=glandyfi")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    page.select_option("#tab-select", tab)
    page.wait_for_function("document.querySelectorAll('.score .abcjs-tab-number, .score [data-name=\"tabNumber\"]').length > 50")
    numbers = page.evaluate("[...document.querySelectorAll('.score svg text')].map((t) => t.textContent).filter((t) => /^\\d+$/.test(t))")
    assert numbers[0] == first
    # Its tuning said once, above the music (the menu above names it); not on every line.
    assert page.inner_text(".fingering-name strong") in ("Tuning: GDAE", "Tuning: EADGBE")
    assert page.locator(".score .abcjs-tab-label, .score text:has-text('EADGBE')").count() == 0


def test_tablature_on_bigger_music(page):
    # Made bigger, the music is laid out again in shorter lines: the tablature stays.
    page.goto_site("?tune=glandyfi")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    page.select_option("#tab-select", "guitar")
    tabs = "document.querySelectorAll('.score .abcjs-tab-number, .score [data-name=\"tabNumber\"]').length"
    page.wait_for_function(f"{tabs} > 50")
    page.click(".music-size button:last-child")
    page.wait_for_function("JSON.parse(document.querySelector('.score [data-layout]').dataset.layout).wrap")
    assert page.evaluate(tabs) > 50


# ---- Report a problem, browse by key -------------------------------------------------

def test_report_link(page):
    # One way to report a problem: the contact form, with the tune (and version) filled in.
    page.goto_site("alaw/glandyfi/?v=1")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".report-line a").count() == 1
    page.click("a.report")
    page.wait_for_selector(".email-form")
    assert page.input_value("[name=subject]") == "About Glandyfi (version 3)"  # as its tab says (Alawon Cymru's, last)


def test_tune_details(page):
    # The key and the arranger are on the key menu and the score, so not repeated in
    # Details; the source stays, as its address.
    page.goto_site("alaw/glandyfi/?v=1")
    page.wait_for_selector(".score .abcjs-staff")
    labels = page.locator(".tune-side .card dt").all_inner_texts()
    assert "Key" not in labels and "Composer / arranger" not in labels
    assert page.inner_text(".tune-side .card dd a") == "Alawon Cymru, CLERA's collection (alawoncymru.com)"
    assert page.get_attribute(".tune-side .card dd a", "href") == "http://alawoncymru.com/alawon/Tunes/SetyDwr/SetYDwr.html"


# ---- Sending a tune, the contact page ---------------------------------------------------

# Split up here too, so the tests don't put the address in the repository either.
ADDRESS = "@".join(["helo", ".".join(["ysesiwn", "cymru"])])

CATCH_MAIL = "window.openMail = (url) => { window.sentMail = url; }"


def sent_mail(page):
    from urllib.parse import parse_qs, unquote, urlparse
    url = page.evaluate("window.sentMail")
    assert url.startswith("mailto:")
    parts = urlparse(url)
    query = parse_qs(parts.query)
    return unquote(parts.path), query["subject"][0], query["body"][0]


# ---- Sessions ---------------------------------------------------------------------

def test_session_dates(page):
    # A session's next date: weekly, the nth or last weekday of the month, within its season.
    page.goto_site()
    next_date = """([session, today]) => { const d = nextSession({ from: null, until: null, ...session }, new Date(`${today}T12:00`));
      return d && `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }"""
    when = lambda session, today="2026-10-02": page.evaluate(next_date, [session, today])
    assert when({"day": "Monday", "repeat": "weekly"}) == "2026-10-5"
    assert when({"day": "Friday", "repeat": "weekly"}) == "2026-10-2"  # today
    assert when({"day": "Friday", "repeat": "monthly", "nth": 2}) == "2026-10-9"
    assert when({"day": "Friday", "repeat": "monthly", "nth": 1}) == "2026-10-2"
    assert when({"day": "Friday", "repeat": "monthly", "nth": -1}) == "2026-10-30"
    assert when({"day": "Friday", "repeat": "monthly", "nth": 1}, "2026-10-03") == "2026-11-6"
    assert when({"day": "Tuesday", "repeat": "weekly", "from": "2026-10-06", "until": "2026-12-29"}) == "2026-10-6"
    assert when({"day": "Tuesday", "repeat": "weekly", "from": "2026-10-06", "until": "2026-12-29"}, "2026-12-30") is None
    fortnightly = {"day": "Thursday", "repeat": "fortnightly", "from": "2026-10-15"}
    assert when(fortnightly) == "2026-10-15"  # not before it starts
    assert when(fortnightly, "2026-10-16") == "2026-10-29" and when(fortnightly, "2026-10-30") == "2026-11-12"  # clocks change between
    times = page.evaluate("""() => [sessionTime({ start: "19:00", end: "21:00" }), sessionTime({ start: "20:30", end: "23:00" }),
      sessionTime({ start: "11:00", end: "13:00" }), sessionTime({ start: "21:00" }), sessionTime({})]""")
    assert times == ["7–9pm", "8:30–11pm", "11am–1pm", "from 9pm", "time to be announced"]
    # No time yet: an all-day event in the calendar file.
    ics = page.evaluate("""() => sessionCalendar({ id: "x", venue: "V", address: "A", repeat: "dates", dates: ["2027-01-13"] },
      new Date("2027-01-13T12:00"))""")
    assert "DTSTART;VALUE=DATE:20270113" in ics and "DTEND;VALUE=DATE:20270114" in ics
    # A session on announced dates: the next one to come (today's included), or none.
    on_dates = {"repeat": "dates", "dates": ["2026-10-22", "2026-11-19"]}
    assert when(on_dates) == "2026-10-22" and when(on_dates, "2026-10-22") == "2026-10-22"
    assert when(on_dates, "2026-10-23") == "2026-11-19" and when(on_dates, "2026-11-20") is None
    days = """([session, today]) => sessionDays(session, new Date(`${today}T12:00`))"""
    assert page.evaluate(days, [on_dates, "2026-10-02"]) == "Thursday 22 October"
    assert page.evaluate(days, [on_dates, "2026-12-01"]) == "No date announced yet"
    page.click(".lang-switch [data-lang=cy]")
    assert page.evaluate("""() => [sessionDays({ day: "Friday", repeat: "monthly", nth: 2 }), sessionDays({ day: "Tuesday", repeat: "weekly" }),
      sessionTime({ start: "21:00" }),
      sessionDays({ day: "Thursday", repeat: "fortnightly" })]""") == ["Ail ddydd Gwener y mis", "Bob dydd Mawrth", "o 9yh", "Bob yn ail ddydd Iau"]
    assert page.evaluate(days, [on_dates, "2026-12-01"]) == "Dim dyddiad wedi'i gyhoeddi eto"


def test_sessions_page(page, site):
    # Sessions by town, with a dot on the map for each town; filtering by day and area.
    page.goto_site("sesiynau/")
    page.wait_for_selector(".card.session")
    import build_site as b
    sessions = b.session_data()
    assert page.locator(".card.session").count() == len(sessions)
    assert page.locator(".session-list .town h2").first.inner_text().startswith("Aberystwyth")  # towns A to Z
    assert "Confirmed " in page.locator(".card.session").first.inner_text()
    towns = {s["town"] for s in sessions}
    assert page.locator(".wales-map circle:not(.target):not(.off)").count() == len(towns)
    page.click(".pills [data-day='Friday']")
    assert page.locator(".card.session").count() == sum(s["day"] == "Friday" for s in sessions)
    assert page.locator(".wales-map circle:not(.target):not(.off)").count() == len({s["town"] for s in sessions if s["day"] == "Friday"})
    # Each town's name beside its dot, as page text (sharp at any zoom), none overlapping.
    boxes = page.evaluate("""() => [...document.querySelectorAll('.town-label:not([hidden])')].map((l) => {
      const r = l.getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; })""")
    assert len(boxes) == len({s["town"] for s in sessions if s["day"] == "Friday"})
    page.click(".pills [data-day='Friday']")  # again: every day
    boxes = page.evaluate("""() => [...document.querySelectorAll('.town-label:not([hidden])')].map((l) => {
      const r = l.getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; })""")
    assert len(boxes) == len(towns)
    assert not [(a, b) for i, a in enumerate(boxes) for b in boxes[i + 1:] if a[0] < b[1] and a[1] > b[0] and a[2] < b[3] and a[3] > b[2]]
    page.select_option("#area-select", "Cardiff")
    assert page.locator(".card.session").count() == sum(s["county"] == "Cardiff" for s in sessions)
    # Opened from the sidebar, it's the page's own address.
    page.click(".brand")
    page.click(".sidebar-links a[href='sesiynau/']")
    page.wait_for_selector(".card.session")
    assert page.url == site + "sesiynau/"


def test_session_dates_in_welsh(page):
    # Welsh dates are written by the site (many browsers have none, and give English ones).
    page.goto_site("sesiynau/")
    page.wait_for_selector(".card.session")
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_function("document.querySelector('main h1')?.textContent === 'Sesiynau cyfredol'")
    import re
    text = page.inner_text("main")
    english = re.findall(r"\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|June|July|"
                         r"August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b", text)
    assert not english, english
    assert re.search(r"Cadarnhawyd \d+ (Ion|Chwef|Maw|Ebr|Mai|Meh|Gorff|Awst|Medi|Hyd|Tach|Rhag) 20\d\d", text)


def test_home_sessions_link_to_their_pages(page, site):
    # Tonight's session on the home page opens its own page.
    page.goto_site()
    link = page.locator(".coming-up li a").first
    link.wait_for()
    href = link.get_attribute("href")
    assert href.startswith("sesiynau/") and href.endswith("/")
    link.click()
    page.wait_for_selector(".session-page .card.session")
    assert page.url == site + href


def test_session_page(page, site):
    # Each session has a page of its own (sesiynau/<id>/), to send: its card, where it is,
    # the other sessions in its town, and Share. A session's name on the sessions page links to it.
    page.goto_site("sesiynau/")
    page.wait_for_selector(".card.session")
    page.click("#session-chapter-cardiff-tuesday h3 a")
    page.wait_for_selector(".session-page .card.session")
    assert page.url == site + "sesiynau/chapter-cardiff-tuesday/"
    assert page.inner_text("main h1") == "Noson Lawen: Folk in the Bar, Chapter, Cardiff"
    assert page.title() == "Noson Lawen: Folk in the Bar, Chapter, Cardiff · Y Sesiwn"
    assert page.locator(".session-page .card.session h3").count() == 0  # the page's heading is its name
    assert page.locator(".session-page .wales-map circle.here").count() == 1
    assert "Old Brewery" in page.inner_text("main") and page.locator(".sidebar-links a[href='sesiynau/'][aria-current]").count() == 1
    page.click(".session-page .print-wrap > button")
    page.click(".session-page .print-menu button:has-text('QR code')")
    assert page.inner_text(".qr-dialog .qr-link") == "https://ysesiwn.cymru/sesiynau/chapter-cardiff-tuesday/"
    page.keyboard.press("Escape")
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_function("document.querySelector('main h1')?.textContent.endsWith('Caerdydd')")
    # A name that says neither town nor venue; and none at all.
    assert page.evaluate("""() => [sessionTitle({ name: "Sesiwn Werin", venue: "Cwrw", town: "Carmarthen", town_cy: "Caerfyrddin" }),
      sessionTitle({ venue: "Hoogah", town: "Swansea", town_cy: "Abertawe" })]""") == ["Sesiwn Werin, Cwrw, Caerfyrddin", "Sesiwn yn Hoogah, Abertawe"]
    # An address that isn't a session (offline, the app opens at any address) says so.
    page.evaluate("navigate('sesiynau/no-such-session/')")
    page.wait_for_function("document.querySelector('main h1')?.textContent === 'Sesiwn heb ei chanfod'")
    assert page.locator("main a[href='cy/sesiynau/']").count() == 1  # in Welsh, the Welsh page


def test_session_calendar(page):
    # "Add to calendar": an .ics file that repeats as the session does, in Welsh time.
    page.goto_site("sesiynau/")
    page.wait_for_selector(".card.session")
    with page.expect_download() as info:
        page.click("#session-ty-tawe-swansea-friday .session-links button")
    ics = Path(info.value.path()).read_bytes().decode("utf-8")  # as it is: CRLF line ends
    assert info.value.suggested_filename == "ty-tawe-swansea-friday.ics"
    unfolded = ics.replace("\r\n ", "")
    assert "RRULE:FREQ=MONTHLY;BYDAY=2FR" in unfolded and "DTSTART;TZID=Europe/London:" in unfolded and "T200000" in unfolded
    assert "TZID:Europe/London" in unfolded and "LOCATION:Tŷ Tawe\\, 9 Christina Street\\, Swansea SA1 4EW" in unfolded
    assert all(len(line.encode()) <= 75 for line in ics.split("\r\n"))  # long lines folded
    # A season: it repeats until its last night. Called directly, not from a card, since a
    # real season ends and its card loses the button.
    unfolded = page.evaluate("""() => sessionCalendar({ id: "chapter-cardiff-tuesday", venue: "Chapter", address: "Market Road",
      day: "Tuesday", repeat: "weekly", from: "2026-10-06", until: "2026-12-29", start: "19:00", end: "21:00" },
      new Date(2026, 9, 6))""").replace("\r\n ", "")
    assert "RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T235959Z" in unfolded
    # A session on announced dates: an event for each date to come, none repeating.
    ics = page.evaluate("""() => sessionCalendar({ id: "y-llew-coch-llandeilo", venue: "Y Llew Coch", address: "Stryd y Bont",
      repeat: "dates", dates: ["2026-10-22", "2026-11-19"], start: "19:30" }, new Date(2026, 9, 22))""").replace("\r\n ", "")
    assert "RRULE:FREQ=WEEKLY" not in ics and "RRULE:FREQ=MONTHLY" not in ics and ics.count("BEGIN:VEVENT") == 2
    assert "DTSTART;TZID=Europe/London:20261022T193000" in ics and "DTEND;TZID=Europe/London:20261119T213000" in ics
    assert "UID:y-llew-coch-llandeilo-20261119@ysesiwn.cymru" in ics
    ics = page.evaluate("""() => sessionCalendar({ id: "y-fic-bethesda-thursday", venue: "Y Fic", address: "Stryd Fawr",
      day: "Thursday", repeat: "fortnightly", from: "2026-10-15", start: "20:00" }, new Date(2026, 9, 15))""").replace("\r\n ", "")
    assert "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TH" in ics and "DTSTART;TZID=Europe/London:20261015T200000" in ics


@pytest.mark.parametrize("path, button", [
    ("sesiynau/", ".pills [data-day='Monday']"),
    ("?page=browse", ".pills [data-type='Jig']"),
    ("?page=browse", ".pills.keys [data-key='D major']"),
])
def test_filter_unchosen_on_a_phone(browser, site, path, button):
    # Tapping a filter again un-chooses it, and it looks un-chosen again (a phone keeps the
    # tapped button's hover look, so there is none).
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, service_workers="block")
    page = context.new_page()
    page.goto(site + path)
    page.wait_for_selector(".card.session, .tune-list li", state="attached")
    page.add_style_tag(content="* { transition: none !important; }")
    look = "(b) => { const s = getComputedStyle(b); return [s.backgroundColor, s.borderColor, s.color]; }"
    plain = page.eval_on_selector(button, look)
    page.tap(button)
    assert page.get_attribute(button, "aria-pressed") == "true" and page.eval_on_selector(button, look) != plain
    page.tap(button)
    assert page.get_attribute(button, "aria-pressed") == "false" and page.eval_on_selector(button, look) == plain
    context.close()


def test_session_report(page):
    # "Been lately?" writes an email saying which session, and whether it's still on.
    page.goto_site("sesiynau/")
    page.wait_for_selector(".card.session")
    page.evaluate(CATCH_MAIL)
    card = page.locator("#session-ty-tawe-swansea-friday")
    card.locator("summary").click()
    card.locator("input[value='stopped']").check()
    card.locator("textarea").fill("Not on in September.")
    card.locator("button[type=submit]").click()
    _, subject, body = sent_mail(page)
    assert subject == "Y Sesiwn: session, Tŷ Tawe, Swansea (stopped)"
    assert "It has stopped." in body and "Not on in September." in body and "ty-tawe-swansea-friday" in body



def test_setlists(page, site):
    # A session's page (tests/setlists/) lists the tunes played most there and each night's,
    # fetched only there; a night's page lists its tunes in order, linking to theirs.
    from conftest import SERVED
    SERVED.clear()
    page.goto_site()
    page.wait_for_selector(".coming-up a")
    assert not [path for path, _ in SERVED if "setlists" in path]  # the home page doesn't fetch them
    page.goto_site("sesiynau/chapter-cardiff-tuesday/")
    page.wait_for_selector(".setlists .most-played")
    most = page.locator(".most-played li")
    assert most.nth(0).inner_text() == "Drowsy Maggie (not on Y Sesiwn yet) · 3 of 3 nights"
    assert most.nth(1).inner_text() == "Glandyfi · 3 of 3 nights"
    assert page.locator(".setlists .nights li").nth(0).inner_text() == "Tuesday 20 October 2026 · 5 tunes"
    page.click(".setlists .nights a >> nth=0")
    page.wait_for_selector("ol.setlist")
    assert page.url == site + "sesiynau/chapter-cardiff-tuesday/2026-10-20/"
    assert page.inner_text("main h1") == "Tunes played on Tuesday 20 October 2026"
    assert page.title() == "Tuesday 20 October 2026 · Noson Lawen: Folk in the Bar, Chapter, Cardiff · Y Sesiwn"
    assert [t.strip() for t in page.locator("ol.setlist > li").evaluate_all(
        "items => items.map((li) => (li.querySelector('.night-tune-head') ?? li).textContent)")] == [
        "Y Derwydd", "Glandyfi", "Hela'r Ysgyfarnog", "Calon Lân", "Drowsy Maggie (not on Y Sesiwn yet)"]
    assert page.locator(".sidebar-links a[href='archif/'][aria-current]").count() == 1
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_function("document.querySelector('main h1')?.textContent === 'Alawon a chwaraewyd ar ddydd Mawrth 20 Hydref 2026'")
    page.click(".lang-switch [data-lang=en]")
    page.click("ol.setlist a:has-text('Glandyfi')")
    page.wait_for_function("location.pathname.endsWith('/alaw/glandyfi/')")
    # A night nobody sent, and a session that has stopped (its setlists stay).
    page.evaluate("navigate('sesiynau/chapter-cardiff-tuesday/2026-10-27/')")
    page.wait_for_function("document.querySelector('main h1')?.textContent === 'No tunes from that night'")
    assert page.locator("main a[href='sesiynau/chapter-cardiff-tuesday/']").count() == 1
    page.evaluate("navigate('sesiynau/hen-sesiwn-swansea-wednesday/')")
    page.wait_for_selector(".setlists .nights a[href='sesiynau/hen-sesiwn-swansea-wednesday/2025-03-12/']")
    assert page.inner_text("main h1") == "Session at Yr Hen Sesiwn, Swansea"
    assert page.locator(".most-played").count() == 0 and page.locator(".send-setlist").count() == 0



def test_setlists_stay_while_they_load(page, site):
    # The session's page as it comes lists the tunes played there: they stay while the app
    # fetches its own, rather than the page being drawn again without them until they come.
    held = []
    page.route("**/sesiynau/chapter-cardiff-tuesday/setlists.json", lambda route: held.append(route))
    page.goto(site + "sesiynau/chapter-cardiff-tuesday/")
    page.wait_for_function("typeof state !== 'undefined' && state.data")
    while not held:
        page.wait_for_timeout(50)
    page.wait_for_timeout(500)
    assert page.locator("main h2:text-is('Tunes played here')").count() == 1
    assert page.locator(".send-setlist").count() == 0  # not drawn again yet
    held[0].continue_()
    page.wait_for_selector(".setlists .nights")
    assert page.locator(".send-setlist").count() == 1


def test_earlier_nights_folded(page):
    # A session with many nights shows the latest five; the rest wait behind "Earlier nights",
    # which opens them in place, moves on to the first of them, and stays open; "Fewer nights"
    # folds them away again.
    nights = [{"date": f"2026-{m:02d}-{d:02d}", "tunes": [{"name": "Drowsy Maggie"}]}
              for m, d in [(10, 20), (10, 13), (10, 6), (9, 29), (9, 22), (9, 15), (9, 8), (9, 1), (8, 25)]]
    page.route("**/sesiynau/chapter-cardiff-tuesday/setlists.json",
               lambda route: route.fulfill(json={"setlists": nights, "most": []}))
    page.goto_site("sesiynau/chapter-cardiff-tuesday/")
    page.wait_for_selector(".setlists .nights")
    shown = page.locator(".setlists .nights li:visible")
    assert shown.count() == 5
    assert shown.nth(4).inner_text() == "Tuesday 22 September 2026 · 1 tune"
    toggle = page.locator(".setlists .nights + .more-list button")
    assert toggle.get_attribute("aria-expanded") == "false"
    toggle.click()
    assert shown.count() == 9 and toggle.inner_text() == "Fewer nights" and toggle.get_attribute("aria-expanded") == "true"
    assert page.evaluate("document.activeElement.getAttribute('href')") == "sesiynau/chapter-cardiff-tuesday/2026-09-15/"
    page.click(".lang-switch [data-lang=cy]")  # drawn again: still open
    page.wait_for_function("document.querySelector('.setlists h3:last-of-type')?.textContent === 'Noson wrth noson'")
    assert shown.count() == 9
    page.click(".lang-switch [data-lang=en]")
    page.click(".more-list button:has-text('Fewer nights')")
    assert shown.count() == 5 and toggle.inner_text() == "Earlier nights (4)"
    assert page.evaluate("document.activeElement === document.querySelector('.nights + .more-list button')")


def test_most_played_a_few_at_a_time(page):
    # The tunes played most at a session: the first five, then "More tunes" shows five more
    # each time (taking the last one or two with it, rather than leaving them), moving on to
    # the first of them; how many are shown stays when the page is drawn again; "Fewer tunes"
    # goes back to five.
    nights = [{"date": f"2026-10-{d:02d}", "tunes": [{"name": "Drowsy Maggie"}]} for d in (20, 13, 6)]
    most = [{"name": f"Tune {i}", "nights": 3} for i in range(17)]
    most[5] = {"tune": "glandyfi", "name": "Glandyfi", "nights": 3}
    page.route("**/sesiynau/chapter-cardiff-tuesday/setlists.json",
               lambda route: route.fulfill(json={"setlists": nights, "most": most}))
    page.goto_site("sesiynau/chapter-cardiff-tuesday/")
    page.wait_for_selector(".setlists .most-played")
    shown = page.locator(".most-played li:visible")
    more = page.locator(".most-played + .more-list")
    assert shown.count() == 5 and more.inner_text() == "More tunes (12)"
    more.locator("button").click()
    assert shown.count() == 10 and more.inner_text() == "More tunes (7) · Fewer tunes"
    assert page.evaluate("document.activeElement.textContent") == "Glandyfi"
    page.click(".more-list button:has-text('More tunes')")  # 5 more would leave 2: all of them
    assert shown.count() == 17 and more.inner_text() == "Fewer tunes"
    assert page.evaluate("document.activeElement.textContent") == "Fewer tunes"  # Tune 10 has no page
    page.click(".lang-switch [data-lang=cy]")  # drawn again: as many shown
    page.wait_for_function("document.querySelector('.setlists h3')?.textContent === 'Yr alawon a chwaraeir amlaf'")
    assert shown.count() == 17 and more.inner_text() == "Llai o alawon"
    page.click(".lang-switch [data-lang=en]")
    page.click(".more-list button:has-text('Fewer tunes')")
    assert shown.count() == 5 and more.inner_text() == "More tunes (12)"
    assert page.evaluate("document.activeElement.textContent") == "More tunes (12)"


def test_a_nights_tunes_play(page):
    # On a night's page each tune has its opening, and a Play for the whole tune in the key and at
    # the tempo chosen, so many times through; no more of the music than that.
    page.goto_site("sesiynau/chapter-cardiff-tuesday/2026-10-20/")
    page.wait_for_selector(".night-tune .preview-score .abcjs-staff")
    assert page.locator(".night-tune").count() == 4 and page.locator(".set-paper").count() == 0  # Drowsy Maggie has none
    page.evaluate("""() => { window.__started = 0; window.__abc = null;
      ABCJS.synth.CreateSynth = function () { return { init({ visualObj }) { window.__key = visualObj.lines[0].staff[0].key.root; return Promise.resolve(); },
        prime: () => Promise.resolve({ duration: 0.3 }), start() { window.__started++; }, stop() {} }; }; }""")
    tune = page.locator(".night-tune").nth(1)  # Glandyfi, played in A that night (it's in G)
    play = tune.locator(".preview-play")
    assert play.get_attribute("aria-label") == "Play Glandyfi in A major"
    assert tune.locator("select").input_value() == "2"
    # How many times through is for the whole page, and kept on this device.
    page.select_option("#times-through", label="Twice")
    play.click()
    page.wait_for_function("window.__started === 2")
    page.wait_for_function("document.querySelectorAll('.night-tune .preview-play')[1].dataset.playing === 'false'")
    assert page.evaluate("window.__started") == 2 and page.evaluate("window.__key") == "A"
    assert page.evaluate("JSON.parse(localStorage.getItem('practice')).timesThrough") == 2
    tune.locator("select").select_option(label="Bb major")
    assert play.get_attribute("aria-label") == "Play Glandyfi in Bb major"
    # Until stopped: it goes on, until Stop.
    page.select_option("#times-through", label="Until stopped")
    play.click()
    page.wait_for_function("window.__started >= 5")
    play.click()
    assert play.get_attribute("data-playing") == "false"
    # A tempo out of range is brought back into it.
    tune.locator("input[type=number]").fill("500")
    tune.locator("input[type=number]").press("Enter")
    tune.locator("input[type=number]").blur()
    assert tune.locator("input[type=number]").input_value() == "240"



def test_send_a_set_as_a_night(page):
    # A set's page can send it as the tunes played on a night at a session: the session chosen,
    # the night, and the set's link (each tune's version and key) in the email.
    page.goto_site()
    page.wait_for_function("state.complete")
    code = page.evaluate("encodeSet([{ tune: state.groups.get('glandyfi').versions[0], key: 2 }, { tune: state.groups.get('y-derwydd').versions[0], key: 0 }])")
    page.goto_site(f"?set={code}&n=Chapter")
    page.wait_for_selector(".set-tune")
    page.evaluate(CATCH_MAIL)
    page.click(".send-setlist summary")
    page.wait_for_selector(".send-setlist option[value='chapter-cardiff-tuesday']", state="attached")
    page.select_option(".send-setlist select", "chapter-cardiff-tuesday")
    page.fill(".send-setlist input[type=date]", "2026-10-27")
    page.click(".send-setlist button[type=submit]")
    _, subject, body = sent_mail(page)
    assert subject == "Y Sesiwn: tunes played, Noson Lawen: Folk in the Bar, Chapter, Cardiff, 2026-10-27"
    assert body.startswith(f"Session: chapter-cardiff-tuesday\nNight: 2026-10-27\n\nhttps://ysesiwn.cymru/?set={code}&n=Chapter\n\nChapter\n• Glandyfi")
    # An empty set has nothing to send.
    page.goto_site("?page=set&set=")
    page.wait_for_selector(".set-empty")
    assert not page.is_visible(".send-setlist")

def test_archive(page, site):
    # Tunes played at sessions (archif/, in the sidebar): every session's setlists, latest first,
    # each with its tunes played most and its nights.
    page.goto_site()
    page.click(".sidebar-links a[href='archif/']")
    page.wait_for_selector(".setlists h2 a")
    assert page.url == site + "archif/" and page.inner_text("main h1") == "Tunes played at sessions"
    assert page.locator(".setlists h2 a").all_inner_texts() == ["Noson Lawen: Folk in the Bar, Chapter, Cardiff", "Session at Yr Hen Sesiwn, Swansea"]
    assert page.locator(".setlists").first.locator(".nights li").nth(0).inner_text() == "Tuesday 20 October 2026 · 5 tunes"
    page.click(".setlists .nights a >> nth=0")
    page.wait_for_selector("ol.setlist")
    assert page.url == site + "sesiynau/chapter-cardiff-tuesday/2026-10-20/"

def test_archive_says_it_is_loading(page):
    # On a slow connection the archive's button doesn't seem to do nothing: the page it was
    # on goes, and (after a moment) "Loading…" shows, with its carthen on the loom.
    page.goto_site()
    page.wait_for_selector("#hero-search")
    held = []  # archif.json, kept back until the check is done
    page.route("**/archif/archif.json", lambda route: held.append(route))
    page.click(".sidebar-links a[href='archif/']")
    page.wait_for_selector("#main .loading", state="visible")
    assert page.locator("#hero-search").count() == 0 and page.inner_text("#main .loading") == "Loading…"
    while not held:
        page.wait_for_timeout(50)
    held[0].continue_()
    page.wait_for_selector(".setlists h2 a")
    assert page.locator("#main .loading").count() == 0

def test_archive_most_played_a_few_at_a_time(page):
    # In the archive too, each session's tunes played most start with five, and show more as asked.
    most = [{"name": f"Tune {i}", "nights": 3} for i in range(17)]
    sessions = [{"id": "chapter-cardiff-tuesday", "name": "Noson Lawen", "venue": "Chapter", "town": "Cardiff", "town_cy": "Caerdydd", "active": True,
                 "setlists": [{"date": "2026-10-20", "count": 5}, {"date": "2026-10-13", "count": 4}, {"date": "2026-10-06", "count": 4}],
                 "most": most}]
    page.route("**/archif/archif.json", lambda route: route.fulfill(json={"sessions": sessions}))
    page.goto_site("archif/")
    page.wait_for_selector(".setlists .most-played")
    assert page.locator(".most-played li:visible").count() == 5
    page.click(".most-played + .more-list button:has-text('More tunes (12)')")
    assert page.locator(".most-played li:visible").count() == 10


def test_send_a_setlist(page):
    # Every session's page asks for a night's tunes; the email says which session.
    page.goto_site("sesiynau/ty-tawe-swansea-friday/")
    page.wait_for_selector(".send-setlist")
    assert page.locator(".setlists h2").count() == 0  # none sent yet
    # Or as a set, with each tune's version and key: the way there.
    assert page.locator(".send-setlist a[href='?page=sets']").count() == 1
    page.evaluate(CATCH_MAIL)
    page.click(".send-setlist summary")
    page.fill(".send-setlist input[type=date]", "2026-10-09")
    page.fill(".send-setlist textarea", "Glandyfi\nY Derwydd")
    page.click(".send-setlist button[type=submit]")
    _, subject, body = sent_mail(page)
    assert subject == "Y Sesiwn: tunes played, Tŷ Tawe, Swansea, 2026-10-09"
    assert body == "Session: ty-tawe-swansea-friday\nNight: 2026-10-09\n\nGlandyfi\nY Derwydd\n"


def test_add_a_session(page, site):
    page.goto_site("sesiynau/")
    page.wait_for_selector(".add-session form", state="attached")
    assert not page.locator(".add-session form").is_visible()  # folded at the foot until it's wanted
    # The introduction links down to the form, staying on the page.
    page.click(".lead a[href='#add-session']")
    assert page.evaluate("document.activeElement.id") == "add-session" and page.url == site + "sesiynau/"
    page.evaluate(CATCH_MAIL)
    form = page.locator(".add-session form")
    fields = form.locator("input")
    fields.nth(0).fill("The Red Lion, Llandeilo")
    fields.nth(1).fill("Every Wednesday")
    fields.nth(2).fill("8-10pm")
    form.locator("button[type=submit]").click()
    _, subject, body = sent_mail(page)
    assert subject == "Y Sesiwn: a session, The Red Lion, Llandeilo"
    assert "Venue and town: The Red Lion, Llandeilo\nDay, and how often: Every Wednesday\nTime: 8-10pm" in body


def test_send_a_tune(page):
    page.goto_site("?page=add")
    page.wait_for_selector(".send-tune form")
    # The form first, then the GitHub way (without the note that sends GitHub readers here).
    assert page.locator("main h2").first.inner_text() == "Send us a tune"
    assert page.locator("main h2", has_text="Or add it yourself on GitHub").count() == 1
    assert page.locator("main h2", has_text="1. Write the tune in ABC").count() == 1
    assert not page.locator("main h2", has_text="1. Write the tune in ABC").is_visible()  # folded away
    page.click(".github-way > summary")
    assert page.locator("main h2", has_text="1. Write the tune in ABC").is_visible()
    assert "Not on GitHub" not in page.inner_text("main")
    page.evaluate(CATCH_MAIL)
    form = page.locator(".send-tune form")
    form.locator("[name=name]").fill("Codi'r Hwyl")
    form.locator("[name=type]").select_option("Jig")
    form.locator("[name=source]").fill("Learnt at the Aberystwyth session")
    abc = "X:1\nT:Codi'r Hwyl\nR:jig\nM:6/8\nL:1/8\nK:D\n|: DFA dAF | GBd gdB :|"
    form.locator("[name=abc]").fill(abc)
    page.wait_for_selector(".abc-preview .abcjs-note")
    assert page.locator(".abc-problem").inner_text() == ""
    # Nothing is sent until the permission box is ticked.
    form.locator("button[type=submit]").click()
    assert page.evaluate("window.sentMail") is None
    form.locator("[name=permission]").check()
    form.locator("button[type=submit]").click()
    to, subject, body = sent_mail(page)
    assert to == ADDRESS
    assert subject == "Y Sesiwn tune: Codi'r Hwyl"
    assert "Type: Jig" in body and "Where it comes from: Learnt at the Aberystwyth session" in body
    assert f"ABC:\n{abc}" in body
    # For anyone without an email app: the address and message to copy.
    assert ADDRESS in page.inner_text(".email-sent")
    assert page.locator(".email-sent button").all_inner_texts() == ["Copy the message", "Copy the address"]


def test_welsh_guide_keeps_up(page):
    # The Welsh guide (guides.cy.md) says what CONTRIBUTING.md does, and leaves out the
    # note for GitHub readers here too.
    page.goto_site()
    page.evaluate("localStorage.setItem('lang', 'cy')")
    page.goto_site("?page=add")
    page.wait_for_selector(".github-way")
    page.click(".github-way > summary")
    text = page.inner_text("main")
    assert "Ddim ar GitHub" not in text
    for said in ["jig naid", "%%version", "%%bpm", "w:", "W:"]:
        assert said in text, said


def test_send_a_tune_without_abc(page):
    page.goto_site("?page=add")
    page.wait_for_selector(".send-tune form")
    page.evaluate(CATCH_MAIL)
    form = page.locator(".send-tune form")
    # The ABC starts with its header, the title following the tune's name; a header alone isn't a tune.
    header = form.locator("[name=abc]").input_value()
    assert header == "X:1\nT:\nR:\nM:\nL:1/8\nK:\n"
    form.locator("[name=abc]").fill("T:Something\nABC def")
    page.wait_for_function("document.querySelector('.abc-problem').textContent.includes('K:')")
    form.locator("[name=abc]").fill(header)
    page.wait_for_selector(".abc-preview", state="hidden")
    form.locator("[name=name]").fill("Y Deryn Du")
    assert form.locator("[name=abc]").input_value() == "X:1\nT:Y Deryn Du\nR:\nM:\nL:1/8\nK:\n"
    form.locator("[name=source]").fill("My grandmother")
    form.locator("[name=permission]").check()
    form.locator("button[type=submit]").click()
    _, _, body = sent_mail(page)
    assert "No ABC: I've attached a photo or recording." in body and "Type: not sure" in body


def test_contact_page(page):
    page.goto_site("?tune=glandyfi&v=1")
    page.click("a.report")
    page.wait_for_selector(".email-form")
    assert page.input_value("[name=subject]") == "About Glandyfi (version 3)"
    page.evaluate(CATCH_MAIL)
    page.fill("[name=message]", "Bar 3 of the B part sounds wrong to me.")
    page.click(".email-form button[type=submit]")
    to, subject, body = sent_mail(page)
    assert to == ADDRESS and subject == "Y Sesiwn: About Glandyfi (version 3)"
    assert body.startswith("Bar 3 of the B part") and "https://ysesiwn.cymru/alaw/glandyfi/?v=1" in body
    # From the sidebar: no tune, no subject needed.
    page.click(".sidebar-links a[href='cysylltu/']")
    page.wait_for_selector(".email-form")
    page.evaluate(CATCH_MAIL)
    page.fill("[name=message]", "Diolch!")
    page.click(".email-form button[type=submit]")
    assert sent_mail(page)[1:] == ("Y Sesiwn: a message", "Diolch!\n")


def test_address_is_hidden(page, site):
    # Not in any file of the site or the repository, nor in a page until someone sends.
    import itertools
    import subprocess
    import build_site
    from conftest import ROOT
    found = []
    # The repository's files (committed, or new and not ignored: not .venv/, which CI
    # keeps in the checkout), and the built site, which is ignored or somewhere else.
    listed = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                            cwd=ROOT, capture_output=True, check=True).stdout.decode().split("\0")
    for path in itertools.chain((ROOT / name for name in listed if name), build_site.OUT.rglob("*")):
        if not path.is_file() or path.stat().st_size > 5_000_000:
            continue
        if ADDRESS.encode() in path.read_bytes():
            found.append(str(path))
    assert found == []
    for path in ["", "?page=add", "?page=contact", "?page=about"]:
        page.goto_site(path)
        page.wait_for_selector("main h1")
        assert ADDRESS not in page.content()


# ---- QR code ---------------------------------------------------------------------------------

@pytest.mark.parametrize("scheme", ["light", "dark"])
def test_qr_code(browser, site, scheme):
    # The QR code opens this tune (and version): read back from a screenshot, as a phone would.
    import io
    import zxingcpp
    from PIL import Image
    context = browser.new_context(service_workers="block", color_scheme=scheme)
    page = context.new_page()
    requests = []
    page.on("request", lambda r: requests.append(r.url))
    page.goto(site + "alaw/glandyfi/?v=1")
    page.wait_for_selector(".score .abcjs-staff")
    assert not [u for u in requests if "qrcode" in u]  # only loaded when asked for
    page.click(".tune-actions .share")
    page.click(".tune-actions button:text-is('QR code')")
    page.wait_for_selector("dialog.qr-dialog[open] svg.qr")
    image = Image.open(io.BytesIO(page.locator("dialog svg.qr").screenshot()))
    assert [r.text for r in zxingcpp.read_barcodes(image)] == ["https://ysesiwn.cymru/alaw/glandyfi/?v=1"]
    page.keyboard.press("Escape")
    page.wait_for_selector("dialog.qr-dialog", state="detached")
    page.click(".tune-actions .share")  # again, and closed with its button
    page.click(".tune-actions button:text-is('QR code')")
    page.click("dialog.qr-dialog button:text-is('Close')")
    page.wait_for_selector("dialog.qr-dialog", state="detached")
    context.close()


# ---- Sets -------------------------------------------------------------------------------

def test_set_from_tune_pages(page):
    # "Add to set" on a tune adds it, in the key chosen; the set page arranges them, and
    # every change is in its address (and kept in this browser).
    for path, key in [("alaw/llancesau-trefaldwyn/", None), ("alaw/glandyfi/?v=2", "2"), ("alaw/nyth-y-gog/", None)]:
        page.goto_site(path)
        page.wait_for_selector(".score .abcjs-staff")
        if key:
            page.click(f"#key-select [data-shift='{key}']")
        page.click(".add-to-set")
        if path == "alaw/llancesau-trefaldwyn/":  # the first makes the set, named first ("My set", ready to type over)
            assert page.input_value(".set-namer input") == "My set"
            assert page.evaluate("document.activeElement.selectionEnd - document.activeElement.selectionStart") == len("My set")
            page.press(".set-namer input", "Enter")
        else:  # then it's in the list, with a new one
            menu = page.locator(".add-to-set-wrap .print-menu")
            assert menu.locator("button").all_inner_texts() == [f"My set\n{1 if key else 2} tune{'' if key else 's'}", "A new set"]
            menu.locator("button", has_text="My set").click()
    assert "(3 tunes)" in page.inner_text(".add-status")
    page.click(".add-status a")
    # The set opens as a music stand: its tunes and keys folded above the music
    page.wait_for_selector(".set-edit")
    assert not page.locator(".set-list").is_visible()
    # Your own set's name, to edit, is the page's heading; each tune's music is under its
    # number, name (to its page, in this key) and key, with a Play for practising it.
    assert page.locator("h1 > input.set-name").input_value() == "My set"
    heads = page.locator(".set-tune h2")
    assert [" ".join(t.split()) for t in heads.all_inner_texts()] == [
        "1. Llancesau Trefaldwyn · D major", "2. Glandyfi · A major", "3. Nyth y Gog · E minor"]
    assert heads.nth(1).locator("a").get_attribute("href") == "alaw/glandyfi/?key=A"  # version 2, the one it opens on
    assert page.get_attribute(".set-tune:nth-child(2) .preview-play", "aria-label") == "Play Glandyfi in A major"
    page.click(".set-edit > summary")
    assert page.locator(".set-list li > a").all_inner_texts() == ["Llancesau Trefaldwyn", "Glandyfi", "Nyth y Gog"]
    # The versions each opened on (Llancesau Trefaldwyn's and Nyth y Gog's version 2, the
    # books', before Alawon Cymru's); Glandyfi (version 2) up two: ~h
    assert "?set=5B3V~h7q&n=My%20set&my=" in page.url
    assert page.locator(".set-list li").nth(1).locator("select.set-key-select").input_value() == "2"
    page.locator(".set-list li").nth(1).locator("button[aria-label='Move up']").click()
    page.locator(".set-list li").nth(2).locator("button[aria-label^='Remove']").click()
    # A tune taken out can be put back, in its place and key.
    assert page.locator(".set-undo").inner_text().startswith("Removed Nyth y Gog.")
    page.click(".set-undo button")
    assert page.locator(".set-list li > a").all_inner_texts() == ["Glandyfi", "Llancesau Trefaldwyn", "Nyth y Gog"]
    assert not page.locator(".set-undo").is_visible()
    page.locator(".set-list li").nth(2).locator("button[aria-label^='Remove']").click()
    page.fill(".set-name", "Nos Iau")
    page.press(".set-name", "Tab")
    assert page.locator(".set-list li > a").all_inner_texts() == ["Glandyfi", "Llancesau Trefaldwyn"]
    assert "?set=3V~h5B&n=Nos%20Iau" in page.url
    kept = page.evaluate("JSON.parse(localStorage.getItem('sets'))")
    assert [(x["name"], x["c"]) for x in kept] == [("Nos Iau", "3V~h5B")]
    page.locator(".set-paper").first.scroll_into_view_if_needed()
    page.wait_for_selector(".set-paper svg")
    # My sets lists it; it can be deleted there.
    page.click(".sidebar-links a[href='?page=sets']")
    assert page.locator(".set-list-mine li a").all_inner_texts() == ["Nos Iau"]
    assert "doesn't come with ready-made sets" in page.inner_text(".sets-own")  # make your own
    page.on("dialog", lambda d: d.accept())
    page.click(".set-list-mine button:text-is('Delete')")
    assert page.locator(".set-list-mine").count() == 0


def test_add_to_set_choosing_the_set(page):
    # With more than one set, Add to set opens to the list of them (the last added to
    # first), and a new one; choosing one adds the tune there.
    page.goto_site("alaw/glandyfi/")
    page.evaluate("""() => { localStorage.setItem('sets', JSON.stringify([
      { id: 'aaaaaa', name: 'Nos Iau', c: '5A', updated: 1 }, { id: 'bbbbbb', name: 'Class', c: '', updated: 2 }]));
      localStorage.setItem('currentSet', 'aaaaaa'); }""")
    page.reload()
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".which-set").count() == 0
    menu = page.locator(".add-to-set-wrap .print-menu")
    assert menu.is_hidden()
    page.click(".add-to-set")
    assert menu.locator("button").all_inner_texts() == ["Nos Iau\n1 tune", "Class\n0 tunes", "A new set"]
    menu.locator("button", has_text="Class").click()
    assert "Added to Class in G major (1 tune)" in page.inner_text(".add-status")
    assert menu.is_hidden()
    page.click(".add-to-set")  # now Class is first, ticked: it has the tune
    assert menu.locator("button").all_inner_texts()[:2] == ["Class\n1 tune · take it out", "Nos Iau\n1 tune"]
    menu.locator("button", has_text="A new set").click()
    # Named first: a name another set has isn't used twice; that set is offered instead
    assert page.evaluate("document.activeElement.matches('.set-namer input')")
    page.fill(".set-namer input", "nos iau")
    page.press(".set-namer input", "Enter")
    assert page.inner_text(".set-namer-hint") == "You have a set called Nos Iau already. Add it to Nos Iau"
    page.fill(".set-namer input", " Class ")
    page.press(".set-namer input", "Enter")
    assert page.inner_text(".set-namer-hint") == "Class has this tune already: give the new set another name."
    page.keyboard.press("Escape")  # put away
    assert page.locator(".set-namer").count() == 0
    page.click(".add-to-set")
    menu.locator("button", has_text="A new set").click()
    page.fill(".set-namer input", "Dydd Sadwrn")
    page.press(".set-namer input", "Enter")
    assert "Added to Dydd Sadwrn in G major (1 tune)" in page.inner_text(".add-status")
    kept = page.evaluate("JSON.parse(localStorage.getItem('sets'))")
    assert [(x["name"], len(x["c"])) for x in kept] == [("Nos Iau", 2), ("Class", 2), ("Dydd Sadwrn", 2)]


def test_add_to_set_knows_its_sets(page):
    # The tune page says which sets have the tune; in the menu they're ticked, and choosing
    # one takes it out (with Undo), so a set never has it twice by mistake.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    code = page.evaluate("state.groups.get('glandyfi').versions[0].code")
    page.evaluate(f"""() => localStorage.setItem('sets', JSON.stringify([
      {{ id: 'aaaaaa', name: 'Nos Iau', c: '5A{code}', updated: 2 }}, {{ id: 'bbbbbb', name: 'Class', c: '5A', updated: 1 }}]))""")
    page.reload()
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text(".add-status") == "In your set Nos Iau"
    page.click(".add-to-set")
    menu = page.locator(".add-to-set-wrap .print-menu")
    assert menu.locator("button").all_inner_texts() == ["Nos Iau\n2 tunes · take it out", "Class\n1 tune", "A new set"]
    assert menu.locator("button.has-tune .tick-icon").count() == 1
    # The menu opens on the side with room, never over the sidebar.
    assert menu.bounding_box()["x"] >= page.locator("main").bounding_box()["x"]
    menu.locator("button", has_text="Nos Iau").click()
    assert page.inner_text(".add-status").startswith("Taken out of Nos Iau.")
    assert page.evaluate("JSON.parse(localStorage.getItem('sets'))[0].c") == "5A"
    page.click(".add-status button:text-is('Undo')")
    assert page.evaluate("JSON.parse(localStorage.getItem('sets'))[0].c") == f"5A{code}"
    assert page.inner_text(".add-status") == "In your set Nos Iau"
    page.click(".add-to-set")
    menu.locator("button", has_text="Class").click()
    assert page.inner_text(".add-status").startswith("Added to Class in G major (2 tunes)")
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text(".add-status") == "In your sets Nos Iau, Class"
    page.click(".add-status a >> nth=0")
    page.wait_for_selector(".set-list li", state="attached")


def test_current_page_marked(page):
    # The page you're on is marked in the sidebar (and the phone's menu), for screen readers too.
    page.goto_site("?page=browse")
    page.wait_for_selector(".pills")
    assert page.locator(".sidebar-links [aria-current='page']").all_inner_texts() == ["Browse by type and key"]
    page.click(".sidebar-links a[href='nodau/']")
    page.wait_for_selector("#notes-search")
    assert page.locator(".sidebar-links [aria-current='page']").all_inner_texts() == ["Find a tune by its notes"]
    page.click(".brand")
    page.wait_for_selector("#hero-search")
    assert page.locator(".sidebar-links [aria-current]").count() == 0


def test_add_to_set_by_search(page):
    # On a set's page: type part of a name, press Enter, and it's added; the box is ready
    # for the next one straight away. Typos are forgiven, and the arrow keys pick another match.
    page.goto_site("?page=sets")
    page.click("text=New set")
    page.wait_for_selector("#set-add")
    # A new set opens with its name ready to type over, and its tunes unfolded
    assert page.evaluate("document.activeElement.matches('.set-name')")
    assert page.evaluate("document.activeElement.selectionEnd") == len("My set")
    assert page.locator("text=No tunes yet").is_visible()
    page.fill("#set-add", "llancesau")
    page.wait_for_selector("#set-add-list li")
    page.press("#set-add", "Enter")
    assert page.input_value("#set-add") == "" and page.evaluate("document.activeElement.id") == "set-add"
    page.keyboard.type("machynleth")  # a typo
    page.wait_for_selector("#set-add-list li")
    page.keyboard.press("Enter")
    page.keyboard.type("nyth y gog")
    page.wait_for_selector("#set-add-list li")
    second = page.locator("#set-add-list li > span[lang]").nth(1).inner_text()
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    assert page.locator(".set-list li > a").all_inner_texts() == ["Llancesau Trefaldwyn", "Machynlleth", second]
    assert page.inner_text(".set-added") == f"Added {second}."
    assert not page.locator("text=No tunes yet").is_visible()
    kept = page.evaluate("JSON.parse(localStorage.getItem('sets'))")
    assert len(kept[0]["c"]) == 6  # three tunes, two characters each


def test_changing_a_version_in_a_set(page):
    # A tune with several versions has a menu of them in the set, as its tabs name them;
    # another version stays in the key it was being played in.
    page.goto_site("?set=3V~h5A&n=Nos%20Iau")
    page.wait_for_selector(".set-list li", state="attached")
    page.click(".set-edit > summary")
    first, second = page.locator(".set-list li").nth(0), page.locator(".set-list li").nth(1)
    # Llancesau Trefaldwyn's 5A is its version 1, Alawon Cymru's: shown second, after Cat's Claw's
    assert second.locator("select.set-version-select").input_value() == "1"
    menu = first.locator("select.set-version-select")
    assert menu.input_value() == "0"  # Glandyfi's 3V is its version 2, Blodau'r Grug's: shown first
    options = menu.locator("option").all_inner_texts()
    assert [o.split(" · ")[0] for o in options] == ["Version 1", "Version 2", "Version 3"]
    assert "Blodau'r Grug" in options[0] and "Alawon Cymru" in options[2]
    menu.select_option("2")
    assert first.locator("select.set-version-select").input_value() == "2"
    assert first.locator("select.set-key-select").input_value() == "2"  # still in A
    assert " ".join(page.locator(".set-tune h2").first.inner_text().split()) == "1. Glandyfi · A major"
    assert page.locator(".set-tune h2 a").first.get_attribute("href") == "alaw/glandyfi/?v=1&key=A"
    assert "?set=3V" not in page.url and "~h5A&n=Nos%20Iau" in page.url


@pytest.mark.parametrize("link", [
    "?set=3V~h5Azz&n=Nos%20Iau",                      # zz: a code no tune has
    "?page=set&s=6m42r~2.bne0o.zzzzz&name=Nos%20Iau",  # the first form of set links still works
])
def test_shared_set(browser, site, link):
    # A set's link, opened on someone else's phone: the same tunes, in the same keys, to save.
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site + link)
    page.wait_for_selector(".set-list li", state="attached")
    assert page.inner_text("main h1") == "Nos Iau"
    assert page.locator(".set-list li > a").all_text_contents() == ["Glandyfi", "Llancesau Trefaldwyn"]
    assert "1 tune in this set isn't on the site any more" in page.inner_text("main")  # an unknown code
    assert page.locator(".set-list li select.set-key-select").first.input_value() == "2"
    page.click("text=Save to my sets")
    page.wait_for_selector(".set-name")
    assert "&my=" in page.url
    assert page.evaluate("JSON.parse(localStorage.getItem('sets'))[0].c") == "3V~h5A"
    assert "?set=3V~h5A&n=Nos%20Iau" in page.url  # an older link is shown in the new form
    context.close()


def test_copy_set_as_a_list(browser, site):
    # "Copy as a list": the name, a bullet for each tune (version and key), and the link.
    context = browser.new_context(service_workers="block", permissions=["clipboard-read", "clipboard-write"])
    page = context.new_page()
    page.goto(site + "?set=3V~h5A&n=Nos%20Iau")
    page.wait_for_selector(".set-list li", state="attached")
    page.click(".set-actions .share")
    page.click("text=Copy as a list")
    assert page.evaluate("navigator.clipboard.readText()") == (
        "Nos Iau\n"
        "• Glandyfi (version 1): A major\n"  # numbered as their tabs are
        "• Llancesau Trefaldwyn (version 2): D major\n"
        "https://ysesiwn.cymru/?set=3V~h5A&n=Nos%20Iau")
    assert page.inner_text(".set-shared") == "List copied"
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_selector(".set-list li", state="attached")
    page.click(".set-actions .share")
    page.click("text=Copïo fel rhestr")
    assert "• Glandyfi (fersiwn 1): A fwyaf" in page.evaluate("navigator.clipboard.readText()")
    context.close()


def test_set_codes_that_change(page):
    # A tune without a number when its link was made (".<short_id>") still opens once it
    # has one; sets kept in the browser in the first form are converted.
    page.goto_site()
    short_id = page.evaluate("state.bySlug.get('machynlleth').id")
    page.goto_site(f"?set=.{short_id}~a5A&n=Old")
    page.wait_for_selector(".set-list li", state="attached")
    assert page.locator(".set-list li > a").all_text_contents() == ["Machynlleth", "Llancesau Trefaldwyn"]
    assert page.locator(".set-list li select.set-key-select").first.input_value() == "-5"
    assert "?set=5Z~a5A&n=Old" in page.url
    page.evaluate("""localStorage.setItem('sets', JSON.stringify([{ id: 'old1', name: 'Old', s: '6m42r~2.bne0o' }]))""")
    page.goto_site("?page=sets")
    assert page.locator(".set-list-mine li a").all_inner_texts() == ["Old"]
    assert page.evaluate("JSON.parse(localStorage.getItem('sets'))[0]") == {"id": "old1", "name": "Old", "c": "3V~h5A"}


def test_big_set(page, site):
    # 100 tunes: a link of about 300 characters, a QR code that scans, and music drawn
    # only as it comes into view.
    import io
    import zxingcpp
    from PIL import Image
    page.goto_site()
    codes = page.evaluate("state.data.tunes.slice(0, 100).map((t, i) => t.code + (i % 3 ? '' : '~h')).join('')")
    page.goto_site(f"?set={codes}&n=Big")
    page.wait_for_selector(".set-list li", state="attached")
    assert page.locator(".set-list li").count() == 100
    page.wait_for_selector(".set-paper svg")  # the music comes first, under the buttons
    assert 0 < page.locator(".set-paper svg").count() < 30
    page.evaluate("window.scrollTo(0, 0)")
    page.click(".set-actions .share")
    page.click(".set-actions button:text-is('QR code')")
    page.wait_for_selector("dialog svg.qr")
    link = f"https://ysesiwn.cymru/?set={codes}&n=Big"
    assert len(link) < 320
    image = Image.open(io.BytesIO(page.locator("dialog svg.qr").screenshot()))
    assert [r.text for r in zxingcpp.read_barcodes(image)] == [link]


# ---- Visit counts --------------------------------------------------------------------------

def test_visit_counts(page):
    # Each page is counted (with a stand-in for GoatCounter), with only the safe parts of
    # its address: not the notes typed into the search, nor the tune a message is about.
    page.add_init_script("window.goatcounter = { count: (view) => (window.counted ||= []).push(view) }")
    page.goto_site("?page=contact&about=glandyfi-version-2")
    page.wait_for_selector(".email-form")
    page.click(".lang-switch [data-lang=cy]")
    counted = page.evaluate("window.counted")
    assert counted == [{"path": "/cysylltu/", "title": "Contact · Y Sesiwn"},
                       {"path": "language-cy", "title": "Switched to Welsh", "event": True},
                       {"path": "/cy/cysylltu/", "title": "Cysylltu · Y Sesiwn"}]
    page.goto_site("?page=notes&q=D%20G%20B%20D%20C%20B%20G%20A")
    assert page.evaluate("window.counted") == [{"path": "/cy/nodau/", "title": "Canfod alaw o'i nodau · Y Sesiwn"}]


def test_search_misses_counted(page):
    # A name search that finds nothing is counted (its words, once, after a pause); one
    # that finds tunes isn't.
    page.add_init_script("window.goatcounter = { count: (view) => (window.counted ||= []).push(view) }")
    page.goto_site("?page=browse")
    page.fill("#search-input", "glandy")
    page.fill("#search-input", "Zzyxq Wobble")
    page.wait_for_timeout(2000)
    page.fill("#search-input", "Zzyxq Wobble ")  # the same words again: not counted twice
    page.wait_for_timeout(2000)
    events = [v for v in page.evaluate("window.counted") if v.get("event")]
    assert events == [{"path": "search-miss/zzyxq-wobble", "title": "No tune found: zzyxq wobble", "event": True}]


def test_search_opens_pasted_link(page):
    # A set link pasted into the search box opens the set, and isn't counted as a tune
    # nobody could find.
    page.add_init_script("window.goatcounter = { count: (view) => (window.counted ||= []).push(view) }")
    page.goto_site("?page=browse")
    code = page.evaluate("state.groups.get('glandyfi').versions[0].code")
    page.fill("#search-input", f"https://ysesiwn.cymru/?set={code}{code}~h")
    assert page.locator("#suggestions li").all_inner_texts() == ["Open this set"]
    page.wait_for_timeout(2000)
    page.press("#search-input", "Enter")
    page.wait_for_selector(".set-count")
    assert f"?set={code}{code}~h" in page.url
    assert not [v for v in page.evaluate("window.counted") if v.get("event")]


def test_visit_counts_in_order(page):
    page.add_init_script("window.goatcounter = { count: (view) => (window.counted ||= []).push(view.path) }")
    page.goto_site()
    page.wait_for_selector(".features")
    page.click(".sidebar-links a[href='pori/']")
    page.click(".pills button[data-type='Jig']")  # a filter isn't a new page
    page.click(".tune-list a >> nth=0")
    page.wait_for_selector(".score .abcjs-staff")
    slug = page.evaluate("addressTune()")
    assert page.evaluate("window.counted") == ["/", "/pori/", f"/alaw/{slug}/"]


def test_no_counting_away_from_the_live_site(page):
    # Only ysesiwn.cymru loads the counter: the tests (and anyone's own copy) send nothing.
    requests = []
    page.on("request", lambda r: requests.append(r.url))
    page.goto_site("?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator("script[src*='goatcounter'], script[src*='zgo.at']").count() == 0
    assert not [u for u in requests if "goatcounter" in u or "zgo.at" in u]
    assert page.context.cookies() == []


def test_browse_by_key(page):
    page.goto_site("?page=browse")
    page.click(".pills.keys button[data-key='D major']")
    in_d = page.locator(".tune-list li").count()
    assert in_d > 50 and "in D major" in page.locator("p.caption", has_text="in D major").inner_text()
    page.click(".pills button[data-type='Jig']")  # jigs in D major
    jigs_in_d = page.locator(".tune-list li").count()
    assert 0 < jigs_in_d < in_d
    assert page.locator("p.caption", has_text="jigs in D major").inner_text().startswith(str(jigs_in_d))
    # Key counts follow the type, and keys with no jigs are greyed out.
    assert page.locator(".pills.keys button[data-key='D major'] span").inner_text() == str(jigs_in_d)
    assert page.locator(".pills.keys button:disabled").count() > 0
    # The choice is kept in the address, so "the jigs in D" can be shared.
    assert "type=Jig" in page.url and "key=D+major" in page.url
    page.goto_site("?page=browse&type=Jig&key=D%20major")
    assert page.locator(".tune-list li").count() == jigs_in_d
    page.click(".pills.keys button[data-key='D major']")  # clicking again clears the key
    assert page.locator(".tune-list li").count() > jigs_in_d
    assert "key=" not in page.url


# ---- Accessibility -------------------------------------------------------------------

def test_skip_link_and_tabbing_past_search(page):
    # The first Tab stop skips past the search and the menu to the page itself; and Tab
    # out of the search box goes on to the next control, not lost onto the page.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.keyboard.press("Tab")
    assert page.evaluate("document.activeElement.className") == "skip-link"
    page.keyboard.press("Enter")
    assert page.evaluate("document.activeElement.id") == "main"
    assert page.url.endswith("/alaw/glandyfi/")  # not the home page (<base href> would send #main there)
    page.focus("#search-input")
    page.wait_for_selector("#suggestions:not([hidden])")
    page.keyboard.press("Tab")
    # (the language switch is radio buttons: its one tab stop is the language chosen)
    assert page.evaluate("document.activeElement.textContent") == "English"


def test_score_and_player_names(page):
    # A screen reader hears the score's key (as transposed) and time, and the player's own
    # names for its buttons, with the repeat button saying whether it's on.
    page.goto_site("?tune=glandyfi")
    page.open_tools()
    page.wait_for_selector(".score .abcjs-staff")
    label = lambda: page.get_attribute(".score svg[role=img]", "aria-label")
    assert label() == 'Sheet Music for "Glandyfi": G major, 6/8 time'
    page.click("#key-select [data-shift='2']")
    page.wait_for_function("document.querySelector('.score svg[role=img]').getAttribute('aria-label').includes('A major')")
    # Repeating is the Repeat menu's (the player's own repeat button is left out).
    assert page.locator(".abcjs-midi-loop").count() == 0
    assert page.inner_text("label[for=loop-select]") == "Repeat"
    assert not page.evaluate("state.synth.isLooping")
    page.select_option("#loop-select", "-1")
    page.wait_for_function("state.synth.isLooping")
    assert page.get_attribute(".abcjs-midi-start", "aria-label") == "Play (space bar)"  # "Pause (space bar)" while playing
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_function("document.querySelector('label[for=loop-select]').textContent === 'Ailadrodd'")
    assert label().startswith('Sgôr "Glandyfi": A fwyaf')


@pytest.mark.parametrize("scheme", ["light", "dark"])
@pytest.mark.parametrize("width", [1300, 390])
def test_accessibility(browser, site, scheme, width):
    # The axe checker (the standard automated accessibility test): labels, contrast,
    # keyboard access, ARIA, headings, … on the main pages.
    from axe_playwright_python.sync_playwright import Axe
    axe = Axe()
    context = browser.new_context(service_workers="block", color_scheme=scheme, viewport={"width": width, "height": 900})
    page = context.new_page()
    problems = []
    for path in ["", "?page=browse", "?tune=glandyfi", "?tune=nyth-y-gog", "?page=map", "sesiynau/", "sesiynau/chapter-cardiff-tuesday/", "?page=offline", "?page=about", "?page=add",
                 "?page=embed", "embed/glandyfi/?tab=whistle-D", "?page=contact", "?page=set&s=bne0o.6m42r~2&name=Nos%20Iau", "my:?set=3V~h5A&n=Nos%20Iau&my=aaaaaa", "?page=notes&q=D%20G%20B%20D%20C%20B%20G%20A", "cy:", "cy:?tune=glandyfi"]:
        if path.startswith("cy:"):  # in Welsh: the home page, and a page with the not-in-Welsh-yet note
            page.evaluate("localStorage.setItem('lang', 'cy')")
        if path.startswith("my:"):  # your own set: its name is a field to edit, in the heading
            page.evaluate("localStorage.setItem('sets', JSON.stringify([{ id: 'aaaaaa', name: 'Nos Iau', c: '3V~h5A', updated: 1 }]))")
        page.goto(site + path.removeprefix("cy:").removeprefix("my:"))
        # No fade-in: text caught half-faded would count as low contrast.
        page.add_style_tag(content="*, *::before, *::after { animation: none !important; transition: none !important; }")
        page.wait_for_function("typeof state !== 'undefined' && state.data && !document.querySelector('#main .loading')")
        for v in axe.run(page).response["violations"]:
            problems.append(f"{path or 'home'}: {v['id']} ({v['help']}) at {[n['target'] for n in v['nodes'][:3]]}")
    context.close()
    assert not problems, "\n".join(problems)



def test_melody_and_search_names_as_built(page):
    # tunes.json leaves out each tune's melody and search names: the app works them out
    # from the ABC and titles, and should get what build_site.py would.
    import build_site as b
    page.goto_site()
    page.wait_for_function("state.complete")
    got = page.evaluate("""() => state.data.tunes.map((t) => [t.slug,
      melodyOf(t).map((p) => String.fromCharCode(p + 160)).join(""), t.search])""")
    wrong = []
    for slug, melody, search in got:
        abc = (b.ROOT / "tunes" / slug / "tune.abc").read_text(encoding="utf-8")
        titles = b.parse_headers(abc).get("T") or [slug]
        if melody != b.melody_string(abc) or search != [b.normalize(t) for t in titles]:
            wrong.append(slug)
    assert len(got) == len(list(b.ROOT.glob("tunes/*/tune.abc"))) and not wrong, wrong


@pytest.mark.parametrize("scheme", ["light", "dark"])
def test_chosen_key_stands_out(browser, site, scheme):
    # A chosen key is filled (not just a faint tint) and ticked, in light and dark mode.
    context = browser.new_context(color_scheme=scheme, service_workers="block")
    page = context.new_page()
    page.goto(site + "?page=browse&key=D%20major")
    page.wait_for_selector(".tune-list li", state="attached")
    look = """(b) => { const s = getComputedStyle(b); return [s.backgroundColor, s.color, getComputedStyle(b, '::before').content]; }"""
    chosen = page.eval_on_selector(".pills.keys [aria-pressed=true]", look)
    other = page.eval_on_selector(".pills.keys [aria-pressed=false]", look)
    assert chosen[0] != other[0] and chosen[1] != other[1]  # its own fill and text colour
    assert chosen[2] != "none" and other[2] == "none"  # the drawn tick
    context.close()


def test_browse_type_counts_follow_the_key(page):
    # Type counts follow the chosen key, as the key counts follow the type; a type with no
    # tunes in it is greyed out.
    page.goto_site("?page=browse")
    page.click(".pills.keys button[data-key='D major']")
    groups = page.evaluate("state.groupList.filter((g) => g.versions[0].key && `${g.versions[0].key.root} ${g.versions[0].key.modeName}` === 'D major').map((g) => g.type)")
    assert page.locator(".pills [data-type='Jig']").inner_text().endswith(f"· {groups.count('Jig')}")
    for t in page.evaluate("state.data.types.map((t) => t.name)"):
        assert page.locator(f".pills [data-type='{t}']").is_disabled() == (groups.count(t) == 0)


def test_browse_one_tune_in_english(page):
    # One tune of a type is named in English, as several are: "1 polka", as "2 polkas".
    page.goto_site("?page=browse")
    key = page.evaluate("""() => { const n = {};
      for (const g of state.groupList) if (g.type === 'Polca' && g.versions[0].key) { const k = `${g.versions[0].key.root} ${g.versions[0].key.modeName}`; n[k] = (n[k] ?? 0) + 1; }
      return Object.keys(n).find((k) => n[k] === 1); }""")
    page.goto_site(f"?page=browse&type=Polca&key={key.replace(' ', '%20')}")
    assert page.inner_text(".browse-count") == f"1 polka in {key}"


def test_browse_several_types_and_keys(page, site):
    # Types add up (jigs and polkas), keys add up (D or G), and the two narrow each other
    # down; clicking a chosen one again takes just that one off.
    page.goto_site("?page=browse")
    page.wait_for_selector(".tune-list li", state="attached")
    groups = page.evaluate("state.groupList.map((g) => [g.type, g.versions[0].key ? `${g.versions[0].key.root} ${g.versions[0].key.modeName}` : null])")
    count = lambda types=(), keys=(): sum((not types or t in types) and (not keys or k in keys) for t, k in groups)
    shown = lambda: page.locator(".tune-list li").count()
    page.click(".pills [data-type='Jig']")
    page.click(".pills [data-type='Polca']")
    assert shown() == count({"Jig", "Polca"})
    assert page.locator("p.caption", has_text="jigs and polkas").count() == 1
    page.click(".pills.keys [data-key='D major']")
    page.click(".pills.keys [data-key='G major']")
    assert shown() == count({"Jig", "Polca"}, {"D major", "G major"})
    assert page.locator("p.caption", has_text="jigs and polkas in G major or D major").count() == 1
    assert page.url == site + "pori/?type=Jig&type=Polca&key=G+major&key=D+major"
    page.click(".pills [data-type='Jig']")  # takes off just the jigs
    assert page.get_attribute(".pills [data-type='Polca']", "aria-pressed") == "true"
    assert shown() == count({"Polca"}, {"D major", "G major"})
    page.reload()  # the choice is in the address
    page.wait_for_selector(".tune-list li", state="attached")
    assert shown() == count({"Polca"}, {"D major", "G major"})


def test_type_page(page, site):
    # A type's own page (math/<type>/) opens the browse page with that type chosen, at
    # its own address; choosing another (as well) moves to the browse page's.
    page.goto_site("math/pibddawns/")
    page.wait_for_selector(".tune-list li", state="attached")
    assert page.get_attribute(".pills [data-type='Pibddawns']", "aria-pressed") == "true"
    assert page.url == site + "math/pibddawns/"
    page.click(".pills [data-type='Jig']")
    assert page.url == site + "pori/?type=Jig&type=Pibddawns"
    page.click(".tune-list a >> nth=0")
    page.wait_for_selector(".score .abcjs-staff")


def test_home_page_before_abcjs(browser, site):
    # The home page doesn't wait for abcjs (the sheet music), which follows it.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.route("**/abcjs-basic-min.js", lambda route: None)  # never answers
    page.goto(site)
    page.wait_for_selector(".features")
    assert page.evaluate("typeof ABCJS") == "undefined"
    context.close()


def test_music_size(page):
    # + makes the music bigger (laid out in shorter lines), − smaller; kept on this device.
    page.goto_site("alaw/a-honeyed-lip/")
    page.wait_for_selector(".score .abcjs-staff")
    staves = "document.querySelectorAll('.score .abcjs-staff').length"
    assert page.evaluate(staves) == 3
    page.click("[aria-label='Bigger music']")
    page.click("[aria-label='Bigger music']")
    assert page.evaluate(staves) > 3
    page.reload()
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate(staves) > 3
    for _ in range(4):
        if page.is_enabled("[aria-label='Smaller music']"):
            page.click("[aria-label='Smaller music']")
    assert page.is_disabled("[aria-label='Smaller music']")
    assert page.evaluate("JSON.parse(document.querySelector('.score [data-layout]').dataset.layout).staffwidth") > 740  # longer lines


def test_space_bar_plays(page):
    # Space plays or pauses, unless a control has the focus (then it's the control's).
    page.goto_site("?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-midi-start")
    page.evaluate("window.presses = 0; document.querySelector('.score .abcjs-midi-start').addEventListener('click', () => presses++)")
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press(" ")
    assert page.evaluate("presses") == 1
    page.focus("#key-select [aria-checked=true]")
    page.keyboard.press(" ")
    assert page.evaluate("presses") == 1


def test_space_bar_plays_after_following_a_link(page):
    # Opened from a link in the site, the tune's heading has the focus (for screen
    # readers): Space still plays, as it does on a page loaded afresh.
    page.goto_site("?page=browse&all=1")
    page.click(".tune-list a >> nth=0")
    page.wait_for_selector(".score .abcjs-midi-start")
    assert page.evaluate("document.activeElement.tagName") == "H1"
    page.evaluate("window.presses = 0; document.querySelector('.score .abcjs-midi-start').addEventListener('click', () => presses++)")
    page.keyboard.press(" ")
    assert page.evaluate("presses") == 1


def test_share_button(browser, site):
    # Where the device has a share sheet, Share's menu opens it with the tune's own address,
    # on a tune's page as on a set's.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.add_init_script("navigator.share = async (data) => { window.shared = data; }")
    page.goto(site + "?tune=glandyfi")
    page.click(".tune-actions .share")
    page.click(".tune-actions button:text-is('Send with an app…')")
    assert page.evaluate("window.shared") == {"title": "Glandyfi", "url": "https://ysesiwn.cymru/alaw/glandyfi/"}
    page.goto(site + "?set=3V~h5A&n=Nos%20Iau")
    page.click(".set-actions .share")
    page.click("#set-share-menu button:text-is('Send with an app…')")
    assert page.evaluate("window.shared.title") == "Nos Iau" and "?set=3V~h5A" in page.evaluate("window.shared.url")
    context.close()


def test_tablature_choices(page):
    page.goto_site("?tune=glandyfi")
    options = page.eval_on_selector_all("#tab-select option", "os => os.map((o) => o.value)")
    assert options == ["none", "whistle-D", "whistle-C", "whistle-G", "whistle-Bb", "recorder", "mandolin", "guitar"]


# ---- The notes page ---------------------------------------------------------------

def test_notes_page(page):
    # Typed notes are searched and kept in the address.
    page.goto_site("?page=notes")
    page.fill("#notes-search", "D G B D C B G A")
    assert "q=D%20G%20B%20D%20C%20B%20G%20A" in page.url
    assert page.locator(".notes-results li a").first.inner_text() == "Glandyfi"
    # The best matches show their opening bars, with a play button.
    page.wait_for_function("document.querySelectorAll('.notes-results .preview-score svg').length === 5")
    assert page.locator(".notes-results .preview-play").count() == 5


def test_notes_page_link(page):
    # A shared link opens with the notes filled in and the results shown.
    page.goto_site("?page=notes&q=G%20B%20D%20C%20B%20G%20A")
    assert page.input_value("#notes-search") == "G B D C B G A"
    assert page.locator(".notes-results li a").first.inner_text() == "Glandyfi"
    # And it's in the sidebar on every page.
    page.goto_site("?tune=glandyfi")
    page.click(".sidebar-links >> text=Find a tune by its notes")
    assert page.locator("h1").inner_text() == "Find a tune by its notes"



def test_every_chord_chart(page):
    # Every tune with chords gets a chart with a chord in every row, in its own key and
    # transposed (chord names like "Gmaj7/F#" or "B5" must survive both).
    page.goto_site()
    problems = page.evaluate("""() => {
      const problems = [];
      for (const tune of state.data.tunes.filter((t) => t.chords != null)) {
        for (const shift of [0, 2]) {
          let abc = stripFields(tune.abc, "SZBNAH");
          if (shift) abc = ABCJS.strTranspose(abc, ABCJS.renderAbc("*", abc), shift);
          const rows = [...chordChart(ABCJS.renderAbc("*", abc)[0]).children];
          if (!rows.length || rows.some((r) => !r.textContent.trim())) problems.push(`${tune.slug} (+${shift})`);
        }
      }
      return problems;
    }""")
    assert problems == []


def test_preview_can_be_stopped(page):
    # A result's play button becomes a stop button while its opening plays (issue #6).
    page.goto_site("?page=notes&q=D%20G%20B%20D%20C%20B%20G%20A")
    button = page.locator(".notes-results .preview-play").first
    page.wait_for_selector(".notes-results .preview .abcjs-staff")
    page.evaluate("""() => { window.__started = 0; const P = ABCJS.synth.CreateSynth;
      ABCJS.synth.CreateSynth = function () { const s = new P(); const start = s.start;
        s.start = function (...a) { window.__started++; return start.apply(this, a); }; return s; }; }""")
    button.click()
    playing = lambda b: b.get_attribute("data-playing") == "true"
    assert playing(button) and button.get_attribute("aria-label").startswith("Stop")
    # It really plays: abcjs stops the synth itself while getting it ready, which must
    # not count as pressing stop.
    page.wait_for_function("window.__started === 1")
    page.wait_for_timeout(500)
    assert playing(button)
    button.click()
    assert not playing(button) and button.get_attribute("aria-label").startswith("Play")
    # Starting another preview stops the first.
    button.click()
    page.locator(".notes-results .preview-play").nth(1).click()
    assert not playing(button)
    assert playing(page.locator(".notes-results .preview-play").nth(1))


def test_browse_groups_are_labelled(page):
    # The type and key buttons are two separate groups, each with a label (issue #7).
    page.goto_site("?page=browse")
    assert page.locator(".pills-label").all_text_contents() == ["Type", "Key"]
    types = page.locator(".pills").first.bounding_box()
    keys = page.locator(".pills.keys").bounding_box()
    assert keys["y"] - (types["y"] + types["height"]) > 30


ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36"
PHONE = {"user_agent": ANDROID, "is_mobile": True, "has_touch": True, "viewport": {"width": 390, "height": 844}}


def test_phone_controls_fold_into_one_line(browser, site):
    # On a phone the key, tempo and size are one line ("G, 112 bpm, size 100% · Change"), with
    # full screen beside it, so the music starts high on the first screen; it opens to change them.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-inline-audio")
    summary = page.locator(".controls-summary")
    # The keys are never folded away: two rows of six, each a full 44px, over the one line
    keys = page.locator("#key-select [role=radio]")
    assert page.locator("#key-select").is_visible() and keys.count() == 12
    assert {round(keys.nth(i).bounding_box()["y"]) for i in range(12)} == {
        round(keys.nth(0).bounding_box()["y"]), round(keys.nth(6).bounding_box()["y"])}
    assert all(keys.nth(i).bounding_box()["height"] >= 44 for i in range(12))
    assert summary.inner_text().startswith("112 bpm")
    assert not page.locator("#tempo").is_visible() and not page.locator(".music-size").is_visible()
    assert abs(summary.bounding_box()["y"] - page.locator(".practice-toggle").bounding_box()["y"]) < 5  # one line
    # Under the keys, the one line, and the folded practice tools; the type and "Say it" line
    # under the name may wrap to two, depending on the font (it does with Arial's widths, and on CI).
    assert page.locator(".score").bounding_box()["y"] < 640
    # One tap changes the key: it says the written one beside it
    page.click("#key-select [data-shift='2']")
    assert page.inner_text(".key-now") == "Key: A major" and page.inner_text(".usual-key") == "Original: G major"
    page.click("#key-select [data-shift='0']")  # back to the written key
    assert page.inner_text(".key-now") == "Key: G major" and page.inner_text(".usual-key") == ""
    summary.click()
    assert summary.get_attribute("aria-expanded") == "true"
    assert page.locator(".music-size .label").is_visible()  # "Size", so − and + aren't taken for something else
    # The size is said in it too, so it's plain that Size is in there, not only the tempo
    page.click(".music-size button[aria-label='Bigger music']")
    assert page.inner_text(".controls-summary .now") == "112 bpm, size 125%"
    context.close()


def test_player_stays_in_reach(browser, site):
    # While the page follows the music, the player stays on screen (pinned under the top bar
    # on a phone), and says whether it's playing; its position bar is a slider for the keyboard.
    for args in [PHONE, {"viewport": {"width": 1280, "height": 800}}]:
        context = browser.new_context(service_workers="block", **args)
        page = context.new_page()
        page.goto(site + "?tune=glandyfi")
        page.wait_for_selector(".score .abcjs-inline-audio")
        start = page.locator(".abcjs-midi-start")
        assert start.get_attribute("aria-label") == "Play (space bar)"
        start.click()
        page.wait_for_function("document.querySelector('.abcjs-note_playing')")
        assert start.get_attribute("aria-label") == "Pause (space bar)"
        page.evaluate("window.scrollTo(0, 600)")
        box = start.bounding_box()
        assert 0 <= box["y"] and box["y"] + box["height"] <= args["viewport"]["height"]
        seek = page.locator(".score .seek")  # a real slider over abcjs's position bar (a button)
        assert seek.get_attribute("type") == "range" and seek.get_attribute("aria-label") == "Position in the tune"
        start.click()  # pause
        seek.focus()
        page.keyboard.press("End")
        assert int(seek.input_value()) == 100 and page.evaluate("state.synth.percent") > .9
        assert seek.get_attribute("aria-valuetext").endswith("%)")
        context.close()


@pytest.mark.parametrize("phone", [True, False])
def test_score_leaves_out_the_name(browser, site, phone):
    # The heading names the tune: the score doesn't repeat it, except printed.
    context = browser.new_context(service_workers="block", **(PHONE if phone else {}))
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".score .abcjs-title").count() == 0
    page.evaluate("dispatchEvent(new Event('beforeprint'))")
    assert page.locator(".score .abcjs-title").text_content() == "Glandyfi"
    page.evaluate("dispatchEvent(new Event('afterprint'))")
    assert page.locator(".score .abcjs-title").count() == 0
    context.close()


def test_copy_link(page):
    # Copy link, in Share's menu: the tune's link, said on the line under the buttons.
    page.goto_site("?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-inline-audio")
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    # Copied (asynchronously: wait for it), or, where the clipboard is refused, offered to copy by hand.
    offered = []
    page.on("dialog", lambda d: (offered.append(d.default_value), d.dismiss()))
    page.click(".tune-actions .share")
    page.click(".tune-actions button:text-is('Copy link')")
    for _ in range(50):
        if offered or page.inner_text(".share-status") == "Link copied":
            break
        page.wait_for_timeout(100)
    link = offered[0] if offered else page.evaluate("navigator.clipboard.readText()")
    assert offered or page.inner_text(".share-status") == "Link copied"
    assert link.startswith("https://ysesiwn.cymru/alaw/glandyfi/")


@pytest.mark.parametrize("device", ["phone", "computer"])
def test_no_piano_notes_until_play(browser, site, device):
    # Reading the music (not in the installed app) downloads no piano notes, on any page,
    # until Play is pressed: the music is often read, not played. Then that tune's notes
    # come, and the rest of the piano's in the background.
    context = browser.new_context(**(PHONE if device == "phone" else {}))
    fetched = []
    context.on("request", lambda r: fetched.append(r.url) if "/soundfont/" in r.url else None)
    page = context.new_page()
    for path in ["", "?page=notes", "alaw/glandyfi/", "?set=5A3V~h&n=Nos%20Iau"]:
        page.goto(site + path)
        page.wait_for_timeout(1500)
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_function("state.offlineReady && state.sounds", timeout=30000)
    if device == "phone":
        page.click(".controls-summary")  # changing the key or tempo doesn't play either
    page.click("#key-select [data-shift='2']")
    page.wait_for_timeout(1000)
    assert fetched == []
    page.click(".score .abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing')", timeout=30000)
    assert fetched
    context.close()


def test_player_shows_the_piano_notes_downloading(browser, site):
    # On a slow signal, Play waits for the piano notes: the bar's groove fills as they
    # come, and goes once they're in and the tune plays.
    context = browser.new_context(service_workers="block", **PHONE)
    held = []
    context.route("**/soundfont/**", lambda route: held.append(route))  # let through one at a time, below
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-inline-audio")
    page.click(".score .abcjs-midi-start")
    page.wait_for_selector(".score .seek-track.fetching", timeout=10000)
    fetched = lambda: page.evaluate("getComputedStyle(document.querySelector('.seek-track')).getPropertyValue('--fetched')")
    assert fetched() == "0.0%"
    seen = []
    while held:
        held.pop(0).continue_()
        page.wait_for_timeout(100)
        seen.append(fetched())
    assert len(set(seen)) > 2 and seen[-2] != "0.0%"  # it filled bit by bit
    page.wait_for_function("document.querySelector('.abcjs-note_playing')", timeout=30000)
    assert page.locator(".score .seek-track.fetching").count() == 0
    assert page.locator(".score .seek[aria-busy]").count() == 0
    context.close()


def test_tune_samples_asked_for_once(page, site):
    # Brave adds its anti-fingerprinting noise to a buffer's samples on every
    # getChannelData: asked again for each note, a long tune took seconds to start.
    # Each buffer's channel is asked for once, and the tune still plays.
    page.add_init_script("""window.asked = new Map(); const get = AudioBuffer.prototype.getChannelData;
      AudioBuffer.prototype.getChannelData = function (channel) {
        if (!asked.has(this)) asked.set(this, [0, 0]);
        asked.get(this)[channel]++;
        return get.call(this, channel);
      };""")
    page.goto_site("alaw/gorsaf-y-gof/")
    page.click(".score .abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing')", timeout=30000)
    assert page.evaluate("Math.max(...[...asked.values()].flat())") == 1


def test_sound_note_under_the_player(browser, site):
    # On a phone, once a tune is played, every piano note is saved by itself. Before that,
    # with no signal, a note says Play needs one the first time; with some notes saved, it
    # says which will still sound. Play is never disabled for it.
    context = browser.new_context(**PHONE)
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_function("state.offlineReady && state.sounds", timeout=30000)
    note = page.locator(".sound-note")
    assert note.is_hidden() and page.locator(".score .save-sounds").count() == 0
    context.set_offline(True)
    page.evaluate("dispatchEvent(new Event('offline'))")
    page.wait_for_function("state.noSignal")
    assert "no piano sounds on this device yet" in note.inner_text()
    assert page.locator(".abcjs-midi-start").is_enabled()
    assert note.bounding_box()["y"] < page.locator(".score .abcjs-staff").first.bounding_box()["y"]  # above the music
    page.evaluate("state.sounds = { saved: 5, total: 90 }; refreshOfflineCards()")  # a few notes played before
    assert "notes you've played before will sound" in note.inner_text()
    context.set_offline(False)
    page.evaluate("dispatchEvent(new Event('online'))")
    page.evaluate("soundPlayed()")
    page.wait_for_function("state.sounds.saved === state.sounds.total", timeout=30000)
    assert note.is_hidden()
    context.close()


def test_sound_note_asks_the_network(browser, site):
    # An app's own browser, opened from a link, can say it's offline with a signal
    # (navigator.onLine false). The network is asked: it answers, so no note, Play plays.
    context = browser.new_context(**PHONE)
    context.add_init_script("Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false })")
    page = context.new_page()
    page.goto(site + "?tune=glandyfi")
    page.wait_for_function("state.offlineReady && state.sounds", timeout=30000)
    note = page.locator(".sound-note")
    page.evaluate("state.sounds = { saved: 0, total: 90 }; state.noSignal = true; refreshOfflineCards()")
    assert "no piano sounds on this device yet" in note.inner_text()  # as it was, said on onLine alone
    page.evaluate("dispatchEvent(new Event('offline'))")
    page.wait_for_function("!state.noSignal", timeout=10000)
    assert note.is_hidden()
    assert page.locator(".abcjs-midi-start").is_enabled()
    context.close()


def test_print_list_and_chart_words(page):
    # Print / save is a plain list of buttons (no menu roles promised): Esc closes it and
    # puts focus back on its button. The chord chart is read bar by bar, in words.
    page.goto_site("alaw/glandyfi/?v=1")  # Alawon Cymru's score
    page.wait_for_selector(".score .abcjs-staff")
    toggle = page.locator("[aria-controls^=print-menu]")
    assert toggle.get_attribute("aria-haspopup") is None and page.locator("[role=menu], [role=menuitem]").count() == 0
    toggle.click()
    assert page.locator("[id^=print-menu]").is_visible() and toggle.get_attribute("aria-expanded") == "true"
    page.locator("[id^=print-menu] button").first.focus()
    page.keyboard.press("Escape")
    assert page.locator("[id^=print-menu]").is_hidden()
    assert page.evaluate("document.activeElement === document.querySelector('[aria-controls^=print-menu]')")
    words = page.text_content(".chart-box .visually-hidden")
    assert words.startswith("Bar 1: repeat from here, G.") and "; repeat." in words
    assert page.get_attribute(".chart-box .chart", "aria-hidden") == "true"


def test_key_says_it_changes(browser, site):
    # Walts Dinefwr goes from G to D and back: the key, over the phone's one line, says so.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/walts-dinefwr/")
    page.wait_for_selector(".score .abcjs-inline-audio")
    assert page.inner_text(".key-now") == "Key: G major → D major"
    page.click("#key-select [data-shift='2']")
    assert page.inner_text(".key-now") == "Key: A major → E major"
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-inline-audio")
    assert "→" not in page.inner_text(".key-now")
    context.close()


def test_chord_settings_where_they_are_kept(page):
    # The paper is the player and the music. The chords heard are kept for the tune, so they
    # are with its key and tempo, under How it plays; shown on the sheet music or not, kept
    # for every tune, is a tick under the example chords.
    page.goto_site("?tune=glandyfi")
    page.wait_for_selector(".score .abcjs-inline-audio")
    assert page.locator(".score select, .score .chords-on-score").count() == 0
    assert page.locator(".controls .how-it-plays #chord-playback option").count() == 3
    groups = page.locator(".practice-tools .practice-group")
    assert [g.get_attribute("aria-label") for g in groups.all()] == ["Repeat and speed up", "Keep time"]
    assert groups.locator("text=Show chords on sheet music").count() == 0
    assert page.locator(".card.chords .chords-on-score input[type=checkbox]").count() == 1
    # Ticked down there, the page goes up to the music it changes (a short window, so it's out of sight).
    page.set_viewport_size({"width": 1300, "height": 500})
    page.click(".card.chords .chords-on-score")
    page.wait_for_function("Math.abs(document.querySelector('.score').getBoundingClientRect().top - 12) < 4")
    page.set_viewport_size({"width": 1300, "height": 1000})
    page.goto_site("?tune=cawl-cennin")  # a jig without chords: nothing for How it plays
    page.wait_for_selector(".score .abcjs-inline-audio")
    assert page.locator(".how-it-plays, #chord-playback, .chords-on-score").count() == 0
    assert [g.get_attribute("aria-label") for g in page.locator(".practice-group").all()] == ["Repeat and speed up", "Keep time"]


def test_damaged_storage_and_backing_up_sets(browser, site):
    # What's kept in the browser may be anything (edited by hand, an old bug): pages still
    # work, with whatever sets are usable. My sets offers every set's link to keep.
    context = browser.new_context(service_workers="block", permissions=["clipboard-read", "clipboard-write"])
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(site)
    page.evaluate("""() => {
      localStorage.setItem('sets', JSON.stringify([1, null, {id: 5}, {id: 'ok', c: '5A', name: 7}, {id: 'old', s: ''}]));
      localStorage.setItem('recent', '"not a list"'); }""")
    page.goto(site + "?page=sets")
    page.wait_for_selector(".set-list-mine li")
    assert page.locator(".set-list-mine li").count() == 2
    assert "My set\n· 1 tune" in page.inner_text(".set-list-mine")
    page.click(".copy-all-sets")
    copied = page.evaluate("navigator.clipboard.readText()")
    assert "My set\nhttps://ysesiwn.cymru/?set=5A&n=My%20set" in copied
    assert page.inner_text(".copy-all-sets") == "Links copied"
    page.evaluate("localStorage.setItem('sets', '{\"not\": \"a list\"}')")
    page.goto(site + "?page=sets")
    page.wait_for_selector("text=No sets yet")
    assert page.locator(".copy-all-sets").count() == 0  # nothing to back up
    page.goto(site)
    page.wait_for_selector("#hero-search")
    context.close()
    assert not errors, errors


def test_tune_not_found(page, site):
    # A tune's old address (renamed, merged, mistyped) says so and offers the nearest names.
    page.goto_site("?tune=tros-y-garreg-hen")
    page.wait_for_selector(".not-found")
    assert page.inner_text("h1") == "Tune not found"
    assert "Tros y Garreg" in page.inner_text(".not-found")
    page.click(".not-found a >> text=Tros y Garreg")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.url.endswith("/alaw/tros-y-garreg/")
    # Before the app is installed, GitHub Pages answers the address with 404.html, which
    # opens the app on that tune.
    import build_site
    not_found = (build_site.OUT / "404.html").read_text(encoding="utf-8")
    page.route("**/alaw/no-such-tune/", lambda route: route.fulfill(status=404, body=not_found, content_type="text/html"))
    page.goto(site + "alaw/no-such-tune/")
    page.wait_for_selector(".not-found, main h1:text('Tune not found')")
    assert page.url == site + "?tune=no-such-tune"
    assert "no-such-tune" in page.inner_text("main")


def test_moved_tune(page, site):
    # A tune renamed (moved.json): its old address, its old code in set links and the key
    # kept for it on this device all find it under its new name. tunes.json is given a
    # move here, from a made-up old name to Glandyfi.
    import json

    def with_move(route):
        index = json.loads(route.fetch().text())
        index["moved"] = [{"from": "hen-glandyfi", "to": "glandyfi", "code": "zz", "id": "zzzzz"}]
        route.fulfill(json=index)

    page.route("**/tunes.json", with_move)
    page.goto(site)
    page.evaluate("localStorage.setItem('keys', JSON.stringify({ 'hen-glandyfi': 2 }))")
    page.goto_site("?tune=hen-glandyfi")
    page.wait_for_selector(".score .abcjs-staff")
    # Glandyfi is in G: 2 up, as kept for its old name; and the version it moved to (its
    # folder "glandyfi" is version 1, Alawon Cymru's, not the one the tune opens on).
    assert page.url.endswith("/alaw/glandyfi/?v=1&key=A")
    assert page.inner_text("h1") == "Glandyfi" and page.get_attribute("#key-select", "data-value") == "2"
    page.goto_site("?set=zz~h")
    page.wait_for_selector(".set-list li", state="attached")
    assert page.text_content(".set-list li a") == "Glandyfi" and page.input_value(".set-list select.set-key-select") == "2"


def test_tune_page_without_tunes_json(page, site):
    # A tune's page comes with its own data: if tunes.json can't be had (a bad connection),
    # the tune stays on the page, and the sidebar works from the start.
    page.route("**/tunes.json", lambda route: route.abort())
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.wait_for_timeout(500)  # tunes.json has failed by now
    assert page.inner_text("main h1") == "Glandyfi"
    page.click(".lang-switch [data-lang=cy]")
    page.wait_for_selector("main h2:text('Manylion')")
    assert page.inner_text("main h1") == "Glandyfi"


def test_tune_page_without_audio(browser, site):
    # A browser without Web Audio shows the music and says it can't play it (no error).
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("delete window.AudioContext; delete window.webkitAudioContext;")
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert "Audio is not supported" in page.inner_text(".score .audio")
    assert page.locator("#loop-select option").count() > 1
    assert not errors, errors
    context.close()


def test_guides_run_nothing(page, site):
    # The guides are Markdown anyone can suggest changes to: HTML in them that could run
    # is taken out. A guide that can't be fetched says so.
    def with_html(route):
        text = route.fetch().text().replace(
            "# How to submit corrections\n",
            "# How to submit corrections\n\n<img src=x onerror=\"window.ran = 1\"> <script>window.ran = 2</script>\n"
            "<a href=\"javascript:window.ran = 3\">here</a> <iframe src=\"about:blank\"></iframe>\n\n", 1)
        route.fulfill(body=text, content_type="text/markdown")

    page.route("**/CONTRIBUTING.md", with_html)
    page.goto_site("?page=fix")
    page.wait_for_selector("article.guide img")
    page.click("article.guide a:text('here')")
    page.wait_for_timeout(300)
    assert page.evaluate("window.ran") is None
    assert page.locator("article.guide [onerror], article.guide script, article.guide iframe").count() == 0
    page.route("**/about.md", lambda route: route.abort())
    page.goto_site("?page=about")
    page.wait_for_selector("main p:has-text('load this page')")


def test_playback_carries_on_through_a_change(page):
    # Changing the tempo (or the key, or turning a phone) draws the music again: a tune
    # that was playing carries on, from about where it was.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".abcjs-midi-start")
    page.wait_for_function("state.synth.isStarted && state.synth.percent > 0.05", timeout=15000)
    before = page.evaluate("state.synth.percent")
    page.fill("#tempo", "150")
    page.dispatch_event("#tempo", "change")
    page.wait_for_function(f"state.synth.isStarted && state.synth.percent >= {before}", timeout=15000)
    page.click(".abcjs-midi-start")  # pause


def test_playback_carries_on_through_two_quick_changes(page):
    # A second change while the first's player is still getting ready (a slow phone, the
    # arrow keys on the tempo pressed twice): the tune still carries on.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".abcjs-midi-start")
    page.wait_for_function("state.synth.isStarted && state.synth.percent > 0.05", timeout=15000)
    before = page.evaluate("state.synth.percent")
    page.evaluate("""() => {  // the sound takes a second to get ready from now on
        const resume = AudioContext.prototype.resume;
        AudioContext.prototype.resume = function () {
            return new Promise((ok) => setTimeout(ok, 1000)).then(() => resume.call(this));
        };
    }""")
    for bpm in ["150", "160"]:
        page.fill("#tempo", bpm)
        page.dispatch_event("#tempo", "change")
    page.wait_for_function(f"state.synth.isStarted && state.synth.percent >= {before}", timeout=15000)
    page.click(".abcjs-midi-start")  # pause


def test_no_flash_of_the_static_page(browser, site):
    # The page as written for search engines isn't shown where the app runs: while the tunes
    # load there's nothing but (after a moment) "Loading tunes…". Without JavaScript it's
    # all there; and if the app never comes, it shows after 8 s.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    held = []  # tunes.json, kept back until the checks are done
    page.route("**/tunes.json", lambda route: held.append(route))
    page.goto(site, wait_until="commit")
    page.wait_for_selector("#main .loading")
    assert page.locator("#main .static").is_hidden()
    page.wait_for_selector("#main .loading", state="visible")
    while not held:
        page.wait_for_timeout(50)
    held[0].continue_()
    page.wait_for_selector("#hero-search")
    assert page.locator("#main .static").count() == 0
    context.close()
    context = browser.new_context(service_workers="block", java_script_enabled=False)
    page = context.new_page()
    page.goto(site + "math/jig/")
    assert page.locator("#main .static h1").is_visible() and page.locator("#main .static li a").count() > 50
    context.close()
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.clock.install()
    page.route("**/app.js", lambda route: route.abort())
    page.goto(site)
    assert page.locator("#main .static").is_hidden()
    page.clock.run_for(9000)
    page.wait_for_selector("#main .static .type-links", state="visible")
    context.close()
    # But once the app is drawing the page, it stays hidden however long the page's own data
    # takes: offline, or on a slow connection, the page as it came is the saved home page
    # (sw.js), whose jigs and slip jigs would show on the archive's address.
    home = urllib.request.urlopen(site).read().decode().replace('<base href="./">', '<base href="../">')
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.clock.install()
    held = []
    page.route("**/archif/", lambda route: route.fulfill(body=home, content_type="text/html"))
    page.route("**/archif.json", lambda route: held.append(route))
    page.goto(site + "archif/")
    while not held:
        page.wait_for_timeout(50)
    page.clock.run_for(9000)
    assert page.locator("#main .static").is_hidden()
    held[0].continue_()
    page.wait_for_selector("#main .setlists")
    assert page.locator("#main .static").count() == 0
    context.close()
    # The archive's own page as written is the page as the app draws it (near enough), so it
    # shows at once, not "Loading…"; and the app draws it without waiting for the tunes.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    held = []
    page.route("**/tunes.json", lambda route: held.append(route))
    page.route("**/app.js", lambda route: route.abort())  # as it is before the app has come
    page.goto(site + "archif/")
    assert page.locator("#main .static h2").first.is_visible() and page.locator("#main .loading").is_hidden()
    page.unroute("**/app.js")
    page.goto(site + "archif/", wait_until="commit")
    page.wait_for_selector("#main .setlists")
    assert page.locator("#main .static").count() == 0
    assert page.locator("#main .setlists [lang=cy]").count() > 0  # Welsh names marked, from archif.json
    assert not page.evaluate("state.complete")
    # A session's page too, map and all (its size from sessions.json).
    page.route("**/app.js", lambda route: route.abort())
    page.goto(site + "sesiynau/chapter-cardiff-tuesday/")
    assert page.locator("#main .static h1").is_visible() and page.locator("#main .loading").is_hidden()
    page.unroute("**/app.js")
    page.goto(site + "sesiynau/chapter-cardiff-tuesday/", wait_until="commit")
    page.wait_for_selector("#main .session-page .place svg")
    page.wait_for_selector("#main .setlists [lang=cy]")
    assert not page.evaluate("state.complete")
    for route in held:
        route.continue_()
    context.close()


def test_touch_targets(browser, site):
    # On a phone, every control is at least 24px each way (WCAG 2.5.8); links inside text don't count.
    context = browser.new_context(viewport={"width": 320, "height": 640}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    small = {}
    for path in ["", "alaw/tros-y-garreg/", "?set=3V~h5A&n=Nos%20Iau", "?page=sets", "?page=add", "?page=contact", "?page=browse", "sesiynau/", "sesiynau/chapter-cardiff-tuesday/"]:
        page.goto(site + path)
        page.wait_for_function("typeof state !== 'undefined' && state.data && document.querySelector('main').children.length")
        page.wait_for_timeout(300)
        found = page.evaluate("""() => [...document.querySelectorAll('button, a, select, input, summary')]
          .filter((e) => e.offsetParent && !e.closest('.visually-hidden'))
          .filter((e) => !(e.tagName === 'A' && e.closest('p, li, dd, td, .caption')))
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width < 24 || r.height < 24; })
          .map((e) => e.outerHTML.slice(0, 90))""")
        if found:
            small[path] = found
    context.close()
    assert not small, small


WAKE_LOCK = """
  window.wakeLog = [];
  Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
    const lock = new EventTarget();
    lock.release = async () => { wakeLog.push('release'); lock.dispatchEvent(new Event('release')); };
    wakeLog.push('request');
    return lock;
  } } });
"""


def test_screen_stays_on_with_music(page, site):
    # With a tune or a set showing, the phone's screen doesn't dim; elsewhere it may.
    page.add_init_script(WAKE_LOCK)
    page.goto_site("alaw/tros-y-garreg/")
    page.wait_for_function("wakeLog.length === 1")
    page.click("a[href='map/']")
    page.wait_for_function("wakeLog.join() === 'request,release'")
    page.goto_site("?set=3V~h5A&n=Nos%20Iau")
    page.wait_for_function("wakeLog.join() === 'request'")
    page.click(".set-edit > summary")
    page.click(".set-list a >> nth=0")  # from a set to one of its tunes: kept on
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("wakeLog.join()") == "request"


def test_screen_let_go_when_left_alone(page, site):
    # A phone left on the table with a tune showing goes dark after ten minutes without
    # a touch; the next touch keeps it on again.
    page.add_init_script(WAKE_LOCK)
    page.clock.install()
    page.goto_site("alaw/tros-y-garreg/")
    page.wait_for_function("wakeLog.length === 1")
    page.clock.fast_forward("09:00")
    page.mouse.click(5, 300)
    page.clock.fast_forward("09:00")  # ten minutes in all, but touched in between
    assert page.evaluate("wakeLog.join()") == "request"
    page.clock.fast_forward("01:01")
    page.wait_for_function("wakeLog.join() === 'request,release'")
    page.mouse.click(5, 300)
    page.wait_for_function("wakeLog.join() === 'request,release,request'")


def test_set_next_and_previous(browser, site):
    # Playing through a set: the arrow keys (or a page-turner pedal), the buttons along
    # the bottom, or a swipe move from one tune's music to the next.
    context = browser.new_context(viewport={"width": 390, "height": 700}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    page.goto(site + "?set=3V~h5A5B&n=Nos%20Iau")
    page.wait_for_selector(".set-nav")
    # Each tune's top, below the bar along the top of a phone's screen.
    tops = """() => [...document.querySelectorAll('.set-tune')].map((x) =>
      Math.round(x.getBoundingClientRect().top - document.querySelector('.topbar').getBoundingClientRect().bottom))"""
    where = lambda: page.inner_text(".set-nav-where")
    assert where() == "3 tunes"
    assert page.is_disabled(".set-nav button >> nth=0")
    page.keyboard.press("ArrowRight")
    page.wait_for_function("document.querySelector('.set-nav-where').textContent.startsWith('1 / 3')")
    assert 0 <= page.evaluate(tops)[0] <= 10
    page.click("[aria-label='Next tune']")
    page.wait_for_function("document.querySelector('.set-nav-where').textContent.startsWith('2 / 3')")
    assert where() == "2 / 3 · Llancesau Trefaldwyn"
    assert 0 <= page.evaluate(tops)[1] <= 10
    page.evaluate("""() => {  // a swipe to the left, across the music
      const music = document.querySelector('.set-music');
      const at = (x) => [new Touch({ identifier: 1, target: music, clientX: x, clientY: 300 })];
      music.dispatchEvent(new TouchEvent('touchstart', { touches: at(300), changedTouches: at(300), bubbles: true }));
      music.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: at(150), bubbles: true }));
    }""")
    page.wait_for_function("document.querySelector('.set-nav-where').textContent.startsWith('3 / 3')")
    assert page.is_disabled("[aria-label='Next tune']")
    page.keyboard.press("ArrowLeft")
    page.wait_for_function("document.querySelector('.set-nav-where').textContent.startsWith('2 / 3')")
    # Typing in a box (the set's name, adding a tune) keeps the arrow keys for the text.
    page.click(".set-edit > summary")  # (which scrolls up to it)
    page.focus("#set-add")
    before = page.evaluate("scrollY")
    page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(100)
    assert page.evaluate("scrollY") == before
    context.close()


def test_set_arrows_left_to_a_radio_group(page):
    # The arrow keys in the light or dark switch choose from it, without turning the set's page.
    page.goto_site("?set=3V~h5A5B&n=Nos%20Iau")
    page.wait_for_selector(".set-nav")
    page.focus(".theme-switch [aria-checked='true']")
    page.keyboard.press("ArrowRight")
    assert page.inner_text(".set-nav-where") == "3 tunes"
    page.evaluate("localStorage.removeItem('theme')")


def test_set_next_before_the_rest_is_drawn(browser, site):
    # On a slow phone, Next can come before the music below has been drawn. The tune
    # jumped to still ends up at the top once it has: not pushed up past by the ones after.
    # (A tall screen, so that without the rest the page is too short to scroll it there.)
    context = browser.new_context(viewport={"width": 390, "height": 1000}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    page = context.new_page()
    # The lazy drawing never gets round to anything by itself; the test does it, later.
    page.add_init_script("window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };")
    page.goto(site + "?set=3V~h5A5B&n=Nos%20Iau")
    page.wait_for_selector(".set-nav")
    page.keyboard.press("ArrowRight")
    page.click("[aria-label='Next tune']")
    page.evaluate("for (const paper of document.querySelectorAll('.set-paper')) paper.draw()")
    page.evaluate("dispatchEvent(new Event('scroll'))")
    page.wait_for_timeout(100)
    assert page.inner_text(".set-nav-where") == "2 / 3 · Llancesau Trefaldwyn"
    top = page.evaluate("""() => Math.round(document.querySelectorAll('.set-tune')[1].getBoundingClientRect().top
      - document.querySelector('.topbar').getBoundingClientRect().bottom)""")
    assert 0 <= top <= 10
    context.close()


def test_tunes_load_alongside_the_scripts(page, site):
    # index.html starts fetching tunes.json straight away, and the app uses that one copy.
    requests = []
    page.on("request", lambda r: requests.append(r.url) if r.url.endswith("tunes.json") else None)
    page.goto_site()
    page.wait_for_timeout(300)
    assert len(requests) == 1
    page.goto_site("alaw/tros-y-garreg/")  # a tune's page, with its ../../ base
    page.wait_for_timeout(300)
    assert requests[1:] == [site + "tunes.json"]


def test_tune_page_before_the_other_tunes(page, site):
    # A tune's own page carries that tune, so its music is drawn without waiting for
    # tunes.json; a link to anywhere else waits for the rest, then opens as usual.
    held = []
    page.route("**/tunes.json", lambda route: held.append(route))
    page.goto(site + "alaw/tros-y-garreg/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("state.complete") is False
    page.click("a[href='pori/']")
    page.wait_for_timeout(200)
    assert page.locator(".score .abcjs-staff").count() > 0  # still the tune, for now
    held[0].continue_()
    page.wait_for_selector(".pills")
    assert page.evaluate("state.groupList.length") > 500


def test_the_page_follows_the_music_on_a_phone(browser, site):
    # Playing on a phone, the player is pinned under the top bar, and the playing line kept in
    # view (when the tune is longer than the screen: a short one stays put).
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/walts-dinefwr/?tempo=200")  # a long tune: more than a screen
    page.wait_for_selector(".score .abcjs-inline-audio")
    page.click(".score .abcjs-midi-start")
    page.wait_for_function("document.querySelector('.abcjs-note_playing')")
    page.evaluate("state.synth.seek(.85)")  # on to the lines further down
    page.wait_for_function("document.querySelector('.score').getBoundingClientRect().top < 0", timeout=30000)  # followed the music down, past its top
    bar = page.locator(".topbar").bounding_box()
    assert abs(page.locator(".score > .audio").bounding_box()["y"] - (bar["y"] + bar["height"])) < 5  # pinned
    context.close()


@pytest.mark.parametrize("phone", [True, False])
def test_full_screen_is_just_the_music(browser, site, phone):
    # Full screen is for reading at a session: the tune's name with Size and Exit beside it,
    # then the music. No keys, tempo, player, tabs-or-holes menu or practice tools; leaving it
    # brings them all back as they were.
    size = PHONE if phone else {"viewport": {"width": 1366, "height": 900}}
    context = browser.new_context(service_workers="block", **size)
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-inline-audio")
    controls = ["#key-select", "#tab-select", ".score .abcjs-midi-start", ".practice-tools summary"]
    assert all(page.is_visible(c) for c in controls)
    page.click(".practice-toggle")
    assert page.inner_text(".practice-toggle") == "Exit full screen"
    assert not any(page.is_visible(c) for c in controls)
    assert not page.is_visible(".controls-summary") and page.is_visible(".music-size")
    name, size, exit, music = (page.locator(s).bounding_box() for s in ["main h1", ".music-size", ".practice-toggle", ".score"])
    middle = lambda box: box["y"] + box["height"] / 2
    assert abs(middle(name) - middle(exit)) < 6 and abs(middle(size) - middle(exit)) < 6  # one line
    text = page.evaluate("(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('main h1')); return r.getBoundingClientRect().right; })()")
    assert text < size["x"] < exit["x"] and music["y"] < name["y"] + name["height"] + 20  # the music right under them
    assert page.is_visible(".music-size .size-now") != phone  # the size between − and +, where there's room
    page.click(".music-size button[aria-label='Bigger music']")
    assert page.evaluate("localStorage.getItem('musicSize')") == "2"
    assert page.evaluate("document.body.classList.contains('practice')")  # still in full screen
    page.click(".practice-toggle")
    assert all(page.is_visible(c) for c in controls)
    assert page.locator(".practice-tools").get_attribute("open") is None  # as they were
    context.close()


def test_full_screen_stands_out_and_has_a_key(page):
    # Full screen is the one filled button among the controls (slate: red is for Play), and
    # F goes in and out of it; not while typing.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-inline-audio")
    filled = "getComputedStyle(document.querySelector('.practice-toggle')).backgroundColor"
    play = page.evaluate("getComputedStyle(document.querySelector('.score .abcjs-midi-start')).backgroundColor")
    assert page.evaluate(filled) not in (play, page.evaluate("getComputedStyle(document.querySelector('.controls-summary, #key-select button')).backgroundColor"))
    page.keyboard.press("f")
    page.wait_for_function("document.body.classList.contains('practice')")
    page.keyboard.press("F")
    page.wait_for_function("!document.body.classList.contains('practice')")
    page.click("#search-input")
    page.keyboard.press("f")
    assert not page.evaluate("document.body.classList.contains('practice')")


def test_full_screen_stops_the_music(browser, site):
    # Nothing plays in full screen, with no Play there to stop it: what was playing stops,
    # and the space bar doesn't start it.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-inline-audio")
    page.click(".score .abcjs-midi-start")
    page.wait_for_function("state.synth?.isStarted")
    page.click(".practice-toggle")
    page.wait_for_timeout(300)
    assert not page.evaluate("state.synth?.isStarted")
    page.evaluate("document.activeElement.blur()")
    page.keyboard.press(" ")
    page.wait_for_timeout(300)
    assert not page.evaluate("state.synth?.isStarted")
    context.close()


def test_full_screen_set_is_just_the_music(browser, site):
    # A set in full screen: its name, Size and Exit, then each tune's name and music, without its Play.
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "?set=5A3V~h&n=Nos%20Iau")
    page.wait_for_selector(".set-tune .abcjs-staff")
    assert page.is_visible(".set-tune-head .preview-play >> nth=0") and page.is_visible(".set-actions .music-size")
    page.click(".practice-toggle")
    assert not page.is_visible(".set-tune-head .preview-play >> nth=0") and page.is_visible(".set-actions .music-size")
    assert not page.is_visible(".send-setlist")
    name, size = page.locator("main h1").bounding_box(), page.locator(".set-actions .music-size").bounding_box()
    text = page.evaluate("(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('main h1')); return r.getBoundingClientRect().right; })()")
    assert text < size["x"] and abs((name["y"] + name["height"] / 2) - (size["y"] + size["height"] / 2)) < 6
    assert page.is_visible(".set-tune-head h2 >> nth=0") and page.is_visible(".practice-toggle")
    context.close()


def test_set_laid_out_again_when_turned(browser, site):
    # A phone turned from landscape to portrait: the set's music is laid out again for the
    # new width, as if opened there (not the landscape lines shrunk to fit).
    context = browser.new_context(service_workers="block", viewport={"width": 915, "height": 412}, is_mobile=True, has_touch=True)
    page = context.new_page()
    staves = "() => [...document.querySelectorAll('.set-paper')].filter((p) => p.drawn).map((p) => p.querySelectorAll('.abcjs-staff').length)"
    page.goto(site + "?set=5A3V~h&n=Nos%20Iau")
    page.wait_for_selector(".set-tune .abcjs-staff")
    landscape = page.evaluate(staves)
    page.set_viewport_size({"width": 412, "height": 915})
    page.wait_for_timeout(500)
    turned = page.evaluate(staves)
    page.reload()
    page.wait_for_selector(".set-tune .abcjs-staff")
    assert turned == page.evaluate(staves) != landscape
    context.close()


def test_set_links_say_the_key(page):
    # A tune's link in a set opens it in the set's key, even its own: not the key the
    # reader keeps for it.
    page.goto_site("?set=5A3V~h&n=Nos%20Iau")
    page.wait_for_selector(".set-list li", state="attached")
    links = page.eval_on_selector_all(".set-list li > a", "as => as.map((a) => a.getAttribute('href'))")
    assert links and all("key=" in link for link in links)


def test_escape_leaves_full_screen_without_the_browsers(browser, site):
    # Where the browser has no full screen of its own (Safari on an iPhone), Esc still leaves it.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.add_init_script("Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false })")
    page.goto(site + "alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".practice-toggle")
    assert page.evaluate("document.body.classList.contains('practice')")
    page.keyboard.press("Escape")
    assert not page.evaluate("document.body.classList.contains('practice')")
    context.close()


# The page moves on to a new line just before its first note, so that note is in sight as
# it's played: while the line before is still playing.
def test_following_the_music_moves_on_before_the_line(browser, site):
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/walts-dinefwr/?tempo=200")
    page.wait_for_selector(".score .abcjs-inline-audio")
    page.evaluate("""() => {
      window.followed = [];
      const follow = followMusic;
      followMusic = (note, from) => {
        const line = (n) => +[...(n?.classList ?? [])].find((c) => /^abcjs-l\\d+$/.test(c))?.slice(7);
        followed.push([line(note), line(document.querySelector('.abcjs-note_playing'))]);
        follow(note, from);
      };
    }""")
    page.click(".score .abcjs-midi-start")
    page.wait_for_function("followed.length >= 3", timeout=30000)
    page.click(".score .abcjs-midi-start")
    followed = page.evaluate("followed")
    assert followed[0] == [0, 0]
    for line, playing in followed[1:3]:
        assert playing == line - 1
    context.close()


# Back up for a repeat, further than the screen goes: followed, from the line just played.
# A line far off on its own isn't (the reader has gone elsewhere on the page).
def test_following_the_music_back_up_for_a_repeat(browser, site):
    context = browser.new_context(service_workers="block", **{**PHONE, "viewport": {"width": 360, "height": 640}})
    page = context.new_page()
    page.goto(site + "alaw/cader-idris/?tab=recorder")
    page.wait_for_selector(".score .holes")
    page.evaluate("document.querySelector('.score .abcjs-note.abcjs-l3').scrollIntoView({ block: 'center' })")
    page.wait_for_timeout(100)
    before = page.evaluate("scrollY")
    follow = "(from) => followMusic(document.querySelector('.score .abcjs-note.abcjs-l0'), from ? document.querySelector('.score .abcjs-note.abcjs-l3') : null)"
    page.evaluate(follow, False)
    page.wait_for_timeout(100)
    assert page.evaluate("scrollY") == before
    page.evaluate(follow, True)
    page.wait_for_function(f"scrollY < {before} - 200")
    context.close()


def test_tempo_and_key_shortcuts(page):
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.keyboard.press("]")
    page.keyboard.press(".")
    assert page.input_value("#tempo") == "117" and page.get_attribute("#key-select", "data-value") == "1"
    assert page.url.endswith("alaw/glandyfi/?key=Ab&tempo=117")


def test_slower_and_faster_buttons(page):
    # An exact tempo without dragging the slider: 5 bpm a tap, kept in the address, and
    # no further than the slider goes.
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    slower, faster = page.locator(".tempo-step").nth(0), page.locator(".tempo-step").nth(1)
    assert slower.get_attribute("aria-label") == "Slower, 5 bpm"
    slower.click()
    slower.click()
    assert page.input_value("#tempo") == "102" and page.inner_text("label[for=tempo]") == "Tempo: 102 bpm"
    assert page.url.endswith("alaw/glandyfi/?tempo=102")
    faster.click()
    assert page.input_value("#tempo") == "107"
    page.goto_site("alaw/glandyfi/?tempo=240")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".tempo-step").nth(1).is_disabled() and page.locator(".tempo-step").nth(0).is_enabled()


def test_chords_not_played_leave_no_console_warnings(page):
    # A jig's strum (%%MIDI gchord) is added only when the chords are heard: with the tune
    # alone, abcjs made its single chord notes with no note to play, a warning for each.
    said = []
    page.on("console", lambda m: said.append(m.text))
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.wait_for_load_state("networkidle")
    assert not [m for m in said if "Can't find note" in m]


def test_search_results_a_to_z_whatever_the_capitals(page):
    page.goto_site("?page=search&q=ffarwel")
    page.wait_for_selector(".search-part")
    names = page.locator(".search-part").first.locator("ul a").all_inner_texts()
    # Both walts (more than eight results are grouped by type, each group A to Z).
    assert names.index("Ffarwel i Gymru") < names.index("Ffarwel Ned Puw")
    # The page's own box, with the words searched for; not the sidebar's as well.
    assert page.is_visible("#hero-search") and not page.is_visible("#search-input")


def test_phone_version_menu_says_which_version(browser, site):
    context = browser.new_context(service_workers="block", **PHONE)
    page = context.new_page()
    page.goto(site + "alaw/ffaniglen/?v=1")
    page.wait_for_selector(".score .abcjs-staff")
    summary = page.locator(".versions-fold > summary")
    assert summary.locator("small").inner_text() == "Alawon Cymru · 4/4 · “Ffaniglen”"
    assert summary.evaluate("(s) => s.scrollWidth <= s.clientWidth + 1")  # cut short, not past its edge
    context.close()


def test_browse_grouped_by_type_with_keys(page):
    # With nothing chosen, the types are the pills and the tunes one folded list, A to Z,
    # each with its key; the less common keys wait behind "More keys"; something chosen
    # lists the tunes under their types; one type chosen is a plain list.
    page.goto_site("?page=browse")
    page.wait_for_selector(".all-tunes")
    assert page.locator(".type-group").count() == 0
    assert page.locator(".tune-list li").count() == len(page.evaluate("state.groupList"))
    assert not page.locator(".tune-list li").first.is_visible()
    page.click("details.all-tunes > summary")
    assert page.locator(".tune-list li").first.is_visible()
    # In English, the Welsh type names say what they are, where the English word differs.
    assert page.locator(".pills [data-type='Walts'] .gloss").inner_text().strip() == "(waltz)"
    assert page.locator(".pills [data-type='Jig'] .gloss").count() == 0
    assert page.locator("a[href='alaw/glandyfi/'] + .tune-key").inner_text() == "G"
    shown = lambda: page.locator(".pills.keys [data-key]:visible").count()
    assert shown() == 6 and page.locator(".more-keys").is_visible()
    page.click(".more-keys")
    assert shown() > 6 and not page.locator(".more-keys").is_visible()
    page.goto_site("?page=browse&key=D%20major")  # something chosen: under their types, open
    page.wait_for_selector(".tune-list li", state="attached")
    assert page.locator("section.type-group").count() > 1 and page.locator(".tune-list li").first.is_visible()
    page.goto_site("?page=browse&type=Jig&key=D%20major")
    page.wait_for_selector(".tune-list li", state="attached")
    assert page.locator(".type-group").count() == 0 and page.locator(".tune-key").count() == 0  # the key goes without saying
    page.goto_site("?page=browse&key=A%20Dorian")  # a less common key, chosen: the keys stay open
    page.wait_for_selector(".tune-list li", state="attached")
    assert not page.locator(".more-keys").is_visible()


def test_browse_link_on_a_phone_folds_the_choices(browser, site):
    # A shared Browse link on a phone: the choices in one line, the tunes on the first
    # screen; Change opens them again.
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  service_workers="block")
    phone = context.new_page()
    phone.goto(site + "?page=browse&type=Jig&key=D%20major")
    phone.wait_for_selector(".tune-list li")
    assert phone.locator(".browse-chosen .now").inner_text() == "Jig · D major"
    assert not phone.locator(".pills [data-type='Jig']").is_visible()
    assert phone.locator(".tune-list li").first.bounding_box()["y"] < 844 - 100
    phone.click(".browse-chosen .change")
    assert phone.locator(".pills [data-type='Jig']").is_visible() and not phone.locator(".browse-chosen").is_visible()
    context.close()


def test_versions_told_apart(page):
    # Two versions from the same book in the same key: the one with a name of its own says
    # it, and so the other says the tune's own name.
    page.goto_site("alaw/ffaniglen/")
    page.wait_for_selector(".score .abcjs-staff")
    labels = page.locator(".versions a small").all_inner_texts()
    assert labels[1].endswith("“Ffaniglen”") and labels[2].endswith("“Ffaniglen Syml”")  # Alawon Cymru's two, last
    assert len(set(labels)) == len(labels)


def test_versions_said_until_used(page):
    # What the version tabs are is said beside them until one has been opened from them;
    # then it goes, so the music starts higher (a phone's list keeps it).
    page.goto_site("alaw/merch-megan/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".versions .versions-what").count() == 1
    page.click(".versions a >> nth=1")
    page.wait_for_selector(".versions a.active >> text=Version 2")
    assert page.evaluate("state.practice.versionsSeen")
    page.goto_site("alaw/merch-megan/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.locator(".versions .versions-what").count() == 0
    assert page.locator(".versions-list .versions-what").count() == 1


def test_tunes_not_loading_offers_to_try_again(browser, site):
    # No tunes (no signal on a first visit): a plain sentence and Try again, not an error's text.
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.route("**/tunes.json*", lambda route: route.abort())
    page.goto(site)
    page.wait_for_selector("main .primary")
    text = page.inner_text("main")
    assert "Check your connection" in text and "TypeError" not in text
    assert page.locator("main button.primary").inner_text() == "Try again"
    context.close()


def test_a_moved_key_says_so_when_shared(browser, site):
    # A shared link in another key: the page says where it's from, Copy link and the QR code
    # say what the link carries.
    context = browser.new_context(service_workers="block", permissions=["clipboard-read", "clipboard-write"])
    page = context.new_page()
    page.goto(site + "alaw/glandyfi/?key=A&tempo=80")
    page.wait_for_selector(".score .abcjs-inline-audio")
    page.click(".tune-actions .share")
    page.click(".tune-actions button:text-is('Copy link')")
    page.wait_for_function("document.querySelector('.share-status').innerText.startsWith('Link copied')")  # once the clipboard has it
    assert page.inner_text(".share-status") == "Link copied, in A major, at 80 bpm"
    # The status line runs across under both buttons without widening Print / save over Share
    share, print_ = (page.locator(f".tune-actions {s}").bounding_box() for s in (".share", "[aria-controls^=print-menu]"))
    assert share["width"] > 100 and share["x"] + share["width"] <= print_["x"]
    page.click(".tune-actions .share")
    page.click(".tune-actions button:text-is('QR code')")
    assert "this tune, in A major, at 80 bpm." in page.inner_text(".qr-dialog .caption >> nth=0")
    page.keyboard.press("Escape")
    page.click("#key-select [data-shift='0']")
    assert "key=" not in page.url
    context.close()


def test_deleting_a_set_can_be_undone(page):
    page.goto_site("?page=sets")
    page.evaluate("saveSets([{ id: 'a', name: 'Workshop', c: '', updated: 1 }])")
    page.goto_site("?page=sets")
    page.wait_for_selector(".set-list-mine li")
    page.click(".set-list-mine .link-button")  # no "are you sure?": it's undone instead
    assert page.locator(".set-list-mine li").count() == 0
    assert page.inner_text(".set-undo") .startswith("Deleted “Workshop”.")
    page.click(".set-undo button")
    assert page.inner_text(".set-list-mine li a") == "Workshop" and page.locator(".set-undo").count() == 0


def test_notes_results_say_only_what_differs(page):
    # The count says these start like this; each result only says so if it's different.
    page.goto_site("?page=notes&q=G%20B%20D%20C%20B%20G%20A")
    page.wait_for_selector(".notes-results li")
    first = page.locator(".notes-results li").first.inner_text()
    assert "starts like this" not in first


def test_set_music_in_the_site_typeface(page):
    # A set's music is drawn as a tune's page draws it: its credit and tempo in the site's
    # own typeface, never abcjs's Times.
    page.goto_site("?set=3V~h5A&n=Nos%20Iau")
    page.wait_for_selector(".set-paper .abcjs-staff")
    fonts = page.eval_on_selector_all(".set-paper svg text", "ts => [...new Set(ts.map((t) => getComputedStyle(t).fontFamily))]")
    assert fonts and all("system-ui" in f for f in fonts), fonts


def test_music_size_says_its_size(page):
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text(".music-size .label") == "Size: 100%"
    page.click("[aria-label='Bigger music']")
    assert page.inner_text(".music-size .label") == "Size: 125%"
    assert page.get_attribute(".music-size", "aria-label") == "Size of the music: 125%"


def test_browse_says_what_the_types_are(page):
    # With nothing chosen, what each type is, under the folded list; gone once one is chosen.
    page.goto_site("?page=browse")
    about = page.locator(".types-about")
    assert about.locator("dt").first.inner_text() == "Jig"
    assert about.locator("dd").count() == page.locator(".pills button[data-type]").count()
    page.click(".pills button[data-type='Jig']")
    assert about.count() == 0


def test_home_features_only_on_a_first_visit(page):
    # "What you can do" is for a first visit: once a tune has been opened here, the home page
    # has Recently opened instead.
    page.goto_site()
    page.wait_for_selector(".features")
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.goto_site()
    page.wait_for_selector(".recent-list")
    assert page.locator(".features").count() == 0


# ---- Odd input: links, addresses and what's kept, written wrong ----------------------------

@pytest.mark.parametrize("html", [
    '<a href="java&#9;script:window.ran = 1">here</a>',      # what marked makes of [here](java&#9;script:…)
    '<a href="jav&#x0A;ascript:window.ran = 1">here</a>',
    '<a href="&#1;javascript:window.ran = 1">here</a>',
    '<a href=" JavaScript:window.ran = 1">here</a>',
    '<a href="vbscript:window.ran = 1">here</a>',
    '<a href="data:text/html,<script>parent.ran = 1</script>">here</a>',
    '<svg><a><animate attributeName="href" values="javascript:window.ran = 1"/><text y="20">here</text></a></svg>',
    '<svg><a><set attributeName="href" to="javascript:window.ran = 1"/><text y="20">here</text></a></svg>',
    '<svg><use href="#x"/><foreignObject><a href="javascript:window.ran = 1">here</a></foreignObject></svg>',
    '<math><mi xlink:href="javascript:window.ran = 1">here</mi></math>',
    '<form><button formaction="javascript:window.ran = 1">here</button></form>',
])
def test_guides_keep_only_safe_links(page, html):
    # Only http:, https:, mailto: and the site's own addresses are kept, however the scheme
    # is disguised (tabs, line breaks, control characters), and nothing that can change a
    # link afterwards (SVG's <animate> and <set>) is kept at all.
    page.goto_site()
    kept = page.evaluate("""(html) => { const box = document.createElement("div"); box.append(cleanHtml(html));
      return box.innerHTML; }""", html)
    assert not re.search(r"script:|data:|<svg|<math|<animate|<set|<use|<form", re.sub(r"[\x00-\x20]", "", kept), re.I), kept
    safe = page.evaluate("""() => { const box = document.createElement("div");
      box.append(cleanHtml('<a href="https://example.com/">a</a><a href="mailto:post@ysesiwn.cymru">b</a>'
        + '<a href="?page=add">c</a><a href="#top">d</a><img src="static/harp.svg" alt="">'));
      return [...box.querySelectorAll("[href], [src]")].map((n) => n.getAttribute("href") ?? n.getAttribute("src")); }""")
    assert safe == ["https://example.com/", "mailto:post@ysesiwn.cymru", "?page=add", "#top", "static/harp.svg"]


def test_guides_markdown_link_disguised(page):
    # The same through marked, as a guide's Markdown is.
    page.goto_site()
    hrefs = page.evaluate("""async () => { await loadMarked(); const box = document.createElement("div");
      box.append(cleanHtml(marked.parse("[a](java&#9;script:window.ran=1) [b](https://example.com/)")));
      return [...box.querySelectorAll("a")].map((a) => a.getAttribute("href")); }""")
    assert hrefs == [None, "https://example.com/"]


def test_libraries_tried_again_after_failing(page):
    # The QR code's and the guides' libraries, if they didn't come once (a bad signal), are
    # asked for again the next time, not given up on for the rest of the visit.
    failed = []

    def once(route):
        if route.request.url in failed:
            route.continue_()
        else:
            failed.append(route.request.url)
            route.abort()

    page.route("**/static/qrcode/qrcode.js", once)
    page.route("**/static/marked/marked.min.js", once)
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".tune-actions .share")
    page.click(".tune-actions button:text-is('QR code')")
    page.wait_for_selector("dialog.qr-dialog[open] :text(\"Couldn't load the QR code\")")
    page.click("dialog.qr-dialog button:text-is('Close')")
    page.click(".tune-actions .share")
    page.click(".tune-actions button:text-is('QR code')")
    page.wait_for_selector("dialog.qr-dialog[open] svg.qr")
    page.click("dialog.qr-dialog button:text-is('Close')")
    page.evaluate("navigate('?page=about')")
    page.wait_for_selector("main p:has-text('load this page')")
    page.evaluate("navigate('?page=fix')")
    page.wait_for_selector("article.guide h1")
    assert len(failed) == 2


def test_moved_tune_keeps_the_link(page, site):
    # A renamed tune's old address (Noson Oer, now Chwefror Creulon), on the site and for
    # other websites, goes on to the new one with the link's key, tempo and language.
    page.goto(site + "alaw/noson-oer/?key=B&tempo=80")
    page.wait_for_url("**/alaw/chwefror-creulon/?key=B&tempo=80")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text("main h1") == "Chwefror Creulon"
    assert page.input_value("#tempo") == "80"
    page.goto(site + "embed/noson-oer/?tempo=80&lang=cy#x")
    page.wait_for_url("**/embed/chwefror-creulon/?tempo=80&lang=cy#x")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.input_value("#tempo") == "80"
    # A tune moved to a version of another: that version, whatever the link said.
    page.goto(site + "alaw/caerphilly/?v=9&key=A")
    page.wait_for_url("**/alaw/ar-foren-teg/?v=2&key=A")


@pytest.mark.parametrize("address, opens", [
    ("alaw/glandyfi-version-3/?key=A&tempo=80", "alaw/glandyfi/?v=3&key=A&tempo=80"),  # a version's folder
    ("alaw/Glandyfi/?key=A", "alaw/glandyfi/?key=A"),                                     # capitals
    ("alaw/%C5%B5yn-y-gwanwyn/", "alaw/wyn-y-gwanwyn/"),                                  # ŵyn
    ("alaw/codi'r-hwyl/", "alaw/codi-r-hwyl/"),
    ("math/JIG/", "math/jig/"),
    ("math/r%C3%AEl/", "math/ril/"),                                                      # rîl
    ("embed/glandyfi-version-3/?key=A", "embed/glandyfi/?key=A&v=3"),
    ("embed/Glandyfi/?tempo=80", "embed/glandyfi/?tempo=80"),
])
def test_not_found_page_finds_the_address(page, site, address, opens):
    # GitHub Pages shows 404.html for an address with no page: one written another way
    # than the site's own (capitals, accents, punctuation, a version's folder) goes on to
    # it, keeping the link's key and tempo.
    import build_site
    body = (build_site.OUT / "404.html").read_text(encoding="utf-8")
    not_found = lambda route: route.fulfill(status=404, body=body, content_type="text/html")
    page.route(lambda url: url.startswith(site + address.split("?")[0].replace("'", "%27")) or url.startswith(site + address.split("?")[0]),
               not_found)
    page.goto(site + address)
    page.wait_for_url(site + opens)
    page.wait_for_selector("main h1:not(:has-text('not found'))")


def test_not_found_page_in_someone_elses_website(page, site):
    # An embedded tune's address that has none, in another website's <iframe>: the 404
    # page's links open the site in a tab of its own, not inside their page.
    import build_site
    body = (build_site.OUT / "404.html").read_text(encoding="utf-8")
    page.route(site + "embed/no-such-tune/", lambda route: route.fulfill(status=404, body=body, content_type="text/html"))
    page.route(site + "their-page.html", lambda route: route.fulfill(
        body=f'<iframe src="{site}embed/no-such-tune/"></iframe>', content_type="text/html"))
    page.goto(site + "their-page.html")
    frame = page.frame_locator("iframe")
    frame.locator("h1").wait_for()
    assert frame.locator("a").evaluate_all("(links) => links.map((a) => a.target)") == ["_blank", "_blank"]


@pytest.mark.parametrize("address, heading", [
    ("alaw/Glandyfi/", "Glandyfi"),
    ("alaw/ŵyn-y-gwanwyn/", "Ŵyn y Gwanwyn"),
    ("alaw/codi'r-hwyl/", "Codi'r Hwyl"),
])
def test_app_finds_the_address(page, site, address, heading):
    # Offline the app opens at whatever address was asked for: one written another way than
    # the site's own finds the tune too (as 404.html does online), at its own address.
    page.goto_site()
    page.evaluate(f"history.pushState(null, '', {address!r}); render()")
    page.wait_for_function(f"document.querySelector('main h1')?.textContent === {heading!r}")
    assert re.fullmatch(re.escape(site) + r"alaw/[a-z-]+/", page.url)


@pytest.mark.parametrize("address, chosen", [("math/JIG/", "Jig"), ("math/rîl/", "Rîl")])
def test_app_finds_the_type(page, address, chosen):
    page.goto_site()
    page.evaluate(f"history.pushState(null, '', {address!r}); render()")
    page.wait_for_selector(f".pills [data-type='{chosen}'][aria-pressed='true']")


def test_session_link_cut_short(page):
    # A link to one session cut off mid-letter (#session-%E0%A4%A) opens the sessions, no error.
    page.goto_site("sesiynau/#session-%E0%A4%A")
    page.wait_for_selector(".card.session")


def test_offline_address_with_no_page(browser, site):
    # Offline, an address with no page says so, as it does online (the saved 404.html),
    # rather than showing the home page as if the address were right.
    context = browser.new_context()  # service worker allowed
    page = context.new_page()
    page.goto(site)
    page.wait_for_function("navigator.serviceWorker.controller !== null", timeout=30000)
    context.set_offline(True)
    answer = page.goto(site + "no-such-page/")
    assert answer.status == 404 and "Page not found" in page.inner_text("h1")
    page.goto(site + "alaw/Glandyfi/")  # the app's own addresses are still the app
    page.wait_for_selector(".score .abcjs-staff")
    assert page.inner_text("main h1") == "Glandyfi"
    context.close()


def test_long_notes_search(page):
    # A whole tune's notes pasted in (or a link with them) is searched by its start, at
    # once, not after seconds of a frozen page; the box takes no more than that.
    notes = " ".join(["D", "G", "B", "D", "C", "B", "G", "A"] * 150)
    page.goto_site()
    took, same = page.evaluate("""(notes) => {
      const groups = (text) => searchByNotes(text).map((r) => r.tune.group);
      const t = performance.now(); const found = groups(notes); const took = performance.now() - t;
      return [took, JSON.stringify(found) === JSON.stringify(groups(notes.split(" ").slice(0, MAX_NOTES).join(" ")))]; }""", notes)
    assert same and took < 5000  # (1,200 notes took 8 seconds)
    page.goto_site("?page=notes&q=" + notes.replace(" ", "+"))
    page.wait_for_selector(".notes-results li")
    assert int(page.get_attribute("#notes-search", "maxlength")) >= page.evaluate("MAX_NOTES") * 4


@pytest.mark.parametrize("link", ["?set=0", "?set=00~z", "?set=3V~h5A0"])
def test_set_link_partly_unreadable(page, site, link):
    # A set link cut short or mistyped says part of it couldn't be read, and isn't rewritten
    # without that part (the tunes it could read are still there).
    page.goto_site(link)
    page.wait_for_selector(".set-count")
    assert "Part of this set's link couldn't be read" in page.inner_text("main")
    assert page.url == site + link


def test_add_to_set_says_what_its_menu_does(page):
    # A set that has the tune: its menu item says, to a screen reader, it takes it out of
    # that set, and how many tunes the set has.
    page.goto_site("alaw/glandyfi/")
    code = page.evaluate("state.groups.get('glandyfi').versions[0].code")  # the version it opens on
    page.evaluate(f"""() => localStorage.setItem('sets', JSON.stringify([
      {{ id: 'aaaaaa', name: 'Nos Iau', c: '{code}', updated: 2 }}, {{ id: 'bbbbbb', name: 'Class', c: '', updated: 1 }}]))""")
    page.reload()
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".add-to-set")
    labels = page.locator(".add-to-set-wrap .print-menu button").evaluate_all("(b) => b.map((x) => x.getAttribute('aria-label'))")
    assert labels[0] == "Take it out of Nos Iau (1 tune)" and labels[1] is None


def test_add_to_set_when_nothing_can_be_kept(page):
    # A browser that won't let the site keep anything (a private window, or full): adding
    # to a set says it wasn't saved, and offers the set's link instead.
    page.add_init_script("""Storage.prototype.setItem = function (name) {
      throw new DOMException("full", "QuotaExceededError"); }""")
    page.goto_site("alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    page.click(".add-to-set")
    page.press(".set-namer input", "Enter")
    status = page.inner_text(".add-status")
    assert status.startswith("Not saved") and "Added" not in status
    assert page.get_attribute(".add-status a", "href").startswith("?set=")


def test_sessions_failing_after_leaving(page):
    # The sessions failing to come after the reader has gone on to another page: that
    # page stays as it is.
    page.goto_site("?page=browse")
    for address in ["sesiynau/", "sesiynau/chapter-cardiff-tuesday/"]:
        page.evaluate("""(address) => { loadSessions = () => new Promise((_, no) => setTimeout(() => no(new Error("offline")), 300));
          navigate(address); navigate("?page=browse"); }""", address)
        page.wait_for_timeout(600)
        assert "Couldn't load the sessions" not in page.inner_text("main")
        assert page.locator(".pills [data-type]").count()
    page.evaluate("navigate('sesiynau/')")  # staying: it says so
    page.wait_for_selector("main p:has-text(\"Couldn't load the sessions\")")


def test_one_damaged_tune_setting(page):
    # One tune's kept settings damaged (edited by hand): the rest are kept, not lost at the
    # next change.
    page.goto_site()
    page.evaluate("""() => localStorage.setItem("tunes", JSON.stringify({ "llwyn-onn": { key: 2 }, foo: "x", bar: [1] }))""")
    assert page.evaluate("savedTunes()") == {"llwyn-onn": {"key": 2}}
    page.evaluate("saveTune(state.bySlug.get('glandyfi'), 'key', 3)")
    assert page.evaluate("JSON.parse(localStorage.getItem('tunes'))") == {"llwyn-onn": {"key": 2}, "glandyfi": {"key": 3}}


@pytest.mark.parametrize("query", ["🎻", "%", "?!"])
def test_search_for_symbols_finds_nothing(page, query):
    # A search of only symbols or emoji has no name in it: nothing found, not every tune.
    page.goto_site()
    page.fill("#hero-search", query)
    page.wait_for_timeout(200)
    assert page.locator("#hero-suggestions li > span[lang]").count() == 0
    assert page.evaluate("(q) => searchAll(q).named.length", query) == 0


def test_welsh_addresses(page):
    # A page's Welsh address (cy/…, which search engines find) opens it in Welsh, and its
    # links stay in Welsh; an older ?page= link moves to the page's own address.
    page.goto_site("cy/alaw/glandyfi/")
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("document.documentElement.lang") == "cy"
    assert page.title().startswith("Glandyfi · ") and page.title().endswith(" o Gymru · Y Sesiwn")
    assert page.get_attribute(".brand", "href") == "cy/"
    page.click(".sidebar-links a[href='cy/am/']")
    page.wait_for_selector("article.guide h1")
    assert page.evaluate("location.pathname") == "/cy/am/" and page.inner_text("main h1") == "Am Y Sesiwn"
    page.go_back()
    page.wait_for_selector(".score .abcjs-staff")
    assert page.evaluate("location.pathname") == "/cy/alaw/glandyfi/"
    page.click(".lang-switch [data-lang=en]")
    assert page.evaluate("location.pathname") == "/alaw/glandyfi/"
    page.goto_site("?page=about")
    page.wait_for_selector("article.guide h1")
    assert page.evaluate("location.pathname + location.search") == "/am/"
    assert page.get_attribute(".sidebar-links a[href='am/']", "aria-current") == "page"
    page.goto_site("?page=browse&type=Jig")
    page.wait_for_selector(".tune-list li", state="attached")
    assert page.evaluate("location.pathname + location.search") == "/pori/?type=Jig"
