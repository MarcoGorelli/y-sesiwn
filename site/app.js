"use strict";
// Y Sesiwn: everything runs in the browser from tunes.json (see build_site.py).
// Pages: ./ (home), alaw/<folder>/ (a tune; ?v=2 for its "(version 2)"), ?page=add / ?page=fix
// (guides), ?page=contact, … Every address is relative to <base href> in index.html.

const AUDIO_PARAMS = {
  program: 0,
  soundFontUrl: "static/soundfont/",
  // abcjs only applies this boost automatically for its default online soundfont.
  soundFontVolumeMultiplier: 3.0,
};
// abcjs fetches each piano note by itself (all of a tune's at once, each its own request)
// and says nothing until they're all in: a phone on a slow signal waits a few seconds
// after Play. So the fetches are counted here, for the player's bar to fill as they come.
const noteFetches = {
  started: 0, done: 0, watchers: new Set(),
  tell() { for (const watch of this.watchers) watch(); },
};
{
  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.pianoNote = String(url).includes("soundfont/");
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (this.pianoNote) {
      noteFetches.started++;
      this.addEventListener("loadend", () => {
        // A batch over, the next starts counting from nothing again.
        if (++noteFetches.done === noteFetches.started) noteFetches.started = noteFetches.done = 0;
        noteFetches.tell();
      });
      noteFetches.tell();
    }
    return send.apply(this, args);
  };
}
// abcjs lays each note into the tune's sound by asking for the whole tune's samples
// (getChannelData) again, every time. Brave, against fingerprinting, adds its noise to
// all of them on each ask: a second or two after Play for a long tune. Each channel's
// samples are the same array every time anyway, so the first ask is kept and reused.
if (window.AudioBuffer) {
  const { getChannelData } = AudioBuffer.prototype;
  const kept = new WeakMap();  // buffer -> its channels' samples
  AudioBuffer.prototype.getChannelData = function (channel) {
    if (!kept.has(this)) kept.set(this, []);
    return kept.get(this)[channel] ??= getChannelData.call(this, channel);
  };
}
// On iPhone/iPad, web audio is muted by the silent switch unless the page says
// its sound is "playback" (like a music app). Ours only plays when someone presses
// play or a piano key, so ask for playback. (Safari 16.4+; ignored elsewhere.)
if ("audioSession" in navigator) navigator.audioSession.type = "playback";

// Another tab or app starting to play (a video, say) stops the tune, as it would a music
// app. A phone only tells a page so through a media element, and web audio isn't one: so
// while the tune plays, a silent <audio> loops alongside it, and when the phone pauses
// that for the other sound, or interrupts the web audio itself (iPhone), the tune pauses.
const audioFocus = {
  element: null,
  playing: false,
  by: null,  // what's holding it (a round Play's sound), so only that lets it go
  // How to start again from the lock screen, after a pause there: the tune's Play, or
  // the round Play that was last playing (a set's tune, from its start).
  resume: null,
  hold(playing, title, by = null, resume = () => document.querySelector(".score .abcjs-midi-start")?.click()) {
    this.playing = playing;
    this.by = playing ? by : null;
    if (playing) this.resume = resume;
    if (!playing) { this.element?.pause(); return; }
    if (!this.element) {
      // Half a second of silence: a WAV file, 8 kHz, 8-bit (128 is silent).
      const head = new DataView(new ArrayBuffer(44));
      const text = (at, value) => [...value].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF"); head.setUint32(4, 4036, true); text(8, "WAVEfmt "); head.setUint32(16, 16, true);
      head.setUint16(20, 1, true); head.setUint16(22, 1, true); head.setUint32(24, 8000, true);
      head.setUint32(28, 8000, true); head.setUint16(32, 1, true); head.setUint16(34, 8, true);
      text(36, "data"); head.setUint32(40, 4000, true);
      const blob = new Blob([head, new Uint8Array(4000).fill(128)], { type: "audio/wav" });
      this.element = Object.assign(new Audio(URL.createObjectURL(blob)), { loop: true });
      this.element.addEventListener("pause", () => { if (this.playing) this.stop(); });
    }
    this.element.play().catch(() => {});
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title, artist: "Y Sesiwn" });
      navigator.mediaSession.setActionHandler("pause", () => this.stop());
      navigator.mediaSession.setActionHandler("play", () => this.resume?.());
    }
    const context = ABCJS.synth.activeAudioContext?.();
    if (context && !context.onstatechange) {
      context.onstatechange = () => { if (context.state === "interrupted" && this.playing) this.stop(); };
    }
  },
  // Pause the tune (and any other note still sounding).
  stop() {
    this.playing = false;
    // As Play does when pressed again: abcjs's own pause() leaves it thinking it's playing.
    if (state.synth?.isStarted) { state.synth.isStarted = false; state.synth.pause(); }
    state.keyNote?.stop();
  },
};

// <base href> is relative ("./", or "../../" on a tune's own page): fixed here as the
// address it means now, so it doesn't follow the address as the app changes it (the
// browser fetches the tab's icon late, and would look for it under alaw/<folder>/).
const baseElement = document.querySelector("base");
if (baseElement) baseElement.href = document.baseURI;

// The app's other pages, each at an address of its own (build_site.py writes them, for
// search engines): ?page=about, from an older link, moves to am/ (see render).
const PAGE_PATHS = { browse: "pori", notes: "nodau", map: "map", about: "am", add: "ychwanegu",
  fix: "cywiro", embed: "mewnosod", offline: "all-lein", contact: "cysylltu" };
const PATH_PAGES = Object.fromEntries(Object.entries(PAGE_PATHS).map(([page, path]) => [path, page]));
const pageUrl = (page) => `${PAGE_PATHS[page]}/`;

// Every page is in Welsh too at cy/ and its English address after it (cy/alaw/glandyfi/:
// build_site.py's CY_DIR), so search engines find both. The address says the language it
// opens in; after that the reader's choice does, and the address follows it (see render).
const WELSH_PREFIX = "cy/";
// An address within the site ("alaw/glandyfi/", "?page=sets", "./") in the language chosen.
function here(url) {
  const english = url === "./" ? "" : url.replace(/^cy(\/|$)/, "");
  return state.lang === "cy" && !EMBED ? WELSH_PREFIX + english : english || "./";
}

// Markdown pages: ?page=<key> shows the "# heading" section of file (or all of it).
// The Welsh versions (cy) are separate files, kept in step with the English ones.
const PAGES = {
  add: { file: "CONTRIBUTING.md", heading: "How to add a tune", cy: { file: "guides.cy.md", heading: "Sut i ychwanegu alaw" } },
  fix: { file: "CONTRIBUTING.md", heading: "How to submit corrections", cy: { file: "guides.cy.md", heading: "Sut i gyflwyno cywiriadau" } },
  about: { file: "about.md", heading: "About Y Sesiwn", className: "about", cy: { file: "about.cy.md", heading: "Am Y Sesiwn" } },
  embed: { file: "embed.md", heading: "Put a tune on your website", cy: { file: "embed.cy.md", heading: "Rhoi alaw ar eich gwefan" } },
};

// Put on another website, in an <iframe> (embed/<folder>/, see renderEmbed): one tune's
// music and player, and nothing of the site around it: no service worker (it would save
// the whole site in the other website's corner of the browser), nothing kept from the reader's
// own visits (the key and tempo are the ones the website chose).
const EMBED = document.body.dataset.page === "embed";

const TIMES_THROUGH = [1, 2, 3, 0];  // how many times a night's tunes play (0: until stopped): see nightTune

const state = {
  data: null,           // tunes.json (on a tune's own page, at first, only that tune: see start())
  loaded: null,         // tunes.json, on its way
  complete: false,      // whether data is all of it yet
  mapSize: null,        // the map's size, from sessions.json: a session's page, before tunes.json (walesMap)
  bySlug: new Map(),    // every tune file ("version"), by folder name
  byId: new Map(),      // and by its short_id (older set links)
  byCode: new Map(),    // and by its code in set links (build_site.py's set_code)
  moved: new Map(),     // a renamed tune's old folder name -> its new one (moved.json)
  groups: new Map(),    // one page per tune: its versions, by the first version's folder
  groupList: [],        // groups sorted by title
  settings: new Map(),  // per tune: { transpose, bpm }, kept while the page is open
  synth: null,          // the playing SynthController, stopped when leaving a tune
  keyNote: null,        // the note sounding from the search-by-notes keyboard
  listening: null,      // the microphone, while "Play it to me" listens
  autoListen: false,    // start listening when the notes page opens (from the home page)
  docs: new Map(),      // markdown files, fetched on first use
  // For every tune, kept on this device (savedPractice): the tablature (the reader's
  // instrument), the count-in and click, chords on the music, and the practice tools folded or not; whether the holes or tabs have had
  // their answer (tabKnown), and how many tunes have been played with the music alone before
  // they had (heard), and whether another version has been opened from the tabs (versionsSeen). The rest is kept per tune (savedTunes).
  // And how many times through a night's tunes play, on its page (0: until stopped).
  practice: savedPractice("practice", { tab: "none", countIn: false, click: false, chordsOnScore: false, open: null, tabKnown: false, heard: 0, versionsSeen: false,
    timesThrough: 1 }),
  browseOpen: { types: false, keys: false },  // Browse's More types / More keys, once opened
  nightsOpen: new Set(),  // the sessions whose earlier nights have been opened (setlistsParts)
  mostShown: new Map(),  // session id -> how many of its most played tunes are shown, once more are (setlistsParts)
  lang: !EMBED && /^cy(\/|$)/.test(rawPath()) ? "cy" : savedLang(),  // "cy" or "en", for the whole site (tune names and the tunes' own notes stay as written)
  musicSize: savedSize(),  // the music's size, an index into SIZES (1: as drawn)
  redrawScore: null,    // draws the open tune's score again (for printing, see "beforeprint")
  printing: false,      // between "beforeprint" and "afterprint": the score keeps the tune's name
  controlsOpen: false,  // on a phone, a tune's key, tempo and size unfolded (see renderTune)
  offlineReady: false,  // the offline copy (sw.js) is saved
  offlineFailed: false,  // …or saving it failed this visit
  sounds: null,         // how many piano notes it keeps: { saved, total }
  played: savedPlayed(),  // anything has been played on this device (see saveAllSounds)
  noSignal: false,  // the network itself said so, not only the browser (checkSignal)
  savingSounds: false,  // while it saves the rest, asked for on the offline card
  updated: false,       // a new version is saved (a deploy): the next page opens it (openUpdated)
  setEditOpen: false,   // a set's Tunes and keys unfolded (once it has tunes), kept while the site is open
  naming: null,         // a set just made on My sets: its page opens with the name ready to type over
  setlists: new Map(),  // a session's setlists (sesiynau/<id>/setlists.json), fetched on its own page
  archive: null,        // every session's (archif/archif.json), fetched on the archive's page
};

// ---- Welsh or English --------------------------------------------------------------

function savedLang() {
  const asked = EMBED ? new URLSearchParams(location.search).get("lang") : null;  // the website's language
  if (asked === "cy" || asked === "en") return asked;
  try {
    const saved = localStorage.getItem("lang");
    if (saved === "cy" || saved === "en") return saved;
  } catch {}
  return (navigator.languages ?? [navigator.language]).some((l) => /^cy\b/i.test(l)) ? "cy" : "en";
}

function savedSize() {
  try {
    const size = Number(localStorage.getItem("musicSize") ?? 1);
    if (Number.isInteger(size) && size >= 0 && size <= 4) return size;
  } catch {}
  return 1;
}

// The practice tools as they were left last time, on this device: each setting kept only
// if it's still one of the choices (a tablature since taken out: see TABS).
function savedPractice(name, defaults) {
  try {
    const saved = JSON.parse(localStorage.getItem(name));
    const valid = { tab: (v) => typeof v === "string", open: (v) => v === null || typeof v === "boolean", tabKnown: (v) => typeof v === "boolean",
      heard: (v) => Number.isInteger(v) && v >= 0, versionsSeen: (v) => typeof v === "boolean",
      countIn: (v) => typeof v === "boolean", click: (v) => typeof v === "boolean", chordsOnScore: (v) => typeof v === "boolean",
      timesThrough: (v) => TIMES_THROUGH.includes(v) };
    return Object.fromEntries(Object.entries(defaults).map(([key, value]) =>
      [key, saved && key in saved && valid[key](saved[key]) ? saved[key] : value]));
  } catch { return { ...defaults }; }
}
function savePractice() {
  try {
    // Holes or tabs from a link are shown, not kept: the reader's own are saved instead.
    localStorage.setItem("practice", JSON.stringify(linkTab ? { ...state.practice, tab: linkTab.kept } : state.practice));
    localStorage.removeItem("chords");  // kept per tune now (savedTunes)
  } catch {}
}

// A link's holes or tabs (?tab=whistle-D, from a teacher, say): shown on that tune's page
// only, in place of the reader's own (kept), which come back on the next page; the reader's
// own saved choice, and whether they've answered the invite, are left as they were.
let linkTab = null;  // { kept: the reader's own } while a link's are shown
function showLinkTab(asked) {
  const tab = [...Object.keys(FINGERED), ...Object.keys(TABS)].find((name) => name.toLowerCase() === asked?.toLowerCase());
  if (!tab || tab === state.practice.tab) return;
  linkTab ??= { kept: state.practice.tab };
  state.practice.tab = tab;
}
function dropLinkTab() {
  if (!linkTab || new URLSearchParams(location.search).has("tab")) return;
  state.practice.tab = linkTab.kept;
  linkTab = null;
}

function savedPlayed() {
  try { return localStorage.getItem("played") === "1"; } catch { return false; }
}

// The text in the chosen language: tr("Browse", "Pori").
function tr(en, cy) {
  return state.lang === "cy" ? cy : en;
}

// The sidebar, top bar and footer are in index.html, with the Welsh in data-cy attributes.
function applyLang() {
  document.documentElement.lang = state.lang;
  for (const node of document.querySelectorAll("[data-cy]")) {
    node.dataset.en ??= node.textContent;
    node.textContent = tr(node.dataset.en, node.dataset.cy);
  }
  for (const attr of ["placeholder", "title", "aria-label"]) {
    for (const node of document.querySelectorAll(`[data-cy-${attr}]`)) {
      if (!node.hasAttribute(`data-en-${attr}`)) node.setAttribute(`data-en-${attr}`, node.getAttribute(attr));
      node.setAttribute(attr, tr(node.getAttribute(`data-en-${attr}`), node.getAttribute(`data-cy-${attr}`)));
    }
  }
  checkRadios(document.querySelector(".lang-switch"), (button) => button.dataset.lang === state.lang);
  // The sidebar's and footer's links to the site's pages, in the language chosen (cy/…).
  for (const a of document.querySelectorAll("a[data-route]")) {
    if (a.closest("#main")) continue;
    a.dataset.href ??= a.getAttribute("href");
    a.setAttribute("href", here(a.dataset.href));
  }
}

// A choice of one from a few (the language, the holes or tabs) is radio buttons, so a screen
// reader says "checked, 1 of 5": one tab stop, the chosen one, and the arrow keys choose the
// next, as radio buttons do (choose(radio, true): by the arrows, going through them).
function checkRadios(group, isChosen) {
  for (const radio of group.querySelectorAll("[role=radio]")) {
    const on = isChosen(radio);
    radio.setAttribute("aria-checked", String(on));
    radio.tabIndex = on ? 0 : -1;
  }
}
function radioKeys(group, choose) {
  group.addEventListener("keydown", (e) => {
    const radios = [...group.querySelectorAll("[role=radio]")];
    const at = radios.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const to = e.key === "Home" ? 0 : e.key === "End" ? radios.length - 1 : step ? (at + step + radios.length) % radios.length : -1;
    if (at < 0 || to < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    radios[to].focus();
    choose(radios[to], true);
  });
}

function setLang(lang) {
  state.lang = lang;
  try { localStorage.setItem("lang", lang); } catch {}
  applyLang();
  countEvent(`language-${lang}`, lang === "cy" ? "Switched to Welsh" : "Switched to English");
  render();  // the page again, in the other language
}

// Light or dark: "auto" follows the device. index.html's <head> sets data-theme from the
// saved choice before the page is drawn; this keeps it, the radios and the browser's bar.
const THEME_BARS = { light: "#fdfbf7", dark: "#111418" };  // --bg in each
function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === "auto") delete root.dataset.theme;
  else root.dataset.theme = theme;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const own = meta.media.includes("dark") ? "dark" : "light";
    meta.content = THEME_BARS[theme === "auto" ? own : theme];
  }
  checkRadios(document.querySelector(".theme-switch"), (button) => button.dataset.theme === theme);
}
function setTheme(theme) {
  try {
    if (theme === "auto") localStorage.removeItem("theme");
    else localStorage.setItem("theme", theme);
  } catch {}
  applyTheme(theme);
  countEvent(`theme-${theme}`, `Chose ${theme} colours`);
}

// Musical names in Welsh: the key menu and details ("D major" -> "D fwyaf").
const CY_MODES = { major: "fwyaf", minor: "leiaf", Dorian: "Doriaidd", Phrygian: "Phrygaidd", Lydian: "Lydaidd",
  Mixolydian: "Mixolydaidd", Locrian: "Locriaidd" };
const modeName = (name) => tr(name, CY_MODES[name] ?? name);
// A key in short, for the phone's one line: "D" (major), "E min", "A dor", "G mix".
const SHORT_MODES = { major: "", minor: " min", Dorian: " dor", Mixolydian: " mix", Lydian: " lyd", Phrygian: " phr", Locrian: " loc" };
const shortKey = (pitch, mode) => `${keyNote(pitch, mode)}${SHORT_MODES[mode] ?? ""}`;
// The key a tune changes to part-way through (its first K: after the header's), or null.
const ABC_MODES = { "": "major", maj: "major", ion: "major", m: "minor", min: "minor", aeo: "minor", dor: "Dorian",
  mix: "Mixolydian", lyd: "Lydian", phr: "Phrygian", loc: "Locrian" };
function keyChange(tune) {
  const body = tune.abc.slice(tune.abc.search(/^K:/m) + 2);
  const k = body.match(/(?:^K:|\[K:)\s*([A-G])([#b]?)\s*([A-Za-z]*)/m);
  if (!k) return null;
  const pitch = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[k[1]] + (k[2] === "#" ? 1 : k[2] === "b" ? -1 : 0);
  const modeName = ABC_MODES[k[3].toLowerCase().slice(0, 3)] ?? (k[3].toLowerCase() === "m" ? "minor" : "major");
  return { pitch, modeName };
}
const keyLabel = (text) => tr(text, text.replace(/\b(major|minor|Dorian|Phrygian|Lydian|Mixolydian|Locrian)\b/g, (m) => CY_MODES[m]));
// A type of tune after a number, in Welsh ("96 jig"); in English the type's plural ("96 jigs").
const CY_TYPE = { Jig: "jig", "Jig naid": "jig naid", Polca: "polca", Walts: "walts", "Rîl": "rîl", Pibddawns: "pibddawns", Ymdaith: "ymdaith",
  Dawns: "dawns", Alaw: "alaw", "Cân": "cân", Carol: "carol", Other: "alaw arall" };
const typeName = (name) => (name === "Other" ? tr("Other", "Arall") : name);
// The same on the page: the types' names are Welsh in both languages, so marked as Welsh (for a screen reader).
const typeInWelsh = (name) => (name === "Other" ? typeName(name) : el("span", { lang: "cy" }, name));
// One tune of a type, in words: "hornpipe" in English, "pibddawns" in Welsh (build_site.py's TYPE_SINGULAR).
const EN_TYPE = { Jig: "jig", "Jig naid": "slip jig", Polca: "polka", Walts: "waltz", "Rîl": "reel", Pibddawns: "hornpipe", Ymdaith: "march",
  Dawns: "dance", Alaw: "air", "Cân": "song", Carol: "carol", Other: "tune" };
const typeWord = (name) => tr(EN_TYPE[name] ?? name.toLowerCase(), CY_TYPE[name] ?? name.toLowerCase());
// The Welsh type names, glossed in English wherever the English word differs: "Walts (waltz)",
// "Pibddawns (hornpipe)"; not Jig or Carol, which are the same.
const GLOSSED = new Set(Object.keys(EN_TYPE).filter((name) => name !== "Other" && EN_TYPE[name] !== name.toLowerCase()));

// ---- Small DOM helper ----------------------------------------------------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  // Every control shows what the app has chosen, so the browser mustn't fill them back in
  // as they were last time (gone back to a page, or a tab the phone had put away): the Repeat
  // menu said "The whole tune", while nothing was repeating. A control's own autocomplete stays.
  if (tag === "select" || tag === "input") node.setAttribute("autocomplete", "off");
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter((c) => c != null));
  // A link to another of the site's pages stays in the language chosen (cy/…).
  if (tag === "a" && node.hasAttribute("data-route") && node.hasAttribute("href")) node.setAttribute("href", here(node.getAttribute("href")));
  return node;
}

// ---- Search (same matching as the original Python app) --------------------

function normalize(text) {
  // Lowercase, strip accents and punctuation, e.g. "Frân" -> "fran".
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ").trim();
}

// difflib.SequenceMatcher(None, a, b).ratio(): matching characters found by
// taking the longest common substring and recursing on both sides of it.
function matched(a, alo, ahi, b, blo, bhi) {
  let best = 0, bi = alo, bj = blo;
  for (let i = alo; i < ahi; i++) {
    for (let j = blo; j < bhi; j++) {
      let k = 0;
      while (i + k < ahi && j + k < bhi && a[i + k] === b[j + k]) k++;
      if (k > best) { best = k; bi = i; bj = j; }
    }
  }
  if (!best) return 0;
  return best + matched(a, alo, bi, b, blo, bj) + matched(a, bi + best, ahi, b, bj + best, bhi);
}
function ratio(a, b) {
  return a.length + b.length ? (2 * matched(a, 0, a.length, b, 0, b.length)) / (a.length + b.length) : 1;
}

// "y", "yr" and "'r" (the), so "Helfa'r Sgwarnog" finds "Hel y Sgwarnog".
const ARTICLES = new Set(["y", "yr", "r", "the"]);
const words = (text) => {
  const all = text.split(/\s+/).filter(Boolean);
  const kept = all.filter((w) => !ARTICLES.has(w));
  return kept.length ? kept : all;
};

function score(query, tune) {
  // 2 for the exact name, 1 if the title has the query at the start of a word ("mon" finds "Mwynen Môn",
  // not "harmoni"), otherwise the average word-by-word similarity, so small typos
  // and other spellings ("trefalwdyn", "Risiart") still match.
  // Among those, the tune's own name before its other names ("pwt ar y bys" lists "Pwt ar y Bys"
  // before "Pibddawns Pwt ar y Bys", which is also called that), and a name that starts with
  // the query before one with a later word that does: "pont" lists "Pont Cleddau" before
  // "Cwicstep y Bontnewydd" (found by its other name, "The Pontnewydd Quickstep").
  // A name's "Y" or "The" at the start doesn't count: "car gwyllt" is "Y Car Gwyllt", before "Jig y Car Gwyllt".
  return Math.max(...tune.search.map((title, i) => titleScore(query, title, i)));
}
const bare = (text) => text.replace(/^(y|yr|the) /, "");
// i, u and y sound alike in Welsh (u and y as i, in the south), so a name spelt by ear
// is near its own: "pyby" is "Pibydd", "cymru" "Gymry". Only in the near spellings:
// after the articles are taken off, so "y" stays an article.
const vowels = (word) => word.replace(/[uy]/g, "i");
function titleScore(query, title, i) {
  if (title === query || bare(title) === bare(query)) return i ? 2 : 2.2;  // the exact name comes first, the tune's own before another's other name
  if (` ${title}`.includes(` ${query}`)) return 1 + (i ? 0 : 0.2) + (bare(title).startsWith(bare(query)) ? 0.1 : 0);
  const titleWords = words(title);
  const scores = words(query).map((q) => Math.max(0, ...titleWords.map((t) => Math.max(ratio(q, t), ratio(vowels(q), vowels(t))))));
  return (0.99 * scores.reduce((s, x) => s + x, 0)) / scores.length;
}

// The other name a search found a tune by, when it matched better than the tune's own, so
// the list says why it's there: "pontnewydd" finds Cwicstep y Bontnewydd (The Pontnewydd Quickstep).
// Not when its own name has the words typed too ("pwt ar y bys", Pibddawns Pwt ar y Bys).
function foundAs(group, query) {
  const q = searchQuery(query);
  if (!q) return null;
  const scores = group.search.map((title, i) => titleScore(q, title, i));
  const best = scores.indexOf(Math.max(...scores));
  return best > 0 && scores[0] < 1 ? group.titles[best] : null;
}

// The tunes a book or an arranger's name finds ("Blodau'r Grug", "Meurig"), with the credit
// that matched: every word typed starts a word of the credit (no near spellings: a name's
// near miss is a tune; a credit's would be dozens of them). In title order.
const CREDIT_LABELS = new Set(["Composer / arranger", "Book"]);
function creditSearch(query) {
  const typed = words(normalize(query));
  if (typed.join("").length < 3) return [];
  return state.groupList.flatMap((group) => {
    const credit = (group.credits ?? []).find(([, text]) => {
      const its = text.split(" ");
      return typed.every((w) => its.some((word) => word.startsWith(w)));
    });
    return credit ? [{ group, credit: credit[0] }] : [];
  });
}

// Everything a search finds, for the list under the box and the page of all of them
// (?page=search&q=…): names that have it, then books and arrangers (not tunes already
// found by name), then names spelt only a little like it: after either of those, just
// the three closest ("llwyn" isn't followed by every name with "wyn"), else all of them.
function searchAll(query) {
  const found = search(query);
  const named = found.close >= 0 ? found.slice(0, found.close) : found;
  const byName = new Set(named);
  const credited = creditSearch(query).filter(({ group }) => !byName.has(group));
  const close = found.close < 0 ? [] : found.slice(found.close, named.length || credited.length ? found.close + 3 : undefined);
  return { named, credited, close };
}
// The words a name is matched against: "Llwyn Onn version 2" is Llwyn Onn.
function searchQuery(query) {
  const typed = normalize(query);
  return typed.replace(/ (version|fersiwn) \d+$/, "") || typed;
}
// A to Z by name, a part in brackets after the rest: it's usually another version, so
// "Meillionen Meirionnydd" comes before "Meillionen (minor)".
const nameKey = (group) => group.search[0].replace(/ \(/g, " \uffff");
const byTitle = (a, b) => (nameKey(a) < nameKey(b) ? -1 : 1);
const SHOWN = 20;  // under the box; the rest on the page of all of them

function search(query) {
  // Tunes (groups of versions) whose names match; any version's titles count.
  // "Llwyn Onn version 2", as a tune's page names its versions, is Llwyn Onn; a folder's
  // name ("llwytcoed-version-3", even one renamed since: moved.json) is that tune, first.
  const typed = normalize(query);
  // Nothing typed: every tune. Only symbols or emoji (🎻, %): no name has those.
  if (!typed) return query.trim() ? Object.assign([], { close: -1 }) : state.groupList;
  const q = searchQuery(query);
  const slug = movedTo(typed.replace(/ /g, "-"));
  const own = state.groups.get(slug) ?? state.groups.get(state.bySlug.get(slug)?.group);
  const scored = state.groupList
    .map((tune) => [tune === own ? 3 : score(q, tune), tune])
    .filter(([s]) => s >= 0.7)
    .sort((x, y) => y[0] - x[0] || byTitle(x[1], y[1]));  // A to Z, as the list of all of them
  const found = scored.map(([, tune]) => tune);
  // Where the names only spelt a little like it start (after every name that has it): -1, none.
  found.close = scored.findIndex(([s]) => s < 1);
  return found;
}

// ---- Search by notes (any key) ------------------------------------------------------
// Tunes and queries become the steps between successive notes, in semitones; steps
// don't depend on the key. A repeated note typed twice ("A A") has to be repeated in
// the tune, but one left out needn't be: "F# A C" finds F# A A C too. Notes tapped on the
// keyboard (or typed with an octave, "G3") give exact steps, leaps included. Note
// names without an octave ("D E F#") are compared by the smaller way round
// (-5..+6 semitones), since people rarely know the octave of a tune they hum.

const LETTER_PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const MIN_NOTES = 4;
// Only a query's first MAX_NOTES notes are looked for: far more than finding a tune
// needs, and a whole tune pasted in (or a link with one) would take seconds a keystroke.
const MAX_NOTES = 30;
const KEYBOARD = { from: 55, to: 81 };  // G3 (fiddle's open G string) to A5
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function parseNotes(text) {
  // "D E F# G", "G3 A3", "Bb", "B♭", "^F" (ABC); a "b" straight after a letter is a flat.
  // Returns [{ pc, midi }], midi being null when no octave was given.
  const notes = [];
  for (const m of text.matchAll(/(\^|_|=)?([A-Ga-g])(#|♯|b|♭)?(\d)?/g)) {
    const alter = { "^": 1, "_": -1 }[m[1]] ?? { "#": 1, "♯": 1, b: -1, "♭": -1 }[m[3]] ?? 0;
    const semitone = LETTER_PITCH[m[2].toUpperCase()] + alter;
    notes.push({ pc: (semitone + 12) % 12, midi: m[4] === undefined ? null : 12 * (+m[4] + 1) + semitone });
  }
  return notes;
}

function collapse(values) { return values.filter((v, i) => i === 0 || v !== values[i - 1]); }

// One character per step, so matching is a plain string search.
function foldedSteps(pitchClasses) {
  let out = "";
  for (let i = 1; i < pitchClasses.length; i++) {
    let d = (pitchClasses[i] - pitchClasses[i - 1] + 12) % 12;
    if (d > 6) d -= 12;
    out += String.fromCharCode(70 + d);
  }
  return out;
}
function exactSteps(midis) {
  let out = "";
  for (let i = 1; i < midis.length; i++) out += String.fromCharCode(80 + midis[i] - midis[i - 1]);
  return out;
}

// A tune's melody: the MIDI pitches of its notes in written order (the top note of a
// chord), a tied note being one note held. Worked out from its ABC on first use, exactly as
// build_site.py's melody_string() does (tests/test_site.py checks every tune), rather
// than shipped in tunes.json.
const KEY_SHARPS = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, "F#": 6, "C#": 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7 };
const MODE_SHARPS = { "": 0, maj: 0, ion: 0, lyd: 1, mix: -1, dor: -2, m: -3, min: -3, aeo: -3, phr: -4, loc: -5 };
const ACCIDENTALS = { "^^": 2, "^": 1, "=": 0, "_": -1, "__": -2 };

function keySignature(key) {  // "DMix" -> { F: 1 }: the sharp (+1) or flat (-1) on each letter
  const m = key.trim().match(/^([A-G][#b]?)\s*([A-Za-z]*)/);
  if (!m || !(m[1] in KEY_SHARPS)) return {};
  const n = KEY_SHARPS[m[1]] + (MODE_SHARPS[m[2].slice(0, 3).toLowerCase()] ?? 0);
  const letters = n > 0 ? "FCGDAEB" : "BEADGCF";
  return Object.fromEntries([...letters.slice(0, Math.abs(n))].map((l) => [l, n > 0 ? 1 : -1]));
}

function musicLine(abc) {  // build_site.py's music(): the notes, from K: on, as one line
  const lines = abc.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("K:"));
  const body = (start < 0 ? [] : lines.slice(start))
    .map((line) => (line.startsWith("K:") ? `[K:${line.slice(2).trim()}]` : /^(%|[A-Za-z]:)/.test(line) ? null : line))
    .filter((line) => line != null).join(" ");
  return body.replace(/\{[^}]*\}|"[^"]*"|![^!\s]*!/g, " ").replace(/\[(?!K:)[A-Za-z]:[^\]]*\]/g, " ");
}

function melodyOf(tune) {
  if (tune.melody) return tune.melody;
  let signature = {};
  const bar = new Map();  // accidentals written earlier in this bar
  const pitch = (acc, letter, marks) => {
    const octave = (letter === letter.toLowerCase() ? 1 : 0) + (marks.match(/'/g)?.length ?? 0) - (marks.match(/,/g)?.length ?? 0);
    const name = letter.toUpperCase();
    if (acc) bar.set(`${name}${octave}`, ACCIDENTALS[acc]);
    const alter = bar.get(`${name}${octave}`) ?? signature[name] ?? 0;
    return 60 + 12 * octave + LETTER_PITCH[name] + alter;
  };
  const notes = [];
  let tie = false;  // the note before ends in a tie, "-"
  const token = /\[K:([^\]]*)\]|(?:\[([^\]|]*[A-Ga-g][^\]|]*)\]|(\^\^|\^|__|_|=)?([A-Ga-g])([,']*)|(\|))[\d/]*(\s*-)?/g;
  for (const m of musicLine(tune.abc).matchAll(token)) {
    if (m[1] != null) { signature = keySignature(m[1]); bar.clear(); continue; }
    if (m[6]) { bar.clear(); continue; }
    const p = m[2] != null
      ? Math.max(...[...m[2].matchAll(/(\^\^|\^|__|_|=)?([A-Ga-g])([,']*)/g)].map((n) => pitch(n[1], n[2], n[3])))
      : pitch(m[3], m[4], m[5]);
    if (!(tie && notes.at(-1) === p)) notes.push(p);  // a tied note is the one before, held
    tie = m[7] != null;
  }
  tune.melody = notes;
  return tune.melody;
}

// The steps through a tune, with its repeated notes (each a step of 0) or without, and
// where the melody starts after its lead-in in each.
function tuneSteps(tune) {
  if (tune.steps) return tune.steps;
  const midis = melodyOf(tune);
  const classes = midis.map((m) => m % 12);
  // Notes before the lead-in's end that aren't a repeat of the one before.
  const changes = midis.slice(1, tune.lead + 1).filter((m, i) => m !== midis[i]).length;
  tune.steps = {
    repeats: { exact: exactSteps(midis), folded: foldedSteps(classes), lead: tune.lead },
    collapsed: { exact: exactSteps(collapse(midis)), folded: foldedSteps(collapse(classes)), lead: changes },
  };
  return tune.steps;
}

// The query's steps as a pattern. A repeated note it has must be in the tune; when it
// has some, the tune's other repeated notes may have been left out of it.
function stepsPattern(query, repeats, octaves) {
  const zero = String.fromCharCode(octaves ? 80 : 70);
  const hex = (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`;
  return [...query].map((c) => (c === zero || !repeats ? hex(c) : `${hex(zero)}*${hex(c)}`)).join("");
}

// Lead-ins (pick-ups) are handled both ways round. A tune's own lead-in is known
// (tune.lead: where its melody starts after it, worked out in build_site.py), so a
// query matches the start of a tune from its first note or from just after its
// lead-in. And the query's first one to three notes may be a lead-in the tune doesn't
// have (or has differently): they're tried without, when enough notes are left.
const LEAD_TRIES = 3;       // query notes that may be dropped as a lead-in
const MIN_AFTER_LEAD = 5;   // notes that must be left after dropping them (a repeat not counting)
// Close matches: tunes without the notes exactly are ranked by how many notes are
// different (wrong, missing or extra; editDistance), counting one more if the
// passage isn't at the start. Those within CLOSE_SHARE of the query's notes are
// listed after the exact matches, and the nearest are added until there are at
// least NEAREST suggestions, so there's always somewhere to look.
const CLOSE_SHARE = 0.25;
const NEAREST = 5;

function editDistance(query, steps, fromStart, octaves) {
  // How many notes must change (be replaced, added or left out) to turn the query
  // into a stretch of the tune: one starting at its first step if fromStart, else
  // anywhere. Worked on steps, so the key doesn't matter: a wrong note in the middle
  // changes two steps but keeps their total (into it and out of it), a missing note
  // is one step where the tune has two with the same total, an extra note the
  // reverse; each of these, and a wrong first or last note (one step), costs 1.
  const base = octaves ? 80 : 70;
  const v = (str, k) => str.charCodeAt(k) - base;
  const same = (a, b) => (octaves ? a === b : (((a - b) % 12) + 12) % 12 === 0);
  const n = steps.length;
  const rows = [Array.from({ length: n + 1 }, (_, j) => (fromStart ? j : 0))];
  for (let i = 1; i <= query.length; i++) {
    const row = [i];
    for (let j = 1; j <= n; j++) {
      let best = Math.min(
        rows[i - 1][j - 1] + (query[i - 1] === steps[j - 1] ? 0 : 1),  // step kept or replaced
        rows[i - 1][j] + 1, row[j - 1] + 1);                           // step added or left out
      const q2 = i >= 2 ? v(query, i - 2) + v(query, i - 1) : null;
      const t2 = j >= 2 ? v(steps, j - 2) + v(steps, j - 1) : null;
      if (q2 !== null && t2 !== null && same(q2, t2)) best = Math.min(best, rows[i - 2][j - 2] + 1);  // a wrong note
      if (t2 !== null && same(v(query, i - 1), t2)) best = Math.min(best, rows[i - 1][j - 2] + 1);     // a note missed
      if (q2 !== null && same(q2, v(steps, j - 1))) best = Math.min(best, rows[i - 2][j - 1] + 1);     // an extra note
      row[j] = best;
    }
    rows.push(row);
  }
  return Math.min(...rows[query.length]);
}

function searchByNotes(text) {
  const notes = parseNotes(text.slice(0, MAX_NOTES * 8)).slice(0, MAX_NOTES);
  const octaves = notes.length > 0 && notes.every((n) => n.midi !== null);
  const values = notes.map((n) => (octaves ? n.midi : n.pc));
  if (collapse(values).length < MIN_NOTES) return null;
  const query = octaves ? exactSteps(values) : foldedSteps(values);
  // Repeated notes count when the query has them; without, the tunes' are left out too.
  const repeats = query.includes(String.fromCharCode(octaves ? 80 : 70));
  // The query, then the query without its first 1, 2, 3 notes (a step fewer each).
  const trimmed = [];
  for (let drop = 1; drop <= LEAD_TRIES && collapse(values.slice(drop)).length >= MIN_AFTER_LEAD; drop++) trimmed.push(query.slice(drop));
  const results = [], close = [];
  const patterns = new Map([query, ...trimmed].map((q) => [q, new RegExp(stepsPattern(q, repeats, octaves), "y")]));
  const startsAt = (q, steps, i) => { const re = patterns.get(q); re.lastIndex = i; return re.test(steps); };
  const inTune = new RegExp(patterns.get(query).source);
  for (const tune of state.data.tunes) {
    const way = tuneSteps(tune)[repeats ? "repeats" : "collapsed"];
    const steps = way[octaves ? "exact" : "folded"];
    const starts = new Set([0, way.lead]);  // with and without the tune's lead-in
    const atStart = (q) => [...starts].find((i) => startsAt(q, steps, i));
    let score = 0, where = 0, how = "";
    if (atStart(query) !== undefined) {
      [score, how] = [6, "start"];
    } else if (trimmed.some((q) => atStart(q) !== undefined)) {
      [score, how] = [5, "lead"];
    } else {
      const at = steps.search(inTune);
      if (at >= 0) [score, where, how] = at <= 2 ? [4, at, "start"] : [3, at, "later"];
    }
    if (score) { results.push({ tune, score, where, how }); continue; }
    // Not a match: how close is it? Near the start (with or without the tune's
    // lead-in) counts a note less than further in.
    const fromStart = Math.min(...[...starts].map((i) =>
      editDistance(query, steps.slice(i, i + query.length + 4), true, octaves)));
    const anywhere = editDistance(query, steps, false, octaves);
    const atStartToo = fromStart <= anywhere + 1;
    const off = atStartToo ? fromStart : anywhere;
    close.push({ tune, score: 0, where: atStartToo ? off : off + 1, close: true, how: "close", off, nearStart: atStartToo });
  }
  const byRank = (a, b) => b.score - a.score || a.where - b.where || (normalize(a.tune.title) < normalize(b.tune.title) ? -1 : 1);
  // One entry per tune: its best-matching version.
  const seen = new Set();
  const best = (list) => list.sort(byRank).filter((r) => !seen.has(r.tune.group) && seen.add(r.tune.group));
  const found = best(results);
  const limit = Math.max(1, Math.round((query.length + 1) * CLOSE_SHARE));
  close.sort(byRank);
  const near = best(close.filter((r) => r.where <= limit));
  // Too few? Add the nearest of the rest (labelled as such) up to NEAREST.
  const more = best(close.filter((r) => r.where > limit)).slice(0, Math.max(0, NEAREST - found.length - near.length))
    .map((r) => ({ ...r, how: "nearest" }));
  return [...found, ...near, ...more];
}

// How a result matches, in words: "starts like this", "close: 2 notes different", ….
function matchText({ how, off, nearStart }) {
  if (how === "start") return tr("starts like this", "yn dechrau fel hyn");
  if (how === "lead") return tr("starts like this, after a different lead-in", "yn dechrau fel hyn, ar ôl nodau arwain gwahanol");
  if (how === "later") return tr("later in the tune", "yn nes ymlaen yn yr alaw");
  const word = how === "close" ? tr("close", "agos") : tr("nearest", "agosaf");
  return tr(`${word}: ${off} note${off > 1 ? "s" : ""} different${nearStart ? ", near the start" : ""}`,
    `${word}: ${off} nodyn yn wahanol${nearStart ? ", ger y dechrau" : ""}`);
}

function playNote(midi) {
  // Sound one keyboard note with the same piano (and volume) as the player: short
  // (1/8 of a 2 s bar = 250 ms) with a quick 60 ms fade instead of abcjs's 200 ms,
  // and stopping the previous key's note, so taps don't ring into each other.
  state.keyNote?.stop();
  soundPlayed();
  const sequence = new ABCJS.synth.SynthSequence();
  const track = sequence.addTrack();
  sequence.setInstrument(track, 0);
  sequence.appendNote(track, midi, 1 / 8, 100);
  const synth = new ABCJS.synth.CreateSynth();
  state.keyNote = synth;
  synth.init({ sequence, millisecondsPerMeasure: 2000, options: { ...AUDIO_PARAMS, fadeLength: 60 } })
    .then(() => synth.prime())
    .then(() => { if (state.keyNote === synth) synth.start(); })  // skip if another key came first
    .catch(() => {});
}

function keyboard(onPress) {
  // A piano keyboard from G3 to A5: white keys in a row, black keys laid over them.
  const whites = [], blacks = [];
  for (let midi = KEYBOARD.from; midi <= KEYBOARD.to; midi++) {
    const name = NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
    const key = el("button", {
      type: "button", "aria-label": name.replace("#", tr(" sharp ", " llon ")), title: name.replace("#", "♯"), "data-midi": midi,
      onclick: () => { playNote(midi); onPress(name); },
    });
    if (name.includes("#")) {
      key.className = "key black";
      key.style.left = `calc(${whites.length} * var(--white) - var(--black) / 2)`;
      blacks.push(key);
    } else {
      key.className = `key white${name.startsWith("C") ? " c" : ""}`;
      key.append(el("span", {}, name.startsWith("C") ? name : name[0]));  // label C's with their octave
      whites.push(key);
    }
  }
  // In pitch order (G3, G♯3, A3, …), for Tab and screen readers; the black keys are placed over the white ones.
  const keys = [...whites, ...blacks].sort((a, b) => a.dataset.midi - b.dataset.midi);
  return el("div", { class: "piano", role: "group", "aria-label": tr("Piano keyboard, G3 to A5", "Bysellfwrdd piano, G3 i A5"), style: `--whites: ${whites.length}` },
    keys);
}

// ---- Listening: find a tune by playing it to the microphone ------------------------------
// For a fiddle, whistle, flute or guitar played in tune: the pitch of the last ~45 ms
// (two periods of a guitar's low E) is measured on every screen frame (the YIN
// method, below), rounded to the nearest semitone, and a pitch held for LISTEN.hold
// ms counts as a note, so even reel-speed notes (~120 ms) are caught. Notes are
// passed on without their octave ("G A B"), so the search compares them the "any
// octave" way: a note heard an octave out doesn't matter. Nothing is
// recorded or sent anywhere; it all happens on the device.

const LISTEN = {
  hold: 45,          // ms a pitch must last to count as a note
  silence: 2500,     // ms of quiet (after some notes) before it stops by itself
  maxTime: 30000,    // ms before it stops anyway
  minLevel: 0.01,    // RMS below this is silence
  minHz: 70, maxHz: 1800,  // below a guitar's low E (82 Hz) to a whistle's top notes
};

function detectPitch(samples, sampleRate) {
  // YIN (de Cheveigné & Kawahara, 2002): the period is the smallest lag at which
  // the signal looks most like a copy of itself. Returns Hz, or null if unpitched.
  let power = 0;
  for (const x of samples) power += x * x;
  if (Math.sqrt(power / samples.length) < LISTEN.minLevel) return null;
  const minLag = Math.floor(sampleRate / LISTEN.maxHz);
  const maxLag = Math.min(Math.ceil(sampleRate / LISTEN.minHz), samples.length >> 1);
  const width = samples.length - maxLag;
  const d = new Float32Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < width; i++) { const diff = samples[i] - samples[i + lag]; sum += diff * diff; }
    d[lag] = sum;
  }
  // Cumulative mean normalised difference; the first dip below the threshold wins,
  // which avoids picking a multiple of the period (an octave too low).
  const norm = new Float32Array(maxLag + 1).fill(1);
  let running = 0;
  for (let t = 1; t <= maxLag; t++) {
    running += d[t];
    if (running) norm[t] = (d[t] * t) / running;
  }
  let lag = minLag;
  while (lag <= maxLag && norm[lag] >= 0.15) lag++;
  if (lag > maxLag) return null;
  while (lag < maxLag && norm[lag + 1] < norm[lag]) lag++;  // down to the bottom of the dip
  // Parabolic interpolation between neighbouring lags, for a finer period.
  const [a, b, c] = [norm[lag - 1], norm[lag], norm[lag + 1] ?? norm[lag]];
  const shift = (a - c) / (2 * (a - 2 * b + c)) || 0;
  return sampleRate / (lag + Math.max(-1, Math.min(1, shift)));
}

// The microphone's sound reaches the page through an AudioWorklet, every bit of it in
// order however busy the page is (a slow phone, a background tab), and is timed by the
// sound's own clock: a short note at reel speed isn't missed between two screen redraws.
// Where there's no AudioWorklet, the sound is looked at once a redraw instead.
const TAP = `registerProcessor("y-sesiwn-tap", class extends AudioWorkletProcessor {
  process(inputs) { const sound = inputs[0]?.[0]; if (sound) this.port.postMessage(sound.slice(0)); return true; }
});`;
const LISTEN_STEP = 1024;  // samples between two looks (about 21 ms)

async function startListening({ onNote, onHear, onStop }) {
  stopListening();
  if ("audioSession" in navigator) navigator.audioSession.type = "play-and-record";  // iPhone: allow the mic
  // Made before the permission prompt, while the tap that started this still counts
  // as the user's go-ahead for sound; otherwise some browsers start it suspended.
  const context = new AudioContext();
  // Until the microphone is allowed, leaving the page (stopListening) cancels it.
  let cancelled = false;
  const pending = { stop(reason) { cancelled = true; if (state.listening === pending) state.listening = null; onStop(reason); } };
  state.listening = pending;
  // Raw sound: phone "voice" processing (echo and noise cancelling, level control) warps notes.
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (error) {
    if (state.listening === pending) state.listening = null;
    context.close().catch(() => {});
    if ("audioSession" in navigator) navigator.audioSession.type = "playback";
    throw error;
  }
  if (cancelled) {
    stream.getTracks().forEach((t) => t.stop());
    context.close().catch(() => {});
    if ("audioSession" in navigator) navigator.audioSession.type = "playback";
    return;
  }
  await context.resume().catch(() => {});
  const source = context.createMediaStreamSource(stream);
  const samples = new Float32Array(2048);  // ~45 ms of sound: two periods of the lowest note
  let candidate = null, since = 0, last = null, lastSound = 0, heardAny = false, frame = 0, tap = null;
  const listening = {
    stop(reason) {
      cancelAnimationFrame(frame);
      if (tap) tap.port.onmessage = null;
      stream.getTracks().forEach((t) => t.stop());
      context.close().catch(() => {});
      if ("audioSession" in navigator) navigator.audioSession.type = "playback";
      if (state.listening === listening) state.listening = null;
      onStop(reason);
    },
  };
  state.listening = listening;
  // One look at the last 45 ms of sound, at time now (ms since listening started).
  const look = (now) => {
    const hz = detectPitch(samples, context.sampleRate);
    const midi = hz ? Math.round(69 + 12 * Math.log2(hz / 440)) : null;
    if (midi !== candidate) { candidate = midi; since = now; }
    if (midi !== null) lastSound = now;
    onHear(midi);
    if (midi !== null && now - since >= LISTEN.hold && midi !== last) {
      last = midi;
      heardAny = true;
      onNote(midi);
    }
    if (midi === null && now - since > 150) last = null;  // a gap: the same note may come again
    if ((heardAny && now - lastSound > LISTEN.silence) || now > LISTEN.maxTime) listening.stop("done");
  };
  try {
    await context.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: "text/javascript" })));
    if (state.listening !== listening) return;  // stopped meanwhile
    tap = new AudioWorkletNode(context, "y-sesiwn-tap");
    const silent = context.createGain();
    silent.gain.value = 0;  // the worklet needs pulling by the speakers to run, but nothing is played
    source.connect(tap).connect(silent).connect(context.destination);
    let total = 0, untilLook = LISTEN_STEP;
    tap.port.onmessage = ({ data }) => {
      samples.copyWithin(0, data.length);
      samples.set(data, samples.length - data.length);
      total += data.length;
      untilLook -= data.length;
      if (untilLook <= 0 && total >= samples.length && state.listening === listening) {
        untilLook += LISTEN_STEP;
        look((total / context.sampleRate) * 1000);
      }
    };
  } catch {
    // No AudioWorklet (older browsers): look at the sound once a screen redraw.
    tap = null;
    if (state.listening !== listening) return;  // stopped meanwhile
    const analyser = context.createAnalyser();
    analyser.fftSize = samples.length;
    source.connect(analyser);
    const started = performance.now();
    const tick = (now) => {
      frame = requestAnimationFrame(tick);
      analyser.getFloatTimeDomainData(samples);
      look(now - started);
    };
    frame = requestAnimationFrame(tick);
  }
}

function stopListening() {
  state.listening?.stop("left");
}

const micIcon = () => svg("svg", { viewBox: "0 0 24 24", class: "mic-icon", "aria-hidden": "true" },
  svg("rect", { x: 9, y: 3, width: 6, height: 11, rx: 3, fill: "currentColor" }),
  svg("path", { d: "M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7", fill: "none", stroke: "currentColor",
    "stroke-width": 1.8, "stroke-linecap": "round" }));
// Play and stop, drawn to sit with the microphone: a rounded triangle and square.
const playIcon = () => svg("svg", { viewBox: "0 0 24 24", class: "play-icon", "aria-hidden": "true" },
  svg("path", { d: "M8 5.5v13l10.5-6.5z", fill: "currentColor", stroke: "currentColor", "stroke-width": 1.8, "stroke-linejoin": "round" }));
const stopIcon = () => svg("svg", { viewBox: "0 0 24 24", class: "stop-icon", "aria-hidden": "true" },
  svg("rect", { x: 6.5, y: 6.5, width: 11, height: 11, rx: 1.5, fill: "currentColor" }));
const canListen = () => !!navigator.mediaDevices?.getUserMedia && "AudioContext" in window;

// ---- The notes page: find a tune by its notes (?page=notes&q=D E F# G A) ----------

const PREVIEWS = 5;  // results shown with their opening bars

// A small round Play button for some drawn music (an opening, a tune in a set): while it
// plays it's a stop button. One sound at a time: another button, a key of the keyboard or
// leaving the page stops it, and so does another app's sound (audioFocus). label(playing)
// names it for a screen reader; title, on the phone's lock screen. The tune alone, as its
// page plays it unless asked otherwise (abcjs's own chords drown it), swung if it's kept so.
// times() says how many times through (Infinity: until it's stopped); once, unless given.
function playButton(music, label, tune, times = () => 1) {
  const title = tune.base;
  const button = el("button", { type: "button", class: "preview-play", "aria-label": label(false), "data-playing": "false" }, playIcon());
  let playing = null;
  const done = () => {
    if (audioFocus.playing && playing && audioFocus.by === playing) audioFocus.hold(false);
    playing = null;
    button.replaceChildren(playIcon());
    button.dataset.playing = "false";
    button.setAttribute("aria-label", label(false));
  };
  button.onclick = () => {
    if (playing) { playing.stop(); return; }
    const visualObj = music();
    if (!visualObj) return;
    state.keyNote?.stop();
    const synth = new ABCJS.synth.CreateSynth();
    let timer = 0;
    // A handle, not the synth's own stop, which abcjs also calls while priming.
    const sound = { stop() { clearTimeout(timer); synth.stop(); if (playing === sound) done(); } };
    state.keyNote = sound;
    soundPlayed();
    playing = sound;
    button.replaceChildren(stopIcon());
    button.dataset.playing = "true";
    button.setAttribute("aria-label", label(true));
    const options = { ...AUDIO_PARAMS, chordsOff: true, ...(canSwing(tune) && keptSettings(tune).swing ? { swing: SWING } : {}) };
    synth.init({ visualObj, options }).then(() => synth.prime()).then(({ duration }) => {
      if (state.keyNote !== sound || playing !== sound) return;
      synth.start();
      // Another app's sound stops it, as it does a tune's; the lock screen's play starts it again.
      audioFocus.hold(true, title, sound, () => { if (button.isConnected && !playing) button.click(); });
      let round = 1;
      const end = () => {
        if (playing !== sound) return;
        if (round >= times()) { done(); return; }
        round += 1;
        synth.start();
        timer = setTimeout(end, duration * 1000);
      };
      timer = setTimeout(end, duration * 1000 + (times() > 1 ? 0 : 200));
    }).catch(() => { if (playing === sound) done(); });
  };
  return button;
}

// The opening of a tune: its header and first line of music (on a phone, its first four
// bars), ready to draw. Enough to recognise it by eye or by ear.
function openingAbc(tune) {
  const lines = tune.abc.split("\n");
  const k = lines.findIndex((l) => l.startsWith("K:"));
  const head = lines.slice(0, k + 1).filter((l) => /^[XMLK]:/.test(l));
  let first = lines.slice(k + 1).find((l) => l.trim() && !/^(%|[A-Za-z]:)/.test(l)) ?? "";
  // On a phone, its first four bars: a whole line squeezed into its width is too small to read.
  if (matchMedia("(max-width: 800px)").matches) {
    first = first.replace(/^\s*\|*:?/, "").match(/^(?:[^|]*?(?:\|+:?|:\|+\d?|\|\d)){1,4}/)?.[0] ?? first;
  }
  return setTempo([...head, first.replace(/\s*(:\||\|)?\s*$/, " |]")].join("\n"), tune.beat, tune.bpm);
}

// The opening, as a small score with a play button (chords hidden).
function tunePreview(tune) {
  const abc = openingAbc(tune);
  const paper = el("div", { class: "preview-score hide-chords" });
  let visualObj = null;
  const button = playButton(() => visualObj, (playing) => playing
    ? tr(`Stop the opening of ${tune.base}`, `Stopio dechrau ${tune.base}`)
    : tr(`Play the opening of ${tune.base}`, `Chwarae dechrau ${tune.base}`), tune);
  const box = el("div", { class: "preview" }, button, paper);
  requestAnimationFrame(() => { visualObj = drawOpening(paper, abc); });
  return box;
}

function drawOpening(paper, abc) {
  // On a phone, drawn at the box's own width (not drawn wide and shrunk), so the notes are full size.
  const narrow = matchMedia("(max-width: 800px)").matches && paper.clientWidth > 0;
  const visualObj = ABCJS.renderAbc(paper, abc, { responsive: "resize", paddingtop: 0, paddingbottom: 0, add_classes: true, format: SCORE_FORMAT,
    ...(narrow ? { staffwidth: Math.max(180, paper.clientWidth - 24) } : {}) })[0];
  nameScore(paper);
  return visualObj;
}

function renderNotesPage(main) {
  document.title = tr("Find a tune by its notes · Y Sesiwn", "Canfod alaw o'i nodau · Y Sesiwn");
  const autoListen = state.autoListen;
  state.autoListen = false;
  const how = state.lang === "cy" ? [
    ["Mae ", el("strong", {}, "Chwaraewch hi i mi"), " yn gwrando ar ffidil, chwisl, ffliwt neu gitâr drwy'ch meicroffon ",
      "ac yn ysgrifennu'r nodau wrth i chi chwarae (dyw e ddim yn gweithio i hymian). Does dim yn cael ei recordio na'i anfon i unman."],
    ["Mae chwech i wyth nodyn fel arfer yn ddigon. Gallwch adael nodau arwain alaw allan, neu eu chwarae; ",
      "y naill ffordd neu'r llall, caiff ei chanfod."],
    ["Mae nodyn sy'n cael ei ailadrodd (A A) yn cyfrif os ydych chi'n ei deipio ddwywaith, ond does dim rhaid: ",
      "mae F# A C yn canfod F# A A C hefyd."],
    ["Mae nodyn anghywir, coll neu ychwanegol yn dal i ganfod yr alaw, ymhlith y cyfatebiaethau ", el("em", {}, "agos"),
      ". Os nad oes dim yn cyfateb, dangosir yr alawon agosaf."],
    ["Mae cyfeiriad y dudalen hon yn cadw'ch nodau, felly gallwch roi nod tudalen ar chwiliad neu ei anfon at rywun."],
  ] : [
    [el("strong", {}, "Play it to me"), " listens to a fiddle, whistle, flute or guitar through your ",
      "microphone and writes down the notes as you play (it doesn't work for humming). Nothing is recorded or sent anywhere."],
    ["Six to eight notes is usually plenty. A tune's lead-in notes can be left out, or played; ",
      "either way it's found."],
    ["A repeated note (A A) counts if you type it twice, but needn't be: F# A C finds F# A A C too."],
    ["A wrong, missing or extra note still finds the tune, among the ", el("em", {}, "close"),
      " matches. If nothing matches, the nearest tunes are shown."],
    ["The address of this page keeps your notes, so you can bookmark a search or send it to someone."],
  ];
  main.replaceChildren(
    el("h1", {}, tr("Find a tune by its notes", "Canfod alaw o'i nodau")),
    el("p", { class: "lead" }, tr("Know how a tune goes but not what it's called? Play its first few notes on your "
      + "instrument, tap them on the keyboard or type them, in any key or octave.",
      "Gwybod sut mae alaw'n mynd ond nid beth yw ei henw? Chwaraewch ei hychydig nodau cyntaf ar eich offeryn, "
      + "tapiwch nhw ar y bysellfwrdd neu deipiwch nhw, mewn unrhyw gywair neu wythfed.")),
    notesSearch({ autoListen }),
    el("section", { class: "guide notes-how" },
      el("h2", { class: "section-heading" }, tr("How it works", "Sut mae'n gweithio")),
      el("ul", {}, how.map((parts) => el("li", {}, parts)))));
}

function notesSearch({ autoListen = false } = {}) {
  const input = el("input", {
    id: "notes-search", type: "text", autocomplete: "off", spellcheck: "false", maxlength: MAX_NOTES * 8,
    placeholder: tr("e.g. D E F# G A (any key)", "e.e. D E F# G A (unrhyw gywair)"), "aria-describedby": "notes-help",
    value: new URLSearchParams(location.search).get("q") ?? "",
  });
  // Only the count is read out as the notes change, not the whole list each time.
  const results = el("ol", { class: "notes-results" });
  const help = el("p", { id: "notes-help", class: "caption", "aria-live": "polite" });
  const plural = (n) => `${n} tune${n > 1 ? "s" : ""}`;
  const update = () => {
    // The notes are kept in the address, so a search can be bookmarked or shared.
    const q = input.value.trim();
    history.replaceState(null, "", here(pageUrl("notes") + (q ? `?q=${encodeURIComponent(q)}` : "")));
    const found = searchByNotes(input.value);
    if (!found) {
      const n = collapse(parseNotes(input.value).map((x) => x.midi ?? x.pc)).length;
      help.textContent = n
        ? tr(`Keep going: ${MIN_NOTES - n} more note${MIN_NOTES - n > 1 ? "s" : ""}.`, `Daliwch ati: ${MIN_NOTES - n} nodyn arall.`)
        : "";
      results.replaceChildren();
      return;
    }
    const exact = found.filter((r) => !r.close).length;
    const closeOnes = found.filter((r) => r.how === "close").length;
    const many = found.length > 12;
    // More than 12 that match as well as each other (the same way, at the same place) aren't
    // "the best 12": they're 12 of them, in alphabetical order, and it says so.
    const tied = many && ["score", "where", "how"].every((k) => found[11][k] === found[12][k]);
    help.textContent = state.lang === "cy"
      ? exact
        ? `${exact} alaw gyda'r nodau hyn${closeOnes ? `, yna ${closeOnes} sy'n agos atynt` : ""}${many ? tied
          ? " (dyma 12 ohonynt, yn nhrefn yr wyddor; ychwanegwch nodau i gyfyngu)" : " (yn dangos y 12 gorau; ychwanegwch nodau i gyfyngu)" : ""}.`
        : closeOnes
          ? `Dim alawon gyda'r union nodau hyn, ond ${closeOnes} sy'n agos atynt${many ? tied ? " (dyma 12 ohonynt, yn nhrefn yr wyddor)" : " (yn dangos y 12 agosaf)" : ""}.`
          : "Dim alawon gyda'r nodau hyn, nac yn agos atynt. Dyma'r agosaf; gwiriwch nodyn neu ddau, neu rhowch gynnig ar lai o nodau."
      : exact
        ? `${plural(exact)} with these notes${closeOnes ? `, then ${plural(closeOnes)} close to them` : ""}${many ? tied
          ? " (here are 12 of them, A to Z; add notes to narrow it down)" : " (showing the best 12; add notes to narrow it down)" : ""}.`
        : closeOnes
          ? `No tunes with exactly these notes, but ${plural(closeOnes)} close to them${many ? tied ? " (here are 12 of them, A to Z)" : " (showing the closest 12)" : ""}.`
          : "No tunes with these notes, or close to them. These are the nearest; check a note or two, or try fewer notes.";
    // No previews while listening: drawing them would hold up the listening and miss
    // notes. They're drawn when it stops.
    const previews = state.listening ? 0 : PREVIEWS;
    results.replaceChildren(...found.slice(0, 12).map((result, i) => {
      const { tune } = result;
      const several = state.groups.get(tune.group).versions.length > 1;
      return el("li", {},
        el("a", { href: tuneUrl(tune.group, tune.version), "data-route": true }, tuneName(tune.group, tune.base)),
        // "starts like this" is what the line above already says; only a different match is labelled.
        el("span", { class: "caption" }, [several ? tr(` (version ${tune.shown})`, ` (fersiwn ${tune.shown})`) : "",
          result.how === "start" ? "" : ` · ${matchText(result)}`].join("")),
        i < previews ? tunePreview(tune) : null);
    }));
  };
  input.addEventListener("input", update);
  const press = (name) => { input.value = `${input.value.trimEnd()} ${name}`.trimStart(); update(); };
  const piano = keyboard(press);
  const listenStatus = el("p", { class: "listen-status", "aria-live": "polite", hidden: true });
  const listenButton = el("button", { type: "button", class: "listen", onclick: () => toggleListening() });
  const showListening = (on) => {
    listenButton.replaceChildren(on ? stopIcon() : micIcon(), on ? tr(" Stop listening", " Stopio gwrando") : tr(" Play it to me", " Chwaraewch hi i mi"));
    listenButton.classList.toggle("on", on);
  };
  const light = (midi) => {
    // The heard note's key, or (if it's outside the keyboard) the same note in range.
    piano.querySelectorAll(".heard").forEach((k) => k.classList.remove("heard"));
    if (midi === null) return;
    let m = midi;
    while (m < KEYBOARD.from) m += 12;
    while (m > KEYBOARD.to) m -= 12;
    piano.querySelector(`[data-midi="${m}"]`)?.classList.add("heard");
  };
  const toggleListening = async () => {
    if (state.listening) { state.listening.stop("stopped"); return; }
    input.value = ""; update();
    showListening(true);
    listenStatus.hidden = false;
    listenStatus.textContent = tr("Listening… play the first few notes of the tune on your instrument.",
      "Yn gwrando… chwaraewch ychydig nodau cyntaf yr alaw ar eich offeryn.");
    try {
      await startListening({
        onNote: (midi) => { press(NOTE_NAMES[midi % 12]); },
        onHear: light,
        onStop: (reason) => {
          showListening(false);
          light(null);
          if (reason !== "left") update();  // now with the previews
          listenStatus.textContent = reason === "done" && input.value
            ? tr("Stopped listening. Play it again, or add notes on the keyboard.",
              "Wedi stopio gwrando. Chwaraewch hi eto, neu ychwanegwch nodau ar y bysellfwrdd.") : "";
          listenStatus.hidden = !listenStatus.textContent;
        },
      });
    } catch (error) {
      showListening(false);
      listenStatus.textContent = error.name === "NotAllowedError"
        ? tr("The microphone isn't allowed. Allow it for this site in your browser's settings, then try again.",
          "Dyw'r meicroffon ddim wedi'i ganiatáu. Caniatewch ef i'r wefan hon yng ngosodiadau eich porwr, yna rhowch gynnig arall arni.")
        : tr("Couldn't use the microphone on this device.", "Methu defnyddio'r meicroffon ar y ddyfais hon.");
    }
  };
  showListening(false);
  const edit = el("div", { class: "note-edit" },
    el("button", { type: "button", "aria-label": tr("Delete last note", "Dileu'r nodyn olaf"), onclick: () => {
      input.value = input.value.trimEnd().replace(/\s*\S+$/, ""); update(); } }, tr("Delete", "Dileu")),
    el("button", { type: "button", onclick: () => { input.value = ""; update(); } }, tr("Clear", "Clirio")));
  update();
  // From the home page's "Play it to me": start listening straight away.
  if (autoListen && canListen()) toggleListening();
  return el("section", { class: "notes-search", id: "find-by-notes" },
    el("label", { for: "notes-search", class: "visually-hidden" }, tr("First notes of the tune", "Nodau cyntaf yr alaw")),
    canListen() ? listenButton : null,
    input, el("div", { class: "piano-wrap" }, piano), edit, listenStatus, help, results);
}

// ---- Routing ----------------------------------------------------------------

// A tune's own page: a real one (build_site.py writes it, for link previews and search
// engines), which the app shows like any other.
// A tune's name, marked as Welsh or English so screen readers say it in the right voice
// (whichever language the page is in). The Welsh names are those with a pronunciation in
// pronunciation.json; the rest are English ("Gower Reel").
// (lang: the name's language as the data with it says, where tunes.json may not be in yet: the archive's.)
const nameLang = (group) => (state.data?.say?.[group] ? "cy" : "en");
const tuneName = (group, text, lang) => el("span", { lang: lang ?? nameLang(group) }, text);

// A version's link names it (?v=, by its own number) unless it's the one shown first.
function tuneUrl(group, version) {
  const first = state.groups.get(group)?.versions[0];
  return `alaw/${encodeURIComponent(group)}/${version && version !== first?.version ? `?v=${version}` : ""}`;
}

// A tune's link with the key and tempo chosen on its page, so "the jig in A, slowly" can
// be shared: alaw/glandyfi/?key=A&tempo=80 (the key by name, in the tune's own mode); and
// on its page, the holes or tabs shown (&tab=whistle-D), so a class is sent the tune with them.
function tuneLink(group, tune, settings, tab = "none") {
  const query = new URLSearchParams();
  if (tune !== group.versions[0]) query.set("v", tune.version);
  if ((settings?.transpose || settings?.keyAlways) && tune.key) query.set("key", keyNote(tune.key.pitch + settings.transpose, tune.key.modeName));
  if (settings?.bpm && settings.bpm !== tune.bpm) query.set("tempo", settings.bpm);  // "learn it at 70"
  if (tab !== "none") query.set("tab", tab);
  return `alaw/${encodeURIComponent(group.slug)}/${query.size ? `?${query}` : ""}`;
}

// ?key=A (or A#, Bb, Bs for B sharp…): the shift in semitones, nearest way (-5 … +6).
// The tune keeps its own mode, so a key typed with one (Am, F#m, Gmaj) is read by its note.
function keyShift(tune, name) {
  const m = /^([A-Ga-g])(#|s|b)?(?:m|min|minor|maj|major)?$/.exec(name ?? "");
  if (!m || !tune.key) return null;
  const pc = (LETTER_PITCH[m[1].toUpperCase()] + ({ "#": 1, s: 1, b: -1 }[m[2]] ?? 0) + 12) % 12;
  const up = (pc - tune.key.pitch + 12) % 12;
  return up > 6 ? up - 12 : up;
}

// The page's address within the site (after <base href>), decoded. A link pasted with
// something stuck to its end (a space or non-breaking space, a full stop or bracket from
// the sentence around it: …/alaw/glandyfi/%C2%A0) still opens its page; render() then
// puts the address right.
const ADDRESS_JUNK = /[\s\u00a0\u200b.,;:!?'"’”)\]>]+$/u;
function rawPath() {
  const path = location.pathname.slice(new URL(document.baseURI).pathname.length);
  try { return decodeURIComponent(path); } catch { return path; }
}
const cleanPath = () => rawPath().replace(ADDRESS_JUNK, "");
// The page's address in either language: what's after cy/ in Welsh.
const sitePath = () => cleanPath().replace(/^cy(\/|$)/, "");
function welshAddress() {
  return !EMBED && /^cy(\/|$)/.test(cleanPath());
}
// The page in the address: ?page=<key>, or its own address (am/, pori/, …: PAGE_PATHS).
const currentPage = () => new URLSearchParams(location.search).get("page") ?? PATH_PAGES[sitePath().replace(/\/$/, "")] ?? null;

// The tune in the address: alaw/<folder>/, or an older link's ?tune=<folder>.
function addressTune() {
  const match = sitePath().match(/^alaw\/([^/]+)\/?$/);
  return match ? match[1] : new URLSearchParams(location.search).get("tune")?.replace(ADDRESS_JUNK, "") ?? null;
}

// The session in the address: sesiynau/<id>/ (its own page), or null.
const addressSession = () => sitePath().match(/^sesiynau\/([^/]+)\/?$/)?.[1] ?? null;
// The night in the address: sesiynau/<id>/<date>/ (the tunes played then), as { id, day }, or null.
function addressSetlist() {
  const match = sitePath().match(/^sesiynau\/([^/]+)\/(\d{4}-\d{2}-\d{2})\/?$/);
  return match ? { id: match[1], day: match[2] } : null;
}

// The tunes didn't come (no signal on a first visit, most often): say so plainly, as when
// the sheet music doesn't, and offer to try again (the whole page, since nothing loaded).
function loadFailed() {
  document.getElementById("main").replaceChildren(emptyArt(),
    el("p", {}, tr("Couldn't load the tunes. Check your connection, then try again.",
      "Methu llwytho'r alawon. Gwiriwch eich cysylltiad, yna rhowch gynnig arall arni.")),
    el("p", {}, el("button", { type: "button", class: "primary", onclick: () => location.reload() }, tr("Try again", "Rhoi cynnig arall arni"))));
}

// A tune renamed since (moved.json): its new folder name. Anything else as it is.
const movedTo = (slug) => state.moved.get(slug) ?? slug;

// A type's own page, math/<slug>/ (build_site.py, for search engines): the browse
// page with that type chosen (math/rîl/ or math/JIG/ too: the folder made of it).
const typeSlug = (name) => normalize(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");  // build_site.py's slugify
function addressType() {
  const match = sitePath().match(/^math\/([^/]+)\/?$/);
  return match ? state.data.types.find((t) => typeSlug(t.name) === typeSlug(match[1]))?.name ?? null : null;
}

// Moving to another page cross-fades the old one into the new (View Transitions, where
// the browser has them), unless the reader's device asks for less motion.
function navigate(url) {
  url = here(url);
  if (state.updated) { openUpdated(url); return; }
  history.pushState(null, "", url);
  const change = () => { render(); window.scrollTo(0, 0); focusHeading(); };
  if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    document.startViewTransition(change);
  } else change();
}

// Phones: the sidebar's links fold away behind the Menu button (style.css); opening a
// page closes it again.
function setMenu(open) {
  document.querySelector(".sidebar").classList.toggle("menu-open", open);
  document.getElementById("menu-button").setAttribute("aria-expanded", String(open));
}

function openRandomTune() {
  if (!state.complete) { state.loaded.then(openRandomTune, () => {}); return; }  // a tune's page, before the rest have come
  const current = addressTune();
  const choices = state.groupList.filter((g) => g.slug !== current);
  navigate(tuneUrl(choices[Math.floor(Math.random() * choices.length)].slug));
}

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-route]");
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  navigate(link.getAttribute("href"));
});
window.addEventListener("popstate", () => {
  if (state.updated) { openUpdated(null); return; }  // the address is already the page's
  render();
  focusHeading();
});

// After moving to another page, focus goes to its heading, so a screen reader says where
// you are (as it would on a new page) and Tab carries on from the top of it. Some pages
// draw their heading a moment later (fetched guides, the sessions): wait for it.
function focusHeading() {
  const main = document.getElementById("main");
  const focus = () => {
    if (document.activeElement?.matches(".set-name")) return true;  // a new set's name, selected to type over
    const h1 = main.querySelector("h1");
    if (!h1) return false;
    h1.tabIndex = -1;
    h1.focus({ preventScroll: true });
    return true;
  };
  if (focus()) return;
  const watch = new MutationObserver(() => { if (focus()) watch.disconnect(); });
  watch.observe(main, { childList: true, subtree: true });
  setTimeout(() => watch.disconnect(), 5000);
}

// "?" lists the keyboard shortcuts (as does the footer's link, on a computer).
function showShortcuts() {
  if (document.querySelector("dialog.shortcuts")) return;
  const keys = (...k) => k.map((x, i) => [i ? " " : "", el("kbd", {}, x)]);
  const rows = [
    [keys("/"), tr("Search for a tune by name, book or arranger", "Chwilio am alaw yn ôl ei henw, llyfr neu drefnydd")],
    [keys(tr("Space", "Bylchwr")), tr("Play or pause the tune (on a tune's page)", "Chwarae neu oedi'r alaw (ar dudalen alaw)")],
    [keys("[", "]"), tr("Slower or faster, 5 bpm at a time (on a tune's page)", "Arafach neu gyflymach, 5 bpm ar y tro (ar dudalen alaw)")],
    [keys(",", "."), tr("A semitone lower or higher (on a tune's page)", "Hanner tôn yn is neu'n uwch (ar dudalen alaw)")],
    [keys("←", "→"), tr("The tune before or after (in a set)", "Yr alaw o'r blaen neu nesaf (mewn set)")],
    [keys("+", "−", "0"), tr("Zoom in, out, or show all of Wales (on a map; the arrow keys move it)", "Chwyddo i mewn, allan, neu ddangos Cymru gyfan (ar fap; mae'r bysellau saeth yn ei symud)")],
    [keys("F"), tr("Full screen, or back (on a tune's page or a set)", "Sgrin lawn, neu'n ôl (ar dudalen alaw neu set)")],
    [keys("Esc"), tr("Close a list or this box; leave full screen", "Cau rhestr neu'r blwch hwn; gadael y sgrin lawn")],
    [keys("?"), tr("This list", "Y rhestr hon")],
  ];
  const dialog = el("dialog", { class: "shortcuts", "aria-labelledby": "shortcuts-title" },
    el("h2", { id: "shortcuts-title" }, tr("Keyboard shortcuts", "Llwybrau byr y bysellfwrdd")),
    el("table", {}, el("tbody", {}, rows.map(([k, what]) => el("tr", {}, el("th", { scope: "row" }, k), el("td", {}, what))))),
    el("p", { class: "caption" }, tr("While a tune plays, you can also tap or click a note in the sheet music to jump there.",
      "Tra bo alaw'n chwarae, gallwch hefyd dapio neu glicio nodyn yn y sgôr i neidio yno.")),
    el("form", { method: "dialog" }, el("button", { class: "primary" }, tr("Close", "Cau"))));
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
}
document.addEventListener("keydown", (event) => {
  if (EMBED || event.key !== "?" || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest("input, textarea, select, [contenteditable]")) return;
  event.preventDefault();
  showShortcuts();
});

// "/" jumps to search from anywhere (the big box on the home page, else the sidebar's).
document.addEventListener("keydown", (event) => {
  if (EMBED || event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest("input, textarea, select, [contenteditable]")) return;
  event.preventDefault();
  const box = document.getElementById("hero-search") ?? document.getElementById("search-input");
  if (document.body.classList.contains("practice")) setPractice(false);
  box.focus();
});

// Space plays or pauses the tune (hands on the instrument), unless a control has the
// focus: then it's that control's. (A heading focused on arriving at the page isn't one.)
// Not in full screen, which is for reading the music: no Play there to stop it with.
document.addEventListener("keydown", (event) => {
  if (event.key !== " " || event.ctrlKey || event.metaKey || event.altKey) return;
  if (document.body.classList.contains("practice")) return;
  if (event.target.closest("input, textarea, select, button, a, summary, [contenteditable], [role='button'], [tabindex]:not([tabindex='-1'])")) return;
  const play = document.querySelector(".score .abcjs-midi-start");
  if (!play) return;
  event.preventDefault();
  play.click();
});

// F: full screen, or back, where there's a Full screen button (a tune's page, a set).
document.addEventListener("keydown", (event) => {
  if (event.key.toLowerCase() !== "f" || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest("input, textarea, select, [contenteditable]")) return;
  if (!document.querySelector(".practice-toggle")) return;
  event.preventDefault();
  setPractice(!document.body.classList.contains("practice"));
});
// Esc leaves full screen. The browser's own full screen does that itself (fullscreenchange);
// without it (Safari on an iPhone or iPad, a page in a frame, or refused), it's done here.
// An open menu or box closes first: they stop the key there.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented || document.fullscreenElement) return;
  if (!document.body.classList.contains("practice") || document.querySelector("dialog[open]")) return;
  setPractice(false);
});

// On a tune's page, hands on the instrument: [ and ] make it slower or faster (5 bpm),
// , and . a semitone lower or higher (the < and > keys).
document.addEventListener("keydown", (event) => {
  const step = { "[": ["tempo", -5], "]": ["tempo", 5], ",": ["key-select", -1], ".": ["key-select", 1] }[event.key];
  if (!step || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest("input, textarea, select, [contenteditable]")) return;
  const control = document.getElementById(step[0]);
  if (control && step[0] === "key-select") { event.preventDefault(); state.keyStep?.(step[1]); return; }
  if (!control) return;
  event.preventDefault();
  const values = control.tagName === "SELECT" ? [...control.options].map((o) => Number(o.value)) : [Number(control.min), Number(control.max)];
  const next = Math.min(Math.max(Number(control.value) + step[1], Math.min(...values)), Math.max(...values));
  if (next === Number(control.value)) return;
  control.value = next;
  control.dispatchEvent(new Event("input"));
  control.dispatchEvent(new Event("change"));
});

// Where you are: the page's own link in the sidebar (the phone's menu) is marked, for the
// eye and for screen readers.
function markCurrentLink(href) {
  for (const a of document.querySelectorAll(".sidebar-links a")) {
    if ((a.dataset.href ?? a.getAttribute("href")) === href) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

function render() {
  // Something stuck to the end of the address (see sitePath): take it off. And the
  // address in the language chosen (cy/…, or not), and a page at its own address (am/,
  // not ?page=about), so it's the one to send.
  const asked = new URLSearchParams(location.search);
  const ownPage = PAGE_PATHS[asked.get("page")];
  if (ownPage && !sitePath()) asked.delete("page");
  if (rawPath() !== cleanPath() || (!EMBED && welshAddress() !== (state.lang === "cy")) || (ownPage && !sitePath())) {
    const right = here(ownPage && !sitePath() ? `${ownPage}/` : encodeURI(sitePath()) || "./");
    history.replaceState(null, "", right + (asked.size ? `?${asked}` : "") + location.hash);
  }
  stopPlayback();
  stopListening();
  state.keyNote?.stop();
  dropLinkTab();  // a link's holes or tabs were for its own page
  const params = new URLSearchParams(location.search);
  const known = (slug) => state.groups.has(slug) || state.bySlug.has(slug);
  let address = addressTune();
  // A tune's own page starts with only that tune (see start()), and the archive and a
  // session's page with none: anything else waits for the rest.
  if (!state.complete && !known(movedTo(address)) && !withoutTunes()) {
    state.loaded.then(render, loadFailed);
    return;
  }
  // The page is the app's now: the copy for search engines stays hidden while its data
  // comes (index.html), as it may not be this page's (sw.js serves the saved home page).
  window.appDrawing = true;
  // An address written with capitals, accents or punctuation (alaw/Glandyfi/,
  // alaw/codi'r-hwyl/): the folder build_site.py makes of it, if that's a tune.
  if (address && !known(movedTo(address)) && known(movedTo(typeSlug(address)))) address = typeSlug(address);
  const slug = movedTo(address);
  let group = state.groups.get(slug);
  let version = Number(params.get("v")) || null;
  const file = state.bySlug.get(slug);
  // A version's own folder, or a moved tune (which is that version, even when its new
  // folder is also the tune's address: "glandyfi" is version 1, not the first shown).
  if (file && (!group || slug !== address)) [group, version] = [state.groups.get(file.group), file.version];
  // Older links (?tune=…) and a version's folder move to the tune's own address; an
  // unknown tune (removed, renamed, mistyped) gets a page saying so.
  if (group && (params.has("tune") || !location.pathname.endsWith(`/alaw/${group.slug}/`))) {
    const keep = new URLSearchParams([...params].filter(([name]) => ["key", "tempo", "tab"].includes(name)));
    const url = here(tuneUrl(group.slug, version));
    history.replaceState(null, "", url + (keep.size ? `${url.includes("?") ? "&" : "?"}${keep}` : ""));
  }
  const lost = slug && !group;
  const tune = group ? group.versions.find((v) => v.version === version) ?? group.versions[0] : null;
  const page = currentPage();
  const guide = PAGES[page] ? page : null;
  const map = page === "map";
  const offline = page === "offline";
  const notes = page === "notes";
  const browse = page === "browse" || addressType() !== null;
  const contact = page === "contact";
  const found = page === "search";
  const setPage = page === "set" || params.has("set");
  const setsPage = page === "sets";
  const sessions = /^sesiynau\/?$/.test(sitePath());
  const oneSession = addressSession();
  const setlist = addressSetlist();
  const archive = /^archif\/?$/.test(sitePath());
  const main = document.getElementById("main");
  // abcjs (the sheet music and playback, 140 KB) isn't needed for the home page, so it
  // isn't loaded before it: a page with music waits for it (see loadAbcjs).
  if ((tune || notes || setPage || setlist || page === "add") && !window.ABCJS) {
    loadAbcjs().then(render, () => main.replaceChildren(emptyArt(),
      el("p", {}, tr("Couldn't load the sheet music. Check your connection, then try again.",
        "Methu llwytho'r gerddoriaeth. Gwiriwch eich cysylltiad, yna rhowch gynnig arall arni.")),
      el("p", {}, el("button", { type: "button", class: "primary", onclick: render }, tr("Try again", "Rhoi cynnig arall arni")))));
    return;
  }
  if (!tune) setPractice(false);
  main.style.animation = "none"; void main.offsetWidth; main.style.animation = "";  // replay fade-in
  const home = !tune && !lost && !guide && !map && !offline && !notes && !browse && !contact && !found && !setPage && !setsPage && !sessions && !oneSession && !setlist && !archive;
  // The home page has its own search box (as search results do); a tune's page gives the music more of the width.
  document.body.dataset.page = home ? "home" : tune ? "tune" : found ? "search" : "other";
  setMenu(false);
  markCurrentLink(setlist || archive ? "archif/" : sessions || oneSession ? "sesiynau/" : browse ? pageUrl("browse")
    : PAGE_PATHS[page] ? pageUrl(page) : page && !setPage ? `?page=${page}` : null);
  main.lang = state.lang;
  keepAwake(Boolean(tune || setPage));
  if (tune) renderTune(main, group, tune);
  else if (lost) renderNotFound(main, slug);
  else if (guide) renderGuide(main, guide);
  else if (map) renderMap(main);
  else if (offline) renderOffline(main);
  else if (notes) renderNotesPage(main);
  else if (browse) renderBrowse(main);
  else if (contact) renderContact(main);
  else if (found) renderSearchPage(main, params.get("q") ?? "");
  else if (setPage) renderSet(main);
  else if (setsPage) renderSets(main);
  else if (sessions) renderSessions(main);
  else if (oneSession) renderSession(main, oneSession);
  else if (setlist) renderSetlist(main, setlist.id, setlist.day);
  else if (archive) renderArchive(main);
  else renderHome(main);
  mainShows = sitePath();
  countView();
}

// The address whose page <main> holds: at first the page as it came, then each one drawn.
// A page that loads its data says "Loading…" on the way from another, but drawn again at
// its own address (the page as it came, or in the other language) it stays till they come.
let mainShows = sitePath();
const showLoading = (main) => {
  if (mainShows !== sitePath()) main.replaceChildren(el("p", { class: "loading" }, tr("Loading…", "Yn llwytho…")));
};

// abcjs: in a tune's own page from the start (build_site.py), otherwise fetched when a
// page needs it, or once the first page is shown, so the next is quick.
let abcjsLoading = null;
function loadAbcjs() {
  if (window.ABCJS) return Promise.resolve();
  abcjsLoading ??= new Promise((resolve, reject) => {
    document.head.append(el("script", { src: "static/abcjs/abcjs-basic-min.js", onload: resolve,
      onerror: (e) => { abcjsLoading = null; reject(e); } }));
  });
  return abcjsLoading;
}

// A quiet picture for a page with nothing on it yet: a Welsh instrument (the triple harp,
// crwth or pibgorn) or a lovespoon, over a scrap of carthen.
const emptyArt = (instrument = "harp") => el("div", { class: "empty-art", "aria-hidden": "true" },
  el("img", { src: `static/${instrument}.svg`, alt: "", width: 64, height: 64 }));

// A link to a tune the site doesn't have (any more): the tunes with the nearest names,
// since it has most likely been renamed or merged into another tune's versions.
// Every tune a search finds (the last of the list under the box, when there are more
// than fit): by name, then by book or arranger, each with what it was found by.
function renderSearchPage(main, query) {
  document.title = tr(`“${query}” · Y Sesiwn`, `“${query}” · Y Sesiwn`);
  if (!state.complete) {  // a link straight here, before every tune has come
    main.replaceChildren(el("p", { class: "loading" }, tr("Loading tunes…", "Yn llwytho'r alawon…")));
    state.loaded?.then(() => { if (currentPage() === "search") render(); }, () => {});
    return;
  }
  const { types } = state.data;
  const { named, credited, close } = searchAll(query);
  const found = named.length + credited.length;
  // The credit most of them have, said once above them; the rest say theirs. Or else the
  // start they all share ("Blodau'r Grug Collection …"), each saying the rest ("Vol. 2").
  const common = commonCredit(credited);
  const shared = common ? null : sharedStart(credited.map(({ credit }) => credit));
  const own = (credit) => (!credit || credit === common ? null : shared ? credit.slice(shared.length).trim() : credit);
  // Each tune with its key in short; in a list of mixed types, its type before that ("Jig · D"),
  // as the list under the box has it; and a credit other than the one said above.
  const item = ({ group, credit }, grouped) => {
    const key = group.versions[0].key;
    const what = [grouped ? null : typeInWelsh(group.type), key && shortKey(key.pitch, key.modeName)]
      .filter(Boolean).flatMap((part, i) => (i ? [" · ", part] : [part]));
    const aka = credit === undefined ? foundAs(group, query) : null;  // found by another of its names
    return el("li", {},
      el("a", { href: tuneUrl(group.slug), "data-route": true }, tuneName(group.slug, group.title)),
      aka ? el("span", { class: "aka" }, `(${aka})`) : null,
      what.length ? el("span", { class: "tune-key" }, what) : null,
      own(credit) ? el("span", { class: `tune-key tune-credit${own(credit).length > 16 ? " own-line" : ""}`, title: credit }, own(credit)) : null);
  };
  // A long list is grouped by type, as Browse is, each type under its colourway.
  const part = (heading, list, caption = null) => {
    if (!list.length) return null;
    const groups = types.map((type) => [type, list.filter(({ group }) => group.type === type.name)]).filter(([, g]) => g.length);
    const grouped = list.length > 8 && groups.length > 1 && groups.reduce((n, [, g]) => n + g.length, 0) === list.length;
    return el("section", { class: "search-part" },
      el("h2", { class: "section-heading" }, heading, el("span", { class: "count" }, ` · ${list.length}`)),
      caption,
      ...(grouped
        ? groups.map(([type, g]) => el("section", { class: "type-group", style: `--c: ${type.colour}` }, typeHeading(type, g.length, "h3"),
            el("ul", { class: "tune-list" }, g.map((f) => item(f, true)))))
        : [el("ul", { class: "tune-list" }, list.map((f) => item(f, false)))]));
  };
  const nothing = tr("No tune, book or arranger by that name.", "Dim alaw, llyfr na threfnydd o'r enw hwnnw.");
  main.replaceChildren(...[
    el("h1", { tabindex: "-1" }, tr(`Tunes for “${query}”`, `Alawon ar gyfer “${query}”`)),
    el("p", { class: "lead" }, !found ? nothing
      : tr(`${found} tune${found === 1 ? "" : "s"}`, `${found} alaw`)
        + (close.length ? tr(` · ${close.length} close spelling${close.length === 1 ? "" : "s"}`, ` · ${close.length} sillafiad tebyg`) : "")),
    heroSearch(query),
    part(tr("By name", "Yn ôl enw"), named.map((group) => ({ group }))),
    part(tr("By book or arranger", "Yn ôl llyfr neu drefnydd"), credited, (common || shared) && el("p", { class: "caption search-credit" },
      shared ? `“${shared} …”`
        : credited.every(({ credit }) => credit === common)
          ? tr(`“${common}”, every one.`, `“${common}”, bob un.`)
          : tr(`“${common}”, unless another is shown.`, `“${common}”, oni ddangosir un arall.`))),
    part(tr("Close spellings", "Sillafiadau tebyg"), close.map((group) => ({ group }))),
    found ? null : el("p", {}, el("a", { href: pageUrl("notes"), "data-route": true }, tr("Find it by its notes", "Ei chanfod o'i nodau")), " · ",
      el("a", { href: pageUrl("browse"), "data-route": true }, tr("Browse by type and key", "Pori yn ôl math a chywair"))),
  ].filter(Boolean));
}

// The credit at least half the tunes a book or arranger found have, if two or more do
// ("Trefniant Meurig Williams"): said once, over them all, not on every one. Else null.
function commonCredit(credited) {
  const counts = new Map();
  for (const { credit } of credited) counts.set(credit, (counts.get(credit) ?? 0) + 1);
  const [credit, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return n >= 2 && n * 2 >= credited.length ? credit : null;
}

// The words every credit starts with, if they share two or more and each goes on after
// them ("Blodau'r Grug Collection" of "… Vol. 1", "… Vol. 2"). Else null.
function sharedStart(credits) {
  if (credits.length < 2) return null;
  const split = credits.map((credit) => credit.split(" "));
  let n = 0;
  while (split.every((words) => words.length > n + 1 && words[n] === split[0][n])) n++;
  // Not leaving a bare number ("2" of "Vol. 2"): its word stays with it.
  while (n > 0 && split.some((words) => /^\d/.test(words[n]))) n--;
  return n >= 2 ? split[0].slice(0, n).join(" ") : null;
}

// A type's heading over its tunes, in its colourway (the --c of what it's in), glossed in
// English: "Pibddawns (hornpipe) · 12".
function typeHeading(type, count, tag = "h2") {
  return el(tag, {}, el("span", { class: "swatch" }),
    type.name === "Other" ? typeName(type.name) : el("span", { lang: "cy" }, type.name),
    state.lang !== "cy" && GLOSSED.has(type.name) ? el("span", { class: "gloss" }, ` (${EN_TYPE[type.name]})`) : null,
    el("span", { class: "count" }, ` · ${count}`));
}

function renderNotFound(main, slug) {
  document.title = tr("Tune not found · Y Sesiwn", "Alaw heb ei chanfod · Y Sesiwn");
  const words = slug.replace(/-version-\d+$/, "").replace(/-/g, " ");
  const near = search(words).slice(0, 5);
  main.replaceChildren(...[
    el("h1", {}, tr("Tune not found", "Alaw heb ei chanfod")),
    emptyArt("crwth"),
    el("p", { class: "lead" }, tr(`There's no tune at this address (“${slug}”). It may have been renamed, or joined to another tune as one of its versions.`,
      `Does dim alaw yn y cyfeiriad hwn (“${slug}”). Efallai iddi gael enw newydd, neu ei hychwanegu at alaw arall fel un o'i fersiynau.`)),
    near.length ? el("p", {}, tr("Were you looking for:", "Oeddech chi'n chwilio am:")) : null,
    near.length ? el("ul", { class: "not-found" }, near.map((g) => el("li", {}, el("a", { href: tuneUrl(g.slug), "data-route": true }, tuneName(g.slug, g.title))))) : null,
    heroSearch(),
  ].filter(Boolean));
}

// Phones dim and lock after a minute or so, mid-tune. With music showing (a tune or a
// set) the screen stays on while the page is in front; anywhere else it's let go. So a
// phone left on the table goes dark in the end, it's let go after ten minutes without a
// touch, a key or a scroll, and kept on again at the next one.
let wakeLock = null, idleTimer = 0;
const IDLE_MS = 10 * 60 * 1000;
async function keepAwake(on) {
  state.awake = on;
  clearTimeout(idleTimer);
  if (on) idleTimer = setTimeout(() => { wakeLock?.release().catch(() => {}); wakeLock = null; }, IDLE_MS);
  if (!on) { wakeLock?.release().catch(() => {}); wakeLock = null; return; }
  if (wakeLock || !navigator.wakeLock || document.visibilityState !== "visible") return;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (!state.awake || wakeLock) { lock.release().catch(() => {}); return; }  // left the page meanwhile
    wakeLock = lock;
    lock.addEventListener("release", () => { if (wakeLock === lock) wakeLock = null; });
  } catch {}  // not allowed (low battery, a frame): the screen dims as usual
}
document.addEventListener("visibilitychange", () => { if (state.awake) keepAwake(true); });  // let go when hidden
for (const type of ["pointerdown", "keydown", "scroll", "wheel"]) {
  addEventListener(type, () => { if (state.awake) keepAwake(true); }, { passive: true, capture: true });
}

// ---- Home page -----------------------------------------------------------------

// The three instruments of Welsh traditional music, on a scrap of Welsh quilt.
const instruments = (where = "") => el("div", { class: `instruments${where}`, role: "img",
  "aria-label": tr("A Welsh triple harp, a crwth and a pibgorn", "Telyn deires, crwth a phibgorn") },
  ...["harp", "crwth", "pibgorn"].map((name) => el("img", { src: `static/${name}.svg`, alt: "", width: 72, height: 72 })));

function renderHome(main) {
  // What the site is, after its name, for search results (build_site.py: SITE_NAME).
  document.title = tr("Y Sesiwn · Welsh folk tunes, with sheet music and playback", "Y Sesiwn · Alawon gwerin Cymru, gyda'r sgôr a chwarae");
  const count = state.groupList.length;  // one entry per tune, whatever its number of versions
  const yours = recentTunes();  // nothing yet on a first visit
  // The welcome and the ways in (the search, then by its notes, then, quieter, browsing
  // or chance), then what's yours, the holes or tabs, and what the tunes can do, and
  // taking it to the session; on a wide screen, the instruments beside them and Coming up
  // under the instruments.
  const intro = el("div", { class: "home-intro" },
      el("h1", {}, tr("Croeso! Welcome to Y\u00a0Sesiwn", "Croeso i'r Sesiwn!")),
      el("p", { class: "lead" }, ...tr(
        [el("strong", {}, "Free and open source"), `: sheet music for ${count} Welsh folk tunes, to learn, play and share.`],
        [el("strong", {}, "Am ddim a chod agored"), `: sgorau ${count} o alawon gwerin Cymru, i'w dysgu, eu chwarae a'u rhannu.`])),
      instruments(" at-top"),
      heroSearch(),
      notesInvite(),
      el("p", { class: "home-more" }, tr("Or ", "Neu "),
        el("a", { href: `${pageUrl("browse")}?all=1`, "data-route": true }, tr(`browse all ${count} tunes`, `pori'r ${count} alaw`)),
        el("span", { class: "surprise" }, tr(", or ", ", neu "),  // phones only: on a wide screen it's in the sidebar
          el("button", { type: "button", class: "link-button", onclick: openRandomTune }, tr("surprise me", "alaw ar hap")))),
      yours,
      // An invitation for a first visit, as What you can do is: once there's anything of yours,
      // it steps aside (the tune page has its own), and once it's been answered it's gone.
      seasonCard(),  // Calan Gaeaf, the Mari Lwyd and the rest, in their weeks
      yours || state.practice.tabKnown ? null : tabWelcome(),
      upcomingSessions(),
      yours ? null : features(),  // a first visit: what the tune pages can do
      instruments(" at-end"),  // phones: the picture here instead, by the offline card
      offlineCard());
  // Coming up spans the rows beside the left column's, and the row after them all takes
  // what it's taller by, so nothing on the left is pushed apart (style.css).
  const beside = new Set(["coming-up", "at-top", "at-end"]);
  intro.style.setProperty("--left-rows", [...intro.children].filter((c) => ![...c.classList].some((n) => beside.has(n))).length);
  main.replaceChildren(intro);
}

// The Welsh year: around each of its old feast days the carthen band is woven in that
// season's colours (site/carthen-<id>.svg, design/carthen-seasons.py), and the home page
// says what the day is, with the tunes that belong to it. Each is from one day to another
// (month, day), both kept, in the reader's own time; the first in the list wins where two
// meet (Nos Galan in the Mari Lwyd's weeks). ?season=<id> (or none) shows one at any time.
const SEASONS = [
  { id: "calan-gaeaf", days: [[10, 24, 11, 1]], art: "hwch-ddu-gwta",
    name: ["Calan Gaeaf", "Calan Gaeaf"],
    title: ["Calan Gaeaf, the first day of winter", "Calan Gaeaf, dydd cyntaf y gaeaf"],
    alt: ["The Hwch Ddu Gwta, a tailless black sow, by a bonfire under the moon", "Yr Hwch Ddu Gwta wrth goelcerth dan y lleuad"],
    about: ["Nos Galan Gaeaf, the last night of October, is an ysbrydnos, a spirit night, when the dead walk and the Tylwyth Teg are abroad. Bonfires were lit on the hills, and once they burned low everyone ran home before the Hwch Ddu Gwta, the tailless black sow, caught the last one:",
      "Ysbrydnos yw Nos Galan Gaeaf, noson olaf Hydref, pan fydd y meirw'n cerdded a'r Tylwyth Teg ar grwydr. Arferid cynnau coelcerthi ar y bryniau, ac wedi iddyn nhw losgi'n isel byddai pawb yn rhedeg adref rhag i'r Hwch Ddu Gwta ddal yr olaf:"],
    verse: ["Adref, adref, am y cynta',", "Hwch ddu gwta a gipio'r ola'."],
    tunes: ["gwrachod-llanddona", "breuddwyd-y-wrach", "dawns-y-tylwyth-teg", "daw-r-gaeaf"] },
  { id: "calennig", days: [[12, 31, 1, 1], [1, 13, 1, 13]], art: "afal-calennig",
    name: ["Calennig", "Calennig"],
    title: ["Blwyddyn Newydd Dda: a happy New Year", "Blwyddyn Newydd Dda!"],
    alt: ["A calennig apple on three sticks, stuck with oats and cloves and topped with evergreen", "Afal calennig ar dair coes, yn llawn ceirch a chlofs, a sbrigyn bytholwyrdd ar ei ben"],
    about: ["On New Year's morning children went from door to door until midday, singing for calennig, a New Year's gift of a coin or something to eat, and carrying a calennig apple: an apple on three sticks, stuck with oats and cloves and topped with evergreen. In Cwm Gwaun they still keep the Hen Galan, the old New Year, on 13 January.",
      "Ar fore dydd Calan byddai plant yn mynd o ddrws i ddrws tan hanner dydd yn canu am galennig, rhodd y flwyddyn newydd o geiniog neu rywbeth i'w fwyta, ac yn cario afal calennig: afal ar dair coes, yn llawn ceirch a chlofs, a sbrigyn bytholwyrdd ar ei ben. Yng Nghwm Gwaun maen nhw'n dal i gadw'r Hen Galan ar 13 Ionawr."],
    verse: ["Blwyddyn newydd dda i chi,", "Ac i bawb sydd yn y tŷ;", "Dyma yw fy nymuniad i:", "Blwyddyn newydd dda i chi."],
    tunes: ["nos-galan", "jig-nos-galan", "calennig", "blwyddyn-newydd-dda", "hen-galan"] },
  { id: "nadolig", days: [[12, 1, 12, 26]], art: "canwyll-blygain",
    name: ["Nadolig", "Nadolig"],
    title: ["Nadolig Llawen: a merry Christmas", "Nadolig Llawen!"],
    alt: ["A plygain candle in its holder, with holly", "Cannwyll blygain yn ei chanhwyllbren, a chelyn"],
    about: ["The plygain was sung before dawn on Christmas morning, by candlelight: parties of men, and families, singing old Welsh carols in close harmony, one after another, and no carol sung twice. In mid Wales the plygeiniau go on, in the evenings, until the middle of January.",
      "Cynhelid y plygain cyn y wawr fore Nadolig, yng ngolau cannwyll: partïon o ddynion, a theuluoedd, yn canu hen garolau Cymraeg mewn harmoni clos, un ar ôl y llall, heb ganu'r un garol ddwywaith. Yng nghanolbarth Cymru mae'r plygeiniau'n dal i fynd, gyda'r nos, tan ganol Ionawr."],
    more: ["https://www.plygain.cymru/", "Where and when this year's plygeiniau are, at plygain.cymru", "Ble a phryd mae plygeiniau eleni, ar plygain.cymru"],
    tunes: ["ar-fore-dydd-nadolig", "ar-dymor-gaeaf", "mae-gwahoddiad", "mae-r-nos-yn-fwyn-ym-methlehem", "mae-r-nos-yn-ddu", "tua-bethl-em-dref", "wele-gwawriodd", "carol-y-blwch", "dolig-abertawe", "pibddawns-nadolig-kate-broadwood"] },
  { id: "mari-lwyd", days: [[12, 27, 1, 12]], art: "mari-lwyd",
    name: ["Y Fari Lwyd", "Y Fari Lwyd"],
    title: ["The Mari Lwyd is at the door", "Mae'r Fari Lwyd wrth y drws"],
    alt: ["The Mari Lwyd: a horse's skull under a white sheet, hung with ribbons", "Y Fari Lwyd: penglog ceffyl dan gynfas wen, yn rhubanau i gyd"],
    about: ["Between Christmas and Twelfth Night the Mari Lwyd goes from house to house: a horse's skull on a pole, under a white sheet and hung with ribbons. Her party sings verses at the door, the people inside sing back, and the pwnco, the battle of rhymes, goes on until the house gives in and lets her in for food and drink.",
      "Rhwng y Nadolig a'r Ystwyll bydd y Fari Lwyd yn mynd o dŷ i dŷ: penglog ceffyl ar bolyn, dan gynfas wen ac yn rhubanau i gyd. Mae ei pharti'n canu penillion wrth y drws, a'r rhai sydd yn y tŷ yn ateb, a'r pwnco'n mynd yn ei flaen nes i'r tŷ ildio a'i gadael i mewn am fwyd a diod."],
    verse: ["Wel dyma ni'n dwad,", "Gyfeillion diniwad,", "I ofyn am gennad", "I ganu."],
    tunes: ["can-y-fari-lwyd"] },
  { id: "dwynwen", days: [[1, 20, 1, 25]], art: "lovespoon",
    name: ["Santes Dwynwen", "Santes Dwynwen"],
    title: ["Dydd Santes Dwynwen, 25 January", "Dydd Santes Dwynwen, 25 Ionawr"],
    alt: ["A carved Welsh lovespoon", "Llwy garu"],
    about: ["Dwynwen is the Welsh saint of lovers, and her church stands in ruins on Ynys Llanddwyn, off Anglesey. Her day is for cards, and for lovespoons: carved from one piece of wood, to give as a token of love.",
      "Dwynwen yw nawddsantes cariadon Cymru, ac mae adfeilion ei heglwys ar Ynys Llanddwyn, ger Môn. Mae ei diwrnod hi'n ddiwrnod i gardiau, ac i lwyau caru: wedi'u cerfio o un darn o bren, i'w rhoi'n arwydd o gariad."],
    tunes: ["serch-hudol", "dilyn-serch", "caru-doli", "cariadgan-y-sguthan"] },
  { id: "gwyl-dewi", days: [[2, 25, 3, 1]], art: "cenhinen-bedr",
    name: ["Gŵyl Dewi", "Gŵyl Dewi"],
    title: ["Dydd Gŵyl Dewi, 1 March", "Dydd Gŵyl Dewi Hapus!"],
    alt: ["A daffodil", "Cenhinen Bedr"],
    about: ["1 March is the day of Dewi Sant, Saint David, the patron saint of Wales, who told his followers “Gwnewch y pethau bychain”: do the little things. Daffodils and leeks are worn, schools hold their eisteddfodau, and there are parades through the towns.",
      "1 Mawrth yw dydd Dewi Sant, nawddsant Cymru, a ddywedodd wrth ei ddilynwyr: “Gwnewch y pethau bychain.” Mae pobl yn gwisgo cennin Pedr a chennin, mae'r ysgolion yn cynnal eu heisteddfodau, a cheir gorymdeithiau drwy'r trefi."],
    tunes: ["dydd-gwyl-dewi", "ymdaith-gwyl-dewi", "hen-wlad-fy-nhadau"] },
  { id: "calan-mai", days: [[4, 26, 5, 1]], art: "bedwen-haf",
    name: ["Calan Mai", "Calan Mai"],
    title: ["Calan Mai, the first day of summer", "Calan Mai, dydd cyntaf yr haf"],
    alt: ["A birch maypole with a garland and ribbons", "Bedwen haf, gyda thorch a rhubanau"],
    about: ["1 May, Calan Mai or Calan Haf, is the first day of summer. The bedwen haf, a birch maypole hung with ribbons, was raised on the green to dance around, and parties went from house to house singing carolau Mai, May carols, to welcome the summer in.",
      "1 Mai, Calan Mai neu Galan Haf, yw dydd cyntaf yr haf. Codid y fedwen haf, polyn bedw yn rhubanau i gyd, ar y maes i ddawnsio o'i chwmpas, a byddai partïon yn mynd o dŷ i dŷ yn canu carolau Mai i groesawu'r haf."],
    tunes: ["pawl-haf", "old-summer-carol", "beth-yw-r-haf-i-mi"] },
];
const SEASON_ASKED = new URLSearchParams(location.search).get("season");  // kept from page to page
function seasonNow(date = new Date()) {
  if (SEASON_ASKED != null) return SEASONS.find((s) => s.id === SEASON_ASKED) ?? null;
  const day = (m, d) => m * 100 + d, today = day(date.getMonth() + 1, date.getDate());
  const within = ([m1, d1, m2, d2]) => (day(m1, d1) <= day(m2, d2)
    ? day(m1, d1) <= today && today <= day(m2, d2)
    : today >= day(m1, d1) || today <= day(m2, d2));  // over the new year
  return SEASONS.find((s) => s.days.some(within)) ?? null;
}
// The season's colours on the carthen, everywhere (style.css: --carthen), and its token
// worn after the site's name, as a daffodil on a lapel (not in full screen: no name there).
function wearSeason() {
  const season = seasonNow();
  document.querySelector(".brand-season")?.remove();
  if (!season) { delete document.documentElement.dataset.season; return; }
  document.documentElement.dataset.season = season.id;
  document.querySelector(".brand")?.append(el("img", { class: "brand-season", src: `static/${season.art}.svg`, alt: "",
    width: 36, height: 36, title: season.title[0], "data-cy-title": season.title[1] }));
}
wearSeason();

// On the home page: the day, in a line or two, its verse if it has one, and its tunes.
function seasonCard() {
  const season = seasonNow();
  if (!season) return null;
  const tunes = season.tunes.map((slug) => state.groups.get(slug)).filter(Boolean);
  return el("section", { class: "season", "aria-labelledby": "season-heading" },
    el("img", { class: "season-art", src: `static/${season.art}.svg`, alt: tr(...season.alt), width: 64, height: 64 }),
    el("div", {},
      el("h2", { id: "season-heading" }, tr(...season.title)),
      el("p", {}, tr(...season.about)),
      season.verse ? el("p", { class: "season-verse", lang: "cy" }, ...season.verse.flatMap((line, i) => (i ? [el("br"), line] : [line]))) : null,
      season.more ? el("p", {}, el("a", { href: season.more[0], target: "_blank", rel: "noopener" }, tr(season.more[1], season.more[2]))) : null,
      tunes.length ? el("ul", { class: "pills recent-list", "aria-label": tr(`Tunes for ${season.name[0]}`, `Alawon ${season.name[1]}`) },
        tunes.map((g) => el("li", {}, el("a", { href: tuneUrl(g.slug), "data-route": true }, tuneName(g.slug, g.title))))) : null));
}

// The last few tunes opened on this device (localStorage), for the home page: at a
// session you often go back to the same ones.
const RECENT = 5;
function recentList() {
  let list;
  try { list = JSON.parse(localStorage.getItem("recent")); } catch { return []; }
  return Array.isArray(list) ? list.filter((r) => typeof r?.group === "string") : [];
}
function rememberTune(group, tune) {
  const list = recentList().filter((r) => r.group !== group.slug);
  list.unshift({ group: group.slug, version: tune.version });
  try { localStorage.setItem("recent", JSON.stringify(list.slice(0, RECENT))); } catch {}
}
function recentTunes() {
  const tunes = recentList().map((r) => {  // a tune may have been renamed…
    const moved = state.moved.has(r.group) && state.bySlug.get(movedTo(r.group));
    return moved ? { group: moved.group, version: moved.version } : r;
  }).filter((r) => state.groups.has(r.group));  // …or removed
  // And the sets made here, newest first: at a session it's last night's tunes or your own set.
  // Only what the player opened or made: nothing suggested.
  const sets = loadSets().sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  if (!tunes.length && !sets.length) return null;
  const SHOWN = 3;
  return el("section", { class: "recent", "aria-label": tr("Your tunes", "Eich alawon") },
    tunes.length ? [
      el("p", { class: "pills-label", id: "recent-label" }, tr("Recently opened", "Agorwyd yn ddiweddar")),
      el("ul", { class: "pills recent-list", "aria-labelledby": "recent-label" }, tunes.map((r) => el("li", {},
        el("a", { href: tuneUrl(r.group, r.version), "data-route": true }, tuneName(r.group, state.groups.get(r.group).title))))),
    ] : null,
    sets.length ? [
      el("p", { class: "pills-label", id: "recent-sets-label" }, tr("Your sets", "Eich setiau")),
      el("ul", { class: "pills recent-list", "aria-labelledby": "recent-sets-label" }, sets.slice(0, SHOWN).map((set) => {
        const { items } = decodeSet(set.c);
        return el("li", {}, el("a", { href: setUrl(items, set.name, set.id), "data-route": true, onclick: () => setCurrentSet(set.id) },
          set.name, el("span", { class: "count" }, ` · ${tuneCount(items.length)}`)));
      }), sets.length > SHOWN ? el("li", { class: "all-sets" }, el("a", { href: "?page=sets", "data-route": true },
        tr(`All ${sets.length} sets`, `Y ${sets.length} set i gyd`))) : null),
    ] : null);
}

// ---- Browse page -------------------------------------------------------------------

// Every tune, narrowed down by types and keys. The choice is kept in the address
// (?page=browse&type=Jig&type=Polca&key=D%20major), so "the jigs and polkas in D" can be shared.
// What each type is, for anyone who hasn't met them: Browse with nothing chosen. (Their
// time signatures are the ones most of the type's tunes here have.)
const TYPE_ABOUT = {
  Jig: ["Lively, in 6/8: two beats in a bar, each of three quick notes.", "Bywiog, mewn 6/8: dau guriad i'r bar, tri nodyn cyflym ym mhob un."],
  "Jig naid": ["A jig with a third beat, in 9/8: three beats of three notes, lilting.", "Jig â thrydydd curiad, mewn 9/8: tri churiad o dri nodyn, yn siglo."],
  Polca: ["Bright and bouncy, in two or four, for dancing.", "Sionc a bywiog, mewn dau neu bedwar, i ddawnsio."],
  Walts: ["Three beats in a bar, the first the strongest: for couples turning.", "Tri churiad i'r bar, y cyntaf yn gryfaf: i barau'n troi."],
  "Rîl": ["Fast and smooth: a steady run of even notes, four beats in a bar.", "Cyflym a llyfn: rhediad cyson o nodau gwastad, pedwar curiad i'r bar."],
  Pibddawns: ["Four in a bar, with dotted, swung notes: steadier than a reel.", "Pedwar i'r bar, gyda nodau dot yn siglo: yn fwy pwyllog na rîl."],
  Ymdaith: ["A tune to walk or march to, with a steady beat.", "Alaw i gerdded neu orymdeithio iddi, gyda churiad cyson."],
  Dawns: ["The tunes of particular Welsh folk dances.", "Alawon dawnsiau gwerin Cymreig penodol."],
  Alaw: ["An air: a tune to listen to more than dance to, often played slowly and freely.",
    "Alaw i wrando arni yn fwy nag i ddawnsio, yn aml yn araf ac yn rhydd."],
  "Cân": ["A song's melody, to play or sing.", "Alaw cân, i'w chwarae neu ei chanu."],
  Carol: ["A carol or hymn tune, as it's sung.", "Alaw carol neu emyn, fel y'i cenir."],
  Other: ["Tunes the books give no type.", "Alawon heb fath yn y llyfrau."],
};
const COMMON_KEYS = 6;  // key pills shown before "More keys"
const COMMON_TYPE = 25;  // type pills with fewer tunes than this (and Other) wait behind "More types"
function renderBrowse(main) {
  document.title = tr("Browse · Y Sesiwn", "Pori · Y Sesiwn");
  const { types } = state.data;
  const tunes = state.groupList;
  const colour = Object.fromEntries(types.map((t) => [t.name, t.colour]));

  const list = el("div", { class: "browse-results" });
  const caption = el("p", { class: "caption browse-count", "aria-live": "polite" });
  const chosenNow = el("span", { class: "now" });
  const pills = el("div", { class: "pills", role: "group", "aria-label": tr("Tune type", "Math o alaw") });
  const keyPills = el("div", { class: "pills keys", role: "group", "aria-label": tr("Key", "Cywair") });
  // The key a tune is filed under: its first version's, spelled out ("E Dorian").
  const keyOf = (t) => (t.versions[0].key ? `${t.versions[0].key.root} ${t.versions[0].key.modeName}` : null);
  const keyCounts = new Map();
  for (const t of tunes) if (keyOf(t)) keyCounts.set(keyOf(t), (keyCounts.get(keyOf(t)) ?? 0) + 1);
  // Any number of types and keys: nothing chosen lists every tune; clicking a chosen one
  // again takes just that one off. Types add up (the jigs and the polkas), as do keys, and
  // a type and a key together narrow it down (the jigs and polkas in D or G).
  const params = new URLSearchParams(location.search);
  const typeNames = types.map((t) => t.name);
  const chosenTypes = new Set(params.getAll("type").filter((t) => typeNames.includes(t)));
  if (!chosenTypes.size && addressType()) chosenTypes.add(addressType());
  const chosenKeys = new Set(params.getAll("key").filter((k) => keyCounts.has(k)));
  const inOrder = (set, order) => order.filter((x) => set.has(x));  // as the buttons are
  const keyOrder = [...keyCounts].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const andList = (items, word) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)}`);
  const show = (first = false) => {
    const url = new URLSearchParams();
    for (const t of inOrder(chosenTypes, typeNames)) url.append("type", t);
    for (const k of inOrder(chosenKeys, keyOrder)) url.append("key", k);
    if (!first) history.replaceState(null, "", here(pageUrl("browse") + (url.size ? `?${url}` : "")));  // a type's own page keeps its address at first
    const typeOk = (t) => !chosenTypes.size || chosenTypes.has(t.type);
    const keyOk = (t) => !chosenKeys.size || chosenKeys.has(keyOf(t));
    for (const pill of pills.querySelectorAll("[data-type]")) {
      // Each type's count among the tunes in the chosen keys, greyed out as the keys are.
      const n = tunes.filter((t) => keyOk(t) && t.type === pill.dataset.type).length;
      const on = chosenTypes.has(pill.dataset.type);
      pill.setAttribute("aria-pressed", on);
      pill.lastChild.textContent = ` · ${n}`;
      pill.disabled = n === 0 && !on;
    }
    for (const pill of keyPills.querySelectorAll("[data-key]")) {
      // Each key's count among the tunes of the chosen types; keys they have none in are greyed out.
      const n = tunes.filter((t) => typeOk(t) && keyOf(t) === pill.dataset.key).length;
      const on = chosenKeys.has(pill.dataset.key);
      pill.setAttribute("aria-pressed", on);
      pill.lastChild.textContent = String(n);
      pill.disabled = n === 0 && !on;
    }
    const listed = tunes.filter((t) => typeOk(t) && keyOk(t));
    const n = listed.length;
    const ts = inOrder(chosenTypes, typeNames).map((name) => types.find((t) => t.name === name));
    const ks = inOrder(chosenKeys, keyOrder);
    if (state.lang === "cy") {
      const what = !ts.length ? "alaw" : ts.length === 1 ? CY_TYPE[ts[0].name] : `alaw (${ts.map((t) => CY_TYPE[t.name]).join(", ")})`;
      caption.textContent = ts.length || ks.length
        ? `${n} ${what}${ks.length ? ` yn ${ks.map(keyLabel).join(" neu ")}` : ""}` : `Y ${tunes.length} alaw i gyd`;
    } else {
      const plural = (t) => (t.name === "Other" && ts.length > 1 ? "other tunes" : t.english);
      const what = n === 1 ? (ts.length === 1 ? EN_TYPE[ts[0].name] : "tune")
        : !ts.length ? "tunes" : andList(ts.map(plural), "and");
      caption.textContent = ts.length || ks.length
        ? `${n} ${what}${ks.length ? ` in ${andList(ks, "or")}` : ""}` : `All ${tunes.length} tunes`;
    }
    // Each tune with its key in short ("D", "E min"), unless one key is chosen and it's that.
    const item = (t) => el("li", {},
      el("a", { href: tuneUrl(t.slug), "data-route": true }, tuneName(t.slug, t.title)),
      t.versions[0].key && ks.length !== 1
        ? el("span", { class: "tune-key" }, shortKey(t.versions[0].key.pitch, t.versions[0].key.modeName)) : null);
    // Grouped by type, each under its own colourway (one type chosen: just its list, the count says which).
    // With nothing chosen the types are the pills above, so the tunes are one list, A to Z, folded.
    const groups = types.map((type) => [type, listed.filter((t) => t.type === type.name)]).filter(([, g]) => g.length);
    const everything = !ts.length && !ks.length;
    // The choices in one line, for the phone (each type in its colourway, as on its pill).
    const chosenType = (t, i) => el("span", { style: `--c: ${t.colour}` }, i ? ", " : "", el("span", { class: "swatch" }),
      t.name === "Other" ? typeName(t.name) : el("span", { lang: "cy" }, t.name));
    chosenNow.replaceChildren(...ts.map(chosenType), ts.length && ks.length ? " · " : "", ks.map(keyLabel).join(", "));
    // With nothing chosen, under the folded list: what each type is.
    const about = (type) => el("div", {},
      el("dt", { style: `--c: ${type.colour}` }, el("span", { class: "swatch" }),
        type.name === "Other" ? typeName(type.name) : el("span", { lang: "cy" }, type.name),
        state.lang !== "cy" && GLOSSED.has(type.name) ? el("span", { class: "gloss" }, ` (${EN_TYPE[type.name]})`) : null),
      el("dd", {}, tr(...TYPE_ABOUT[type.name])));
    list.replaceChildren(...everything
      ? [el("details", { class: "all-tunes fold", open: allOpen, ontoggle: (e) => { allOpen = e.target.open; } },
          el("summary", {}, tr(`All ${n} tunes, A to Z`, `Y ${n} alaw i gyd, o A i Y`)), el("ul", { class: "tune-list" }, listed.map(item))),
        el("section", { class: "types-about", "aria-labelledby": "types-about" },
          el("h2", { class: "section-heading", id: "types-about" }, tr("What the types are", "Beth yw'r mathau")),
          el("dl", {}, types.filter((type) => TYPE_ABOUT[type.name]).map(about)))]
      : groups.length === 1
        ? [el("ul", { class: "tune-list" }, groups[0][1].map(item))]
        : groups.map(([type, g]) => el("section", { class: "type-group", style: `--c: ${type.colour}` }, typeHeading(type, g.length),
            el("ul", { class: "tune-list" }, g.map(item)))));
    // The less common types and keys stay folded unless one of them is chosen.
    const typesFolded = !typesOpen && !rareTypes.some((t) => chosenTypes.has(t));
    moreTypes.hidden = !typesFolded;
    for (const pill of pills.querySelectorAll("[data-type]")) pill.hidden = typesFolded && rareTypes.includes(pill.dataset.type);
    const folded = !keysOpen && !keyOrder.slice(COMMON_KEYS).some((k) => chosenKeys.has(k));
    moreKeys.hidden = !folded;
    for (const pill of keyPills.querySelectorAll("[data-key]")) pill.hidden = folded && keyOrder.indexOf(pill.dataset.key) >= COMMON_KEYS;
    if (modal) modal.hidden = ![...keyPills.querySelectorAll("[data-key]:not([hidden])")].some((p) => /Dorian|Mixolydian/.test(p.dataset.key));
    jump.lastChild.textContent = caption.textContent;
    showJump();
  };
  const toggle = (set, item) => { if (!set.delete(item)) set.add(item); show(); };
  // The A to Z list, opened while nothing is chosen: open at first when come to from "Browse all 722 tunes".
  let allOpen = params.has("all");
  for (const type of types) {
    pills.append(el("button", {
      type: "button", "data-type": type.name, style: `--c: ${type.colour}`,
      onclick: () => toggle(chosenTypes, type.name),
    }, el("span", { class: "swatch" }), type.name === "Other" ? typeName(type.name) : el("span", { lang: "cy" }, type.name),
      // In English, what the Welsh names mean: "Pibddawns (hornpipe)"
      state.lang !== "cy" && GLOSSED.has(type.name) ? el("span", { class: "gloss" }, ` (${EN_TYPE[type.name]})`) : null,
      el("span", { class: "count" }, ` · ${type.count}`)));  // its own span, so flex keeps the space
  }
  // The commonest types first; the few-tune ones (and Other) behind "More types", as the keys
  // are, so the tunes start sooner on a phone.
  const rareTypes = types.filter((t) => t.count < COMMON_TYPE || t.name === "Other").map((t) => t.name);
  // Opened, they stay open when the page is drawn again (in the other language, say).
  let typesOpen = rareTypes.length < 2 || state.browseOpen.types;
  const moreTypes = el("button", { type: "button", class: "more-types", onclick: () => {
    typesOpen = state.browseOpen.types = true;
    show();
    pills.querySelector(`[data-type="${CSS.escape(rareTypes[0])}"]`)?.focus();
  } }, tr(`More types (${rareTypes.length})`, `Rhagor o fathau (${rareTypes.length})`),
    el("span", { class: "chevron", "aria-hidden": "true" }));
  pills.append(moreTypes);
  // The modes that aren't major or minor, for anyone who hasn't met them.
  const modal = keyOrder.some((k) => /Dorian|Mixolydian/.test(k))
    ? el("p", { class: "caption modes" }, tr(
      "Dorian and Mixolydian are older modes, common in folk music: Dorian sounds like minor with a brighter sixth note, Mixolydian like major with a lower seventh.",
      "Moddau hŷn, cyffredin mewn cerddoriaeth werin, yw Doriaidd a Mixolydaidd: mae Doriaidd yn swnio fel cywair lleiaf gyda chweched nodyn mwy llachar, a Mixolydaidd fel cywair mwyaf gyda seithfed nodyn is."))
    : null;
  for (const key of keyOrder) {
    keyPills.append(el("button", {
      type: "button", "data-key": key, onclick: () => toggle(chosenKeys, key),
    }, `${keyLabel(key)} ·\u00a0`, el("span", {}, String(keyCounts.get(key)))));  // no-break: flex drops a plain trailing space
  }
  // The most common keys first; the rest (a few tunes each) behind "More keys", so the tunes
  // start sooner on a phone.
  let keysOpen = state.browseOpen.keys;
  const moreKeys = el("button", { type: "button", class: "more-keys", onclick: () => {
    keysOpen = state.browseOpen.keys = true;
    show();
    keyPills.querySelector(`[data-key="${CSS.escape(keyOrder[COMMON_KEYS])}"]`)?.focus();
  } }, tr(`More keys (${Math.max(0, keyOrder.length - COMMON_KEYS)})`, `Rhagor o gyweiriau (${Math.max(0, keyOrder.length - COMMON_KEYS)})`),
    el("span", { class: "chevron", "aria-hidden": "true" }));
  if (keyOrder.length <= COMMON_KEYS) keysOpen = true;
  keyPills.append(moreKeys);
  // On a phone the pills fill the screen: once something is chosen, a button along the
  // bottom ("156 jigs") goes down to them, while their count is out of sight below.
  // Shown until the first tunes are well in sight, not just their count at the screen's very bottom.
  let below = false;
  const jump = el("button", { type: "button", class: "browse-jump", hidden: true, onclick: () => {
    caption.scrollIntoView({ block: "start" });
    list.querySelector("a")?.focus({ preventScroll: true });
  } }, el("span", { class: "icon arrow-down", "aria-hidden": "true" }), "");
  const showJump = () => { jump.hidden = !below || (!chosenTypes.size && !chosenKeys.size); };
  new IntersectionObserver(([e]) => { below = !e.isIntersecting && e.boundingClientRect.top > 0; showJump(); },
    { rootMargin: "0px 0px -120px 0px" }).observe(list);
  // Arriving with something chosen (a shared link, a type's own page), on a phone the
  // choices fold into one line ("Jig · D major · Change"), so the tunes are on the first screen.
  const filters = el("div", { class: "browse-filters", id: "browse-filters" },
    el("p", { class: "pills-label" }, tr("Type", "Math")), pills,
    el("p", { class: "pills-label" }, tr("Key", "Cywair")), keyPills, modal);
  const arrivedChosen = Boolean(chosenTypes.size || chosenKeys.size) && matchMedia("(max-width: 800px)").matches;
  filters.classList.toggle("folded", arrivedChosen);
  const change = el("button", { type: "button", class: "change", "aria-expanded": "false", "aria-controls": "browse-filters", onclick: () => {
    filters.classList.remove("folded");
    chosenBar.hidden = true;
    filters.querySelector("button:not(:disabled):not([hidden])")?.focus();
  } }, tr("Change", "Newid"));
  const chosenBar = el("div", { class: "browse-chosen", hidden: !arrivedChosen }, chosenNow, change);

  main.replaceChildren(...[
    el("h1", {}, tr("Browse by type and key", "Pori yn ôl math a chywair")),
    el("p", { class: "lead" }, tr("Pick any types and keys: the jigs and reels in D, say.",
      "Dewiswch unrhyw fathau a chyweiriau: y jigiau a'r riliau yn D, dyweder.")),
    chosenBar, filters, caption, list, jump,
  ].filter(Boolean));
  show(true);
}

// On the home page, the way into the notes page: "Play it to me" goes there and starts
// listening at once (the tap is still the go-ahead for the microphone and sound).
// One line under the search: finding a tune by its notes, played to the microphone or typed.
function notesInvite() {
  const notes = (text) => el("a", { href: pageUrl("notes"), "data-route": true }, text);
  return el("p", { class: "notes-invite" }, el("strong", {}, tr("Know the tune but not its name?", "Gwybod yr alaw ond nid ei henw?")), " ",
    // (Tapping them is on the notes page too, beside the microphone. The comma is kept with
    // the button, so a line doesn't start with it.)
    canListen()
      ? [el("span", { class: "nowrap" }, el("button", { type: "button", class: "link-button listen-start",
          onclick: () => { state.autoListen = true; navigate(pageUrl("notes")); } }, micIcon(), tr("Play it to me", "Chwaraewch hi i mi")), ","),
        tr(" or ", " neu "), notes(tr("type the notes", "deipiwch y nodau"))]
      : notes(tr("Tap or type the notes", "Tapio neu deipio'r nodau")));
}

// What the tune pages can do, for a first visit; once a tune has been opened here (or a
// set made), the home page has Your tunes instead, and this steps aside.
function features() {
  const withChords = state.groupList.filter((g) => g.versions.some((v) => v.chords != null)).length;
  const items = state.lang === "cy" ? [
    ["Unrhyw gywair, unrhyw dempo", "Trawsgyweiriwch alaw i siwtio'ch offeryn neu'ch llais, gwrandewch arni gyda'r nodau'n goleuo, ac ailadroddwch un rhan gan gyflymu bob tro."],
    ["Cordiau", `Enghraifft o gyfeiliant ar gyfer gitâr, piano neu delyn (${withChords} o alawon hyd yma).`],
    ["Setiau", "Casglwch alawon i'w chwarae gyda'i gilydd, yn eich cyweiriau chi, a'u rhannu fel dolen neu god QR."],
  ] : [
    ["Any key, any tempo", "Transpose a tune for your instrument or voice, hear it with the notes lit up, and repeat a part, speeding up each time."],
    ["Chords", `Example accompaniment for guitar, piano or harp (${withChords} tunes so far).`],
    ["Sets", "Gather tunes to play together, in your keys, and share them as a link or a QR code."],
  ];
  return el("section", { class: "features" },
    el("h2", { class: "section-heading" }, tr("What you can do", "Beth allwch chi ei wneud")),
    el("ul", {}, items.map(([name, what]) => el("li", {}, el("strong", {}, name), el("span", {}, what)))));
}

// The holes or tabs, chosen before the first tune, just after the ways in: the music alone
// is one of the choices, and the one chosen at first.
function tabWelcome() {
  const said = el("p", { class: "caption tab-said", "aria-live": "polite" });
  return el("section", { class: "tab-welcome", "aria-labelledby": "tab-welcome-title" },
    el("h2", { id: "tab-welcome-title" }, tr("Tablature, if you want it", "Tablatur, os hoffech chi")),
    el("p", {}, tr("Don't read music yet? Most whistles are in D. Have the tablature for your instrument under every note.",
      "Ddim yn darllen cerddoriaeth eto? Mae'r rhan fwyaf o chwislau yn D. Cewch y tablatur ar gyfer eich offeryn o dan bob nodyn.")),
    el("p", { class: "pills-label", id: "tab-choice-label" }, tr("On every tune", "Ar bob alaw")),
    tabChooser("tab-choice-label", (value, name) => said.replaceChildren(...doneText(value === "none"
      ? tr("Just the music, on every tune. Kept on this device.", "Y gerddoriaeth yn unig, ar bob alaw. Wedi'i gadw ar y ddyfais hon.")
      : tr(`${name} under the notes, on every tune. Kept on this device.`, `${name} o dan y nodau, ar bob alaw. Wedi'i gadw ar y ddyfais hon.`)))),
    said);
}

// Holes or tabs under the notes, as pills in three rows, by how they're read, each with a
// scrap of what it looks like: the music, a whistle's holes, a string's frets. The same on
// the home page and in a tune's way in. "Just the music" is one of them, as much a choice as
// the others: reading the music is how most players play. Kept for every tune (it's the
// reader's instrument), and choosing any, the music alone too, is choosing (tabKnown: the
// invite has done its job). onChoose(value, name, byArrows): going through them with the
// arrow keys, each is chosen in turn.
function tabChooser(labelId, onChoose) {
  const holes = ["whistle-D", "recorder"];
  const tabs = ["mandolin", "guitar"];
  const kept = state.practice.tab;  // another whistle, chosen on a tune
  if (FINGERED[kept] && !holes.includes(kept)) holes.push(kept);
  if (TABS[kept] && !tabs.includes(kept)) tabs.push(kept);
  const name = (value) => (value === "none" ? tr("Just the music", "Y gerddoriaeth yn unig") : (FINGERED[value] ?? TABS[value]).label());
  const choose = (pill, byArrows = false) => {
    const value = pill.dataset.tab;
    state.practice.tab = value;
    state.practice.tabKnown = true;
    savePractice();
    checkRadios(group, (p) => p.dataset.tab === value);
    onChoose(value, name(value), byArrows);
  };
  const row = (sample, values) => el("div", { class: "tab-row" }, sample,
    el("div", { class: "pills plain" }, values.map((value) =>
      el("button", { type: "button", role: "radio", "data-tab": value, onclick: (e) => choose(e.currentTarget) }, name(value)))));
  const group = el("div", { class: "tab-choice", role: "radiogroup", "aria-labelledby": labelId },
    row(tabSample("music"), ["none"]), row(tabSample("holes"), holes), row(tabSample("tabs"), tabs));
  checkRadios(group, (p) => p.dataset.tab === state.practice.tab);
  radioKeys(group, choose);
  return group;
}

// A scrap of each way of reading, beside its choices: a note on the stave; the holes under
// it (G on a D whistle: three covered, three open, a gap between the hands); a string's line
// with its fret numbers.
function tabSample(kind) {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [name, value] of Object.entries({ viewBox: "0 0 20 32", class: `tab-sample ${kind}`, "aria-hidden": "true" })) svg.setAttribute(name, value);
  const add = (tag, attrs, text) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    if (text) node.textContent = text;
    svg.append(node);
  };
  if (kind === "music") {
    for (const y of [6, 11, 16, 21, 26]) add("line", { x1: 0, x2: 20, y1: y, y2: y, class: "line" });
    add("ellipse", { cx: 8.5, cy: 18.5, rx: 3.3, ry: 2.4, transform: "rotate(-20 8.5 18.5)", class: "ink" });
    add("line", { x1: 11.5, x2: 11.5, y1: 18, y2: 3, class: "stem" });
  } else if (kind === "holes") {
    const g = document.createElementNS(SVG_NS, "g");
    g.setAttribute("class", "holes");
    ["●", "●", "●", "○", "○", "○"].forEach((mark, i) => holeMark(g, mark, 10, 3.2 + i * 4.6 + (i >= 3 ? 2.2 : 0), 1.85));
    svg.append(g);
  } else {
    // Each number sits in a gap in its string, as tablature has it, so it isn't read as a dash.
    const string = (y, at) => {
      for (const [x1, x2] of at === undefined ? [[0, 20]] : [[0, at - 3], [at + 3, 20]]) add("line", { x1, x2, y1: y, y2: y, class: "line" });
      if (at !== undefined) add("text", { x: at, y: y + 3, class: "fret" }, at < 10 ? "2" : "0");
    };
    string(8, 6); string(16, 14); string(24);
  }
  return svg;
}

function heroSearch(value = "") {
  const input = el("input", {
    id: "hero-search", type: "search", autocomplete: "off", spellcheck: "false", value,
    placeholder: tr("Find a tune…", "Chwilio am alaw…"), role: "combobox", "aria-expanded": "false",
    "aria-controls": "hero-suggestions", "aria-autocomplete": "list",
  });
  const list = el("ul", { id: "hero-suggestions", class: "suggestions", role: "listbox", hidden: true });
  // Only suggest once something is typed: a list on focus would cover the ways in below.
  attachSearch(input, list, { showAllOnFocus: false });
  return el("div", { class: "search hero-search" },
    el("label", { for: "hero-search", class: "visually-hidden" }, tr("Search tunes by name, book or arranger", "Chwilio am alawon yn ôl enw, llyfr neu drefnydd")),
    input, el("kbd", { class: "shortcut", title: tr("Press / to search", "Pwyswch / i chwilio") }, "/"), list);
}

// ---- Tune page -------------------------------------------------------------------

// The key menu (and a set's keys) say which key, -5 … +6 semitones from the tune's own;
// this says which octave. Of the two ways there, up or down, the one that keeps the
// tune's notes best on the treble stave (B below middle C to the A above it), and if
// both do, the shorter: so D minor to A minor goes up a fifth, not down a fourth, for a
// tune that's already low. The tune's own key never moves.
const STAVE = { low: 59, high: 81 };  // MIDI: B3 … A5

// (a part for several voices: not its bass line, on a bass stave of its own)
function melodyRange(tune) {
  if (!tune.range) {
    const bass = new Set([...tune.abc.matchAll(/^V:\s*(\S+)(.*)$/gm)].filter((m) => /\bbass\b/.test(m[2])).map((m) => m[1]));
    let voice = null;
    const upper = bass.size ? tune.abc.split("\n").filter((line) => {
      voice = /^(?:\[V:|V:)\s*([^\]\s]+)/.exec(line)?.[1] ?? voice;
      return !bass.has(voice) || line.startsWith("K:");
    }).join("\n") : null;
    const pitches = upper ? melodyOf({ abc: upper }) : melodyOf(tune);
    tune.range = pitches.length ? [Math.min(...pitches), Math.max(...pitches)] : null;
  }
  return tune.range;
}

function semitones(tune, key) {
  if (!key || !melodyRange(tune)) return key;
  const [low, high] = melodyRange(tune);
  const outside = (shift) => Math.max(0, STAVE.low - (low + shift)) + Math.max(0, high + shift - STAVE.high);
  const other = key > 0 ? key - 12 : key + 12;
  return outside(other) < outside(key) ? other : key;
}

// A tune moved to another key, its notes and chords written in that key. abcjs spells a
// key with six sharps or six flats in flats (Gb major, Eb minor); players of the session
// instruments read F# major and D# minor, as the key menu says, so those parts are
// written again a letter lower: Gb as F#, Cb as B, and the chords with them.
function transposeAbc(tune, abc, key) {
  return key ? respell(ABCJS.strTranspose(abc, ABCJS.renderAbc("*", abc), semitones(tune, key))) : abc;
}

// A key's note as the key menu says it: with the fewest sharps or flats in its signature,
// and sharps when it's six either way. "Db major" (5 flats, not C#'s 7 sharps), "G# minor",
// "F# major".
const MODE_STEP = { major: 0, Dorian: 2, Phrygian: 4, Lydian: 5, Mixolydian: 7, minor: 9, Locrian: 11 };
const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
function keyNote(pitch, mode = "major") {
  const pc = ((pitch % 12) + 12) % 12;
  const sharps = ((pc - (MODE_STEP[mode] ?? 0) + 12) * 7) % 12;  // its major key, in fifths up from C
  return (sharps <= 6 ? SHARP_NAMES : FLAT_NAMES)[pc];
}
const keyName = (pitch, mode) => `${keyNote(pitch, mode)} ${modeName(mode)}`;

const LETTERS = "CDEFGAB";
function respell(abc) {
  let shift = false;  // writing the notes a letter lower, in this key
  const key = (text) => {  // a K: field: is it one to write again, and how
    const k = /^(\s*)([A-G])([#b]?)(\s*)([A-Za-z]*)/.exec(text);
    if (!k) { shift = false; return text; }
    const pitch = LETTER_PITCH[k[2]] + ({ "#": 1, b: -1 }[k[3]] ?? 0);
    const mode = ABC_MODES[k[5].toLowerCase().slice(0, 3)] ?? "major";
    shift = k[3] === "b" && keyNote(pitch, mode).includes("#");
    return shift ? k[1] + keyNote(pitch, mode) + k[4] + text.slice(k[1].length + k[2].length + k[3].length + k[4].length) : text;
  };
  const note = (acc, letter, octaves) => {
    let step = LETTERS.indexOf(letter.toUpperCase()) + (letter === letter.toLowerCase() ? 35 : 28)
      + [...octaves].reduce((n, c) => n + (c === "'" ? 7 : -7), 0);
    const from = Math.floor(step / 7) * 12 + LETTER_PITCH[LETTERS[step % 7]];
    step -= 1;
    const octave = Math.floor(step / 7);
    const to = octave * 12 + LETTER_PITCH[LETTERS[step % 7]];
    let mark = "";
    if (acc) {
      const value = ACCIDENTALS[acc] + from - to;
      mark = Object.keys(ACCIDENTALS).find((a) => ACCIDENTALS[a] === value);
      if (mark === undefined) throw new Error("no spelling");
    }
    const name = LETTERS[step % 7];
    return mark + (octave >= 5 ? name.toLowerCase() + "'".repeat(octave - 5) : name + ",".repeat(4 - octave));
  };
  const chord = (text) => text.replace(/(^|\/)([A-G])([#b]?)/g, (_, slash, letter, acc) =>
    slash + SHARP_NAMES[(LETTER_PITCH[letter] + ({ "#": 1, b: -1 }[acc] ?? 0) + 12) % 12]);
  const music = (line) => line.replace(/("[^"]*")|(![^!]*!|\+[^+\s]*\+)|\[([A-Za-z]):([^\]]*)\]|(%.*)|(\^\^|\^|__|_|=)?([A-Ga-g])([,']*)/g,
    (all, quoted, deco, field, value, comment, acc, letter, octaves) => {
      if (field) return field === "K" ? `[K:${key(value)}]` : all;
      if (deco || comment) return all;
      if (quoted) return shift && /^"[A-G]/.test(quoted) ? `"${chord(quoted.slice(1, -1))}"` : all;
      return shift ? note(acc, letter, octaves) : all;
    });
  try {
    let body = false;
    return abc.split("\n").map((line) => {
      if (/^K:/.test(line)) { body = true; return `K:${key(line.slice(2))}`; }
      if (!body || /^[A-Za-z+]:/.test(line) || /^%/.test(line)) return line;
      return music(line);
    }).join("\n");
  } catch {
    return abc;  // a note with no spelling a letter lower (beyond a double sharp): leave abcjs's
  }
}

function stripFields(abc, fields) {
  // Header fields to leave off the score (abcjs would print them); they stay in the ABC view.
  return abc.split("\n").filter((line) => !new RegExp(`^[${fields}]:`).test(line)).join("\n");
}

// A long credit (C:) on a narrow score would run into the rest of its line: there it's
// split over two lines (abcjs prints each C: line on its own), before "o alaw" (from a
// tune by) or the like, or else at the space nearest the middle.
function shortCredits(abc, layout) {
  if (!layout.staffwidth) return abc;
  const fits = Math.round(layout.staffwidth / 9);  // characters of credit text across the score
  return abc.replace(/^C:(.*)$/gm, (line, text) => {
    text = text.trim();
    if (text.length <= fits) return line;
    const words = text.split(" ");
    const cut = words.findIndex((w, i) => i > 0 && /^(o|gan|from|by|arr\.?)$/i.test(w));
    const at = cut > 0 ? cut : words.reduce((best, _, i) =>
      Math.abs(words.slice(0, i).join(" ").length - text.length / 2) < Math.abs(words.slice(0, best).join(" ").length - text.length / 2) ? i : best, 1);
    return `C:${words.slice(0, at).join(" ")}\nC:${words.slice(at).join(" ")}`;
  });
}

// A first or second ending ([1, [2) at the start of a line of the ABC, after the bar line
// that ended the line before, is a bar of its own to abcjs: nothing in it, but counted when
// the music is laid out again in shorter lines (wrap), so lines came out one bar short and
// an ending's bracket was left hanging at the end of a line. Laid out again, the ending
// goes onto its bar line.
function endingsOnTheirBars(abc, layout) {
  return layout.wrap ? abc.replace(/(\|)[ \t]*\n[ \t]*(\[\d)/g, "$1$2\n") : abc;
}

// A song's verses after the music (W:) are drawn a line each, as long as it is: where one
// is longer than the music is wide (on a phone), it goes on to the next line, indented,
// after a comma if one leaves the most on the first line. Measured in the score's own
// font (wordsfont), in abcjs's units (pixels; the font's size is in points).
let versePen;
function wrapVerses(abc, layout) {
  const width = (layout.staffwidth ?? 740) - 10;
  versePen ??= document.createElement("canvas").getContext("2d");
  versePen.font = `${SCORE_FORMAT.wordsfont.split(" ").pop() * 4 / 3}px ${SCORE_FACE.replaceAll('"', "")}`;
  const fits = (text) => versePen.measureText(text).width <= width;
  const indent = "\u200b\u00a0\u00a0\u00a0\u00a0";  // abcjs trims spaces, but not a zero-width one before them
  const wrap = (text) => {
    if (fits(text)) return [text];
    const words = text.split(/\s+/);
    let n = 1;
    while (n < words.length && fits(words.slice(0, n + 1).join(" "))) n++;
    const comma = words.slice(0, n).findLastIndex((word, i) => i < n - 1 && /[,;:]$/.test(word));
    if (comma >= 0 && comma >= n / 2) n = comma + 1;
    return [words.slice(0, n).join(" "), ...wrap(indent + words.slice(n).join(" "))];
  };
  return abc.replace(/^W:(.*)$/gm, (line, text) => (fits(text) ? line : wrap(text.trim()).map((l) => `W:${l}`).join("\n")));
}

// The tempo mark, with the word before it when there is one ("Swing ♩ = 112", as swing
// is marked on printed music), or the tune's own ("Maestoso").
function setTempo(abc, beat, bpm, text = "", written = bpm) {
  const k = Math.max(0, abc.search(/^K:/m));
  let head = abc.slice(0, k), body = abc.slice(k);
  // A Q: after the K: but before the music (The Norman's) is the tune's first tempo, as
  // one in the head is: it's taken up there, so the tempo chosen replaces it.
  const opening = /^Q:/m.test(head) ? null : body.match(/^(?:(?:[A-Za-z]:|%).*\n)*?(Q:.*(?:\n|$))/);
  if (opening) {
    head += opening[1].endsWith("\n") ? opening[1] : `${opening[1]}\n`;
    body = body.slice(0, opening[0].length - opening[1].length) + body.slice(opening[0].length);
  }
  // A change of tempo later in the tune (abcjs plays a Q: in the music from there on) is
  // made as much faster or slower as the tune is: against its first tempo (its Q:, or with
  // none, written: the tempo it's played at). In whole notes a minute, as they may count
  // in different notes (Q:3/8=80, Q:1/4=120). And a bare number (Q:120, crotchets) is
  // given its note: abcjs took a bare Q: in the music for the tune's tempo from the start.
  const [bn, bd] = beat.split("/").map(Number);
  const own = head.match(/^Q:(.*?)(\d+)\s*("[^"]*")?\s*$/m);
  const first = own ? own[2] * tempoNote(own[1]) : (written * bn) / bd;
  const words = text || `${own?.[1] ?? ""}${own?.[3] ?? ""}`.match(/"\s*([^"]*?)\s*"/)?.[1];
  const tempo = `Q:${words ? `"${words}" ` : ""}${beat}=${bpm}`;
  const later = body.replace(/(^Q:|\[Q:)([^\]\n]*?)(\d+)(\s*(?:"[^"]*")?\s*)(?=$|\])/gm, (_, field, before, n, after) =>
    `${field}${before.includes("=") ? before : `${before}1/4=`}${Math.round((n * bpm * bn) / bd / first)}${after}`);
  return (/^Q:/m.test(head) ? head.replace(/^Q:.*$/m, tempo) : `${head}${tempo}\n`) + later;
}
// The note a Q: counts in, in whole notes: "3/8=" 3/8; "1/4 1/8=" the two together; none
// (a bare number), a crotchet, as abcjs takes it.
const tempoNote = (before) => [...before.replace(/"[^"]*"/g, "").matchAll(/(\d+)\/(\d+)/g)]
  .reduce((sum, [, n, d]) => sum + n / d, 0) || 1 / 4;

// abcjs names each score "Sheet Music for "<title>"" (its <title> and aria-label), in English.
// about (its key and time, say) is added on, for screen readers: the picture says nothing else.
function nameScore(paper, about = "", tuneTitle = "") {
  const score = paper.querySelector("svg");
  if (!score) return;
  // Drawn without the tune's name (the heading above has it), the music still says it to a screen reader.
  const name = (text) => {
    if (tuneTitle && text === "Sheet Music") text = `Sheet Music for "${tuneTitle}"`;
    return (state.lang === "cy" ? text.replace(/^Sheet Music for /, "Sgôr ").replace(/^Sheet Music$/, "Sgôr") : text) + (about ? `: ${about}` : "");
  };
  const title = score.querySelector("title");
  if (title) title.textContent = name(title.textContent);
  if (score.hasAttribute("aria-label")) score.setAttribute("aria-label", name(score.getAttribute("aria-label")));
}

// How long before a new line's first note the page moves on to it: that note is in sight as
// it's played, and the end of the line before is in mind by then.
const FOLLOW_AHEAD = 400;

// abcjs lights the notes by the page's clock, from the moment Play is pressed, and plays
// them by the sound's clock, which can be slow to get going (the speakers or headphones
// waking up): the first Play lit the notes ahead of what was heard, and they stayed ahead.
// So at each frame its timer is set to where the sound is: from when the sound last
// started (or jumped), on the sound's clock, and where in the tune it started from.
// Called for each new sound (a faster speed makes the sound and the timer again).
function keepToTheSound(controller) {
  const { midiBuffer: sound, timer } = controller;
  const context = ABCJS.synth.activeAudioContext?.();
  if (!sound?._kickOffSound || !timer?.doTiming || !context) return;
  let from = null;
  const kickOff = sound._kickOffSound;
  sound._kickOffSound = (at) => { kickOff(at); from = { time: context.currentTime, at }; };
  // Repeating, the next time round is started ahead, on the sound's clock, to begin the
  // moment this one ends. abcjs only starts it once the lit notes have got there: by the
  // screen's clock, which follows what's heard (later than what's played, by the time
  // the sound takes to come out, more with Bluetooth), so a gap came at every time round.
  let queued = null;  // { sources, time, at }: sounds waiting to start at `time`, from `at` in
  const cancel = () => { queued?.sources.forEach((s) => { try { s.stop(); } catch {} }); queued = null; };
  const queue = (time, at, cut) => {
    queued = { time, at, sources: sound.audioBuffers.map((buffer) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.start(time, at);
      return source;
    }) };
    // (going round before the end of the tune: what's after the part isn't played)
    if (cut) sound.directSource.forEach((s) => { try { s.stop(time); } catch {} });
  };
  const stop = sound.stop;
  sound.stop = () => { cancel(); return stop(); };  // paused, moved, or made again
  // The time round started ahead, now taken on as the sound (its `at`, or null if none was).
  sound.takeQueued = () => {
    if (!queued) return null;
    const { sources, time, at } = queued;
    queued = null;
    sound.directSource = sources;
    sound.isRunning = true;
    sound.pausedTimeSec = undefined;
    sound.startTimeSec = time - at;
    from = { time, at };
    return at;
  };
  const LOOK_AHEAD = 2;  // seconds
  const lookAhead = () => {
    if (queued || !from || !sound.isRunning || !controller.isLooping) return;
    const played = from.at + context.currentTime - from.time;  // where the sound is, in seconds
    const next = controller.cursorControl?.loop?.upcoming?.(played);
    const wait = next && next.end - played;
    if (wait > 0 && wait < LOOK_AHEAD) queue(context.currentTime + wait, next.at, next.cut);
  };
  // The time being heard now: the clock, less the time the sound takes to come out.
  const heard = () => {
    const out = context.getOutputTimestamp?.().contextTime;
    return out > 0 && out > context.currentTime - 1 ? out
      : context.currentTime - (context.outputLatency || context.baseLatency || 0);
  };
  const doTiming = timer.doTiming;
  timer.doTiming = (stamp) => {
    if (from && sound.isRunning && !timer.isPaused) {
      timer.startTime = stamp - 1000 * (from.at + Math.max(0, heard() - from.time));
      lookAhead();
    }
    doTiming(stamp);
  };
}

class Cursor {  // highlights the notes as they play, and keeps playback inside a looped part
  constructor(loop = null) { this.loop = loop; }
  onEvent(event) {
    document.querySelectorAll(".abcjs-note_playing").forEach((n) => n.classList.remove("abcjs-note_playing"));
    if (event) event.elements.flat().forEach((n) => n.classList.add("abcjs-note_playing"));
    // A new line of music: keep it in view.
    // (Back up for a repeat, it's followed from the line just played.)
    if (event && event.line !== this.playing) { this.playing = event.line; this.follow(event, this.note); }
    // Near the end of a line, the next one comes into view before it's played: within
    // FOLLOW_AHEAD of it, or from the line's last note if that's no longer than half a bar.
    const next = event && this.after(event, (e) => e.line !== event.line);
    if (next) {
      const wait = next.milliseconds - event.milliseconds;
      if (wait <= FOLLOW_AHEAD || (wait <= event.millisecondsPerMeasure / 2 && this.after(event) === next)) {
        this.follow(next, event.elements.flat()[0]);
      }
    }
    if (event && this.loop) this.loop.onEvent(event);
  }
  follow(event, from) {
    if (event.line === this.line) return;
    this.line = event.line;
    const note = event.elements.flat()[0];
    if (note) followMusic(note, from);
    this.note = note;
  }
  // The next note played after this one (if given, the next that's on another line): none past
  // a looped part's end, where playback goes back round instead.
  after(event, where = () => true) {
    const next = this.timings?.()?.find((e) => e.type === "event" && e.elements?.length && e.milliseconds > event.milliseconds && where(e));
    if (!next || (this.part && !(next.startChar >= this.part.from && next.startChar < this.part.to))) return null;
    return next;
  }
  // A jump made by hand (a note tapped, the slider, Back to the start): not a time round.
  jumped() { this.loop?.jumped(); }
  onStart() { soundPlayed(); }
  onReady(controller) { keepToTheSound(controller); }
  onFinished() { this.onEvent(null); this.line = this.playing = this.note = undefined; }
}

// ---- D.C., D.S. and Fine ------------------------------------------------------------------
// abcjs draws them (!D.C.!, !fine!, !segno!, or words over the notes, "^D.C. al Fine"), but
// plays on past them: Polca'r Cymro played A A B and stopped. So the sound and the lit notes
// are made from the tune in the order it's played: through once with its repeats, then from
// the start (D.C.) or the segno (D.S.) to the Fine, or to the end if there's none, the
// repeats not taken again (of a part's endings, the last; or the one with the Fine in it). A
// direction over a note is taken at the end of its bar, as it's written over a part's last
// note. A Fine with nothing sending playback back to it does nothing; a D.S. with no segno
// goes back to the start.

// What a note or bar line says: its decorations, and the words written over it.
function directionsAt(item) {
  const said = new Set();
  for (const name of item.decoration ?? []) {
    if (/^D\.[CS]\./.test(name)) said.add(name.slice(0, 4));  // D.C.alfine: D.C.
    else if (name === "fine" || name === "segno") said.add(name);
  }
  for (const { name, position } of item.chord ?? []) {
    if (position === "default") continue;  // a chord
    const text = name.trim();
    if (/^(D\.\s*C\.|da capo)/i.test(text)) said.add("D.C.");
    else if (/^(D\.\s*S\.|dal segno)/i.test(text)) said.add("D.S.");
    else if (/^(fine|segno)$/i.test(text)) said.add(text.toLowerCase());
  }
  return said;
}

// Where playback goes back to and where it stops, as bars counted from 0 (a bar line is
// in the bar it ends): null for a tune played straight through.
function directionsPlan(lines) {
  const voice = lines.flatMap((line) => line.staff?.[0]?.voices?.[0] ?? []);
  const fines = [], endings = [];
  let bar = 0, notes = 0, back = null, segno = null, ending = null;
  for (const item of voice) {
    const said = directionsAt(item);
    if (said.has("segno") && segno === null) segno = item.el_type === "bar" ? bar + 1 : bar;
    if (said.has("fine")) fines.push(bar);
    if (back === null && (said.has("D.C.") || said.has("D.S."))) back = { bar, toSegno: said.has("D.S.") };
    if (item.el_type === "note") notes++;
    if (item.el_type !== "bar") continue;
    if (ending && (item.endEnding || item.startEnding)) { ending.to = bar; ending.notes = notes; ending = null; }
    if (item.startEnding) {
      // Straight after another ending (no notes between): that one's an earlier time through.
      if (endings.at(-1)?.notes === notes) endings.at(-1).earlier = true;
      ending = { from: bar + 1 };
      endings.push(ending);
    }
    bar++;
  }
  if (back === null) return null;
  const last = voice.at(-1)?.el_type === "bar" ? bar - 1 : bar;
  if (ending) ending.to = last;
  const from = back.toSegno ? segno ?? 0 : 0;
  const fine = fines.find((at) => at >= from && at <= back.bar);
  const skip = new Set(endings.filter((e) => e.earlier && !(fine >= e.from && fine <= e.to))
    .flatMap((e) => Array.from({ length: e.to - e.from + 1 }, (_, i) => e.from + i)));
  return { back: back.bar, from, to: fine ?? last, skip };
}

const playedAgain = (plan, bar) => bar >= plan.from && bar <= plan.to && !plan.skip.has(bar);
// A bar line played the second time: no repeat, no ending.
const plainBar = (bar) => ({ ...bar, type: REPEAT_START.has(bar.type) || REPEAT_END.has(bar.type) ? "bar_thin" : bar.type,
  startEnding: undefined, endEnding: undefined });

// abcjs makes the sound from the tune's lines (setUpAudio reads visualObj.lines): a copy of
// the tune with other lines, the rest of it as it is.
const withLines = (visualObj, lines) => Object.assign(Object.create(visualObj), { lines });

// The lines as played, for the sound: up to the D.C. as written, then again what's played
// again, each line's staff (its key, clef and time signature) going with its notes.
function playedLines(lines, plan) {
  const counted = new Map();  // bar lines so far, in each voice ("staff/voice")
  const bars = lines.map((line) => line.staff?.map((staff, s) => staff.voices.map((voice, v) => {
    let n = counted.get(`${s}/${v}`) ?? 0;
    const each = voice.map((item) => (item.el_type === "bar" ? n++ : n));
    counted.set(`${s}/${v}`, n);
    return each;
  })));
  const pass = (played, as) => lines.flatMap((line, l) => {
    if (!line.staff) return [];
    const staff = line.staff.map((st, s) => ({ ...st, voices: st.voices.map((voice, v) => voice.filter((_, i) => played(bars[l][s][v][i])).map(as)) }));
    return staff.some((st) => st.voices.some((voice) => voice.length)) ? [{ ...line, staff }] : [];
  });
  return [...pass((bar) => bar <= plan.back, (item) => item),
    ...pass((bar) => playedAgain(plan, bar), (item) => (item.el_type === "bar" ? plainBar(item) : item))];
}

// The same for the lit notes: a voice of the drawn music (abcjs's makeVoicesArray), in the
// order it's played. The drawn notes themselves, so they light up each time round.
function playedVoice(voice, plan) {
  let n = 0;
  const bars = voice.map((item) => (item.elem.type === "bar" ? n++ : n));
  const again = voice.filter((_, i) => playedAgain(plan, bars[i])).map((item) => (item.elem.type !== "bar" ? item
    : { ...item, elem: Object.create(item.elem, { abcelem: { value: plainBar(item.elem.abcelem) } }) }));
  return [...voice.filter((_, i) => bars[i] <= plan.back), ...again];
}

function followDirections(visualObj) {
  const plan = directionsPlan(visualObj.lines);
  if (!plan) return;
  const { setUpAudio, makeVoicesArray } = visualObj;
  visualObj.setUpAudio = function (options) { return setUpAudio.call(withLines(this, playedLines(this.lines, plan)), options); };
  visualObj.makeVoicesArray = function () { return makeVoicesArray.call(this).map((voice) => playedVoice(voice, plan)); };
}

// ---- Practice: loop a part, speed up, count-in, click, tablature -------------------------

// A tune's parts (A, B, …) as ranges of its ABC text: a part starts at a repeat sign or
// at a double bar line (as in the chord chart), and runs to the next. A second ending
// after a repeat stays with its part, so a :| only ends one if notes come next. A lead-in
// on its own (before the first |:, or between a :| and the next |:) is shorter than a bar:
// it goes with the part it leads into (Angharad Siân's "a" was a part A, repeated alone).
function tuneParts(visualObj) {
  const starts = [0];
  let ended = null;  // where the last double bar line or :| is, until the notes after it
  for (const line of visualObj.lines) {
    for (const item of line.staff?.[0]?.voices?.[0] ?? []) {
      if (item.el_type === "note") {
        if (ended != null) starts.push(ended);
        ended = null;
      } else if (item.el_type === "bar") {
        if (item.startEnding) ended = null;
        else if (REPEAT_START.has(item.type)) { starts.push(item.startChar); ended = null; }
        else if (PART_END.has(item.type)) ended = item.startChar;
      }
    }
  }
  const unique = [...new Set(starts)].sort((a, b) => a - b);
  // Only ranges with notes in them count (a final |] starts nothing).
  const notes = visualObj.lines.flatMap((l) => l.staff?.[0]?.voices?.[0] ?? []).filter((e) => e.el_type === "note");
  let tuplet = 1;
  const lengths = notes.map((n) => {
    if (n.startTriplet) tuplet = n.tripletMultiplier ?? 1;
    const length = (n.duration ?? 0) * tuplet;
    if (n.endTriplet) tuplet = 1;
    return length;
  });
  const short = (p) => notes.reduce((sum, n, i) => sum + (n.startChar >= p.from && n.startChar < p.to ? lengths[i] : 0), 0)
    < visualObj.getBarLength() - 1e-6;
  const parts = [];
  for (const p of unique.map((from, i) => ({ from, to: unique[i + 1] ?? Infinity }))
    .filter((p) => notes.some((n) => n.startChar >= p.from && n.startChar < p.to))) {
    if (parts.length && short(parts.at(-1))) parts.at(-1).to = p.to;
    else parts.push(p);
  }
  // (and anything short left at the end, with the part before)
  if (parts.length > 1 && short(parts.at(-1))) parts.at(-2).to = parts.pop().to;
  return parts.map((p, i) => ({ ...p, label: String.fromCharCode(65 + i) }));
}

// Repeating the whole tune or one part. The player's own loop brings playback round at
// the end of the tune; for a part, whenever playback reaches a note outside it, it jumps
// to the part's first note, played the way it's written (its repeat included). With
// speedUp, each time round is 5% (of the starting tempo) faster, up to speedTo bpm. Only
// playback coming round counts as a time round: a jump made by hand (back to the start, or
// a note tapped outside the part) doesn't make it faster.
function repeatLoop(controller, part, settings, onSpeed) {
  let jumping = false, inside = false, round = false;
  const firstNote = () => controller.timer.noteTimings.find((e) => e.type === "event" && e.startChar != null && e.startChar >= part.from && e.startChar < part.to);
  const cap = () => Math.round((100 * settings.speedTo) / settings.bpm);
  let faster = false;  // the sound being made again, faster
  // Faster for the next time round, if speeding up (then, for a part, back to its start).
  // abcjs's setWarp makes the sound again and carries on from controller.percent, which
  // still said the end of the last time round: so the new sound jumped to the tune's last
  // notes, ended and came round again, racing the player's own loop. Left so once the "to"
  // was reached (nothing made it again), the tune played on doubled or out of time with the
  // notes. So it carries on from where this time round starts (`at`, a fraction of the tune);
  // and only once abcjs's timer has finished with this note (made again inside it, the
  // timer carried on with none, and failed).
  const roundAgain = (at, then = () => {}) => {
    if (settings.speedUp && controller.warp < cap()) {
      const warp = Math.min(cap(), controller.warp + 5);
      onSpeed(warp, cap());
      faster = true;
      setTimeout(() => {
        // Paused, or gone to another tune, in the meantime: not started again.
        if (state.synth !== controller || !controller.isStarted) { faster = false; return; }
        controller.percent = at;
        controller.setWarp(warp).then(then).finally(() => { faster = false; });
      });
    } else {
      then();
    }
  };
  const events = () => controller.timer.noteTimings.filter((e) => e.type === "event" && e.startChar != null);
  const inPart = (e) => e.startChar >= part.from && e.startChar < part.to;
  return {
    // Where the next time round goes on from, and when (both in seconds into the sound),
    // for it to be started ahead (keepToTheSound): from `played` seconds in, the end of the
    // part (cut: what's after it isn't played) or the tune. Not while getting faster: the
    // sound is made again then.
    upcoming(played) {
      if (!controller.timer || faster || (settings.speedUp && controller.warp < cap())) return null;
      const end = controller.timer.lastMoment / 1000;
      const at = firstNote().milliseconds / 1000;  // (the count-in is for the first time through only)
      if (part.whole) return { end, at };
      const all = events();
      const now = all.findLast((e) => e.milliseconds / 1000 <= played);
      if (!now || !inPart(now)) return null;
      const after = all.find((e) => e.milliseconds / 1000 > played && !inPart(e));
      return after ? { end: after.milliseconds / 1000, at, cut: true } : { end, at };
    },
    // The player's own loop has brought playback round to the start of the tune.
    cameRound() { round = true; },
    jumped() { inside = false; round = false; },
    onEvent(event) {
      // While the sound is made again, the old player's last notes still come (with no timer).
      if (faster || !controller.timer) return;
      if (event.startChar == null) return;  // a count-in click
      // Where this time round starts, as a fraction of the tune: its first note (a
      // count-in is for the first time through only).
      const at = () => firstNote().milliseconds / (controller.midiBuffer.duration * 1000);
      if (part.whole) {
        if (round) roundAgain(at());
        round = false;
        return;
      }
      const within = event.startChar >= part.from && event.startChar < part.to;
      if (within) { jumping = false; inside = true; return; }
      if (jumping) return;
      jumping = true;
      // (its time is looked up again after: a faster sound has faster timings). Not straight
      // away: this note may come from a seek (Back to the start, a note tapped), which moves
      // the sound once it has moved the timer, and would undo this one.
      // Started ahead (keepToTheSound), the sound is already there: only the lit notes go.
      const seek = () => setTimeout(() => {
        if (state.synth !== controller || !controller.timer) return;
        const at = controller.midiBuffer.takeQueued?.();
        if (at != null) controller.timer.setProgress(at, "seconds");
        else controller.seek(firstNote().milliseconds / 1000, "seconds");
      });
      if (inside) roundAgain(at(), seek); else seek();
      inside = false;
    },
  };
}

// Fingerings under the stave, for a whistle or a recorder: each hole, top to
// bottom, for each note. They're written as lines of lyrics (w:), one a hole, so abcjs
// lines them up under the notes, and they follow the key menu, since they're worked out
// from the notes as drawn. low: the lowest note (MIDI), as written; holes: the fingering
// for each semitone above it.
const WHISTLE_HOLES = ["●●●●●●", "●●●●●◐", "●●●●●○", "●●●●◐○", "●●●●○○", "●●●○○○",
  "●●◐○○○", "●●○○○○", "●◐○○○○", "●○○○○○", "○●●○○○", "○○○○○○"];
// The recorder's: thumb, then the seven finger holes, baroque (English) fingering, as the
// American Recorder Society's chart has them; ◐ is half a double hole, or a pinched thumb.
// From low C, on a descant.
const RECORDER_HOLES = [
  "●●●●●●●●", "●●●●●●●◐", "●●●●●●●○", "●●●●●●◐○", "●●●●●●○○", "●●●●●○●●",  // C–F
  "●●●●○●●○", "●●●●○○○○", "●●●○●●◐○", "●●●○○○○○", "●●○●●○○○", "●●○○○○○○",  // F♯–B
  "●○●○○○○○", "○●●○○○○○", "○○●○○○○○", "○○●●●●●○", "◐●●●●●○○", "◐●●●●○●○",  // C–F
  "◐●●●○●○○", "◐●●●○○○○", "◐●●○●○○○", "◐●●○○○○○", "◐●●○○●●◐", "◐●●○●●○○",  // F♯–B
  "◐●○○●●○○", "◐●○●●○●●", "◐●○●●○●●", "◐○●●○●●○"];                             // C–D♯
// A whistle's second octave is the first again, blown harder (+).
const whistle = (name, low) => ({ label: () => tr(`Whistle in ${name}`, `Chwisl ${name}`), low, holes: (n) => (n > 23 ? null : WHISTLE_HOLES[n % 12]), high: (n) => n >= 12 });
const FINGERED = {
  "whistle-D": whistle("D", 62), "whistle-C": whistle("C", 60), "whistle-G": whistle("G", 67), "whistle-Bb": whistle("Bb", 70),
  recorder: { recorder: true, jumpUp: true, label: () => tr("Descant recorder", "Recorder desgant"), low: 60, holes: (n) => RECORDER_HOLES[n] ?? null, high: () => false },
};
// A recorder note played an octave up, or two: what's written over its holes.
const OCTAVES_UP = [null, "8va", "15ma"];
// Where a gap goes between the holes, so a column reads as hands do: a whistle's two
// hands (3 | 3); a recorder's thumb, then its left hand and right (1 | 3 | 4).
const HOLE_GROUPS = { 6: [3], 8: [1, 4] };

// abcjs writes the holes as lyrics, one row each; they're drawn over as circles, the same
// size in every font (a font's ◐ can be a half dot with no outline), closer together within
// a hand and a gap between the hands, in the room abcjs left for the rows.
const SVG_NS = "http://www.w3.org/2000/svg";
function drawHoles(text, holes) {
  const size = Number(text.getAttribute("font-size")) || 12;
  const x = Number(text.getAttribute("x"));
  let y = Number(text.getAttribute("y"));
  const marks = [];
  for (const row of text.children) {
    const dy = Number(row.getAttribute("dy"));
    if (dy) y += dy;
    if (OCTAVES_UP.includes(row.textContent)) row.setAttribute("class", "octave-up");
    else if (row.textContent === "+" || row.textContent === "?") row.setAttribute("class", "sign");
    else if (row.textContent === ".") row.textContent = "";  // the room under the holes (withFingerings)
    if (!"●○◐".includes(row.textContent) || !row.textContent) continue;
    marks.push({ mark: row.textContent, y: y - .35 * size });  // the glyph's middle, above its baseline
    row.textContent = "";
  }
  if (marks.length !== holes) return;
  const gaps = HOLE_GROUPS[holes] ?? [];
  const span = marks[holes - 1].y - marks[0].y;
  const step = span / (holes - 1 + gaps.length * .5);  // a gap between hands: half a step more
  const r = step * .4;
  const g = document.createElementNS(SVG_NS, "g");
  g.setAttribute("class", "holes");
  marks.forEach(({ mark }, i) => holeMark(g, mark, x, marks[0].y + step * (i + .5 * gaps.filter((at) => at <= i).length), r));
  text.after(g);
  // Nothing left to read in it (no "8va", "+" or "?"): gone, since an empty text's box sits
  // at the top of the music, and the note's with it, so following the music scrolled up there.
  if (!text.textContent.trim()) text.remove();
}
// One hole: covered (●) filled, open (○) a ring, half-covered (◐) a ring with its left half filled.
function holeMark(parent, mark, cx, cy, r) {
  const ring = document.createElementNS(SVG_NS, "circle");
  for (const [name, value] of Object.entries({ cx, cy, r, class: mark === "●" ? "covered" : "open" })) ring.setAttribute(name, value);
  parent.append(ring);
  if (mark === "◐") {
    const half = document.createElementNS(SVG_NS, "path");
    half.setAttribute("d", `M${cx} ${cy - r}A${r} ${r} 0 0 0 ${cx} ${cy + r}Z`);
    half.setAttribute("class", "covered");
    parent.append(half);
  }
}
// A part for several voices (a Plygain carol's): the tune is the voice named Alaw, or else
// the one the words (w:) are sung to, or else the first. null: a tune with one voice.
const VOICE_LINE = /^(?:\[V:|V:)\s*([^\]\s]+)/;
function melodyVoice(abc) {
  const voices = [...abc.matchAll(/^V:\s*(\S+)(.*)$/gm)];
  if (!voices.length) return null;
  const named = voices.find((m) => /\bs?nm="Alaw"/i.test(m[2]));
  if (named) return named[1];
  let voice = null;
  for (const line of abc.split("\n")) {
    voice = VOICE_LINE.exec(line)?.[1] ?? voice;
    if (line.startsWith("w:") && voice) return voice;
  }
  return voices[0][1];
}
// The melody's notes as abcjs parsed them (not rests), each with the line of the ABC it's
// on: melodyVoice's notes, for a part for several voices (abc: the ABC that was parsed).
function melodyNotes(abc, parsed, voice = melodyVoice(abc)) {
  const starts = [], voiceOn = [];
  let at = 0, current = null;
  for (const line of abc.split("\n")) {
    starts.push(at);
    at += line.length + 1;
    current = VOICE_LINE.exec(line)?.[1] ?? current;
    voiceOn.push(current);
  }
  const lineOf = (char) => { let i = 0; while (i + 1 < starts.length && starts[i + 1] <= char) i++; return i; };
  const voices = (staffLine) => (voice == null ? [staffLine.staff?.[0]?.voices?.[0] ?? []]
    : (staffLine.staff ?? []).flatMap((staff) => staff.voices));
  return parsed.lines.flatMap(voices).flat()
    .filter((note) => note.el_type === "note" && !note.rest)
    .map((note) => ({ note, line: lineOf(note.startChar) }))
    .filter(({ line }) => voice == null || voiceOn[line] === voice);
}
// The tune's notes (MIDI; a chord's highest), as written: worked out once a tune, to say
// which keys, or which whistles, have every note of it.
const tunePitches = new WeakMap();
function pitchesOf(tune) {
  if (!tunePitches.has(tune)) {
    const drawn = ABCJS.renderAbc("*", tune.abc)[0];
    drawn.setUpAudio();
    tunePitches.set(tune, melodyNotes(tune.abc, drawn).filter(({ note }) => note.midiPitches?.length)
      .map(({ note }) => Math.max(...note.midiPitches.map((m) => m.pitch))));
  }
  return tunePitches.get(tune);
}
const notOn = (pitches, instrument, shift) => pitches.filter((p) => !fingering(p + shift, instrument)).length;

// A recorder's notes below its lowest are played an octave up (or two), as recorder players
// do at a session: marked "up" so the jump shows (up: how many octaves, 0 for none).
function fingering(midi, instrument) {
  let n = midi - instrument.low;
  let up = 0;
  while (n < 0 && instrument.jumpUp) { n += 12; up++; }
  const holes = n < 0 ? null : instrument.holes(n);
  return holes && { holes, high: instrument.high(n), up };  // null: not on this instrument
}

// size: the holes' rows, in abcjs's units (a phone draws the music smaller: larger there).
// voice: the melody's, for a part for several voices (melodyVoice), from the tune as written:
// its words, which can say which, may be gone from abc already (hidden).
function withFingerings(abc, instrument, size = 11, voice = melodyVoice(abc)) {
  const lines = abc.split("\n").filter((line) => !/^w:/.test(line));  // a tune's own lyrics would clash
  abc = lines.join("\n");
  const tune = ABCJS.renderAbc("*", abc)[0];
  tune.setUpAudio();  // gives each note its MIDI pitch (midiPitches), key signature and accidentals included
  const perLine = new Map();
  for (const { note, line } of melodyNotes(abc, tune, voice)) {
    if (!perLine.has(line)) perLine.set(line, []);
    // A tied note's continuation has no pitch of its own (it's one sound), but it does
    // take a lyric's place: leave that place empty so the rest stay under their notes.
    perLine.get(line).push(note.midiPitches?.length
      ? fingering(Math.max(...note.midiPitches.map((m) => m.pitch)), instrument) : "tied");
  }
  const out = [`%%vocalfont ${SCORE_FACE} ${size}`];
  const holes = instrument.holes(0).length;
  lines.forEach((line, i) => {
    out.push(line);
    const notes = perLine.get(i);
    if (!notes) return;
    // A note with nothing in a row has "." there, blanked once drawn (drawHoles): not abcjs's
    // "*", which a rest takes when it comes first, so every note after it got the next one's.
    const row = (mark) => out.push(`w:${notes.map(mark).join(" ")}`);
    // What to do differently comes first, next to the note: an octave up (or two), or blow harder.
    if (notes.some((f) => f?.up)) row((f) => (f?.up ? OCTAVES_UP[f.up] : "."));
    if (notes.some((f) => f?.high)) row((f) => (f?.high ? "+" : "."));
    // The holes, a row each; drawn as circles once abcjs has placed them (drawHoles).
    for (let hole = 0; hole < holes; hole++) row((f) => (f === "tied" ? "." : f ? f.holes[hole] : hole === 0 ? "?" : "."));
    // Then a row of room, blanked too, so the holes don't run into the next line's stave
    // and read as its own. abcjs leaves no room for a row of nothing.
    row(() => ".");
  });
  return out.join("\n");
}

// Swing: playback plays each pair of quavers long-short (SWING% of the pair for the
// first), as hornpipes are played. abcjs's player does it (its swing option), for
// time signatures counted in crotchets only (2/4, 3/4, 4/4, C); not the MIDI file.
const SWING = 62;
// A song's words: under its notes (w:), or its verses after the music (W:). Shown unless
// turned off for the tune (settings.words).
const hasWords = (tune) => /^[wW]:/m.test(tune.abc);
const canSwing = (tune) => /^M:\s*(C(?!\|)|[24]\/4)\s*$/m.test(tune.abc);  // not 3/4: waltzes aren't swung

// Tablature under the stave. Mandolin and fiddle share their tuning (GDAE; the numbers
// are semitones above the open string: a mandolin's frets, a fiddle's fingers).
const TABS = {
  mandolin: { instrument: "mandolin", tuning: "GDAE", label: () => tr("Mandolin / fiddle", "Mandolin / ffidil") },
  guitar: { instrument: "guitar", tuning: "EADGBE", label: () => tr("Guitar", "Gitâr") },
};
// A tablature kept from last time that's no longer one of the choices: none.
if (!Object.hasOwn(TABS, state.practice.tab) && !Object.hasOwn(FINGERED, state.practice.tab)) state.practice.tab = "none";

// The click: a woodblock on every felt beat (the one the tempo slider counts), high on
// the first of the bar. abcjs's "drum" pattern is one d per click, then the notes
// (General MIDI 76/77: high/low woodblock) and loudnesses. The count-in is one bar of
// it before the tune; drumOff stops it after that when the click itself is off.
function clickParams(visualObj, tune) {
  const { countIn, click } = state.practice;
  if (!countIn && !click) return {};
  const { num, den } = visualObj.getMeterFraction();
  return { drum: clickBar(num, den, tune.beat), drumBars: 1, drumIntro: countIn ? 1 : 0, drumOff: !click };
}

// A bar of num/den's clicks, a beat apart, as abcjs's "drum" pattern.
function clickBar(num, den, beat) {
  const [bn, bd] = beat.split("/").map(Number);
  const beats = Math.max(1, Math.round((num / den) / (bn / (bd || 1))));
  const notes = [76, ...Array(beats - 1).fill(77)].join(" ");
  const loud = [110, ...Array(beats - 1).fill(80)].join(" ");
  return `${"d".repeat(beats)} ${notes} ${loud}`;
}

// The beat in a bar of another time signature than the tune's first: the tune's own beat
// if it fits the bar (a 9/8 bar in a 6/8 jig: three dotted crotchets; 6/4 in a slow 4/4
// air: six crotchets), or else the bar's own (6/8 in a march counted in minims: two
// dotted crotchets).
function beatIn(num, den, tune, first) {
  const compound = (n, d) => d >= 8 && n % 3 === 0 && n > 3;
  const [bn, bd] = tune.beat.split("/").map(Number);
  if (compound(num, den) === compound(first.num, first.den) && (num * bd) % (den * bn) === 0) return tune.beat;
  return compound(num, den) ? `3/${den}` : `1/${den}`;
}

// A time signature's bar, as numbers: { num: 6, den: 8 } (C is 4/4, C| 2/2).
function meterNumbers(meter) {
  if (meter?.type === "common_time") return { num: 4, den: 4 };
  if (meter?.type === "cut_time") return { num: 2, den: 2 };
  const value = meter?.value?.[0];
  return value ? { num: value.num.split("+").reduce((sum, n) => sum + Number(n), 0), den: Number(value.den) } : null;
}

// abcjs lays out the click, and a jig's strum, for the tune's first time signature, and
// keeps to them through a change of it: a bar of 9/8 in a 6/8 jig had two clicks, half a
// bar apart, and a strum for six of its nine quavers. So after each time signature (an M:
// line, or [M:] in the music) the sound is given what make() makes for it: abcjs's own
// "%%MIDI drum" or "gchord" for that bar. Tunes with only the one are left as they are.
function inEachMetre(visualObj, make) {
  const meters = (line) => [line.staff?.[0]?.meter, ...(line.staff?.[0]?.voices?.[0] ?? []).filter((item) => item.el_type === "timeSignature")];
  if (new Set(visualObj.lines.flatMap(meters).map(meterNumbers).filter(Boolean).map(({ num, den }) => `${num}/${den}`)).size < 2) return;
  const setUpAudio = visualObj.setUpAudio;
  visualObj.setUpAudio = function (options = {}) {
    const after = (meter) => {
      const size = meterNumbers(meter);
      return size ? make(size.num, size.den, options).map(([cmd, ...params]) => ({ el_type: "midi", cmd, params })) : [];
    };
    const lines = this.lines.map((line) => {
      const [staff, ...others] = line.staff ?? [];
      if (!staff?.voices?.length) return line;
      const voice = [...(staff.meter ? after(staff.meter) : []),
        ...staff.voices[0].flatMap((item) => (item.el_type === "timeSignature" ? [item, ...after(item)] : [item]))];
      return { ...line, staff: [{ ...staff, voices: [voice, ...staff.voices.slice(1)] }, ...others] };
    });
    return setUpAudio.call(withLines(this, lines), options);
  };
}

// abcjs writes a whole bar of clicks at every bar line, however short the bar. Where a part
// ends on a short bar and the next starts with a lead-in (the two making one bar, as in Y
// Nant Wrth Fy Nyh), the clicks overlapped and fell off the beat. So they're laid out again:
// a short bar carries on the beats of the one before when the two fit in a bar (the lead-in
// gets none of its own), or else starts afresh, and no click falls past its bar's end.
// And abcjs measures the lead-in (to shorten the count-in by it) up to the first bar line,
// which in a tune starting "|: D |" is before any note: so it found none, and the count-in
// was a bar and a quaver. Here the bar lines before the first note don't count. And abcjs
// stops a count-in without the click where the tune's notes start: with a lead-in, before
// the first bar line, before it's written any click (so no count-in at all). Here the click
// is written all through, and without it only the count-in's bar is kept.
function clicksOnTheBeat(visualObj) {
  const barLength = visualObj.getBarLength();
  visualObj.getPickupLength = () => {
    let length = 0, tuplet = 1;
    for (const item of visualObj.lines.flatMap((l) => l.staff?.[0]?.voices?.[0] ?? [])) {
      if (item.el_type === "bar" && length > 1e-8) return barLength - length < 1e-8 ? 0 : length;
      if (item.startTriplet) tuplet = item.tripletMultiplier ?? 1;
      if (item.el_type === "note" && item.rest?.type !== "spacer") length += (item.duration ?? 0) * tuplet;
      if (item.endTriplet) tuplet = 1;
      if (length > barLength + 1e-8) return 0;
    }
    return 0;
  };
  const setUpAudio = visualObj.setUpAudio;
  visualObj.setUpAudio = (options = {}) => {
    const audio = setUpAudio.call(visualObj, { ...options, drumOff: false });
    const drums = audio.tracks.at(-1);
    if (!drums?.some((e) => e.cmd === "program" && e.instrument === 128)) return audio;
    const bars = [];  // each bar's clicks, from its high one
    for (const click of drums.filter((e) => e.cmd === "note")) {
      if (Number(click.pitch) === 76 || !bars.length) bars.push([click]);
      else bars.at(-1).push(click);
    }
    const eps = 1e-3, kept = [];
    let into = 0;  // how far into the bar's beats this bar starts
    const heard = options.drumOff ? bars.slice(0, options.drumIntro ?? 0) : bars;
    heard.forEach((bar, i) => {
      const beat = bar[0].duration, whole = bar.reduce((sum, click) => sum + click.duration, 0);
      const span = i + 1 < bars.length ? bars[i + 1][0].start - bar[0].start : whole;
      if (into + span > whole + eps) into = 0;
      bar.forEach((click, k) => {
        if (k * beat > into - eps && k * beat < into + span - eps) kept.push({ ...click, start: click.start - into });
      });
      into = into + span < whole - eps ? into + span : 0;
    });
    audio.tracks[audio.tracks.length - 1] = [...drums.filter((e) => e.cmd !== "note"), ...kept];
    return audio;
  };
}

function stopPlayback() {
  const synth = state.synth;
  if (synth?.isLoading) {
    // Still getting its sound ready (the first Play, fetching the piano): taken apart now,
    // abcjs fails and nothing plays again. So when ready it pauses instead of starting
    // (its play turns isStarted over), and goes then.
    synth.isStarted = true;
    synth.control = null;  // the buttons are the next player's now
    const gone = () => { if (synth.isLoading) setTimeout(gone, 100); else synth.destroy(); };
    gone();
  } else if (synth) synth.destroy();
  state.synth = null;
  audioFocus.hold(false);
}

// The words in the music (the credit, the tempo, chords, the endings' numbers, tablature, a
// printed title) in the site's own typeface, not abcjs's Times and Arial: at abcjs's own
// sizes, so it's laid out as before. Given to every drawing of music (renderAbc's format),
// which abcjs reads before the tune, so the tune's own directives (and full screen's sizes)
// come after; and the line numbers in its messages (Add a tune) stay the tune's own.
const SCORE_FACE = '"system-ui, -apple-system, Segoe UI, Roboto, sans-serif"';
const SCORE_FORMAT = Object.fromEntries([["title", "20"], ["subtitle", "16"], ["composer", "14 italic"], ["tempo", "15 bold"],
  ["voice", "13 bold"], ["parts", "15"], ["info", "12 italic"], ["gchord", "12"], ["annotation", "12"], ["vocal", "13"],
  ["words", "16"], ["text", "16"], ["repeat", "13"], ["measure", "14 italic"], ["triplet", "11 italic"],
  ["tablabel", "16"], ["tabnumber", "11"], ["tabgrace", "8"]]
  .map(([name, size]) => [`${name}font`, `${SCORE_FACE} ${size}`]));

// Chords are always drawn (playback reads them from the music), but hidden unless asked
// for: then drawn tiny, so the room above each line kept for them doesn't spread the music out.
const HIDDEN_CHORDS_FORMAT = { ...SCORE_FORMAT, gchordfont: `${SCORE_FACE} 1` };
const STAND_STAFFSEP = 20;  // between lines of music in full screen and on a phone, closer than abcjs's own

// On a narrow screen a tune's own lines (four bars or so, as in the books) shrink to fit
// it, too small to read; there abcjs lays the music out again in shorter lines, at a
// readable size. Wider screens keep the tune's own line breaks.
// The reader can make the music bigger or smaller (musicSize): it's laid out again in
// shorter or longer lines at that size.
const READABLE = 0.75;  // the music's size on a phone (1 is abcjs's own)
const SIZES = [0.8, 1, 1.25, 1.5, 2];  // the reader's choices, state.musicSize
function scoreLayout(paper) {
  const width = paper.clientWidth;
  const own = width / 740;  // the size of the tune's own lines (740: abcjs's line length)
  const zoom = SIZES[state.musicSize];
  if (!width || (own >= 0.6 && zoom === 1)) return {};
  const staffwidth = Math.round(width / ((own >= 0.6 ? own : READABLE) * zoom) / 20) * 20;
  // As many bars as the tune's own lines would fit in that width: short bars (a polka's
  // 2/4) come more to a line than long ones, so a phone isn't left with two bars a line.
  // A song's words under its notes need the room its lines were laid out with: kept to two
  // bars a line at least, not one (a pickup, or a rest, then alone on a line).
  const bars = Math.max(paper.dataset.sung ? 2 : 1, Math.round((Number(paper.dataset.bars) || 4) * staffwidth / 740));
  return { staffwidth, wrap: { minSpacing: 1.8, maxSpacing: 2.7, preferredMeasuresPerLine: bars } };
}

// Full screen on a screen wider than it's tall (a laptop, a tablet on its side): the music
// drawn to fill the width came out a little taller than the screen, for a quarter of the
// tunes, and was read scrolling. Where it can, it's drawn to fit the screen under its name,
// as big as fits, and never smaller than STAND_LEAST (times the reader's size): its own lines
// drawn a little smaller (longer lines, then scaled to the width), or fewer of them with more
// bars to each, whichever is bigger. Where it can't (a long tune), it's left as big as it was,
// to be read scrolling. A set's tunes the same, each under its own strip and name. Returns
// the music drawn, or null where it was left as it was.
const STAND_LEAST = 1.1;  // px to abcjs's unit: a little bigger than a tune's own page on a computer
function standFit(paper, layout, drawAt) {
  if (!document.body.classList.contains("practice") || state.printing) return null;
  const over = () => {  // how many times too tall for the screen, read from the page's top (a set's tune: from its strip)
    const box = paper.getBoundingClientRect();
    const top = paper.closest(".set-tune")?.getBoundingClientRect().top ?? -window.scrollY;
    const room = window.innerHeight - (box.top - top) - 12;
    return room < 200 ? 0 : box.height / room;
  };
  const first = over();
  if (first <= 1) return null;
  const width = paper.clientWidth, drawnAt = layout.staffwidth ?? 740, own = Number(paper.dataset.bars) || 4;
  const scale = (staffwidth) => width / (staffwidth + 30);  // abcjs draws 30 units more than the line
  const least = STAND_LEAST * SIZES[state.musicSize];
  // Its own lines, smaller: the height goes with the size
  const smaller = Math.ceil(((drawnAt + 30) * first * 1.01 - 30) / 10) * 10;
  const same = scale(smaller) >= least ? { ...layout, staffwidth: smaller } : null;
  // A bar more to each line, then another, while that's clearly bigger than its own lines
  // smaller: its own lines keep its phrases (a part's 4 bars a line, its repeat at the end of one)
  for (let bars = (layout.wrap?.preferredMeasuresPerLine ?? Math.round(own * drawnAt / 740)) + 1; ; bars++) {
    const staffwidth = Math.max(drawnAt + 20, Math.round(740 * bars / own / 20) * 20);
    if (scale(staffwidth) < Math.max(least, same ? scale(same.staffwidth) * 1.1 : 0)) break;
    const drawn = drawAt({ staffwidth, wrap: { minSpacing: 1.8, maxSpacing: 2.7, preferredMeasuresPerLine: Math.max(paper.dataset.sung ? 2 : 1, bars) } });
    const now = over();
    if (now > .75 && now <= 1) return drawn;
    // abcjs takes the bars to a line as a wish: a slow air's few long bars could come out
    // twice as many to a line, and the music far smaller than fits. Further on, only smaller.
    if (now <= .75) break;
  }
  return drawAt(same ?? layout);
}

// Not one bar left alone on a line (a whole line of the screen for a few notes), no
// first or second ending starting at the very end of a line (its bracket left hanging
// there), and no pickup at the end of a line or alone on one: it starts the line of the bar
// it leads into. abcjs breaks the lines by its own rules; where they leave any of these, the
// lines are broken again here (evenLines), from each bar's own width, or, for music that can't be
// measured so, drawn with a bar more on each line, a little closer together; kept if
// that's better. Returns the music drawn. A song with its words under the notes (sung) is
// laid out by sungLines instead: these bars' widths are measured without the words.
function noLoneBar(visualObj, layout, draw, abc, format, sung = false) {
  if (!layout.wrap || !visualObj) return visualObj;
  if (sung) return sungLines(layout, draw) ?? visualObj;
  const faults = (music) => {
    const voices = music.lines.filter((line) => line.staff).map((line) => line.staff[0].voices[0]);
    const lines = voices.map((voice) => voice.filter((x) => x.el_type === "bar"));
    const most = Math.max(...lines.map((bars) => bars.length));
    const pickups = pickupBars(music);
    // A line of just a bar line (the |: a part starts with, put on a line of its own when
    // abcjs lays out a bar a line) is wrong however few bars the lines have.
    const empty = voices.filter((voice) => !voice.some((x) => x.el_type === "note")).length;
    // A part's |: left at the end of the line before (after the :| the part before ends
    // with), the line the part starts on then starting with no repeat sign.
    const hanging = lines.filter((bars, i) => i < lines.length - 1 && bars.at(-1)?.type === "bar_left_repeat").length;
    return {
      most,
      count: empty + hanging + (lines.length < 2 || most < 2 || layout.wrap.preferredMeasuresPerLine < 2 ? 0
        : lines.filter((bars) => bars.length === 1 || bars.at(-1)?.startEnding).length),
      pickups: lines.filter((bars, i) => i < lines.length - 1 && pickups.has(bars.at(-1))).length,
    };
  };
  // Fewer pickups left at the end of a line, then fewer of the others.
  const better = (a, b) => a.pickups < b.pickups || (a.pickups === b.pickups && a.count < b.count);
  const was = faults(visualObj), { most } = was;
  if (!was.count && !was.pickups) return visualObj;
  const breaks = evenLines(visualObj, naturalWidths(abc, format), layout.wrap.preferredMeasuresPerLine);
  const even = breaks && draw({ staffwidth: layout.staffwidth, lineBreaks: [breaks] });
  if (even && better(faults(even), was)) return even;
  // Measured, the lines can't be better without crowding them: as abcjs had them. (Its own
  // measure, for "a bar more on each line", takes a short line's bars for wide ones.)
  if (breaks) return draw(layout) ?? visualObj;
  const again = draw({ ...layout, wrap: { ...layout.wrap, minSpacing: 1.5, preferredMeasuresPerLine: most + 1 } });
  return again && better(faults(again), was) ? again : draw(layout) ?? visualObj;
}

// A song's own lines were laid out with room for its words: kept, a line with more bars
// than the screen has room for (layout.wrap's) split as evenly as it goes. abcjs's own
// line breaking, measuring the notes only, crowded the words, or left a bar alone. (Its
// lineBreaks count bars its own way, around endings and bars split between lines: where
// the split lines don't come out as planned, the tune's own lines are kept.)
function sungLines(layout, draw) {
  const own = draw({ staffwidth: layout.staffwidth });
  if (!own) return null;
  const barsOf = (music) => music.lines.filter((l) => l.staff)
    .map((l) => l.staff[0].voices[0].filter((x, i) => x.el_type === "bar" && i > 0).length);  // a bar line a line starts with ends no bar
  const most = layout.wrap.preferredMeasuresPerLine;
  const counts = barsOf(own);
  if (counts.every((n) => n <= most)) return own;
  const planned = [], breaks = [];
  let measures = 0, pickup = own.getPickupLength() > 0;  // a pickup isn't one of lineBreaks' bars
  for (let n of counts) {
    const extra = pickup ? 1 : 0;
    n -= extra;
    pickup = false;
    const parts = Math.ceil(n / most);
    for (let k = 1; k <= parts; k++) {
      const end = Math.round((n * k) / parts);
      planned.push(end - Math.round((n * (k - 1)) / parts) + (k === 1 ? extra : 0));
      breaks.push(measures + end);  // lineBreaks: the bars before each break
    }
    measures += n;
  }
  const split = draw({ staffwidth: layout.staffwidth, lineBreaks: [breaks.slice(0, -1)] });
  return split && barsOf(split).join() === planned.join() ? split : draw({ staffwidth: layout.staffwidth });
}

// The bar lines that end a pickup: a bar shorter than the time signature's at the start of
// the tune or of a part (after a repeat or a double bar), the notes leading into the bar
// after it. Not the short bar a part ends with, before the repeat.
function pickupBars(music) {
  const meter = music.getMeterFraction?.();
  const whole = meter?.num && meter?.den ? meter.num / meter.den : 0;
  const found = new Set();
  if (!whole) return found;
  let length = 0, times = 1, partStart = true;
  for (const x of music.lines.filter((line) => line.staff).flatMap((line) => line.staff[0].voices[0])) {
    if (x.el_type === "note") {
      if (x.startTriplet) times = x.tripletMultiplier ?? 1;
      length += (x.duration ?? 0) * times;
      if (x.endTriplet) times = 1;
    } else if (x.el_type === "bar") {
      if (length > 0 && length < whole * 0.99 && partStart) found.add(x);
      partStart = length === 0 || x.type !== "bar_thin";  // (nothing before it: the bar line a part starts with)
      length = 0;
    }
  }
  return found;
}

// Where to break the lines of music abcjs laid out (wrap), as abcjs's lineBreaks (the
// bars each line ends on), from each bar's own width (naturalWidths): lines as evenly
// full as they'll go (one a little closer together, where that helps), no short bar alone
// on a line, and no line ending where a first or second ending begins. (abcjs measured the
// bars too, but on the tune's own lines, each stretched or squeezed to the width, so a
// short line's bars, the last of a part, say, came out twice as wide as they are.) Null
// for music in more than one block. perLine: the bars a line the layout asked for; at one
// (long bars, a 9/8's), a bar alone on a line is just what's wanted.
const ROOM = 1.3;
function evenLines(music, natural, perLine = 2) {
  const [measured, ...more] = music.explanation ?? [];
  if (!measured || more.length || !natural) return null;
  const widths = natural, n = widths.length;
  if (measured.widths.measureWidths.length !== n) return null;
  // room: what a line takes, in bars' own widths: notes drawn up to about a quarter closer
  // than their own spacing, as abcjs draws a full line; tight: closer still, for a line
  // that needs it (to keep an ending's bracket off its end, or a bar from being alone).
  const room = (measured.staffWidth - measured.widths.left) * ROOM, tight = room * 1.2;
  const bars = music.lines.filter((line) => line.staff).flatMap((line) => line.staff[0].voices[0].filter((x) => x.el_type === "bar"));
  if (bars.length < n - 1) return null;
  const pickups = pickupBars(music);
  // best[j]: the least cost of the music up to bar j (its lines, and where the last ended)
  const best = [{ cost: 0, from: -1 }];
  for (let j = 1; j <= n; j++) {
    best[j] = { cost: Infinity, from: 0 };
    if (j < n && (pickups.has(bars[j - 1]) || !widths[j - 1])) continue;  // a pickup (or a part's |:) goes with the bar after it
    let width = 0, full = 0;  // full: the line's bars that aren't pickups (or a bar line it starts with)
    for (let i = j - 1; i >= 0; i--) {
      width += widths[i];
      if (widths[i] && !pickups.has(bars[i])) full++;
      if (width > tight && full > 1) break;  // a pickup and its bar together, however wide
      const filled = Math.min(width / room, 1);
      let cost = j === n ? Math.max(0, 0.5 - filled) ** 2 : (1 - filled) ** 2;
      if (width > room && i < j - 1) cost += 3 + (10 * (width - room)) / room;  // closer together
      if (i === j - 1 && filled < 0.55 && n > 1 && perLine > 1) cost += 4;  // a short bar alone
      if (j < n && bars[j - 1]?.startEnding) cost += 16;  // an ending's bracket left at the end
      if (best[i].cost + cost < best[j].cost) best[j] = { cost: best[i].cost + cost, from: i };
    }
  }
  const breaks = [];
  for (let j = best[n].from; j > 0; j = best[j].from) breaks.unshift(j - 1);
  return breaks;
}

// Each bar's width as abcjs draws it at its own spacing: the tune drawn once, out of
// sight, in the score's fonts, as one long line that isn't stretched to fit (%%stretchlast false). The
// holes' rows and a song's words (w:, W:) are left out; a tune with fields among its notes
// (a change of key or voice on a line of its own) isn't measured: null.
function naturalWidths(abc, format) {
  const all = abc.split("\n");
  const k = all.findIndex((line) => /^K:/.test(line));
  const body = all.slice(k + 1).filter((line) => line.trim() && !/^(%|[wW]:)/.test(line));
  if (k < 0 || body.some((line) => /^[A-Za-z]:/.test(line))) return null;
  const one = [...all.slice(0, k + 1).filter((line) => !/^w:/.test(line)), "%%stretchlast false",
    body.map((line) => line.replace(/\\\s*$/, "")).join(" ")].join("\n");
  const out = el("div", { class: "measuring", "aria-hidden": "true" });
  document.body.append(out);
  try {
    const line = ABCJS.renderAbc(out, one, { staffwidth: 20000, paddingtop: 0, format })[0]?.lines.find((l) => l.staffGroup);
    if (!line) return null;
    // A bar line with no notes before it (the |: a part starts with, after the :| or the
    // time signature) is no bar: 0 wide.
    const widths = [];
    let start = null, notes = false;
    for (const x of line.staffGroup.voices[0].children) {
      if (start === null && !x.isClef && !x.isKeySig) start = x.x;
      if (x.type === "note") notes = true;
      if (x.type === "bar" && start !== null) { widths.push(notes ? x.x - start : 0); start = x.x; notes = false; }
    }
    return widths;
  } finally {
    out.remove();
  }
}

// The bars on a line of the tune as written (the middle one of its lines, so a short
// last line doesn't count): what scoreLayout scales down for a narrow screen.
function ownBarsPerLine(abc) {
  const body = abc.slice(abc.search(/^K:/m)).split("\n").slice(1)
    .filter((line) => line.trim() && !/^([A-Za-z]:|%)/.test(line));
  const counts = body.map((line) => line.replace(/"[^"]*"|![^!]*!|\[[A-Za-z]:[^\]]*\]/g, "")
    .split(/\|+\]?|::|:\||\|:/).filter((bar) => /[A-Ga-gz]/.test(bar)).length).filter(Boolean).sort((a, b) => a - b);
  return counts.length ? counts[Math.floor(counts.length / 2)] : 4;
}

// Playing along: the page keeps the line being played in view, near the top, so hands can
// stay on the instrument. Not while the reader is scrolling themselves (for a few seconds
// after), nor when they've gone elsewhere on the page.
let handsOnPage = 0;
for (const type of ["wheel", "touchmove"]) {
  window.addEventListener(type, () => { handsOnPage = Date.now(); }, { passive: true });
}
// …or with the keyboard (space is play/pause), or the scrollbar (a press on the page itself).
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End"]);
window.addEventListener("keydown", (e) => { if (SCROLL_KEYS.has(e.key) && !e.target.closest?.("input, select, textarea, [role=slider]")) handsOnPage = Date.now(); });
window.addEventListener("pointerdown", (e) => { if (e.target === document.documentElement) handsOnPage = Date.now(); });
function followMusic(note, from = null) {
  if (Date.now() - handsOnPage < 4000) return;
  const box = note.getBoundingClientRect();
  if (!box.height) return;
  // The whole tune already in sight (a short one, on a big screen): nothing to follow.
  const score = note.closest("svg")?.getBoundingClientRect();
  if (score && score.top >= 0 && score.bottom <= window.innerHeight) return;
  // What stays at the top of the screen over the music: the bar pinned on a phone, and the
  // player pinned under it (on a phone, and in full screen).
  const pinned = [...document.querySelectorAll(".topbar, .score > .audio")]
    .filter((x) => ["sticky", "fixed"].includes(getComputedStyle(x).position))
    .reduce((bottom, x) => Math.max(bottom, x.getBoundingClientRect().bottom), 0);
  const top = pinned + 8, bottom = window.innerHeight * 0.7;
  // The music, or just past it; or the line just played, so a repeat goes back up with it.
  const near = (b) => b.height && b.bottom > top - 150 && b.top < window.innerHeight + 150;
  const seen = near(box) || (from?.isConnected && near(from.getBoundingClientRect()));
  if (!seen || (box.top >= top && box.bottom <= bottom)) return;
  window.scrollTo({ top: window.scrollY + box.top - top - 48,
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

// − and + for the music's size: for reading at a distance (a tablet on a music stand)
// or with poor sight. Kept on this device.
// Its label says the size, as Tempo's says the tempo: "Size: 125%" (100%: as drawn).
function musicSize(redraw) {
  const label = el("span", { class: "label", "aria-hidden": "true" });  // above the buttons, as Key and Tempo
  const button = (step, text, name) => el("button", { type: "button", "aria-label": name, onclick: () => {
    state.musicSize = Math.max(0, Math.min(SIZES.length - 1, state.musicSize + step));
    try { localStorage.setItem("musicSize", state.musicSize); } catch {}
    show();
    redraw();
  } }, text);
  const smaller = button(-1, "−", tr("Smaller music", "Cerddoriaeth lai"));
  const bigger = button(1, "+", tr("Bigger music", "Cerddoriaeth fwy"));
  // Where the label has no room (a set's row on a phone), the size alone, between the buttons.
  const now = el("span", { class: "size-now", "aria-hidden": "true" });
  const group = el("div", { class: "music-size", role: "group" }, label, el("div", { class: "buttons" }, smaller, now, bigger));
  const show = () => {
    const size = `${Math.round(SIZES[state.musicSize] * 100)}%`;
    label.textContent = tr(`Size: ${size}`, `Maint: ${size}`);
    now.textContent = size;
    group.setAttribute("aria-label", tr(`Size of the music: ${size}`, `Maint y gerddoriaeth: ${size}`));
    smaller.disabled = state.musicSize === 0;
    bigger.disabled = state.musicSize === SIZES.length - 1;
  };
  show();
  return group;
}

// Laying it out, abcjs measures the music in a 1px svg it leaves on the page, as an
// image without a name: screen readers can skip it.
function hideMeasuring() {
  document.querySelectorAll("body > svg[role='img']").forEach((s) => s.setAttribute("aria-hidden", "true"));
}

// Tapping (or clicking) a note while the tune plays jumps there: to practise a passage, or
// find your place. A note in a repeated part starts from its first time round. Stopped, a
// tap does nothing: at a session the music is read, and a touch on it mustn't start the sound.
// Not when the finger was scrolling the page, though: abcjs takes any touch that ends on a
// note as a tap, even one that moved, or one that only stopped the page sliding on.
let touchAt = null, touchMoved = false, scrolledAt = 0;
window.addEventListener("scroll", () => { scrolledAt = Date.now(); }, { passive: true });
window.addEventListener("touchstart", (e) => {
  const t = e.touches[0];
  touchAt = t && { x: t.clientX, y: t.clientY };
  touchMoved = Date.now() - scrolledAt < 150;  // the page still sliding from a flick
}, { passive: true, capture: true });
window.addEventListener("touchmove", (e) => {
  const t = e.touches[0];
  if (touchAt && t && Math.hypot(t.clientX - touchAt.x, t.clientY - touchAt.y) > 10) touchMoved = true;
}, { passive: true, capture: true });
function playFrom(abcElem, tuneNumber, classes, analysis, drag, event) {
  if (touchMoved && !event?.type?.startsWith("mouse")) return;  // abcjs passes the touch, or the touchend
  const ms = [abcElem.currentTrackMilliseconds ?? []].flat()[0];
  const player = state.synth;
  if (ms == null || !player?.isStarted) return;
  player.cursorControl?.jumped();
  // The note's time is at the written tempo; sped up (setWarp), the sound gets there sooner.
  player.seek(ms / 1000 / ((player.warp || 100) / 100), "seconds");
}

function drawScore(tune, paper, audio, chart, onSpeed = () => {}) {
  stopPlayback();
  const settings = state.settings.get(tune.slug);
  const { transpose, bpm } = settings;
  // S:, Z:, B: (book), N: (notes), A: (area), H: (history) and R: (the tune type) are in
  // the Details box, so leave them off the score; the version tabs say which version it is.
  // Played swung, the score says so in its tempo mark, printed too.
  const swung = settings.swing && canSwing(tune);
  let abc = setTempo(stripFields(tune.abc, "SZBNAHDR"), tune.beat, bpm, swung ? "Swing" : "", tune.bpm).replace(/^(T:.*) \(version \d+\)$/m, "$1");
  abc = transposeAbc(tune, abc, transpose);
  if (!settings.words) abc = abc.replace(/^[wW]:.*\n?/gm, "");
  const tab = TABS[state.practice.tab];
  const fingered = FINGERED[state.practice.tab];
  // On a phone, at a session, the holes are drawn larger, to be read on a stand.
  if (fingered) abc = withFingerings(abc, fingered, paper.clientWidth && paper.clientWidth < 600 ? 13 : 11, melodyVoice(tune.abc));
  // The tune's name is the page's heading, just above: on screen the score leaves it out,
  // so the music starts higher. Printed, it keeps it (the heading isn't printed).
  if (!state.printing) abc = abc.replace(/^T:.*\n/gm, "");
  paper.dataset.bars = ownBarsPerLine(tune.abc);
  paper.dataset.sung = settings.words && /^w:/m.test(tune.abc) ? "yes" : "";
  const layout = scoreLayout(paper);
  paper.dataset.layout = JSON.stringify(layout);  // what a resize compares with (not standFit's)
  const written = abc;
  const abcFor = (layout) => {
    let abc = wrapVerses(endingsOnTheirBars(shortCredits(written, layout), layout), layout);
    // Full screen on a wide screen draws the music bigger, to fill it, and the credit and the
    // tempo with it, until they outgrew the tune's name above: the credit is kept at its usual
    // size. The tempo's "= 112" grows with its note (♩.), read from the stand, but no bigger
    // than the name (1.35rem): at its usual size beside a big note it looked cut short.
    const grow = paper.clientWidth / ((layout.staffwidth ?? 740) + 30);
    if (document.body.classList.contains("practice") && !state.printing && grow > 1.1) {
      abc = `%%composerfont * ${Math.round(13 / grow)}\n%%tempofont * ${Math.round((12 * Math.min(grow, 1.75)) / grow)}\n${abc}`;
    }
    // On the music stand, and on a phone (its lines laid out again, shorter), the lines of
    // music sit closer together, so more of the tune is in sight at once (a slow air on the
    // stand, or a 32-bar reel on a phone, the whole of it).
    if ((layout.wrap || document.body.classList.contains("practice")) && !state.printing) abc = `%%staffsep ${STAND_STAFFSEP}\n${abc}`;
    return abc;
  };
  // Printed from the Print menu, the chords are on the music for "Print with chords" only;
  // printed from the browser's own menu, as they are on screen.
  const chordsShown = state.printing && document.body.dataset.print ? document.body.dataset.print === "with-chords" : state.practice.chordsOnScore;
  const format = chordsShown ? SCORE_FORMAT : HIDDEN_CHORDS_FORMAT;
  // The tablature's name is said once, above the music (fingeringKey), not on every line.
  const tablature = tab ? [{ instrument: tab.instrument, label: "" }] : null;
  const drawAt = (layout) => {
    const abc = abcFor(layout);
    const render = (layout) => ABCJS.renderAbc(paper, accompaniment(abc, settings.chords.play),
      { responsive: "resize", add_classes: true, paddingtop: 0, format, ...layout, ...(tablature ? { tablature } : {}),
        // Laying the music out again in shorter lines (wrap), abcjs reads the tune again and
        // leaves its tablature behind: given back here, before it's drawn.
        afterParsing: (parsed) => { if (tablature && !parsed.tablatures) parsed.tablatures = ABCJS.parseOnly(abc, { tablature })[0].tablatures; },
        selectTypes: ["note"], clickListener: playFrom })[0];
    return noLoneBar(render(layout), layout, render, abc, format, !fingered && !!paper.dataset.sung);
  };
  let visualObj = drawAt(layout);
  // Full screen: the whole tune on the screen where it can be (standFit).
  visualObj = standFit(paper, layout, drawAt) ?? visualObj;
  // The sound as the music says: the click's beats and the strum change with the time
  // signature (the tune's own %%MIDI gchord kept), and D.C. and D.S. are followed.
  const strum = settings.chords.play !== "tune" && !/^%%MIDI\s+gchord/m.test(tune.abc);
  inEachMetre(visualObj, (num, den, options) => [
    ...(options.drum ? [["drum", ...clickBar(num, den, beatIn(num, den, tune, visualObj.getMeterFraction())).split(" ")]] : []),
    ...(strum ? [["gchord", STRUMS[`${num}/${den}`] ?? ""]] : []),
  ]);
  followDirections(visualObj);
  clicksOnTheBeat(visualObj);
  // abcjs makes each clickable note a Tab stop: hundreds, between the player and the rest
  // of the page. Keyboards have the space bar to play instead.
  paper.querySelectorAll("svg [tabindex]").forEach((n) => n.removeAttribute("tabindex"));
  // A whistle's or recorder's "8va" (an octave up) in red, so the jump shows (style.css).
  paper.classList.toggle("fingered", !!fingered);
  // The holes drawn as circles, in the room abcjs leaves for them: abcjs spaces the rows
  // in ems, so the spacing is fixed in units first, to be measured.
  if (fingered) {
    const holes = fingered.holes(0).length;
    for (const text of paper.querySelectorAll(".abcjs-lyric")) {
      const size = Number(text.getAttribute("font-size"));
      for (const row of text.children) if (row.getAttribute("dy") === "1.2em" && size) row.setAttribute("dy", 1.2 * size);
      drawHoles(text, holes);
    }
  }
  hideMeasuring();
  const { num, den } = visualObj.getMeterFraction();
  nameScore(paper, [
    tune.key && keyName(tune.key.pitch + transpose, tune.key.modeName),
    num && tr(`${num}/${den} time`, `amser ${num}/${den}`),
    swung && tr("swung", "gyda swing"),
  ].filter(Boolean).join(", "), tune.base);
  // Chords are always drawn (so playback has them), and hidden unless asked for.
  paper.classList.toggle("hide-chords", !chordsShown);
  if (chart) {
    const grid = chordChart(visualObj);
    grid.setAttribute("aria-hidden", "true");  // read as words instead (chartWords)
    chart.replaceChildren(grid, chartWords(grid));
    if (tune.key) {  // printed above the chart (print-only)
      const { pitch } = tune.key;
      chart.parentElement.querySelector(".print-key").textContent = `${tr("Key", "Cywair")}: ${keyName(pitch + transpose, tune.key.modeName)}`;
    }
  }
  // (a tune whose chords have gone since "Chords only" was kept for it: the tune)
  const audioParams = { ...AUDIO_PARAMS, chordsOff: tune.chords == null || settings.chords.play === "tune",
    voicesOff: tune.chords != null && settings.chords.play === "chords",
    ...(settings.swing ? { swing: SWING } : {}),
    ...clickParams(visualObj, tune) };
  const parts = tuneParts(visualObj);
  // The Repeat menu: -2 off, -1 the whole tune, 0… a part.
  const part = settings.loop === -1 ? { from: 0, to: Infinity, whole: true } : parts[settings.loop];

  audio.replaceChildren();
  if (!ABCJS.synth.supportsAudio()) {
    audio.textContent = tr("Audio is not supported in this browser.", "Dyw'r porwr hwn ddim yn gallu chwarae sain.");
    return { parts };
  }
  const controller = new ABCJS.synth.SynthController();
  const cursor = new Cursor();
  cursor.timings = () => controller.timer?.noteTimings;
  // The count-in's bar comes before the tune in the sound: the lit notes wait for it too
  // (abcjs's timings start that many bars in), and so do the jumps made by their times.
  cursor.extraMeasuresAtBeginning = audioParams.drumIntro ?? 0;
  controller.load(audio, cursor, {
    displayLoop: false, displayRestart: true, displayPlay: true, displayProgress: true,
  });
  // load() doesn't pass abcjs's title options on, so set them here (its own say "Click to …").
  for (const [button, title] of [["reset", tr("Back to the start", "Yn ôl i'r dechrau")],
    ["start", tr("Play / pause (space bar)", "Chwarae / oedi (bylchwr)")], ["progress-background", tr("Move to another point in the tune", "Symud i fan arall yn yr alaw")]]) {
    audio.querySelector(`.abcjs-midi-${button}`)?.setAttribute("title", title);
    audio.querySelector(`.abcjs-midi-${button}`)?.setAttribute("aria-label", title);
  }
  // For screen readers and keyboards: Play says whether it's playing (abcjs marks it
  // "pushed" while it is). abcjs's position bar is a button, so a real slider (a range
  // input, unseen) lies over it: pressed, dragged or moved with the arrow keys, Home and End,
  // it moves playback, and it says where in the tune it is. The bar itself only shows it.
  const start = audio.querySelector(".abcjs-midi-start");
  const bar = audio.querySelector(".abcjs-midi-progress-background");
  const clock = audio.querySelector(".abcjs-midi-clock");
  // A place chosen on the slider before anything has played (abcjs can't jump until its
  // sound is ready): Play starts there. Without it, the slider went back to the start.
  let startAt = null;
  const seek = el("input", { type: "range", class: "seek", min: 0, max: 100, step: 1, value: 0,
    "aria-label": tr("Position in the tune", "Lle yn yr alaw"),
    oninput: (e) => {
      const at = Math.min(.999, +e.target.value / 100);
      cursor.jumped();
      if (controller.timer) controller.seek(at); else startAt = at;
      showState();
    } });
  // Play pressed and the piano notes still coming: the bar's groove fills as they arrive.
  // Not for a moment (notes already saved come at once), so it doesn't flicker.
  let fetchShown = 0;
  const showFetch = () => {
    const track = seek.parentElement;
    const loading = audio.isConnected && start?.classList.contains("abcjs-loading");
    // Watched while Play waits: its notes may only be asked for a moment after.
    noteFetches.watchers[loading ? "add" : "delete"](showFetch);
    if (!loading || !noteFetches.started) {
      clearTimeout(fetchShown);
      fetchShown = 0;
      track?.classList.remove("fetching");
      seek.removeAttribute("aria-busy");
      return;
    }
    track?.style.setProperty("--fetched", `${(100 * noteFetches.done / noteFetches.started).toFixed(1)}%`);
    if (!fetchShown) fetchShown = setTimeout(() => {
      if (!start.classList.contains("abcjs-loading")) return;
      track?.classList.add("fetching");
      seek.setAttribute("aria-busy", "true");
    }, 300);
  };
  const showState = () => {
    showFetch();
    const playing = start?.classList.contains("abcjs-pushed");
    if (playing && startAt !== null && controller.timer) { controller.seek(startAt); startAt = null; }
    if (playing !== audioFocus.playing && state.synth === controller) audioFocus.hold(playing, tune.title);
    audio.classList.toggle("playing", !!playing);  // pinned while it plays (style.css)
    if (playing) heardWithTheMusic(tune);
    start?.setAttribute("aria-label", playing ? tr("Pause (space bar)", "Oedi (bylchwr)") : tr("Play (space bar)", "Chwarae (bylchwr)"));
    const percent = Math.round((startAt ?? controller.percent ?? 0) * 100);
    if (document.activeElement !== seek) seek.value = percent;
    seek.setAttribute("aria-valuetext", `${clock?.textContent.trim() || "0:00"} (${percent}%)`);
  };
  if (bar) {
    bar.tabIndex = -1;
    bar.setAttribute("aria-hidden", "true");
    const track = el("span", { class: "seek-track" });
    bar.replaceWith(track);
    track.append(bar, seek);  // moved, not copied: abcjs keeps its hold on the bar
  }
  // A new player: the note over it says what will sound with no signal (fillSoundNote).
  queueMicrotask(() => paper.closest(".score")?.querySelectorAll(".sound-note").forEach(fillSoundNote));
  audio.querySelector(".abcjs-midi-reset")?.addEventListener("click", () => { startAt = null; showState(); });
  // (said before abcjs's own goes back, which lights the first note straight away)
  audio.addEventListener("click", (e) => { if (e.target.closest(".abcjs-midi-reset")) cursor.jumped(); }, true);
  for (const node of [start, clock].filter(Boolean)) {
    new MutationObserver(showState).observe(node, { attributes: true, attributeFilter: ["class"], childList: true, characterData: true, subtree: true });
  }
  showState();
  controller.setTune(visualObj, false, audioParams);
  state.synth = controller;
  // setWarp (the speed-up) also updates abcjs's own tempo box, which isn't shown.
  if (controller.control) controller.control.setWarp = () => {};
  // abcjs's sound forgets a jump made while playing (the slider, a looped part coming
  // round): paused after one, it would play on from somewhere else than the notes being
  // lit. So at each pause, both go back to where the lit notes are.
  const pause = controller.pause;
  controller.pause = () => {
    pause();
    if (controller.timer) controller.seek(controller.timer.currentMillisecond() / 1000, "seconds");
  };
  if (part) {
    // The player's own loop brings playback round again after the last part.
    cursor.loop = repeatLoop(controller, part, settings, onSpeed);
    cursor.part = part;
    if (!controller.isLooping) controller.toggleLoop();
    // The player's loop starts the tune again from its very start, the count-in too: it's
    // for the first time through, so the second starts on the first note.
    const finished = controller.finished;
    controller.finished = () => {
      cursor.loop.cameRound();  // (before abcjs starts again, which plays the first note at once)
      // The next time round already started ahead (keepToTheSound): the lit notes go round.
      const at = controller.isLooping ? controller.midiBuffer.takeQueued?.() : null;
      if (at != null) {
        controller.timer.reset();
        controller.timer.start(0);
        controller.timer.setProgress(at, "seconds");
        return "continue";
      }
      const result = finished();
      const first = audioParams.drumIntro && controller.timer?.noteTimings.find((e) => e.type === "event" && e.startChar != null);
      if (result === "continue" && first) controller.seek(first.milliseconds / 1000, "seconds");
      return result;
    };
  }
  // Fetch and decode this tune's notes now, so pressing play doesn't wait. The
  // audio stays paused until play is clicked; abcjs shares the decoded notes.
  // Not until something has been played on this device: the music is often read, not
  // played, so a first visit downloads no piano notes until Play is pressed (the first
  // press waits a moment for them). Kept so by a test.
  if (isInstalled() || state.played) {
    new ABCJS.synth.CreateSynth().init({ visualObj, options: audioParams }).catch(() => {});
  }
  return { parts };
}

// ---- Chord chart -------------------------------------------------------------------
// Chord symbols in the ABC ("G"d2 cd) are shown as a chart for accompanists: one
// cell per bar, four bars to a row, each part of the tune starting a new row. It's made from the drawn tune, so it
// follows the key drop-down. Within a bar, each chord takes up as much room as it
// lasts (| G  D | is G on beat 1 and D on beat 3). A bar that doesn't start with a
// chord of its own begins with the one still sounding, shown faintly; a pick-up
// bar without a chord is left out.

const REPEAT_START = new Set(["bar_left_repeat", "bar_dbl_repeat"]);  // drawn as |: and :| by style.css
const REPEAT_END = new Set(["bar_right_repeat", "bar_dbl_repeat"]);
const PART_END = new Set([...REPEAT_END, "bar_thin_thin", "bar_thin_thick"]);  // :| || |]

// How the chords are played. abcjs already voices them below most melodies (about
// A2-D4), but three piano notes at once drown the tune, so with the tune they're
// played more quietly than abcjs's default (chords 48, bass 64, out of 127; the
// melody plays at 85-105). On their own ("Chords only") they keep the default. abcjs's default for 6/8 is "boom · chick boom · chick" (bass, gap,
// chord), which sounds like a waltz in two. Guitars and bodhráns drive a jig with
// every quaver, "Down up down, Down up down": here each beat starts with the bass
// and the full chord (b), the middle quaver is a single light chord note (I), and
// the last quaver the full chord again (c). A tune's own %%MIDI lines win. With the
// chords not played ("tune"), nothing is added: abcjs still lays out a strum then, its
// single chord notes (I) with no note to play (a warning in the console for each).
const CHORD_VOLUME = 32;
const BASS_VOLUME = 50;
const STRUMS = { "6/8": "bIcbIc", "9/8": "bIcbIcbIc", "12/8": "bIcbIcbIcbIc" };

function accompaniment(abc, play) {
  if (play === "tune") return abc;
  const withTune = play === "both";
  const lines = [];
  const has = (name) => new RegExp(`^%%MIDI\\s+${name}`, "m").test(abc);
  if (withTune && !has("chordvol")) lines.push(`%%MIDI chordvol ${CHORD_VOLUME}`);
  if (withTune && !has("bassvol")) lines.push(`%%MIDI bassvol ${BASS_VOLUME}`);
  const strum = STRUMS[abc.match(/^M:\s*(\S+)/m)?.[1]];
  if (strum && !has("gchord")) lines.push(`%%MIDI gchord ${strum}`);
  // Nothing to add: leave it as it is (an empty line before K: would end the tune).
  return lines.length ? abc.replace(/^K:/m, `${lines.join("\n")}\nK:`) : abc;
}

// For screen readers, the chord chart in words, bar by bar (a grid of names alone, "G Em
// Am G D…", says nothing of bars, repeats or chords held over): "Bar 1: repeat from here,
// G. Bar 2: Em, then D. Bar 3: ending 1, D still; repeat."
function chartWords(grid) {
  let n = 0;
  const bars = [...grid.querySelectorAll(".bar:not(.spacer)")].map((cell) => {
    const chords = [...cell.querySelectorAll(".beats > span")].filter((c) => c.textContent)
      .map((c) => (c.classList.contains("held") ? tr(`${c.textContent} still`, `${c.textContent} o hyd`) : c.textContent));
    n += 1;
    return [tr(`Bar ${n}:`, `Bar ${n}:`),
      cell.classList.contains("repeat-start") ? tr("repeat from here,", "ailadrodd o fan hyn,") : null,
      cell.ending ? tr(`ending ${cell.ending},`, `diweddglo ${cell.ending},`) : null,
      chords.join(tr(", then ", ", yna ")) + (cell.classList.contains("repeat-end") ? tr("; repeat.", "; ailadrodd.") : ".")]
      .filter(Boolean).join(" ");
  });
  // A list item for each line of the chart (a phrase), so a screen reader can move by phrase.
  const lines = [];
  let at = 0;
  for (const row of grid.querySelectorAll(".chart-row")) {
    const count = row.querySelectorAll(".bar:not(.spacer)").length;
    lines.push(el("li", {}, bars.slice(at, at + count).join(" ")));
    at += count;
  }
  return el("ul", { class: "visually-hidden" }, lines);
}

// A chord's name, its sharp or flat in a span of its own, drawn close to the letter (the
// system fonts' ♯ and ♭ come from a symbol font, with room either side): "F♯m", not "F ♯ m".
const chordName = (name) => (name ?? "").split(/(?<=[A-G])([#♯b♭])/).map((part, i) =>
  i % 2 ? el("span", { class: /[b♭]/.test(part) ? "acc flat" : "acc" }, part.replace("#", "♯").replace("b", "♭")) : part);

function chordChart(visualObj) {
  const { num, den } = visualObj.getMeterFraction();
  // Every bar of the tune, in order, with its chords and where each starts.
  const bars = [];
  let bar = { chords: [], length: 0 };
  let tuplet = 1;  // a triplet's notes last 2/3 of their written length
  for (const line of visualObj.lines) {
    for (const item of line.staff?.[0]?.voices?.[0] ?? []) {
      if (item.el_type === "note") {
        if (item.startTriplet) tuplet = item.tripletMultiplier ?? 1;
        for (const chord of item.chord ?? []) {
          // A second chord on the same note (rare) just joins the first.
          if (chord.position && chord.position !== "default") continue;
          const last = bar.chords.at(-1);
          if (last && last.at === bar.length) last.name += ` ${chord.name}`;
          else bar.chords.push({ name: chord.name, at: bar.length });
        }
        bar.length += (item.duration ?? 0) * tuplet;
        if (item.endTriplet) tuplet = 1;
      } else if (item.el_type === "bar") {
        if (bar.length) { bar.end = item.type; bars.push(bar); bar = { chords: [], length: 0 }; }
        bar.start = item.type;
        if (item.startEnding) bar.ending = item.startEnding;
      }
    }
  }
  if (bar.length) bars.push(bar);

  // One cell per bar, grouped into the tune's parts (a part starts at a repeat sign
  // or after a double bar line; a second-time ending stays with its part).
  const parts = [[]];
  let held = null, carry = null, partEnded = false;
  for (const b of bars) {
    if (carry) { if (!REPEAT_START.has(b.start)) b.start = carry.start; b.ending ??= carry.ending; carry = null; }
    if ((REPEAT_START.has(b.start) || partEnded) && !b.ending && parts.at(-1).length) parts.push([]);
    partEnded = PART_END.has(b.end);
    // A pick-up (a short bar leading into the next, without a chord) is left out;
    // its repeat sign or ending goes on the next bar. A short bar that closes a part
    // (the tune's last half-bar, say) stays.
    if (!b.chords.length && (held === null || (b.length < num / den - 1e-6 && !PART_END.has(b.end)))) {
      carry = b;
      continue;
    }
    const classes = ["bar",
      REPEAT_START.has(b.start) ? "repeat-start" : null, REPEAT_END.has(b.end) ? "repeat-end" : null];
    // Each chord gets the share of the bar it lasts for, in percent (fr values that add
    // up to less than 1 would leave part of the bar empty).
    const shares = b.chords.map((c, i) => ({ name: c.name, from: c.at, to: b.chords[i + 1]?.at ?? b.length }));
    if (!shares.length || shares[0].from > 1e-6) shares.unshift({ name: held, from: 0, to: shares[0]?.from ?? b.length, held: true });
    parts.at(-1).push(Object.assign(el("span", { class: classes.filter(Boolean).join(" ") },
      b.ending ? el("sup", {}, `${b.ending}.`) : null,
      el("span", { class: "beats", style: `grid-template-columns: ${shares.map((c) => `${(100 * (c.to - c.from)) / b.length}fr`).join(" ")}` },
        shares.map((c) => el("span", { class: c.held ? "held" : null }, chordName(c.name))))),
      { ending: b.ending, chords: shares.map((c) => `${c.name}:${(c.to - c.from) / b.length}`).join(" ") }));
    held = b.chords.at(-1)?.name ?? held;
  }

  // Rows of 4 bars (the usual phrase length), or 3 or 5 for a part that divides into
  // those but not 4; each part starts a new row. A second-time ending goes on a row
  // of its own, under the first-time ending, as in a printed chord chart.
  // Each row starts with the number of its first bar, small, outside the chart, as printed
  // music numbers its lines: a place to find ("from bar 9") in rows that look alike.
  // The pick-up isn't a bar; a second-time ending's bars are counted after the first's.
  const rows = [];
  let counted = 0;
  const row = (cells, extra = {}) => {
    const number = extra.numbered === false ? null : el("span", { class: "bar-no", "aria-hidden": "true" }, String(counted + 1));
    counted += cells.length;
    return el("div", { class: `chart-row${extra.indent ? " indented" : ""}` }, number, cells);
  };
  for (let cells of parts.filter((p) => p.length)) {
    let second = cells.findIndex((c) => c.ending && c.ending !== "1");
    // First- and second-time endings with the same chords (the melody differs, the
    // chords don't): one plain repeat is all a player needs.
    const first = cells.findIndex((c) => c.ending === "1");
    if (first >= 0 && second > first) {
      const one = cells.slice(first, second), two = cells.slice(second);
      if (one.length === two.length && one.every((c, i) => c.chords === two[i].chords)) {
        one[0].querySelector("sup")?.remove();
        one[0].ending = undefined;
        cells = cells.slice(0, second);
        second = -1;
      }
    }
    const main = second < 0 ? cells : cells.slice(0, second);
    const n = main.length % 4 === 0 ? 4 : main.length % 3 === 0 ? 3 : main.length % 5 === 0 ? 5 : 4;
    for (let i = 0; i < main.length; i += n) rows.push(row(main.slice(i, i + n)));
    if (second >= 0) {
      const first = cells.findIndex((c) => c.ending === "1");
      const indent = first >= 0 ? first % n : 0;
      rows.push(row(cells.slice(second), { indent, numbered: false }));
      rows.at(-1).prepend(...Array.from({ length: indent }, () => el("span", { class: "bar spacer", "aria-hidden": "true" })));
    }
  }
  // As many columns as the longest row, so bars line up down the chart.
  const columns = Math.max(1, ...rows.map((row) => row.querySelectorAll(":scope > .bar").length));
  return el("div", { class: "chart", style: `--columns: ${columns}` }, rows);
}

// Where a tune's chords come from (its %%chords line), in Welsh.
const CY_CHORD_SOURCES = { "From the Alawon Cymru score": "O sgôr Alawon Cymru",
  "From the setting on The Session": "O'r gosodiad ar The Session", "Supplied by Neil Browning": "Gan Neil Browning",
  "From Alawon Cymru's version of this tune": "O fersiwn Alawon Cymru o'r alaw hon" };  // build_site.py: CARRIED_CHORDS

function chordCard(tune) {
  if (tune.chords == null) return null;
  return el("section", { class: "card chords" },
    el("h2", {}, tr("Example chords", "Cordiau enghreifftiol")),
    el("p", { class: "print-key" }),
    el("div", { class: "chart-box" }),
    el("p", { class: "caption" },
      tune.chords ? `${tr(tune.chords, CY_CHORD_SOURCES[tune.chords] ?? tune.chords)}. ` : "",
      tr("One way of accompanying it: use your ear, and your own.", "Un ffordd o gyfeilio iddi: defnyddiwch eich clust, a'ch syniadau eich hun."),
      " ", el("span", { class: "held-key" }, tr("Chords in grey carry on from the bar before.", "Mae cordiau mewn llwyd yn parhau o'r bar blaenorol."))));
}

// A tune's chords (the paper is the player and the music): what the player plays (under How
// it plays, by the key and tempo), and whether they're shown on the sheet music (under the
// example chords).
function chordSettings(tune, settings, redraw) {
  if (tune.chords == null) return null;
  // What's heard: a menu, as the key's beside it, so it fits the Key and Tempo row.
  const playback = el("select", { id: "chord-playback", "aria-label": tr("Chords heard", "Y cordiau a glywch"),
    onchange: (e) => { settings.chords.play = e.target.value; saveTune(tune, "play", e.target.value); redraw(); } },
    [["tune", tr("Tune only", "Yr alaw yn unig")], ["both", tr("Tune and chords", "Alaw a chordiau")],
      ["chords", tr("Chords only", "Cordiau yn unig")]].map(([value, label]) =>
      el("option", { value, selected: settings.chords.play === value }, label)));
  const onScore = el("label", { class: "switch chords-on-score" },
    el("input", { type: "checkbox", checked: state.practice.chordsOnScore,
      onchange: (e) => { state.practice.chordsOnScore = e.target.checked; savePractice(); redraw(); } }),
    tr("Show chords on sheet music", "Dangos cordiau ar y sgôr"));
  return { playback, onScore };
}

// Printing: the sheet music, in the key chosen on the page. A tune with chords
// can also be printed with them above the stave, or as just its chord chart;
// body[data-print] tells the print styles (style.css) which, until it's printed.
function printAs(mode) {
  // The score is drawn again for printing (beforeprint), with the chords or without.
  document.body.dataset.print = mode;
  window.addEventListener("afterprint", () => { delete document.body.dataset.print; }, { once: true });
  window.print();
}

// A file for the reader to keep: made in the page, nothing is fetched.
function download(name, type, data) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Print (the sheet music; with chords or just the chart, for a tune that has them) or
// save the tune as an ABC or MIDI file, in the key (and for MIDI the tempo and Play
// choice) set on the page.
function printButton(tune, paper, settings) {
  const transposed = (abc) => transposeAbc(tune, abc, settings.transpose);
  const fileName = (ext) => {
    const key = settings.transpose && tune.key ? `-in-${keyNote(tune.key.pitch + settings.transpose, tune.key.modeName).replace("#", "sharp")}` : "";
    return `${tune.group}${tune.shown > 1 ? `-version-${tune.shown}` : ""}${key}.${ext}`;
  };
  // Named as its tab is, "(version 3)", not by its folder's number.
  const titled = (abc) => abc.replace(/^T:(.*?)(?: \(version \d+\))?$/m, (_, title) => `T:${title}${tune.shown > 1 ? ` (version ${tune.shown})` : ""}`);
  const saveAbc = () => download(fileName("abc"), "text/vnd.abc", transposed(titled(tune.abc)));
  const saveMidi = () => {
    const abc = transposed(setTempo(stripFields(tune.abc, "SZBNAHD"), tune.beat, settings.bpm, "", tune.bpm));
    const [bytes] = ABCJS.synth.getMidiFile(accompaniment(abc, settings.chords.play), {
      midiOutputType: "binary", ...AUDIO_PARAMS,
      chordsOff: tune.chords == null || settings.chords.play === "tune", voicesOff: tune.chords != null && settings.chords.play === "chords" });
    download(fileName("mid"), "audio/midi", bytes);
  };
  const items = [["music", tr("Print the sheet music", "Argraffu'r sgôr")]];
  if (tune.chords != null) {
    items.push(["with-chords", tr("Print with chords", "Argraffu gyda chordiau")], ["chart", tr("Print the chord chart", "Argraffu'r siart cordiau")]);
  }
  return dropMenu(`print-menu-${tune.slug}`, [tr("Print / save", "Argraffu / cadw")], [
    ...items.map(([mode, label]) => el("button", { type: "button", onclick: () => printAs(mode) }, label)),
    el("button", { type: "button", class: "menu-sep", onclick: saveAbc }, tr("Save as ABC", "Cadw fel ABC")),
    el("button", { type: "button", onclick: saveMidi }, tr("Save as MIDI", "Cadw fel MIDI"))]);
}

// A button that opens a plain list of buttons under it (not an ARIA menu: Tab moves through
// it like any buttons). Pressing one, Esc, or a click or Tab elsewhere, closes it.
function dropMenu(id, label, buttons, toggleClass = null) {
  const show = (open) => {
    menu.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    // It opens leftwards, under the end of its button; with no room there (the button at
    // the start of a row), rightwards instead, never over the sidebar.
    menu.classList.remove("opens-right");
    if (open && menu.getBoundingClientRect().left < (wrap.closest("main") ?? document.body).getBoundingClientRect().left) {
      menu.classList.add("opens-right");
    }
  };
  const menu = el("div", { class: "print-menu", id, hidden: true, onclick: (e) => { if (e.target.closest("button")) show(false); } },
    buttons);
  // The button pressed goes with the menu, so the focus goes back to the menu's own button
  // first (before the button's own work: a box it opens, the QR code, gives the focus back
  // there when closed, not to the page).
  menu.addEventListener("click", (e) => { if (e.target.closest("button") && menu.contains(document.activeElement)) toggle.focus(); }, true);
  const toggle = el("button", { type: "button", class: toggleClass, "aria-expanded": "false", "aria-controls": id, onclick: () => show(menu.hidden) },
    ...label, el("span", { class: "chevron", "aria-hidden": "true" }));
  // Clicking anywhere else closes it (and once the page has gone, stop listening).
  const close = (e) => {
    if (!wrap.isConnected) document.removeEventListener("pointerdown", close);
    else if (!wrap.contains(e.target)) show(false);
  };
  document.addEventListener("pointerdown", close);
  const wrap = el("div", { class: "print-wrap",
    onkeydown: (e) => { if (e.key === "Escape" && !menu.hidden) { e.stopPropagation(); show(false); toggle.focus(); } },
    onfocusout: (e) => { if (!wrap.contains(e.relatedTarget)) show(false); } }, toggle, menu);
  return wrap;
}

// The score's own word for the tune's type (R:), when it says no more than the type under
// the tune's name ("jig" under "Jig"): the Details box leaves it out. "Set Dance" stays.
const sameType = (tune, value) => [tune.type, EN_TYPE[tune.type]].some((name) => name?.toLowerCase() === value.trim().toLowerCase());

// The Details box's labels (from build_site.py's HEADER_LABELS), in Welsh.
const CY_DETAILS = { "Tune type": "Math o alaw", Key: "Cywair", "Time signature": "Amseriad",
  "Composer / arranger": "Cyfansoddwr / trefnydd", Area: "Ardal", Origin: "Tarddiad", Book: "Llyfr",
  Discography: "Disgograffi", History: "Hanes", Source: "Ffynhonnell" };

function detailValue(label, value) {
  if (label === "Key") return keyLabel(value);
  if (label === "Tune type") return value.charAt(0).toUpperCase() + value.slice(1);  // "jig" -> "Jig", as on Browse
  if (label === "Area" && state.lang === "cy") return value.replace("Gower Peninsula", "Penrhyn Gŵyr");
  // A source that's a web address is a link, and any words after it (who added the tune
  // there) stay text; other sources (a recording, a book) are just text.
  // The link is named for the site it's on ("Alawon Cymru (alawoncymru.com)"), not the
  // whole address, which wraps mid-word in the narrow Details box.
  const url = label === "Source" && value.match(/^(https?:\/\/\S+)(.*)$/);
  if (url) {
    let host = url[1];
    try { host = new URL(url[1]).hostname.replace(/^www\./, ""); } catch {}
    const name = SOURCE_SITES[host]?.();
    return [el("a", { href: url[1], target: "_blank", rel: "noopener" }, name ? `${name} (${host})` : host), url[2]];
  }
  return value;
}

// The Alawon Cymru (CLERA) page a tune came from, or null.
const alawonPage = (tune) =>
  tune.details.find(([label, value]) => label === "Source" && /^https?:\/\/(www\.)?alawoncymru\.com\//.test(value))?.[1].split(/\s/)[0] ?? null;

// Where the tunes come from, by the address of the page: its name, for the link.
const SOURCE_SITES = { "alawoncymru.com": () => tr("Alawon Cymru, CLERA's collection", "Alawon Cymru, casgliad CLERA"), "trillian.mit.edu": () => tr("John Chambers' ABC archive", "archif ABC John Chambers"),
  "thesession.org": () => "The Session", "youtu.be": () => "YouTube" };

// How someone plays each tune, kept on this device (a whistle player who always plays
// Glandyfi in A, slowed to 90): { tune folder: what's changed from the tune as written }.
// The tempos a tune can be played at, everywhere: the slider, "from" and "to", a link's ?tempo=.
const MIN_BPM = 30, MAX_BPM = 240;
// key: semitones from the written key; bpm; play (chords: "tune", "both" or "chords");
// swing; words (a song's, shown or not). Kept for that tune only. The tablature, count-in,
// click and chords on the music aren't here: they're how the reader practises, for every
// tune (state.practice). Repeat and speed up aren't kept at all: they're chosen afresh each time.
const KEPT = {
  key: (v) => Number.isInteger(v) && v >= -5 && v <= 6,
  bpm: (v) => Number.isInteger(v) && v >= MIN_BPM && v <= MAX_BPM,
  play: (v) => ["tune", "both", "chords"].includes(v),
  swing: (v) => typeof v === "boolean",
  words: (v) => typeof v === "boolean",
};
function savedTunes() {
  try {
    const read = (name) => { const v = JSON.parse(localStorage.getItem(name)); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; };
    // Keys kept before the rest were ("keys": { tune folder: semitones }).
    const all = read("tunes");
    for (const [slug, key] of Object.entries(read("keys"))) if (!all[slug]?.key) all[slug] = { ...all[slug], key };
    // A tune renamed since: under its new name (saved so next time it changes).
    const out = {};
    for (const [slug, kept] of Object.entries(all)) if (!state.moved.has(slug)) out[slug] = kept;
    for (const [slug, kept] of Object.entries(all)) if (state.moved.has(slug)) out[movedTo(slug)] ??= kept;
    // Anything that isn't one tune's settings (edited by hand, say) is left out, not let lose the rest.
    for (const [slug, kept] of Object.entries(out)) {
      if (!kept || typeof kept !== "object" || Array.isArray(kept)) { delete out[slug]; continue; }
      for (const [name, value] of Object.entries(kept)) if (!KEPT[name]?.(value)) delete kept[name];
    }
    return out;
  } catch { return {}; }
}
// Kept for a tune: one setting, as chosen; as the tune is written (its default), forgotten.
function saveTune(tune, name, value) {
  try {
    const tunes = savedTunes();
    const kept = tunes[tune.slug] ?? {};
    if (value === tuneDefaults(tune)[name]) delete kept[name]; else kept[name] = value;
    if (Object.keys(kept).length) tunes[tune.slug] = kept; else delete tunes[tune.slug];
    localStorage.setItem("tunes", JSON.stringify(tunes));
    localStorage.removeItem("keys");  // in "tunes" now
  } catch {}
}
// A tune as written: its key and tempo, nothing repeating, no click, the tune alone.
const tuneDefaults = (tune) => ({ key: 0, bpm: tune.bpm, speedTo: tune.bpm, loop: -2, play: "tune",
  speedUp: false, swing: canSwing(tune) && tune.type === "Pibddawns", words: true });  // hornpipes are played swung
// The settings a tune's page opens with: as written, then as kept for it.
function keptSettings(tune, kept = savedTunes()[tune.slug]) {
  const s = { ...tuneDefaults(tune), ...kept };
  return { transpose: s.key, bpm: s.bpm, loop: s.loop, speedUp: s.speedUp, speedTo: s.speedTo, swing: s.swing, words: s.words,
    chords: { play: s.play } };
}

// The practice tools as the reader left them (under the music, on a phone as on a wider screen).
const practiceToolsOpen = () => state.practice.open ?? false;
function renderTune(main, group, tune) {
  // As its page is written (build_site.py): "Glandyfi · Welsh polka", for search results.
  document.title = `${group.title} · ${tr(`Welsh ${EN_TYPE[tune.type] ?? "tune"}`, `${CY_TYPE[tune.type] ?? "alaw"} o Gymru`)} · Y Sesiwn`;
  rememberTune(group, tune);
  if (!state.settings.has(tune.slug)) state.settings.set(tune.slug, keptSettings(tune));
  const settings = state.settings.get(tune.slug);
  const kept = savedTunes()[tune.slug] ?? {};  // what was kept for it last time, to say so
  // A shared link's key (?key=A)…
  const shift = keyShift(tune, new URLSearchParams(location.search).get("key"));
  if (shift !== null) settings.transpose = shift;
  const tempo = Math.round(Number(new URLSearchParams(location.search).get("tempo")));  // …and its tempo (?tempo=80)
  if (tempo >= MIN_BPM && tempo <= MAX_BPM) settings.bpm = tempo;
  showLinkTab(new URLSearchParams(location.search).get("tab"));  // …and its holes or tabs (?tab=whistle-D)
  // …and the address follows the page's key, so it can be copied as it is.
  const showInAddress = () => history.replaceState(null, "", here(tuneLink(group, tune, settings, state.practice.tab)));
  showInAddress();  // a key chosen earlier (this visit) shows in the address too

  const paper = el("div");
  const audio = el("div", { class: "audio" });
  const chords = chordCard(tune);
  // The ABC notation, in the page's key (as Save as ABC has it): written out when it's opened.
  const abcText = el("pre", { tabindex: 0 });
  const showAbc = () => {
    if (abcText.parentElement?.open) abcText.textContent = stripFields(transposeAbc(tune, tune.abc, settings.transpose), "Z");
  };
  const speedNote = el("span", { class: "caption speed-note", "aria-live": "polite" });
  // While it plays, the page follows the music and the note above scrolls away: the pinned
  // player says it too, in place of its clock ("85 / 112 bpm", then "Da iawn! 112 bpm" by a
  // strip of carthen). Seen, not heard: the note above already says it to a screen reader.
  const barPace = el("span", { class: "bar-pace", "aria-hidden": "true" });
  const showPace = (bpm, arrived) => {
    const goal = settings.speedTo;
    const on = settings.speedUp && settings.loop >= -1 && goal > settings.bpm;
    barPace.classList.toggle("arrived", !!arrived);
    barPace.replaceChildren(...(!on ? [] : arrived
      ? [el("strong", { lang: "cy" }, "Da iawn!"), " ", bpm, el("span", { class: "unit" }, " bpm")]
      : [bpm, " / ", goal, el("span", { class: "unit" }, " bpm")]));
  };
  // Speeding up: how far there is to go, then a "da iawn" (well done) when the tune or
  // part has been worked up to speed, with a strip of carthen woven in under it.
  const onSpeed = (warp, cap) => {
    speedSaid = "";
    speedNote.classList.remove("fix");
    const bpm = Math.round((settings.bpm * warp) / 100), goal = settings.speedTo;
    const arrived = warp >= cap;
    speedNote.classList.toggle("arrived", arrived);
    speedNote.replaceChildren(arrived
      ? tr(`Reached ${bpm} bpm. `, `Wedi cyrraedd ${bpm} bpm. `)
      : tr(`now ${bpm} of ${goal} bpm`, `nawr ${bpm} o ${goal} bpm`));
    if (arrived) speedNote.append(el("strong", { lang: "cy" }, "Da iawn!"));
    showPace(bpm, arrived);
  };
  // Before it starts: a "to" no faster than the tempo has nothing to speed up to; or else
  // what ticking (or unticking) Speed up has just changed, said beside it (see startSpeedUp).
  // What needs putting right (a "to" put back in range, or one with nothing to speed up to)
  // is in ink, apart from the muted "what just changed".
  let speedSaid = "", speedFix = false;
  const speedHint = () => {
    speedNote.classList.remove("arrived");
    const stuck = settings.speedUp && settings.loop >= -1 && settings.speedTo <= settings.bpm;
    speedNote.classList.toggle("fix", stuck || (speedFix && !!speedSaid));
    speedNote.textContent = stuck
      ? tr(`To speed up, set a slower “from” or a faster “to”.`, `I gyflymu, gosodwch “o” arafach neu “i” cyflymach.`)
      : speedSaid;
  };
  let drawn = { parts: [] };
  let showPracticeOn = null;  // the practice tools' summary: what's on (see practiceTools)
  let showFit = null;  // notes not on the whistle or recorder chosen (see fitNote)
  let showWordsToggle = null;  // the switch to hide a song's words, while there are any (see wordsToggle)
  // Drawing it again (a new tempo or key, a phone turned on its side) makes a new player:
  // if the tune was playing, it carries on from the same point in it. So does one drawn
  // again while it's still getting its sound ready to carry on (two quick tempo changes).
  let starting = null;  // { player, at }: the player carrying on, until it has
  const redraw = () => {
    speedHint();
    const playingAt = state.synth?.isStarted ? state.synth.percent ?? 0
      : starting && starting.player === state.synth ? starting.at
      : state.synth?.isLoading ? 0 : null;  // Play pressed, the piano still coming
    drawn = drawScore(tune, paper, audio, chords?.querySelector(".chart-box"), onSpeed);
    // A new player starts at the tempo: its bar says so (when speeding up), after its clock.
    showPace(settings.bpm, false);
    audio.querySelector(".abcjs-inline-audio")?.append(barPace);
    // A part kept from last time that the tune no longer has (corrected since): not repeating.
    if (settings.loop >= (drawn.parts.length > 1 ? drawn.parts.length : 0)) settings.loop = -2;
    showPracticeOn?.();
    showFit?.();
    showWordsToggle?.();
    showAbc();
    const player = state.synth;
    if (playingAt !== null && player) {
      starting = { player, at: playingAt };
      player.play().then(() => { if (state.synth === player && player.isStarted) player.seek(playingAt); }).catch(() => {})
        .finally(() => { if (starting?.player === player) starting = null; });
    }
  };
  state.redrawScore = () => { if (paper.isConnected) redraw(); };  // for printing (see "beforeprint")

  const controls = el("div", { class: "controls", id: "tune-controls" });
  // On a phone, and in full screen, the tempo and size fold into one line ("100 bpm, size
  // 100% · Change") under the keys, so the music comes first; it opens to change them.
  // Otherwise on a wider screen they're all shown.
  const summary = el("button", { type: "button", class: "controls-summary", "aria-controls": "tune-controls",
    "aria-expanded": String(state.controlsOpen), onclick: () => {
      state.controlsOpen = !state.controlsOpen;
      controls.classList.toggle("open", state.controlsOpen);
      summary.setAttribute("aria-expanded", String(state.controlsOpen));
    } });
  // A key change part-way through (the first K: after the tune's own): "Key: G major → D major".
  const nextKey = keyChange(tune);
  const hornpipe = tune.type === "Pibddawns";  // swung anyway
  const playsWith = () => [
    tune.chords != null && settings.chords.play === "both" ? tr("with chords", "gyda chordiau") : null,
    tune.chords != null && settings.chords.play === "chords" ? tr("chords only", "cordiau yn unig") : null,
    settings.swing && canSwing(tune) && !hornpipe ? tr("swung", "gyda swing") : null,
    hasWords(tune) && !settings.words ? tr("lyrics hidden", "geiriau ynghudd") : null];
  // The key is over it, always shown, so the line starts with the tempo.
  const showSummary = () => summary.replaceChildren(
    el("span", { class: "now" }, [`${settings.bpm} bpm`,
      // …how it plays, when it's more than the tune as written: "with chords", "swung"
      ...playsWith(),
      // …and the size, so it's plain that Size is in there too (it looked like key and tempo only)
      tr(`size ${Math.round(SIZES[state.musicSize] * 100)}%`, `maint ${Math.round(SIZES[state.musicSize] * 100)}%`)]
      .filter(Boolean).join(", ")),  // "112 bpm, swung, size 100%"
    el("span", { class: "change" }, tr("Change", "Newid")));
  controls.classList.toggle("open", state.controlsOpen);
  controls.append(summary);
  // The key, the thing most often changed here: every key at once, one tap each, over all
  // the other settings and never folded away (on a phone, and full screen, too). In the tune's
  // own mode, nearest first: five semitones down to six up, the written key among them.
  let chooseKey = null;
  if (tune.key) {
    const { pitch, root } = tune.key;
    const mode = modeName(tune.key.modeName);
    // Beside "Key: A major", so nothing moves when it appears: a page that opens in the key
    // kept from last time says so (not a key just chosen, or a link's); and a key moved from
    // the written one says which that was.
    const keyLabel = el("span", { class: "key-now", id: "key-label" });
    const usual = el("span", { class: "caption usual-key" });
    // (the address says the key too, once the page has opened: reloaded, it's still the kept one)
    const keptKey = (shift === null || shift === kept.key) && kept.key && kept.key === settings.transpose ? kept.key : null;
    const showUsual = () => {
      const written = `${root} ${mode}`;
      keyLabel.textContent = `${tr("Key", "Cywair")}: ${keyName(pitch + settings.transpose, tune.key.modeName)}`
        + (nextKey ? ` → ${keyName(nextKey.pitch + settings.transpose, nextKey.modeName)}` : "");
      usual.textContent = keptKey !== null && settings.transpose === keptKey
        ? tr(`Your key last time · original ${written}`, `Eich cywair y tro diwethaf · gwreiddiol ${written}`)
        : settings.transpose ? tr(`Original: ${written}`, `Gwreiddiol: ${written}`) : "";
    };
    const strip = el("div", { class: "key-strip", id: "key-select", role: "radiogroup", "aria-labelledby": "key-label" });
    // Going through them with the arrow keys, the music is drawn for the one stopped on,
    // not each one passed (a long tune's drawing is slow).
    let arrowingKey = null;
    chooseKey = (to, byArrows) => {
      to = Math.max(-5, Math.min(6, to));
      const pending = arrowingKey !== null;
      clearTimeout(arrowingKey);
      arrowingKey = null;
      checkRadios(strip, (radio) => +radio.dataset.shift === to);
      // The key arrowed to, chosen again (Enter, a click) before it was drawn: drawn now.
      if (to === settings.transpose) {
        if (pending) { if (byArrows) arrowingKey = setTimeout(() => { arrowingKey = null; redraw(); }, 400); else redraw(); }
        return;
      }
      settings.transpose = to;
      strip.dataset.value = to;
      saveTune(tune, "key", settings.transpose);
      showUsual(); showInAddress();
      if (byArrows) arrowingKey = setTimeout(() => { arrowingKey = null; redraw(); }, 400);
      else redraw();
    };
    // Each says its mode, so a minor tune's don't look like major keys: "Am", as on chord
    // sheets; a mode's name small under the note ("dor"), too long beside it on a phone.
    const modeTag = SHORT_MODES[tune.key.modeName]?.trim();
    for (let shift = -5; shift <= 6; shift++) {  // semitones, nearest direction
      const name = keyName(pitch + shift, tune.key.modeName);
      const note = keyNote(pitch + shift, tune.key.modeName);
      strip.append(el("button", { type: "button", role: "radio", "data-shift": shift, class: shift === 0 ? "written" : null,
        "aria-label": shift === 0 ? `${name} ${tr("(original)", "(gwreiddiol)")}` : name,
        onclick: () => chooseKey(shift) },
        tune.key.modeName === "minor" ? `${note}m` : note,
        modeTag && tune.key.modeName !== "minor" ? el("span", { class: "key-mode" }, modeTag) : null));
    }
    strip.dataset.value = settings.transpose;
    checkRadios(strip, (radio) => +radio.dataset.shift === settings.transpose);
    radioKeys(strip, (radio, byArrows) => chooseKey(+radio.dataset.shift, byArrows));
    showUsual();
    controls.prepend(el("div", { class: "control key-control" },
      el("div", { class: "key-line" }, keyLabel, usual), strip));
  }
  state.keyStep = (step) => chooseKey?.(settings.transpose + step);  // , and . (see the keyboard shortcuts)
  const tempoLabel = el("label", { for: "tempo" });
  // "from" is the tempo itself, typed: the exact tempo, which the slider makes fiddly on a
  // phone. Put back in range, it says so, as "to" does.
  const speedFrom = el("input", { id: "speed-from", type: "number", min: MIN_BPM, max: MAX_BPM, step: 1, inputmode: "numeric",
    class: "speed-from", "aria-label": tr("Speed up from (bpm)", "Cyflymu o (bpm)"),
    onchange: (e) => {
      const from = Math.round(+e.target.value);
      const bpm = Number.isFinite(from) && from >= MIN_BPM ? Math.min(MAX_BPM, from) : settings.bpm;
      speedSaid = bpm === from ? ""
        : from > MAX_BPM ? tr(`${MAX_BPM} bpm is the fastest.`, `${MAX_BPM} bpm yw'r cyflymaf.`)
        : tr(`Between ${MIN_BPM} and ${MAX_BPM} bpm.`, `Rhwng ${MIN_BPM} a ${MAX_BPM} bpm.`);
      speedFix = !!speedSaid;
      undoSpeedUp = null;
      setBpm(bpm);
      e.target.value = settings.bpm;  // (showTempo leaves a "from" being typed in alone)
      saveTune(tune, "bpm", settings.bpm);
      redraw();
    } });
  // As the key: a page that opens at the tempo kept from last time says so (not a link's).
  // Slower and faster, 5 bpm a tap (as [ and ] are): an exact tempo ("practise at 80") without
  // dragging the slider by a pixel on a phone. Kept, and in the address, as the slider's is.
  const tempoStep = (step, text, name) => el("button", { type: "button", class: "tempo-step", "aria-label": name, onclick: () => {
    const bpm = Math.min(MAX_BPM, Math.max(MIN_BPM, settings.bpm + step));
    if (bpm === settings.bpm) return;
    speedSaid = ""; undoSpeedUp = null;
    setBpm(bpm);
    saveTune(tune, "bpm", settings.bpm);
    redraw();
  } }, text);
  const slower = tempoStep(-5, "−", tr("Slower, 5 bpm", "Arafach, 5 bpm"));
  const faster = tempoStep(5, "+", tr("Faster, 5 bpm", "Cyflymach, 5 bpm"));
  const keptBpm = !(tempo >= MIN_BPM && tempo <= MAX_BPM) && kept.bpm != null ? kept.bpm : null;
  const usualTempo = el("span", { class: "caption usual-key" });
  // The score's own tempo mark follows the tempo chosen, so once it's moved the written one
  // is said under the slider (as the key's is), and marked on it.
  const showTempo = () => {
    // Which note is the beat, the score's own tempo mark shows (♩. = 112).
    tempoLabel.textContent = tr(`Tempo: ${settings.bpm} bpm`, `Tempo: ${settings.bpm} bpm`);
    usualTempo.textContent = keptBpm !== null && settings.bpm === keptBpm
      ? tr(`Your tempo last time · original ${tune.bpm}`, `Eich tempo y tro diwethaf · gwreiddiol ${tune.bpm}`)
      : settings.bpm !== tune.bpm ? tr(`Original: ${tune.bpm} bpm`, `Gwreiddiol: ${tune.bpm} bpm`) : "";
    controls.querySelector("#tempo")?.setAttribute("aria-valuetext", `${settings.bpm} bpm`);
    slower.disabled = settings.bpm <= MIN_BPM;
    faster.disabled = settings.bpm >= MAX_BPM;
    // Before Speed up is ticked, "from" says where ticking it would start: the tempo, or,
    // if that's already the goal, 70% of it (see startSpeedUp), never "from 100 to 100".
    const goal = settings.speedTo;
    if (document.activeElement !== speedFrom) {
      speedFrom.value = String(!settings.speedUp && settings.bpm >= goal ? Math.max(MIN_BPM, Math.round(goal * .7)) : settings.bpm);
    }
    showSummary();
  };
  showTempo();
  const practice = el("button", { type: "button", class: "practice-toggle", onclick: () => setPractice(!document.body.classList.contains("practice")) });
  practice.textContent = practiceLabel(document.body.classList.contains("practice"));
  controls.append(...[el("div", { class: "control tempo" }, tempoLabel,
    el("div", { class: "tempo-line" }, slower, el("input", {
      id: "tempo", type: "range", min: MIN_BPM, max: MAX_BPM, value: settings.bpm, list: "tempo-written",
      "aria-valuetext": `${settings.bpm} bpm`,
      oninput: (e) => { settings.bpm = +e.target.value; showTempo(); },
      onchange: () => { speedSaid = ""; undoSpeedUp = null; saveTune(tune, "bpm", settings.bpm); showInAddress(); redraw(); },
    }), faster), el("datalist", { id: "tempo-written" }, el("option", { value: tune.bpm })), usualTempo),
    // How the music is shown, at the end of the row: its size, and full screen.
    el("div", { class: "view-tools" }, musicSize(() => { showSummary(); redraw(); }), practice)]);
  // Taking it with you: sharing, printing, saving, a set.
  const shareStatus = el("p", { class: "caption share-status", "aria-live": "polite" });
  const carries = () => linkCarries(tune, settings, state.practice.tab);
  const share = shareMenu(`share-menu-${tune.slug}`, () => group.title, () => `https://ysesiwn.cymru/${tuneLink(group, tune, settings, state.practice.tab)}`,
    shareStatus, { carries, qrNote: () => { const what = carries();
      return tr(`Scan with a phone's camera to open this tune${what ? `, ${what}` : ""}.`, `Sganiwch gyda chamera ffôn i agor yr alaw hon${what ? `, ${what}` : ""}.`); },
    more: [el("button", { type: "button", onclick: () => showEmbed(group, tune, settings) }, tr("Put it on a website", "Ei rhoi ar wefan"))] });
  const actions = el("div", { class: "tune-actions", role: "group", "aria-label": tr("Take it with you", "Mynd â hi gyda chi") },
    share, printButton(tune, paper, settings), addToSetButton(tune, settings), shareStatus);

  const shownElsewhere = new Set(["Key", "Composer / arranger", "Time signature"]);  // the key menu; the score's credit; under the name
  // Its other names first (with the rest of what's known about it, not between the name and the music)
  const details = el("dl", {},
    group.titles.length > 1 ? [el("dt", {}, tr("Also known as", "Enwau eraill")), el("dd", {}, group.titles.slice(1).join(", "))] : null,
    tune.details.filter(([label, value]) => !shownElsewhere.has(label) && !(label === "Tune type" && sameType(tune, value))).map(([label, value]) =>
      [el("dt", {}, tr(label, CY_DETAILS[label] ?? label)), el("dd", {}, detailValue(label, value))]));
  // What the Welsh credit words mean (trefniant = arranged by, …), for English readers.
  const gloss = tune.gloss.length && state.lang !== "cy"
    ? el("p", { class: "caption" }, tune.gloss.flatMap(([word, meaning], i) =>
        [i ? " · " : "", el("em", {}, word), ` = ${meaning}`]))
    : null;

  // The versions: tabs on a wider screen; on a phone a small "Version 1 of 4" beside the
  // tune's type, that opens to the list over the music, so the music starts high on the first screen.
  const versionNote = versionNotes(group);
  // Once a version has been opened from them, the tabs are known: on a wider screen their
  // "what versions are" line goes, so the music starts higher (it stays in a phone's list).
  const versionLink = (v) => el("a", {
    href: tuneUrl(group.slug, v.version), "data-route": true,
    class: v === tune ? "active" : null, "aria-current": v === tune ? "page" : null,
    onclick: () => { if (v !== tune && !state.practice.versionsSeen) { state.practice.versionsSeen = true; savePractice(); } },
  }, el("span", {}, tr(`Version ${v.shown}`, `Fersiwn ${v.shown}`)),
  versionNote.get(v) ? el("small", {}, versionNote.get(v)) : null);
  const whatVersions = () => el("span", { class: "caption versions-what" },
    tr("The same tune from different books or arrangements", "Yr un alaw o lyfrau neu drefniannau gwahanol"));
  const versions = group.versions.length > 1
    ? [el("nav", { class: "versions", "aria-label": tr("Versions of this tune", "Fersiynau'r alaw hon") },
        group.versions.map(versionLink), state.practice.versionsSeen ? null : whatVersions()),
      // …which says what this one is (its book, its key where they differ), as the tabs do.
      versionsFold(el("summary", {}, el("span", { class: "which" },
          el("span", {}, tr(`Version ${tune.shown} of ${group.versions.length}`, `Fersiwn ${tune.shown} o ${group.versions.length}`)),
          versionNote.get(tune) ? [el("span", { class: "visually-hidden" }, ", "), el("small", {}, versionNote.get(tune))] : null)),
        el("nav", { class: "versions-list", "aria-label": tr("Versions of this tune", "Fersiynau'r alaw hon") },
          whatVersions(), group.versions.map(versionLink)))]
    : [];

  // The practice tools, in two groups: Repeat and speed up (not kept), and Keep time
  // (count-in, click: kept for every tune). The holes or tabs are above the music; how it
  // plays, kept for this tune, is up with its key and tempo; chords on the music are under
  // the example chords.
  const loopSelect = el("select", { id: "loop-select", onchange: (e) => { settings.loop = +e.target.value; speedSaid = ""; undoSpeedUp = null; redraw(); } });
  const toggle = (label, checked, onchange, cls) => el("label", { class: `switch${cls ? ` ${cls}` : ""}` },
    el("input", { type: "checkbox", checked, onchange: (e) => { onchange(e.target.checked); redraw(); } }), label);
  const speedTo = el("input", { id: "speed-to", type: "number", min: MIN_BPM, max: MAX_BPM, step: 1, inputmode: "numeric", value: settings.speedTo,
    "aria-label": tr("Speed up to (bpm)", "Cyflymu i (bpm)"),
    onchange: (e) => {
      const to = Math.round(+e.target.value);
      settings.speedTo = Number.isFinite(to) && to >= MIN_BPM ? Math.min(MAX_BPM, to) : tune.bpm;
      // Put back in range, it says so (a number typed is never changed silently).
      speedSaid = settings.speedTo === to ? ""
        : to > MAX_BPM ? tr(`${MAX_BPM} bpm is the fastest.`, `${MAX_BPM} bpm yw'r cyflymaf.`)
        : tr(`Between ${MIN_BPM} and ${MAX_BPM} bpm: back to the tune's ${tune.bpm}.`, `Rhwng ${MIN_BPM} a ${MAX_BPM} bpm: yn ôl i ${tune.bpm} yr alaw.`);
      speedFix = !!speedSaid;
      e.target.value = settings.speedTo;
      speedHint();
      showTempo();
      if (!state.synth?.isStarted) showPace(settings.bpm, false);  // playing, the next time round says it
    } });
  const speedUp = toggle(el("span", {}, tr("Speed up", "Cyflymu"), el("span", { class: "more" }, tr(" each time round", " bob tro"))), settings.speedUp,
    (on) => { settings.speedUp = on; speedRange.hidden = !on; if (on) startSpeedUp(); else stopSpeedUp(); showTempo(); }, "speed-up");
  // From and to, once it's ticked (until then there's nothing to set): after the tick on a
  // wide screen, on its own line under Repeat and the tick on a phone, so the tick never moves.
  const speedRange = el("span", { class: "speed-range", hidden: !settings.speedUp },
    tr("from ", "o "), speedFrom, tr(" to ", " i "), speedTo, tr(" bpm", " bpm"));
  const setBpm = (bpm) => {  // not kept: speed up isn't either
    settings.bpm = bpm;
    const tempo = controls.querySelector("#tempo");
    if (tempo) tempo.value = settings.bpm;
    showTempo();
    showInAddress();
  };
  // Ticking Speed up works at once: it repeats the whole tune if nothing is repeating yet,
  // and, if the tempo is already the goal, starts from 70% of it ("from 78 to 112"); and
  // says so beside it, as the tempo it changed is up above. Unticked straight after, both go back.
  let undoSpeedUp = null;
  const startSpeedUp = () => {
    const was = { loop: settings.loop, bpm: settings.bpm };
    const repeats = settings.loop < -1;
    if (repeats) { settings.loop = -1; fillLoops(); }
    const goal = settings.speedTo;
    const slower = settings.bpm >= goal;
    if (slower) setBpm(Math.max(MIN_BPM, Math.round(goal * .7)));
    undoSpeedUp = { ...was, loop: repeats ? was.loop : null, bpm: slower ? was.bpm : null, at: settings.bpm };
    speedFix = false;
    speedSaid = slower && repeats ? tr(`Starting at ${settings.bpm} bpm, repeating the whole tune.`, `Yn dechrau ar ${settings.bpm} bpm, gan ailadrodd yr alaw gyfan.`)
      : slower ? tr(`Starting at ${settings.bpm} bpm.`, `Yn dechrau ar ${settings.bpm} bpm.`)
      : repeats ? tr("Repeating the whole tune.", "Yn ailadrodd yr alaw gyfan.") : "";
  };
  const stopSpeedUp = () => {
    const undo = undoSpeedUp;
    undoSpeedUp = null;
    speedSaid = "";
    speedFix = false;
    if (!undo) return;
    if (undo.loop !== null && settings.loop === -1) { settings.loop = undo.loop; fillLoops(); }
    if (undo.bpm !== null && settings.bpm === undo.at) {
      setBpm(undo.bpm);
      speedSaid = tr(`Back to ${settings.bpm} bpm.`, `Yn ôl i ${settings.bpm} bpm.`);
    }
  };
  // With one chosen, just above the music (the menu above names which): a string's
  // tuning, or for a whistle or recorder, any notes not on it.
  const fingerKey = () => {
    const strings = TABS[state.practice.tab];
    if (strings) return [el("p", { class: "fingering-name" }, el("strong", {}, `${tr("Tuning", "Tiwnio")}: ${strings.tuning}`))];
    showFit();
    return [fitNote];
  };
  // A tune that goes beyond the whistle or recorder chosen: how many notes aren't on it
  // (marked ?), and where every note is: the nearest key in the Key menu that has them all
  // (the written key first), or, for a whistle, another whistle in this key.
  const fitNote = el("p", { class: "fit-note", hidden: true });
  showFit = () => {
    const f = FINGERED[state.practice.tab];
    const pitches = f ? pitchesOf(tune) : [];
    const now = settings.transpose;
    // As the music is drawn: in the octave semitones() chooses, not just the key.
    const drawnAt = (shift) => semitones(tune, shift);
    const missing = f ? notOn(pitches, f, drawnAt(now)) : 0;
    fitNote.hidden = !missing;
    if (!missing) return fitNote.replaceChildren();
    // (A tune with no key has no Key menu: no other key to offer.)
    const shift = tune.key ? [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6].find((s) => s !== now && !notOn(pitches, f, drawnAt(s))) : undefined;
    const other = f.recorder ? null : Object.keys(FINGERED).find((value) => !FINGERED[value].recorder && !notOn(pitches, FINGERED[value], drawnAt(now)));
    const toKey = shift !== undefined && el("button", { type: "button", class: "link-button", onclick: () => chooseKey(shift) },
      keyName(tune.key.pitch + shift, tune.key.modeName));
    const toOther = other && el("button", { type: "button", class: "link-button", onclick: () => chooseTab(other) },
      FINGERED[other].label().replace(/^./, (c) => c.toLowerCase()));
    // Short, as it's between the name and Play: the instrument is named on the line above,
    // and "?" in the signs under it.
    const either = toKey && toOther ? [tr(" In ", " Yn "), toKey, tr(", or on a ", ", neu ar "), toOther]
      : toKey ? [tr(" In ", " Yn "), toKey] : toOther ? [tr(" On a ", " Ar "), toOther] : [];
    const thisOne = f.recorder ? tr("this recorder", "y recorder hwn") : tr("this whistle", "y chwisl hon");
    fitNote.replaceChildren(
      missing === 1 ? tr(`1 note isn't on ${thisOne} (?).`, `Dydy 1 nodyn ddim ar ${thisOne} (?).`)
        : tr(`${missing} notes aren't on ${thisOne} (?).`, `Dydy ${missing} nodyn ddim ar ${thisOne} (?).`),
      ...(either.length ? [...either, tr(", every note is there.", ", mae pob nodyn yno.")] : []));
  };
  // From "Plays with … · Change" by Play: the practice tools, opened and in view. Opened
  // for that, they aren't kept open for the next tune (only the reader's own fold is).
  let openedForMenu = false;
  const toTools = () => {
    if (!practiceTools.open) { openedForMenu = true; practiceTools.open = true; }
    practiceTools.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    practiceTools.querySelector("summary").focus({ preventScroll: true });
  };
  const fingeringKey = el("div", { class: "caption fingering-key", hidden: state.practice.tab === "none" });
  const showKey = () => {
    fingeringKey.hidden = state.practice.tab === "none";
    if (!fingeringKey.hidden) fingeringKey.replaceChildren(...fingerKey());
  };
  // Said to a screen reader as it's chosen: the menu stays where it is, the holes appear under it.
  const tabSaid = el("span", { class: "visually-hidden", "aria-live": "polite" });
  // Up to where the music starts, under the pinned top bar (a phone's), to see what changed
  // (the chords ticked on to the music, below it).
  const upTo = (target) => {
    const pinned = [...document.querySelectorAll(".topbar")].filter((x) => getComputedStyle(x).position === "sticky")
      .reduce((bottom, x) => Math.max(bottom, x.getBoundingClientRect().bottom), 0);
    window.scrollTo({ top: window.scrollY + target.getBoundingClientRect().top - pinned - 12,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  // The holes or tabs, just above the music and never folded away: at a session, picked as
  // the tune starts. The music is drawn again under it, so the menu itself doesn't move.
  const tabSelect = el("select", { id: "tab-select", onchange: (e) => chooseTab(e.target.value) },
    // In the pills' order: the music, then the instruments. One list: players call the holes
    // and the frets alike tablature, and each instrument's name says which it is.
    (() => {
      const option = ([value, label]) => el("option", { value, selected: state.practice.tab === value }, label);
      return [option(["none", tr("Just the music", "Y gerddoriaeth yn unig")]),
        ...[...Object.entries(FINGERED), ...Object.entries(TABS)].map(([value, t]) => option([value, t.label()]))];
    })());
  // Choosing the holes or tabs: kept for every tune, drawn, and said.
  const chooseTab = (value) => {
    linkTab = null;  // the reader's own choice now, not the link's: kept
    state.practice.tab = value;
    state.practice.tabKnown = true;  // any of them, the music alone too, answers the invite
    savePractice();
    showInAddress();
    showKey();
    tabSelect.value = value;
    const label = value === "none" ? tr("Just the music", "Y gerddoriaeth yn unig") : (FINGERED[value] ?? TABS[value]).label();
    tabSaid.textContent = value === "none" ? label : FINGERED[value]
      ? tr(`${label}: tablature under each note, and how to read it just above the music`, `${label}: tablatur o dan bob nodyn, a sut i'w ddarllen ychydig uwchben y gerddoriaeth`)
      : tr(`${label}, under each note`, `${label}, o dan bob nodyn`);
    redraw();
  };
  showKey();
  const chordTools = chordSettings(tune, settings, () => { showSummary(); redraw(); });
  const countInToggle = toggle(el("span", {}, tr("Count-in", "Cyfrif i mewn"), el("span", { class: "what" }, tr(" · a bar of clicks first", " · bar o gliciau yn gyntaf"))),
    state.practice.countIn, (on) => { state.practice.countIn = on; savePractice(); });
  const clickToggle = toggle(el("span", {}, tr("Click", "Clic"), el("span", { class: "what" }, tr(" · on every beat", " · ar bob curiad"))),
    state.practice.click, (on) => { state.practice.click = on; savePractice(); });
  const swingToggle = canSwing(tune) ? toggle("Swing",
    settings.swing, (on) => { settings.swing = on; saveTune(tune, "swing", on); showSummary(); }, "swing") : null;
  // Off as the other switches are: the words are shown until it's ticked.
  const wordsToggle = hasWords(tune) ? toggle(tr("Hide lyrics", "Cuddio'r geiriau"),
    !settings.words, (on) => { settings.words = !on; saveTune(tune, "words", !on); showSummary(); }, "hide-words") : null;
  // How it plays, kept for this tune as its key and tempo are, so it's beside them: the
  // chords heard with the tune, and swing; for a tune with either. A song's words beside
  // them, kept the same way (or on their own, for a song with neither).
  const playsGroup = chordTools || swingToggle || wordsToggle ? el("div", { class: "control how-it-plays", role: "group", "aria-labelledby": "how-it-plays" },
    el("span", { class: "label", id: "how-it-plays" }, chordTools || swingToggle ? tr("How it plays", "Sut mae'n chwarae") : tr("Sheet music", "Y sgôr")),
    el("div", { class: "plays-line" }, chordTools?.playback, swingToggle, wordsToggle)) : null;
  if (playsGroup) controls.querySelector(".view-tools").before(playsGroup);
  // The holes take the words' place under the notes (withFingerings): with them, a song with
  // no verses after the music (W:) has no words to hide, so no switch (and no group, if
  // that was all it had).
  showWordsToggle = () => {
    if (!wordsToggle) return;
    wordsToggle.hidden = !!FINGERED[state.practice.tab] && !/^W:/m.test(tune.abc);
    playsGroup.hidden = wordsToggle.hidden && !chordTools && !swingToggle;
  };
  showWordsToggle();
  // Chords on the sheet music, kept for every tune: under the chart, with the chords themselves.
  // The music they go on is further up: ticked with a finger or the mouse, the page goes up to
  // it, as for the holes; from the keyboard it stays where it was.
  if (chordTools) {
    let byKeys = false;
    const tick = chordTools.onScore.querySelector("input");
    tick.addEventListener("keydown", () => { byKeys = true; });
    chordTools.onScore.addEventListener("pointerdown", () => { byKeys = false; });
    tick.addEventListener("change", () => { if (!byKeys) upTo(paper.closest(".score")); });
    chords.append(chordTools.onScore);
  }
  // "Just the music" first among them, as much a choice as the rest.
  const tabLine = el("div", { class: "tab-line control" },
    el("label", { for: "tab-select" }, tr("Tablature", "Tablatur")), tabSelect);
  const toolGroup = (label, ...lines) => el("div", { class: "practice-group", role: "group", "aria-label": label },
    el("span", { class: "label", "aria-hidden": "true" }, label), ...lines);
  // Everything in the tools is kept, on this device: some for every tune, the rest for this one.
  const keptNote = el("p", { class: "caption kept-note" },
    el("span", {}, tr("Kept on this device, for every tune: ", "Wedi'u cadw ar y ddyfais hon, ar gyfer pob alaw: "),
      [tr("count-in", "cyfrif i mewn"), tr("click", "clic")].join(", "), "."),
    el("button", { type: "button", class: "link-button", onclick: () => turnAllOff() }, tr("Turn all off", "Diffodd y cyfan")));
  // Repeat and Speed up first, which a learner comes back to each time (and aren't kept).
  const practiceRow = el("div", { class: "practice-row" },
    toolGroup(tr("Repeat and speed up", "Ailadrodd a chyflymu"),
      el("div", { class: "practice-line repeat-line" },
        el("div", { class: "control" }, el("label", { for: "loop-select" }, tr("Repeat", "Ailadrodd")), loopSelect), speedUp, speedRange,
        speedNote)),
    toolGroup(tr("Keep time", "Cadw amser"), el("div", { class: "practice-line" }, countInToggle, clickToggle)),
    keptNote);
  // What playing will sound like besides the tune, by the player, where Play is pressed: so
  // a click or chords kept for this tune are never a surprise at a session.
  const soundOn = el("p", { class: "caption sound-on", hidden: true });
  const sounds = () => [
    state.practice.countIn ? tr("count-in", "cyfrif i mewn") : null,
    state.practice.click ? tr("click", "clic") : null,
  ].filter(Boolean);
  // Turning what's kept off, from the end of the tools; how the tune plays (key, tempo,
  // chords heard, swing) stays, as chosen for it, and so do the holes or tabs.
  const turnAllOff = () => {
    Object.assign(state.practice, { countIn: false, click: false });
    savePractice();
    // The tools as they now are.
    for (const [t, on] of [[countInToggle, state.practice.countIn], [clickToggle, state.practice.click]]) {
      if (t) t.querySelector("input").checked = on;
    }
    fillLoops();
    showTempo();
    redraw();
    tabSaid.textContent = tr("Practice tools off", "Offer ymarfer wedi'u diffodd");
  };
  const showSounds = () => {
    const on = sounds();
    soundOn.hidden = !on.length;
    if (on.length) {
      soundOn.replaceChildren(tr("Plays with ", "Yn chwarae hefyd: "), el("strong", {}, on.join(", ")), " · ",
        el("button", { type: "button", class: "link-button", "aria-label": tr("Change what plays", "Newid beth sy'n chwarae"), onclick: toTools },
          tr("Change", "Newid")));
    }
  };
  // Folded at first, so the music is the page; then as left. The summary says what's inside,
  // or, once any is on (kept for every tune, or come with a link), which.
  const practiceCaption = el("span", { class: "caption" });
  showPracticeOn = () => {
    const on = sounds();
    keptNote.querySelector(".link-button").hidden = !on.length;
    showSounds();
    // What's inside is for the eye (a screen reader hears the tools themselves); what's on is for everyone.
    practiceCaption.toggleAttribute("aria-hidden", !on.length);
    practiceCaption.textContent = on.length ? `${tr(" · on: ", " · ymlaen: ")}${on.join(", ")}`
      : tr(" · repeat, speed up, count-in, click", " · ailadrodd, cyflymu, cyfrif i mewn, clic");
  };
  const practiceTools = el("details", { class: "practice-tools fold", open: practiceToolsOpen(),
    ontoggle: (e) => {
      if (openedForMenu) { openedForMenu = false; return; }  // opened by a link to the menu, not by the reader
      state.practice.open = e.target.open;
      savePractice();
    } },
    el("summary", {}, el("span", {}, tr("Practice tools", "Offer ymarfer"), practiceCaption)),
    practiceRow);
  showPracticeOn();
  const fillLoops = () => {
    loopSelect.replaceChildren(el("option", { value: -2 }, tr("Off", "Dim")),
      el("option", { value: -1, selected: settings.loop === -1 }, tr("The whole tune", "Yr alaw gyfan")),
      ...(drawn.parts.length > 1 ? drawn.parts : []).map((p, i) =>
        el("option", { value: i, selected: settings.loop === i }, tr(`Part ${p.label}`, `Rhan ${p.label}`))));
  };
  loopSelect.addEventListener("change", fillLoops);

  const report = el("a", { class: "report", href: `${pageUrl("contact")}?about=${tune.slug}`, "data-route": true },
    tr("Report a problem with this tune", "Rhoi gwybod am broblem gyda'r alaw hon"));

  main.replaceChildren(...[
    el("h1", { lang: nameLang(group.slug) }, group.title),
    tuneSub(tune, group, versions[1]),
    versions[0],
    controls,
    tabSaid,
    el("div", { class: "tune-layout" },
      el("div", { class: "tune-main" }, tabLine, el("div", { class: "score" }, fingeringKey, audio, soundOn, soundNote(), paper),
        practiceTools, chords),
      // Taking it with you first, in reach beside the music (on a phone, after the practice tools)
      el("div", { class: "tune-side" }, actions,
        // (none, when all there is to say is shown elsewhere: no empty card)
        details.childElementCount || gloss ? el("section", { class: "card" }, el("h2", {}, tr("Details", "Manylion")), details, gloss || null) : null,
        placeCard(group),
        el("details", { class: "abc", ontoggle: showAbc }, el("summary", {}, tr("ABC notation", "Nodiant ABC")), abcText),
        el("p", { class: "report-line" }, report))),
  ].flat().filter(Boolean));
  redraw();
  fillLoops();
  // A phone turned on its side, or a window made narrower: lay the music out again
  // when its lines would change.
  const resized = new ResizeObserver(() => {
    if (!paper.isConnected) resized.disconnect();
    else if (JSON.stringify(scoreLayout(paper)) !== paper.dataset.layout) redraw();
  });
  resized.observe(paper);
}

// What a tune's link carries besides the tune, in words: "in A major, at 80 bpm", or ""
// when it's as written. Said on Link copied and under the QR code, so the sender knows.
function linkCarries(tune, settings, tab = "none") {
  const key = settings.transpose && tune.key
    ? keyName(tune.key.pitch + settings.transpose, tune.key.modeName) : null;
  const bpm = settings.bpm !== tune.bpm ? settings.bpm : null;
  const tabs = FINGERED[tab] ?? TABS[tab];
  const shown = tabs ? tr(`with tablature (${tabs.label()})`, `gyda thablatur (${tabs.label()})`) : null;
  return (state.lang === "cy"
    ? [key && `yn ${key}`, bpm && `ar ${bpm} bpm`, shown]
    : [key && `in ${key}`, bpm && `at ${bpm} bpm`, shown]).filter(Boolean).join(", ");
}

// ---- QR code: this tune's link, for someone across the table to scan ----------------------
// The QR library (static/qrcode, 56 KB) is only loaded when it's first needed (and tried
// again next time if that failed).

let qrLibrary = null;
function loadQr() {
  qrLibrary ??= new Promise((resolve, reject) => document.head.append(
    el("script", { src: "static/qrcode/qrcode.js", onload: () => resolve(window.qrcode),
      onerror: (e) => { qrLibrary = null; reject(e); } })));
  return qrLibrary;
}

// The QR code as an SVG: one square per dark module, drawn as a single path.
function qrSvg(text) {
  // Less error correction for a long link (a big set), so its squares stay big enough to scan.
  const qr = window.qrcode(0, text.length > 300 ? "L" : "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), margin = 4;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
  return svg("svg", { viewBox: `0 0 ${n + 2 * margin} ${n + 2 * margin}`, class: "qr", role: "img",
    "aria-label": tr(`QR code for ${text}`, `Cod QR ar gyfer ${text}`), "shape-rendering": "crispEdges" },
    svg("rect", { width: "100%", height: "100%", fill: "#fff" }), svg("path", { d, fill: "#000" }));
}

// ---- On another website ------------------------------------------------------------
// Any website can show a tune, with its player, in an <iframe>: embed/<folder>/, which
// build_site.py writes for every tune, with the tune's data in it as a tune's own page has.
// The address carries the version, key, tempo and holes or tabs, as a tune's link does
// (tuneLink), and the language (?lang=cy).

function embedLink(group, tune, settings, tab = state.practice.tab) {
  const link = tuneLink(group, tune, settings, tab).replace(/^alaw\//, "embed/");
  return `${link}${link.includes("?") ? "&" : "?"}lang=${state.lang}`;
}

function startEmbed() {
  state.data = JSON.parse(document.getElementById("tune-data").textContent);
  buildGroups();
  document.documentElement.lang = state.lang;
  // Just the music, unless the address asks for holes or tabs.
  Object.assign(state.practice, { tab: "none", countIn: false, click: false, chordsOnScore: false });
  showLinkTab(new URLSearchParams(location.search).get("tab"));
  const group = state.groupList[0];
  const tune = group.versions.find((v) => v.version === Number(new URLSearchParams(location.search).get("v"))) ?? group.versions[0];
  renderEmbed(document.getElementById("main"), group, tune);
  countView();
}

// The tune's name (to its page on Y Sesiwn, in a new tab), the key and tempo, and the music
// with its player. The reader can change the key and tempo; Y Sesiwn's page opens with them.
function renderEmbed(main, group, tune) {
  const params = new URLSearchParams(location.search);
  const settings = keptSettings(tune, {});
  const shift = keyShift(tune, params.get("key"));
  if (shift !== null) settings.transpose = shift;
  const tempo = Math.round(Number(params.get("tempo")));
  if (tempo >= MIN_BPM && tempo <= MAX_BPM) settings.bpm = tempo;
  state.settings.set(tune.slug, settings);
  document.title = `${group.title} · Y Sesiwn`;
  const paper = el("div");
  const audio = el("div", { class: "audio" });
  const page = () => `https://ysesiwn.cymru/${tuneLink(group, tune, settings, state.practice.tab)}`;
  const toPage = el("a", { href: page(), target: "_blank", rel: "noopener" }, group.title);
  // Drawn again (a new key or tempo, a narrower frame) while it plays: it carries on from the
  // same point, as on the tune's page.
  const redraw = () => {
    const playingAt = state.synth?.isStarted ? state.synth.percent ?? 0 : state.synth?.isLoading ? 0 : null;
    drawScore(tune, paper, audio, null);
    toPage.href = page();
    const player = state.synth;
    if (playingAt !== null && player) {
      player.play().then(() => { if (state.synth === player && player.isStarted) player.seek(playingAt); }).catch(() => {});
    }
  };
  let key = null;
  if (tune.key) {
    const { pitch, modeName } = tune.key;
    const select = el("select", { id: "key-select", onchange: (e) => { settings.transpose = +e.target.value; redraw(); } });
    for (let up = -5; up <= 6; up++) {
      select.append(el("option", { value: up, selected: up === settings.transpose },
        keyName(pitch + up, modeName) + (up === 0 ? tr(" (original)", " (gwreiddiol)") : "")));
    }
    state.keyStep = (step) => {  // , and . (see the keyboard shortcuts)
      const to = Math.max(-5, Math.min(6, settings.transpose + step));
      if (to !== settings.transpose) { select.value = to; select.dispatchEvent(new Event("change")); }
    };
    key = el("div", { class: "control" }, el("label", { for: "key-select" }, tr("Key", "Cywair")), select);
  }
  const tempoLabel = el("label", { for: "tempo" }, `${tr("Tempo", "Tempo")}: ${settings.bpm} bpm`);
  const slider = el("input", { type: "range", id: "tempo", min: MIN_BPM, max: MAX_BPM, step: 1, value: settings.bpm,
    "aria-valuetext": `${settings.bpm} bpm`,
    oninput: (e) => { settings.bpm = +e.target.value; tempoLabel.textContent = `${tr("Tempo", "Tempo")}: ${settings.bpm} bpm`; e.target.setAttribute("aria-valuetext", `${settings.bpm} bpm`); },
    onchange: redraw });
  const strings = TABS[state.practice.tab], holes = FINGERED[state.practice.tab];
  main.replaceChildren(...[
    el("header", { class: "embed-head" },
      el("h1", { lang: nameLang(group.slug) }, toPage),
      el("a", { class: "embed-brand", href: "https://ysesiwn.cymru/", target: "_blank", rel: "noopener" },
        el("img", { src: "static/harp.svg", alt: "", width: 18, height: 18 }), "Y Sesiwn")),
    el("div", { class: "embed-controls" }, key, el("div", { class: "control" }, tempoLabel, slider)),
    strings || holes ? el("p", { class: "caption fingering-key" },
      el("strong", {}, strings ? `${strings.label()} (${strings.tuning})` : holes.label())) : null,
    el("div", { class: "score" }, audio, soundNote(), paper),
    // Its arranger is on the score (C:); where it came from is said here, as on its page.
    alawonPage(tune) ? el("p", { class: "caption embed-source" }, tr("From ", "O "),
      el("a", { href: alawonPage(tune), target: "_blank", rel: "noopener" }, tr("Alawon Cymru, CLERA's collection", "Alawon Cymru, casgliad CLERA"))) : null,
  ].filter(Boolean));
  redraw();
  const resized = new ResizeObserver(() => {
    if (JSON.stringify(scoreLayout(paper)) !== paper.dataset.layout) redraw();
  });
  resized.observe(paper);
}

// "Put it on a website", in a tune's Share menu: the code to paste, for the tune as it is on
// the page (its version, key, tempo, holes or tabs), with a preview of how it will look.
// Its height is the preview's own, so the whole tune shows without scrolling inside it.
function showEmbed(group, tune, settings) {
  const link = embedLink(group, tune, settings);
  const name = `${group.title}: ${tr("sheet music and playback", "y sgôr a chwarae")} (Y Sesiwn)`;
  const quote = (text) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const code = (height) => `<iframe src="https://ysesiwn.cymru/${quote(link)}" title="${quote(name)}" `
    + `width="100%" height="${height}" style="border: 0; max-width: ${EMBED_WIDTH}px;" loading="lazy"></iframe>`;
  const box = el("textarea", { id: "embed-code", class: "embed-code", readonly: true, rows: 4, spellcheck: "false",
    onfocus: (e) => e.target.select() }, code(EMBED_HEIGHT));
  const status = el("p", { class: "caption", "aria-live": "polite" });
  // As wide as the code lets it be (narrower, the music is drawn smaller, and needs less height),
  // and as tall as it is once drawn, measured again a moment later (a long tune's music, the
  // fonts): the page's body, not the document, which is never shorter than the frame it's in.
  const preview = el("iframe", { src: link, title: name, class: "embed-preview",
    style: `width: ${EMBED_WIDTH}px; height: ${EMBED_HEIGHT}px` });
  const measure = () => {
    const height = preview.contentDocument?.body.offsetHeight;
    if (!height) return;
    preview.style.height = `${height}px`;
    box.value = code(height + 8);
  };
  preview.addEventListener("load", () => { measure(); setTimeout(measure, 500); });
  const copy = async () => {
    try { await navigator.clipboard.writeText(box.value); status.replaceChildren(...doneText(tr("Code copied", "Cod wedi'i gopïo"))); }
    catch { box.focus(); box.select(); status.textContent = tr("Press Ctrl+C (⌘C on a Mac) to copy it.", "Pwyswch Ctrl+C (⌘C ar Mac) i'w gopïo."); }
  };
  const what = linkCarries(tune, settings, state.practice.tab);
  const dialog = el("dialog", { class: "embed-dialog", "aria-labelledby": "embed-title" },
    el("h2", { id: "embed-title" }, tr("Put this tune on a website", "Rhoi'r alaw hon ar wefan")),
    el("p", {}, tr(`Copy this code and paste it into your website, in an Embed or HTML block. It shows the music${what ? `, ${what}` : ""}, with its player.`,
      `Copïwch y cod hwn a'i ludo yn eich gwefan, mewn bloc Mewnosod neu HTML. Mae'n dangos y gerddoriaeth${what ? `, ${what}` : ""}, gyda'i chwaraewr.`), " ",
      el("a", { href: pageUrl("embed"), "data-route": true, onclick: () => dialog.close() }, tr("How to, step by step", "Sut, gam wrth gam"))),
    el("label", { for: "embed-code", class: "pills-label" }, tr("The code", "Y cod")),
    box,
    el("p", { class: "embed-buttons" }, el("button", { type: "button", class: "primary", onclick: copy }, tr("Copy the code", "Copïo'r cod")), status),
    el("p", { class: "pills-label", id: "embed-preview-label" }, tr("How it will look", "Sut y bydd yn edrych")),
    // (it scrolls sideways on a small screen: by the arrow keys too, once it has the focus)
    el("div", { class: "embed-preview-box", tabindex: "0", role: "region", "aria-labelledby": "embed-preview-label" }, preview),
    el("form", { method: "dialog" }, el("button", {}, tr("Close", "Cau"))));
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
  countEvent("embed-code", "Embed code shown");
}
const EMBED_WIDTH = 720, EMBED_HEIGHT = 480;  // px: the most it's drawn across, and its height until measured

async function showQr(title, link, caption) {
  const loaded = await loadQr().then(() => true, () => false);
  const dialog = el("dialog", { class: "qr-dialog", "aria-labelledby": "qr-title" },
    el("h2", { id: "qr-title" }, title),
    loaded ? qrSvg(link) : el("p", {}, tr("Couldn't load the QR code. Check your connection and try again.",
      "Methu llwytho'r cod QR. Gwiriwch eich cysylltiad a rhoi cynnig arall arni.")),
    el("p", { class: "caption" }, caption),
    el("p", { class: "caption qr-link" }, link.length > 120 ? `${link.slice(0, 60)}…` : link),
    el("form", { method: "dialog" }, el("button", { class: "primary" }, tr("Close", "Cau"))));
  dialog.addEventListener("close", () => dialog.remove());
  // A click on the backdrop (outside the box) closes it too.
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
}

// Sharing, in one menu, the same on a tune's page and a set's: the device's own share sheet
// (WhatsApp, Messages, email, …) where it has one, the link, anything else to copy
// (a set as a list), and the QR code. What was copied is said on the status line, with
// what the link carries ("Link copied, in A major, at 80 bpm").
// title() and link() are read when used (a set can be renamed); copies: [[label, done,
// ask, text()]], ask being what the prompt says where the clipboard can't be written.
function shareMenu(id, title, link, status, { carries = () => "", copies = [], qrNote, more = [] }) {
  const copy = (done, ask, text) => async () => {
    try { await navigator.clipboard.writeText(text()); status.replaceChildren(...doneText(done())); }
    catch { prompt(ask, text()); }
  };
  const linkDone = () => { const what = carries(); return tr("Link copied", "Dolen wedi'i chopïo") + (what ? `, ${what}` : ""); };
  return dropMenu(id, [tr("Share", "Rhannu")], [
    navigator.share ? el("button", { type: "button", onclick: () => navigator.share({ title: title(), url: link() }).catch(() => {}) },
      tr("Send with an app…", "Anfon gydag ap…")) : null,
    el("button", { type: "button", onclick: copy(linkDone, tr("Copy this link:", "Copïwch y ddolen hon:"), link) }, tr("Copy link", "Copïo'r ddolen")),
    ...copies.map(([label, done, ask, text]) => el("button", { type: "button", onclick: copy(() => done, ask, text) }, label)),
    el("button", { type: "button", onclick: () => showQr(title(), link(), qrNote()) }, tr("QR code", "Cod QR")),
    ...more,
  ].filter(Boolean), "share");
}

// What tells a tune's versions apart, on their tabs: where each is from (the book, or the
// site), then whatever else differs between them (the key, the time signature); and if two
// would still read the same, a name of the version's own ("Merch Megan syml"), and the
// tune's own name on the one that has no other ("Merch Megan"), so it isn't the odd one out.
function versionNotes(group) {
  const versions = group.versions;
  const keyOf = (v) => (v.key ? `${v.key.root} ${modeName(v.key.modeName)}` : "");
  const meterOf = (v) => v.details.find(([label]) => label === "Time signature")?.[1] ?? "";
  const varies = (trait) => new Set(versions.map(trait)).size > 1;
  const traits = [(v) => v.source, ...[keyOf, meterOf].filter(varies)];
  const notes = new Map(versions.map((v) => [v, traits.map((trait) => trait(v)).filter(Boolean)]));
  const alike = (v) => versions.filter((w) => w !== v && notes.get(w).join() === notes.get(v).join());
  for (const [v, others] of versions.map((v) => [v, alike(v)]).filter(([, others]) => others.length)) {
    const own = v.titles.slice(1).find((t) => !others.some((w) => w.titles.includes(t)));
    if (own) notes.get(v).push(`“${own}”`);
    else if (others.every((w) => w.titles.slice(1).some((t) => !v.titles.includes(t)))) notes.get(v).push(`“${group.title}”`);
  }
  return new Map([...notes].map(([v, parts]) => [v, parts.join(" · ")]));
}

// The versions on a phone: a list that opens over the music, and closes as a menu does,
// with Esc or a tap anywhere else.
function versionsFold(summary, list) {
  const fold = el("details", { class: "versions-fold" }, summary, list);
  const close = (e) => {
    if (!fold.isConnected) return document.removeEventListener("click", close);
    if (fold.open && !fold.contains(e.target)) fold.open = false;
  };
  document.addEventListener("click", close);
  fold.addEventListener("focusout", (e) => { if (fold.open && !fold.contains(e.relatedTarget)) fold.open = false; });
  fold.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && fold.open) { e.stopPropagation(); fold.open = false; summary.focus(); }
  });
  return fold;
}

// Under the tune's name: its type in its colourway, linked to the rest of that type, and
// its time signature ("Walts (waltz) · 3/4").
function tuneKind(tune) {
  const type = state.data.types.find((t) => t.name === tune.type);
  if (!type) return null;
  const meter = tune.details.find(([label]) => label === "Time signature")?.[1];
  return el("p", { class: "tune-kind", style: `--c: ${type.colour}` },
    el("a", { href: `math/${typeSlug(type.name)}/`, "data-route": true }, el("span", { class: "swatch" }),
      type.name === "Other" ? typeName(type.name) : el("span", { lang: "cy" }, type.name),
      state.lang !== "cy" && GLOSSED.has(type.name) ? el("span", { class: "gloss" }, ` (${EN_TYPE[type.name]})`) : null),
    meter ? el("span", { class: "meter" }, ` · ${meter}`) : null);
}

// The line under the name: its type (and on a phone, which version), and how to say it;
// on one line where they fit, so the music still starts on a phone's first screen.
function tuneSub(tune, group, versionsFold) {
  const parts = [tuneKind(tune), versionsFold, sayIt(group)].filter(Boolean);
  return parts.length ? el("div", { class: "tune-sub" }, parts) : null;
}

// Called Full screen on the page (what it does), so it isn't mixed up with the Practice tools.
const practiceLabel = (on) => (on ? tr("Exit full screen", "Gadael y sgrin lawn") : tr("Full screen", "Sgrin lawn"));

// How to say a Welsh tune name (pronunciation.json), for English readers.
function sayIt(group) {
  const say = state.data.say[group.slug];
  if (!say || state.lang === "cy") return null;
  return el("p", { class: "say" }, "Say it: ", el("span", { class: "say-words" }, say), " ",
    el("details", { class: "say-key" }, el("summary", {}, "How to read this"),
      el("p", {}, "Capitals: the stressed syllable. kh: ch in loch. dh: th in this. hl: Welsh ll (tongue as for l, ",
        "and breathe out). ai: as in eye. ay: as in day. ow: as in cow. oo: as in food. uh: the a in about. ",
        "r is rolled. A rough guide for English speakers.")));
}

// Full screen: the music and nothing else (the name, and Exit), full screen if possible. For
// reading at a session: no keys, no Play, no practice tools (style.css hides them), and
// anything playing stops, as there's no Play left to stop it with.
// The name's room beside Size and Exit (style.css's --stand-tools): measured, as they're
// wider in Welsh, and the size between − and + shows only where there's room for it.
const standTools = new ResizeObserver(([entry]) =>
  document.querySelector("main")?.style.setProperty("--stand-tools", `${Math.ceil(entry.borderBoxSize[0].inlineSize)}px`));
// The music drawn again for full screen or back: for the width (and bigger, on a wide
// screen), and to fit the screen (standFit). A set's tunes not drawn yet are, as they come.
function redrawForStand() {
  state.redrawScore?.();
  document.querySelectorAll(".set-paper").forEach((paper) => { if (paper.drawn) { paper.drawn = false; paper.draw(); } });
}
function setPractice(on) {
  if (document.body.classList.contains("practice") === on) return;
  document.body.classList.toggle("practice", on);
  standTools.disconnect();
  const tools = document.querySelector("main :is(.controls, .set-actions)");
  if (on && tools) standTools.observe(tools);
  const button = document.querySelector(".practice-toggle");
  if (button) button.textContent = practiceLabel(on);
  if (on) audioFocus.stop();
  redrawForStand();
  if (on) window.scrollTo(0, 0);
  if (on && document.fullscreenEnabled) document.documentElement.requestFullscreen().catch(() => {});
  if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
// Leaving full screen (e.g. with Esc) also leaves practice mode. Going into it, the screen
// is taller than when the music was drawn (no address bar): drawn again, to fit (standFit).
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) setPractice(false);
  else if (document.body.classList.contains("practice")) redrawForStand();
});

// ---- Map: the places named in tune titles (places.json) --------------------------------

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) if (value != null) node.setAttribute(name, value);
  node.append(...children.flat().filter((c) => c != null));
  return node;
}

function walesMap(current = null, places = state.data.places, label = null) {
  // wales.svg is only the outline, used as a mask so the land takes the page's
  // colours (also in dark mode); the places are dots in an SVG on top of it.
  // places: the tunes' places (places.json), or others with x and y (the sessions' towns).
  const [width, height] = state.data?.mapSize ?? state.mapSize;  // (a session's page, before tunes.json: sessions.json's)
  const dots = places.map((place) => svg("circle", {
    cx: place.x, cy: place.y, r: place === current ? 3.6 : 1.7,
    class: current ? (place === current ? "here" : "other") : null,
  }, current ? svg("title", {}, place.name) : null));
  if (current) dots.push(dots.splice(places.indexOf(current), 1)[0]);  // drawn on top
  // The full map gets bigger invisible targets over the small dots, for pointing and tapping.
  const targets = current ? [] : places.map((place, i) =>
    svg("circle", { cx: place.x, cy: place.y, r: 5, class: "target", "data-place": i }));
  // The view clips; the canvas inside it (land and dots) is what zooming moves and scales.
  return el("div", { class: "wales-map", style: `aspect-ratio: ${width} / ${height}` },
    el("div", { class: "map-view" }, el("div", { class: "map-canvas" },
      svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img",
        "aria-label": label ?? (current ? tr(`Map of Wales showing ${current.name}`, `Map o Gymru yn dangos ${current.name}`)
          : tr("Map of Wales with the places named in tune titles", "Map o Gymru gyda'r lleoedd a enwir yn nheitlau alawon")) },
        dots, targets))));
}

// Zooming the full map: the + and − buttons, double-click or double-tap, pinching (a
// trackpad pinch is a Ctrl + wheel), and dragging to move about once zoomed in. A plain
// wheel or a one-finger swipe still scrolls the page. The dots keep their size on screen
// (--z in style.css), so crowded places come apart. With a mouse, dragging a box zooms to
// it: a plain drag on all of Wales (where there's nothing to move), or Shift + drag at any
// zoom. onChange(scale): after every zoom or move.
function mapZoom(map, onChange) {
  const view = map.querySelector(".map-view"), canvas = map.querySelector(".map-canvas");
  const MAX = 8;
  let scale = 1, x = 0, y = 0;
  const button = (label, text, onclick) => el("button", { type: "button", "aria-label": label, title: label, onclick }, text);
  const zoomIn = button(tr("Zoom in", "Chwyddo i mewn"), "+", () => zoomCentre(1.8));
  const zoomOut = button(tr("Zoom out", "Chwyddo allan"), "−", () => zoomCentre(1 / 1.8));
  const reset = button(tr("Show all of Wales", "Dangos Cymru gyfan"), "⤢", () => { scale = 1; apply(); });
  map.append(el("div", { class: "map-zoom" }, zoomIn, zoomOut, reset));
  const box = () => view.getBoundingClientRect();
  const apply = () => {
    const { width, height } = box();
    scale = Math.min(MAX, Math.max(1, scale));
    x = Math.min(0, Math.max(width - width * scale, x));  // no gaps at the edges
    y = Math.min(0, Math.max(height - height * scale, y));
    view.scrollLeft = view.scrollTop = 0;  // older browsers, where the clipped view could still be scrolled
    canvas.style.transform = scale > 1 ? `translate(${x}px, ${y}px) scale(${scale})` : "";  // none unless zoomed: crisper on phones
    canvas.style.setProperty("--z", scale);
    view.classList.toggle("zoomed", scale > 1);
    zoomIn.disabled = scale >= MAX;
    zoomOut.disabled = reset.disabled = scale <= 1;
    onChange(scale);
  };
  // Zoom by factor, keeping the point (px, py) of the view where it is.
  const zoomAt = (factor, px, py) => {
    const next = Math.min(MAX, Math.max(1, scale * factor));
    x = px - (px - x) * (next / scale);
    y = py - (py - y) * (next / scale);
    scale = next;
    apply();
  };
  const zoomCentre = (factor) => { const { width, height } = box(); zoomAt(factor, width / 2, height / 2); };
  // Zoom so the rectangle (left, top, w, h) of the view fills it, centred.
  const zoomTo = (left, top, w, h) => {
    const { width, height } = box();
    const next = Math.min(MAX, scale * Math.min(width / w, height / h));
    const cx = (left + w / 2 - x) / scale, cy = (top + h / 2 - y) / scale;  // its centre on the unzoomed map
    x = width / 2 - cx * next;
    y = height / 2 - cy * next;
    scale = next;
    apply();
  };
  const at = (e) => { const b = box(); return [e.clientX - b.left, e.clientY - b.top]; };

  view.addEventListener("wheel", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;  // a plain wheel scrolls the page
    e.preventDefault();
    zoomAt(Math.exp(-e.deltaY / 200), ...at(e));
  }, { passive: false });
  let lastPointer = "mouse";
  view.addEventListener("dblclick", (e) => { if (lastPointer !== "touch") zoomAt(2, ...at(e)); });  // touch: the double-tap below

  // Dragging (one pointer, when zoomed in), pinching (two), and a mouse's box to zoom to.
  const pointers = new Map();
  let moved = 0, pinch = null, lastTap = null, boxFrom = null;
  const boxDrawn = el("div", { class: "map-box", hidden: true });
  view.append(boxDrawn);
  const boxTo = (e) => {  // the box from where the drag began to the pointer, inside the view
    const { width, height } = box();
    const [px, py] = at(e).map((v, i) => Math.min([width, height][i], Math.max(0, v)));
    return [Math.min(px, boxFrom[0]), Math.min(py, boxFrom[1]), Math.abs(px - boxFrom[0]), Math.abs(py - boxFrom[1])];
  };
  const twoFingers = () => {
    const [a, b] = [...pointers.values()];
    const b0 = box();
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 - b0.left, my: (a.y + b.y) / 2 - b0.top };
  };
  view.addEventListener("pointerdown", (e) => {
    lastPointer = e.pointerType;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) moved = 0;
    if (pointers.size === 2) pinch = twoFingers();
    boxFrom = pointers.size === 1 && e.pointerType === "mouse" && e.button === 0 && (e.shiftKey || scale <= 1) ? at(e) : null;
  });
  view.addEventListener("pointermove", (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinch) {
      const now = twoFingers();
      x += now.mx - pinch.mx;
      y += now.my - pinch.my;
      zoomAt(now.dist / pinch.dist, now.mx, now.my);
      pinch = now;
      moved = Infinity;
    } else if (boxFrom) {
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved > 4) {
        try { view.setPointerCapture(e.pointerId); } catch {}
        const [left, top, w, h] = boxTo(e);
        Object.assign(boxDrawn.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` });
        boxDrawn.hidden = false;
      }
    } else if (pointers.size === 1 && scale > 1) {
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved > 4) {
        try { view.setPointerCapture(e.pointerId); } catch {}  // keep the drag if the pointer leaves the map
        x += dx;
        y += dy;
        apply();
      }
    }
  });
  const up = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size < 2) pinch = null;
    if (boxFrom && !boxDrawn.hidden && e.type === "pointerup") {
      const [left, top, w, h] = boxTo(e);
      if (w > 8 && h > 8) zoomTo(left, top, w, h);  // a slip of the hand isn't a box
    }
    boxFrom = null;
    boxDrawn.hidden = true;
    // A double-tap zooms in (touch screens don't all send dblclick).
    if (e.type === "pointerup" && e.pointerType === "touch" && moved <= 4 && !pointers.size) {
      const [px, py] = at(e);
      if (lastTap && e.timeStamp - lastTap.time < 300 && Math.hypot(px - lastTap.x, py - lastTap.y) < 30) {
        zoomAt(2, px, py);
        lastTap = null;
      } else {
        lastTap = { time: e.timeStamp, x: px, y: py };
      }
    }
  };
  view.addEventListener("pointerup", up);
  view.addEventListener("pointercancel", up);
  // A drag or pinch isn't a click on a dot.
  view.addEventListener("click", (e) => { if (moved > 4) e.stopPropagation(); }, true);

  // The keyboard: + and − zoom, 0 shows all of Wales, the arrow keys move about.
  view.tabIndex = 0;
  view.setAttribute("aria-label", tr("Map: + and − to zoom, arrow keys to move", "Map: + a − i chwyddo, bysellau saeth i symud"));
  view.addEventListener("keydown", (e) => {
    const step = 40;
    const keys = { "+": () => zoomCentre(1.8), "=": () => zoomCentre(1.8), "-": () => zoomCentre(1 / 1.8), "0": () => { scale = 1; apply(); },
      ArrowLeft: () => { x += step; apply(); }, ArrowRight: () => { x -= step; apply(); },
      ArrowUp: () => { y += step; apply(); }, ArrowDown: () => { y -= step; apply(); } };
    if (!keys[e.key] || (e.key.startsWith("Arrow") && scale <= 1)) return;
    e.preventDefault();
    keys[e.key]();
  });
  new ResizeObserver(() => apply()).observe(view);
  apply();
}

function placeCard(group) {
  const place = state.data.places.find((p) => p.tunes.includes(group.slug));
  if (!place) return null;
  const sameName = normalize(place.name) === normalize(group.title);
  return el("section", { class: "card place" },
    el("h2", {}, sameName ? tr("On the map", "Ar y map") : place.name),
    walesMap(place),
    el("p", { class: "caption" }, el("a", { href: pageUrl("map"), "data-route": true }, tr("All tunes on the map", "Pob alaw ar y map"))));
}

// Dots that would overlap at this zoom (scale), merged: the closest two at a time, into one
// bigger dot where they were on average, until none overlap. Returns the merged dots, each
// with its places; the rest stay as they are. Zooming in brings them apart again.
const DOT = 1.7, MERGED_DOT = 3.3;  // their radius in the map's units at full size (style.css)
function mergeDots(places, scale) {
  const dots = places.map((place) => ({ x: place.x, y: place.y, places: [place] }));
  const radius = (dot) => (dot.places.length > 1 ? MERGED_DOT : DOT);
  for (;;) {
    let closest = null, gap = 0;
    for (let i = 0; i < dots.length; i++) for (let j = i + 1; j < dots.length; j++) {
      const [a, b] = [dots[i], dots[j]];
      const g = Math.hypot(a.x - b.x, a.y - b.y) * scale - radius(a) - radius(b);
      if (g < 0.4 && (!closest || g < gap)) [closest, gap] = [[i, j], g];
    }
    if (!closest) return dots.filter((dot) => dot.places.length > 1);
    const [a, b] = [dots[closest[0]], dots[closest[1]]];
    const n = a.places.length + b.places.length;
    dots.splice(closest[1], 1);
    dots[closest[0]] = { x: (a.x * a.places.length + b.x * b.places.length) / n, y: (a.y * a.places.length + b.y * b.places.length) / n,
      places: [...a.places, ...b.places] };
  }
}

function renderMap(main) {
  document.title = tr("Tunes on the map · Y Sesiwn", "Alawon ar y map · Y Sesiwn");
  const places = [...state.data.places].sort((a, b) => (normalize(a.name) < normalize(b.name) ? -1 : 1));
  const map = walesMap();
  const circles = [...map.querySelectorAll("circle:not(.target)")];
  const targets = [...map.querySelectorAll("circle.target")];
  // Places close together are one dot with their number on it (mergeDots), redrawn as the zoom changes.
  const mergedLayer = svg("g", { class: "merged" });
  map.querySelector("svg").append(mergedLayer);
  let merged = [], mergedKey = "";
  const index = (place) => state.data.places.indexOf(place);
  const merge = (scale) => {
    const next = mergeDots(state.data.places, scale);
    const key = next.map((dot) => dot.places.map(index).join(",")).join(" ");
    if (key === mergedKey) return;
    hide();  // its dot may have come apart
    [merged, mergedKey] = [next, key];
    const inMerged = new Set(merged.flatMap((dot) => dot.places));
    state.data.places.forEach((place, i) => {
      circles[i].classList.toggle("off", inMerged.has(place));
      targets[i].classList.toggle("off", inMerged.has(place));
    });
    mergedLayer.replaceChildren(...merged.map((dot) => {
      dot.circle = svg("circle", { cx: dot.x, cy: dot.y, r: MERGED_DOT });
      return svg("g", {}, dot.circle,
        svg("text", { x: dot.x, y: dot.y }, dot.places.length),
        svg("circle", { cx: dot.x, cy: dot.y, r: 5, class: "target", "data-places": dot.places.map(index).join(" ") }));
    }));
  };
  // Where a place is drawn: its own dot, or the one it's merged into.
  const dotOf = (place) => merged.find((dot) => dot.places.includes(place))?.circle ?? circles[index(place)];
  // Pointing at a place in the list lights up its dot.
  const light = (place, on) => dotOf(place).classList.toggle("lit", on);

  // Pointing at (or tapping) a dot shows a popup with the place's tunes. It stays
  // open while the pointer is on it, so its links can be clicked.
  const popup = el("div", { class: "map-popup", hidden: true });
  map.append(popup);
  // Where the places' dot is drawn in the map now (it moves as the map zooms).
  const placePopup = (places) => {
    const b = map.getBoundingClientRect(), d = dotOf(places[0]).getBoundingClientRect();
    const x = d.left + d.width / 2 - b.left, y = d.top + d.height / 2 - b.top;
    Object.assign(popup.style, { left: `${x}px`, top: `${y}px` });
    // Above the dot, or below it near the top; kept inside the map at the sides.
    popup.dataset.side = y < b.height * 0.3 ? "below" : "above";
    popup.dataset.align = x < b.width * 0.3 ? "left" : x > b.width * 0.7 ? "right" : "centre";
    popup.hidden = x < 0 || y < 0 || x > b.width || y > b.height;  // zoomed away from it
  };
  let shown = null, hideTimer = null;
  const hide = () => { if (shown) light(shown[0], false); shown = null; popup.hidden = true; };
  const hideSoon = () => { clearTimeout(hideTimer); hideTimer = setTimeout(hide, 250); };
  // A dot's popup: its place's tunes, or each of its places' when it's several merged.
  const show = (places) => {
    clearTimeout(hideTimer);
    if (shown?.[0] === places[0]) return;
    hide();
    shown = places;
    light(places[0], true);
    popup.replaceChildren(...places.map((place) => [el("strong", {}, place.name), el("ul", {}, place.tunes.map((slug) =>
      el("li", {}, el("a", { href: tuneUrl(slug), "data-route": true }, tuneName(slug, state.groups.get(slug).title)))))]).flat());
    placePopup(places);
  };
  const target = (event) => event.target.closest?.(".target");
  const place = (e) => (target(e).dataset.places ?? target(e).dataset.place).split(" ").map((i) => state.data.places[i]);
  mapZoom(map, (scale) => { merge(scale); if (shown) placePopup(shown); });
  map.addEventListener("pointerover", (e) => { if (target(e) && e.pointerType !== "touch" && !e.buttons) show(place(e)); });
  // A touch "leaves" the dot as soon as the finger lifts: only a mouse closes it that way.
  map.addEventListener("pointerout", (e) => { if (target(e) && e.pointerType !== "touch") hideSoon(); });
  // Tapping (or clicking) a dot opens its popup, and it stays open until you tap elsewhere.
  map.addEventListener("click", (e) => { if (target(e)) show(place(e)); });
  popup.addEventListener("pointerenter", () => clearTimeout(hideTimer));
  popup.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") hideSoon(); });
  // On a touchscreen, tapping elsewhere closes it.
  // (#main stays from page to page, so the listener goes once the map has.)
  const tapElsewhere = (e) => {
    if (!map.isConnected) main.removeEventListener("pointerdown", tapElsewhere);
    else if (!target(e) && !popup.contains(e.target)) hide();
  };
  main.addEventListener("pointerdown", tapElsewhere);
  const list = el("ul", { class: "place-list" }, places.map((place) =>
    el("li", { onmouseenter: () => light(place, true), onmouseleave: () => light(place, false) },
      el("strong", {}, place.name), " ",
      place.tunes.map((slug, i) => [i ? ", " : "", el("a", { href: tuneUrl(slug), "data-route": true }, tuneName(slug, state.groups.get(slug).title))]))));
  main.replaceChildren(
    el("h1", {}, tr("Tunes on the map", "Alawon ar y map")),
    el("p", { class: "lead" }, tr(`${places.length} places in Wales and just over the border that tunes are named after.`,
      `${places.length} lle yng Nghymru, a rhai dros y ffin, y mae alawon wedi'u henwi ar eu hôl.`)),
    el("div", { class: "map-layout" },
      el("figure", {}, map, el("figcaption", { class: "caption" },
        tr("Outline: Office for National Statistics, Open Government Licence. Contains OS data © Crown copyright and database right.",
          "Amlinell: Swyddfa Ystadegau Gwladol, Trwydded Llywodraeth Agored. Yn cynnwys data'r Arolwg Ordnans © Hawlfraint y Goron a hawl cronfa ddata."))),
      list));
}

// ---- Sessions: where Welsh tunes are played (sessions.json, from build_site.py) -----------
// A session runs every week, every other week, or on the nth (or last) weekday of the month, within its
// season if it has one; its next date is worked out here. Each shows when someone last
// confirmed it, and asks anyone who's been lately to say it's still as described.

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const CY_DAYS = { Monday: "Llun", Tuesday: "Mawrth", Wednesday: "Mercher", Thursday: "Iau", Friday: "Gwener",
  Saturday: "Sadwrn", Sunday: "Sul" };
const dateOf = (text) => new Date(`${text}T00:00`);
// Dates in Welsh are written here, not by the browser: many (Android's Chrome among them)
// have no Welsh dates and give English ones, in American order. In English, "en-GB".
const CY_MONTHS = ["Ionawr", "Chwefror", "Mawrth", "Ebrill", "Mai", "Mehefin", "Gorffennaf", "Awst", "Medi", "Hydref", "Tachwedd", "Rhagfyr"];
const CY_MONTHS_SHORT = ["Ion", "Chwef", "Maw", "Ebr", "Mai", "Meh", "Gorff", "Awst", "Medi", "Hyd", "Tach", "Rhag"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dateLabel = (date, options) => {
  if (state.lang !== "cy") return date.toLocaleDateString("en-GB", options);
  return [  // "dydd Iau 22 Hydref 2026", "2 Hyd 2026"
    options.weekday && `dydd ${CY_DAYS[WEEKDAYS[date.getDay()]]}`,
    options.day && String(date.getDate()),
    options.month && (options.month === "short" ? CY_MONTHS_SHORT : CY_MONTHS)[date.getMonth()],
    options.year && String(date.getFullYear()),
  ].filter(Boolean).join(" ");
};

// A session on announced dates (repeat: "dates"): those still to come, today's included.
function upcomingDates(session, today = new Date()) {
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return (session.dates ?? []).map(dateOf).filter((d) => d >= day);
}

function nextSession(session, today = new Date()) {
  if (session.repeat === "dates") return upcomingDates(session, today)[0] ?? null;
  const weekday = (DAYS.indexOf(session.day) + 1) % 7;  // getDay(): Sunday is 0
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (session.from && dateOf(session.from) > day) day.setTime(dateOf(session.from).getTime());
  const until = session.until ? dateOf(session.until) : null;
  for (let i = 0; i < 400; i++, day.setDate(day.getDate() + 1)) {
    if (until && day > until) return null;
    if (day.getDay() !== weekday) continue;
    if (session.repeat === "fortnightly" && Math.round((day - dateOf(session.from)) / 86400000) % 14 !== 0) continue;
    if (session.repeat === "monthly") {
      const last = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 7).getMonth() !== day.getMonth();
      if (session.nth === -1 ? !last : Math.ceil(day.getDate() / 7) !== session.nth) continue;
    }
    return day;
  }
  return null;
}

// "7–9pm", "8:30–11pm", "from 9pm" (Welsh: yh, the evening; yb, the morning); "time to be announced" if none is given yet.
function sessionTime({ start, end }) {
  if (!start) return tr("time to be announced", "amser i'w gyhoeddi");
  const part = (time) => {
    const [h, m] = time.split(":").map(Number);
    return { text: `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""}`, pm: h >= 12 };
  };
  const suffix = (pm) => (pm ? tr("pm", "yh") : tr("am", "yb"));
  const a = part(start);
  if (!end) return tr(`from ${a.text}${suffix(a.pm)}`, `o ${a.text}${suffix(a.pm)}`);
  const b = part(end);
  return `${a.text}${a.pm === b.pm ? "" : suffix(a.pm)}–${b.text}${suffix(b.pm)}`;
}

// "Every Tuesday", "Every other Thursday", "2nd Friday of the month"; "Bob dydd Mawrth",
// "Bob yn ail ddydd Iau", "Ail ddydd Gwener y mis";
// for a session on announced dates, the next one ("Thursday 22 October").
function sessionDays(session, today = new Date()) {
  const { day, repeat, nth } = session;
  if (repeat === "dates") {
    const next = upcomingDates(session, today)[0];
    return next ? dateLabel(next, { weekday: "long", day: "numeric", month: "long" }).replace(/^./, (c) => c.toUpperCase())
      : tr("No date announced yet", "Dim dyddiad wedi'i gyhoeddi eto");
  }
  if (repeat === "weekly") return tr(`Every ${day}`, `Bob dydd ${CY_DAYS[day]}`);
  if (repeat === "fortnightly") return tr(`Every other ${day}`, `Bob yn ail ddydd ${CY_DAYS[day]}`);
  const en = { 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", [-1]: "Last" }[nth];
  const cy = { 1: `Dydd ${CY_DAYS[day]} cyntaf y mis`, 2: `Ail ddydd ${CY_DAYS[day]} y mis`, 3: `Trydydd dydd ${CY_DAYS[day]} y mis`,
    4: `Pedwerydd dydd ${CY_DAYS[day]} y mis`, [-1]: `Dydd ${CY_DAYS[day]} olaf y mis` }[nth];
  return tr(`${en} ${day} of the month`, cy);
}

// Telling Y Sesiwn about a session: it's still on, something's changed, or it's stopped.
function sessionReport(session, place) {
  const choices = [["still", tr("It's still running as described", "Mae'n dal i gael ei chynnal fel y disgrifir")],
    ["changed", tr("Something has changed (day, time or place)", "Mae rhywbeth wedi newid (dydd, amser neu le)")],
    ["stopped", tr("It has stopped", "Mae wedi dod i ben")]];
  const name = `report-${session.id}`;
  const radios = choices.map(([value, label], i) => el("label", { class: "check" },
    el("input", { type: "radio", name, value, checked: i === 0 }), ` ${label}`));
  const message = el("textarea", { rows: 3 });
  const choice = () => choices.find(([value]) => value === radios.map((r) => r.querySelector("input")).find((r) => r.checked)?.value);
  // One quiet line: when it was last confirmed, and the way to tell us it's changed.
  const confirmed = dateLabel(dateOf(session.confirmed), { day: "numeric", month: "short", year: "numeric" });
  return el("details", { class: "session-report" },
    el("summary", {}, el("span", { class: "confirmed" }, tr(`Confirmed ${confirmed}`, `Cadarnhawyd ${confirmed}`)), " · ",
      el("span", { class: "tell" }, tr("Been lately? Tell us", "Wedi bod yn ddiweddar? Rhowch wybod"))),
    emailForm([el("fieldset", {}, el("legend", { class: "visually-hidden" }, tr("This session", "Y sesiwn hon")), radios),
      field(tr("Details (optional): the new time, say, or when you went", "Manylion (dewisol): yr amser newydd, er enghraifft, neu pryd aethoch chi"), message)], {
      subject: () => `Y Sesiwn: ${tr("session", "sesiwn")}, ${place} (${choice()[0]})`,
      body: () => `${choice()[1]}.\n\n${message.value.trim()}\n\n${tr("Session", "Sesiwn")}: ${session.id}\n`,
      send: tr("Write the email", "Ysgrifennu'r e-bost"),
    }));
}

// A calendar file for a session (.ics): it repeats as the session does, in Welsh time
// (with the clocks' changes), until its season ends if it has one.
const ICS_DAYS = { Monday: "MO", Tuesday: "TU", Wednesday: "WE", Thursday: "TH", Friday: "FR", Saturday: "SA", Sunday: "SU" };
const LONDON = ["BEGIN:VTIMEZONE", "TZID:Europe/London",
  "BEGIN:DAYLIGHT", "TZOFFSETFROM:+0000", "TZOFFSETTO:+0100", "TZNAME:BST", "DTSTART:19700329T010000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "END:DAYLIGHT",
  "BEGIN:STANDARD", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0000", "TZNAME:GMT", "DTSTART:19701025T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "END:STANDARD", "END:VTIMEZONE"];
function sessionCalendar(session, first) {
  const text = (t) => t.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, "\\n");
  const stamp = (date, time) => `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}T${time.replace(":", "")}00`;
  // No start time yet: an all-day event.
  const [h, m] = (session.start ?? "00:00").split(":").map(Number);
  let end = session.end;
  if (!end) end = `${String((h + 2) % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`;  // no end time: two hours
  const rule = session.repeat === "weekly" ? `FREQ=WEEKLY;BYDAY=${ICS_DAYS[session.day]}`
    : session.repeat === "fortnightly" ? `FREQ=WEEKLY;INTERVAL=2;BYDAY=${ICS_DAYS[session.day]}`
    : `FREQ=MONTHLY;BYDAY=${session.nth}${ICS_DAYS[session.day]}`;
  const until = session.until ? `;UNTIL=${session.until.replaceAll("-", "")}T235959Z` : "";
  // A session on announced dates: an event for each date to come, none repeating.
  const days = session.repeat === "dates" ? upcomingDates(session, first) : [first];
  const after = (day) => (!session.start || end <= session.start ? new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1) : day);  // past midnight
  const page = `https://ysesiwn.cymru/${sessionUrl(session)}`;
  const about = [session.music ? tr(session.music, session.music_cy ?? session.music) : null,
    tr("Times change: check before you go.", "Mae amseroedd yn newid: gwiriwch cyn mynd."),
    session.link, page].filter(Boolean).join("\n\n");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Y Sesiwn//Sessions//EN", "CALSCALE:GREGORIAN", ...LONDON,
    ...days.flatMap((day) => ["BEGIN:VEVENT",
      `UID:${session.id}${session.repeat === "dates" ? `-${stamp(day, "00:00").slice(0, 8)}` : ""}@ysesiwn.cymru`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
      ...(session.start ? [`DTSTART;TZID=Europe/London:${stamp(day, session.start)}`, `DTEND;TZID=Europe/London:${stamp(after(day), end)}`]
        : [`DTSTART;VALUE=DATE:${stamp(day, "00:00").slice(0, 8)}`, `DTEND;VALUE=DATE:${stamp(after(day), "00:00").slice(0, 8)}`]),
      session.repeat === "dates" ? null : `RRULE:${rule}${until}`,
      `SUMMARY:${text(session.name ?? `${tr("Session", "Sesiwn")}: ${session.venue}`)}`,
      `LOCATION:${text(`${session.venue}, ${session.address}`)}`, `DESCRIPTION:${text(about)}`, `URL:${session.link ?? page}`,
      "END:VEVENT"].filter(Boolean)),
    "END:VCALENDAR"];
  // Lines longer than 75 bytes are folded (a line break and a space), as the format asks.
  const fold = (line) => {
    const out = []; let cur = "";
    for (const ch of line) {
      if (new TextEncoder().encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ""; }
      cur += ch;
    }
    return [...out, cur].join("\r\n ");
  };
  return lines.map(fold).join("\r\n") + "\r\n";
}

// A session's own page (build_site.py writes one for each, for link previews and search
// engines), and what it's called there: its name, or what it is and where; with the town
// if its name doesn't say it, and the venue too if it says neither (build_site.py: session_title).
const sessionUrl = (session) => `sesiynau/${encodeURIComponent(session.id)}/`;

// "yn" before a Welsh place name, with its nasal mutation: yng Nghaerdydd, ym Mangor, yn Nolgellau
// (build_site.py: yn_place).
const NASAL = { C: "yng Ngh", P: "ym Mh", T: "yn Nh", G: "yng Ng", B: "ym M", D: "yn N" };
function ynPlace(place) {
  if (/^(Ch|Ph|Th|Dd)/.test(place)) return `yn ${place}`;
  if (place[0] in NASAL) return NASAL[place[0]] + place.slice(1);
  return `${place[0] === "M" ? "ym" : "yn"} ${place}`;
}
function sessionTitle(session) {
  const town = tr(session.town, session.town_cy);
  // (The venue's "yn" isn't mutated: its name is a pub's, mostly English, "yn The Stag Inn", not a place's.)
  if (!session.name) {
    return session.kind === "tune club" ? tr(`Tune club at ${session.venue}, ${town}`, `Clwb alawon yn ${session.venue}, ${town}`)
      : tr(`Session at ${session.venue}, ${town}`, `Sesiwn yn ${session.venue}, ${town}`);
  }
  const has = (part) => normalize(session.name).includes(normalize(part));
  const named = has(session.town) || has(session.town_cy);
  return [session.name, named || has(session.venue) ? null : session.venue, named ? null : town].filter(Boolean).join(", ");
}

// A session as a card: on the sessions page (own: false), its name links to its own page;
// on that page (own: true) the page's heading is its name.
function sessionCard(session, { own = false } = {}) {
  const next = nextSession(session);
  const today = new Date().toDateString() === next?.toDateString();
  const place = `${session.venue}, ${tr(session.town, session.town_cy)}`;
  const map = `https://www.openstreetmap.org/?mlat=${session.lat}&mlon=${session.lon}#map=17/${session.lat}/${session.lon}`;
  const onDates = session.repeat === "dates";
  // A session on announced dates: its later ones, or (with none to come) how to find the next.
  const later = onDates ? upcomingDates(session).slice(1).map((d) => dateLabel(d, { day: "numeric", month: "long" })) : [];
  const and = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${tr("and", "a")} ${items.at(-1)}`);
  const season = onDates
    ? next ? (later.length ? tr(`Then ${and(later)}.`, `Yna ${and(later)}.`) : null)
      : session.link ? tr("It runs on dates announced as they come: see their page for the next one.",
        "Mae'n cael ei chynnal ar ddyddiadau a gyhoeddir fesul un: gwelwch eu tudalen am yr un nesaf.")
        : tr("It runs on dates announced as they come: if you hear of the next one, tell us below.",
          "Mae'n cael ei chynnal ar ddyddiadau a gyhoeddir fesul un: os clywch chi am yr un nesaf, rhowch wybod i ni isod.")
    : session.until && !next ? tr("This season has ended.", "Mae'r tymor wedi dod i ben.")
    : session.from && dateOf(session.from) > new Date()
      ? tr(`Starts ${dateLabel(dateOf(session.from), { day: "numeric", month: "long" })}`, `Yn dechrau ${dateLabel(dateOf(session.from), { day: "numeric", month: "long" })}`)
        + (session.until ? tr(`, until ${dateLabel(dateOf(session.until), { day: "numeric", month: "long", year: "numeric" })}.`,
          `, tan ${dateLabel(dateOf(session.until), { day: "numeric", month: "long", year: "numeric" })}.`) : ".")
      : session.until ? tr(`Until ${dateLabel(dateOf(session.until), { day: "numeric", month: "long", year: "numeric" })}.`,
        `Tan ${dateLabel(dateOf(session.until), { day: "numeric", month: "long", year: "numeric" })}.`) : null;
  const shareStatus = el("p", { class: "caption share-status", "aria-live": "polite" });
  const share = shareMenu(`share-session-${session.id}`, () => sessionTitle(session), () => `https://ysesiwn.cymru/${sessionUrl(session)}`,
    shareStatus, { qrNote: () => tr("Scan with a phone's camera to open this session.", "Sganiwch gyda chamera ffôn i agor y sesiwn hon.") });
  return el("article", { class: "card session", id: `session-${session.id}`, tabindex: -1 },
    own ? null : el("h3", {}, el("a", { href: sessionUrl(session), "data-route": true }, session.name ?? session.venue),
      session.kind === "tune club" ? el("span", { class: "badge" }, tr("Tune club", "Clwb alawon")) : null),
    el("p", { class: "when" }, el("strong", {}, `${sessionDays(session)}, ${sessionTime(session)}`),
      next && (today || !onDates) ? [" · ", today ? tr("today", "heddiw") : tr(`next: ${dateLabel(next, { weekday: "long", day: "numeric", month: "long" })}`,
        `nesaf: ${dateLabel(next, { weekday: "long", day: "numeric", month: "long" })}`)] : null),
    el("p", {}, session.name ? `${session.venue}, ` : "", session.address),
    session.music ? el("p", {}, tr(session.music, session.music_cy ?? session.music)) : null,
    season ? el("p", { class: "caption" }, season) : null,
    // What you'd do with it, as a row of buttons big enough for a thumb.
    el("div", { class: "session-links" },
      el("a", { class: "action", href: map, target: "_blank", rel: "noopener" }, tr("Map", "Map")),
      next ? el("button", { type: "button", onclick: () => download(`${session.id}.ics`, "text/calendar", sessionCalendar(session, next)) },
        tr("Add to calendar", "Ychwanegu at y calendr")) : null,
      session.link ? el("a", { class: "action", href: session.link, target: "_blank", rel: "noopener" }, tr("More about it", "Rhagor amdani")) : null,
      share),
    shareStatus,
    sessionReport(session, place));
}

// Sending a session that's missing.
function addSessionForm() {
  const input = (attrs = {}) => el("input", { type: "text", ...attrs });
  const venue = input({ required: true }), when = input({ required: true }), time = input(), music = input(), link = input({ type: "url" });
  const more = el("textarea", { rows: 4 });
  const rows = [[tr("Venue and town", "Lleoliad a thref"), venue], [tr("Day, and how often", "Dydd, a pha mor aml"), when],
    [tr("Time", "Amser"), time], [tr("What's played", "Beth sy'n cael ei chwarae"), music], [tr("Link (optional)", "Dolen (dewisol)"), link],
    [tr("Anything else (optional)", "Unrhyw beth arall (dewisol)"), more]];
  return emailForm([
    field(rows[0][0], venue, tr("e.g. The Red Lion, Llandeilo", "e.e. Y Llew Coch, Llandeilo")),
    field(rows[1][0], when, tr("e.g. every Wednesday, or the 1st Sunday of the month", "e.e. bob dydd Mercher, neu ddydd Sul cyntaf y mis")),
    field(rows[2][0], time, tr("e.g. 8–10:30pm", "e.e. 8–10:30yh")),
    field(rows[3][0], music, tr("e.g. mostly Welsh tunes; songs too", "e.e. alawon Cymreig gan fwyaf; caneuon hefyd")),
    field(rows[4][0], link, tr("The session's or venue's page, if it has one", "Tudalen y sesiwn neu'r lleoliad, os oes un")),
    field(rows[5][0], more),
  ], {
    subject: () => `Y Sesiwn: ${tr("a session", "sesiwn")}, ${venue.value.trim()}`,
    body: () => rows.map(([label, control]) => `${label}: ${control.value.trim()}`).join("\n") + "\n",
  });
}

function loadSessions() {
  // On a first visit to a session's page, already on its way (index.html).
  const early = window.sessionsJson;
  window.sessionsJson = null;
  state.sessionData ??= (early ?? fetch("sessions.json")).then((answer) => answer.json())
    .then((data) => { state.mapSize ??= data.mapSize; return data; })
    .catch((error) => { state.sessionData = null; throw error; });
  return state.sessionData;
}

// Coming up: every session in the next seven days (counted from today, so on a Sunday
// that's Monday to Saturday too), soonest first; and, further ahead, a session on
// announced dates up to four weeks off (an occasional one is worth knowing about sooner).
const SOON_DAYS = 7, ANNOUNCED_DAYS = 28;
function comingUp(sessions) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const all = sessions.map((s) => ({ s, next: nextSession(s) })).filter(({ next }) => next)
    .sort((a, b) => a.next - b.next || ((a.s.start ?? "") < (b.s.start ?? "") ? -1 : 1));
  const days = ({ next }) => (next - today) / 864e5;
  return { soon: all.filter((x) => days(x) < SOON_DAYS),
    later: all.filter((x) => days(x) >= SOON_DAYS && days(x) < ANNOUNCED_DAYS && x.s.repeat === "dates") };
}

// "Tonight", "Tomorrow", "Saturday" (within the week), "Thursday 22 October" (further on).
function soonDay(next, start) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((next - today) / 864e5);
  if (days === 0) return start >= "17:00" ? tr("Tonight", "Heno") : tr("Today", "Heddiw");
  if (days === 1) return tr("Tomorrow", "Yfory");
  const name = dateLabel(next, days < SOON_DAYS ? { weekday: "long" } : { weekday: "long", day: "numeric", month: "long" });
  return name[0].toUpperCase() + name.slice(1);
}

// One session in a coming-up list: when, what and where (its name, or link: its name as a link to its card).
const soonItem = ({ s, next }, link = null) => el("li", {}, el("strong", {}, soonDay(next, s.start)), " · ",
  ...(link ? [link, `, ${tr(s.town, s.town_cy)}, ${sessionTime(s)}`] : [`${s.name ?? s.venue}, ${tr(s.town, s.town_cy)}, ${sessionTime(s)}`]),
  s.kind === "tune club" && !/tune club|clwb alawon/i.test(s.name ?? "") ? el("span", { class: "caption" }, ` (${tr("tune club", "clwb alawon")})`) : null);

// On the home page: the next HOME_SOON sessions, in order; then, under "Also coming up", up to
// HOME_ALSO on announced dates that aren't among them (the occasional ones, easy to miss:
// the weekly ones are on next week too); then how many more there are in the next seven
// days, on the sessions page. Filled in once sessions.json has come (the page doesn't wait
// for it), and hidden when there are none.
const HOME_SOON = 3, HOME_ALSO = 2;
const SET_NAV_REST = 4000;  // ms a set's previous / next bar stays up, left alone
function upcomingSessions() {
  const box = el("section", { class: "coming-up", hidden: true });
  loadSessions().then(({ sessions }) => {
    const { soon, later } = comingUp(sessions);
    if (!(soon.length || later.length) || !box.isConnected) return;
    const first = soon.slice(0, HOME_SOON);
    const also = [...soon.slice(HOME_SOON), ...later].filter((x) => x.s.repeat === "dates").slice(0, HOME_ALSO);
    const more = soon.length - first.length - also.filter((x) => soon.includes(x)).length;
    // Each one links to its own page (address, map, calendar).
    const item = (x) => soonItem(x, el("a", { href: sessionUrl(x.s), "data-route": true }, x.s.name ?? x.s.venue));
    box.replaceChildren(...[
      el("h2", { class: "section-heading" }, tr("Coming up", "I ddod")),
      first.length ? el("ul", {}, first.map(item)) : null,
      also.length ? el("p", { class: "pills-label" }, tr("Also coming up: one-off dates", "Hefyd i ddod: dyddiadau arbennig")) : null,
      also.length ? el("ul", {}, also.map(item)) : null,
      // How many more is said; the link is where they all are.
      el("p", {}, more
        ? tr(`And ${more} more in the next seven days. `, `${[1, 8, 11].includes(more) ? "Ac" : "A"} ${more} arall yn y saith diwrnod nesaf. `) : null,
        el("a", { href: "sesiynau/", "data-route": true }, tr("All sessions, on a map", "Pob sesiwn, ar fap"))),
    ].filter(Boolean));
    box.hidden = false;
  }).catch(() => {});
  return box;
}

async function renderSessions(main) {
  document.title = tr("Active sessions · Y Sesiwn", "Sesiynau cyfredol · Y Sesiwn");
  let sessions;
  const left = () => !/^sesiynau\/?$/.test(sitePath());  // left while loading
  showLoading(main);
  try { ({ sessions } = await loadSessions()); } catch {
    if (left()) return;
    main.replaceChildren(el("h1", {}, tr("Active sessions", "Sesiynau cyfredol")),
      el("p", {}, tr("Couldn't load the sessions. Check your connection and try again.", "Methu llwytho'r sesiynau. Gwiriwch eich cysylltiad a rhoi cynnig arall arni.")),
      el("button", { type: "button", class: "primary", onclick: () => renderSessions(main) }, tr("Try again", "Rhoi cynnig arall arni")));
    return;
  }
  if (left()) return;

  // One dot per town, where its sessions are; the list is in towns too.
  const towns = [];
  for (const session of sessions) {
    let town = towns.find((t) => t.name === session.town);
    if (!town) towns.push(town = { name: session.town, cy: session.town_cy, county: session.county, sessions: [] });
    town.sessions.push(session);
  }
  for (const town of towns) {
    const onMap = town.sessions.filter((s) => s.x != null);
    if (onMap.length) Object.assign(town, { x: onMap.reduce((t, s) => t + s.x, 0) / onMap.length, y: onMap.reduce((t, s) => t + s.y, 0) / onMap.length });
  }
  const mapped = towns.filter((t) => t.x != null);
  const map = walesMap(null, mapped.map((t) => ({ ...t, name: tr(t.name, t.cy) })),
    tr("Map of Wales with the towns that have sessions", "Map o Gymru gyda'r trefi sydd â sesiynau"));
  const circles = [...map.querySelectorAll("circle:not(.target)")];
  const targets = [...map.querySelectorAll("circle.target")];
  // Few dots, so each has its town's name beside it. The names are page text over the
  // map, not part of it, so they stay sharp however the map is zoomed (phones blur text
  // inside a scaled layer); placeLabels puts each beside its dot, to the right, or on
  // whichever side doesn't run into another name or dot.
  const labels = mapped.map((town) => el("span", { class: "town-label" }, tr(town.name, town.cy)));
  map.querySelector(".map-view").append(el("div", { class: "town-labels", "aria-hidden": "true" }, labels));
  const placeLabels = () => {
    const b = map.getBoundingClientRect();
    if (!b.width) return;  // not on the page yet
    const centres = circles.map((c) => {
      const d = c.getBoundingClientRect();
      return [d.left + d.width / 2 - b.left, d.top + d.height / 2 - b.top];
    });
    const taken = centres.filter((_, i) => !circles[i].classList.contains("off")).map(([x, y]) => [x - 5, x + 5, y - 5, y + 5]);
    const inside = ([x0, x1, y0, y1]) => x0 >= 0 && x1 <= b.width && y0 >= 0 && y1 <= b.height;
    const hits = (box, others) => others.some((t) => box[0] < t[1] && box[1] > t[0] && box[2] < t[3] && box[3] > t[2]);
    const overlap = ([x0, x1, y0, y1], others) => others.reduce((sum, t) =>
      sum + Math.max(0, Math.min(x1, t[1]) - Math.max(x0, t[0])) * Math.max(0, Math.min(y1, t[3]) - Math.max(y0, t[2])), 0);
    // Each shown name's places beside its dot, best first: right, left, above, below; then
    // the same a little higher or lower, for a crowded corner (the valleys).
    const shown = [];
    labels.forEach((label, i) => {
      const [x, y] = centres[i];
      label.hidden = circles[i].classList.contains("off") || x < 0 || y < 0 || x > b.width || y > b.height;
      if (label.hidden) return;
      const w = label.offsetWidth, h = label.offsetHeight, gap = 6;
      const sides = [[x + gap, y - h / 2], [x - gap - w, y - h / 2], [x - w / 2, y - gap - h], [x - w / 2, y + gap],
        [x + gap, y - h - 2], [x + gap, y + 2], [x - gap - w, y - h - 2], [x - gap - w, y + 2]]
        .map(([left, top]) => [left, left + w, top, top + h]).filter((box) => inside(box) && !hits(box, taken));
      shown.push({ label, sides, x, y });
    });
    // Placed one by one, a name with no clear place moves the ones before it (a search
    // that goes back, cut short in a hopeless tangle: then each takes whichever place runs
    // into the fewest names already placed). The names with fewest places to go, and then
    // those with most dots near them, go first, so the search seldom has far to go back.
    const near = ({ x, y }) => taken.filter((t) => Math.abs(t[0] + 5 - x) < 120 && Math.abs(t[2] + 5 - y) < 40).length;
    shown.sort((p, q) => p.sides.length - q.sides.length || near(q) - near(p));
    const placed = [];
    let steps = 0;
    const place = (k) => {
      if (k === shown.length) return true;
      for (const box of shown[k].sides) {
        if (++steps > 5000) return false;
        if (hits(box, placed)) continue;
        placed.push(box);
        if (place(k + 1)) return true;
        placed.pop();
      }
      return false;
    };
    if (!place(0)) {
      placed.length = 0;
      for (const { label, sides } of shown) {
        const w = label.offsetWidth, h = label.offsetHeight;
        const options = sides.length ? sides : [[0, w, 0, h]];
        placed.push(options.reduce((best, box) => (overlap(box, placed) < overlap(best, placed) ? box : best)));
      }
    }
    shown.forEach(({ label }, k) => Object.assign(label.style, { left: `${placed[k][0]}px`, top: `${placed[k][2]}px` }));
  };
  const light = (town, on) => circles[mapped.indexOf(town)]?.classList.toggle("lit", on);
  mapZoom(map, placeLabels);
  map.addEventListener("click", (e) => {
    const target = e.target.closest?.(".target");
    if (!target) return;
    const heading = document.getElementById(`town-${typeSlug(mapped[target.dataset.place].name)}`);
    heading?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    heading?.focus({ preventScroll: true });
  });

  // Filters: a day of the week, and a county (or outside Wales); choosing one again clears it.
  let chosenDay = null, chosenCounty = null;
  const dayPills = el("div", { class: "pills plain", role: "group", "aria-label": tr("Day of the week", "Dydd o'r wythnos") });
  // Areas are a drop-down, not buttons: there are more of them, and the list will grow.
  const countySelect = el("select", { id: "area-select", onchange: (e) => { chosenCounty = e.target.value || null; show(); } });
  const counties = [...new Set(sessions.map((s) => s.county))].sort((a, b) =>
    (a === "Outside Wales") - (b === "Outside Wales") || (normalize(a) < normalize(b) ? -1 : 1));
  const list = el("div", { class: "session-list" });
  const caption = el("p", { class: "caption", "aria-live": "polite" });
  const show = () => {
    const fits = (s, day = chosenDay, county = chosenCounty) => (!day || s.day === day) && (!county || s.county === county);
    for (const pill of dayPills.children) {
      const n = sessions.filter((s) => fits(s, pill.dataset.day)).length;
      pill.setAttribute("aria-pressed", pill.dataset.day === (chosenDay ?? ""));
      pill.lastChild.textContent = String(n);
      pill.disabled = n === 0 && pill.dataset.day !== chosenDay;
    }
    for (const option of countySelect.options) {
      const n = sessions.filter((s) => fits(s, chosenDay, option.value || null)).length;
      option.textContent = `${option.dataset.name} (${n})`;
      option.selected = option.value === (chosenCounty ?? "");
      option.disabled = n === 0 && option.value !== (chosenCounty ?? "");
    }
    const shown = sessions.filter((s) => fits(s));
    caption.textContent = tr(`${shown.length} session${shown.length === 1 ? "" : "s"}`, `${shown.length} sesiwn`);
    mapped.forEach((town, i) => {
      const any = town.sessions.some((s) => fits(s));
      for (const mark of [circles[i], targets[i]]) mark.classList.toggle("off", !any);
    });
    placeLabels();
    list.replaceChildren(...towns.filter((t) => t.sessions.some((s) => fits(s))).map((town) =>
      el("section", { class: "town", onmouseenter: () => light(town, true), onmouseleave: () => light(town, false) },
        el("h2", { id: `town-${typeSlug(town.name)}`, tabindex: -1 }, tr(town.name, town.cy),
          town.county !== town.name ? el("span", { class: "caption" }, ` · ${tr(town.county, town.sessions[0].county_cy)}`) : null),
        town.sessions.filter((s) => fits(s)).map(sessionCard))));
  };
  // Any day first, as Everywhere is first among the areas: chosen until a day is
  dayPills.append(el("button", { type: "button", "data-day": "", onclick: () => { chosenDay = null; show(); } },
    `${tr("Any day", "Unrhyw ddiwrnod")} ·\u00a0`, el("span", {})));
  for (const day of DAYS.filter((d) => sessions.some((s) => s.day === d))) {  // only days with a session
    dayPills.append(el("button", { type: "button", "data-day": day, onclick: () => { chosenDay = chosenDay === day ? null : day; show(); } },
      `${tr(day, CY_DAYS[day])} ·\u00a0`, el("span", {})));
  }
  countySelect.append(el("option", { value: "", "data-name": tr("Everywhere", "Pob man") }));
  for (const county of counties) {
    const cy = sessions.find((s) => s.county === county).county_cy;
    countySelect.append(el("option", { value: county, "data-name": tr(county, cy) }));
  }

  // The form for a missing session is at the foot of the page: the introduction links to
  // it. (A plain #link would follow <base href> to the home page.)
  const addHeading = el("h2", { class: "section-heading", id: "add-session", tabindex: -1 }, tr("Missing a session?", "Sesiwn ar goll?"));
  // The form itself stays folded until it's wanted (here, or from the introduction's link).
  const formFold = el("details", { class: "add-session-form fold" },
    el("summary", {}, tr("Tell us about a session", "Rhowch wybod am sesiwn")), addSessionForm());
  const toForm = (text) => el("a", { href: "#add-session", onclick: (e) => {
    e.preventDefault();
    formFold.open = true;
    addHeading.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    addHeading.focus({ preventScroll: true });
  } }, text);
  // Every session coming up (see comingUp), at the top: each a link down to its card
  // (shown again first, if the filters below have hidden it).
  const toCard = (session, text) => el("a", { href: `#session-${session.id}`, onclick: (e) => {
    e.preventDefault();
    if (!document.getElementById(`session-${session.id}`)) { chosenDay = chosenCounty = null; show(); }
    const card = document.getElementById(`session-${session.id}`);
    card?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    card?.focus({ preventScroll: true });
  } }, text);
  const { soon, later } = comingUp(sessions);
  const soonList = (items) => el("ul", {}, items.map((x) => soonItem(x, toCard(x.s, x.s.name ?? x.s.venue))));
  const upcoming = soon.length || later.length ? el("section", { class: "coming-up" }, ...[
    el("h2", { class: "section-heading" }, tr("Coming up", "I ddod")),
    soon.length ? [el("p", { class: "pills-label" }, tr("Next seven days", "Y saith diwrnod nesaf")), soonList(soon)] : null,
    later.length ? [el("p", { class: "pills-label" }, tr("Further ahead: one-off dates", "Ymhellach ymlaen: dyddiadau arbennig")), soonList(later)] : null,
  ].filter(Boolean)) : null;
  main.replaceChildren(...[
    el("h1", {}, tr("Active sessions", "Sesiynau cyfredol")),
    el("p", { class: "lead" }, tr("Folk sessions and tune clubs with a strong focus on Welsh music: come along with an instrument, or just to listen.",
      "Sesiynau gwerin a chlybiau alawon sy'n canolbwyntio ar gerddoriaeth Gymreig: dewch ag offeryn, neu dim ond i wrando."),
      " ", toForm(tr("Know a session we're missing? Tell us about it.", "Gwybod am sesiwn sydd ar goll? Rhowch wybod i ni amdani."))),
    upcoming,
    el("h2", { class: "section-heading" }, tr("Every session, by town", "Pob sesiwn, fesul tref")),
    el("p", { class: "pills-label" }, tr("Day", "Dydd")), dayPills,
    el("div", { class: "control area-filter" }, el("label", { class: "pills-label", for: "area-select" }, tr("Area", "Ardal")), countySelect),
    caption,
    el("div", { class: "map-layout sessions-layout" },
      el("figure", {}, map, el("figcaption", { class: "caption" },
        tr("Outline: Office for National Statistics, Open Government Licence. Contains OS data © Crown copyright and database right.",
          "Amlinell: Swyddfa Ystadegau Gwladol, Trwydded Llywodraeth Agored. Yn cynnwys data'r Arolwg Ordnans © Hawlfraint y Goron a hawl cronfa ddata."))),
      list),
    el("section", { class: "add-session" },
      addHeading,
      el("p", {}, tr("If you know a session with a heavy focus on Welsh music, anywhere, tell us about it: this opens an email to Y Sesiwn, and we'll add it.",
        "Os ydych chi'n gwybod am sesiwn sy'n canolbwyntio'n drwm ar gerddoriaeth Gymreig, unrhyw le, rhowch wybod i ni: mae hyn yn agor e-bost i'r Sesiwn, a byddwn ni'n ei hychwanegu.")),
      formFold),
  ].filter(Boolean));
  show();  // now the map is on the page, its names can be placed
  // Come from a link to one session (sesiynau/#session-…, on the home page): its card,
  // after the page's own move to the top and its heading. (A link cut short mid-letter,
  // #session-%E0%A4, is no session's.)
  let linked = null;
  try { linked = location.hash.startsWith("#session-") && document.getElementById(decodeURIComponent(location.hash.slice(1))); } catch {}
  if (linked) setTimeout(() => { linked.scrollIntoView({ block: "start" }); linked.focus({ preventScroll: true }); }, 0);
}

// A session's own page (sesiynau/<id>/): its card, where it is on the map, the other
// sessions in its town, and the way to all of them. An id that isn't one (a session that
// has stopped, or moved to another day) says so, with the way to the rest.
async function renderSession(main, id) {
  let sessions;
  showLoading(main);
  try { ({ sessions } = await loadSessions()); } catch {
    if (addressSession() !== id) return;  // left while loading
    main.replaceChildren(el("h1", {}, tr("Active sessions", "Sesiynau cyfredol")),
      el("p", {}, tr("Couldn't load the sessions. Check your connection and try again.", "Methu llwytho'r sesiynau. Gwiriwch eich cysylltiad a rhoi cynnig arall arni.")),
      el("button", { type: "button", class: "primary", onclick: () => renderSession(main, id) }, tr("Try again", "Rhoi cynnig arall arni")));
    return;
  }
  if (addressSession() !== id) return;  // left while loading
  const all = el("p", {}, el("a", { href: "sesiynau/", "data-route": true }, tr("All sessions, on a map", "Pob sesiwn, ar fap")));
  const session = sessions.find((s) => s.id === id);
  if (!session) {
    // One that has stopped (or moved to another day) may still have its setlists.
    const past = await loadSetlists(id).catch(() => null);
    if (addressSession() !== id) return;
    if (past?.session) {
      document.title = `${sessionTitle(past.session)} · Y Sesiwn`;
      main.replaceChildren(el("h1", {}, sessionTitle(past.session)),
        el("p", { class: "lead" }, tr("This session isn't on our list of active sessions any more: it may have stopped, or moved to another day. These are the tunes played there.",
          "Dydy'r sesiwn hon ddim ar ein rhestr o sesiynau cyfredol bellach: efallai ei bod wedi dod i ben, neu wedi symud i ddiwrnod arall. Dyma'r alawon a chwaraewyd yno.")),
        el("section", { class: "setlists" }, setlistsParts(id, past)), all);
      return;
    }
    document.title = tr("Session not found · Y Sesiwn", "Sesiwn heb ei chanfod · Y Sesiwn");
    main.replaceChildren(el("h1", {}, tr("Session not found", "Sesiwn heb ei chanfod")), emptyArt("pibgorn"),
      el("p", { class: "lead" }, tr("There's no session at this address. It may have stopped, or moved to another day.",
        "Does dim sesiwn yn y cyfeiriad hwn. Efallai ei bod wedi dod i ben, neu wedi symud i ddiwrnod arall.")), all);
    return;
  }
  // Its setlists before the page is drawn again: until then, the page as it came (setlists
  // and all) stays, rather than going without them while they load.
  const kept = session.setlists ? await loadSetlists(id).catch(() => false) : null;
  if (addressSession() !== id) return;
  const title = sessionTitle(session);
  document.title = `${title} · Y Sesiwn`;
  // The map: every town with a session, this one marked (none for a session outside Wales).
  const towns = [];
  for (const s of sessions.filter((s) => s.x != null)) {
    if (!towns.some((t) => t.name === tr(s.town, s.town_cy))) towns.push({ name: tr(s.town, s.town_cy), x: s.x, y: s.y });
  }
  const here = towns.find((t) => t.name === tr(session.town, session.town_cy));
  const others = sessions.filter((s) => s !== session && s.town === session.town);
  const played = el("section", { class: "setlists" });
  main.replaceChildren(...[
    el("h1", {}, title, session.kind === "tune club" ? el("span", { class: "badge" }, tr("Tune club", "Clwb alawon")) : null),
    el("div", { class: "session-page" },
      sessionCard(session, { own: true }),
      here ? el("section", { class: "card place" }, el("h2", {}, tr(session.town, session.town_cy)), walesMap(here, towns)) : null),
    others.length ? el("section", {}, el("h2", { class: "section-heading" }, tr(`Also in ${session.town}`, `Hefyd ${ynPlace(session.town_cy)}`)),
      el("ul", {}, others.map((s) => el("li", {}, el("a", { href: sessionUrl(s), "data-route": true }, s.name ?? s.venue),
        ` · ${sessionDays(s)}, ${sessionTime(s)}`)))) : null,
    played,
    all,
  ].filter(Boolean));
  fillSetlists(played, session, kept);
}

// ---- Setlists -------------------------------------------------------------------------
// The tunes played at a session, night by night, as people send them in (build_site.py:
// setlist_data). They're fetched only on the session's own page and its nights' pages,
// so however many there are, the rest of the site is no heavier. A record of what was
// played, not sets to play: they're never offered as a set, nor shown on a tune's page.

const setlistUrl = (id, day) => `sesiynau/${encodeURIComponent(id)}/${day}/`;

// sesiynau/<id>/setlists.json: { setlists: [{ date, tunes }], most, session? }, or null if it has none.
function loadSetlists(id) {
  if (!state.setlists.has(id)) {
    state.setlists.set(id, fetch(`sesiynau/${encodeURIComponent(id)}/setlists.json`).then((answer) => {
      if (answer.status === 404) return null;
      if (!answer.ok) throw new Error(`setlists.json: ${answer.status}`);
      return answer.json();
    }).catch((error) => { state.setlists.delete(id); throw error; }));
  }
  return state.setlists.get(id);
}

// "Tuesday 20 October 2026" (not the browser's "Tuesday, 20 October 2026"), "Dydd Mawrth 20 Hydref 2026".
const nightLabel = (day) => dateLabel(dateOf(day), { weekday: "long", day: "numeric", month: "long", year: "numeric" })
  .replace(",", "").replace(/^./, (c) => c.toUpperCase());

// A tune in a setlist: its page (at the version played), or its name alone if it isn't on the site.
const setlistTune = (tune) => (tune.tune
  ? el("a", { href: tuneUrl(tune.tune, tune.version), "data-route": true }, tuneName(tune.tune, tune.name, tune.lang))
  : [tune.name, el("span", { class: "caption" }, tr(" (not on Y Sesiwn yet)", " (ddim ar Y Sesiwn eto)"))]);

const RECENT_NIGHTS = 5;  // nights shown before "Earlier nights"
const MOST_SHOWN = 5;  // most played tunes shown at first, and how many more "More tunes" shows

// A session's setlists: the tunes played there most (once it has a few), then each night's.
// A night is { date, tunes } (or, in the archive, { date, count }).
function setlistsParts(id, { setlists, most }, heading = el("h2", { class: "section-heading" }, tr("Tunes played here", "Alawon a chwaraewyd yma"))) {
  const count = (night) => night.count ?? night.tunes.length;
  const listId = (what) => `${what}-${id}`;

  // The most played: the first few, then "More tunes" shows a few more each time (not leaving
  // one or two: a button in place of two lines saves nothing), and "Fewer tunes" goes back.
  // How many are shown stays when the page is drawn again (in the other language, say).
  const mostList = el("ol", { class: "most-played", id: listId("most") }, most.map((tune) => el("li", {}, setlistTune(tune),
    el("span", { class: "caption" }, tr(` · ${tune.nights} of ${setlists.length} nights`, ` · ${tune.nights} o'r ${setlists.length} noson`)))));
  const mostShown = () => state.mostShown.get(id) ?? MOST_SHOWN;
  const showMost = (n) => {
    state.mostShown.set(id, n >= most.length - 2 ? most.length : n);
    foldMost();
  };
  const moreTunes = el("button", { type: "button", class: "link-button", "aria-controls": listId("most"), onclick: () => {
    const from = mostShown();
    showMost(from + MOST_SHOWN);
    // On to the first of them; a tune not on the site has no link: the button, or the one left.
    (mostList.children[from].querySelector("a") ?? (moreTunes.isConnected ? moreTunes : fewerTunes)).focus();
  } });
  const fewerTunes = el("button", { type: "button", class: "link-button", "aria-controls": listId("most"), onclick: () => {
    showMost(MOST_SHOWN);
    // The button that's left has moved up past the tunes folded away: into sight, and focused.
    moreTunes.focus();
    moreTunes.scrollIntoView({ block: "nearest" });
  } }, tr("Fewer tunes", "Llai o alawon"));
  const mostMore = el("p", { class: "more-list" });
  const foldMost = () => {
    const n = mostShown(), left = most.length - n;
    [...mostList.children].forEach((li, i) => { li.hidden = i >= n; });
    moreTunes.textContent = tr(`More tunes (${left})`, `Rhagor o alawon (${left})`);
    mostMore.replaceChildren(...(left ? [moreTunes] : []), ...(left && n > MOST_SHOWN ? [" · "] : []),
      ...(n > MOST_SHOWN ? [fewerTunes] : []));
  };
  const mostFolds = most.length > MOST_SHOWN + 2;
  if (mostFolds) foldMost();

  // The latest few nights; the earlier ones behind "Earlier nights", as Browse's More keys
  // (not for one or two). Opened, they stay open (when the page is drawn again), until
  // "Fewer nights" folds them away again.
  const earlier = setlists.length > RECENT_NIGHTS + 2 ? setlists.length - RECENT_NIGHTS : 0;
  const nights = el("ul", { class: "nights", id: listId("nights") }, setlists.map((night) => el("li", {},
    el("a", { href: setlistUrl(id, night.date), "data-route": true }, nightLabel(night.date)),
    el("span", { class: "caption" }, tr(` · ${count(night)} tune${count(night) === 1 ? "" : "s"}`, ` · ${count(night)} alaw`)))));
  const toggle = el("button", { type: "button", class: "link-button", "aria-controls": listId("nights"), onclick: () => {
    const open = !state.nightsOpen.has(id);
    if (open) state.nightsOpen.add(id); else state.nightsOpen.delete(id);
    foldNights();
    // Opened, on to the first of the earlier nights; folded, the button stays focused but
    // has moved up past them, so it's brought back into sight.
    if (open) nights.children[RECENT_NIGHTS].querySelector("a").focus();
    else toggle.scrollIntoView({ block: "nearest" });
  } });
  const foldNights = () => {
    const open = state.nightsOpen.has(id);
    [...nights.children].forEach((li, i) => { li.hidden = !open && i >= RECENT_NIGHTS; });
    toggle.setAttribute("aria-expanded", open);
    toggle.textContent = open ? tr("Fewer nights", "Llai o nosweithiau") : tr(`Earlier nights (${earlier})`, `Nosweithiau cynt (${earlier})`);
  };
  if (earlier) foldNights();

  return [
    heading,
    most.length ? [el("h3", {}, tr("Most played", "Yr alawon a chwaraeir amlaf")), mostList, mostFolds ? mostMore : null] : null,
    el("h3", {}, tr("Night by night", "Noson wrth noson")),
    nights,
    earlier ? el("p", { class: "more-list" }, toggle) : null,
  ];
}

// archif/: every session's setlists, the latest first (build_site.py: archive_page).
const onArchive = () => /^archif\/?$/.test(sitePath());
// The pages drawn without tunes.json (start): the archive and a session's (whose setlists
// and sessions.json say all they need, the tunes' names and the map's size).
const withoutTunes = () => onArchive() || addressSession() !== null;
function loadArchive() {
  // On a first visit to the page, already on its way (index.html).
  const early = window.archiveJson;
  window.archiveJson = null;
  state.archive ??= (early ?? fetch("archif/archif.json")).then((answer) => {
    if (!answer.ok) throw new Error(`archif.json: ${answer.status}`);
    return answer.json();
  }).catch((error) => { state.archive = null; throw error; });
  return state.archive;
}

async function renderArchive(main) {
  document.title = tr("Tunes played at sessions · Y Sesiwn", "Alawon a chwaraewyd mewn sesiynau · Y Sesiwn");
  const left = () => !onArchive();
  const heading = el("h1", {}, tr("Tunes played at sessions", "Alawon a chwaraewyd mewn sesiynau"));
  let sessions;
  showLoading(main);
  try { ({ sessions } = await loadArchive()); } catch {
    if (left()) return;
    main.replaceChildren(heading,
      el("p", {}, tr("Couldn't load the tunes played. Check your connection and try again.", "Methu llwytho'r alawon a chwaraewyd. Gwiriwch eich cysylltiad a rhoi cynnig arall arni.")),
      el("button", { type: "button", class: "primary", onclick: () => renderArchive(main) }, tr("Try again", "Rhoi cynnig arall arni")));
    return;
  }
  if (left()) return;
  main.replaceChildren(...[heading,
    el("p", { class: "lead" }, tr("An archive of what's been played at sessions, night by night, as players send it in.",
      "Archif o'r hyn a chwaraewyd mewn sesiynau, noson wrth noson, fel mae chwaraewyr yn ei anfon atom.")),
    sessions.map((s) => el("section", { class: "setlists" }, setlistsParts(s.id, s,
      el("h2", { class: "section-heading" }, el("a", { href: sessionUrl(s), "data-route": true }, sessionTitle(s)))))),
    el("p", {}, tr("Played at a session? Send the tunes from its page, under ", "Wedi chwarae mewn sesiwn? Anfonwch yr alawon o'i thudalen, o dan "),
      el("a", { href: "sesiynau/", "data-route": true }, tr("Active sessions", "Sesiynau cyfredol")), ".")].flat(Infinity));
}

// On a session's own page: its setlists (kept: null if it has none, false if they couldn't
// be loaded), and the way to send a night's.
function fillSetlists(box, session, kept) {
  box.replaceChildren(...[
    kept ? setlistsParts(session.id, kept) : null,
    kept === false ? el("p", { class: "caption" }, tr("Couldn't load the tunes played here. Check your connection and try again.",
      "Methu llwytho'r alawon a chwaraewyd yma. Gwiriwch eich cysylltiad a rhoi cynnig arall arni.")) : null,
    sendSetlistForm(session),
  ].flat(Infinity).filter(Boolean));
}

// Sending the tunes played on a night here: the session goes with them, so they're put with it.
function sendSetlistForm(session) {
  const day = el("input", { type: "date", required: true });
  const tunes = el("textarea", { rows: 6, required: true });
  const place = `${session.venue}, ${tr(session.town, session.town_cy)}`;
  return el("details", { class: "send-setlist" },
    el("summary", {}, tr("Played here? Send us the tunes", "Wedi chwarae yma? Anfonwch yr alawon atom")),
    el("p", { class: "caption" }, tr("They'll go on this page, under the night's date.", "Byddan nhw'n mynd ar y dudalen hon, o dan ddyddiad y noson.")),
    el("p", { class: "caption" }, tr("Or build the night as a set, picking each tune (its version and key) from the site, and send it from the set's page: ",
      "Neu gwnewch set o'r noson, gan ddewis pob alaw (ei fersiwn a'i chywair) o'r wefan, a'i hanfon o dudalen y set: "),
      el("a", { href: "?page=sets", "data-route": true }, tr("My sets", "Fy setiau")), "."),
    emailForm([
      field(tr("The night", "Y noson"), day),
      field(tr("The tunes, in the order they were played", "Yr alawon, yn y drefn y cawson nhw eu chwarae"), tunes,
        tr("One a line, with its key if you know it. Tunes that aren't on Y Sesiwn too.",
          "Un ar bob llinell, gyda'i chywair os ydych chi'n ei wybod. Alawon sydd ddim ar Y Sesiwn hefyd.")),
    ], {
      subject: () => `Y Sesiwn: ${tr("tunes played", "alawon a chwaraewyd")}, ${place}, ${day.value}`,
      body: () => `${tr("Session", "Sesiwn")}: ${session.id}\n${tr("Night", "Noson")}: ${day.value}\n\n${tunes.value.trim()}\n`,
    }));
}

// A tune on a night's page: its name, its opening, and a Play for the whole tune, in the key
// chosen (the one it was played in, at first) and at the tempo chosen (the reader's own for
// it), as many times through as the page says. No more of the music than that, so a night's
// forty tunes don't crowd the page.
function nightTune(item) {
  const versions = state.groups.get(item.tune)?.versions;
  const tune = versions?.find((v) => v.version === item.version) ?? versions?.[0];
  if (!tune) return setlistTune(item);
  const chosen = { key: item.shift ?? 0, bpm: keptSettings(tune).bpm };
  const paper = el("div", { class: "preview-score hide-chords" });
  // (No tempo mark: hidden, it would still leave its space above the notes.)
  const draw = () => drawOpening(paper, transposeAbc(tune, openingAbc(tune).replace(/^Q:.*\n/m, ""), chosen.key));
  const whole = () => ABCJS.renderAbc("*", transposeAbc(tune, setTempo(stripFields(tune.abc, "SZBNAHDTR"), tune.beat, chosen.bpm), chosen.key))[0];
  const key = () => (tune.key ? keyName(tune.key.pitch + chosen.key, tune.key.modeName) : null);
  const label = (playing) => playing ? tr(`Stop ${tune.base}`, `Stopio ${tune.base}`)
    : tr(`Play ${tune.base}${key() ? ` in ${key()}` : ""}`, `Chwarae ${tune.base}${key() ? ` yn ${key()}` : ""}`);
  const play = playButton(whole, label, tune, () => state.practice.timesThrough || Infinity);
  // A change stops it (it would carry on as it was): Play again plays it as it is now.
  const change = (what) => (e) => {
    chosen[what] = +e.target.value;
    if (play.dataset.playing === "true") state.keyNote?.stop();
    if (what === "key") { draw(); play.setAttribute("aria-label", label(false)); }
  };
  const id = `night-${tune.slug}-${Math.random().toString(36).slice(2, 7)}`;
  const control = (name, label, input) => el("span", { class: "control" }, el("label", { for: `${id}-${name}` }, label), input);
  const box = el("div", { class: "night-tune" },
    el("div", { class: "night-tune-head" }, setlistTune(item), play),
    paper,
    el("div", { class: "night-tune-controls" },
      control("key", tr("Key", "Cywair"), el("select", { id: `${id}-key`, onchange: change("key") }, keyOptions(tune, chosen.key))),
      control("bpm", tr("Tempo", "Tempo"), el("input", { id: `${id}-bpm`, type: "number", min: MIN_BPM, max: MAX_BPM, step: 1, value: chosen.bpm,
        inputmode: "numeric", onchange: (e) => {
          e.target.value = Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(+e.target.value || tune.bpm)));
          change("bpm")(e);
        } }))));
  // Drawn when it's about to be seen: a night can have forty or more.
  const seen = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) { seen.disconnect(); draw(); }
  }, { rootMargin: "600px" });
  seen.observe(paper);
  return box;
}

// On a set's page: sending it as the tunes played on a night at a session, for a setlist. The
// set's link says each tune's version and key exactly, so it goes in the email with the
// session and the night.
function sendSetAsNight(link, list) {
  const session = el("select", { required: true }, el("option", { value: "" }, tr("Loading the sessions…", "Yn llwytho'r sesiynau…")));
  const day = el("input", { type: "date", required: true });
  const more = el("textarea", { rows: 3 });
  const box = el("details", { class: "send-setlist" },
    el("summary", {}, tr("Played these at a session? Send them as that night's tunes", "Wedi chwarae'r rhain mewn sesiwn? Anfonwch nhw fel alawon y noson")),
    el("p", { class: "caption" }, tr("They'll go on the session's page, under the night's date, with each tune in its version and key here.",
      "Byddan nhw'n mynd ar dudalen y sesiwn, o dan ddyddiad y noson, gyda phob alaw yn ei fersiwn a'i chywair yma.")),
    emailForm([
      field(tr("The session", "Y sesiwn"), session),
      field(tr("The night", "Y noson"), day),
      field(tr("Anything else (optional)", "Unrhyw beth arall (dewisol)"), more, tr("A session that isn't listed, say: where and when.", "Sesiwn sydd ddim ar y rhestr, er enghraifft: ble a phryd.")),
    ], {
      subject: () => `Y Sesiwn: ${tr("tunes played", "alawon a chwaraewyd")}, ${session.selectedOptions[0]?.textContent ?? ""}, ${day.value}`,
      body: () => `${tr("Session", "Sesiwn")}: ${session.value}\n${tr("Night", "Noson")}: ${day.value}\n\n${link()}\n\n${list()}\n`
        + (more.value.trim() ? `\n${more.value.trim()}\n` : ""),
    }));
  // The sessions, by town (only once it's opened: most sets are never sent).
  box.addEventListener("toggle", () => {
    if (!box.open || session.options.length > 1) return;
    loadSessions().then(({ sessions }) => {
      session.replaceChildren(el("option", { value: "" }, tr("Choose the session", "Dewiswch y sesiwn")),
        ...[...sessions].sort((a, b) => sessionTitle(a).localeCompare(sessionTitle(b)))
          .map((s) => el("option", { value: s.id }, sessionTitle(s))),
        el("option", { value: "other" }, tr("Another session (say which below)", "Sesiwn arall (dywedwch pa un isod)")));
    }, () => session.replaceChildren(el("option", { value: "other" }, tr("Couldn't load the sessions: say which below", "Methu llwytho'r sesiynau: dywedwch pa un isod"))));
  });
  return box;
}

// A night's own page (sesiynau/<id>/<date>/): the tunes played, in order, and the way back
// to the session (with its other nights).
async function renderSetlist(main, id, day) {
  const left = () => addressSetlist()?.id !== id || addressSetlist()?.day !== day;
  let sessions, kept;
  showLoading(main);
  try { [{ sessions }, kept] = await Promise.all([loadSessions(), loadSetlists(id)]); } catch {
    if (left()) return;
    main.replaceChildren(el("h1", {}, tr("Tunes played", "Alawon a chwaraewyd")),
      el("p", {}, tr("Couldn't load the tunes played. Check your connection and try again.", "Methu llwytho'r alawon a chwaraewyd. Gwiriwch eich cysylltiad a rhoi cynnig arall arni.")),
      el("button", { type: "button", class: "primary", onclick: () => renderSetlist(main, id, day) }, tr("Try again", "Rhoi cynnig arall arni")));
    return;
  }
  if (left()) return;
  const session = sessions.find((s) => s.id === id) ?? kept?.session;
  const night = kept?.setlists.find((n) => n.date === day);
  if (!session || !night) {
    document.title = tr("Not found · Y Sesiwn", "Heb ei chanfod · Y Sesiwn");
    main.replaceChildren(el("h1", {}, tr("No tunes from that night", "Dim alawon o'r noson honno")), emptyArt("crwth"),
      el("p", { class: "lead" }, tr("Nobody has sent the tunes played that night.", "Does neb wedi anfon yr alawon a chwaraewyd y noson honno.")),
      el("p", {}, session ? el("a", { href: sessionUrl(session), "data-route": true }, sessionTitle(session))
        : el("a", { href: "sesiynau/", "data-route": true }, tr("All sessions, on a map", "Pob sesiwn, ar fap"))));
    return;
  }
  const title = sessionTitle(session);
  const when = nightLabel(day);
  document.title = `${when} · ${title} · Y Sesiwn`;
  const shareStatus = el("p", { class: "caption share-status", "aria-live": "polite" });
  const share = shareMenu(`share-setlist-${id}-${day}`, () => `${title}, ${nightLabel(day)}`, () => `https://ysesiwn.cymru/${setlistUrl(id, day)}`,
    shareStatus, { qrNote: () => tr("Scan with a phone's camera to open these tunes.", "Sganiwch gyda chamera ffôn i agor yr alawon hyn.") });
  main.replaceChildren(
    el("h1", {}, tr(`Tunes played on ${when}`, `Alawon a chwaraewyd ar ${when.replace(/^Dydd/, "ddydd")}`)),
    el("p", { class: "lead" }, tr("At ", "Yn "), el("a", { href: sessionUrl(session), "data-route": true }, title)),
    // How many times each tune plays, for them all (and kept on this device): a tune playing takes it up at its end.
    el("p", { class: "times-through control" }, el("label", { for: "times-through" }, tr("Play each tune", "Chwarae pob alaw")),
      el("select", { id: "times-through", onchange: (e) => { state.practice.timesThrough = +e.target.value; savePractice(); } },
        TIMES_THROUGH.map((n) => el("option", { value: n, selected: n === state.practice.timesThrough },
          { 1: tr("Once", "Unwaith"), 2: tr("Twice", "Ddwywaith"), 3: tr("3 times", "Deirgwaith"), 0: tr("Until stopped", "Nes ei stopio") }[n])))),
    el("ol", { class: "setlist" }, night.tunes.map((tune) => el("li", {}, nightTune(tune)))),
    el("div", { class: "session-links" }, share), shareStatus,
    el("p", {}, el("a", { href: sessionUrl(session), "data-route": true }, tr("Other nights here, and the tunes played most", "Nosweithiau eraill yma, a'r alawon a chwaraeir amlaf"))));
}

// ---- Installing the app ---------------------------------------------------------------
// Chrome and Edge (Android and desktop) say when the site can be installed, and let
// our own button open their install dialog. iPhones and iPads don't: there it's
// Share, then Add to Home Screen. Other browsers have it in their menu.

let installPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();  // no mini-infobar; our button asks instead
  installPrompt = event;
  refreshOfflineCards();
});
window.addEventListener("appinstalled", () => { installPrompt = null; askWorker("save-sounds"); refreshOfflineCards(); });

// A message for the service worker (sw.js), once it's running.
function askWorker(message) {
  navigator.serviceWorker?.ready.then((registration) => registration.active?.postMessage(message));
}

const isInstalled = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);  // iPadOS says it's a Mac
const isPhone = () => isApple() || /Android|Mobi/.test(navigator.userAgent);  // phones and tablets
const isFirefox = () => /Firefox\//.test(navigator.userAgent);
const isMacSafari = () => /Macintosh/.test(navigator.userAgent) && /Version\/[\d.]+ Safari\//.test(navigator.userAgent)
  && !/Chrome|Chromium|Edg\//.test(navigator.userAgent) && !isApple();

// Browsers' own menus are rarely in Welsh, so their names stay in English.
const ui = (text) => el("strong", { lang: "en" }, text);

// Something done ("Link copied"): the drawn tick (style.css), then the words.
// Someone who plays tune after tune with the music alone reads it: at the third, the holes or
// tabs have had their answer (tabKnown), as if Just the music had been chosen, and aren't
// offered again. Each tune counts once while the site is open.
const HEARD_ENOUGH = 3;
const heardAlone = new WeakSet();
function heardWithTheMusic(tune) {
  if (state.practice.tabKnown || state.practice.tab !== "none" || heardAlone.has(tune)) return;
  heardAlone.add(tune);
  state.practice.heard += 1;
  if (state.practice.heard >= HEARD_ENOUGH) state.practice.tabKnown = true;
  savePractice();
}

const doneText = (text) => [el("span", { class: "tick-icon", "aria-hidden": "true" }), text];

// Safari's Share button, drawn; its name follows it in words, so a screen reader hears that alone.
const SHARE_ICON = () => svg("svg", { viewBox: "0 0 24 24", class: "share-icon", "aria-hidden": "true" },
  svg("path", { d: "M12 3v12M7.5 7.5 12 3l4.5 4.5M7 10.5H5.5v10h13v-10H17", fill: "none",
    stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round" }));

function offlineCard({ full = false } = {}) {
  const card = el("section", { class: `offline-card${full ? " full" : ""}` });
  fillOfflineCard(card);
  return card;
}

function refreshOfflineCards() {
  document.querySelectorAll(".offline-card").forEach(fillOfflineCard);
  document.querySelectorAll(".sound-note").forEach(fillSoundNote);
}

// Under a tune's player, where it matters at the session: with no signal and the piano's
// notes not all saved yet (nothing played on this device before, or the browser saving
// data), a quiet line says what will still sound. Otherwise nothing: once something has
// been played, every note is saved by itself (saveAllSounds).
function soundNote() {
  const note = el("p", { class: "caption sound-note", "aria-live": "polite" });
  fillSoundNote(note);
  return note;
}

// "Save them now": all the piano's notes, for playing with no signal, on the offline page
// (for someone who hasn't played anything yet, or whose browser is saving data).
function saveSoundsButton(label = tr("Save them now", "Eu cadw nawr")) {
  return el("button", { type: "button", class: "save-sounds", onclick: () => {
    state.savingSounds = true;
    askWorker("save-sounds");
    refreshOfflineCards();
  } }, label);
}

function fillSoundNote(note) {
  const { saved, total } = state.sounds ?? {};
  // No signal only once a real request has failed (checkSignal): the browser's own word
  // for it (navigator.onLine) can be wrong, as in an app's own browser opened from a link
  // (Facebook, WhatsApp…), which can say offline with a signal. Play is never disabled
  // for it: pressed with a signal after all, it fetches the notes it needs.
  const offline = state.offlineReady && state.noSignal;
  if (offline && saved === 0) {
    note.replaceChildren(tr("No signal, and no piano sounds on this device yet: playing needs a signal the first time. After that, every tune plays anywhere.",
      "Dim signal, a dim synau piano ar y ddyfais hon eto: mae angen signal i chwarae y tro cyntaf. Wedi hynny, mae pob alaw'n chwarae yn unrhyw le."));
  } else if (offline && saved < total) {
    note.replaceChildren(tr("No signal: notes you've played before will sound. The rest are saved next time you play with a signal.",
      "Dim signal: bydd y nodau rydych chi wedi'u chwarae o'r blaen yn canu. Caiff y gweddill eu cadw y tro nesaf y byddwch chi'n chwarae gyda signal."));
  } else note.replaceChildren();
  note.hidden = !note.childNodes.length;
}

// Whether there's a signal, asked of the network itself when the browser says there's
// none: a HEAD request, which the worker leaves to the network (sw.js answers only GETs),
// and no-store, so no copy answers it either. Got through: a signal after all, so the
// piano's notes can be saved as usual.
let signalChecks = 0;
function checkSignal() {
  if (navigator.onLine) {
    state.noSignal = false;
    refreshOfflineCards();
    return;
  }
  const check = ++signalChecks;
  fetch("sw.js", { method: "HEAD", cache: "no-store" }).then((answer) => answer.ok, () => false).then((ok) => {
    if (check !== signalChecks) return;  // an older check, answered late
    state.noSignal = !ok;
    if (ok && state.offlineReady) askWorker(saveAllSounds() ? "save-sounds" : "sounds?");
    refreshOfflineCards();
  });
}
window.addEventListener("online", checkSignal);
window.addEventListener("offline", checkSignal);

function fillOfflineCard(card) {
  const full = card.classList.contains("full");
  const { saved, total } = state.sounds ?? {};
  const status = !("serviceWorker" in navigator) ? null
    : state.offlineFailed ? el("p", { class: "status" }, tr("Couldn't save a copy for offline use this time: it will try again the next time you open the site with a signal.",
      "Methu cadw copi i'w ddefnyddio all-lein y tro hwn: bydd yn rhoi cynnig arall arni y tro nesaf y byddwch chi'n agor y wefan gyda signal."))
    : !state.offlineReady ? el("p", { class: "status" }, tr("Saving a copy for offline use…", "Wrthi'n cadw copi i'w ddefnyddio all-lein…"))
    // The piano sounds are saved by themselves once something is played; the offline page
    // can save them now (nothing played yet, or the browser saving data).
    : saved < total && state.savingSounds ? el("p", { class: "status" },
      doneText(tr("Every tune is saved on this device. Saving the piano sounds too (2 MB)…",
        "Mae pob alaw wedi'i chadw ar y ddyfais hon. Wrthi'n cadw synau'r piano hefyd (2 MB)…")))
    : saved < total && full ? el("p", { class: "status" },
      doneText(tr("Every tune is saved on this device. To play them back with no signal, save the piano sounds too (2 MB): ",
        "Mae pob alaw wedi'i chadw ar y ddyfais hon. I'w chwarae heb signal, cadwch synau'r piano hefyd (2 MB): ")),
      saveSoundsButton())
    // …and before a session, they can be had now, if asked for (nothing is downloaded unasked)
    : saved < total ? el("p", { class: "status" },
      doneText(tr("Every tune is saved on this device. The piano sounds for playing them are saved once you've played one, or now, before a session (2 MB): ",
        "Mae pob alaw wedi'i chadw ar y ddyfais hon. Caiff synau'r piano eu cadw unwaith y byddwch chi wedi chwarae un, neu nawr, cyn sesiwn (2 MB): ")),
      saveSoundsButton())
    : el("p", { class: "status" }, doneText(tr("Saved on this device: works without a signal", "Wedi'i chadw ar y ddyfais hon: mae'n gweithio heb signal")));
  // Already opened as an app: nothing to advertise on the home page.
  card.hidden = isInstalled() && !full;
  let how;
  if (isInstalled()) {
    how = el("p", {}, tr("You're using the app. Every tune, the playback and the map work offline.",
      "Rydych chi'n defnyddio'r ap. Mae pob alaw, y chwarae a'r map yn gweithio all-lein."));
  } else if (installPrompt) {
    how = el("button", { type: "button", class: "primary", onclick: async () => {
      installPrompt.prompt();
      await installPrompt.userChoice;
      installPrompt = null;
      refreshOfflineCards();
    } }, tr("Install the app", "Gosod yr ap"));
  } else if (isApple()) {
    how = el("ol", { class: "steps" },
      el("li", {}, tr("Tap ", "Tapiwch "), SHARE_ICON(), " ", ui("Share"),
        tr(" (at the bottom in Safari, or by the address bar).", " (ar y gwaelod yn Safari, neu wrth y bar cyfeiriad).")),
      el("li", {}, tr("Choose ", "Dewiswch "), ui("Add to Home Screen"), "."),
      el("li", {}, tr("Open Y Sesiwn from your home screen once while you have signal, so it can save its copy.",
        "Agorwch Y Sesiwn o'ch sgrin gartref unwaith tra bod gennych signal, er mwyn iddi gadw ei chopi.")));
  } else if (isPhone()) {
    how = el("p", {}, tr("In your browser's menu (", "Yn newislen eich porwr ("), el("strong", {}, "⋮"),
      tr("), choose ", "), dewiswch "), ui("Install app"), tr(" or ", " neu "), ui("Add to Home screen"), ".");
  } else if (isMacSafari()) {
    how = el("p", {}, tr("In Safari's menu bar, choose ", "Ym mar dewislen Safari, dewiswch "), ui("File → Add to Dock"),
      tr(" (macOS Sonoma or later). Y Sesiwn then opens from the Dock in its own window.",
        " (macOS Sonoma neu'n ddiweddarach). Wedyn mae'r Sesiwn yn agor o'r Doc yn ei ffenest ei hun."));
  } else if (isFirefox()) {
    how = el("p", {}, tr("Firefox can't install websites as apps, but you don't need to: once it's loaded, Y Sesiwn "
      + "works offline in this browser too. For an app with its own window, open it in Chrome, Edge or Safari.",
      "Ni all Firefox osod gwefannau fel apiau, ond does dim angen: unwaith y bydd wedi llwytho, mae'r Sesiwn yn "
      + "gweithio all-lein yn y porwr hwn hefyd. Am ap yn ei ffenest ei hun, agorwch hi yn Chrome, Edge neu Safari."));
  } else if (!full) {
    // Chrome or Edge on a computer when the browser doesn't offer our button (e.g. it's
    // already installed, or hasn't decided yet). The offline page's list says the same.
    how = el("p", {}, tr("Click the install icon at the right-hand end of the address bar, or open the browser's menu and look for ",
      "Cliciwch yr eicon gosod ym mhen draw'r bar cyfeiriad ar y dde, neu agorwch ddewislen y porwr a chwiliwch am "),
      ui("Install Y Sesiwn"), tr(" (in Chrome under ", " (yn Chrome o dan "), ui("Cast, save and share"),
      tr(", in Edge under ", ", yn Edge o dan "), ui("Apps"),
      tr("). It then opens in its own window, like any other program.", "). Wedyn mae'n agor yn ei ffenest ei hun, fel unrhyw raglen arall."));
  }
  card.replaceChildren(...[
    el("h2", {}, tr("Take it to the session", "Ewch â hi i'r sesiwn")),
    el("p", {}, isPhone() || isInstalled()
      ? tr("Add it to your home screen and every tune works in the pub, even with no signal.",
        "Ychwanegwch hi at eich sgrin gartref ac mae pob alaw'n gweithio yn y dafarn, hyd yn oed heb signal.")
      : tr("Install it and every tune works with no internet, like an app. On a phone, add it to your home screen.",
        "Gosodwch hi ac mae pob alaw'n gweithio heb y rhyngrwyd, fel ap. Ar ffôn, ychwanegwch hi at eich sgrin gartref.")),
    // The home page's card keeps to the browser's own install button; the steps are on the offline page.
    (full || installPrompt) && how ? how : null, status,
    full ? null : el("p", { class: "more" }, el("a", { href: pageUrl("offline"), "data-route": true },
      tr("How to install it and use it offline", "Sut i'w gosod a'i defnyddio all-lein"))),
  ].filter(Boolean));
}

function renderOffline(main) {
  document.title = tr("Use it offline · Y Sesiwn", "Defnyddio all-lein · Y Sesiwn");
  const b = (text) => el("strong", {}, text);
  if (state.lang === "cy") {
    main.replaceChildren(
      el("h1", {}, "Defnyddio'r Sesiwn all-lein"),
      el("div", { class: "guide" },
        offlineCard({ full: true }),
        el("h2", {}, "Ar ffôn neu dabled"),
        el("ul", {},
          el("li", {}, b("iPhone neu iPad"), ": yn Safari (neu Chrome), ", ui("Share → Add to Home Screen"),
            "; yna agorwch hi o'r sgrin gartref unwaith tra bod gennych signal, i gadw ei chopi ei hun."),
          el("li", {}, b("Android"), ": dewislen y porwr (⋮) → ", ui("Install app"), " neu ", ui("Add to Home screen"), ".")),
        el("h2", {}, "Ar gyfrifiadur"),
        el("ul", {},
          el("li", {}, b("Chrome neu Edge"), " (Windows, Mac, Linux): yr eicon gosod ym mhen draw'r bar cyfeiriad ar y dde."),
          el("li", {}, b("Safari ar Mac"), ": ", ui("File → Add to Dock"), " (macOS Sonoma neu'n ddiweddarach)."),
          el("li", {}, b("Firefox"), ": all e ddim gosod gwefannau fel apiau, ond mae'r Sesiwn yn dal i weithio all-lein yn y porwr unwaith y bydd wedi llwytho.")),
        el("h2", {}, "Sut mae'n gweithio"),
        el("p", {}, "Mae'ch porwr yn cadw copi o'r wefan, fel y mae'n ei wneud gyda thudalennau rydych chi wedi ymweld â nhw, ",
          "felly mae'r alawon, y map a'r tudalennau hyn yn dal i agor pan fyddwch chi all-lein. Pan fydd alawon yn cael ",
          "eu hychwanegu neu eu cywiro, fe'u cewch chi y tro nesaf y byddwch chi ar-lein."),
        el("p", {}, "Mae'n cymryd tua 1 MB. Unwaith y byddwch chi wedi chwarae rhywbeth, mae synau'r piano'n cael eu cadw hefyd ",
          "(2 MB), oni bai bod eich porwr yn arbed data: yna pwyswch ", b("Eu cadw nawr"), " uchod."),
        el("p", {}, "I'w dynnu, cliriwch ddata'r wefan hon yn eich porwr, fel y byddech chi'n clirio'i chwcis: cliciwch yr eicon ",
          "ar ochr chwith y bar cyfeiriad, neu edrychwch yng ngosodiadau preifatrwydd eich porwr.")));
    return;
  }
  main.replaceChildren(
    el("h1", {}, "Use Y Sesiwn offline"),
    el("div", { class: "guide" },
      offlineCard({ full: true }),
      el("h2", {}, "On a phone or tablet"),
      el("ul", {},
        el("li", {}, b("iPhone or iPad"), ": in Safari (or Chrome), ", b("Share → Add to Home Screen"),
          "; then open it from your home screen once while you have signal, so it keeps its own copy."),
        el("li", {}, b("Android"), ": the browser's menu (⋮) → ", b("Install app"), " or ", b("Add to Home screen"), ".")),
      el("h2", {}, "On a computer"),
      el("ul", {},
        el("li", {}, b("Chrome or Edge"), " (Windows, Mac, Linux): the install icon at the right-hand end of the address bar."),
        el("li", {}, b("Safari on a Mac"), ": ", b("File → Add to Dock"), " (macOS Sonoma or later)."),
        el("li", {}, b("Firefox"), ": it can't install websites as apps, but Y Sesiwn still works offline in the browser once it's loaded.")),
      el("h2", {}, "How it works"),
      el("p", {}, "Your browser keeps a copy of the site, as it does for pages you've visited, so the tunes, the ",
        "map and these pages still open when you're offline. When tunes are added or corrected, you get them ",
        "next time you're online."),
      el("p", {}, "It takes about 1 MB. Once you've played something, the piano sounds are kept too (2 MB), ",
        "unless your browser is saving data: then press ", b("Save them now"), " above."),
      el("p", {}, "To remove it, clear this site's data in your browser, as you would its cookies: click the icon ",
        "at the left of the address bar, or look in your browser's privacy settings.")));
}

// ---- Sets: tunes to play together, kept in the link --------------------------------------
// A set lives in its address: ?set=5A3V~g0b&n=Nos%20Iau. Each tune is its code from
// build_site.py: its number (tune_numbers.json, which never changes) in two characters
// of base 62, or "-" and three past 3,844 tunes, or, for a tune without a number yet,
// "." and its five-character short_id. "~" and a letter after one moves it (a -5 … l +6
// semitones; f would be none). A 100-tune set is a link of about 300 characters. Older
// links (?page=set&s=<short_id>.<short_id>~2&name=…) still open, in the new form.
// Your own sets are also kept in this browser (localStorage), with &my=<id> in their
// address; nothing is sent anywhere, and a shared link is the set itself.

const KEY_LETTERS = "abcdefghijkl";  // -5 … +6 semitones

const encodeSet = (items) => items.map(({ tune, key }) => tune.code + (key ? `~${KEY_LETTERS[key + 5]}` : "")).join("");

// One tune in a set's code: its code, and the key it's in (if moved).
const SET_ITEM = /(\.[0-9a-z]{5}|-[0-9A-Za-z]{3}|[0-9A-Za-z]{2})(?:~([a-l]))?/g;

function decodeSet(text) {
  const items = [];
  let missing = 0;
  const codes = state.byCode;
  for (const m of (text ?? "").matchAll(SET_ITEM)) {
    // A tune without a number when the link was made may have one now: its short_id still finds it.
    const tune = codes.get(m[1]) ?? (m[1][0] === "." ? state.byId.get(m[1].slice(1)) : null);
    if (tune) items.push({ tune, key: m[2] ? KEY_LETTERS.indexOf(m[2]) - 5 : 0 });
    else missing++;
  }
  // Anything left over isn't a tune's code: a link cut short or mistyped (?set=0, ?set=00~z).
  const unread = (text ?? "").replace(SET_ITEM, "") !== "";
  return { items, missing, unread };
}

// The first form of set links, and of the sets kept in browsers: short_ids with dots.
function decodeLegacy(text) {
  const items = [];
  let missing = 0;
  for (const part of (text ?? "").split(".").filter(Boolean)) {
    const [id, key] = part.split("~");
    const tune = state.byId.get(id);
    if (tune) items.push({ tune, key: Math.max(-5, Math.min(6, Number(key) || 0)) });
    else missing++;
  }
  return { items, missing };
}

function setUrl(items, name, my = null) {
  let url = `?set=${encodeSet(items)}`;
  if (name) url += `&n=${encodeURIComponent(name)}`;
  if (my) url += `&my=${my}`;
  return url;
}

function loadSets() {
  let sets;
  try { sets = JSON.parse(localStorage.getItem("sets")); } catch { return []; }
  // Anything that isn't a set (edited by hand, an old bug) is left out, not let break the page.
  if (!Array.isArray(sets)) return [];
  sets = sets.filter((set) => typeof set?.id === "string" && (typeof set.c === "string" || typeof set.s === "string"));
  for (const set of sets) if (typeof set.name !== "string" || !set.name) set.name = defaultSetName();
  let changed = false;
  for (const set of sets) {  // kept in the first form: convert, once
    if (set.c == null) { set.c = encodeSet(decodeLegacy(set.s).items); delete set.s; changed = true; }
  }
  if (changed) saveSets(sets);
  return sets;
}
// Whether they were kept: a private window, or a browser out of space, may not let them be.
function saveSets(sets) {
  try { localStorage.setItem("sets", JSON.stringify(sets)); } catch { return false; }
  keepStorage();
  return true;
}
const notKept = () => tr("Not saved: this browser isn't letting the site keep anything (a private window, or out of space). ",
  "Heb ei gadw: dyw'r porwr hwn ddim yn gadael i'r wefan gadw dim (ffenest breifat, neu dim lle ar ôl). ");
// Browsers may clear what a site keeps when space runs short (and Safari after a week
// without a visit); asking to keep it helps where it's granted without a question.
// Firefox would ask with a pop-up, so it isn't asked there: the links are the backup.
function keepStorage() {
  if (state.askedToKeep || /Firefox\//.test(navigator.userAgent)) return;
  state.askedToKeep = true;
  navigator.storage?.persist?.().catch(() => {});
}
function currentSetId() {
  try { return localStorage.getItem("currentSet"); } catch { return null; }
}
function setCurrentSet(id) {
  try { localStorage.setItem("currentSet", id); } catch {}
}
const newSetId = () => Math.random().toString(36).slice(2, 8);
const defaultSetName = () => tr("My set", "Fy set");
// How many tunes a set has, counting any not loaded yet (or gone) too.
const setSize = (set) => { const { items, missing } = decodeSet(set.c); return items.length + missing; };
const tuneCount = (n) => tr(`${n} tune${n === 1 ? "" : "s"}`, `${n} alaw`);
// The count kept on one line: "(2 tunes)", never "(2" and "tunes)"
const countText = (text) => el("span", { class: "nowrap" }, text);

// Whether a set has this tune (this version), read from the set's code as it is: a tune's
// page may not have every other tune's code yet. A set made before the tune had a number
// has its short_id instead.
const isTune = (tune, code) => code === tune.code || code === `.${tune.id}`;
const setHasTune = (set, tune) => [...set.c.matchAll(SET_ITEM)].some((m) => isTune(tune, m[1]));
const withoutTune = (c, tune) => [...c.matchAll(SET_ITEM)].filter((m) => !isTune(tune, m[1])).map((m) => m[0]).join("");
const mySetLink = (set) => el("a", { href: `?set=${set.c}&n=${encodeURIComponent(set.name)}&my=${set.id}`, "data-route": true }, set.name);
const drawnIcon = (name) => el("span", { class: `${name}-icon`, "aria-hidden": "true" });

// The tune page's button: adds this version, in the key chosen, to the set you're building.
// Once there's a set, it opens to the list of them (a teacher's, one per class), the last
// added to first, and a new one. The sets that have the tune already are ticked, and
// choosing one of those takes it out, so no set has it twice by mistake. A new set is
// named first ("Tuesday at the Ship"), the name offered ready to type over; Enter keeps
// it. Under the row: the sets it's in.
function addToSetButton(tune, settings) {
  const status = el("p", { class: "caption add-status", "aria-live": "polite" });
  const showIn = () => {
    const sets = loadSets().filter((set) => setHasTune(set, tune));
    status.replaceChildren(...(sets.length ? [drawnIcon("tick"),
      sets.length === 1 ? tr("In your set ", "Yn eich set ") : tr("In your sets ", "Yn eich setiau "),
      ...sets.flatMap((set, i) => [i ? ", " : "", mySetLink(set)])] : []));
  };
  let naming = false;
  // Focus goes back to the button for a keyboard, which would lose it with the list
  // redrawn; not after a tap, where it would only leave a ring that looks stuck.
  const redraw = (focus = false) => {
    wrap.replaceChildren(...[control(), naming ? namer() : null, status].filter(Boolean));
    if (naming) wrap.querySelector(".set-namer input").select();
    else if (focus) wrap.querySelector("button").focus();
  };
  const byKeyboard = (e) => e?.detail === 0;  // a click from Enter or space
  const add = (set, sets) => {
    setCurrentSet(set.id);
    // Added to the end of its code as it is: a tune's page may not have every other tune's
    // code yet (it loads with only its own), and decoding would drop the ones it hasn't.
    set.c += encodeSet([{ tune, key: settings.transpose }]);
    set.updated = Date.now();
    if (!saveSets(sets)) {  // the set's link has it, with the tune in (as its code is: see above)
      status.replaceChildren(notKept(), el("a", { href: `?set=${set.c}&n=${encodeURIComponent(set.name)}`, "data-route": true },
        tr("Open the set's link", "Agor dolen y set")));
      return;
    }
    // In the key it went in, which may not be the written one: "Added to Tuesday at the Ship in A major"
    const key = tune.key ? keyName(tune.key.pitch + settings.transpose, tune.key.modeName) : null;
    status.replaceChildren(drawnIcon("tick"),
      tr(`Added to ${set.name}${key ? ` in ${key}` : ""} `, `Wedi'i hychwanegu at ${set.name}${key ? ` yn ${key}` : ""} `),
      countText(`(${tuneCount(setSize(set))})`), " · ",
      el("a", { href: mySetLink(set).href, "data-route": true }, tr("see the set", "gweld y set")));
  };
  const choose = (id, e) => {
    const sets = loadSets();
    const set = sets.find((x) => x.id === id);
    if (!set) { naming = true; status.replaceChildren(); redraw(); return; }  // a new one: its name first
    if (setHasTune(set, tune)) {  // ticked: take it out (and it can be put back)
      const before = set.c;
      set.c = withoutTune(set.c, tune);
      set.updated = Date.now();
      if (!saveSets(sets)) { status.replaceChildren(notKept()); redraw(byKeyboard(e)); return; }
      status.replaceChildren(tr(`Taken out of ${set.name}. `, `Wedi'i thynnu o ${set.name}. `),
        el("button", { type: "button", class: "link-button", onclick: (e) => {
          const again = loadSets();
          const back = again.find((x) => x.id === set.id);
          if (back) { back.c = before; back.updated = Date.now(); saveSets(again); }
          showIn();
          redraw(byKeyboard(e));
        } }, tr("Undo", "Dadwneud")));
      redraw(byKeyboard(e));
      return;
    }
    add(set, sets);
    redraw(byKeyboard(e));  // the list, now with this set (first)
  };
  // The new set's name: offered as "My set" (or "My set 2", the first not taken), selected,
  // so typing replaces it. A name another set has already isn't used twice: that set is offered instead.
  const namer = () => {
    const sets = loadSets();
    const taken = (name) => sets.find((set) => set.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    let offered = defaultSetName();
    for (let n = 2; taken(offered); n++) offered = `${defaultSetName()} ${n}`;
    const id = `set-namer-${tune.slug}`;
    const hint = el("p", { class: "caption set-namer-hint", "aria-live": "polite" });
    const input = el("input", { type: "text", id, value: offered, maxlength: 60, autocomplete: "off", spellcheck: "false",
      enterkeyhint: "done", "aria-describedby": `${id}-hint`, oninput: () => hint.replaceChildren() });
    hint.id = `${id}-hint`;
    return el("form", { class: "set-namer",
      onkeydown: (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(e); } },
      onsubmit: (e) => {
        e.preventDefault();
        const name = input.value.replace(/\s+/g, " ").trim() || offered;
        const same = taken(name);
        if (same) {
          hint.replaceChildren(...(setHasTune(same, tune)
            ? [tr(`${same.name} has this tune already: give the new set another name.`,
                `Mae'r alaw hon yn ${same.name} yn barod: rhowch enw arall i'r set newydd.`)]
            : [tr(`You have a set called ${same.name} already. `, `Mae gennych set o'r enw ${same.name} yn barod. `),
                el("button", { type: "button", class: "link-button", onclick: (e) => { naming = false; choose(same.id, e); } },
                  tr(`Add it to ${same.name}`, `Ei hychwanegu at ${same.name}`))]));
          input.focus();
          return;
        }
        const set = { id: newSetId(), name, c: "" };
        const all = loadSets();
        all.push(set);
        naming = false;
        add(set, all);
        redraw(true);
      } },
      el("label", { for: id }, tr("Name the new set", "Enw'r set newydd")),
      el("span", { class: "set-namer-row" }, input,
        el("button", { class: "primary" }, tr("Make the set", "Creu'r set")),
        el("button", { type: "button", onclick: cancel }, tr("Cancel", "Canslo"))),
      hint);
  };
  const control = () => {
    const sets = loadSets();
    const label = tr("Add to set", "Ychwanegu at set");
    if (!sets.length) {
      return el("button", { type: "button", class: "add-to-set", "aria-expanded": String(naming), onclick: (e) => (naming ? cancel(e) : choose(null, e)) }, label);
    }
    const current = currentSetId();
    sets.sort((a, b) => (b.id === current) - (a.id === current) || (b.updated ?? 0) - (a.updated ?? 0));
    const ticked = sets.some((set) => setHasTune(set, tune));
    return dropMenu(`set-menu-${tune.slug}`, [label], [
      ...sets.map((set) => {
        const has = setHasTune(set, tune);
        // With any ticked, the rest leave the tick's room, so the names line up. Its count
        // (and, ticked, what choosing it does) on a line of its own under the name, so a long
        // name doesn't strand a "·"; a screen reader hears what it does first.
        const size = tuneCount(setSize(set));
        return el("button", { type: "button", class: ticked ? (has ? "has-tune" : "ticks") : null, onclick: (e) => choose(set.id, e),
          "aria-label": has ? tr(`Take it out of ${set.name} (${size})`, `Ei thynnu allan o ${set.name} (${size})`) : null },
          has ? drawnIcon("tick") : null, el("span", { class: "set-choice" }, set.name,
            el("span", { class: "caption" }, countText(size), has ? tr(" · take it out", " · ei thynnu allan") : "")));
      }),
      el("button", { type: "button", class: "menu-sep", onclick: (e) => choose(null, e) }, drawnIcon("plus"), tr("A new set", "Set newydd"))],
    "add-to-set");
  };
  // Not making a new set after all (Cancel, Esc, or the first Add to set pressed again).
  const cancel = (e) => { naming = false; showIn(); redraw(byKeyboard(e)); };
  showIn();
  const wrap = el("span", { class: "add-to-set-wrap" }, control(), status);
  return wrap;
}

// ?page=sets: the sets kept in this browser.
function renderSets(main) {
  document.title = tr("My sets · Y Sesiwn", "Fy setiau · Y Sesiwn");
  // A set deleted here, until the page is left: "Deleted “My set”. Undo"
  let deleted = null;
  const draw = () => {
    const sets = loadSets().sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
    const list = sets.length
      ? el("ul", { class: "set-list-mine" }, sets.map((set) => {
          const { items } = decodeSet(set.c);
          return el("li", {},
            el("a", { href: setUrl(items, set.name, set.id), "data-route": true, onclick: () => setCurrentSet(set.id) }, set.name),
            el("span", { class: "caption" }, ` · ${tuneCount(items.length)}`),
            el("button", { type: "button", class: "link-button", "aria-label": tr(`Delete ${set.name}`, `Dileu ${set.name}`), onclick: () => {
              deleted = { set, current: set.id === currentSetId() };
              saveSets(loadSets().filter((x) => x.id !== set.id));
              draw();
              main.querySelector(".set-undo button")?.focus();
            } }, tr("Delete", "Dileu")));
        }))
      : el("div", {}, emptyArt("lovespoon"), el("p", {}, tr("No sets yet. Open a tune and press Add to set, or start one here.",
        "Dim setiau eto. Agorwch alaw a phwyso Ychwanegu at set, neu dechreuwch un yma.")));
    const undo = deleted ? el("p", { class: "set-undo", role: "status" },
      tr(`Deleted “${deleted.set.name}”. `, `Wedi dileu “${deleted.set.name}”. `),
      el("button", { type: "button", onclick: () => {
        saveSets([...loadSets(), deleted.set]);
        if (deleted.current) setCurrentSet(deleted.set.id);
        deleted = null;
        draw();
        main.querySelector(".set-list-mine a")?.focus();
      } }, tr("Undo", "Dadwneud"))) : null;
    main.replaceChildren(...[
      el("h1", {}, tr("My sets", "Fy setiau")),
      el("p", { class: "lead" }, tr("Tunes to play together, in order and in the keys you choose: for a session, a workshop "
        + "or your practice. They're kept on this device; share one with its link or QR code.",
        "Alawon i'w chwarae gyda'i gilydd, yn eu trefn ac yn y cyweiriau a ddewiswch: ar gyfer sesiwn, gweithdy "
        + "neu eich ymarfer. Maen nhw'n cael eu cadw ar y ddyfais hon; rhannwch un gyda'i dolen neu ei chod QR.")),
      list,
      undo,
      el("p", {}, el("button", { type: "button", class: "primary", onclick: () => {
        const sets = loadSets();
        let name = defaultSetName();
        for (let n = 2; sets.some((set) => set.name === name); n++) name = `${defaultSetName()} ${n}`;
        const set = { id: newSetId(), name, c: "", updated: Date.now() };
        saveSets([...sets, set]);
        setCurrentSet(set.id);
        state.naming = set.id;  // its page opens with the name ready to type over
        navigate(setUrl([], set.name, set.id));
      } }, tr("New set", "Set newydd"))),
      el("p", { class: "sets-own" }, tr("Y Sesiwn doesn't come with ready-made sets, on purpose: finding which tunes sit well "
        + "together is part of the fun, so experiment and make your own.",
        "Does dim setiau parod ar Y Sesiwn, a hynny'n fwriadol: mae darganfod pa alawon sy'n mynd yn dda gyda'i gilydd "
        + "yn rhan o'r hwyl, felly arbrofwch a gwnewch rai eich hun.")),
      sets.length ? el("div", { class: "sets-backup" },
        el("p", { class: "caption" }, tr("Browsers sometimes clear what websites keep (Safari after a week "
          + "without a visit), and the sets stay on this device. Keep a copy of their links somewhere safe: open one to have it back.",
          "Weithiau mae porwyr yn clirio'r hyn mae gwefannau'n ei gadw (Safari ar ôl wythnos heb ymweliad), ac mae'r setiau'n aros "
          + "ar y ddyfais hon. Cadwch gopi o'u dolenni yn rhywle diogel: agorwch un i'w chael yn ôl.")),
        el("button", { type: "button", class: "copy-all-sets", onclick: async (e) => {
          const text = loadSets().map((set) => `${set.name}\nhttps://ysesiwn.cymru/${setUrl(decodeSet(set.c).items, set.name)}`).join("\n\n");
          try { await navigator.clipboard.writeText(text); e.target.closest("button").replaceChildren(...doneText(tr("Links copied", "Dolenni wedi'u copïo"))); }
          catch { prompt(tr("Copy these links:", "Copïwch y dolenni hyn:"), text); }
        } }, tr("Copy all their links", "Copïo'u holl ddolenni"))) : null,
    ].filter(Boolean));
  };
  draw();
}

// A tune's music for a set: in its key, without chords; drawn when it's about to be seen.
function setScore(tune, key) {
  const paper = el("div", { class: "set-paper hide-chords" });
  paper.draw = () => {
    if (paper.drawn) return;
    paper.drawn = true;
    // The numbered heading above says which tune it is, so no title (T:) on the music.
    let abc = setTempo(stripFields(tune.abc, "SZBNAHDTR"), tune.beat, tune.bpm);
    abc = transposeAbc(tune, abc, key);
    paper.dataset.bars = ownBarsPerLine(tune.abc);
    paper.dataset.sung = /^w:/m.test(tune.abc) ? "yes" : "";
    const layout = scoreLayout(paper);
    paper.dataset.layout = JSON.stringify(layout);
    const drawAt = (layout) => {
      let laid = wrapVerses(endingsOnTheirBars(shortCredits(abc, layout), layout), layout);
      // Full screen: the lines closer together, as on a tune's page there
      if (document.body.classList.contains("practice") && !state.printing) laid = `%%staffsep ${STAND_STAFFSEP}\n${laid}`;
      const render = (layout) => ABCJS.renderAbc(paper, laid, { responsive: "resize", add_classes: true, paddingtop: 0, format: HIDDEN_CHORDS_FORMAT, ...layout })[0];
      return noLoneBar(render(layout), layout, render, laid, HIDDEN_CHORDS_FORMAT, !!paper.dataset.sung);
    };
    paper.visualObj = drawAt(layout);
    paper.visualObj = standFit(paper, layout, drawAt) ?? paper.visualObj;  // full screen: each tune a screen, where it can be
    hideMeasuring();
    nameScore(paper);
  };
  return paper;
}

function keyOptions(tune, key) {
  if (!tune.key) return [el("option", { value: 0, selected: true }, "—")];
  const { pitch, root } = tune.key;
  const mode = modeName(tune.key.modeName);
  return Array.from({ length: 12 }, (_, i) => i - 5).map((shift) => el("option", { value: shift, selected: shift === key },
    shift === 0 ? `${root} ${mode} ${tr("(original)", "(gwreiddiol)")}` : keyName(pitch + shift, tune.key.modeName)));
}

// A set's version menu: each version as its tab on the tune's page says it ("Version 2 ·
// Ceredigion"), so they can be told apart without leaving the set.
function versionOptions(group, tune) {
  const notes = versionNotes(group);
  return group.versions.map((v, i) => el("option", { value: i, selected: v === tune },
    tr(`Version ${v.shown}`, `Fersiwn ${v.shown}`) + (notes.get(v) ? ` · ${notes.get(v)}` : "")));
}

// Another version of a tune in a set: in the key it was being played in, if that's a key
// the menu offers it (the same mode, -5 … +6 semitones from its own); otherwise its own.
function otherVersion({ tune, key }, other) {
  if (!tune.key || !other.key || tune.key.modeName !== other.key.modeName) return { tune: other, key: 0 };
  const shift = ((((tune.key.pitch + key - other.key.pitch) % 12) + 12 + 5) % 12) - 5;
  return { tune: other, key: shift };
}

// ?page=set: a set, from its link. Editing it changes the link (and, for your own
// sets, what's kept in this browser).
function renderSet(main) {
  const params = new URLSearchParams(location.search);
  const my = params.get("my");
  const mine = my && loadSets().find((x) => x.id === my);
  let { items, missing, unread } = params.has("set") ? decodeSet(params.get("set")) : decodeLegacy(params.get("s"));
  let name = params.get("n") || params.get("name") || (mine ? mine.name : tr("A set", "Set"));
  // An older link (or a tune's longer code, from before it had a number): the address in
  // its shortest form, unless that would drop tunes the site doesn't have (any more), or
  // part of the link it couldn't read.
  if (!params.has("set") || (!missing && !unread && params.get("set") !== encodeSet(items))) {
    history.replaceState(null, "", here(setUrl(items, name, mine ? my : null)));
  }
  document.title = `${name} · Y Sesiwn`;
  const shareLink = () => `https://ysesiwn.cymru/${setUrl(items, name)}`;
  const save = () => {
    history.replaceState(null, "", here(setUrl(items, name, mine ? my : null)));
    document.title = `${name} · Y Sesiwn`;
    if (!mine) return;
    const sets = loadSets();
    const set = sets.find((x) => x.id === my);
    if (set) Object.assign(set, { name, c: encodeSet(items), updated: Date.now() });
    saveSets(sets);
  };

  const list = el("ol", { class: "set-list" });
  const music = el("div", { class: "set-music" });
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.draw(); observer.unobserve(e.target); }
  }, { rootMargin: "800px" });
  const colour = Object.fromEntries(state.data.types.map((t) => [t.name, t.colour]));
  const inItsKey = ({ tune, key }) => tuneLink(state.groups.get(tune.group), tune, { transpose: key, keyAlways: true });  // not the reader's own key for it
  const swatch = (tune) => el("span", { class: "swatch", style: `--c: ${colour[state.groups.get(tune.group).type] ?? "var(--muted)"}` });
  const icon = (name) => el("span", { class: `icon ${name}`, "aria-hidden": "true" });
  // A tune taken out, until another is: "Removed Calon Lân. Undo", back in its place and key
  let removed = null;
  const undo = el("p", { class: "set-undo", role: "status", hidden: true });
  const draw = () => {
    const move = (i, by) => { const [item] = items.splice(i, 1); items.splice(i + by, 0, item); save(); draw(); };
    const remove = (i) => {
      removed = { item: items[i], i };
      items.splice(i, 1);
      save();
      draw();
      undo.querySelector("button").focus();
    };
    undo.hidden = !removed;
    undo.replaceChildren(...removed ? [tr(`Removed ${removed.item.tune.base}. `, `Wedi tynnu ${removed.item.tune.base}. `),
      el("button", { type: "button", onclick: () => {
        const { item, i } = removed;
        items.splice(Math.min(i, items.length), 0, item);
        removed = null;
        save();
        draw();
        list.children[Math.min(i, items.length - 1)]?.querySelector("a").focus();
      } }, tr("Undo", "Dadwneud"))] : []);
    list.replaceChildren(...items.map((item, i) => {
      const group = state.groups.get(item.tune.group);
      const several = group.versions.length > 1;
      const keySelect = el("select", { class: "set-key-select", "aria-label": tr(`Key for ${item.tune.base}`, `Cywair ${item.tune.base}`),
        onchange: (e) => { item.key = +e.target.value; save(); draw(); } }, keyOptions(item.tune, item.key));
      const versionSelect = several ? el("select", { class: "set-version-select", "aria-label": tr(`Version of ${item.tune.base}`, `Fersiwn ${item.tune.base}`),
        onchange: (e) => { Object.assign(item, otherVersion(item, group.versions[+e.target.value])); save(); draw(); } },
        versionOptions(group, item.tune)) : null;
      return el("li", {}, swatch(item.tune),
        el("a", { href: inItsKey(item), "data-route": true }, tuneName(item.tune.group, item.tune.base)),
        el("span", { class: "set-item-controls" }, versionSelect, keySelect,
          el("button", { type: "button", "aria-label": tr("Move up", "Symud i fyny"), disabled: i === 0, onclick: () => move(i, -1) }, icon("arrow-up")),
          el("button", { type: "button", "aria-label": tr("Move down", "Symud i lawr"), disabled: i === items.length - 1, onclick: () => move(i, 1) }, icon("arrow-down")),
          el("button", { type: "button", "aria-label": tr(`Remove ${item.tune.base}`, `Tynnu ${item.tune.base}`),
            onclick: () => remove(i) }, icon("cross"))));
    }));
    observer.disconnect();
    // A tune playing is stopped: its button is about to go (and the tune may have changed).
    if (music.querySelector('.preview-play[data-playing="true"]')) state.keyNote?.stop();
    music.replaceChildren(...items.map((item, i) => {
      const paper = setScore(item.tune, item.key);
      observer.observe(paper);
      // Its number, name (to its own page, in this key) and key, and a Play for practising it.
      const key = item.tune.key ? keyName(item.tune.key.pitch + item.key, item.tune.key.modeName) : null;
      const play = playButton(() => { paper.draw(); return paper.visualObj; }, (playing) => playing
        ? tr(`Stop ${item.tune.base}`, `Stopio ${item.tune.base}`)
        : tr(`Play ${item.tune.base}${key ? ` in ${key}` : ""}`, `Chwarae ${item.tune.base}${key ? ` yn ${key}` : ""}`), item.tune);
      return el("section", { class: "set-tune" },
        el("div", { class: "set-tune-head" },
          el("h2", {}, swatch(item.tune), `${i + 1}. `,
            el("a", { href: inItsKey(item), "data-route": true }, tuneName(item.tune.group, item.tune.base)),
            key ? el("span", { class: "set-key" }, el("span", { class: "sep" }, " · "), key) : null),
          play),
        paper);
    }));
    count.textContent = tuneCount(items.length);
    empty.hidden = items.length > 0;
    sendNight.hidden = !items.length;
    showPlace();
  };
  // Playing through a set: jump to the next tune's music, or back, without scrolling.
  const sections = () => [...music.children];
  // Which tune is at the top of the screen (-1: still above the first). The last ones may
  // be too short to scroll to the top: at the bottom of the page, the one jumped to.
  let jumped = -1;
  let turned = 0;  // when the bar last turned the page (onScroll)
  const below = () => {  // the top of the screen, under the bar that stays there on phones
    const bar = document.querySelector(".topbar");
    return (bar && getComputedStyle(bar).position === "sticky" ? bar.offsetHeight : 0) + 8;  // (stuck at the top: its height)
  };
  const place = () => {
    const line = below() + 40;
    const top = sections().filter((x) => x.getBoundingClientRect().top <= line).length - 1;
    const bottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    return bottom ? Math.max(top, Math.min(jumped, items.length - 1)) : top;
  };
  const goTo = (i) => {
    const all = sections();
    if (!all[i]) return;
    for (const x of all.slice(0, i + 1)) x.querySelector(".set-paper").draw();  // so nothing above moves it later
    // And enough below for the page to scroll it to the top: stopped short at the bottom,
    // the music drawn there later would push it up and out of sight.
    for (const x of all.slice(i + 1)) {
      if (music.getBoundingClientRect().bottom - all[i].getBoundingClientRect().top >= window.innerHeight) break;
      x.querySelector(".set-paper").draw();
    }
    jumped = i;
    turned = Date.now();
    window.scrollTo({ top: window.scrollY + all[i].getBoundingClientRect().top - below() });
    showPlace();
    restLater();
  };
  const turn = (by) => goTo(Math.min(Math.max(place() + by, 0), items.length - 1));
  const where = el("span", { class: "set-nav-where", "aria-live": "polite" });
  const prev = el("button", { type: "button", "aria-label": tr("Previous tune", "Yr alaw flaenorol"), onclick: () => turn(-1) }, icon("chevron-left"));
  const next = el("button", { type: "button", "aria-label": tr("Next tune", "Yr alaw nesaf"), onclick: () => turn(1) }, icon("chevron-right"));
  const nav = el("nav", { class: "set-nav", "aria-label": tr("Tunes in the set", "Alawon y set") }, prev, where, next);
  nav.addEventListener("focusin", () => nav.classList.remove("tucked"));
  function showPlace() {
    const i = place();
    nav.hidden = items.length < 2;
    prev.disabled = i <= 0;
    next.disabled = i >= items.length - 1;
    where.textContent = i < 0 ? tuneCount(items.length) : `${i + 1} / ${items.length} · ${items[i].tune.base}`;
  }
  // Left and right arrows (what most page-turner pedals send), and swipes across the music.
  const onKey = (event) => {
    if (!music.isConnected) { document.removeEventListener("keydown", onKey); window.removeEventListener("scroll", onScroll); return; }
    if (event.defaultPrevented) return;  // the arrows used already (a radio group: the language, light or dark)
    if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest("input, textarea, select, [contenteditable]")) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.preventDefault(); turn(event.key === "ArrowRight" ? 1 : -1); }
  };
  // Reading down the music, the bar tucks away below the screen, so it doesn't sit over
  // the bars being read; it's back as the page goes up again, at the end of the set, or
  // with the focus in it. Not after a turn with the bar itself.
  let ticking = false, lastY = window.scrollY;
  const onScroll = () => {
    if (!music.isConnected) { window.removeEventListener("scroll", onScroll); return; }
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        showPlace();
        const y = window.scrollY, atEnd = window.innerHeight + y >= document.documentElement.scrollHeight - 2;
        if (Math.abs(y - lastY) < 8) return;
        nav.classList.toggle("tucked", y > lastY && !atEnd && Date.now() - turned > 1000 && !nav.contains(document.activeElement));
        lastY = y;
        if (!nav.classList.contains("tucked")) restLater();
      });
    }
  };
  // Left alone (a tablet on a stand, turned with a pedal), it tucks away after a few seconds
  // too, so it isn't over the bottom line of music; a touch, the mouse or a turn brings it back.
  let rest = null;
  const restLater = () => {
    clearTimeout(rest);
    nav.classList.remove("tucked");
    rest = setTimeout(() => {
      if (!music.isConnected) return;
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      if (!atEnd && !nav.contains(document.activeElement) && !nav.matches(":hover")) nav.classList.add("tucked");
    }, SET_NAV_REST);
  };
  const wake = () => { if (!music.isConnected) { document.removeEventListener("pointermove", wake); document.removeEventListener("touchstart", wake); return; } restLater(); };
  document.addEventListener("pointermove", wake, { passive: true });
  document.addEventListener("touchstart", wake, { passive: true });
  restLater();
  document.addEventListener("keydown", onKey);
  window.addEventListener("scroll", onScroll, { passive: true });
  let touch = null;
  music.addEventListener("touchstart", (e) => { touch = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  music.addEventListener("touchend", (e) => {
    if (!touch) return;
    const dx = e.changedTouches[0].clientX - touch[0], dy = e.changedTouches[0].clientY - touch[1];
    touch = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) turn(dx < 0 ? 1 : -1);
  });
  const count = el("span", { class: "caption" });
  const empty = el("div", { class: "set-empty" }, emptyArt("pibgorn"), el("p", { class: "caption" },
    tr("No tunes yet: add some with the box above, or with Add to set on a tune's page.",
      "Dim alawon eto: ychwanegwch rai gyda'r blwch uchod, neu gyda Ychwanegu at set ar dudalen alaw.")));
  // Adding tunes: type part of a name and press Enter (the arrow keys pick another
  // match); the box empties and stays ready for the next one.
  const added = el("p", { class: "caption set-added", "aria-live": "polite" });
  const addInput = el("input", { id: "set-add", type: "search", autocomplete: "off", spellcheck: "false",
    placeholder: tr("Add a tune: type its name, press Enter", "Ychwanegu alaw: teipiwch ei henw, pwyswch Enter"),
    role: "combobox", "aria-expanded": "false", "aria-controls": "set-add-list", "aria-autocomplete": "list" });
  const addList = el("ul", { id: "set-add-list", class: "suggestions", role: "listbox", hidden: true });
  attachSearch(addInput, addList, { showAllOnFocus: false, onPick: (group) => {
    items.push({ tune: group.versions[0], key: 0 });
    save();
    draw();
    added.textContent = tr(`Added ${group.title}.`, `Wedi ychwanegu ${group.title}.`);
  } });
  const addBox = el("div", { class: "search set-add" },
    el("label", { for: "set-add", class: "visually-hidden" }, tr("Add a tune to the set", "Ychwanegu alaw at y set")),
    addInput, addList);
  // Your own set's name is the page's heading, ready to edit.
  const title = mine
    ? el("input", { type: "text", class: "set-name", value: name, maxlength: 60, "aria-label": tr("Name of the set", "Enw'r set"),
        onchange: (e) => { name = e.target.value.replace(/\s+/g, " ").trim() || defaultSetName(); e.target.value = name; save(); },
        onkeydown: (e) => { if (e.key === "Enter") e.target.blur(); } })
    : el("h1", {}, name);
  // Sharing, in the same menu as a tune's: with the set as a list to paste, too. What was
  // copied is said under the row.
  const shared = el("p", { class: "caption set-shared", "aria-live": "polite" });
  // The set as text to paste into a message or notes: its name, a bullet for each tune
  // (version and key), and the link.
  const asList = () => [name, ...items.map(({ tune, key }) => {
    const group = state.groups.get(tune.group);
    const version = group.versions.length > 1 ? tr(` (version ${tune.shown})`, ` (fersiwn ${tune.shown})`) : "";
    const inKey = tune.key ? `: ${keyName(tune.key.pitch + key, tune.key.modeName)}` : "";
    return `• ${tune.base}${version}${inKey}`;
  }), shareLink()].join("\n");
  const share = shareMenu("set-share-menu", () => name, shareLink, shared, {
    copies: [[tr("Copy as a list", "Copïo fel rhestr"), tr("List copied", "Rhestr wedi'i chopïo"), tr("Copy this list:", "Copïwch y rhestr hon:"), asList]],
    qrNote: () => tr("Scan with a phone's camera to open this set.", "Sganiwch gyda chamera ffôn i agor y set hon.") });
  const sendNight = sendSetAsNight(shareLink, asList);
  const printAll = () => { for (const paper of music.querySelectorAll(".set-paper")) paper.draw(); window.print(); };
  // Printing with the browser's own menu: draw every score first. (Gone with the page.)
  const beforePrint = () => {
    if (!music.isConnected) { window.removeEventListener("beforeprint", beforePrint); return; }
    for (const paper of music.querySelectorAll(".set-paper")) paper.draw();
  };
  window.addEventListener("beforeprint", beforePrint);
  const saveButton = mine ? null : el("button", { type: "button", class: "primary", onclick: () => {
    const set = { id: newSetId(), name, c: encodeSet(items), updated: Date.now() };
    saveSets([...loadSets(), set]);
    setCurrentSet(set.id);
    navigate(setUrl(items, name, set.id));
  } }, tr("Save to my sets", "Cadw yn fy setiau"));
  // The running order, keys and adding tunes: folded once there are tunes, so the page
  // opens as a music stand; open while the set is empty (and then as it was left).
  const edit = el("details", { class: "set-edit fold", open: !items.length || state.setEditOpen,
    ontoggle: (e) => { if (items.length) state.setEditOpen = e.target.open; } },
    el("summary", {}, el("span", {}, tr("Tunes and keys", "Alawon a chyweiriau"),
      el("span", { class: "caption", "aria-hidden": "true" }, tr(" · order, keys, add a tune", " · trefn, cyweiriau, ychwanegu alaw")))),
    addBox, added, empty, list, undo);

  main.replaceChildren(...[
    mine ? el("h1", { class: "set-heading" }, title) : title,
    el("p", { class: "set-count" }, count, " · ", el("a", { href: "?page=sets", "data-route": true }, tr("My sets", "Fy setiau"))),
    missing ? el("p", { class: "caption" }, tr(missing === 1 ? "1 tune in this set isn't on the site any more."
      : `${missing} tunes in this set aren't on the site any more.`,
      `Dyw ${tuneCount(missing)} yn y set hon ddim ar y wefan bellach.`)) : null,
    unread ? el("p", { class: "caption" }, tr("Part of this set's link couldn't be read: it may have been cut short, or changed on the way. "
      + "Ask whoever sent it for the whole link.",
      "Methu darllen rhan o ddolen y set hon: efallai iddi gael ei thorri'n fyr, neu ei newid ar y ffordd. "
      + "Gofynnwch i bwy bynnag a'i hanfonodd am y ddolen gyfan.")) : null,
    // A set from a link has Save too: on its own line on a phone, so the rest stay one row.
    el("div", { class: "set-actions" }, saveButton, saveButton && el("span", { class: "row-break", "aria-hidden": "true" }), share,
      el("button", { type: "button", onclick: printAll }, tr("Print", "Argraffu")),
      el("button", { type: "button", class: "practice-toggle", onclick: () => setPractice(!document.body.classList.contains("practice")) },
        practiceLabel(document.body.classList.contains("practice"))),
      musicSize(() => music.querySelectorAll(".set-paper").forEach((paper) => {
        if (paper.drawn) { paper.drawn = false; paper.draw(); }
      }))),
    shared,
    edit,
    sendNight,
    music, nav,
  ].filter(Boolean));
  if (mine && state.naming === my) { state.naming = null; title.select(); }
  if (mine) setCurrentSet(my);
  draw();
  // A phone turned on its side, a window made narrower or full screen: the music drawn so
  // far laid out again when its lines would change, as a tune's is (the rest, when it's seen).
  const resized = new ResizeObserver(() => {
    if (!music.isConnected) return resized.disconnect();
    music.querySelectorAll(".set-paper").forEach((paper) => {
      if (paper.drawn && JSON.stringify(scoreLayout(paper)) !== paper.dataset.layout) { paper.drawn = false; paper.draw(); }
    });
  });
  resized.observe(music);
}

// ---- Writing to Y Sesiwn: sending a tune, the contact page ------------------------------

// The address is only put together when someone sends a message, so it never appears in
// the page, the HTML or the repository for address-collecting bots to find.
const MAILBOX = ["helo", "ysesiwn", "cymru"];
function mailAddress() {
  const [user, ...domain] = MAILBOX;
  return `${user}@${domain.join(".")}`;
}

function openMail(url) {  // its own function, so the tests can catch the email instead
  location.href = url;
}

// A form that opens the reader's email app with the message written out. Not everyone has
// an email app set up, so afterwards it also offers the message and address to copy.
function emailForm(fields, { subject, body, send = tr("Write the email", "Ysgrifennu'r e-bost") }) {
  const after = el("div", { class: "email-sent", role: "status" });
  const copyButton = (label, text) => el("button", { type: "button", onclick: async (e) => {
    try { await navigator.clipboard.writeText(text()); e.target.closest("button").replaceChildren(...doneText(tr("Copied", "Wedi copïo"))); }
    catch { e.target.textContent = tr("Couldn't copy", "Methu copïo"); }
  } }, label);
  const form = el("form", { class: "email-form", onsubmit: (e) => {
    e.preventDefault();
    const [to, s, b] = [mailAddress(), subject(), body()];
    openMail(`mailto:${to}?subject=${encodeURIComponent(s)}&body=${encodeURIComponent(b)}`);
    after.replaceChildren(
      el("p", {}, el("strong", {}, tr("Your email app should open with the message ready: just press send.",
        "Dylai eich ap e-bost agor gyda'r neges yn barod: dim ond pwyso anfon.")),
        tr(" Nothing opened, or the message is cut short? Copy it and send it from your email to ",
          " Dim byd wedi agor, neu mae'r neges wedi'i thorri'n fyr? Copïwch hi a'i hanfon o'ch e-bost i "),
        el("strong", { class: "address" }, to), "."),
      el("div", { class: "copy-actions" }, copyButton(tr("Copy the message", "Copïo'r neges"), () => `${s}\n\n${b}`),
        copyButton(tr("Copy the address", "Copïo'r cyfeiriad"), () => to)));
  } }, fields, el("button", { type: "submit", class: "primary" }, send));
  return el("div", {}, form, after);
}

function field(label, control, hint) {
  return el("label", { class: "field" }, el("span", { class: "field-label" }, label), control,
    hint ? el("span", { class: "caption" }, hint) : null);
}

// On "How to add a tune": send the tune by email, no GitHub needed.
function sendTuneForm() {
  const name = el("input", { type: "text", name: "name", required: true, autocomplete: "off" });
  const type = el("select", { name: "type" }, el("option", { value: "" }, tr("Not sure", "Ddim yn siŵr")),
    state.data.types.filter((t) => t.name !== "Other").map((t) => el("option", { value: t.name }, tr(`${t.name} (${t.english})`, t.name))),
    el("option", { value: "Other" }, typeName("Other")));
  const source = el("input", { type: "text", name: "source", required: true });
  const who = el("input", { type: "text", name: "who", autocomplete: "name" });
  // The ABC starts with the header filled in, ready for the rest; its title (T:) and type
  // (R:) follow the tune's name and the Type menu until they're typed over.
  const abc = el("textarea", { name: "abc", rows: 10, spellcheck: "false", class: "abc-input" });
  abc.value = "X:1\nT:\nR:\nM:\nL:1/8\nK:\n";
  const follow = (field, control, value) => {
    let was = "";
    control.addEventListener(control === type ? "change" : "input", () => {
      const now = value();
      const lines = abc.value.split("\n");
      const at = lines.findIndex((line) => line.startsWith(`${field}:`) && line.slice(2).trim() === was);
      if (at >= 0) { lines[at] = `${field}:${now}`; abc.value = lines.join("\n"); }
      was = now;
    });
  };
  follow("T", name, () => name.value.trim());
  follow("R", type, () => (type.value && type.value !== "Other" ? type.value.toLowerCase() : ""));  // as the tunes have it: "R:jig"
  // What the header's letters mean, and a tune written out, for anyone new to ABC.
  const abcExample = el("details", { class: "fold abc-example" },
    el("summary", {}, tr("What the letters mean, with an example", "Beth mae'r llythrennau'n ei olygu, gydag enghraifft")),
    // Each letter with what it means, a line each, beside the example.
    el("dl", { class: "abc-letters caption" }, [
      ["X:", tr("the tune's number in the file (leave it as 1)", "rhif yr alaw yn y ffeil (gadewch e'n 1)")],
      ["T:", tr("the name", "yr enw")],
      ["R:", tr("the type", "y math")],
      ["M:", tr("the time signature", "yr amseriad")],
      ["L:", tr("how long a note with no number after it is (1/8, a quaver; A2 is then a crotchet)",
        "hyd nodyn heb rif ar ei ôl (1/8, cwafer; mae A2 wedyn yn grosiet)")],
      ["K:", tr("the key, with the notes on the lines after it", "y cywair, gyda'r nodau ar y llinellau ar ei ôl")],
    ].map(([letter, meaning]) => [el("dt", {}, letter), el("dd", {}, meaning)])),
    el("pre", {}, "X:1\nT:Llancesau Trefaldwyn\nR:jig\nM:6/8\nL:1/8\nK:D\nAG |: F2 F GFG | AFD DFA | …"));
  // Notes or anything else besides the header's field lines: the header alone isn't a tune.
  const hasTune = (text) => text.split("\n").some((line) => line.trim() && !/^([A-Za-z]:|%)/.test(line.trim()));
  const permission = el("input", { type: "checkbox", name: "permission", required: true });
  const preview = el("div", { class: "score abc-preview", hidden: true });
  const problem = el("p", { class: "caption abc-problem" });
  let timer;
  abc.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(drawPreview, 300); });
  function drawPreview() {
    const text = abc.value.trim();
    preview.hidden = !hasTune(text);
    problem.textContent = "";
    if (preview.hidden) return;
    const withHeader = /^X:/m.test(text) ? text : `X:1\n${text}`;
    const tune = ABCJS.renderAbc(preview, withHeader, { responsive: "resize", add_classes: true, format: SCORE_FORMAT })[0];
    nameScore(preview);
    const notes = tune.lines.flatMap((l) => l.staff?.[0]?.voices?.[0] ?? []).filter((e) => e.el_type === "note");
    if (!/^K:/m.test(text)) {
      problem.textContent = tr("The ABC needs a K: line (the key) just before the notes.", "Mae angen llinell K: (y cywair) ar yr ABC yn union cyn y nodau.");
    } else if (!notes.length) {
      problem.textContent = tr("No notes found yet: they go on the lines after K:.", "Dim nodau eto: maen nhw'n mynd ar y llinellau ar ôl K:.");
    } else if (tune.warnings?.length) {  // abcjs's own messages are in English, and the Welsh says so
      problem.textContent = `${tr("Something to check", "Rhywbeth i'w wirio (neges abcjs, yn Saesneg)")}: ${tune.warnings[0].replace(/<[^>]+>/g, "")}`;
    }
  }
  // The email is in the sender's language too; either way the subject starts with "Y Sesiwn".
  const form = emailForm([
    field(tr("Tune name", "Enw'r alaw"), name),
    field(tr("Type", "Math"), type),
    field(tr("Where it comes from", "O ble mae'n dod"), source, tr("A book, a recording, or who taught you it.", "Llyfr, recordiad, neu bwy a'i dysgodd i chi.")),
    field(tr("Your name (optional)", "Eich enw (dewisol)"), who, tr("To thank you on the tune's page, if you'd like.", "I ddiolch i chi ar dudalen yr alaw, os hoffech chi.")),
    field(tr("The tune in ABC notation (optional)", "Yr alaw mewn nodiant ABC (dewisol)"), abc,
      tr("No ABC? No problem: leave this as it is and attach a photo of the sheet music or a recording to the email before you send it.",
        "Dim ABC? Dim problem: gadewch hwn fel y mae ac atodwch lun o'r sgôr neu recordiad i'r e-bost cyn ei anfon.")),
    abcExample, preview, problem,
    el("label", { class: "check" }, permission, tr(" It's a traditional tune, or I have permission to share it.",
      " Mae'n alaw draddodiadol, neu mae gen i ganiatâd i'w rhannu.")),
  ], {
    subject: () => tr(`Y Sesiwn tune: ${name.value.trim()}`, `Y Sesiwn, alaw: ${name.value.trim()}`),
    body: () => [
      `${tr("Tune", "Alaw")}: ${name.value.trim()}`,
      `${tr("Type", "Math")}: ${type.value || tr("not sure", "ddim yn siŵr")}`,
      `${tr("Where it comes from", "O ble mae'n dod")}: ${source.value.trim()}`,
      `${tr("From", "Gan")}: ${who.value.trim() || tr("(no name given)", "(dim enw)")}`,
      tr("Traditional, or shared with permission: yes", "Traddodiadol, neu wedi'i rhannu gyda chaniatâd: ydy"),
      "",
      hasTune(abc.value) ? `ABC:\n${abc.value.trim()}` : tr("No ABC: I've attached a photo or recording.", "Dim ABC: rwyf wedi atodi llun neu recordiad."),
      "",
    ].join("\n"),
  });
  return el("section", { class: "card send-tune" },
    el("h2", {}, tr("Send us a tune", "Anfonwch alaw aton ni")),
    el("p", {}, tr("The easiest way: fill this in and it opens an email to Y Sesiwn, ready to send. "
      + "We'll check the tune and add it to the site.",
      "Y ffordd hawsaf: llenwch hwn ac mae'n agor e-bost i'r Sesiwn, yn barod i'w anfon. "
      + "Byddwn ni'n gwirio'r alaw ac yn ei hychwanegu at y wefan.")),
    form);
}

// ?page=contact, and ?page=contact&about=<version's folder> from a tune's "Report a problem" link.
function renderContact(main) {
  document.title = tr("Contact · Y Sesiwn", "Cysylltu · Y Sesiwn");
  const tune = state.bySlug.get(movedTo(new URLSearchParams(location.search).get("about")));
  const group = tune && state.groups.get(tune.group);
  const about = tune ? `${group.title}${group.versions.length > 1 ? tr(` (version ${tune.shown})`, ` (fersiwn ${tune.shown})`) : ""}` : "";
  const subject = el("input", { type: "text", name: "subject", value: about ? tr(`About ${about}`, `Am ${about}`) : null });
  const message = el("textarea", { name: "message", rows: 8, required: true });
  const page = tune ? `https://ysesiwn.cymru/${tuneUrl(group.slug, tune.version)}` : null;
  main.replaceChildren(
    el("h1", {}, tr("Contact", "Cysylltu")),
    el("div", { class: "guide" },
      el("p", { class: "lead" }, tr("A question, an idea, a tune you're looking for, a mistake you've spotted, or just hello: "
        + "write it here and it opens an email to Y Sesiwn.",
        "Cwestiwn, syniad, alaw rydych chi'n chwilio amdani, camgymeriad rydych chi wedi sylwi arno, neu dim ond helo: "
        + "ysgrifennwch yma ac mae'n agor e-bost i'r Sesiwn.")),
      tune ? el("p", {}, tr("About ", "Am "), el("a", { href: tuneUrl(group.slug, tune.version), "data-route": true }, about),
        tr(": the tune's link goes in the message.", ": mae dolen yr alaw yn mynd yn y neges.")) : null,
      emailForm([field(tr("Subject (optional)", "Pwnc (dewisol)"), subject), field(tr("Your message", "Eich neges"), message)], {
        subject: () => `Y Sesiwn: ${subject.value.trim() || tr("a message", "neges")}`,
        body: () => [message.value.trim(), page ? `\n\n${tr("Tune", "Alaw")}: ${page}` : "", "\n"].join(""),
      }),
      el("p", { class: "caption" }, tr("Want to send a tune? ", "Eisiau anfon alaw? "),
        el("a", { href: pageUrl("add"), "data-route": true }, tr("Use the tune form", "Defnyddiwch y ffurflen alawon")),
        tr(", which shows the sheet music as you type.", ", sy'n dangos y sgôr wrth i chi deipio."))));
}

// ---- Markdown pages: the guides (sections of CONTRIBUTING.md) and About -------------

function markdownSections(text) {
  // Split at "# " headings, but not at "# " lines inside ``` code blocks
  // (e.g. a shell comment in an example).
  const sections = [];
  let inCode = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) inCode = !inCode;
    if (!inCode && line.startsWith("# ")) sections.push([]);
    (sections.at(-1) ?? sections[sections.push([]) - 1]).push(line);
  }
  return sections.map((lines) => lines.join("\n"));
}

// The guides are Markdown from this repo, which anyone can suggest changes to: marked
// passes HTML in it through, so anything that could run (scripts, on… handlers,
// javascript: links, frames, and SVG and MathML, whose <animate>, <set> and <use> can
// change a link or bring in more after this) is taken out before it goes on the page.
// A link's address is kept only if it's http:, https:, mailto: or on this site; the
// browser ignores spaces, tabs, line breaks and control characters in one
// (java&#9;script:), so they're taken out before its scheme is looked at. A <template>'s
// contents are inert: nothing in them loads or runs while they're cleaned.
const URL_ATTRIBUTES = /^(href|src|xlink:href|action|formaction|poster|background|cite|data|longdesc|ping|lowsrc|dynsrc|codebase|manifest|icon)$/i;
function safeUrl(value) {
  const scheme = value.replace(/[\u0000-\u0020\u007f-\u00a0]/g, "").match(/^([^/?#]*?):/);
  return !scheme || /^(https?|mailto)$/i.test(scheme[1]);
}
function cleanHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("script, style, iframe, frame, frameset, object, embed, applet, form, base, link, meta, "
    + "template, svg, math, animate, set, use, foreignObject").forEach((n) => n.remove());
  for (const node of template.content.querySelectorAll("*")) {
    for (const { name, value } of [...node.attributes]) {
      if (/^on/i.test(name) || /^srcset$/i.test(name) || (URL_ATTRIBUTES.test(name) && !safeUrl(value))) {
        node.removeAttribute(name);
      }
    }
  }
  return template.content;
}

// The Markdown reader (static/marked, 40 KB) is only needed for these pages, so it's
// loaded the first time one is opened (and tried again next time if that failed).
let markedLibrary = null;
function loadMarked() {
  markedLibrary ??= new Promise((resolve, reject) => document.head.append(
    el("script", { src: "static/marked/marked.min.js", onload: resolve, onerror: (e) => { markedLibrary = null; reject(e); } })));
  return markedLibrary;
}

async function renderGuide(main, key) {
  const { className } = PAGES[key];
  const { file, heading } = state.lang === "cy" ? PAGES[key].cy : PAGES[key];
  document.title = `${heading} · Y Sesiwn`;
  main.replaceChildren(el("p", { class: "loading" }, tr("Loading…", "Yn llwytho…")));
  let html;
  try {
    if (!state.docs.has(file)) {
      const answer = await fetch(file);
      if (!answer.ok) throw new Error(`${file}: ${answer.status}`);
      state.docs.set(file, await answer.text());
    }
    const section = markdownSections(state.docs.get(file)).find((s) => s.startsWith(`# ${heading}\n`)) ?? "";
    await loadMarked();
    html = marked.parse(section.replaceAll("(#how-to-add-a-tune)", `(${pageUrl("add")})`));
  } catch {
    if (currentPage() === key) {
      main.replaceChildren(el("h1", {}, heading), el("p", {}, tr("Couldn't load this page. Check your connection and try again.",
        "Methu llwytho'r dudalen hon. Gwiriwch eich cysylltiad a rhoi cynnig arall arni.")));
    }
    return;
  }
  const guide = el("article", { class: `guide ${className ?? ""}` });
  guide.append(cleanHtml(html));  // our own markdown, from this repo: still, nothing in it runs
  // CONTRIBUTING.md points GitHub readers to this form; here, it's right above.
  if (key === "add") guide.querySelector('a[href="https://ysesiwn.cymru/?page=add"]')?.closest("p").remove();
  // Links to the site itself (written in full for GitHub readers) stay on this copy of it,
  // at the page's own address (am/, not ?page=about), in the language chosen.
  guide.querySelectorAll('a[href^="https://ysesiwn.cymru/?"]').forEach((a) => a.setAttribute("href", a.getAttribute("href").slice("https://ysesiwn.cymru/".length)));
  for (const a of guide.querySelectorAll(`a[href^="?"], ${Object.values(PAGE_PATHS).map((path) => `a[href^="${path}/"]`).join(", ")}`)) {
    const own = a.getAttribute("href").match(/^\?page=(\w+)$/)?.[1];
    a.setAttribute("href", here(PAGE_PATHS[own] ? pageUrl(own) : a.getAttribute("href")));
    a.setAttribute("data-route", "");
  }
  // Code examples scroll sideways on a phone; focusable, so the keyboard can scroll them too.
  guide.querySelectorAll("pre").forEach((pre) => pre.setAttribute("tabindex", "0"));
  if (key === "add") {  // the easy way first; the GitHub steps follow, folded away
    const steps = [...guide.children].slice(1);  // everything under the page's heading
    guide.querySelector("h1").after(sendTuneForm(),
      el("details", { class: "github-way" },
        el("summary", {}, el("h2", {}, tr("Or add it yourself on GitHub", "Neu ei hychwanegu eich hun ar GitHub"))), steps));
  }
  // Only show it if we're still on this page (the fetch may finish after leaving).
  if (currentPage() === key) main.replaceChildren(guide);
}

// ---- Sidebar search box ---------------------------------------------------------------

// onPick: what choosing a tune does (Enter, or a click); opening its page, unless the
// box is for something else (adding to a set), in which case it stays ready for the next.
// A name search that finds no tune is counted (the words only, once each per visit, after
// a pause in the typing), so the tunes people look for and don't find can be added.
// The privacy note on the About page says so.
const MISSED = new Set();
let missTimer = null;
function noteMiss(query, found) {
  clearTimeout(missTimer);
  const words = normalize(query).slice(0, 40);
  if (found || !state.complete || words.length < 3 || MISSED.has(words)) return;
  missTimer = setTimeout(() => {
    MISSED.add(words);
    countEvent(`search-miss/${words.replace(/ /g, "-")}`, `No tune found: ${words}`);
  }, 1500);
}

// A tune in the search's list: its type's colour, its name, and what it is ("Jig · G major",
// "Pibddawns (hornpipe) · D major", "Other · G major", as Browse names the types), so two tunes of the same
// name, or a half-remembered one, can be told apart.
function suggestion(group, credit = null, aka = null) {
  const type = state.data.types?.find((t) => t.name === group.type);
  const key = group.versions[0].key;
  const gloss = state.lang !== "cy" && GLOSSED.has(group.type) ? el("span", { class: "gloss" }, ` (${EN_TYPE[group.type]})`) : null;
  // Found by its book or arranger: that instead of the key, so it's plain why it's there.
  const what = [[typeInWelsh(group.type), gloss], credit ? el("span", { class: "credit" }, credit) : key && `${key.root} ${modeName(key.modeName)}`]
    .filter(Boolean).flatMap((part, i) => (i ? [" · ", part] : [part]));
  return [el("span", { class: "swatch", style: type ? `--c: ${type.colour}` : null, "aria-hidden": "true" }),
    tuneName(group.slug, group.title), aka ? el("span", { class: "aka" }, `(${aka})`) : null,
    what.length ? el("span", { class: "what" }, what) : null];
}

// A link to this site pasted into the box (a set someone sent, say): where it goes, from
// the site's root, so the one choice is to open it rather than search for its letters.
function siteLink(query) {
  return query.trim().match(/^(?:https?:\/\/)?(?:www\.)?ysesiwn\.cymru\/(\S+)$/)?.[1] ?? null;
}

function attachSearch(input, list, { showAllOnFocus = true, onPick = null } = {}) {
  let results = [];
  let active = 0;
  // How many tunes the search finds, for screen readers (said once the typing pauses).
  const status = el("span", { class: "visually-hidden", role: "status" });
  list.after(status);
  let statusTimer = null;
  const say = (query) => {
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      const n = results.length;
      status.textContent = !query.trim() ? ""
        : results[0]?.link ? tr("A link to this site: Enter opens it.", "Dolen i'r wefan hon: mae Enter yn ei hagor.")
        : n === 0 ? tr("No tune, book or arranger by that name.", "Dim alaw, llyfr na threfnydd o'r enw hwnnw.")
        : results.at(-1)?.all ? tr(`${results.at(-1).all} tunes: the arrow keys go through the first ${SHOWN}, and the last shows them all.`,
          `${results.at(-1).all} alaw: mae'r bysellau saeth yn mynd drwy'r ${SHOWN} cyntaf, ac mae'r olaf yn eu dangos i gyd.`)
        : tr(`${n} tune${n === 1 ? "" : "s"}: the arrow keys go through them.`, `${n} alaw: mae'r bysellau saeth yn mynd drwyddyn nhw.`);
    }, 500);
  };
  // Chrome makes a scrolling list a Tab stop; this one hides when the box loses focus,
  // which would drop focus onto the page. The arrow keys move through it instead.
  list.tabIndex = -1;

  const close = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const open = (entry) => {
    input.value = "";
    close();
    if (entry.link) { input.blur(); navigate(entry.link); return; }
    if (entry.all) { input.blur(); navigate(`?page=search&q=${encodeURIComponent(entry.query)}`); return; }
    if (onPick) { onPick(entry.group); return; }
    input.blur();
    navigate(tuneUrl(entry.group.slug));
  };
  const show = () => {
    const query = input.value;
    if (!query.trim() && !showAllOnFocus) { results = []; close(); return; }
    // In searchAll's order. Labels go on the first of a kind: "By book or arranger", "Close spellings".
    let entries;
    let total = 0;
    const link = onPick ? null : siteLink(query);
    if (link) entries = [{ link }];
    else if (query.trim()) {
      const { named, credited, close } = searchAll(query);
      // The credit most of them share is said once, in the label ("By book or arranger ·
      // Trefniant Meurig Williams"); those tunes say what they are instead, as names do.
      const common = commonCredit(credited);
      entries = [...named.map((group) => ({ group })),
        ...credited.map(({ group, credit }, i) => ({ group, credit: credit === common ? null : credit,
          label: i === 0 ? [tr("By book or arranger", "Yn ôl llyfr neu drefnydd"), common].filter(Boolean).join(" · ") : null })),
        ...close.map((group, i) => ({ group, label: i === 0 && (named.length || credited.length) ? tr("Close spellings", "Sillafiadau tebyg") : null }))];
      total = entries.length;
      entries = entries.slice(0, SHOWN);
      // More than fit: the last of the list opens the page of all of them (not when choosing for a set).
      if (total > SHOWN && !onPick) entries.push({ all: total, query });
    } else entries = state.groupList.map((group) => ({ group }));
    results = entries;
    noteMiss(query, results.length);
    say(query);
    active = 0;
    // Nothing by that name: the other ways of finding it (a link pressed here keeps the list open till it's followed).
    const elsewhere = (href, text) => el("a", { href, "data-route": true, onmousedown: (e) => e.preventDefault(),
      onclick: (e) => { e.preventDefault(); input.value = ""; close(); input.blur(); navigate(href); } }, text);
    list.replaceChildren(...(results.length
      ? results.map((entry, i) => el("li", {
          role: "option", id: `${input.id}-option-${i}`, "aria-selected": String(i === active),
          class: entry.all || entry.link ? "all" : entry.label ? "close" : null, "data-label": entry.label,
          onmousedown: (e) => { e.preventDefault(); open(entry); },
        }, entry.link ? [new URLSearchParams(entry.link.split("?")[1]).has("set") ? tr("Open this set", "Agor y set hon")
            : tr("Open this link", "Agor y ddolen hon"), el("span", { class: "chevron", "aria-hidden": "true" })]
          : entry.all ? [tr(`All ${entry.all} tunes`, `Y ${entry.all} alaw i gyd`), el("span", { class: "chevron", "aria-hidden": "true" })]
          : suggestion(entry.group, entry.credit, entry.credit === undefined ? foundAs(entry.group, query) : null)))
      : [el("li", { class: "empty" }, ...(state.complete
        ? [tr("No tune, book or arranger by that name.", "Dim alaw, llyfr na threfnydd o'r enw hwnnw."), el("span", { class: "try" },
            elsewhere(pageUrl("notes"), tr("Find it by its notes", "Ei chanfod o'i nodau")), " · ",
            elsewhere(pageUrl("browse"), tr("Browse by type and key", "Pori yn ôl math a chywair")))]
        : [tr("Loading tunes…", "Yn llwytho'r alawon…")]))]));
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    // The first is picked already (Enter opens it), so a screen reader says it, and ↓ goes on to the second.
    if (results.length) input.setAttribute("aria-activedescendant", `${input.id}-option-0`);
    else input.removeAttribute("aria-activedescendant");
  };
  const highlight = (i) => {
    if (!results.length) return;
    active = (i + results.length) % results.length;
    [...list.children].forEach((li, j) => li.setAttribute("aria-selected", j === active));
    list.children[active].scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", `${input.id}-option-${active}`);
  };

  input.addEventListener("input", show);
  input.addEventListener("focus", show);
  // Typed before every tune had come (on a tune's page): search again once they have.
  if (!state.complete) state.loaded?.then(() => { if (document.activeElement === input) show(); }, () => {});
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); if (list.hidden) show(); else highlight(active + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlight(active - 1); }
    else if (e.key === "Enter" && results.length && !list.hidden) { e.preventDefault(); open(results[active]); }
    else if (e.key === "Escape") close();
  });
}

// ---- Visit counts --------------------------------------------------------------------
// GoatCounter counts page views with no cookies and nothing that identifies anyone. Only
// the live site loads it (not a copy on your computer, or the tests), and pages change
// without reloading, so render() counts each one. Only these parts of the address are
// sent: never the notes typed into the notes search, or which tune a message is about.

const COUNTED_PARAMS = ["tune", "v", "page", "type", "key"];
let uncounted = null;  // a view before the counter has loaded

function viewPath() {
  const params = new URLSearchParams(location.search);
  const kept = new URLSearchParams([...params].filter(([name]) => COUNTED_PARAMS.includes(name)));
  if (params.has("set")) kept.set("page", "set");  // a set, but not which tunes
  return `${location.pathname}${kept.size ? `?${kept}` : ""}`;
}

function countView() {
  const view = { path: viewPath(), title: document.title };
  if (window.goatcounter?.count) window.goatcounter.count(view);
  else uncounted = view;
}

function countEvent(path, title) {
  window.goatcounter?.count?.({ path, title, event: true });
}

if (location.hostname === "ysesiwn.cymru") {
  document.head.append(el("script", {
    async: true, src: "https://gc.zgo.at/count.js",
    "data-goatcounter": "https://marcogorelli.goatcounter.com/count",
    "data-goatcounter-settings": JSON.stringify({ no_onload: true }),  // render() counts instead
    onload: () => { if (uncounted) window.goatcounter?.count?.(uncounted); uncounted = null; },
  }));
}

// ---- Start -----------------------------------------------------------------------------

const VERSION_SUFFIX = / \(version \d+\)$/;

function buildGroups() {
  // Versions of a tune ("Rheged", "Rheged (version 2)", …) share one page.
  for (const map of [state.bySlug, state.byId, state.byCode, state.groups, state.moved]) map.clear();  // built twice on a tune's page
  for (const tune of state.data.tunes) {
    tune.title = tune.titles[0];  // left out of tunes.json, as is the melody (melodyOf)
    tune.search = tune.titles.map(normalize);
    state.bySlug.set(tune.slug, tune);
    state.byId.set(tune.id, tune);
    state.byCode.set(tune.code, tune);
    if (!state.groups.has(tune.group)) state.groups.set(tune.group, { slug: tune.group, title: tune.base, versions: [] });
    state.groups.get(tune.group).versions.push(tune);
  }
  for (const group of state.groups.values()) {
    group.versions.sort((a, b) => a.shown - b.shown);  // Alawon Cymru's last (build_site.py: show_versions)
    group.type = group.versions[0].type;
    const titles = group.versions.flatMap((v) => v.titles.map((t) => t.replace(VERSION_SUFFIX, "")));
    group.titles = titles.filter((t, i) => titles.findIndex((u) => normalize(u) === normalize(t)) === i);
    group.search = group.titles.map(normalize);
    // Who arranged it and which book it's from (C: and B:), as printed, for the search.
    const credits = group.versions.flatMap((v) => v.details.filter(([label]) => CREDIT_LABELS.has(label)).map(([, text]) => text));
    group.credits = [...new Set(credits)].map((text) => [text, normalize(text)]);
  }
  state.groupList = [...state.groups.values()].sort(byTitle);
  // A renamed tune: its old folder name, and its old codes in set links, find the new one.
  for (const move of state.data.moved ?? []) {
    state.moved.set(move.from, move.to);
    const tune = state.bySlug.get(move.to);
    if (!tune) continue;  // a tune's page, before the rest have come
    if (!state.byCode.has(move.code)) state.byCode.set(move.code, tune);
    if (!state.byId.has(move.id)) state.byId.set(move.id, tune);
  }
}

async function start() {
  if (EMBED) return startEmbed();
  // A tune's own page (alaw/<folder>/) comes with that tune's data, so its sheet music
  // can be drawn at once; every other tune (tunes.json, about 150 KB) follows.
  const own = document.getElementById("tune-data");
  state.loaded = (window.tunesJson ?? fetch("tunes.json")).then((answer) => {
    if (!answer.ok) throw new Error(`tunes.json: ${answer.status}`);
    return answer.json();
  });
  // The sidebar works from the start: on a tune's page, before every other tune has come
  // (its search finds more as they arrive).
  document.getElementById("surprise-sidebar").addEventListener("click", openRandomTune);
  document.getElementById("surprise-menu").addEventListener("click", openRandomTune);
  document.getElementById("shortcuts-button").addEventListener("click", showShortcuts);
  document.getElementById("menu-button").addEventListener("click", () =>
    setMenu(!document.querySelector(".sidebar").classList.contains("menu-open")));
  // Esc closes it, as it does every other menu, back to its button.
  document.querySelector(".sidebar").addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !e.currentTarget.classList.contains("menu-open")) return;
    e.stopPropagation();
    setMenu(false);
    document.getElementById("menu-button").focus();
  });
  for (const button of document.querySelectorAll(".lang-switch button")) {
    button.addEventListener("click", () => setLang(button.dataset.lang));
  }
  radioKeys(document.querySelector(".lang-switch"), (button) => setLang(button.dataset.lang));
  applyLang();
  for (const button of document.querySelectorAll(".theme-switch button")) {
    button.addEventListener("click", () => setTheme(button.dataset.theme));
  }
  radioKeys(document.querySelector(".theme-switch"), (button) => setTheme(button.dataset.theme));
  applyTheme(["light", "dark"].includes(document.documentElement.dataset.theme) ? document.documentElement.dataset.theme : "auto");
  document.querySelector(".skip-link").addEventListener("click", (e) => {
    e.preventDefault();
    document.getElementById("main").focus();
  });
  attachSearch(document.getElementById("search-input"), document.getElementById("suggestions"));
  if (own) {
    state.data = JSON.parse(own.textContent);
    buildGroups();
    render();
  }
  // The archive and a session's page need none of the tunes (their data has the names):
  // drawn now, not after tunes.json, which carries on coming for the rest of the site.
  const early = !own && withoutTunes();
  if (early) render();
  try {
    state.data = await state.loaded;
  } catch (error) {
    if (own || early) return;  // the tune (or the archive, the session) is on the page already: keep it (other pages say so when opened)
    throw error;
  }
  state.complete = true;
  buildGroups();
  if (!own && !early) render();
  (window.requestIdleCallback ?? setTimeout)(() => loadAbcjs().catch(() => {}));
}
// Offline use (sw.js): once the page has loaded, keep a copy of the whole site, so it
// works in a pub with no signal and can be added to the home screen as an app.
// The piano notes for playback (2 MB) are kept as they're played; all of them are saved
// at once in the installed app, or once something has been played on this device (no
// sounds for someone who only reads the music), but not while the browser saves data,
// unless asked (the offline page's Save them now).
const saveAllSounds = () => (isInstalled() || state.played) && !navigator.connection?.saveData;

// A tune, a preview or a key has been played: on a computer, that's the go-ahead to save
// the rest of the piano's notes, on this visit and the next.
function soundPlayed() {
  if (state.played) return;
  state.played = true;
  try { localStorage.setItem("played", "1"); } catch {}
  if (state.offlineReady && saveAllSounds()) askWorker("save-sounds");
  if (state.noSignal) checkSignal();  // something played: perhaps a signal after all
  refreshOfflineCards();
}

const UPDATE_EVERY = 10 * 60 * 1000;

// Opens a page as a new visit, with the new version: from the saved copy, which is now
// all of it, so a poor signal doesn't keep the reader waiting (sw.js, "saved-next").
// (Without the worker's answer in half a second, it opens anyway, as any visit.)
function openUpdated(url) {
  let gone = false;
  const go = () => {
    if (gone) return;
    gone = true;
    if (url) location.assign(url); else location.reload();
  };
  const channel = new MessageChannel();
  channel.port1.onmessage = go;
  navigator.serviceWorker.controller?.postMessage("saved-next", [channel.port2]);
  setTimeout(go, 500);
}

if ("serviceWorker" in navigator && !EMBED) {
  // If the copy can't be saved (no signal part-way through, storage refused), say so
  // rather than "Saving…" for ever: the worker is then dropped ("redundant").
  const failed = () => { if (!state.offlineReady) { state.offlineFailed = true; refreshOfflineCards(); } };
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").then((registration) => {
    const worker = registration.installing;
    worker?.addEventListener("statechange", () => { if (worker.state === "redundant") failed(); });
  }).catch(failed));
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.sounds) { state.sounds = event.data.sounds; state.savingSounds = false; refreshOfflineCards(); }
  });
  // A page left open (a tab, or the app on a phone, which carries on where it was rather
  // than loading again) looks for a new version whenever it comes back into view, and
  // every UPDATE_EVERY ms while in view. Offline, or if the download breaks off, nothing
  // changes and it tries again later. Once the new version is saved in full, the worker
  // takes over and the next page opened loads it (openUpdated): never the page being
  // read or played from.
  let checked = Date.now();
  const checkForUpdate = () => {
    if (document.hidden || !navigator.onLine || Date.now() - checked < UPDATE_EVERY) return;
    checked = Date.now();
    navigator.serviceWorker.getRegistration().then((registration) => registration?.update()).catch(() => {});
  };
  document.addEventListener("visibilitychange", checkForUpdate);
  window.addEventListener("online", () => { checked = 0; checkForUpdate(); });
  setInterval(checkForUpdate, UPDATE_EVERY);
  // The first worker taking over (a first visit) isn't a new version.
  let controlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (controlled) state.updated = true;
    controlled = true;
  });
  // The worker only becomes active once every file is saved.
  navigator.serviceWorker.ready.then(() => {
    state.offlineReady = true;
    state.offlineFailed = false;
    askWorker(saveAllSounds() ? "save-sounds" : "sounds?");
    checkSignal();
  });
}

// Printing: the score is drawn again with the tune's name, which it leaves out on screen
// (drawScore), and without it again afterwards.
window.addEventListener("beforeprint", () => {
  state.printing = true;
  state.redrawScore?.();
});
window.addEventListener("afterprint", () => {
  if (!state.printing) return;
  state.printing = false;
  state.redrawScore?.();
});

// The bar pinned to the top on a phone: its height, so the player can pin just under it
// (0 on a wider screen, where it isn't pinned).
const topbar = document.querySelector(".topbar");
if (topbar && "ResizeObserver" in window) {
  new ResizeObserver(() => document.documentElement.style.setProperty("--topbar-h",
    `${getComputedStyle(topbar).position === "sticky" ? topbar.offsetHeight : 0}px`)).observe(topbar);
}

start().catch(loadFailed);
