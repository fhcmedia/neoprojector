import { Component, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { BellOffIcon, BellRingIcon, BookOpenIcon, DownloadIcon, EyeIcon, LoaderIcon, Maximize2Icon, MinusIcon, MicIcon, SlidersHorizontalIcon, SparklesIcon, SquareIcon, Trash2Icon, XIcon } from "lucide-react"
import { SmartPanel, useTextSize } from "./smart-panel"
import { ReadingNow, VersesPanel, getVersesOpen, setVersesOpen } from "./verses-panel"
import { useFloating, vh, vw } from "./floating"
import { refMarks } from "./spot-refs"
import { Service as Bible } from "@/bindings/neoprojector/services/bible"
import { Service as VerseAI } from "@/bindings/neoprojector/services/verseai"
import { Service as DevLink } from "@/bindings/neoprojector/services/devlink"
import { AudioInputPanel } from "@/features/settings/audio-input-panel"
import { cn } from "@/lib/utils"
import { useQuery } from "@tanstack/react-query"
import type { ModelStatus } from "@/bindings/neoprojector/services/verseai/models"
import { type QuoteMatch, getAutoStart, getLanguage, getListener, setLanguage, setListenerEngine, useListenState, voiceColors, type Listener } from "./listener"
import { langName } from "./song-learn"
import { useLive } from "@/features/live/live-context"
import type { SlotValue } from "@/features/templates/types"

// LiveSermon — the microphone button in the top bar (Windows only) and the
// Live sermon panel it opens: start/stop listening, the audio check, what
// the preacher is saying as it's said, and the Bible references heard
// (click one to open it in the Bible tab, then show it as usual).
// The panel floats over the app without blocking it, and listening keeps
// going when it's closed.

/** the text with the references being said highlighted ("Иоанна третья глава", "verse 20") */
function Marked({ text }: { text: string }) {
  const marks = refMarks(text)
  if (!marks.length) return <>{text}</>
  const out: React.ReactNode[] = []
  let at = 0
  for (const [a, b] of marks) {
    if (a > at) out.push(text.slice(at, a))
    out.push(
      <mark key={a} className="rounded bg-amber-400/30 px-0.5 font-medium text-foreground">
        {text.slice(a, b)}
      </mark>
    )
    at = b
  }
  if (at < text.length) out.push(text.slice(at))
  return <>{out}</>
}

/** asks the Bible tab to show a reference (features/library/library-view listens) */
const MIN_KEY = "neoprojector.verseai.minimised"
const HIDE_KEY = "neoprojector.verseai.hidden"
type Part = "status" | "transcript" | "partial" | "tags" | "footer"
const PARTS: [Part, string][] = [
  ["status", "Input level & speed"],
  ["transcript", "Transcript"],
  ["partial", "Live grey text"],
  ["tags", "Verse tags in the text"],
  ["footer", "Save / Clear buttons"],
]

export function openBibleRef(text: string) {
  window.dispatchEvent(new CustomEvent("neoprojector:open-bible-ref", { detail: text }))
}

function listener(): Listener {
  const existing = getListener()
  if (existing) return existing
  const l = setListenerEngine({
      start: async (id) => {
        const r = await VerseAI.StartListening(id)
        return { model: r.model, modelId: r.modelId, mode: r.mode, gpu: r.gpu, draft: r.draft }
      },
      findQuote: (text, tr) => Bible.FindQuote(text, tr) as unknown as Promise<QuoteMatch[]>,
      findInChapter: (text, tr, book, chapter, chapterIn) => Bible.FindInChapter(text, tr, book, chapter, chapterIn) as unknown as Promise<QuoteMatch[]>,
      verseCounts: (tr) => Bible.VerseCounts(tr) as unknown as Promise<Record<string, number[] | undefined>>,
      installed: async () => ((await VerseAI.Models()) as unknown as ModelStatus[]).filter((m) => m.kind === "speech" && m.installed).map((m) => m.id),
      stop: () => VerseAI.StopListening(),
      transcribe: (pcm, opts) => VerseAI.Transcribe(pcm, { ...opts, draft: !!opts.draft }),
      transcribeDetect: (pcm, opts) => VerseAI.TranscribeDetect(pcm, { ...opts, draft: false }),
    })
  l.onDiag = (line) => DevLink.Log(line).catch(() => {})
  // every 2 minutes while listening: verse lookups done / failed
  setInterval(() => {
    if (l.state.status === "listening") DevLink.Log(`verse search: ${l.quoteStats.ok} lookups, ${l.quoteStats.failed} failed, guess ${l.state.guess ? l.state.guess.matches[0]?.key : "none"}`).catch(() => {})
  }, 120_000)
  l.onReconnect = (label) => DevLink.Log(`live: audio input dropped and was opened again · ${label}`).catch(() => {})
  l.onSkip = (ms) => DevLink.Log(`live: ${(ms / 1000).toFixed(1)}s blip not sent (no speech followed)`).catch(() => {})
  // stream to the developer's dashboard over the developer connection (dropped when not connected)
  let last = ""
  let lastStatus = ""
  let lastPhrase = 0
  let lastPartial = ""
  let lastLevel = 0
  let lastGuess = 0
  let lines = 0
  const sent = new Set<string>()
  const ev = (kind: string, data: unknown) => DevLink.Event(kind, JSON.stringify(data)).catch(() => {})
  l.subscribe(() => {
    const s = l.state
    const line = `live: ${s.status}${s.error ? ` — ${s.error}` : ""}${s.model ? ` · ${s.model}` : ""}${s.input ? ` · ${s.input}` : ""}`
    if (line !== last) {
      last = line
      DevLink.Log(line).catch(() => {})
    }
    // one line per phrase in the dashboard's activity log: audio length, time taken, text
    if (s.phrase && s.phrase.n !== lastPhrase) {
      lastPhrase = s.phrase.n
      const p = s.phrase
      DevLink.Log(`phrase ${p.sec}s audio → ${(p.ms / 1000).toFixed(1)}s${p.dropped ? ` DROPPED (${p.dropped})` : ""}: ${p.text.slice(0, 120)}`).catch(() => {})
    }
    const st = { status: s.status, error: s.error || "", model: s.model || "", input: s.input || "", latency: s.latency || 0, busy: s.busy, speaking: s.speaking }
    const stKey = JSON.stringify({ ...st, latency: Math.round(st.latency / 100) })
    if (stKey !== lastStatus) {
      lastStatus = stKey
      ev("status", st)
    }
    if (s.status === "listening" && Date.now() - lastLevel > 400) {
      lastLevel = Date.now()
      ev("level", Math.round(s.level))
    }
    if (s.partial !== lastPartial) {
      lastPartial = s.partial
      ev("partial", s.partial ? { text: s.partial, marks: refMarks(s.partial) } : "")
    }
    if (s.guess && s.guess.at !== lastGuess) {
      lastGuess = s.guess.at
      ev("guess", { said: s.guess.said, matches: s.guess.matches.map((m) => ({ ref: m.key, text: m.text, confidence: m.confidence, both: !!m.both })) })
    } else if (!s.guess && lastGuess) {
      lastGuess = 0
      ev("guess", null)
    }
    if (s.lines.length === 0 && lines > 0) {
      lines = 0
      sent.clear()
      ev("clear", null)
    }
    const fresh = s.lines.filter((x) => x.id > lines)
    for (const x of fresh) ev("line", { text: x.text, marks: refMarks(x.text), refs: x.refs.map((r) => `${r.book} ${r.chapter}${r.verseStart ? `:${r.verseStart}` : ""}${r.verseEnd && r.verseEnd !== r.verseStart ? `-${r.verseEnd}` : ""}`) })
    if (fresh.length) lines = fresh[fresh.length - 1].id
    for (const r of s.refs) {
      const k = `${r.key}@${r.at}`
      if (!sent.has(k)) {
        sent.add(k)
        ev("ref", { text: r.text, said: r.said, confidence: r.confidence })
      }
    }
  })
  return l
}

// any error in the panel shows here (and in the developer log) instead of the panel silently not opening
const LAYOUT_KEYS = ["neoprojector.verseai.box", "neoprojector.verseai.bar", "neoprojector.verseai.versesBox", MIN_KEY, HIDE_KEY]
class PanelGuard extends Component<{ children: ReactNode; onClose: () => void }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    DevLink.Log(`live panel error: ${error?.message || error} ${(info.componentStack || "").slice(0, 400)}`).catch(() => {})
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div role="alert" className="fixed top-14 right-2 z-50 w-[380px] space-y-2 rounded-lg border border-amber-500/40 bg-background p-3 text-xs shadow-2xl">
        <div className="font-medium">Live sermon couldn't open</div>
        <div className="break-words text-muted-foreground">{String(this.state.error.message || this.state.error)}</div>
        <div className="flex gap-2">
          <button
            type="button"
            className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground"
            onClick={() => {
              LAYOUT_KEYS.forEach((k) => localStorage.removeItem(k))
              this.setState({ error: undefined })
            }}
          >
            Reset panel and try again
          </button>
          <button type="button" className="rounded-md border border-border/60 px-3 py-1.5" onClick={this.props.onClose}>
            Close
          </button>
        </div>
      </div>
    )
  }
}

// errors anywhere in the app go to the developer log too
if (typeof window !== "undefined" && !(window as unknown as { __npErr?: boolean }).__npErr) {
  ;(window as unknown as { __npErr?: boolean }).__npErr = true
  window.addEventListener("error", (e) => DevLink.Log(`js error: ${e.message} @ ${e.filename}:${e.lineno}`).catch(() => {}))
  window.addEventListener("unhandledrejection", (e) => DevLink.Log(`js rejection: ${String((e.reason as Error)?.message || e.reason).slice(0, 300)}`).catch(() => {}))
}

let autoStarted = false // once per launch: a Stop press stays stopped

// "Stop verses": keep listening (transcript, verses still collected in the
// Verses list) but no verse pop-ups or "reading now" card. Remembered.
const POPUPS_KEY = "neoprojector.verseai.popupsOff"
const popupSubs = new Set<() => void>()
function useVersePopups(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    (f) => (popupSubs.add(f), () => popupSubs.delete(f)),
    () => localStorage.getItem(POPUPS_KEY) !== "1"
  )
  const set = (v: boolean) => {
    localStorage.setItem(POPUPS_KEY, v ? "0" : "1")
    popupSubs.forEach((f) => f())
  }
  return [on, set]
}

const slotText = (v: SlotValue | undefined) => (!v ? "" : typeof v === "string" ? v : v.map((x) => x.text).join(""))

export function LiveSermonButton() {
  const l = listener()
  const s = useListenState(l)
  const [open, setOpen] = useState(false)

  // the song slide on screen: the listener learns from it while it's sung
  const { live } = useLive()
  const lyrics = live?.kind === "song" ? [live.fill.primary, live.fill.tertiary].map(slotText).filter(Boolean).join("\n") : ""
  useEffect(() => {
    l.setSong(lyrics || null)
  }, [l, lyrics])

  // auto start (Settings › AI Verse Finder): a few seconds after launch, when a speech model is downloaded
  useEffect(() => {
    if (autoStarted || !getAutoStart()) return
    autoStarted = true
    const t = setTimeout(async () => {
      try {
        const models = (await VerseAI.Models()) as unknown as ModelStatus[]
        if (models.some((m) => m.kind === "speech" && m.installed) && l.state.status === "idle") await l.start()
      } catch {
        // not set up yet: nothing to start
      }
    }, 3000)
    return () => clearTimeout(t)
  }, [l])
  const on = s?.status === "listening"
  const [popups] = useVersePopups()
  return (
    <>
      <button
        type="button"
        aria-label="Live sermon"
        title={on ? "Listening to the sermon" : "Live sermon: listen and find verses"}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "relative grid w-12 place-items-center transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
          open ? "bg-muted text-foreground" : "text-muted-foreground"
        )}
      >
        <MicIcon className="h-4 w-4" />
        {on && <span className="absolute top-3 right-3 h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />}
        {s?.status === "error" && <span className="absolute top-3 right-3 h-1.5 w-1.5 rounded-full bg-amber-500" />}
      </button>
      {open && (
        <PanelGuard onClose={() => setOpen(false)}>
          <LivePanel l={l} onClose={() => setOpen(false)} />
        </PanelGuard>
      )}
      {/* panel closed while listening: verses still pop up to approve */}
      {!open && on && s && popups && (
        <PanelGuard onClose={() => {}}>
          <VersesPanel open={false} refs={s.refs} guess={s.guess} onOpen={openBibleRef} onClose={() => {}} />
        </PanelGuard>
      )}
    </>
  )
}

function LivePanel({ l, onClose }: { l: Listener; onClose: () => void }) {
  const s = useListenState(l)!
  const [lang, setLang] = useState(getLanguage)
  const [audio, setAudio] = useState(false)
  const [smart, setSmart] = useState(false)
  const [verses, setVerses] = useState(getVersesOpen)
  const [popups, setPopups] = useVersePopups()
  const [voices, setVoicesState] = useState(voiceColors.get)
  const setVoices = (on: boolean) => {
    setVoicesState(on)
    voiceColors.set(on)
  }
  // minimise to a small bar, and hide the parts the operator doesn't want
  const [min, setMinState] = useState(() => localStorage.getItem(MIN_KEY) === "1")
  const setMin = (on: boolean) => {
    setMinState(on)
    localStorage.setItem(MIN_KEY, on ? "1" : "0")
  }
  const [hide, setHideState] = useState<Partial<Record<Part, boolean>>>(() => {
    try {
      return JSON.parse(localStorage.getItem(HIDE_KEY) || "{}")
    } catch {
      return {}
    }
  })
  const toggleHide = (k: Part) =>
    setHideState((h) => {
      const next = { ...h, [k]: !h[k] }
      localStorage.setItem(HIDE_KEY, JSON.stringify(next))
      return next
    })
  const [eye, setEye] = useState(false)
  const showVerses = (on: boolean) => {
    setVerses(on)
    setVersesOpen(on)
  }
  const [size] = useTextSize()
  // drag by the header, resize from any edge; remembered between runs
  const box = useFloating("neoprojector.verseai.box", () => ({ x: vw() - 388, y: 56, w: 380, h: vh() - 64 }), { w: 300, h: 200 })
  const bar = useFloating("neoprojector.verseai.bar", () => ({ x: vw() - 388, y: vh() - 52, w: 380, h: 44 }), { w: 240, h: 44 })
  const speech = useQuery({
    queryKey: ["verseai", "models"],
    queryFn: () => VerseAI.Models() as unknown as Promise<ModelStatus[]>,
    select: (list) => list.filter((m) => m.kind === "speech" && m.installed),
  })
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [s.lines.length, s.partial])

  const on = s.status === "listening"
  const starting = s.status === "starting"
  const pct = Math.max(0, Math.min(100, ((s.level + 60) / 60) * 100))

  if (min) {
    const last = s.partial || s.lines[s.lines.length - 1]?.text || (on ? "Listening…" : starting ? "Starting…" : "Not listening")
    return (
      <>
        {popups && <VersesPanel open={false} refs={s.refs} guess={s.guess} onOpen={openBibleRef} onClose={() => showVerses(false)} />}
        <div
          role="dialog"
          aria-label="Live sermon (minimised)"
          {...bar.handle}
          style={{ ...bar.handle.style, left: bar.rect.x, top: bar.rect.y, width: bar.rect.w }}
          className="fixed z-40 flex items-center gap-2 rounded-lg border border-border/60 bg-background px-3 py-2 shadow-2xl"
        >
          <span className={cn("size-2 shrink-0 rounded-full", on ? "animate-pulse bg-red-500" : starting ? "bg-amber-500" : "bg-muted-foreground/40")} />
          <span className={cn("min-w-0 flex-1 truncate text-xs", s.partial && "text-muted-foreground italic")}>{last}</span>
          {!popups && (
            <button type="button" onClick={() => setPopups(true)} className="rounded p-1 text-amber-500 hover:bg-muted" aria-label="Verse pop-ups off: turn on" title="Verse pop-ups off (still listening). Click to show verses again">
              <BellOffIcon className="size-3.5" />
            </button>
          )}
          {s.refs.length > 0 && (
            <button type="button" onClick={() => { setMin(false); showVerses(true) }} className="flex items-center gap-1 rounded px-1.5 text-[11px] text-primary hover:bg-primary/10" title="Verses heard">
              <BookOpenIcon className="size-3" /> {s.refs.length}
            </button>
          )}
          {on || starting ? (
            <button type="button" onClick={() => l.stop()} className="rounded p-1 text-red-500 hover:bg-muted" aria-label="Stop listening" title="Stop listening">
              <SquareIcon className="size-3" />
            </button>
          ) : (
            <button type="button" onClick={() => l.start()} className="rounded p-1 text-primary hover:bg-muted" aria-label="Start listening" title="Start listening">
              <MicIcon className="size-3.5" />
            </button>
          )}
          <button type="button" onClick={() => setMin(false)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Expand" title="Expand">
            <Maximize2Icon className="size-3.5" />
          </button>
        </div>
      </>
    )
  }

  return (
    <>
    {(popups || verses) && <VersesPanel open={verses} refs={s.refs} guess={popups ? s.guess : undefined} onOpen={openBibleRef} onClose={() => showVerses(false)} />}
    <div
      role="dialog"
      aria-label="Live sermon"
      style={{ ...box.style, height: hide.transcript ? undefined : box.rect.h }}
      className="fixed z-40 flex flex-col overflow-hidden rounded-lg border border-border/60 bg-background shadow-2xl"
    >
      {box.resizers}
      <div {...box.handle} className="flex items-center gap-2 border-b border-border/50 px-3 py-2">
        <MicIcon className="size-4" />
        <div className="flex-1 text-sm font-medium">Live sermon</div>
        <select
          value={lang}
          onChange={(e) => {
            setLang(e.target.value)
            setLanguage(e.target.value)
          }}
          className="h-7 rounded-md border border-border/50 bg-transparent px-1.5 text-[11px]"
          title="Language the preacher speaks"
        >
          <option value="auto">{lang === "auto" ? (s.detected ? `Auto: ${langName(s.detected)}` : "Auto: listening…") : "Auto (any language)"}</option>
          <option value="ru">Русский</option>
          <option value="en">English</option>
          <option value="both">RU + EN</option>
        </select>
        <div className="relative">
          <button type="button" onClick={() => setEye((e) => !e)} aria-label="Show or hide parts" title="Show or hide parts" className={cn("rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground", eye && "bg-muted text-foreground")}>
            <EyeIcon className="size-4" />
          </button>
          {eye && (
            <div className="absolute top-8 right-0 z-50 w-48 space-y-1 rounded-md border border-border/60 bg-background p-2 shadow-xl">
              <div className="pb-1 text-[10px] text-muted-foreground">Show</div>
              {PARTS.map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={!hide[k]} onChange={() => toggleHide(k)} className="accent-primary" />
                  {label}
                </label>
              ))}
            </div>
          )}
        </div>
        <button type="button" onClick={() => setMin(true)} aria-label="Minimise" title="Minimise to a small bar" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
          <MinusIcon className="size-4" />
        </button>
        <button type="button" onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground">
          <XIcon className="size-4" />
        </button>
      </div>

      <div className="space-y-2 border-b border-border/50 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {on || starting ? (
            <button
              type="button"
              onClick={() => l.stop()}
              className="flex h-8 items-center gap-1.5 rounded-md bg-red-600 px-3 text-xs font-medium text-white hover:bg-red-500"
            >
              {starting ? <LoaderIcon className="size-3.5 animate-spin" /> : <SquareIcon className="size-3" />}
              {starting ? "Starting… (tap to cancel)" : "Stop listening"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => l.start()}
              className="flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
            >
              <MicIcon className="size-3.5" /> Start listening
            </button>
          )}
          <button
            type="button"
            onClick={() => setAudio((a) => !a)}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
              audio && "bg-muted text-foreground"
            )}
          >
            <SlidersHorizontalIcon className="size-3.5" /> Audio check
          </button>
          <button
            type="button"
            onClick={() => setSmart((a) => !a)}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
              smart && "bg-muted text-foreground"
            )}
          >
            <SparklesIcon className="size-3.5" /> Smart
          </button>
          <button
            type="button"
            onClick={() => showVerses(!verses)}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
              verses && "bg-muted text-foreground"
            )}
          >
            <BookOpenIcon className="size-3.5" /> Verses{s.refs.length ? ` (${s.refs.length})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setPopups(!popups)}
            title={popups ? "Keep listening, but don't pop up verses" : "Verse pop-ups are off (still listening). Click to show them again"}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs",
              popups
                ? "border-border/50 text-muted-foreground hover:bg-muted hover:text-foreground"
                : "border-amber-500/50 bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 dark:text-amber-400"
            )}
          >
            {popups ? <BellOffIcon className="size-3.5" /> : <BellRingIcon className="size-3.5" />}
            {popups ? "Stop verses" : "Show verses"}
          </button>
          <button
            type="button"
            onClick={() => setVoices(!voices)}
            title={
              voices
                ? "Voices on: new lines are highlighted blue for a low (male) voice, pink for a high (female) voice. By pitch only, so it can be wrong; unclear lines stay plain. Click to turn off"
                : "Highlight lines by voice: blue for a low (male) voice, pink for a high (female) voice"
            }
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs",
              voices ? "border-border/50 bg-muted text-foreground" : "border-border/50 text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            <span className="flex">
              <span className="size-2 rounded-full bg-sky-500" />
              <span className="-ml-0.5 size-2 rounded-full bg-pink-500" />
            </span>
            Voices {voices ? "on" : "off"}
          </button>
        </div>
        {on && !hide.status && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span className="truncate">{s.input}</span>
              <span>{s.busy ? "recognising…" : s.speaking ? "hearing speech" : "waiting for speech"}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-muted">
              <div
                className={cn("h-full transition-[width] duration-100", s.level > -1 ? "bg-destructive" : s.level > -42 ? "bg-emerald-500" : "bg-amber-500")}
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="text-[10px] text-muted-foreground/70">
              {s.model} · on this computer
              {s.latency ? ` · ${(s.latency / 1000).toFixed(1)} s per phrase` : ""}
              {s.latency && s.latency > 2500 ? " · slow: try a faster model" : ""}
            </div>
            {s.inputMissing && (
              <div className="text-[11px] text-amber-500">The chosen input isn't connected, so the default input is used. Open Audio check to pick another.</div>
            )}
          </div>
        )}
        {!on && !starting && speech.data && speech.data.length === 0 && (
          <div className="text-[11px] text-muted-foreground">Download a speech model first: Settings › AI Verse Finder.</div>
        )}
        {s.status === "error" && <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-1.5 text-[11px] text-amber-600 dark:text-amber-400">{s.error}</div>}
      </div>

      {audio && (
        <div className="max-h-[45%] overflow-y-auto border-b border-border/50 px-3">
          <AudioInputPanel />
        </div>
      )}

      {smart && (
        <div className="max-h-[55%] overflow-y-auto border-b border-border/50 px-3">
          <SmartPanel
            l={l}
            lang={lang}
            onLang={(v) => {
              setLang(v)
              setLanguage(v)
            }}
          />
        </div>
      )}

      {!verses && popups && s.guess && (
        <div className="border-b border-border/50 px-3 py-2">
          <ReadingNow guess={s.guess} onOpen={openBibleRef} compact />
        </div>
      )}

      {!hide.transcript && (
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
        style={{ fontSize: size }}
        className="flex-1 space-y-1.5 overflow-y-auto px-3 py-2 leading-relaxed"
      >
        {!s.lines.length && !s.partial && (
          <div className="pt-6 text-center text-[11px] text-muted-foreground">
            {on ? "Words appear here as the preacher speaks." : "Press Start listening when the sermon begins. Everything runs on this computer."}
          </div>
        )}
        {s.lines.map((line) => (
          <p
            key={line.id}
            className={cn(
              voices && line.voice && "-mx-1.5 rounded border-l-2 px-1.5",
              voices && line.voice === "male" && "border-sky-500 bg-sky-500/15",
              voices && line.voice === "female" && "border-pink-500 bg-pink-500/15"
            )}
          >
            {line.lang && (
              <span
                className={cn(
                  "mr-1.5 inline-block rounded px-1 align-[1px] font-mono text-[9px] font-semibold",
                  line.lang === "ru" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                )}
                title={line.lang === "ru" ? "Heard in Russian" : "Heard in English"}
              >
                {line.lang.toUpperCase()}
              </span>
            )}
            <Marked text={line.text} />
            {!hide.tags && line.refs.map((r) => (
              <button
                key={r.said}
                type="button"
                onClick={() => openBibleRef(`${r.book} ${r.chapter}${r.verseStart ? `:${r.verseStart}` : ""}`)}
                className="ml-1 rounded bg-primary/10 px-1 text-[11px] font-medium text-primary hover:bg-primary/20"
              >
                {r.book} {r.chapter}
                {r.verseStart ? `:${r.verseStart}` : ""}
                {r.verseEnd && r.verseEnd !== r.verseStart ? `-${r.verseEnd}` : ""}
              </button>
            ))}
          </p>
        ))}
        {s.partial && !hide.partial && (
          <p className="text-muted-foreground italic">
            <Marked text={s.partial} />
          </p>
        )}
      </div>
      )}

      {s.lines.length > 0 && !hide.transcript && !hide.footer && (
        <div className="flex justify-end gap-3 border-t border-border/50 px-3 py-1.5">
          <button type="button" onClick={() => saveTranscript(s.lines)} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
            <DownloadIcon className="size-3" /> Save transcript
          </button>
          <button type="button" onClick={() => l.clear()} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
            <Trash2Icon className="size-3" /> Clear
          </button>
        </div>
      )}
    </div>
    </>
  )
}

function saveTranscript(lines: { text: string; at: number }[]) {
  const day = new Date().toISOString().slice(0, 10)
  const body = lines.map((l) => `${new Date(l.at).toLocaleTimeString()}  ${l.text}`).join("\n")
  const a = document.createElement("a")
  a.href = URL.createObjectURL(new Blob([body], { type: "text/plain;charset=utf-8" }))
  a.download = `sermon-${day}.txt`
  a.click()
  URL.revokeObjectURL(a.href)
}
