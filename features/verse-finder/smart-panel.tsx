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
  songLearning,
  songPause,
  topLearned,
  useListenState,
} from "./listener"
import { CORR_MIN, forgetCorrections, getCorrections, hasBible, langName } from "./song-learn"

// Live sermon › Smart: language, speed, learning the preacher's words, learning
// during songs, words to know, quoted-verse finding, text size.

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

const LANGS: { id: string; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Any language: listens to the first ~20 s of clear speech or singing, then stays on that language for the service. Verses are found in Russian and English (the Bibles installed); other languages get the transcript only." },
  { id: "ru", label: "Русский", hint: "The preacher speaks Russian." },
  { id: "en", label: "English", hint: "The preacher speaks English." },
  { id: "both", label: "RU + EN", hint: "A sermon with its translation: Russian and English, one after the other." },
]

/** what was learned while songs were sung: misheard word → the right one, and how many times */
function Corrections() {
  const [list, setList] = useState(() =>
    Object.entries(getCorrections())
      .sort((a, b) => b[1].n - a[1].n)
      .slice(0, 30)
  )
  if (!list.length) return <div className="text-[10px] text-muted-foreground">Nothing learned yet: corrections show here after songs are sung with the lyrics on screen.</div>
  return (
    <>
      <div className="flex flex-wrap gap-1">
        {list.map(([from, c]) => (
          <span key={from} title={c.n >= CORR_MIN ? "Fixed in the sermon" : `Heard ${c.n} of ${CORR_MIN} times before it's used`} className={cn("rounded px-1.5 py-0.5 text-[10px]", c.n >= CORR_MIN ? "bg-muted" : "bg-muted/40 text-muted-foreground")}>
            {from} → {c.to} ×{c.n}
          </span>
        ))}
      </div>
      <button
        type="button"
        onClick={() => {
          forgetCorrections()
          setList([])
        }}
        className="text-[10px] text-muted-foreground underline hover:text-foreground"
      >
        Forget corrections
      </button>
    </>
  )
}

export function SmartPanel({ l, lang, onLang }: { l: Listener; lang: string; onLang: (v: string) => void }) {
  const s = useListenState(l)
  const [songLearn, setSongLearn] = useState(songLearning.get)
  const [songQuiet, setSongQuiet] = useState(songPause.get)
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
        <div className="text-[11px] font-medium">Language</div>
        <div className="grid grid-cols-4 gap-1">
          {LANGS.map((x) => (
            <button
              key={x.id}
              type="button"
              onClick={() => onLang(x.id)}
              className={cn(
                "h-7 rounded-md border border-border/50 text-[11px]",
                lang === x.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              {x.label}
            </button>
          ))}
        </div>
        <div className="text-[10px] text-muted-foreground">{LANGS.find((x) => x.id === lang)?.hint}</div>
        {lang === "auto" && (
          <div className="text-[10px]">
            {s?.detected ? (
              <>
                Heard: <span className="font-medium">{langName(s.detected)}</span>
                {!hasBible(s.detected) && <span className="text-muted-foreground"> · no Bible in this language, transcript only</span>}
                <button type="button" onClick={() => onLang("auto")} className="ml-2 text-muted-foreground underline hover:text-foreground">
                  Detect again
                </button>
              </>
            ) : (
              <span className="text-muted-foreground">{s?.status === "listening" ? "Listening for the language…" : "Detects when listening starts."}</span>
            )}
          </div>
        )}
      </div>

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

      <Toggle
        on={songLearn}
        onChange={(v) => {
          setSongLearn(v)
          songLearning.set(v)
        }}
        label="Learn during songs"
        hint="While a song is on screen, compares what it hears with the lyrics and remembers the words it gets wrong, then fixes them in the sermon. Also picks up names from the lyrics, tunes to the room's noise, and (Auto language) hears the service language."
      />
      {songLearn && (
        <div className="space-y-1 pl-5">
          {s?.song && <div className="text-[10px] text-emerald-500">Song on screen: learning now</div>}
          <Corrections key={s?.song ? "song" : "sermon"} />
        </div>
      )}
      <Toggle
        on={songQuiet}
        onChange={(v) => {
          setSongQuiet(v)
          songPause.set(v)
        }}
        label="No verse pop-ups during songs"
        hint="Lyrics often quote Scripture: verse suggestions wait until the song is off screen."
      />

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
