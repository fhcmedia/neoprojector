import { useEffect, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Events } from "@wailsio/runtime"
import { CheckIcon, CpuIcon, DownloadIcon, LoaderIcon, XIcon } from "lucide-react"
import { Service as VerseAI } from "@/bindings/neoprojector/services/verseai"
import type {
  Hardware,
  ModelStatus,
  Recommendation,
} from "@/bindings/neoprojector/services/verseai/models"
import { cn } from "@/lib/utils"
import { AudioInputPanel, useSavedAudioInput } from "./audio-input-panel"
import { DevConnection } from "./dev-connection"
import { Switch } from "@/components/switch"
import { getAutoStart, setAutoStart } from "@/features/verse-finder/listener"

// VerseFinderPanel — Settings → AI Verse Finder (Windows only). This
// first part shows what the computer has, which models fit next to
// projection, and downloads them. Nothing heavy runs on its own: every
// download (and, later, the benchmark) starts from a click.

type Progress = { id: string; done: number; total: number; state: string; error?: string }

const GB = 1024 ** 3
const size = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`)
const KIND_LABEL: Record<string, string> = {
  speech: "Speech to text",
  embed: "Verse matching",
  llm: "Reasoning",
  engine: "Engine",
}
const TIER_LABEL: Record<string, string> = {
  full: "Full — everything on the graphics card",
  medium: "Medium — lighter models on the graphics card",
  light: "Light — runs on the processor",
}

export function useVerseFinderSupported() {
  const { data } = useQuery({
    queryKey: ["verseai", "hardware"],
    queryFn: () => VerseAI.Hardware() as unknown as Promise<Hardware>,
    staleTime: Infinity,
  })
  return !!data?.supported
}

export function VerseFinderPanel() {
  const qc = useQueryClient()
  const hw = useQuery({
    queryKey: ["verseai", "hardware"],
    queryFn: () => VerseAI.Hardware() as unknown as Promise<Hardware>,
    staleTime: Infinity,
  })
  const rec = useQuery({
    queryKey: ["verseai", "recommendation"],
    queryFn: () => VerseAI.Recommendation() as unknown as Promise<Recommendation>,
    staleTime: Infinity,
  })
  const models = useQuery({
    queryKey: ["verseai", "models"],
    queryFn: () => VerseAI.Models() as unknown as Promise<ModelStatus[]>,
  })

  // live progress: patch the cached list instead of refetching every tick
  useEffect(() => {
    const off = Events.On("verseai:download", (event: { data?: Progress }) => {
      const p = event.data
      if (!p) return
      if (p.state === "done" || p.state === "failed" || p.state === "cancelled") {
        qc.invalidateQueries({ queryKey: ["verseai", "models"] })
        if (p.state === "failed") failures.set(p.id, p.error || "Download failed.")
        return
      }
      failures.delete(p.id)
      qc.setQueryData<ModelStatus[]>(["verseai", "models"], (list) =>
        list?.map((m) => (m.id === p.id ? { ...m, downloading: true, done: p.done } : m))
      )
    })
    return () => off()
  }, [qc])

  if (!hw.data || !rec.data || !models.data) {
    return <div className="py-3 text-xs text-muted-foreground">Checking this computer…</div>
  }
  const h = hw.data
  const r = rec.data
  // whisper-small too (keeps up on the processor), and the graphics-card speech engine when there's a card for it
  const recommended = new Set(["gigaam-v4", "engine-sherpa", r.speech, "whisper-small", r.embed, r.llm, r.engine, "engine-whisper-cpu", r.onGpu ? "engine-whisper-vulkan" : ""].filter(Boolean))
  const want = models.data.filter((m) => recommended.has(m.id))
  const missing = want.filter((m) => !m.installed && !m.downloading)
  const others = models.data.filter((m) => !recommended.has(m.id))

  const start = async (ids: string[]) => {
    for (const id of ids) await VerseAI.Download(id)
    qc.invalidateQueries({ queryKey: ["verseai", "models"] })
  }

  return (
    <div className="divide-y divide-border/40">
      <DevConnection />
      <ReadyCheck modelsReady={want.every((m) => m.installed)} downloading={want.some((m) => m.downloading)} />
      <AudioInputPanel />
      <div className="space-y-2 py-3">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <CpuIcon className="size-3.5" /> This computer
        </div>
        <dl className="grid grid-cols-[110px_1fr] gap-y-1 text-[11px]">
          <dt className="text-muted-foreground">Processor</dt>
          <dd>{h.cpu || "Unknown"} · {h.cores} threads</dd>
          <dt className="text-muted-foreground">Memory</dt>
          <dd>{size(h.ramBytes)}</dd>
          {(h.gpus || []).map((g) => (
            <div key={g.name} className="contents">
              <dt className="text-muted-foreground">Graphics</dt>
              <dd>
                {g.name} · {size(g.vramBytes)}
                {!g.discrete && <span className="text-muted-foreground"> (built-in, not used for AI)</span>}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="space-y-2 py-3">
        <div className="text-xs font-medium">Recommended setup</div>
        <div className="text-[11px]">{TIER_LABEL[r.tier] || r.tier}</div>
        <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground">
          {(r.reasons || []).map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
        <div className="space-y-1 pt-1">
          {want.map((m) => (
            <ModelRow key={m.id} m={m} />
          ))}
        </div>
        <div className="flex items-center gap-2 pt-2">
          <button
            type="button"
            disabled={!missing.length}
            onClick={() => start(missing.map((m) => m.id))}
            className="flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-3 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            <DownloadIcon className="size-3.5" />
            {missing.length
              ? `Download recommended (${size(missing.reduce((a, m) => a + m.size, 0))})`
              : "Recommended models are ready"}
          </button>
          <span className="text-[11px] text-muted-foreground">
            Downloads only when you click. Best done outside a service.
          </span>
        </div>
      </div>

      <div className="space-y-2 py-3">
        <div className="text-xs font-medium">Speed test</div>
        <div className="text-[11px] text-muted-foreground">
          Measures how fast these models run next to projection. It only runs when you press the button, so it never
          slows a service by itself. Available once listening and verse matching are added in the next update.
        </div>
        <button
          type="button"
          disabled
          className="flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-3 text-xs text-muted-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          Run speed test
        </button>
      </div>

      <details className="py-3">
        <summary className="cursor-pointer text-xs font-medium">Other models</summary>
        <div className="space-y-1 pt-2">
          {others.map((m) => (
            <ModelRow key={m.id} m={m} />
          ))}
        </div>
      </details>
    </div>
  )
}

// ReadyCheck — what's left before the Verse Finder can listen on Sunday.
function ReadyCheck({ modelsReady, downloading }: { modelsReady: boolean; downloading: boolean }) {
  const audio = useSavedAudioInput()
  const heard = !!audio?.heardAt
  const steps = [
    { ok: modelsReady, text: modelsReady ? "AI models downloaded" : downloading ? "AI models downloading…" : "Download the recommended AI models (below)" },
    { ok: !!audio, text: audio ? `Audio input: ${audio.label}` : "Choose the audio input (below)" },
    {
      ok: heard,
      text: heard
        ? `Heard a good level on it ${new Date(audio!.heardAt!).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
        : "Check the level: press Listen while someone talks into the pulpit mic",
    },
  ]
  const ready = steps.every((s) => s.ok)
  return (
    <div className="space-y-1.5 py-3">
      <div className="text-xs font-medium">{ready ? "Ready for listening" : "Getting ready"}</div>
      {steps.map((s) => (
        <div key={s.text} className="flex items-center gap-1.5 text-[11px]">
          {s.ok ? <CheckIcon className="size-3.5 text-emerald-500" /> : <span className="grid size-3.5 place-items-center"><span className="size-1.5 rounded-full bg-muted-foreground/50" /></span>}
          <span className={s.ok ? "" : "text-muted-foreground"}>{s.text}</span>
        </div>
      ))}
      <div className="text-[11px] text-muted-foreground">
        {ready ? "Open Live sermon (the microphone button at the top) to see what it hears." : "Best done outside a service."}
      </div>
      <AutoStartRow />
    </div>
  )
}

function AutoStartRow() {
  const [on, setOn] = useState(getAutoStart)
  return (
    <label className="flex items-center justify-between gap-3 pt-1.5 text-[11px]">
      <span>
        <span className="font-medium">Start listening when NeoProjector opens</span>
        <span className="block text-muted-foreground">Live sermon starts by itself a few seconds after launch and after updates. Stop it any time.</span>
      </span>
      <Switch
        checked={on}
        onCheckedChange={(v: boolean) => {
          setOn(v)
          setAutoStart(v)
        }}
      />
    </label>
  )
}

// failures survive refetches until the next attempt
const failures = new Map<string, string>()

function ModelRow({ m }: { m: ModelStatus }) {
  const qc = useQueryClient()
  const refresh = () => qc.invalidateQueries({ queryKey: ["verseai", "models"] })
  const pct = m.size ? Math.min(100, Math.round((m.done / m.size) * 100)) : 0
  const failed = failures.get(m.id)
  return (
    <div className="flex items-center gap-2 rounded-md border border-border/40 px-2.5 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5 text-[11px]">
          <span className="font-medium">{m.name}</span>
          <span className="text-muted-foreground">
            {KIND_LABEL[m.kind]} · {size(m.size)} · {m.license}
          </span>
        </div>
        <div className={cn("truncate text-[11px]", failed ? "text-destructive" : "text-muted-foreground")}>
          {failed || m.note}
        </div>
        {m.downloading && (
          <div className="mt-1 h-1 overflow-hidden rounded bg-muted">
            <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
      {m.installed ? (
        <span className="flex items-center gap-1 text-[11px] text-emerald-500">
          <CheckIcon className="size-3.5" /> Ready
        </span>
      ) : m.downloading ? (
        <button
          type="button"
          title="Cancel"
          onClick={() => VerseAI.Cancel(m.id).then(refresh)}
          className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <LoaderIcon className="size-3 animate-spin" /> {pct}% <XIcon className="size-3" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            failures.delete(m.id)
            VerseAI.Download(m.id).then(refresh)
          }}
          className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <DownloadIcon className="size-3.5" /> Download
        </button>
      )}
    </div>
  )
}
