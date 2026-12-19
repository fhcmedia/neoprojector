// What the verse finder learns while a song is on screen (Live sermon ›
// Smart › "Learn during songs"). The lyrics on the slide are the right words
// for what the room is singing, so the time the band plays is used to:
//  - compare what the speech model heard with the slide, and remember the
//    words it gets wrong (heard → right), to fix them in the sermon later
//  - pick up names from the lyrics as hints for the speech model
//  - vote on the language of the service (Auto language)
// Whisper itself is not retrained: what's learned is kept here and handed to
// it as spelling hints and corrections.

const CORR_KEY = "neoprojector.verseai.corrections"
/** a correction is used in the sermon only after it's been seen this many times */
export const CORR_MIN = 3
const CORR_MAX = 300

export type Corrections = Record<string, { to: string; n: number }>

export const norm = (w: string) => w.toLowerCase().replace(/ё/g, "е").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
const words = (t: string) => t.split(/\s+/).map(norm).filter(Boolean)

export function getCorrections(): Corrections {
  try {
    return JSON.parse(localStorage.getItem(CORR_KEY) || "{}")
  } catch {
    return {}
  }
}
export const forgetCorrections = () => localStorage.removeItem(CORR_KEY)
/** corrections ready to use (seen at least CORR_MIN times), most seen first */
export const sureCorrections = () =>
  Object.entries(getCorrections())
    .filter(([, c]) => c.n >= CORR_MIN)
    .sort((a, b) => b[1].n - a[1].n)
    .map(([from, c]) => ({ from, to: c.to, n: c.n }))

/** Levenshtein distance, for "is this the same word misheard" */
export function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = up
    }
  }
  return prev[b.length]
}
export const similar = (a: string, b: string) => 1 - distance(a, b) / Math.max(a.length, b.length, 1)

/**
 * Words the model misheard in a sung line, by comparing it with the lyrics on
 * screen. Only when the line is clearly this slide being sung (at least half
 * its words are on the slide), and only close look-alikes of 4+ letters, so
 * noise and the band's talking aren't learned.
 */
export function mishearings(heard: string, lyrics: string): { from: string; to: string }[] {
  const h = words(heard)
  const lyr = new Set(words(lyrics))
  if (h.length < 3 || !lyr.size) return []
  const onSlide = h.filter((w) => lyr.has(w)).length
  if (onSlide / h.length < 0.5) return []
  const out: { from: string; to: string }[] = []
  for (const w of h) {
    if (w.length < 4 || lyr.has(w) || /\d/.test(w)) continue
    let best = ""
    let score = 0
    for (const l of lyr) {
      if (l.length < 4) continue
      const s = similar(w, l)
      if (s > score) [best, score] = [l, s]
    }
    if (best && score >= 0.6) out.push({ from: w, to: best })
  }
  return out
}

/** remember what was misheard in a sung line */
export function learnFromSong(heard: string, lyrics: string) {
  const found = mishearings(heard, lyrics)
  if (!found.length) return found
  const m = getCorrections()
  for (const { from, to } of found) {
    const c = m[from]
    // a different right word than before: start counting again
    m[from] = c && c.to === to ? { to, n: c.n + 1 } : { to, n: 1 }
  }
  const keep = Object.entries(m).sort((a, b) => b[1].n - a[1].n).slice(0, CORR_MAX)
  localStorage.setItem(CORR_KEY, JSON.stringify(Object.fromEntries(keep)))
  return found
}

/** fix the words the model is known to mishear, keeping the punctuation and capitals around them */
export function applyCorrections(text: string, list = sureCorrections()): string {
  if (!list.length) return text
  const map = new Map(list.map((c) => [c.from, c.to]))
  return text
    .split(/(\s+)/)
    .map((raw) => {
      const to = map.get(norm(raw))
      if (!to) return raw
      const m = raw.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u)!
      const fixed = /^\p{Lu}/u.test(m[2]) ? to[0].toUpperCase() + to.slice(1) : to
      return m[1] + fixed + m[3]
    })
    .join("")
}

/** names in lyrics: capitalised words in the middle of a line (line starts are capitalised anyway) */
export function lyricNames(lyrics: string): string[] {
  const out = new Set<string>()
  for (const line of lyrics.split(/\n+/)) {
    const ws = line.trim().split(/\s+/)
    ws.forEach((raw, i) => {
      const w = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")
      if (i === 0 || w.length < 3 || /[.!?…]$/.test(ws[i - 1])) return
      if (/^\p{Lu}\p{Ll}/u.test(w)) out.add(w)
    })
  }
  return [...out]
}

// ---------- Auto language: detect once, then lock ----------

/** speech (seconds × whisper's certainty) needed before the language is locked */
export const LOCK_AFTER = 20
/** ignore stretches whisper wasn't sure about (music, noise) */
export const MIN_PROB = 0.6

export type Votes = Record<string, number>
export function vote(votes: Votes, lang: string, prob: number, sec: number): Votes {
  if (!lang || prob < MIN_PROB || sec <= 0) return votes
  return { ...votes, [lang]: (votes[lang] || 0) + sec * prob }
}
/**
 * The language to lock once there's enough speech: the top one, or "both"
 * for a Russian sermon with its English translation (each a good share).
 */
export function decide(votes: Votes): string | undefined {
  const total = Object.values(votes).reduce((a, b) => a + b, 0)
  if (total < LOCK_AFTER) return undefined
  const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1])
  const [top, second] = ranked
  if (second && [top[0], second[0]].sort().join() === "en,ru" && second[1] / total >= 0.25) return "both"
  return top[0]
}

/** language names for the panel (whisper's codes) */
const NAMES: Record<string, string> = {
  ru: "Русский", en: "English", both: "RU + EN", uk: "Українська", es: "Español", de: "Deutsch", fr: "Français",
  pt: "Português", pl: "Polski", ro: "Română", ko: "한국어", zh: "中文", ar: "العربية", hy: "Հայերեն", ka: "ქართული",
  be: "Беларуская", kk: "Қазақ", uz: "Oʻzbek", it: "Italiano", tr: "Türkçe", fa: "فارسی", he: "עברית",
}
export const langName = (code: string) => NAMES[code] || code.toUpperCase()
/** languages with a Bible to find verses in */
export const hasBible = (lang: string) => lang === "ru" || lang === "en" || lang === "both"
