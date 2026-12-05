import { useState, useSyncExternalStore } from "react"
import { cn } from "@/lib/utils"
import {
  type Listener,
  type Speed,
  forgetLearned,
  getSpeed,
  getWordsToKnow,
  quoteFinding,
  setSpeed,
  setWordsToKnow,
  smartLearning,
  topLearned,
} from "./listener"

// Live sermon › Smart: speed, learning the preacher's words, words to know,
// quoted-verse finding, text size.

const SIZE_KEY = "neoprojector.verseai.textSize"
const sizeSubs = new Set<() => void>()
export function useTextSize(): [number, (n: number) => void] {
  const size = useSyncExternalStore(
    (f) => (sizeSubs.add(f), () => sizeSubs.delete(f)),
    () => Number(localStorage.getItem(SIZE_KEY)) || 13
  )
  const set = (n: number) => {
    localStorage.setItem(SIZE_KEY, String(Math.max(11, Math.min(28, n))))
    sizeSubs.forEach((f) => f())
  }
  return [size, set]
}

function Toggle({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-[11px]">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="mt-0.5" />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-muted-foreground">{hint}</span>
      </span>
    </label>
  )
}

const SPEEDS: { id: Speed; label: string; hint: string }[] = [
  { id: "accurate", label: "Accurate", hint: "Whisper turbo: best words, ~2 s a line on the processor" },
  { id: "auto", label: "Auto", hint: "GigaAM when it's downloaded, otherwise the most accurate Whisper that keeps up" },
  { id: "fast", label: "Max speed", hint: "GigaAM: ~0.1 s a line, made for Russian (Whisper small if GigaAM isn't downloaded)" },
]

export function SmartPanel({ l }: { l: Listener }) {
  const [speed, setSpeedState] = useState(getSpeed)
  const [learn, setLearn] = useState(smartLearning.get)
  const [quotes, setQuotes] = useState(quoteFinding.get)
  const [words, setWords] = useState(getWordsToKnow)
  const [learned, setLearned] = useState(() => topLearned(24))
  const [size, setSize] = useTextSize()

  const pickSpeed = async (s: Speed) => {
    setSpeedState(s)
    setSpeed(s)
    // apply now: listening restarts on the new model
    if (l.state.status === "listening") {
      await l.stop()
      await l.start()
    }
  }

  return (
    <div className="space-y-3 py-2.5">
      <div className="space-y-1">
        <div className="text-[11px] font-medium">Speed</div>
        <div className="grid grid-cols-3 gap-1">
          {SPEEDS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => pickSpeed(s.id)}
              className={cn(
                "h-7 rounded-md border border-border/50 text-[11px]",
                speed === s.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div className="text-[10px] text-muted-foreground">{SPEEDS.find((s) => s.id === speed)?.hint}</div>
      </div>

      <Toggle
        on={learn}
        onChange={(v) => {
          setLearn(v)
          smartLearning.set(v)
        }}
        label="Learn from the sermon"
        hint="Remembers the names and words this church uses and gives them to the speech model, so it gets them right more often over time."
      />
      {learn && (
        <div className="space-y-1 pl-5">
          {learned.length ? (
            <div className="flex flex-wrap gap-1">
              {learned.map((w) => (
                <span key={w} className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                  {w}
                </span>
              ))}
            </div>
          ) : (
            <div className="text-[10px] text-muted-foreground">Nothing learned yet: words show here after they're heard a few times.</div>
          )}
          {learned.length > 0 && (
            <button
              type="button"
              onClick={() => {
                forgetLearned()
                setLearned([])
              }}
              className="text-[10px] text-muted-foreground underline hover:text-foreground"
            >
              Forget learned words
            </button>
          )}
        </div>
      )}

      <div className="space-y-1">
        <div className="text-[11px] font-medium">Words to know</div>
        <textarea
          value={words}
          onChange={(e) => {
            setWords(e.target.value)
            setWordsToKnow(e.target.value)
          }}
          rows={2}
          placeholder="Names and words the preacher says, separated by commas: pastor's name, church name, places…"
          className="w-full resize-none rounded-md border border-border/50 bg-transparent px-2 py-1 text-[11px]"
        />
      </div>

      <Toggle
        on={quotes}
        onChange={(v) => {
          setQuotes(v)
          quoteFinding.set(v)
        }}
        label="Find quoted verses"
        hint="When the preacher reads or quotes a verse without saying where it's from, finds it from the words (Синодальный / KJV text)."
      />

      <div className="flex items-center gap-2 text-[11px]">
        <span className="font-medium">Text size</span>
        <button type="button" onClick={() => setSize(size - 1)} className="h-6 w-7 rounded-md border border-border/50 hover:bg-muted">
          A−
        </button>
        <span className="w-6 text-center text-muted-foreground">{size}</span>
        <button type="button" onClick={() => setSize(size + 1)} className="h-6 w-7 rounded-md border border-border/50 hover:bg-muted">
          A+
        </button>
      </div>
    </div>
  )
}
