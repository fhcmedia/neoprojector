import { describe, expect, it, vi } from "vitest"

const store = new Map<string, string>([["neoprojector.verseai.language", "both"]])
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) })

const { Listener } = await import("./listener")

const isa531 = (tr: string) => ({
  book: "Isaiah", chapter: 53, verse: 1, score: tr === "RST" ? 0.6 : 0.39,
  text: tr === "RST" ? "Кто поверил слышанному от нас" : "Who hath believed our report?",
  rstChapter: 53, rstVerse: 1, kjvChapter: 53, kjvVerse: 1,
})

describe("a chapter named, then read from without the verse number", () => {
  it("Isaiah chapter 53 … Кто поверил? … Who has believed our message?", async () => {
    const calls: string[] = []
    const l = new Listener({
      start: async () => ({ model: "x" }),
      stop: async () => {},
      transcribe: async () => "",
      findQuote: async () => [],
      findInChapter: async (text, tr, book, chapter, chapterIn) => {
        calls.push(`${tr} ${book} ${chapter} ${chapterIn}: ${text}`)
        return /поверил|believed/i.test(text) ? [isa531(tr)] : []
      },
    })
    const add = (t: string) => (l as unknown as { addLine: (t: string) => void }).addLine(t)
    const settle = () => new Promise((r) => setTimeout(r, 0))
    add("Isaiah chapter 53.")
    await settle()
    add("Кто поверил?")
    await settle()
    expect(calls).toContain("RST Isaiah 53 KJV: Кто поверил?")
    expect(l.state.guess?.matches[0]).toMatchObject({ key: "Isaiah 53:1" })
    expect(l.state.refs.some((r) => r.key === "Isaiah 53:1")).toBe(true)
    add("Who has believed our message?")
    await settle()
    const m = l.state.guess!.matches[0]
    expect(m).toMatchObject({ key: "Isaiah 53:1", both: true })
    expect(m.confidence).toBeGreaterThanOrEqual(95)
  })
})

describe("a verse read in short pieces", () => {
  it("searches the last few phrases together", async () => {
    const texts: string[] = []
    const l = new Listener({
      start: async () => ({ model: "x" }),
      stop: async () => {},
      transcribe: async () => "",
      findQuote: async (text) => {
        texts.push(text)
        return []
      },
    })
    const add = (t: string) => (l as unknown as { addLine: (t: string) => void }).addLine(t)
    for (const t of ["Ибо он взошёл пред ним.", "Пред Богом как отпрыск.", "И как росток.", "Из сухой земли."]) add(t)
    await new Promise((r) => setTimeout(r, 0))
    expect(texts.at(-1)).toBe("Ибо он взошёл пред ним. Пред Богом как отпрыск. И как росток. Из сухой земли.")
  })
})

describe("speech language set to English", () => {
  it("still looks up the Russian verse read", async () => {
    store.set("neoprojector.verseai.language", "en")
    const asked: string[] = []
    const l = new Listener({
      start: async () => ({ model: "x" }),
      stop: async () => {},
      transcribe: async () => "",
      findQuote: async (_text, tr) => {
        asked.push(tr)
        return []
      },
    })
    ;(l as unknown as { addLine: (t: string) => void }).addLine("Ибо мы не имеем здесь постоянного града")
    await new Promise((r) => setTimeout(r, 0))
    expect(asked).toContain("RST")
    store.set("neoprojector.verseai.language", "both")
  })
})
