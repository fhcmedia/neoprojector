import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { BookOpenIcon, CheckIcon, MonitorUpIcon, XIcon } from "lucide-react"
import { Service as Bible } from "@/bindings/neoprojector/services/bible"
import type { AdHocBibleRef } from "@/features/show/show-pane"
import { cn } from "@/lib/utils"
import { getLanguage, type HeardRef } from "./listener"

const OPEN_KEY = "neoprojector.verseai.versesOpen"
export const getVersesOpen = () => localStorage.getItem(OPEN_KEY) !== "0"
export const setVersesOpen = (on: boolean) => localStorage.setItem(OPEN_KEY, on ? "1" : "0")

// Auto show: off by default; the operator turns it on and picks how sure it must be
const AUTO_KEY = "neoprojector.verseai.autoShow"
const AT_KEY = "neoprojector.verseai.autoShowAt"
const getAuto = () => localStorage.getItem(AUTO_KEY) === "1"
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

const tone = (c: number) => (c >= 80 ? "emerald" : c >= 50 ? "amber" : "zinc")
const BAR = { emerald: "bg-emerald-500", amber: "bg-amber-500", zinc: "bg-zinc-400" }
const TEXT = { emerald: "text-emerald-600 dark:text-emerald-400", amber: "text-amber-600 dark:text-amber-400", zinc: "text-muted-foreground" }

/** Verses heard, in their own panel next to Live sermon: how sure it is (%), the
 *  verse's text, and what the preacher said. Show puts one on screen; with Auto show
 *  on, a verse at or above the chosen % goes up by itself. */
export function VersesPanel({ refs, onOpen, onClose }: { refs: HeardRef[]; onOpen: (ref: string) => void; onClose: () => void }) {
  const [auto, setAutoState] = useState(getAuto)
  const [at, setAtState] = useState(getAt)
  const [, bump] = useState(0)
  const setAuto = (on: boolean) => {
    setAutoState(on)
    localStorage.setItem(AUTO_KEY, on ? "1" : "0")
  }
  const setAt = (n: number) => {
    setAtState(n)
    localStorage.setItem(AT_KEY, String(n))
  }
  const accept = (r: HeardRef) => {
    shown.add(r.key)
    showBibleRef(r)
    bump((n) => n + 1)
  }
  const dismiss = (r: HeardRef) => {
    dismissed.add(r.key)
    bump((n) => n + 1)
  }
  const list = refs.filter((r) => !dismissed.has(r.key))
  return (
    <div
      role="dialog"
      aria-label="Verses heard"
      className="fixed top-14 right-[396px] bottom-2 z-40 flex w-[320px] flex-col overflow-hidden rounded-lg border border-border/60 bg-background shadow-2xl"
    >
      <div className="flex items-center gap-2 border-b border-border/50 px-3 py-2">
        <BookOpenIcon className="size-4 text-primary" />
        <div className="flex-1 text-sm font-medium">Verses heard</div>
        <button type="button" onClick={onClose} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close">
          <XIcon className="size-3.5" />
        </button>
      </div>
      <div className="space-y-1.5 border-b border-border/50 px-3 py-2">
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="accent-primary" />
          <span className="flex-1">Show on screen automatically</span>
          <span className={cn("font-semibold tabular-nums", auto ? "text-foreground" : "text-muted-foreground")}>≥ {at}%</span>
        </label>
        <input type="range" min={50} max={99} value={at} onChange={(e) => setAt(Number(e.target.value))} className="w-full accent-primary" aria-label="How sure before it shows by itself" />
        <div className="text-[10px] text-muted-foreground">
          {auto ? `Verses ${at}% sure or more go up by themselves; the rest wait for Show.` : "Off: press Show on a verse to put it on screen."}
        </div>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-2">
        {!list.length && <div className="pt-6 text-center text-[11px] text-muted-foreground">Verses the preacher names or reads appear here.</div>}
        {list.map((r, i) => (
          <VerseCard key={r.key} r={r} newest={i === 0} auto={auto} at={at} onOpen={onOpen} onAccept={accept} onDismiss={dismiss} />
        ))}
      </div>
    </div>
  )
}

function VerseCard({
  r,
  newest,
  auto,
  at,
  onOpen,
  onAccept,
  onDismiss,
}: {
  r: HeardRef
  newest: boolean
  auto: boolean
  at: number
  onOpen: (ref: string) => void
  onAccept: (r: HeardRef) => void
  onDismiss: (r: HeardRef) => void
}) {
  const tr = getLanguage() === "en" ? "KJV" : "RST"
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

  // Auto show: only the newest verse, only once it's checked against the Bible
  // text, only while fresh, and never one already put up
  useEffect(() => {
    if (!auto || !newest || !from || !chapter.isSuccess || missing || isShown) return
    if (c >= at && Date.now() - r.at < FRESH_MS) onAccept(r)
  }, [auto, newest, from, chapter.isSuccess, missing, isShown, c, at, r, onAccept])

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
