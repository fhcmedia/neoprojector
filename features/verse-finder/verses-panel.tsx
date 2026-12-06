import { useQuery } from "@tanstack/react-query"
import { BookOpenIcon, XIcon } from "lucide-react"
import { Service as Bible } from "@/bindings/neoprojector/services/bible"
import { cn } from "@/lib/utils"
import { getLanguage, type HeardRef } from "./listener"

const OPEN_KEY = "neoprojector.verseai.versesOpen"
export const getVersesOpen = () => localStorage.getItem(OPEN_KEY) !== "0"
export const setVersesOpen = (on: boolean) => localStorage.setItem(OPEN_KEY, on ? "1" : "0")

const tone = (c: number) => (c >= 80 ? "emerald" : c >= 50 ? "amber" : "zinc")
const BAR = { emerald: "bg-emerald-500", amber: "bg-amber-500", zinc: "bg-zinc-400" }
const TEXT = { emerald: "text-emerald-600 dark:text-emerald-400", amber: "text-amber-600 dark:text-amber-400", zinc: "text-muted-foreground" }

/** Verses heard, in their own panel next to Live sermon: how sure it is (%), the
 *  verse's text, and what the preacher said. Click one to open it in the Bible tab. */
export function VersesPanel({ refs, onOpen, onClose }: { refs: HeardRef[]; onOpen: (ref: string) => void; onClose: () => void }) {
  return (
    <div
      role="dialog"
      aria-label="Verses heard"
      className="fixed top-14 right-[396px] bottom-2 z-40 flex w-[320px] flex-col overflow-hidden rounded-lg border border-border/60 bg-background shadow-2xl"
    >
      <div className="flex items-center gap-2 border-b border-border/50 px-3 py-2">
        <BookOpenIcon className="size-4 text-primary" />
        <div className="flex-1 text-sm font-medium">Verses heard</div>
        <span className="text-[10px] text-muted-foreground">how sure</span>
        <button type="button" onClick={onClose} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close">
          <XIcon className="size-3.5" />
        </button>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-2">
        {!refs.length && <div className="pt-6 text-center text-[11px] text-muted-foreground">Verses the preacher names or reads appear here.</div>}
        {refs.map((r) => (
          <VerseCard key={r.key} r={r} onOpen={onOpen} />
        ))}
      </div>
    </div>
  )
}

function VerseCard({ r, onOpen }: { r: HeardRef; onOpen: (ref: string) => void }) {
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
  return (
    <button
      type="button"
      onClick={() => onOpen(r.text)}
      title="Open in the Bible tab"
      className="block w-full space-y-1 rounded-md border border-border/40 px-2.5 py-2 text-left hover:bg-muted"
    >
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold">{r.text}</span>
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
    </button>
  )
}
