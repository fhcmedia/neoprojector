import { describe, expect, it, vi } from "vitest"
import { Listener, activeLanguage, setLanguage } from "./listener"
import { getCorrections } from "./song-learn"

const store = new Map<string, string>()
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) })

type P = { run: (n: number, audio: Float32Array, gen: number) => Promise<void>; gen: number; issued: number; active: number }

/** recognise one stretch of `sec` seconds, as the pump would */
async function phrase(l: Listener, sec: number) {
  const p = l as unknown as P
  const n = ++p.issued
  p.active++
  await p.run(n, new Float32Array(16000 * sec), p.gen)
}

describe("Auto language", () => {
  it("locks the language after enough clear speech, then tells whisper", async () => {
    store.clear()
    setLanguage("auto")
    type Opts = { language: string; prompt: string; draft?: boolean }
    const transcribe = vi.fn(async (_pcm: string, _o: Opts) => "Abrid vuestras Biblias en Juan capítulo tres")
    const transcribeDetect = vi.fn(async (_pcm: string, _o: Opts) => ({ text: "Abrid vuestras Biblias en Juan capítulo tres", language: "es", prob: 0.95 }))
    const l = new Listener({ start: async () => ({ model: "x" }), stop: async () => {}, transcribe, transcribeDetect })
    await phrase(l, 6)
    expect(transcribeDetect.mock.calls[0]?.[1].language).toBe("auto")
    expect(l.state.detected).toBeUndefined()
    for (let i = 0; i < 3; i++) await phrase(l, 6)
    expect(l.state.detected).toBe("es")
    expect(activeLanguage()).toBe("es")
    await phrase(l, 6)
    expect(transcribe.mock.calls.at(-1)?.[1].language).toBe("es")
    // Spanish accents aren't taken for whisper's mistakes once Spanish is locked
    expect(l.state.lines.at(-1)?.text).toContain("capítulo")
  })
})

describe("songs", () => {
  it("learns misheard words while a song is on screen, without verse pop-ups", async () => {
    store.clear()
    setLanguage("ru")
    const findQuote = vi.fn(async () => [])
    const l = new Listener({ start: async () => ({ model: "x" }), stop: async () => {}, transcribe: async () => "Аллилуя слава Иисусу", findQuote })
    l.setSong("Аллилуйя, слава Иисусу\nОн воскрес")
    expect(l.state.song).toBe(true)
    await phrase(l, 3)
    expect(getCorrections()["аллилуя"]).toEqual({ to: "аллилуйя", n: 1 })
    expect(findQuote).not.toHaveBeenCalled()
    l.setSong(null)
    expect(l.state.song).toBe(false)
  })
})
