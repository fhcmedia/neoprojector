import { describe, expect, it, vi } from "vitest"
import { Listener } from "./listener"

const store = new Map<string, string>()
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) })

function make() {
  const start = vi.fn(async (id: string) => ({ model: id, modelId: id, mode: "server", gpu: false }))
  const l = new Listener({ start, stop: async () => {}, transcribe: async () => "" })
  const p = l as unknown as { auto: boolean; ladder: string[]; rung: number; gen: number; climbAfter: number; tune: (ms: number, gen: number) => Promise<void> }
  p.auto = true
  p.ladder = ["whisper-turbo", "whisper-small", "whisper-base"]
  p.rung = 0
  return { l, p, start }
}

describe("auto speed", () => {
  it("drops to a faster model after two slow phrases", async () => {
    const { p, start } = make()
    await p.tune(4000, p.gen)
    expect(start).not.toHaveBeenCalled()
    await p.tune(4000, p.gen)
    expect(start).toHaveBeenCalledWith("whisper-small")
    expect(p.rung).toBe(1)
  })
  it("one slow phrase among fast ones does not switch", async () => {
    const { p, start } = make()
    for (const ms of [4000, 500, 4000, 500]) await p.tune(ms, p.gen)
    expect(start).not.toHaveBeenCalled()
  })
  it("climbs back after a run of fast phrases, but not right after dropping", async () => {
    const { p, start } = make()
    await p.tune(4000, p.gen)
    await p.tune(4000, p.gen)
    for (let i = 0; i < 20; i++) await p.tune(400, p.gen)
    expect(start).toHaveBeenCalledTimes(1) // locked for 5 min
    p.climbAfter = 0
    for (let i = 0; i < 15; i++) await p.tune(400, p.gen)
    expect(start).toHaveBeenLastCalledWith("whisper-turbo")
    expect(p.rung).toBe(0)
  })
  it("never goes past the fastest model", async () => {
    const { p, start } = make()
    p.rung = 2
    for (let i = 0; i < 6; i++) await p.tune(9000, p.gen)
    expect(start).not.toHaveBeenCalled()
  })
})

describe("two models", () => {
  it("shows the small model's draft, then the accurate line replaces it", async () => {
    let finish: (t: string) => void = () => {}
    const transcribe = vi.fn((_pcm: string, o: { draft?: boolean }) =>
      o.draft ? Promise.resolve("draft words") : new Promise<string>((ok) => (finish = ok)),
    )
    const l = new Listener({ start: async () => ({ model: "x" }), stop: async () => {}, transcribe })
    const p = l as unknown as { draft: boolean; previews: boolean; finals: Float32Array[]; seg: Float32Array[]; pump: () => Promise<void>; partial: () => Promise<void> }
    p.draft = p.previews = true
    p.finals.push(new Float32Array(16000))
    const pumping = p.pump()
    p.seg = [new Float32Array(16000)] // the next sentence is being spoken
    await p.partial()
    p.seg = []
    expect(l.state.partial).toBe("draft words") // grey text while the accurate model works
    finish("Откроем Евангелие от Иоанна, 3 глава, 16 стих.")
    await pumping
    expect(l.state.lines.at(-1)?.text).toContain("Иоанна")
    expect(l.state.partial).toBe("")
    expect(transcribe.mock.calls.filter((c) => c[1].draft).length).toBe(1)
  })
})

describe("parallel workers", () => {
  it("runs two stretches at once and adds their lines in order", async () => {
    const resolvers: ((t: string) => void)[] = []
    const transcribe = vi.fn(() => new Promise<string>((ok) => resolvers.push(ok)))
    const l = new Listener({ start: async () => ({ model: "x" }), stop: async () => {}, transcribe })
    const p = l as unknown as { workers: number; finals: Float32Array[]; pump: () => Promise<void> }
    p.workers = 2
    p.finals.push(new Float32Array(16000), new Float32Array(16000), new Float32Array(16000))
    await p.pump()
    expect(transcribe).toHaveBeenCalledTimes(2) // two at once, the third waits
    resolvers[1]("Второе предложение.") // the second finishes first
    await new Promise((r) => setTimeout(r, 0))
    expect(l.state.lines.length).toBe(0) // held until the first is done
    resolvers[0]("Первое предложение.")
    await new Promise((r) => setTimeout(r, 0))
    expect(l.state.lines.map((x) => x.text)).toEqual(["Первое предложение.", "Второе предложение."])
    expect(transcribe).toHaveBeenCalledTimes(3) // the third started
    resolvers[2]("Третье.")
    await new Promise((r) => setTimeout(r, 0))
    expect(l.state.lines.length).toBe(3)
    expect(l.state.busy).toBe(false)
  })
})

describe("smart learning", () => {
  it("picks names and long words, not sentence starts or filler", async () => {
    const { learnableWords } = await import("./listener")
    expect(learnableWords("Сегодня пастор Василий прочитает послание Ефесянам, братья.")).toEqual(["Василий", "прочитает", "послание", "Ефесянам"])
    expect(learnableWords("Это очень хорошо.")).toEqual([])
  })
  it("gives learned words and words to know to the model as hints", async () => {
    const m = await import("./listener")
    m.setWordsToKnow("Церковь Благодать, Сакраменто")
    m.forgetLearned()
    for (let i = 0; i < 3; i++) localStorage.setItem("x", "") // noop
    const l = new Listener({ start: async () => ({ model: "x" }), stop: async () => {}, transcribe: async () => "" })
    const p = l as unknown as { addLine: (t: string) => void; prompt: () => string }
    p.addLine("Пастор Василий говорит о вере.")
    p.addLine("Брат Василий молится.")
    const prompt = p.prompt()
    expect(prompt).toContain("Церковь Благодать")
    expect(prompt).toContain("Василий")
  })
})

describe("junk lines", () => {
  it("drops lines without letters, keeps real ones", async () => {
    const { isJunk } = await import("./listener")
    for (const t of ["?", "3.", "3. ?", " … ", "1, 2, 3"]) expect(isJunk(t)).toBe(true)
    for (const t of ["Иоанна 3:16", "Кто не ходит во свете?", "Amen."]) expect(isJunk(t)).toBe(false)
  })
})

describe("verse said a moment after the chapter", () => {
  it("reads lone verses in English and Russian", async () => {
    const { loneVerse } = await import("./listener")
    expect(loneVerse("verse 20,")).toEqual({ start: 20, end: 20 })
    expect(loneVerse("verses 25 through 27.")).toEqual({ start: 25, end: 27 })
    expect(loneVerse("двадцатый стих")).toEqual({ start: 20, end: 20 })
    expect(loneVerse("стихи с 25 по 27")).toBeNull() // "с" between: not claimed
    expect(loneVerse("we read today")).toBeNull()
  })
  it("Galatians chapter 2 ... verse 20 becomes Galatians 2:20", () => {
    const l = new Listener({ start: async () => ({ model: "x" }), stop: async () => {}, transcribe: async () => "" })
    const p = l as unknown as { addLine: (t: string) => void; state: { refs: { key: string; confidence: number }[] } }
    p.addLine("Open with me to Galatians chapter 2,")
    expect(p.state.refs.map((r) => r.key)).toEqual(["Galatians 2"])
    p.addLine("this is something we all know.")
    p.addLine("verse 20,")
    expect(p.state.refs.map((r) => r.key)).toEqual(["Galatians 2:20"])
    expect(p.state.refs[0].confidence).toBeGreaterThanOrEqual(80)
  })
})

describe("two-language sermons", () => {
  it("picks the Bible by the words and drops wrong-language lines", async () => {
    const m = await import("./listener")
    m.setLanguage("both")
    expect(m.translationFor("Иоанна 3:16")).toBe("RST")
    expect(m.translationFor("John 3:16")).toBe("KJV")
    expect(m.isJunk("Ти, де, о нім'ї собі чені, а збором!")).toBe(true)
    expect(m.isJunk("Je sais ce bérim ça.")).toBe(true)
    expect(m.isJunk("I have been crucified with Christ.")).toBe(false)
    m.setLanguage("ru")
  })
})
