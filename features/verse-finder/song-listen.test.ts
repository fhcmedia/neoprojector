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

describe("Russian / English service", () => {
  type Opts = { language: string; prompt: string; draft?: boolean }
  const hears = (said: { text: string; language: string; prob: number }[]) => {
    let i = 0
    const transcribeDetect = vi.fn(async (_pcm: string, _o: Opts) => said[i++])
    const transcribe = vi.fn(async (_pcm: string, o: Opts) => (o.language === "en" ? "Turn to John chapter three" : "Откройте Иоанна"))
    return { transcribe, transcribeDetect, l: new Listener({ start: async () => ({ model: "x" }), stop: async () => {}, transcribe, transcribeDetect }) }
  }

  it("keeps the interpreter's English in English, even set to Russian", async () => {
    store.clear()
    setLanguage("ru")
    const { l, transcribeDetect } = hears([
      { text: "Откройте Евангелие от Иоанна", language: "ru", prob: 0.98 },
      { text: "Open the Gospel of John", language: "en", prob: 0.97 },
    ])
    await phrase(l, 4)
    await phrase(l, 4)
    expect(transcribeDetect.mock.calls.every((c) => c[1].language === "auto")).toBe(true)
    expect(l.state.lines.map((x) => [x.lang, x.text])).toEqual([
      ["ru", "Откройте Евангелие от Иоанна"],
      ["en", "Open the Gospel of John"],
    ])
  })

  it("says a close-language guess again in the nearer of the two", async () => {
    store.clear()
    setLanguage("both")
    const { l, transcribe } = hears([
      { text: "Відкрийте Івана", language: "uk", prob: 0.6 },
      { text: "Draai naar Johannes", language: "nl", prob: 0.5 },
    ])
    await phrase(l, 4)
    await phrase(l, 4)
    expect(transcribe.mock.calls.map((c) => c[1].language)).toEqual(["ru", "en"])
    expect(l.state.lines.map((x) => x.lang)).toEqual(["ru", "en"])
  })

  it("Auto locked on Russian turns to RU + EN when English keeps coming", async () => {
    store.clear()
    setLanguage("auto")
    const ru = { text: "Слава Богу братья и сестры", language: "ru", prob: 0.99 }
    const en = { text: "Praise God brothers and sisters", language: "en", prob: 0.95 }
    const { l } = hears([ru, ru, ru, ru, en, en, en])
    for (let i = 0; i < 4; i++) await phrase(l, 6)
    expect(activeLanguage()).toBe("ru")
    for (let i = 0; i < 3; i++) await phrase(l, 4)
    expect(activeLanguage()).toBe("both")
    expect(l.state.lines.at(-1)?.text).toBe("Praise God brothers and sisters")
  })
})
