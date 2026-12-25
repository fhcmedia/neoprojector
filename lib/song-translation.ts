import { useSyncExternalStore } from "react"

// Song translation (Russian <-> English) for song sections.
//
// FORMAT — a translated section keeps both languages in the same
// section text, separated by a line holding only a minus sign, with no
// blank lines around it:
//
//   Слава Богу в вышине
//   Мир и радость на земле
//   -
//   Glory to God on high
//   Peace and joy on earth
//
// The part above the minus is the language the section was written in;
// the part below is the translation. Blank lines inside each half still
// split the section into several slides (same rule as before), and the
// Nth chunk of the top half is paired with the Nth chunk of the bottom
// half on the same slide — so the translator keeps blank lines in the
// same places.
//
// ON SCREEN — buildSongSlides (features/live/slides.ts) puts the top
// language in the template's `primary` slot and the other language in
// the `tertiary` slot. Song templates without a tertiary box keep
// showing one language; the "Song - Two Languages" templates show both,
// and the operator styles the translation by editing the tertiary box.
//
// TRANSLATOR — Google Gemini API (free tier) called directly from the
// operator window. The API key is entered by the church in
// Settings → Song translation and stays in this machine's localStorage;
// it is never committed to the repository.

export const TRANSLATION_SEPARATOR = "-"

export type SongLanguage = "ru" | "en"

export const LANGUAGE_NAMES: Record<SongLanguage, string> = {
  ru: "Russian",
  en: "English",
}

// A line counts as the separator when it holds only a minus (an en or
// em dash is accepted too, since some keyboards auto-replace "-").
export function isSeparatorLine(line: string): boolean {
  return /^[-–—]$/.test(line.trim())
}

// detectLanguage decides by letter counts: more Cyrillic than Latin
// letters → Russian, any Latin otherwise → English, no letters → null.
export function detectLanguage(text: string): SongLanguage | null {
  const cyr = (text.match(/[Ѐ-ӿ]/g) ?? []).length
  const lat = (text.match(/[A-Za-z]/g) ?? []).length
  if (cyr === 0 && lat === 0) return null
  return cyr > lat ? "ru" : "en"
}

export function oppositeLanguage(lang: SongLanguage): SongLanguage {
  return lang === "ru" ? "en" : "ru"
}

// splitSectionLines splits a section's lines at the first separator
// line. translation is null when the section has no separator.
export function splitSectionLines(lines: string[]): {
  original: string[]
  translation: string[] | null
} {
  const idx = lines.findIndex(isSeparatorLine)
  if (idx < 0) return { original: lines, translation: null }
  return { original: lines.slice(0, idx), translation: lines.slice(idx + 1) }
}

export function splitTranslation(text: string): {
  original: string
  translation: string | null
} {
  const { original, translation } = splitSectionLines(text.split("\n"))
  return {
    original: trimBlankLines(original).join("\n"),
    translation: translation ? trimBlankLines(translation).join("\n") : null,
  }
}

// joinTranslation builds the stored section text: original, a minus on
// its own line, then the translation — no blank lines around the minus.
export function joinTranslation(original: string, translation: string): string {
  return `${trimBlankLines(original.split("\n")).join("\n")}\n${TRANSLATION_SEPARATOR}\n${trimBlankLines(translation.split("\n")).join("\n")}`
}

function trimBlankLines(lines: string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start].trim() === "") start++
  while (end > start && lines[end - 1].trim() === "") end--
  return lines.slice(start, end)
}

// ---- settings ---------------------------------------------------------------

// topLanguage decides which language goes in the primary (top) slot on
// screen: "as-written" keeps whatever was pasted first; "ru" / "en"
// always put that language on top when a section has both, so every
// song looks the same no matter which language it was entered in.
export type TopLanguage = "as-written" | SongLanguage

export type SongTranslationSettings = {
  apiKey: string
  model: string
  topLanguage: TopLanguage
}

// gemini-flash-latest is Google's alias for the current Flash model, so
// the app keeps working when Google retires an older model name.
export const DEFAULT_MODEL = "gemini-flash-latest"

export const MODEL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "gemini-flash-latest", label: "Gemini Flash — latest (recommended)" },
  { value: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
  { value: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (fastest)" },
  { value: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite" },
]

// Tried in order after the chosen model when it is missing (404) or out
// of free-tier quota (429). Each model has its own free quota.
const FALLBACK_MODELS = MODEL_OPTIONS.map((m) => m.value)

export const TOP_LANGUAGE_OPTIONS: readonly { value: TopLanguage; label: string }[] = [
  { value: "as-written", label: "Language it was entered in" },
  { value: "ru", label: "Russian on top" },
  { value: "en", label: "English on top" },
]

const KEY = "neoprojector.songTranslation"

const DEFAULTS: SongTranslationSettings = {
  apiKey: "",
  model: DEFAULT_MODEL,
  topLanguage: "as-written",
}

// useSyncExternalStore needs the same object back while nothing
// changed, so the parsed value is cached against the raw string.
let cacheRaw: string | null | undefined
let cacheValue: SongTranslationSettings = DEFAULTS

export function readSongTranslationSettings(): SongTranslationSettings {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(KEY)
  } catch {
    raw = null
  }
  if (raw === cacheRaw) return cacheValue
  cacheRaw = raw
  try {
    cacheValue = raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS
  } catch {
    cacheValue = DEFAULTS
  }
  return cacheValue
}

const listeners = new Set<() => void>()

export function setSongTranslationSettings(
  patch: Partial<SongTranslationSettings>
) {
  const next = { ...readSongTranslationSettings(), ...patch }
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage unavailable: setting won't stick.
  }
  for (const l of listeners) l()
}

function subscribe(l: () => void) {
  listeners.add(l)
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) l()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(l)
    window.removeEventListener("storage", onStorage)
  }
}

export function useSongTranslationSettings(): SongTranslationSettings {
  return useSyncExternalStore(subscribe, readSongTranslationSettings, () => DEFAULTS)
}

// ---- Gemini -----------------------------------------------------------------

export class TranslationError extends Error {}

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models"

const SYSTEM_PROMPT = `You translate Christian worship song lyrics for projection on a church screen.
You receive a JSON array of lyric lines. Translate every line into TARGET.
Rules:
- Return ONLY a JSON array of strings with EXACTLY the same number of items, in the same order: item N is the translation of input line N.
- Keep the meaning faithful and the wording natural, reverent and easy to read aloud or sing.
- Use standard church vocabulary (for example: Господь = Lord, Бог = God, благодать = grace, Иисус = Jesus, Дух Святой = Holy Spirit, аллилуйя = hallelujah).
- If the song capitalises pronouns for God (Он, Тебя, You, Your), do the same in the translation.
- No notes, numbering, quotation marks or explanations.`

// translateLyrics translates a section's original text into `target`.
// Blank lines are not sent; they are put back in the same places so the
// slide chunks of the two languages line up.
export async function translateLyrics(
  text: string,
  target: SongLanguage,
  settings: SongTranslationSettings,
  signal?: AbortSignal
): Promise<string> {
  const apiKey = settings.apiKey.trim()
  if (!apiKey) {
    throw new TranslationError(
      "Add your Gemini API key in Settings → Song translation first."
    )
  }
  const lines = text.split("\n")
  const toSend = lines.filter((l) => l.trim() !== "").map((l) => l.trim())
  if (toSend.length === 0) return ""

  let translated = await callWithFallback(toSend, target, settings, apiKey, signal)
  // The model almost always keeps the line count; ask once more if not.
  if (translated.length !== toSend.length) {
    translated = await callWithFallback(toSend, target, settings, apiKey, signal)
  }
  if (translated.length !== toSend.length) {
    // Still off: keep the text rather than fail. Slide pairing for this
    // section may be off; the operator can fix the lines by hand.
    return translated.join("\n")
  }

  let i = 0
  return lines.map((l) => (l.trim() === "" ? "" : translated[i++])).join("\n")
}

async function callWithFallback(
  lines: string[],
  target: SongLanguage,
  settings: SongTranslationSettings,
  apiKey: string,
  signal?: AbortSignal
): Promise<string[]> {
  const models = [
    settings.model || DEFAULT_MODEL,
    ...FALLBACK_MODELS.filter((m) => m !== settings.model),
  ]
  let lastErr: unknown
  for (const model of models) {
    try {
      return await callGemini(model, lines, target, apiKey, signal)
    } catch (err) {
      lastErr = err
      // Only a missing model or a used-up quota is worth another model;
      // a bad key or no internet fails the same way everywhere.
      if (!(err instanceof RetryableError)) throw err
    }
  }
  throw lastErr instanceof RetryableError
    ? new TranslationError(lastErr.message)
    : lastErr
}

class RetryableError extends TranslationError {}

const ENTITIES: Record<string, string> = {
  quot: '"', apos: "'", amp: "&", lt: "<", gt: ">", nbsp: " ",
  laquo: "«", raquo: "»", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’",
  mdash: "—", ndash: "–", hellip: "…",
}

// decodeEntities turns HTML entities back into characters. The model now
// and then writes a quotation mark in a lyric line as "&quot;", which would
// show on the screen as typed. Two passes cover a doubled "&amp;quot;".
export function decodeEntities(s: string): string {
  const once = (t: string) =>
    t.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
      }
      return ENTITIES[e.toLowerCase()] ?? m
    })
  return s.includes("&") ? once(once(s)) : s
}

async function callGemini(
  model: string,
  lines: string[],
  target: SongLanguage,
  apiKey: string,
  signal?: AbortSignal
): Promise<string[]> {
  let res: Response
  try {
    res = await fetch(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_PROMPT.replace("TARGET", LANGUAGE_NAMES[target]) }],
        },
        contents: [{ role: "user", parts: [{ text: JSON.stringify(lines) }] }],
        generationConfig: {
          temperature: 0.3,
          responseMimeType: "application/json",
          responseSchema: { type: "ARRAY", items: { type: "STRING" } },
        },
      }),
    })
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err
    throw new TranslationError(
      "Couldn't reach Google. Check the internet connection and try again."
    )
  }

  if (!res.ok) {
    let message = ""
    try {
      const body = await res.json()
      message = body?.error?.message ?? ""
    } catch {
      // non-JSON error body
    }
    if (res.status === 404) {
      throw new RetryableError(`Model "${model}" isn't available. ${message}`)
    }
    if (res.status === 429) {
      throw new RetryableError(
        "The free translation limit is used up for now. Wait a minute (or until tomorrow) and try again."
      )
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      if (/api key/i.test(message)) {
        throw new TranslationError(
          "Google rejected the API key. Check it in Settings → Song translation."
        )
      }
    }
    throw new TranslationError(
      `Translation failed (${res.status}). ${message}`.trim()
    )
  }

  const data = await res.json()
  const parts: { text?: string; thought?: boolean }[] =
    data?.candidates?.[0]?.content?.parts ?? []
  const raw = parts
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("")
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((s) => decodeEntities(String(s ?? "")).trim())
  } catch {
    // fall through
  }
  throw new TranslationError("The translator sent back something unexpected. Try again.")
}
