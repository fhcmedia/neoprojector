import { useCallback, useEffect, useRef, useState } from "react"
import {
  AlertTriangleIcon,
  CheckIcon,
  MicIcon,
  PlayIcon,
  RefreshCwIcon,
  SearchIcon,
  SquareIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"

// AudioInputPanel — Settings → AI Verse Finder → Audio input. Picks the
// input the preacher's voice comes in on (usually the sound board's feed
// into a USB interface or the line-in). Everything here starts from a
// click: listening to an input, scanning all inputs to find the one with
// sound, and the 5-second test recording. The choice is saved on this
// computer; the listener uses getSavedAudioInput() to open it.

const KEY = "neoprojector.verseai.audioInput"

export type SavedAudioInput = {
  deviceId: string
  label: string
  /** last time we heard a usable level on it (ms) */
  heardAt?: number
}

export function getSavedAudioInput(): SavedAudioInput | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null")
    return v && typeof v.deviceId === "string" ? v : null
  } catch {
    return null
  }
}

function save(v: SavedAudioInput | null) {
  if (v) localStorage.setItem(KEY, JSON.stringify(v))
  else localStorage.removeItem(KEY)
  window.dispatchEvent(new Event("verseai:audio-input"))
}

/** The saved input, re-read whenever it changes (for the ready checklist). */
export function useSavedAudioInput() {
  const [v, setV] = useState(getSavedAudioInput)
  useEffect(() => {
    const on = () => setV(getSavedAudioInput())
    window.addEventListener("verseai:audio-input", on)
    return () => window.removeEventListener("verseai:audio-input", on)
  }, [])
  return v
}

// Raw signal: the sound board already shapes the voice, and Windows' echo
// cancelling / noise suppression / auto gain would garble the words.
export const RAW_AUDIO: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
}

export function openInput(deviceId?: string) {
  return navigator.mediaDevices.getUserMedia({
    audio: { ...RAW_AUDIO, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
  })
}

// dBFS. rms/peak are now; recent/recentPeak are the loudest of the last 3 seconds,
// so a pause between sentences doesn't read as "no sound"
type Level = { rms: number; peak: number; recent: number; recentPeak: number }

const SILENT = -60
const QUIET = -42
const CLIP = -1

function verdict(l: Level | null): { text: string; tone: "muted" | "warn" | "good" | "bad" } {
  if (!l) return { text: "Not listening", tone: "muted" }
  if (l.recentPeak >= CLIP) return { text: "Too loud: the signal is clipping", tone: "bad" }
  if (l.recent < SILENT) return { text: "No sound", tone: "warn" }
  if (l.recent < QUIET) return { text: "Very quiet", tone: "warn" }
  return { text: "Good level", tone: "good" }
}

const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -100)

/** Measures one stream: calls onLevel ~20×/s; returns a stop function. */
function meter(stream: MediaStream, onLevel: (l: Level) => void) {
  const ctx = new AudioContext()
  const src = ctx.createMediaStreamSource(stream)
  const an = ctx.createAnalyser()
  an.fftSize = 2048
  src.connect(an)
  const buf = new Float32Array(an.fftSize)
  let raf = 0
  let last = 0
  const hist: [number, number][] = [] // last 3 s of [rms, peak]
  const tick = (t: number) => {
    raf = requestAnimationFrame(tick)
    if (t - last < 50) return
    last = t
    an.getFloatTimeDomainData(buf)
    let sum = 0
    let peak = 0
    for (const s of buf) {
      sum += s * s
      const a = Math.abs(s)
      if (a > peak) peak = a
    }
    const rms = db(Math.sqrt(sum / buf.length))
    const pk = db(peak)
    hist.push([rms, pk])
    if (hist.length > 60) hist.shift()
    onLevel({ rms, peak: pk, recent: Math.max(...hist.map((h) => h[0])), recentPeak: Math.max(...hist.map((h) => h[1])) })
  }
  raf = requestAnimationFrame(tick)
  return () => {
    cancelAnimationFrame(raf)
    src.disconnect()
    ctx.close()
  }
}

type Problem = "denied" | "busy" | "none" | "gone" | "other"

function problemOf(e: unknown): Problem {
  const n = (e as { name?: string })?.name
  if (n === "NotAllowedError" || n === "SecurityError") return "denied"
  if (n === "NotReadableError" || n === "AbortError") return "busy"
  if (n === "NotFoundError" || n === "OverconstrainedError") return "gone"
  return "other"
}

// inputs that are almost never the preacher's microphone
const isLoopback = (label: string) => /stereo mix|what u hear|wave out|loopback|cable output|voicemeeter out/i.test(label)
const isWebcam = (label: string) => /webcam|camera|c920|c922|brio|facecam/i.test(label)
const isDefaultAlias = (d: MediaDeviceInfo) => d.deviceId === "default" || d.deviceId === "communications"

export function AudioInputPanel() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [allowed, setAllowed] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [problemText, setProblemText] = useState("")
  const saved = useSavedAudioInput()
  const [listening, setListening] = useState(false)
  const [level, setLevel] = useState<Level | null>(null)
  const [hold, setHold] = useState(-100) // peak hold for the meter
  const [scan, setScan] = useState<{ at: number; results: Record<string, number> } | null>(null)
  const [scanning, setScanning] = useState<string | null>(null)
  const [rec, setRec] = useState<"idle" | "recording" | "playing">("idle")
  const [recUrl, setRecUrl] = useState<string | null>(null)
  const stopRef = useRef<(() => void) | null>(null)
  const heardRef = useRef(0)

  const refresh = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setProblem("other")
      setProblemText("This window can't reach audio devices.")
      return
    }
    const all = await navigator.mediaDevices.enumerateDevices()
    const inputs = all.filter((d) => d.kind === "audioinput")
    setDevices(inputs)
    setAllowed(inputs.some((d) => d.label))
    if (allowed && !inputs.some((d) => !isDefaultAlias(d))) setProblem("none")
  }, [allowed])

  // device list (no microphone access needed) + live updates when a USB interface is plugged in or out
  useEffect(() => {
    refresh()
    const on = () => refresh()
    navigator.mediaDevices?.addEventListener?.("devicechange", on)
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", on)
  }, [refresh])

  const stop = useCallback(() => {
    stopRef.current?.()
    stopRef.current = null
    setListening(false)
    setLevel(null)
    setHold(-100)
  }, [])
  useEffect(() => stop, [stop])

  const real = devices.filter((d) => !isDefaultAlias(d))
  const current = saved && (real.find((d) => d.deviceId === saved.deviceId) || real.find((d) => d.label === saved.label))
  const missing = !!saved && allowed && !current

  // the saved device came back under a new id (Windows does this after a driver update or a different USB port)
  useEffect(() => {
    if (saved && current && current.deviceId !== saved.deviceId) save({ ...saved, deviceId: current.deviceId })
  }, [saved, current])

  /** asks Windows for microphone access once; afterwards devices have names */
  const allow = async () => {
    setProblem(null)
    try {
      const s = await openInput()
      s.getTracks().forEach((t) => t.stop())
      setAllowed(true)
      await refresh()
      return true
    } catch (e) {
      setProblem(problemOf(e))
      setProblemText(String((e as Error)?.message || e))
      return false
    }
  }

  const listen = async (deviceId: string) => {
    stop()
    setProblem(null)
    try {
      const s = await openInput(deviceId)
      const off = meter(s, (l) => {
        setLevel(l)
        setHold((h) => Math.max(l.peak, h - 1.5))
        if (l.recent >= QUIET && l.recentPeak < CLIP && Date.now() - heardRef.current > 5000) {
          heardRef.current = Date.now()
          const cur = getSavedAudioInput()
          if (cur?.deviceId === deviceId) save({ ...cur, heardAt: Date.now() })
        }
      })
      stopRef.current = () => {
        off()
        s.getTracks().forEach((t) => t.stop())
      }
      setListening(true)
      // a device that is unplugged while listening ends its track
      s.getAudioTracks()[0]?.addEventListener("ended", () => {
        stop()
        setProblem("gone")
      })
    } catch (e) {
      setProblem(problemOf(e))
      setProblemText(String((e as Error)?.message || e))
    }
  }

  const choose = (d: MediaDeviceInfo) => {
    save({ deviceId: d.deviceId, label: d.label })
    listen(d.deviceId)
  }

  /** opens every input for 2 seconds and keeps the loudest; the one with the sermon wins */
  const findInput = async () => {
    stop()
    if (!allowed && !(await allow())) return
    const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput" && !isDefaultAlias(d))
    const results: Record<string, number> = {}
    for (const d of list) {
      setScanning(d.deviceId)
      try {
        const s = await openInput(d.deviceId)
        let best = -100
        const off = meter(s, (l) => (best = Math.max(best, l.rms)))
        await new Promise((r) => setTimeout(r, 2000))
        off()
        s.getTracks().forEach((t) => t.stop())
        results[d.deviceId] = best
      } catch {
        results[d.deviceId] = -101 // couldn't open (in use by another app)
      }
      setScan({ at: Date.now(), results: { ...results } })
    }
    setScanning(null)
    const pick = list
      .filter((d) => !isLoopback(d.label) && results[d.deviceId] > SILENT)
      .sort((a, b) => results[b.deviceId] - results[a.deviceId])[0]
    if (pick) choose(pick)
  }

  /** 5-second recording, played straight back: hear exactly what the AI will hear */
  const testRecording = async () => {
    if (!current) return
    stop()
    setRecUrl(null)
    try {
      const s = await openInput(current.deviceId)
      const r = new MediaRecorder(s)
      const parts: Blob[] = []
      r.ondataavailable = (e) => parts.push(e.data)
      const off = meter(s, (l) => {
        setLevel(l)
        setHold((h) => Math.max(l.peak, h - 1.5))
      })
      setRec("recording")
      r.start()
      await new Promise((res) => setTimeout(res, 5000))
      await new Promise<void>((res) => {
        r.onstop = () => res()
        r.stop()
      })
      off()
      s.getTracks().forEach((t) => t.stop())
      setLevel(null)
      const url = URL.createObjectURL(new Blob(parts, { type: r.mimeType }))
      setRecUrl(url)
      setRec("playing")
      const a = new Audio(url)
      a.onended = () => setRec("idle")
      await a.play().catch(() => setRec("idle"))
    } catch (e) {
      setRec("idle")
      setProblem(problemOf(e))
      setProblemText(String((e as Error)?.message || e))
    }
  }

  const v = verdict(level)
  const pct = (d: number) => Math.max(0, Math.min(100, ((d + 60) / 60) * 100))
  const tips = troubleshoot({ problem, problemText, level, current, missing, saved, scan, devices: real })

  return (
    <div className="space-y-3 py-3">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <MicIcon className="size-3.5" /> Audio input
      </div>
      <p className="text-[11px] text-muted-foreground">
        Pick the input the preacher's voice comes in on: usually the sound board's feed (a USB audio interface or the
        line-in), not a webcam or laptop microphone. Nothing listens until you press a button.
      </p>

      {!allowed ? (
        <button type="button" onClick={allow} className={BTN}>
          <MicIcon className="size-3.5" /> Detect audio inputs
        </button>
      ) : (
        <div className="space-y-1">
          {real.map((d) => {
            const on = current?.deviceId === d.deviceId
            const s = scan?.results[d.deviceId]
            return (
              <button
                key={d.deviceId}
                type="button"
                onClick={() => choose(d)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-[11px] transition-colors",
                  on ? "border-primary/60 bg-primary/5" : "border-border/40 hover:bg-muted"
                )}
              >
                <span className={cn("grid size-3.5 place-items-center rounded-full border", on ? "border-primary bg-primary text-primary-foreground" : "border-border")}>
                  {on && <CheckIcon className="size-2.5" />}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {d.label || "Unnamed input"}
                  {isLoopback(d.label) && <span className="text-muted-foreground"> · plays back the computer's own sound</span>}
                  {isWebcam(d.label) && <span className="text-muted-foreground"> · webcam microphone</span>}
                </span>
                {scanning === d.deviceId ? (
                  <span className="text-muted-foreground">checking…</span>
                ) : s !== undefined ? (
                  <span className={cn(s === -101 ? "text-destructive" : s > QUIET ? "text-emerald-500" : s > SILENT ? "text-amber-500" : "text-muted-foreground")}>
                    {s === -101 ? "in use" : s > SILENT ? `sound (${Math.round(s)} dB)` : "silent"}
                  </span>
                ) : null}
              </button>
            )
          })}
          {!real.length && <div className="text-[11px] text-muted-foreground">No audio inputs found.</div>}
        </div>
      )}

      {current && (
        <div className="space-y-1.5 rounded-md border border-border/40 px-2.5 py-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="truncate font-medium">{current.label}</span>
            <span
              className={cn(
                v.tone === "good" && "text-emerald-500",
                v.tone === "warn" && "text-amber-500",
                v.tone === "bad" && "text-destructive",
                v.tone === "muted" && "text-muted-foreground"
              )}
            >
              {v.text}
              {level && ` · ${Math.round(level.recent)} dB`}
            </span>
          </div>
          <div className="relative h-2 overflow-hidden rounded bg-muted" aria-label="Input level">
            <div
              className={cn("h-full transition-[width] duration-75", level && level.recentPeak >= CLIP ? "bg-destructive" : level && level.recent >= QUIET ? "bg-emerald-500" : "bg-amber-500")}
              style={{ width: `${level ? pct(level.rms) : 0}%` }}
            />
            {listening && <div className="absolute top-0 h-full w-px bg-foreground/60" style={{ left: `${pct(hold)}%` }} />}
            {/* the "good" zone */}
            <div className="pointer-events-none absolute top-0 h-full border-x border-emerald-500/40" style={{ left: `${pct(QUIET)}%`, right: `${100 - pct(-6)}%` }} />
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {listening ? (
              <button type="button" onClick={stop} className={BTN}>
                <SquareIcon className="size-3" /> Stop listening
              </button>
            ) : (
              <button type="button" onClick={() => listen(current.deviceId)} className={BTN} disabled={rec !== "idle"}>
                <MicIcon className="size-3.5" /> Listen
              </button>
            )}
            <button type="button" onClick={testRecording} className={BTN} disabled={rec !== "idle"}>
              <PlayIcon className="size-3.5" />
              {rec === "recording" ? "Recording 5 s… speak now" : rec === "playing" ? "Playing back…" : "Test: record 5 s and play back"}
            </button>
            {recUrl && rec === "idle" && (
              <button type="button" onClick={() => new Audio(recUrl).play()} className="text-[11px] text-muted-foreground hover:text-foreground">
                Play again
              </button>
            )}
          </div>
        </div>
      )}

      {allowed && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={findInput} disabled={!!scanning} className={BTN}>
            <SearchIcon className="size-3.5" />
            {scanning ? "Checking each input…" : "Find the right input"}
          </button>
          <button type="button" onClick={refresh} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
            <RefreshCwIcon className="size-3" /> Refresh list
          </button>
          <span className="text-[11px] text-muted-foreground">
            {scanning ? "Keep someone talking into the pulpit mic." : "Have someone talk into the pulpit mic, then press it: each input is checked for 2 seconds."}
          </span>
        </div>
      )}

      {tips.length > 0 && (
        <div className="space-y-1 rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
            <AlertTriangleIcon className="size-3.5" /> {tips[0]}
          </div>
          <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground">
            {tips.slice(1).map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

const BTN =
  "flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-3 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"

/** What to try, first line = the headline. Empty when everything looks right. */
function troubleshoot(x: {
  problem: Problem | null
  problemText: string
  level: Level | null
  current: MediaDeviceInfo | null | undefined | false
  missing: boolean
  saved: SavedAudioInput | null
  scan: { results: Record<string, number> } | null
  devices: MediaDeviceInfo[]
}): string[] {
  if (x.problem === "denied")
    return [
      "Windows blocked microphone access.",
      "Open Windows Settings › Privacy & security › Microphone.",
      "Turn on “Microphone access” and “Let desktop apps access your microphone”.",
      "Come back and press Detect audio inputs again.",
    ]
  if (x.problem === "busy")
    return [
      "That input is busy or failed to open.",
      "Another program may hold it exclusively (OBS, a DAW, a streaming app). In Windows Sound settings › the device › Advanced, untick “Allow applications to take exclusive control”.",
      "Unplug and replug the USB interface, then press Refresh list.",
    ]
  if (x.problem === "gone" || x.missing)
    return [
      x.saved ? `“${x.saved.label}” isn't connected.` : "That input disappeared.",
      "Check the USB cable or audio interface power, then press Refresh list.",
      "If it was moved to another USB port, Windows may list it under a new name: pick it again.",
    ]
  if (x.problem === "none")
    return [
      "No audio inputs found.",
      "Plug in the audio interface or the cable from the sound board.",
      "In Windows Sound settings › Input, check the device isn't disabled.",
    ]
  if (x.problem === "other") return ["Couldn't open audio.", x.problemText]
  if (x.scan && Object.values(x.scan.results).every((v) => v <= SILENT))
    return [
      "Every input was silent.",
      "Make sure someone was talking into the mic while it checked.",
      "On the sound board, check the send (aux / matrix / record out) to the computer is up and not muted.",
      "In Windows Sound settings › Input › the device, check the input volume isn't at 0 and it isn't muted.",
    ]
  if (x.current && x.level) {
    if (x.level.recentPeak >= CLIP)
      return [
        "The signal is clipping (too loud); words will be distorted.",
        "Turn down the send on the sound board, or the gain knob on the audio interface.",
        "Or lower the input volume in Windows Sound settings › Input.",
      ]
    if (x.level.recent < SILENT)
      return [
        "No sound on this input right now.",
        "If someone is talking, this is probably the wrong input: press Find the right input.",
        "Check the sound board send to the computer is up, and the input isn't muted in Windows Sound settings.",
      ]
    if (x.current.label && isLoopback(x.current.label))
      return ["This input records the computer's own sound, not the microphone.", "Pick the audio interface or line-in instead."]
  }
  return []
}
