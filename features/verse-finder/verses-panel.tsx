import { useCallback, useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { BookOpenIcon, CheckIcon, MonitorUpIcon, XIcon } from "lucide-react"
import { Service as Bible } from "@/bindings/neoprojector/services/bible"
import type { AdHocBibleRef } from "@/features/show/show-pane"
import { cn } from "@/lib/utils"
import { translationFor, type HeardRef, type QuoteGuess } from "./listener"
import { useFloating, vh, vw } from "./floating"

const OPEN_KEY = "neoprojector.verseai.versesOpen"
export const getVersesOpen = () => localStorage.getItem(OPEN_KEY) !== "0"
export const setVersesOpen = (on: boolean) => localStorage.setItem(OPEN_KEY, on ? "1" : "0")

// When a verse is sure enough: off (only Show), ask (a pop-up to approve), or put
// it up by itself. Off by default; the operator picks how sure it must be.
type Mode = "off" | "ask" | "auto"
const MODE_KEY = "neoprojector.verseai.showMode"
const AT_KEY = "neoprojector.verseai.autoShowAt"
const getMode = (): Mode => {
  const m = localStorage.getItem(MODE_KEY)
  return m === "ask" || m === "auto" ? m : localStorage.getItem("neoprojector.verseai.autoShow") === "1" ? "auto" : "off"
}
const ASK_MS = 20_000 // the pop-up goes away by itself after this
const getAt = () => Math.min(99, Math.max(50, Number(localStorage.getItem(AT_KEY)) || 85))
// a reference heard longer ago than this is never put up by itself
const FRESH_MS = 45_000

/** put a verse on the screen (handled in routes/_app.index.tsx, like Library Enter) */
export function showBibleRef(r: HeardRef) {
  if (!r.verseStart) return
  const ref: AdHocBibleRef = { book: r.book, bookLabel: r.book, chapter: r.chapter, verseStart: r.verseStart, verseEnd: r.verseEnd || r.verseStart, liveVerse: r.verseStart }
  window.dispatchEvent(new CustomEvent("neoprojector:show-bible-ref", { detail: ref }))
}

// keys already put on screen this session (auto or accepted), so nothing goes up twice by itself
const shown = new Set<string>()
const dismissed = new Set<string>()
const asked = new Set<string>() // offered in the pop-up already (shown or skipped)

const tone = (c: number) => (c >= 80 ? "emerald" : c >= 50 ? "amber" : "zinc")
const BAR = { emerald: "bg-emerald-500", amber: "bg-amber-500", zinc: "bg-zinc-400" }
const TEXT = { emerald: "text-emerald-600 dark:text-emerald-400", amber: "text-amber-600 dark:text-amber-400", zinc: "text-muted-foreground" }

/** Verses heard, in their own panel next to Live sermon: how sure it is (%), the
 *  verse's text, and what the preacher said. Show puts one on screen; with Auto show
 *  on, a verse at or above the chosen % goes up by itself. */
const GUESS_FRESH_MS = 20_000

/** "Reading now?": the verses the words being read might be, each with how sure
 *  it is. Found from the Bible text while the preacher is still reading, when
 *  no reference was said. */
export function ReadingNow({ guess, onOpen, compact }: { guess?: QuoteGuess; onOpen: (ref: string) => void; compact?: boolean }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 2000)
    return () => clearInterval(t)
  }, [])
  if (!guess || Date.now() - guess.at > GUESS_FRESH_MS) return null
  const list = guess.matches.slice(0, compact ? 3 : 5)
  return (
    <div className="space-y-1 rounded-md border border-primary/30 bg-primary/5 p-2">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-primary">
        <BookOpenIcon className="size-3" /> Reading now?
        <span className="ml-auto truncate pl-2 text-[10px] font-normal text-muted-foreground italic">“…{guess.said.slice(-50)}”</span>
      </div>
      {list.map((m) => {
        const t = tone(m.confidence)
        const ref: HeardRef = { book: m.book, chapter: m.chapter, verseStart: m.verse, verseEnd: m.verse, said: guess.said, key: m.key, text: m.key, at: guess.at, count: 1, quoted: true, confidence: m.confidence }
        return (
          <div key={m.key} className="group flex items-start gap-2 rounded px-1 py-0.5 hover:bg-background/60">
            <div className="w-10 shrink-0 pt-0.5">
              <div className={cn("text-right text-[11px] font-semibold tabular-nums", TEXT[t])}>{m.confidence}%</div>
              <div className="mt-0.5 h-1 overflow-hidden rounded bg-muted">
                <div className={cn("h-full", BAR[t])} style={{ width: `${m.confidence}%` }} />
              </div>
            </div>
            <button type="button" onClick={() => onOpen(m.key)} className="min-w-0 flex-1 text-left" title="Open in the Bible tab">
              <div className="text-xs font-semibold">
                {m.key}
                {m.both && (
                  <span className="ml-1.5 rounded bg-emerald-500/15 px-1 py-px text-[9px] font-bold text-emerald-600 dark:text-emerald-400" title="Read in Russian and in English">
                    RU+EN
                  </span>
                )}
              </div>
              {!compact && <div className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">{m.text}</div>}
            </button>
            <button
              type="button"
              onClick={() => showBibleRef(ref)}
              className="flex shrink-0 items-center gap-1 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground hover:bg-primary/90"
              title="Put on screen"
            >
              <MonitorUpIcon className="size-3" /> Show
            </button>
          </div>
        )
      })}
    </div>
  )
}

export function VersesPanel({ open, refs, guess, onOpen, onClose }: { open: boolean; refs: HeardRef[]; guess?: QuoteGuess; onOpen: (ref: string) => void; onClose: () => void }) {
  const [mode, setModeState] = useState(getMode)
  const [at, setAtState] = useState(getAt)
  const [asking, setAsking] = useState<{ r: HeardRef; c: number; text: string }>()
  const [, bump] = useState(0)
  const setMode = (m: Mode) => {
    setModeState(m)
    localStorage.setItem(MODE_KEY, m)
    if (m !== "ask") setAsking(undefined)
  }
  const setAt = (n: number) => {
    setAtState(n)
    localStorage.setItem(AT_KEY, String(n))
  }
  const accept = useCallback((r: HeardRef) => {
    shown.add(r.key)
    asked.add(r.key)
    showBibleRef(r)
    setAsking((a) => (a?.r.key === r.key ? undefined : a))
    bump((n) => n + 1)
  }, [])
  const skip = useCallback(() => {
    setAsking((a) => {
      if (a) asked.add(a.r.key)
      return undefined
    })
  }, [])
  const dismiss = (r: HeardRef) => {
    dismissed.add(r.key)
    if (asking?.r.key === r.key) skip()
    bump((n) => n + 1)
  }
  // a verse that's sure enough: put it up, or ask
  const candidate = useCallback(
    (r: HeardRef, c: number, text: string) => {
      if (mode === "auto") accept(r)
      else if (mode === "ask" && !asked.has(r.key)) setAsking({ r, c, text })
    },
    [mode, accept]
  )
  // the pop-up: Enter shows, Esc skips, gone by itself after 20 s
  useEffect(() => {
    if (!asking) return
    const t = setTimeout(skip, ASK_MS)
    const key = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault()
        accept(asking.r)
      } else if (e.key === "Escape") skip()
    }
    window.addEventListener("keydown", key, true)
    return () => {
      clearTimeout(t)
      window.removeEventListener("keydown", key, true)
    }
  }, [asking, accept, skip])
  const list = refs.filter((r) => !dismissed.has(r.key))
  // drag by the header, resize from any edge; remembered between runs
  const box = useFloating("neoprojector.verseai.versesBox", () => ({ x: vw() - 396 - 320, y: 56, w: 320, h: vh() - 64 }), { w: 260, h: 200 })
  return (
    <>
      {asking && <AskPopup a={asking} onShow={() => accept(asking.r)} onSkip={skip} />}
      <div
        role="dialog"
        aria-label="Verses heard"
        style={box.style}
        className={cn(
          "fixed z-40 flex flex-col overflow-hidden rounded-lg border border-border/60 bg-background shadow-2xl",
          !open && "hidden"
        )}
      >
        {box.resizers}
        <div {...box.handle} className="flex items-center gap-2 border-b border-border/50 px-3 py-2">
          <BookOpenIcon className="size-4 text-primary" />
          <div className="flex-1 text-sm font-medium">Verses heard</div>
          <button type="button" onClick={onClose} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close">
            <XIcon className="size-3.5" />
          </button>
        </div>
        <div className="space-y-1.5 border-b border-border/50 px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-xs">When sure</span>
            <div className="flex flex-1 overflow-hidden rounded-md border border-border/50 text-[11px]">
              {(
                [
                  ["off", "Off"],
                  ["ask", "Ask me"],
                  ["auto", "Show"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={cn("flex-1 py-1", mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className={cn("w-10 text-right text-xs font-semibold tabular-nums", mode === "off" && "text-muted-foreground")}>≥{at}%</span>
          </div>
          <input type="range" min={50} max={99} value={at} onChange={(e) => setAt(Number(e.target.value))} className="w-full accent-primary" aria-label="How sure it must be" />
          <div className="text-[10px] text-muted-foreground">
            {mode === "auto"
              ? `Verses ${at}% sure or more go on screen by themselves; the rest wait for Show.`
              : mode === "ask"
                ? `Verses ${at}% sure or more pop up to approve (Enter shows, Esc skips).`
                : "Press Show on a verse to put it on screen."}
          </div>
        </div>
        <div className="flex-1 space-y-2 overflow-y-auto p-2">
          <ReadingNow guess={guess} onOpen={onOpen} />
          {!list.length && <div className="pt-6 text-center text-[11px] text-muted-foreground">Verses the preacher names or reads appear here.</div>}
          {list.map((r, i) => (
            <VerseCard key={r.key} r={r} newest={i === 0} watch={mode !== "off"} at={at} onOpen={onOpen} onAccept={accept} onCandidate={candidate} onDismiss={dismiss} />
          ))}
        </div>
      </div>
    </>
  )
}

function AskPopup({ a, onShow, onSkip }: { a: { r: HeardRef; c: number; text: string }; onShow: () => void; onSkip: () => void }) {
  return (
    <div
      role="alertdialog"
      aria-label="Show this verse?"
      className="fixed bottom-6 left-1/2 z-50 w-[420px] -translate-x-1/2 space-y-2 rounded-xl border border-primary/40 bg-background p-4 shadow-2xl"
    >
      <div className="flex items-center gap-2">
        <MonitorUpIcon className="size-4 text-primary" />
        <span className="text-xs text-muted-foreground">Put on screen?</span>
        <span className="ml-auto text-sm font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">{a.c}%</span>
      </div>
      <div className="text-lg font-semibold">{a.r.text}</div>
      {a.text && <div className="line-clamp-3 text-sm leading-snug">{a.text}</div>}
      <div className="truncate text-[11px] text-muted-foreground">“{a.r.said}”</div>
      <div className="flex gap-2 pt-1">
        <button type="button" onClick={onShow} className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90">
          <MonitorUpIcon className="size-4" /> Show <kbd className="text-[10px] opacity-70">Enter</kbd>
        </button>
        <button type="button" onClick={onSkip} className="h-9 rounded-md border border-border/60 px-4 text-sm text-muted-foreground hover:bg-muted">
          Skip <kbd className="text-[10px] opacity-70">Esc</kbd>
        </button>
      </div>
    </div>
  )
}

function VerseCard({
  r,
  newest,
  watch,
  at,
  onOpen,
  onAccept,
  onCandidate,
  onDismiss,
}: {
  r: HeardRef
  newest: boolean
  watch: boolean
  at: number
  onOpen: (ref: string) => void
  onAccept: (r: HeardRef) => void
  onCandidate: (r: HeardRef, c: number, text: string) => void
  onDismiss: (r: HeardRef) => void
}) {
  const tr = translationFor(r.said)
  const chapter = useQuery({
    queryKey: ["verses-in", r.book, r.chapter, tr],
    queryFn: () => Bible.ListVersesIn(r.book, r.chapter, tr),
    staleTime: Infinity,
  })
  const from = r.verseStart || 0
  const to = r.verseEnd || from
  const verses = from ? (chapter.data || []).filter((v) => v.verse >= from && v.verse <= Math.min(to, from + 3)) : []
  // a verse number the chapter doesn't have was misheard
  const missing = !!from && chapter.isSuccess && !verses.length
  const c = missing ? Math.min(r.confidence, 10) : r.confidence
  const t = tone(c)
  const isShown = shown.has(r.key)

  // Show / Ask: only the newest verse, only once it's checked against the Bible
  // text, only while fresh, and never one already put up
  const verseText = verses.map((v) => v.text).join(" ")
  useEffect(() => {
    if (!watch || !newest || !from || !chapter.isSuccess || missing || isShown) return
    if (c >= at && Date.now() - r.at < FRESH_MS) onCandidate(r, c, verseText)
  }, [watch, newest, from, chapter.isSuccess, missing, isShown, c, at, r, onCandidate, verseText])

  return (
    <div className={cn("space-y-1 rounded-md border px-2.5 py-2", isShown ? "border-primary/50 bg-primary/5" : "border-border/40")}>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => onOpen(r.text)} title="Open in the Bible tab" className="text-sm font-semibold hover:underline">
          {r.text}
        </button>
        {r.spoken && <span className="rounded bg-primary/10 px-1 text-[10px] text-primary" title="The preacher said the reference">said</span>}
        {r.quoted && <span className="rounded bg-emerald-500/10 px-1 text-[10px] text-emerald-600 dark:text-emerald-400" title="The preacher read or quoted this verse">quoted</span>}
        {r.count > 1 && <span className="text-[10px] text-muted-foreground">×{r.count}</span>}
        <span className={cn("ml-auto text-sm font-semibold tabular-nums", TEXT[t])}>{c}%</span>
      </div>
      <div className="h-1 overflow-hidden rounded bg-muted">
        <div className={cn("h-full", BAR[t])} style={{ width: `${c}%` }} />
      </div>
      {missing && <div className="text-[11px] text-amber-600 dark:text-amber-400">This chapter has no verse {from}: probably misheard</div>}
      {verses.length > 0 && (
        <div className="line-clamp-3 text-[12px] leading-snug">
          {verses.map((v) => (
            <span key={v.verse}>
              <sup className="mr-0.5 text-[9px] text-muted-foreground">{v.verse}</sup>
              {v.text}{" "}
            </span>
          ))}
        </div>
      )}
      <div className="truncate text-[10px] text-muted-foreground">“{r.said}”</div>
      <div className="flex items-center gap-1.5 pt-0.5">
        {from > 0 && !missing && (
          <button
            type="button"
            onClick={() => onAccept(r)}
            className={cn(
              "flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium",
              isShown ? "bg-primary/10 text-primary" : "bg-primary text-primary-foreground hover:bg-primary/90"
            )}
          >
            {isShown ? <CheckIcon className="size-3" /> : <MonitorUpIcon className="size-3" />}
            {isShown ? "On screen · show again" : "Show"}
          </button>
        )}
        {!from && <span className="text-[10px] text-muted-foreground">Chapter only: waiting for the verse…</span>}
        <button type="button" onClick={() => onDismiss(r)} className="ml-auto h-6 rounded px-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground">
          Dismiss
        </button>
      </div>
    </div>
  )
}
