import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { Service as Bible } from "@/bindings/neoprojector/services/bible"
import { Service as Songs } from "@/bindings/neoprojector/services/songs"
import { Service as Presentations } from "@/bindings/neoprojector/services/presentations"
import type {
  ListPresentationSlidesRow,
  ListServiceItemsWithContentRow,
} from "@/bindings/neoprojector/database"
import type { ChapterVerse } from "@/bindings/neoprojector/services/bible"
import type { SongFull } from "@/bindings/neoprojector/services/songs"
import type { SlotFill } from "@/features/templates/types"
import { useBibleTranslations } from "@/hooks/use-bible-translations"
import { songSectionType } from "@/features/songs/section-types"
import {
  detectLanguage,
  splitSectionLines,
  useSongTranslationSettings,
  type TopLanguage,
} from "@/lib/song-translation"

// Slide is the unit a display broadcasts. One Slide per verse for
// bible ranges, one per section for songs, one for media. The Show
// pane lists slides and clicking one pushes its `fill` live; the
// preview tiles render that fill through each display's bound
// template.
export type Slide = {
  kind: "bible" | "song" | "media"
  caption: string
  // body is the visible content used by the Show-pane thumbnail
  // (no template rendering there — it's just a textual preview).
  body: string
  fill: SlotFill
  // sectionType is set for song slides so the show pane can colorize
  // the left accent by type (verse, chorus, bridge, …).
  sectionType?: string
  // translation is the second-language text of a translated song
  // section (also sent as fill.tertiary). The show pane shows it dimmed
  // under the body so the operator sees both languages.
  translation?: string
  // bibleRef is set for bible slides so live state can carry the exact
  // reference — the library drawer follows it to keep its highlight in
  // sync as the operator navigates from the show pane.
  bibleRef?: { book: string; chapter: number; verse: number }
  // Presentation-slide DB id. Set only for slides that came from a
  // presentation item — the show pane uses it for drag-to-reorder
  // and per-slide delete actions. Undefined for bible/song/single-
  // media slides.
  presentationSlideId?: number
  // Presentation-slide options (migration 0022). excluded slides stay
  // listed but next/previous, a clicker and auto-advance skip them;
  // durationMs (0 = presentation interval) is this slide's auto-advance
  // dwell; source is the deck file it was imported from ("" if added
  // on its own).
  excluded?: boolean
  durationMs?: number
  source?: string
}

// PresentationPlayback carries the per-presentation runtime settings
// the show pane needs to drive loop auto-advance and the audience
// needs to apply the right transition. usePresentationSlides loads
// the presentation row and exposes this alongside the slide list.
export type PresentationPlayback = {
  loop: boolean
  intervalMs: number
  transitionKind: string
  transitionDurationMs: number
}

// Presentations expand to one media slide per row in the
// presentation_slide table. Operator advances with arrow keys like
// bible verses; each slide is a media background, not a templated
// fill, so audience output renders the bytes directly (same path as
// a single-media schedule item).
export function usePresentationSlides(
  item: ListServiceItemsWithContentRow | null
): {
  slides: Slide[]
  isLoading: boolean
  playback: PresentationPlayback | null
} {
  const enabled =
    !!item && item.kind === "presentation" && item.presentation_id !== 0
  const slidesQ = useQuery({
    queryKey: ["presentations", "slides", item?.presentation_id],
    queryFn: () =>
      Presentations.ListSlides(
        item!.presentation_id
      ) as unknown as Promise<ListPresentationSlidesRow[]>,
    enabled,
  })
  // Pulls the presentation row (loop / interval / transition). Kept
  // in its own query so loop-config edits invalidate independently
  // of the slide list — typing in the duration field doesn't refetch
  // every slide.
  const playbackQ = useQuery({
    queryKey: ["presentations", "one", item?.presentation_id],
    queryFn: () =>
      Presentations.PresentationByID(
        item!.presentation_id
      ) as unknown as Promise<{
        id: number
        loop: number
        interval_ms: number
        transition_kind: string
        transition_duration_ms: number
      }>,
    enabled,
  })

  // Memoized on the underlying query data (not recomputed on every
  // render): the auto-advance effect in show-pane.tsx depends on
  // `playback` and `slides` by identity to know when to restart its
  // setInterval. Rebuilding fresh objects/arrays every render was
  // resetting that timer before it could ever fire — TanStack Query
  // keeps stable data references when the underlying rows haven't
  // changed, so this makes identity track content instead of render.
  const playback = useMemo<PresentationPlayback | null>(() => {
    if (!playbackQ.data) return null
    return {
      loop: playbackQ.data.loop === 1,
      intervalMs: playbackQ.data.interval_ms,
      transitionKind: playbackQ.data.transition_kind,
      transitionDurationMs: playbackQ.data.transition_duration_ms,
    }
  }, [playbackQ.data])

  const slides = useMemo<Slide[]>(() => {
    if (!slidesQ.data) return []
    return slidesQ.data.map(presentationRowToSlide)
  }, [slidesQ.data])

  if (!enabled)
    return { slides: [], isLoading: false, playback: null }

  return {
    slides,
    isLoading: slidesQ.isLoading || playbackQ.isLoading,
    playback,
  }
}

// ---- bible ----------------------------------------------------------------

// Fetches a chapter in a specific translation. The Tanstack Query
// cache dedupes by [book, chapter, translation], so the three calls
// in useBibleSlides only hit the IPC layer once per (book, chapter,
// translation) tuple across the app's lifetime.
function useChapterIn(
  book: string | undefined,
  chapter: number | undefined,
  translation: string | null,
  enabled: boolean
) {
  return useQuery({
    queryKey: ["bible", "verses", book, chapter, translation],
    queryFn: () =>
      Bible.ListVersesIn(book!, chapter!, translation!) as unknown as Promise<
        ChapterVerse[]
      >,
    enabled: enabled && !!book && !!chapter && !!translation,
  })
}

// Fetches the second/third translation for a chapter picked in the
// primary translation, keyed by the PRIMARY verse numbers. Bibles
// number some passages differently (Russian Synodal Psalm 22 is KJV
// Psalm 23, and Synodal counts most Psalm titles as verse 1), so the
// Go side maps each primary verse to the matching verse(s) of the
// other Bible via bible_translation_map. Chapters that number the same
// come back verse for verse.
function useMappedChapterIn(
  book: string | undefined,
  chapter: number | undefined,
  fromTranslation: string | null,
  translation: string | null,
  enabled: boolean
) {
  return useQuery({
    queryKey: ["bible", "verses-mapped", book, chapter, fromTranslation, translation],
    queryFn: () =>
      Bible.ListVersesMapped(
        book!,
        chapter!,
        fromTranslation ?? "",
        translation!
      ) as unknown as Promise<ChapterVerse[]>,
    enabled: enabled && !!book && !!chapter && !!translation,
  })
}

function lookupVerse(verses: ChapterVerse[] | undefined, verse: number): string {
  return verses?.find((v) => v.verse === verse)?.text ?? ""
}

export function useBibleSlides(
  item: ListServiceItemsWithContentRow | null
): {
  slides: Slide[]
  isLoading: boolean
  peek: Slide | null
  peekBack: Slide | null
} {
  const { state: translations } = useBibleTranslations()
  const enabled = !!item && item.kind === "bible"

  const primary = useChapterIn(
    item?.book,
    item?.chapter,
    translations.primary,
    enabled
  )
  const secondary = useMappedChapterIn(
    item?.book,
    item?.chapter,
    translations.primary,
    translations.secondary,
    enabled && !!translations.secondary
  )
  const tertiary = useMappedChapterIn(
    item?.book,
    item?.chapter,
    translations.primary,
    translations.tertiary,
    enabled && !!translations.tertiary
  )

  if (!enabled || !item)
    return { slides: [], isLoading: false, peek: null, peekBack: null }
  const isLoading =
    primary.isLoading ||
    (!!translations.secondary && secondary.isLoading) ||
    (!!translations.tertiary && tertiary.isLoading)

  const bookLabel = item.book_kjv || item.book
  const slide = buildBibleSlide(
    item.book,
    bookLabel,
    item.chapter,
    translations,
    primary.data,
    secondary.data,
    tertiary.data
  )
  const slides: Slide[] = []
  for (let n = item.verse_start; n <= item.verse_end; n++) {
    const s = slide(n)
    if (s) slides.push(s)
  }
  // Read-ahead/behind: the verses just after / before the range, same
  // chapter. Null at a chapter edge. The show pane shows peek dimmed
  // (next-verse preview) and peekBack only once the operator arms it
  // by pressing up.
  const peek = slide(item.verse_end + 1)
  const peekBack = slide(item.verse_start - 1)
  return { slides, isLoading, peek, peekBack }
}

// Builds a closure that produces one bible Slide for a given verse
// number (or null when that verse has no text in the primary
// translation). Shared by the range loop and the read-ahead peek so
// both carry identical multi-translation fills.
function buildBibleSlide(
  book: string,
  bookLabel: string,
  chapter: number,
  translations: { secondary: string | null; tertiary: string | null },
  primaryData: ChapterVerse[] | undefined,
  secondaryData: ChapterVerse[] | undefined,
  tertiaryData: ChapterVerse[] | undefined
): (n: number) => Slide | null {
  return (n: number) => {
    const pText = lookupVerse(primaryData, n)
    if (!pText) return null
    const caption = `${bookLabel} ${chapter}:${n}`
    const fill: SlotFill = { primary: pText, caption }
    if (translations.secondary) fill.secondary = lookupVerse(secondaryData, n)
    if (translations.tertiary) fill.tertiary = lookupVerse(tertiaryData, n)
    return {
      kind: "bible",
      caption,
      body: pText,
      fill,
      bibleRef: { book, chapter, verse: n },
    }
  }
}

const SUPERSCRIPT = "⁰¹²³⁴⁵⁶⁷⁸⁹"

function superscript(n: number): string {
  return String(n).replace(/\d/g, (d) => SUPERSCRIPT[Number(d)])
}

// One slide holding verses start..end, each prefixed with its
// superscript number ("¹⁶ For God so loved… ¹⁷ For God sent…").
// Null when the primary translation has none of them.
function buildCombinedBibleSlide(
  book: string,
  bookLabel: string,
  chapter: number,
  start: number,
  end: number,
  translations: { secondary: string | null; tertiary: string | null },
  primaryData: ChapterVerse[] | undefined,
  secondaryData: ChapterVerse[] | undefined,
  tertiaryData: ChapterVerse[] | undefined
): Slide | null {
  const join = (data: ChapterVerse[] | undefined) => {
    const parts: string[] = []
    let prev = ""
    for (let n = start; n <= end; n++) {
      const t = lookupVerse(data, n)
      // Two primary verses can map to one verse of another Bible
      // (Synodal 1 Samuel 20:42-43 = KJV 20:42) — show it once.
      if (t && t !== prev) parts.push(`${superscript(n)} ${t}`)
      prev = t
    }
    return parts.join(" ")
  }
  const pText = join(primaryData)
  if (!pText) return null
  const caption = `${bookLabel} ${chapter}:${start}-${end}`
  const fill: SlotFill = { primary: pText, caption }
  if (translations.secondary) fill.secondary = join(secondaryData)
  if (translations.tertiary) fill.tertiary = join(tertiaryData)
  return {
    kind: "bible",
    caption,
    body: pText,
    fill,
    bibleRef: { book, chapter, verse: start },
  }
}

// Ad-hoc bible slides built from a typed reference (library search),
// without a schedule item. Used when the user "goes live" straight
// from the Bible library tab.
export function useAdHocBibleSlides(
  book: string | undefined,
  bookLabel: string,
  chapter: number | undefined,
  verseStart: number | undefined,
  verseEnd: number | undefined,
  // Shift-selected passage: every verse of the range on ONE slide, so
  // the whole passage is on screen together.
  combined = false
): {
  slides: Slide[]
  isLoading: boolean
  peek: Slide | null
  peekBack: Slide | null
} {
  const { state: translations } = useBibleTranslations()
  const enabled = !!book && !!chapter
  const primary = useChapterIn(book, chapter, translations.primary, enabled)
  const secondary = useMappedChapterIn(
    book,
    chapter,
    translations.primary,
    translations.secondary,
    enabled && !!translations.secondary
  )
  const tertiary = useMappedChapterIn(
    book,
    chapter,
    translations.primary,
    translations.tertiary,
    enabled && !!translations.tertiary
  )

  if (!enabled || verseStart === undefined) {
    return { slides: [], isLoading: false, peek: null, peekBack: null }
  }
  const isLoading =
    primary.isLoading ||
    (!!translations.secondary && secondary.isLoading) ||
    (!!translations.tertiary && tertiary.isLoading)
  const end = verseEnd ?? verseStart
  if (combined && end > verseStart) {
    const one = buildCombinedBibleSlide(
      book!,
      bookLabel,
      chapter!,
      verseStart,
      end,
      translations,
      primary.data,
      secondary.data,
      tertiary.data
    )
    return { slides: one ? [one] : [], isLoading, peek: null, peekBack: null }
  }
  const slide = buildBibleSlide(
    book!,
    bookLabel,
    chapter!,
    translations,
    primary.data,
    secondary.data,
    tertiary.data
  )
  const slides: Slide[] = []
  for (let n = verseStart; n <= end; n++) {
    const s = slide(n)
    if (s) slides.push(s)
  }
  const peek = slide(end + 1)
  const peekBack = slide(verseStart - 1)
  return { slides, isLoading, peek, peekBack }
}

// ---- song -----------------------------------------------------------------

// Number sections per type (verse 1, verse 2, chorus 1, …) and split
// each section's lines into slides on internal blank lines — a
// 4-line verse with a blank in the middle becomes TWO "Verse 1"
// slides sharing the section's number, not Verse 1 + 2. Shared by
// every song-live entry point (schedule items via useSongSlides,
// the Library Songs tab) so "slide N" means the same thing and
// arrow-key navigation / live-highlighting stay consistent no
// matter where the song was sent from.
//
// Translated sections (see lib/song-translation.ts) hold two languages
// split by a "-" line. Each half is chunked the same way and chunk N of
// one half rides on the same slide as chunk N of the other: the top
// language fills `primary`, the other fills `tertiary` (shown by the
// "Song - Two Languages" templates; other templates ignore it).
export function buildSongSlides(
  data: SongFull,
  opts: { topLanguage?: TopLanguage } = {}
): Slide[] {
  const topLanguage = opts.topLanguage ?? "as-written"
  const title = data.song.title || "(untitled)"
  const counters: Record<string, number> = {}
  const slides: Slide[] = []
  for (const s of data.sections) {
    const type = s.section.type
    counters[type] = (counters[type] ?? 0) + 1
    const number = counters[type]
    const label = `${songSectionType(type).label} ${number}`

    const { original, translation } = splitSectionLines(
      s.lines.map((l) => l.text)
    )
    let top = chunkLines(original)
    let bottom = translation ? chunkLines(translation) : []
    // Optional: always put one language on top, whichever was pasted.
    if (bottom.length > 0 && topLanguage !== "as-written") {
      const lang = detectLanguage(original.join("\n"))
      if (lang && lang !== topLanguage) [top, bottom] = [bottom, top]
    }
    if (top.length === 0) continue

    top.forEach((chunk, i) => {
      const text = chunk.join("\n")
      const translated = bottom[i]?.join("\n") ?? ""
      slides.push({
        kind: "song",
        sectionType: type,
        caption: `${title} · ${label}`,
        body: text,
        translation: translated || undefined,
        // `secondary` is filled in a second pass below — at this point
        // we don't know what the next slide's text will be yet.
        fill: translated
          ? { primary: text, tertiary: translated, caption: title }
          : { primary: text, caption: title },
      })
    })
  }

  // Second pass: link each slide's `secondary` fill to the NEXT slide's
  // primary text. The audience template renders this under the current
  // line as a "what's next" preview so singers see the upcoming line
  // before the slide actually advances. Last slide gets no secondary.
  for (let i = 0; i < slides.length - 1; i++) {
    const next = slides[i + 1]
    const nextText = typeof next.fill.primary === "string" ? next.fill.primary : ""
    slides[i] = {
      ...slides[i],
      fill: { ...slides[i].fill, secondary: nextText },
    }
  }

  return slides
}

// chunkLines splits lines into slide chunks on blank lines, dropping
// empty chunks.
function chunkLines(lines: string[]): string[][] {
  const chunks: string[][] = [[]]
  for (const line of lines) {
    if (line.trim() === "") {
      if (chunks[chunks.length - 1].length > 0) chunks.push([])
    } else {
      chunks[chunks.length - 1].push(line)
    }
  }
  if (chunks[chunks.length - 1].length === 0) chunks.pop()
  return chunks
}

export function useSongSlides(
  item: ListServiceItemsWithContentRow | null
): { slides: Slide[]; isLoading: boolean } {
  const enabled = !!item && item.kind === "song" && item.song_id !== null
  const { data, isLoading } = useQuery({
    queryKey: ["songs", "full", item?.song_id],
    queryFn: () =>
      Songs.GetSong(item!.song_id) as unknown as Promise<SongFull>,
    enabled,
  })
  const { topLanguage } = useSongTranslationSettings()
  const slides = useMemo(
    () => (data ? buildSongSlides(data, { topLanguage }) : []),
    [data, topLanguage]
  )
  if (!enabled) return { slides: [], isLoading: false }
  if (!data) return { slides: [], isLoading }
  return { slides, isLoading }
}

// ---- media ----------------------------------------------------------------

export function useMediaSlides(
  item: ListServiceItemsWithContentRow | null
): { slides: Slide[]; isLoading: boolean } {
  if (!item || item.kind !== "media") return { slides: [], isLoading: false }
  // Initial playback defaults: send-to-live starts playback for
  // video/audio, no loop, audible (muted=false). The operator
  // controls in show-pane override after the first push.
  // restartToken=0 — bumped only by the explicit Restart control.
  const slide: Slide = {
    kind: "media",
    caption: item.label || "Media",
    body: item.label || "(media)",
    fill: {
      media: {
        mediaId: item.media_id,
        playing: true,
        loop: false,
        muted: false,
        restartToken: 0,
      },
    },
  }
  return { slides: [slide], isLoading: false }
}

// ---- unified --------------------------------------------------------------

// useItemSlides dispatches to the right per-kind hook based on the
// item type. All hooks always run (React rule); only the one
// matching the kind returns real data. `playback` is set ONLY for
// presentation items — callers wanting to drive auto-advance check
// for non-null here.
export function useItemSlides(
  item: ListServiceItemsWithContentRow | null
): {
  slides: Slide[]
  isLoading: boolean
  playback: PresentationPlayback | null
  // Read-ahead / read-behind verses for bible items (the verse after /
  // before the range); null otherwise. Surfaced by the show pane's
  // next-verse preview (peek) and armed up-preview (peekBack).
  peek?: Slide | null
  peekBack?: Slide | null
} {
  const bible = useBibleSlides(item)
  const song = useSongSlides(item)
  const media = useMediaSlides(item)
  const presentation = usePresentationSlides(item)
  if (!item) return { slides: [], isLoading: false, playback: null }
  switch (item.kind) {
    case "bible":
      return { ...bible, playback: null }
    case "song":
      return { ...song, playback: null }
    case "media":
      return { ...media, playback: null }
    case "presentation":
      return presentation
    default:
      return { slides: [], isLoading: false, playback: null }
  }
}

// presentationRowToSlide maps one presentation_slide row to a media
// slide — shared by the Show pane and the presentation editor so both
// show (and play) slides identically.
export function presentationRowToSlide(
  s: ListPresentationSlidesRow,
  idx: number
): Slide {
  // media_title comes from a LEFT JOIN to keep the slide row even
  // if the media was deleted (we'd rather show "Slide N" than 404
  // the whole presentation). The sqlc NullString shape wraps the
  // string with a Valid flag; unwrap defensively.
  const title =
    s.media_title && s.media_title.Valid
      ? s.media_title.String
      : `Slide ${idx + 1}`
  return {
    kind: "media",
    caption: title,
    body: title,
    presentationSlideId: s.id,
    excluded: s.enabled === 0,
    durationMs: s.duration_ms,
    source: s.source,
    fill: {
      media: {
        mediaId: s.media_id,
        // Deck pages are whole slides: letterbox, never crop (a 4:3
        // deck on a 16:9 screen keeps its edges).
        ...(s.source ? { mode: "contain" as const } : {}),
        // Background-style playback: video slides loop muted by
        // default so the operator doesn't have to babysit a per-
        // slide control surface. Tweak in the schedule editor if
        // you want sound or a one-shot.
        playing: true,
        loop: true,
        muted: true,
        restartToken: 0,
      },
    },
  }
}
