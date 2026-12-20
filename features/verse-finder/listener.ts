import { useSyncExternalStore } from "react"
import { getSavedAudioInput, openInput } from "@/features/settings/audio-input-panel"
import { digitsFromWords, refText, spotRefs, type SpottedRef } from "./spot-refs"
import { type Voice, voiceOf } from "./voice"
import { type Votes, applyCorrections, decide, hasBible, langName, learnFromSong, lyricNames, sureCorrections, vote } from "./song-learn"

// The live listener: opens the chosen audio input, cuts the sermon into
// stretches at the preacher's pauses, sends each stretch to speech
// recognition and keeps the transcript and the Bible references it hears.
// While a sentence is still going, it re-sends the stretch so far about
// once a second, so words appear (grey) before the pause; at the pause
// the final text replaces them. One instance for the whole app: it keeps
// listening when the panel is closed.

/** voice: low (male) or high (female) by pitch, when Voices is on */
/** lang: the language the line was spoken (and written) in, in a Russian / English
 *  service; each stretch is written in its own language, never translated */
export type Line = { id: number; text: string; at: number; refs: SpottedRef[]; voice?: Voice; lang?: "ru" | "en" }
/** confidence: 0-100, how sure it is the preacher meant this verse */
export type HeardRef = SpottedRef & { key: string; text: string; at: number; count: number; quoted?: boolean; spoken?: boolean; confidence: number }

/** how sure a reference said out loud is: full "book chapter verse" with the words
 *  "verse"/"стих" is near certain; a chapter alone, or one pieced together across two
 *  stretches, less so */
export function spokenConfidence(r: SpottedRef, joined: boolean): number {
  let c = r.verseStart ? 72 : 48
  if (/стих|verse|\d:\d/i.test(r.said)) c += 12
  if (/глав|chapter/i.test(r.said)) c += 6
  if (joined) c -= 12
  return Math.max(5, Math.min(95, c))
}
/** "verse 20", "verses 25 through 27", "20 стих", "стихи 25-27": a verse said on its
 *  own, after the book and chapter were said a moment before */
export function loneVerse(text: string): { start: number; end: number } | null {
  const t = digitsFromWords(text.toLowerCase())
  const m =
    t.match(/(?:verses?|стих(?:и|а|ов)?|ст\.)\s*(\d{1,3})(?:\s*(?:-|–|—|through|thru|to|and|по|до|и)\s*(\d{1,3}))?/) ||
    t.match(/(\d{1,3})(?:\s*(?:-|–|—|по|до)\s*(\d{1,3}))?(?:-?(?:й|ый|ой|ий))?\s*стих/)
  if (!m) return null
  const start = Number(m[1])
  const end = m[2] && Number(m[2]) >= start ? Number(m[2]) : start
  return start > 0 && start < 200 ? { start, end } : null
}
const PENDING_MS = 30_000 // how long a "book chapter" waits for its verse
const QUOTE_EVERY_MS = 600 // Bible text lookups while words are still coming
const GUESS_MS = 20_000 // "reading now?" fades when nothing matches for this long
const CHAPTER_MS = 600_000 // a chapter named is read from for this long (a verse found in it extends it)
const RECENT_MS = 20_000 // short phrases heard this recently are searched together

/** a verse found from its words: score (0-1) is how much of it was heard, and how distinctively */
export const quoteConfidence = (score: number) => Math.round(Math.min(95, 35 + score * 110))
/** the verses the words being read might be, each with how sure, best first */
export type QuoteGuess = { at: number; said: string; matches: { key: string; book: string; chapter: number; verse: number; text: string; confidence: number; both?: boolean }[] }
export function guessFrom(found: QuoteMatch[], said: string, at: number): QuoteGuess | undefined {
  const matches = found.slice(0, 5).map((m, i) => {
    let c = quoteConfidence(m.score)
    // a near tie with the best (parallel passages): neither is certain
    if (i === 0 && found[1] && found[1].score > m.score - 0.04) c -= 8
    if (i > 0) c = Math.min(c, quoteConfidence(found[0].score) - 3)
    return { key: `${m.book} ${m.chapter}:${m.verse}`, book: m.book, chapter: m.chapter, verse: m.verse, text: m.text, confidence: Math.max(5, c) }
  })
  return matches.length ? { at, said, matches } : undefined
}
/** heard again, or both said and quoted: more sure */
const reinforce = (a: number, b: number, both: boolean) => Math.min(99, Math.max(a, b) + (both ? 15 : 7))
export type QuoteMatch = {
  book: string
  chapter: number
  verse: number
  text: string
  score: number
  /** the verse in Synodal and King James numbering (0: no counterpart) */
  rstChapter?: number
  rstVerse?: number
  kjvChapter?: number
  kjvVerse?: number
}
/** a reference heard, checked against the Bible: a chapter or verse that
 *  isn't there was misheard ("John 3:61"), so it's dropped; a range running
 *  past the chapter's end is cut at it. Unchecked while counts aren't loaded. */
export function checkRef(r: SpottedRef, counts?: Record<string, number[] | undefined>): SpottedRef | null {
  const chapters = counts?.[r.book]
  if (!chapters) return r
  const n = chapters[r.chapter - 1]
  if (!n || r.chapter < 1) return null
  if (!r.verseStart) return r
  if (r.verseStart > n) return null
  return r.verseEnd && r.verseEnd > n ? { ...r, verseEnd: n } : r
}
/** a sermon and its translation read the same verse within this long */
export const BOTH_MS = 30_000
/** `now`: found from the newest words only (the chapter check), so it's the
 *  verse being read right now rather than one a moment ago */
export type QuoteFound = { tr: "RST" | "KJV"; found: QuoteMatch[]; at: number; now?: boolean }
/** one verse whatever Bible it was found in */
const canonKey = (m: QuoteMatch) =>
  m.kjvChapter && m.kjvVerse ? `${m.book} ${m.kjvChapter}:${m.kjvVerse}` : `${m.book} ${m.chapter}:${m.verse}`
/** "Reading now?" from the Russian and the English found together: a verse
 *  both languages read is near certain. `heard` is what was just looked up;
 *  `earlier` the other language's last finds, which only back up a verse
 *  heard now (they don't bring back an old one). Numbered as `numbering`. */
export function fuseGuess(heard: QuoteFound[], earlier: QuoteFound[], said: string, now: number, numbering: "RST" | "KJV"): QuoteGuess | undefined {
  const byKey = new Map<string, { conf: Partial<Record<"RST" | "KJV", number>>; m: Partial<Record<"RST" | "KJV", QuoteMatch>>; now?: boolean }>()
  const add = (f: QuoteFound, onlyKnown: boolean) => {
    const g = guessFrom(f.found, said, f.at)
    g?.matches.forEach((gm, i) => {
      const m = f.found[i]
      const k = canonKey(m)
      if (onlyKnown && !byKey.has(k)) return
      const e = byKey.get(k) ?? { conf: {}, m: {} }
      if ((e.conf[f.tr] ?? 0) < gm.confidence) {
        e.conf[f.tr] = gm.confidence
        e.m[f.tr] = m
      }
      if (f.now && !onlyKnown && gm.confidence >= 60) e.now = true
      byKey.set(k, e)
    })
  }
  heard.forEach((f) => add(f, false))
  earlier.filter((f) => now - f.at < BOTH_MS && !heard.some((h) => h.tr === f.tr)).forEach((f) => add(f, true))
  const matches = [...byKey.values()].map(({ conf, m, now: isNow }) => {
    const both = conf.RST !== undefined && conf.KJV !== undefined
    let c = both ? Math.min(99, Math.round(100 - ((100 - conf.RST!) * (100 - conf.KJV!)) / 100) + 5) : (conf.RST ?? conf.KJV)!
    // the verse the newest words are from beats one the last few seconds point to
    if (isNow) c = Math.min(both ? 99 : 97, c + 10)
    const shown = m[numbering] ?? (m.RST || m.KJV)!
    const [chapter, verse] =
      numbering === "RST" ? [shown.rstChapter || shown.chapter, shown.rstVerse || shown.verse] : [shown.kjvChapter || shown.chapter, shown.kjvVerse || shown.verse]
    return { key: `${shown.book} ${chapter}:${verse}`, book: shown.book, chapter, verse, text: shown.text, confidence: c, both }
  })
  matches.sort((a, b) => b.confidence - a.confidence)
  return matches.length ? { at: now, said, matches: matches.slice(0, 5) } : undefined
}
/** the numbering verses go on screen in: the primary Bible's */
export function screenNumbering(): "RST" | "KJV" {
  try {
    return JSON.parse(localStorage.getItem("neoprojector.bibleTranslations") || "{}").primary === "RST" ? "RST" : "KJV"
  } catch {
    return "KJV"
  }
}
/** John 3:16, looked up when listening starts to prove each Bible's search works */
const SELF_TEST: Record<string, string> = {
  RST: "ибо так возлюбил бог мир что отдал сына своего единородного",
  KJV: "for god so loved the world that he gave his only begotten son",
}
const CYR_WORD = /[а-яё]/i
const LAT_WORD = /[a-z]/i
/** the Russian words and the English words of a stretch, each for its own Bible */
export function splitLanguages(text: string): { RST: string; KJV: string } {
  const ru: string[] = []
  const en: string[] = []
  for (const w of text.split(/\s+/)) {
    if (CYR_WORD.test(w)) ru.push(w)
    else if (LAT_WORD.test(w)) en.push(w)
  }
  return { RST: ru.join(" "), KJV: en.join(" ") }
}
export type ListenState = {
  status: "idle" | "starting" | "listening" | "error"
  error?: string
  model?: string
  input?: string
  inputMissing?: boolean
  lines: Line[]
  partial: string
  refs: HeardRef[]
  /** verses being read right now without a reference, from the Bible text */
  guess?: QuoteGuess
  level: number // dBFS, live
  speaking: boolean
  busy: boolean // recognition running
  /** recent recognition time per phrase, ms */
  latency?: number
  /** the last phrase recognised, for diagnostics */
  phrase?: { n: number; sec: number; ms: number; text: string; dropped?: string }
  /** Auto language: what it settled on ("ru", "es", "both"…); unset while still listening for it */
  detected?: string
  /** a song is on screen (Learn during songs) */
  song?: boolean
}

export type Transcriber = {
  start: (modelId: string) => Promise<{ model: string; modelId?: string; mode?: string; gpu?: boolean; draft?: boolean }>
  /** installed speech model ids (for Auto speed) */
  installed?: () => Promise<string[]>
  /** verses the words heard quote (Bible text match) */
  findQuote?: (text: string, translation: string) => Promise<QuoteMatch[]>
  /** the second check: one phrase against the verses of the chapter the preacher named */
  findInChapter?: (text: string, translation: string, book: string, chapter: number, chapterIn: string) => Promise<QuoteMatch[]>
  /** verses in each chapter of each book (index 0 = chapter 1), to check a reference heard */
  verseCounts?: (translation: string) => Promise<Record<string, number[] | undefined>>
  stop: () => Promise<void>
  transcribe: (pcmBase64: string, opts: { language: string; prompt: string; draft?: boolean }) => Promise<string>
  /** transcribe and say which language was heard (for Auto language) */
  transcribeDetect?: (pcmBase64: string, opts: { language: string; prompt: string }) => Promise<{ text: string; language: string; prob: number }>
}

const RATE = 16000
const FRAME = 2048 // 128 ms at 16 kHz
const FRAME_MS = (FRAME / RATE) * 1000
const PREROLL = 5 // frames kept before speech starts (~640 ms: soft first syllables)
const FLOOR_WINDOW = 117 // ~15 s of frame levels the noise floor is measured over
const CARRY_MS = 1200 // a blip this close before the next phrase joins it instead of being thrown away
// short stretches: a line can't show before its stretch ends, so a preacher who
// never pauses waited 8-14 s per line; the prompt carries the context across cuts
const END_SILENCE = 4 // ~510 ms of quiet ends a stretch
const SOFT_MAX = Math.round(4000 / FRAME_MS) // after 4 s, cut at the next dip
const HARD_MAX = Math.round(7000 / FRAME_MS)
const PARTIAL_EVERY = 1200 // ms
// GigaAM answers in ~0.1 s, so with it the waiting is all in the stretching:
// shorter stretches and live text twice a second (words on screen ~0.5 s after
// they're said, the finished line ~0.4 s after a pause, never more than ~4 s)
// endSilence 3 (384 ms) cut mid-sentence at a preacher's breath and words at the cuts were lost
const QUICK = { endSilence: 5, softMax: Math.round(4000 / FRAME_MS), hardMax: Math.round(6000 / FRAME_MS), partialEvery: 450 }
const NORMAL = { endSilence: END_SILENCE, softMax: SOFT_MAX, hardMax: HARD_MAX, partialEvery: PARTIAL_EVERY }
const MAX_LINES = 400
const CATCHUP_MAX = 25 * RATE // merge queued phrases up to 25 s into one run
const DRAFT_MAX = 8 * RATE

// Auto speed: most accurate first; step down when it can't keep up, climb back when it's fast
// GigaAM first: ~0.1 s a phrase and better Russian than Whisper; base is too weak
// for Russian lines: it only drafts the grey text
export const LADDER = ["gigaam-v4", "whisper-turbo", "whisper-small"]
const LAG_MS = 3000 // a phrase slower than this (or a backlog) counts as lagging
const FAST_MS = 900
const LAGS_TO_DROP = 2
const FASTS_TO_CLIMB = 15
const CLIMB_LOCK_MS = 5 * 60_000 // after dropping, stay down at least this long

// things whisper "hears" in silence or music
const JUNK = [
  /продолжение следует/i, /субтитр/i, /редактор/i, /спасибо за просмотр/i, /подписывайтесь/i,
  /thank you for watching/i, /^[\s\p{P}]*(you|thank you|bye)[\s\p{P}]*$/iu, /^\[.*\]$/, /^\(.*\)$/, /amara\.org/i, /dimatorzok/i,
  /^[^\p{L}]*$/u, // no letters at all: "?", "3.", "3. ?" (whisper on noise)
  // Ukrainian letters and French/Polish/Spanish accents: whisper guessing the wrong
  // language (Russian and English use neither)
  /[іїєґ]/iu, /[à-öø-ÿāăąćčďđēėęěğīįıłńňōőœřśşšťūůűųźżž]/iu,
]
const WRONG_LETTERS = JUNK.slice(-2)
/** anyLetters: a language other than Russian and English was chosen or detected, so its letters are real */
export const isJunk = (t: string, anyLetters = false) => JUNK.some((r) => !(anyLetters && WRONG_LETTERS.includes(r)) && r.test(t.trim()))

const LANG_KEY = "neoprojector.verseai.language"
// "both": a sermon with its translation (Russian and English, one after the other)
// "auto": any language. Whisper guessing every short stretch on its own put French,
// Ukrainian and Polish lines in a Russian sermon, so Auto listens until it has
// ~20 s of clear speech (singing counts), then locks that language for the service.
export const getLanguage = () => {
  const l = localStorage.getItem(LANG_KEY)
  return l === "en" || l === "both" || l === "auto" ? l : "ru"
}
/** Auto language: what it locked on; unset while still listening for it */
let locked: string | undefined
/** the language in use: the setting, or what Auto locked on ("auto" until then) */
export const activeLanguage = () => (getLanguage() === "auto" ? locked || "auto" : getLanguage())
/** what whisper is told: it picks per stretch in a two-language sermon (GigaAM
 *  writes both as they are, whatever it's told) */
const speechLang = () => {
  const l = activeLanguage()
  return l === "both" ? "auto" : l
}
/** a language other than Russian and English: its letters aren't whisper's mistakes */
const otherLetters = () => !["ru", "en", "both", "auto"].includes(activeLanguage())
const CYRILLIC = /[а-яё]/i
/** the Bible translation that matches the words: Synodal for Russian, KJV for English */
export const translationFor = (text: string) => (CYRILLIC.test(text) ? "RST" : "KJV")
/** languages whisper mistakes Russian for (Cyrillic ones); any other wrong guess
 *  in a Russian / English service was English */
const NEAR_RU = new Set(["uk", "be", "bg", "sr", "mk", "kk", "ky", "tg", "mn", "tt", "ba"])
/** a line's language in a Russian / English service, by its letters */
const lineLang = (text: string): Line["lang"] => (ruEn() ? (CYRILLIC.test(text) ? "ru" : "en") : undefined)
/** a sermon in Russian and / or English (a fixed setting, or what Auto locked on) */
const ruEn = () => ["ru", "en", "both"].includes(activeLanguage())
export const setLanguage = (l: string) => {
  localStorage.setItem(LANG_KEY, l)
  // picking Auto again listens for the language afresh
  locked = undefined
  shared?.languageChanged()
}
const AUTO_KEY = "neoprojector.verseai.autoStart"
/** Start listening when NeoProjector opens (on unless turned off in Settings). */
export const getAutoStart = () => localStorage.getItem(AUTO_KEY) !== "0"
export const setAutoStart = (on: boolean) => localStorage.setItem(AUTO_KEY, on ? "1" : "0")
const MODEL_KEY = "neoprojector.verseai.speechModel"

// ---------- smart features (Live sermon › Smart) ----------
const flag = (key: string, def: boolean) => ({
  get: () => (localStorage.getItem(key) ?? (def ? "1" : "0")) === "1",
  set: (on: boolean) => localStorage.setItem(key, on ? "1" : "0"),
})
/** learn the preacher's names and words, and give them to the model as hints */
export const smartLearning = flag("neoprojector.verseai.learn", true)
/** find verses quoted without a reference */
export const quoteFinding = flag("neoprojector.verseai.quotes", true)
/** while a song is on screen: compare what's sung with the lyrics and learn from it */
export const songLearning = flag("neoprojector.verseai.songLearn", true)
/** while a song is on screen: no verse pop-ups (lyrics often quote Scripture) */
export const songPause = flag("neoprojector.verseai.songPause", true)
/** colour transcript lines by voice pitch: blue low (male), pink high (female); off unless turned on */
export const voiceColors = flag("neoprojector.verseai.voices", false)

const WORDS_KEY = "neoprojector.verseai.wordsToKnow"
/** names and words typed in by the operator (pastor, church, places) */
export const getWordsToKnow = () => localStorage.getItem(WORDS_KEY) || ""
export const setWordsToKnow = (s: string) => localStorage.setItem(WORDS_KEY, s)

const LEARNED_KEY = "neoprojector.verseai.learned"
type Learned = Record<string, number>
export const getLearned = (): Learned => {
  try {
    return JSON.parse(localStorage.getItem(LEARNED_KEY) || "{}")
  } catch {
    return {}
  }
}
export const forgetLearned = () => localStorage.removeItem(LEARNED_KEY)
/** most heard learned words, best first */
export const topLearned = (n: number) =>
  Object.entries(getLearned())
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([w]) => w)

const COMMON = new Set(
  "это этот эта эти который которые когда потому чтобы сегодня сказал сказали говорит говорил может можно нужно очень только всегда теперь здесь вместе потом тогда because people there their would should about which these those today really".split(" ")
)
/** words worth learning from a line: names (capitalised mid-sentence) and long words */
export function learnableWords(text: string): string[] {
  const words = text.split(/\s+/)
  const out: string[] = []
  words.forEach((raw, i) => {
    const w = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")
    if (w.length < 4 || COMMON.has(w.toLowerCase())) return
    const prev = words[i - 1] || ""
    const name = i > 0 && !/[.!?…]$/.test(prev) && /^\p{Lu}/u.test(w)
    if (name || w.length >= 8) out.push(name ? w : w.toLowerCase())
  })
  return out
}
function learn(text: string) {
  if (!smartLearning.get()) return
  learnWords(learnableWords(text))
}
function learnWords(ws: string[]) {
  if (!ws.length) return
  const m = getLearned()
  for (const w of ws) m[w] = (m[w] || 0) + 1
  // keep the 400 most heard
  const keep = Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 400)
  localStorage.setItem(LEARNED_KEY, JSON.stringify(Object.fromEntries(keep)))
}

/** Speed: accurate = turbo, fast = small, auto = most accurate that keeps up */
export type Speed = "accurate" | "auto" | "fast"
export const getSpeed = (): Speed => {
  const m = getSpeechModel()
  return m === "whisper-turbo" ? "accurate" : m === "gigaam-v4" || m === "whisper-small" || m === "whisper-base" ? "fast" : "auto"
}
export const setSpeed = (s: Speed) => setSpeechModel(s === "accurate" ? "whisper-turbo" : s === "fast" ? "gigaam-v4" : "")
export const getSpeechModel = () => localStorage.getItem(MODEL_KEY) || ""
export const setSpeechModel = (m: string) => localStorage.setItem(MODEL_KEY, m)

const SEED: Record<string, string> = {
  ru: "Проповедь. Евангелие от Иоанна 3:16. Послание к Римлянам 8:28. Псалом 22.",
  en: "Sermon. John 3:16. Romans 8:28. Psalm 23.",
  auto: "",
  both: "Проповедь. Sermon. Иоанна 3:16. John 3:16.",
}

/** Gain that brings the stretch's peak to about -3 dBFS (at most 20x): a faint
 *  pulpit feed on the line input otherwise reaches whisper too quiet to read. */
export function normalGain(samples: Float32Array): number {
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i])
    if (a > peak) peak = a
  }
  return peak > 0 ? Math.min(20, 0.7 / peak) : 1
}

function toBase64(samples: Float32Array): string {
  const pcm = new Int16Array(samples.length)
  const g = normalGain(samples)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] * g))
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  const bytes = new Uint8Array(pcm.buffer)
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

const concat = (frames: Float32Array[]) => {
  const out = new Float32Array(frames.reduce((a, f) => a + f.length, 0))
  let o = 0
  for (const f of frames) {
    out.set(f, o)
    o += f.length
  }
  return out
}

export class Listener {
  state: ListenState = { status: "idle", lines: [], partial: "", refs: [], level: -100, speaking: false, busy: false }
  private subs = new Set<() => void>()
  private stopAudio: (() => void) | null = null
  private seq = 0
  // stretching
  private pre: Float32Array[] = []
  private seg: Float32Array[] = []
  private quiet = 0
  private floor = -60
  private levels: number[] = []
  private carry: { frames: Float32Array[]; at: number } | undefined
  /** audio not sent for recognition: a blip thrown away (for the log) */
  onSkip?: (ms: number) => void
  private lastPartial = 0
  private partialBusy = false
  private finals: Float32Array[] = [] // waiting to be recognised, in order
  private finalBusy = false
  private gen = 0 // bumps on stop so late answers are dropped
  private previews = true
  private draft = false // a second, small model drafts the grey text in parallel
  private inflight = new Map<number, Float32Array>() // stretches being recognised, by number
  private workers = 1 // parallel recognition runs (2 in whisper-cli mode)
  private active = 0
  private issued = 0
  private written = 0
  private done = new Map<number, { text: string; ms: number; sec: number }>()
  private finalsDone = 0
  private auto = false
  private ladder: string[] = []
  private rung = 0
  private lags = 0
  private fasts = 0
  private climbAfter = 0
  private hw = { mode: "", gpu: false, model: "" }
  private timing = NORMAL
  private pending?: SpottedRef & { at: number } // "book chapter" said, verse not yet
  private votes: Votes = {} // Auto language: speech heard per language
  // Russian / English service: the language the last stretch was in (previews of the
  // next one start in it), and how many stretches came in the other language since Auto locked one
  private lastLang: "ru" | "en" = "ru"
  private others = 0
  private gigaam = false // the Russian-only model is running: no language to detect
  // the song on screen: its slide and the one before (the singing runs behind the slides)
  private song?: { lyrics: string; prev: string }
  private roomFloor?: number // the noise floor before the music started

  constructor(private engine: Transcriber) {}

  subscribe = (fn: () => void) => {
    this.subs.add(fn)
    return () => this.subs.delete(fn)
  }
  private set(p: Partial<ListenState>) {
    this.state = { ...this.state, ...p }
    this.subs.forEach((f) => f())
  }

  async start() {
    if (this.state.status === "starting" || this.state.status === "listening") return
    this.set({ status: "starting", error: undefined })
    const gen = ++this.gen
    // build the Bible text indexes now, so the first quote lookup is instant
    this.onDiag?.(`verse search: ${quoteFinding.get() ? "on" : "OFF (Settings)"} · language ${getLanguage()} · chapter check ${this.engine.findInChapter ? "yes" : "no"}`)
    if (quoteFinding.get() && this.engine.findQuote)
      for (const tr of ["RST", "KJV"])
        this.engine
          .findQuote(SELF_TEST[tr], tr)
          .then((m) => this.onDiag?.(`verse search self-test ${tr}: ${m[0] ? `${m[0].book} ${m[0].chapter}:${m[0].verse} ${Math.round(m[0].score * 100)}%` : "NOTHING FOUND"}`))
          .catch((e) => this.onDiag?.(`verse search: ${tr} Bible didn't load: ${e instanceof Error ? e.message : String(e)}`))
    if (this.engine.verseCounts && !this.counts.RST) {
      for (const tr of ["RST", "KJV"] as const)
        this.engine.verseCounts(tr).then((c) => (this.counts[tr] = c)).catch(() => {})
    }
    try {
      const saved = getSavedAudioInput()
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput")
      const dev = saved && (devs.find((d) => d.deviceId === saved.deviceId) || devs.find((d) => d.label === saved.label))
      // open the microphone first: it fails fast, the model takes seconds
      const stream = await openInput(dev ? dev.deviceId : undefined)
      let pref = getSpeechModel()
      // Fast (GigaAM) with English possible: Whisper instead (see the ladder below)
      if (pref.startsWith("gigaam") && getLanguage() !== "ru") {
        this.onDiag?.("speech: Max speed model (GigaAM) is Russian only: using Whisper so English stays English")
        pref = ""
      }
      this.auto = !pref || pref === "auto"
      this.lags = this.fasts = this.climbAfter = 0
      this.ladder = []
      if (this.auto && this.engine.installed) {
        const have = await this.engine.installed().catch(() => [] as string[])
        // GigaAM knows Russian only: it wrote an interpreter's English as Russian-sounding
        // words. Only when the service is set to Russian alone; Auto and RU + EN need Whisper,
        // which says what language it heard
        this.ladder = LADDER.filter((id) => have.includes(id) && !(getLanguage() !== "ru" && id.startsWith("gigaam")))
      }
      const r = await this.engine.start(this.auto ? this.ladder[0] || "" : pref)
      this.rung = Math.max(0, this.ladder.indexOf(r.modelId || ""))
      this.gigaam = (r.modelId || "").startsWith("gigaam")
      this.relisten()
      const { mode, gpu } = r
      this.hw = { mode: mode || "", gpu: !!gpu, model: r.model }
      this.timing = (r.modelId || "").startsWith("gigaam") ? QUICK : NORMAL
      // one whisper-cli run per phrase: no preview runs, they'd queue up behind the real ones,
      // unless a second (small) model drafts them alongside
      this.draft = !!r.draft
      // one accurate run at a time: two side by side measured slower on the church PC
      this.workers = 1
      this.previews = mode !== "cli" || this.draft
      if (gen !== this.gen) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      const track = this.wire(stream, gen, dev?.deviceId)
      this.set({
        status: "listening",
        model: this.label(),
        input: track?.label || dev?.label || "Default input",
        inputMissing: !!saved && !dev,
      })
    } catch (e) {
      if (gen !== this.gen) return
      const name = (e as { name?: string })?.name
      const msg =
        name === "NotAllowedError"
          ? "Windows blocked the microphone. Settings › Privacy & security › Microphone: allow desktop apps."
          : name === "NotReadableError"
            ? "The audio input is busy in another program, or failed to open."
            : String((e as Error)?.message || e)
      this.set({ status: "error", error: msg })
      this.teardown()
    }
  }

  /** feed an input's audio to the listener; if Windows drops the input, open it again */
  private wire(stream: MediaStream, gen: number, deviceId?: string, tries = 0) {
    const ctx = new AudioContext({ sampleRate: RATE })
    const src = ctx.createMediaStreamSource(stream)
    const proc = ctx.createScriptProcessor(FRAME, 1, 1)
    const mute = ctx.createGain()
    mute.gain.value = 0
    proc.onaudioprocess = (e) => this.onFrame(new Float32Array(e.inputBuffer.getChannelData(0)))
    src.connect(proc)
    proc.connect(mute)
    mute.connect(ctx.destination)
    const stopAudio = () => {
      proc.disconnect()
      src.disconnect()
      stream.getTracks().forEach((t) => t.stop())
      ctx.close().catch(() => {})
    }
    this.stopAudio = stopAudio
    const track = stream.getAudioTracks()[0]
    const started = Date.now()
    track?.addEventListener("ended", async () => {
      if (gen !== this.gen || this.stopAudio !== stopAudio) return
      stopAudio()
      this.stopAudio = null
      // the driver resets or another program grabs the input for a moment:
      // keep the speech model running and open the input again
      const n = Date.now() - started > 60_000 ? 0 : tries + 1
      for (let i = 0; i < 10 && n < 5; i++) {
        await new Promise((r) => setTimeout(r, 500 + i * 500))
        if (gen !== this.gen) return
        try {
          const again = await openInput(deviceId)
          if (gen !== this.gen) {
            again.getTracks().forEach((t) => t.stop())
            return
          }
          const t = this.wire(again, gen, deviceId, n)
          this.set({ status: "listening", error: undefined, input: t?.label || this.state.input })
          this.onReconnect?.(t?.label || "")
          return
        } catch {
          // not back yet
        }
      }
      if (gen !== this.gen) return
      this.set({ status: "error", error: "The audio input was disconnected. Check the cable or the USB interface, then start again." })
      this.teardown()
    })
    return track
  }
  /** told when the input dropped and was opened again (for the log) */
  onReconnect?: (label: string) => void

  async stop() {
    this.gen++
    this.teardown()
    this.set({ status: "idle", partial: "", level: -100, speaking: false, busy: false })
  }

  private teardown() {
    this.stopAudio?.()
    this.stopAudio = null
    this.pre = []
    this.seg = []
    this.levels = []
    this.carry = undefined
    this.finals = []
    this.inflight.clear()
    this.done.clear()
    this.active = 0
    this.written = this.issued = 0
    this.partialBusy = this.finalBusy = false
    this.engine.stop().catch(() => {})
  }

  /** the language setting changed: Auto on the Russian-only model switches to Whisper (Auto speed) */
  async languageChanged() {
    if (getLanguage() === "auto" && this.gigaam && this.auto && this.state.status === "listening") {
      await this.stop()
      await this.start()
    } else this.relisten()
  }

  /** Auto language: forget what was locked and listen for the language again */
  relisten() {
    locked = undefined
    this.votes = {}
    this.others = 0
    this.lastLang = getLanguage() === "en" ? "en" : "ru"
    if (getLanguage() === "auto" && this.gigaam) this.lock("ru", "Max speed model (GigaAM) is Russian only")
    else this.set({ detected: undefined })
  }

  private lock(lang: string, why: string) {
    locked = lang
    this.set({ detected: lang })
    this.onDiag?.(`language: locked ${langName(lang)} (${why})${hasBible(lang) ? "" : " · no Bible in this language: transcript only"}`)
  }

  /** recognise a stretch; in Auto language, count what whisper heard in finished
   *  phrases (previews re-send the same audio) until there's enough to lock */
  private hear(audio: Float32Array, kind: "final" | "preview" | "draft" = "final"): Promise<string> {
    // Russian / English: every finished stretch is written in the language it was
    // spoken in. Told one language, whisper translated the other into it (the
    // interpreter's English came out in Russian). Previews start in the last
    // stretch's language; the finished line settles it.
    const twoWay = ruEn() && !this.gigaam && !!this.engine.transcribeDetect
    const opts = { language: twoWay ? this.lastLang : speechLang(), prompt: this.prompt() }
    const draft = kind === "draft"
    if (kind === "final" && this.engine.transcribeDetect && (twoWay || (getLanguage() === "auto" && !locked)))
      return this.hearDetect(audio, { ...opts, language: "auto" })
    return this.engine.transcribe(toBase64(audio), draft ? { ...opts, draft: true } : opts)
  }

  private async hearDetect(audio: Float32Array, opts: { language: string; prompt: string }): Promise<string> {
    const h = await this.engine.transcribeDetect!(toBase64(audio), opts)
    const wasLocked = locked
    if (!locked) {
      this.votes = vote(this.votes, h.language, h.prob, audio.length / RATE)
      const l = decide(this.votes)
      if (l) {
        const share = Object.entries(this.votes).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ")
        this.lock(l, `${this.song ? "heard in singing" : "heard"}: ${share}`)
      }
    }
    if (!ruEn()) return h.text
    if (h.language === "ru" || h.language === "en") {
      // Auto locked one of the two, and the other keeps coming (an interpreter): both
      if (getLanguage() === "auto" && wasLocked && wasLocked !== "both" && h.language !== wasLocked && h.prob >= 0.7) {
        if (++this.others >= 3) this.lock("both", `${langName(h.language)} heard too`)
      }
      this.lastLang = h.language
      return h.text
    }
    // a close language (Ukrainian for Russian, Dutch for English…): say it again in
    // the nearer of the two
    const lang = NEAR_RU.has(h.language) ? "ru" : "en"
    this.lastLang = lang
    return this.engine.transcribe(toBase64(audio), { ...opts, language: lang })
  }

  /**
   * The song slide on screen (lyrics), or null when no song is live. Told by
   * the app whenever the live slide changes.
   */
  setSong(lyrics: string | null) {
    const was = this.song
    if (lyrics) {
      if (was?.lyrics === lyrics) return
      if (!was) {
        // remember the room's quiet before the music, to go back to it after
        this.roomFloor = this.levels.length ? this.floor : undefined
        this.onDiag?.(`song on screen${songLearning.get() ? ": learning while it's sung" : ""} · room floor ${this.roomFloor?.toFixed(0) ?? "?"} dB`)
      }
      this.song = { lyrics, prev: was?.lyrics || "" }
      if (songLearning.get() && smartLearning.get()) learnWords(lyricNames(lyrics))
      this.set({ song: true })
    } else if (was) {
      this.song = undefined
      // the music raised the noise floor: back to the room's quiet, so the preacher's
      // first words aren't taken for background
      if (this.roomFloor !== undefined) {
        const music = this.floor
        this.levels = []
        this.floor = this.roomFloor
        this.onDiag?.(`song over: floor back from ${music.toFixed(0)} dB (music) to ${this.roomFloor.toFixed(0)} dB (room)`)
      }
      this.set({ song: false })
    }
  }

  /** a song is on screen and verse pop-ups wait for it to end */
  private paused() {
    return !!this.song && songPause.get()
  }

  /** the words the model is known to mishear, fixed (learned during songs) */
  private fix(text: string) {
    return songLearning.get() && !this.song ? applyCorrections(text) : text
  }

  clear() {
    this.lastFound = []
    this.chapterCtx = undefined
    this.set({ lines: [], partial: "", refs: [], guess: undefined })
  }

  // ---------- cutting the audio into stretches ----------
  private onFrame(f: Float32Array) {
    let sum = 0
    for (const s of f) sum += s * s
    const db = sum ? 10 * Math.log10(sum / f.length) : -100
    // the room's noise floor: the 10th percentile of the last ~15 s. It used to drop at
    // once and rise 0.05 dB a frame without limit, so in a reverberant room it crept
    // up during a long sermon until softer words no longer counted as speech
    this.levels.push(db)
    if (this.levels.length > FLOOR_WINDOW) this.levels.shift()
    const sorted = [...this.levels].sort((a, b) => a - b)
    this.floor = Math.min(sorted[Math.floor(sorted.length * 0.1)], db < this.floor ? db : this.floor + 0.05)
    const loud = db > Math.max(this.floor + 10, -55)

    if (!this.seg.length) {
      this.pre.push(f)
      if (this.pre.length > PREROLL) this.pre.shift()
      if (loud) {
        // a blip just before: it was the start of this phrase, keep it
        const c = this.carry && performance.now() - this.carry.at < CARRY_MS ? this.carry.frames : []
        if (!c.length && this.carry) this.onSkip?.(this.carry.frames.length * FRAME_MS)
        this.carry = undefined
        this.seg = [...c, ...this.pre]
        this.pre = []
        this.quiet = 0
        this.lastPartial = performance.now()
      }
    } else {
      this.seg.push(f)
      this.quiet = loud ? 0 : this.quiet + 1
      const n = this.seg.length
      const dip = db < Math.max(this.floor + 13, -52)
      const t = this.timing
      if ((this.quiet >= t.endSilence && n > 8) || (n >= t.softMax && dip) || n >= t.hardMax) {
        // keep the trailing quiet: a soft last syllable sits in it
        this.finals.push(concat(this.seg))
        this.seg = []
        this.quiet = 0
        this.pump()
        if (this.draft) this.partial() // draft the finished phrase right away
      } else if (this.quiet >= t.endSilence && n <= 8) {
        // a cough, a click or a short soft word: held, and joined to the next phrase if one follows
        if (this.carry) this.onSkip?.(this.carry.frames.length * FRAME_MS)
        this.carry = { frames: this.seg, at: performance.now() }
        this.seg = []
      } else if (performance.now() - this.lastPartial > t.partialEvery && n > 4) {
        this.lastPartial = performance.now()
        this.partial()
      }
    }
    this.set({ level: db, speaking: this.seg.length > 0 })
  }

  private prompt() {
    const lang = activeLanguage()
    // only clean recent lines: a looped or garbled line in the prompt makes whisper repeat it
    const recent = this.state.lines
      .slice(-2)
      .map((l) => l.text)
      .filter((t) => {
        const w = t.toLowerCase().split(/\s+/).filter(Boolean)
        return w.length > 0 && new Set(w).size / w.length > 0.6
      })
      .join(" ")
      .slice(-160)
    // smart: the names and words this church uses, so whisper spells them right
    const known = getWordsToKnow().split(/[,\n]/).map((w) => w.trim()).filter(Boolean).slice(0, 20).join(", ")
    const learned = smartLearning.get() ? topLearned(20).join(", ") : ""
    // the right spelling of words it's misheard in songs
    const fixed = songLearning.get() ? [...new Set(sureCorrections().map((c) => c.to))].slice(0, 10).join(", ") : ""
    const hints = [known, learned, fixed].filter(Boolean).join(", ").slice(0, 220)
    return [SEED[lang] || "", hints ? `${hints}.` : "", recent].filter(Boolean).join(" ")
  }

  private async partial() {
    if (this.draft) return this.draftPartial()
    // finals first: never let a partial delay a finished sentence
    // previews only when recognition is quick: on a slow engine they'd hold up the real lines
    if (!this.previews || (this.state.latency ?? 0) > 1500 || this.partialBusy || this.finalBusy || this.finals.length) return
    this.partialBusy = true
    const gen = this.gen
    try {
      const text = this.fix(await this.hear(concat(this.seg), "preview"))
      if (gen === this.gen && this.seg.length && !isJunk(text, otherLetters())) {
        this.set({ partial: text })
        this.quoteSoon(text)
      }
    } catch {
      // the final will report errors
    } finally {
      this.partialBusy = false
    }
  }

  /** Two models: the small one drafts everything not yet written by the accurate one. */
  private async draftPartial() {
    if (this.partialBusy) return
    // only what's not yet sent for the accurate line: the sentence being spoken
    const parts = this.seg.length ? [...this.seg] : [...this.finals]
    if (!parts.length) return
    let audio = concat(parts)
    // only the newest 8 s: a long draft competes with the accurate run for the processor
    if (audio.length > DRAFT_MAX) audio = audio.subarray(audio.length - DRAFT_MAX)
    this.partialBusy = true
    const gen = this.gen
    const done = this.finalsDone
    try {
      const text = this.fix(await this.hear(audio, "draft"))
      // a line landed meanwhile: this draft repeats it, the next one won't
      if (gen === this.gen && done === this.finalsDone && !isJunk(text, otherLetters())) {
        this.set({ partial: text })
        this.quoteSoon(text)
      }
    } catch {
      // the final will report errors
    } finally {
      this.partialBusy = false
    }
  }

  private label(note = "") {
    const { model, gpu, mode } = this.hw
    return `${model}${this.draft ? " + live text" : ""}${gpu ? " · graphics card" : " · processor"}${mode === "cli" && !this.draft ? " · no live preview" : ""}${this.auto ? " · auto speed" : ""}${note ? ` · ${note}` : ""}`
  }

  /** Auto speed: after each phrase, decide whether to switch model. */
  private async tune(ms: number, gen: number) {
    if (!this.auto || this.ladder.length < 2) return
    const backlog = this.finals.length
    if (backlog >= 2 || ms > LAG_MS) {
      this.lags++
      this.fasts = 0
    } else if (ms < FAST_MS && backlog === 0) {
      this.fasts++
      this.lags = 0
    } else {
      this.lags = 0
    }
    let to = -1
    let note = ""
    if (this.lags >= LAGS_TO_DROP && this.rung < this.ladder.length - 1) {
      to = this.rung + 1
      note = "switched to a faster model to keep up"
      this.climbAfter = Date.now() + CLIMB_LOCK_MS
    } else if (this.fasts >= FASTS_TO_CLIMB && this.rung > 0 && Date.now() > this.climbAfter) {
      to = this.rung - 1
      note = "fast enough: switched to a more accurate model"
    }
    if (to < 0) return
    this.lags = this.fasts = 0
    try {
      // never hang on a switch: give up after 40 s and keep going on the current model
      const r = await Promise.race([
        this.engine.start(this.ladder[to]),
        new Promise<never>((_, bad) => setTimeout(() => bad(new Error("switch timed out")), 40_000)),
      ])
      if (gen !== this.gen) return
      this.rung = Math.max(0, this.ladder.indexOf(r.modelId || this.ladder[to]))
      this.hw = { mode: r.mode || "", gpu: !!r.gpu, model: r.model }
      this.timing = (r.modelId || "").startsWith("gigaam") ? QUICK : NORMAL
      this.gigaam = (r.modelId || "").startsWith("gigaam")
      this.draft = !!r.draft
      this.workers = 1
      this.previews = r.mode !== "cli" || this.draft
      this.set({ model: this.label(note), latency: undefined })
    } catch {
      // keep the current model
    }
  }

  /**
   * Recognises finished stretches. With parallel workers (whisper-cli mode) two
   * runs work on consecutive stretches at once when they queue up; lines are
   * still added in order.
   */
  private async pump() {
    const gen = this.gen
    const max = this.workers
    while (this.finals.length && this.active < max && gen === this.gen) {
      let audio = this.finals.shift()!
      // far behind? merge what's waiting beyond what the workers can take into one run
      while (this.finals.length > max && audio.length + this.finals[0].length <= CATCHUP_MAX) audio = concat([audio, this.finals.shift()!])
      const n = ++this.issued
      this.inflight.set(n, audio)
      this.active++
      this.finalBusy = true
      this.set({ busy: true })
      this.run(n, audio, gen)
    }
  }

  private async run(n: number, audio: Float32Array, gen: number) {
    let text = ""
    let ms = 0
    try {
      const t0 = performance.now()
      text = (await this.hear(audio)).trim()
      ms = performance.now() - t0
    } catch (e) {
      if (gen !== this.gen) return
      this.set({ status: "error", error: String((e as Error)?.message || e) })
      this.teardown()
      return
    }
    if (gen !== this.gen) return
    this.done.set(n, { text, ms, sec: audio.length / RATE })
    // add finished lines in order: a later stretch can finish first
    while (this.done.has(this.written + 1)) {
      const k = ++this.written
      const r = this.done.get(k)!
      this.done.delete(k)
      const audio = this.inflight.get(k)
      this.inflight.delete(k)
      // pitch of the line's audio (a few ms); not for singing, where the melody sets the pitch
      const voice = voiceColors.get() && audio && !this.song ? voiceOf(audio) : undefined
      this.finalsDone++
      this.set({ latency: this.state.latency ? this.state.latency * 0.6 + r.ms * 0.4 : r.ms })
      const dropped = !r.text ? "empty" : isJunk(r.text, otherLetters()) ? "junk" : undefined
      this.set({ phrase: { n: this.finalsDone, sec: Math.round(r.sec * 10) / 10, ms: Math.round(r.ms), text: r.text, dropped } })
      if (!dropped) this.addLine(this.fix(r.text), voice)
    }
    this.active--
    if (this.draft && (this.seg.length || this.finals.length || this.inflight.size)) this.partial() // redraft what's still unwritten
    else if (!this.seg.length && !this.finals.length && !this.inflight.size) this.set({ partial: "" })
    await this.tune(ms, gen)
    if (gen !== this.gen) return
    if (this.finals.length) this.pump()
    else if (!this.active) {
      this.finalBusy = false
      this.set({ busy: false })
    }
  }

  /** each Bible's verses per chapter, once loaded */
  private counts: Partial<Record<"RST" | "KJV", Record<string, number[] | undefined>>> = {}

  private addLine(text: string, voice?: Voice) {
    if (this.song && songLearning.get()) {
      // sung: learn what it misheard against the lyrics, don't learn the song's words as the preacher's
      const found = learnFromSong(text, `${this.song.lyrics}\n${this.song.prev}`)
      if (found.length) this.onDiag?.(`song: misheard ${found.map((f) => `${f.from}→${f.to}`).join(", ")}`)
    }
    if (this.paused()) {
      const lines = [...this.state.lines, { id: ++this.seq, text, at: Date.now(), refs: [], lang: lineLang(text) }].slice(-MAX_LINES)
      this.set({ lines, partial: "" })
      return
    }
    // references can span two stretches: look at this one together with the one before
    const prev = this.state.lines[this.state.lines.length - 1]?.text || ""
    const real = (rs: SpottedRef[]) => rs.map((r) => checkRef(r, this.counts[translationFor(r.said)])).filter((r): r is SpottedRef => !!r)
    const refsHere = real(spotRefs(text))
    const joined = real(spotRefs(`${prev} ${text}`)).filter((r) => !spotRefs(prev).some((p) => refText(p) === refText(r)))
    const found = joined.length >= refsHere.length ? joined : refsHere
    const now = Date.now()
    const refs = [...this.state.refs]
    let late: SpottedRef | undefined // a verse put together with the chapter said before
    // "Galatians chapter 2" ... then "verse 20" a moment later: Galatians 2:20
    if (!found.some((r) => r.verseStart) && this.pending && now - this.pending.at < PENDING_MS) {
      const v = loneVerse(text)
      if (v) {
        const p = this.pending
        late = checkRef({ book: p.book, chapter: p.chapter, verseStart: v.start, verseEnd: v.end, said: `${p.said} … ${text.trim()}`.slice(-120) }, this.counts[translationFor(p.said)]) ?? undefined
        this.pending = undefined
        if (late) {
          found.push(late)
          const chapterKey = refText({ book: p.book, chapter: p.chapter, said: "" })
          const ci = refs.findIndex((x) => x.key === chapterKey && !x.verseStart)
          if (ci >= 0) refs.splice(ci, 1) // the full reference replaces it
        }
      }
    }
    const lastChapter = [...found].reverse().find((r) => !r.verseStart)
    if (lastChapter) this.pending = { ...lastChapter, at: now }
    else if (found.some((r) => r.verseStart)) this.pending = undefined
    // the chapter being read from: its verses get the second check
    for (const r of found) if (r.chapter) this.chapterCtx = { book: r.book, chapter: r.chapter, tr: translationFor(r.said), at: now }
    const isJoined = joined.length > refsHere.length
    for (const r of found) {
      const key = refText(r)
      const c = r === late ? spokenConfidence(r, false) - 6 : spokenConfidence(r, isJoined && !refsHere.some((h) => refText(h) === key))
      const i = refs.findIndex((x) => x.key === key)
      if (i >= 0) refs.splice(i, 1, { ...refs[i], at: now, count: refs[i].count + 1, said: r.said, spoken: true, confidence: reinforce(refs[i].confidence, c, !!refs[i].quoted && !refs[i].spoken) })
      else refs.push({ ...r, key, text: key, at: now, count: 1, spoken: true, confidence: c })
    }
    refs.sort((a, b) => b.at - a.at)
    const lines = [...this.state.lines, { id: ++this.seq, text, at: now, refs: found, voice, lang: lineLang(text) }].slice(-MAX_LINES)
    this.set({ lines, refs: refs.slice(0, 30), partial: "" })
    if (!this.song) learn(text)
    this.findQuotes(this.recentText(text), true, text)
  }

  /** the phrases of the last few seconds, joined: whisper cuts a verse being
   *  read into short pieces ("Из сухой земли.", "И мы видели его.") */
  private recentText(now: string) {
    const t = Date.now()
    const recent = this.state.lines.filter((x) => t - x.at < RECENT_MS).slice(-6).map((x) => x.text)
    if (recent[recent.length - 1] !== now) recent.push(now)
    return recent.join(" ").split(/\s+/).slice(-60).join(" ")
  }

  private quoteAt = 0
  /** look up the words still being spoken too, so a verse being read shows up before the phrase ends */
  private quoteSoon(partial: string) {
    if (this.paused()) return
    const inChapter = this.chapterCtx && Date.now() - this.chapterCtx.at < CHAPTER_MS
    if (partial.split(/\s+/).length < (inChapter ? 2 : 5) || Date.now() - this.quoteAt < QUOTE_EVERY_MS) return
    this.quoteAt = Date.now()
    this.findQuotes(this.recentText(partial), false, partial)
  }

  /** lookups done and failed, for the diagnostics log */
  quoteStats = { ok: 0, failed: 0 }
  /** a line for the developer's log (set by the app) */
  onDiag?: (line: string) => void
  /** the chapter the preacher named last, in the numbering of the language it was said in */
  private chapterCtx?: { book: string; chapter: number; tr: "RST" | "KJV"; at: number }
  /** the last finds in each language, to match the translation to the sermon */
  private lastFound: QuoteFound[] = []

  /** a verse read or quoted without its reference: match the words against the
   *  Bible text. Russian words are looked up in the Synodal and English words in
   *  the King James at the same time; a verse found in both is near certain. */
  private async findQuotes(text: string, final: boolean, recent = text) {
    // no Bible in the language Auto locked on: transcript only
    if (!quoteFinding.get() || !this.engine.findQuote || this.paused() || (!hasBible(activeLanguage()) && activeLanguage() !== "auto")) return
    const engine = this.engine
    // both Bibles whatever the speech language setting says: the letters tell
    // Russian from English, and a sermon here is often both (the PC was set to
    // English and skipped every Russian verse read)
    const langOk = (_tr: "RST" | "KJV") => true
    const words = (t: string) => (t ? t.split(" ").length : 0)
    const parts = splitLanguages(text)
    const want = (["RST", "KJV"] as const).filter((tr) => langOk(tr) && words(parts[tr]) >= 4)
    // the chapter named a moment ago: the newest words against its verses only,
    // so a couple of words read from it are enough
    const ctx = this.chapterCtx && Date.now() - this.chapterCtx.at < CHAPTER_MS && engine.findInChapter ? this.chapterCtx : undefined
    const nowParts = splitLanguages(recent)
    const inChapter = ctx ? (["RST", "KJV"] as const).filter((tr) => langOk(tr) && words(nowParts[tr]) >= 2) : []
    if (!want.length && !inChapter.length) return
    const gen = this.gen
    try {
      const now0 = Date.now()
      const heard: QuoteFound[] = await Promise.all([
        ...want.map(async (tr) => ({ tr, found: await engine.findQuote!(parts[tr], tr), at: now0 })),
        ...inChapter.map(async (tr) => ({ tr, found: await engine.findInChapter!(nowParts[tr], tr, ctx!.book, ctx!.chapter, ctx!.tr), at: now0, now: true })),
      ])
      this.quoteStats.ok++
      if (gen !== this.gen) return
      // still reading from the chapter: keep it
      if (ctx && heard.some((h, i) => i >= want.length && h.found.length && h.found[0].score >= 0.3)) ctx.at = Date.now()
      const earlier = this.lastFound
      this.lastFound = [...heard.filter((h) => h.found.length), ...earlier.filter((e) => !heard.some((h) => h.tr === e.tr && h.found.length))]
      const guess = fuseGuess(heard, earlier, text.slice(-140).trim(), now0, screenNumbering())
      if (guess) this.set({ guess })
      else if (this.state.guess && now0 - this.state.guess.at > GUESS_MS) this.set({ guess: undefined })
      if (!final || !guess) return
      const best = guess.matches[0]
      // one language alone: a clear match (score 0.25 = 63%); both: near certain
      if (best.confidence < (best.both ? 60 : 63)) return
      const key = best.key
      const refs = [...this.state.refs]
      const i = refs.findIndex((x) => x.key === key)
      const now = Date.now()
      const said = text.slice(-90).trim()
      const c = best.confidence
      if (i >= 0) refs.splice(i, 1, { ...refs[i], at: now, count: refs[i].count + 1, said, quoted: true, confidence: best.both ? Math.max(refs[i].confidence, c) : reinforce(refs[i].confidence, c, !!refs[i].spoken && !refs[i].quoted) })
      else refs.push({ book: best.book, chapter: best.chapter, verseStart: best.verse, said, key, text: key, at: now, count: 1, quoted: true, confidence: c })
      refs.sort((a, b) => b.at - a.at)
      this.set({ refs: refs.slice(0, 30) })
    } catch (e) {
      // no Bible text to match against: references by name still work
      this.quoteStats.failed++
      if (this.quoteStats.failed <= 3) this.onDiag?.(`verse search failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

let shared: Listener | null = null
export function setListenerEngine(engine: Transcriber) {
  shared = new Listener(engine)
  return shared
}
export function getListener() {
  return shared
}

export function useListenState(l: Listener | null): ListenState | null {
  return useSyncExternalStore(
    (fn) => (l ? l.subscribe(fn) : () => {}),
    () => l?.state ?? null
  )
}
