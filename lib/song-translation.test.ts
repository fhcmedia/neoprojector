import { afterEach, describe, expect, it, vi } from "vitest"
import {
  decodeEntities,
  detectLanguage,
  joinTranslation,
  splitTranslation,
  translateLyrics,
} from "./song-translation"
import { buildSongSlides } from "@/features/live/slides"
import type { SongFull } from "@/bindings/neoprojector/services/songs"

// slides.ts imports the Wails bindings, whose runtime needs a window.
vi.mock("@wailsio/runtime", () => ({
  Call: { ByID: vi.fn() },
  CancellablePromise: class {},
  Create: new Proxy({}, { get: () => () => (x: unknown) => x }),
}))

function song(text: string): SongFull {
  return {
    song: { id: 1, title: "Test" },
    sections: [
      {
        section: { id: 1, song_id: 1, type: "verse", position: 0 },
        lines: text.split("\n").map((t, i) => ({ id: i, section_id: 1, position: i, text: t })),
      },
    ],
  } as unknown as SongFull
}

describe("song translation format", () => {
  it("detects the language", () => {
    expect(detectLanguage("Слава Богу")).toBe("ru")
    expect(detectLanguage("Glory to God")).toBe("en")
    expect(detectLanguage("123")).toBeNull()
  })

  it("joins with a bare minus line and splits back", () => {
    const joined = joinTranslation("Слава Богу\nАминь\n", "Glory to God\nAmen")
    expect(joined).toBe("Слава Богу\nАминь\n-\nGlory to God\nAmen")
    expect(splitTranslation(joined)).toEqual({
      original: "Слава Богу\nАминь",
      translation: "Glory to God\nAmen",
    })
    expect(splitTranslation("Just one language").translation).toBeNull()
  })

  it("pairs chunk N of each language on the same slide", () => {
    const slides = buildSongSlides(song("А1\nА2\n\nБ1\n-\nA1\nA2\n\nB1"))
    expect(slides).toHaveLength(2)
    expect(slides[0].fill.primary).toBe("А1\nА2")
    expect(slides[0].fill.tertiary).toBe("A1\nA2")
    expect(slides[1].fill.primary).toBe("Б1")
    expect(slides[1].fill.tertiary).toBe("B1")
    // next-slide preview still uses the top language only
    expect(slides[0].fill.secondary).toBe("Б1")
  })

  it("can force a language on top", () => {
    const slides = buildSongSlides(song("Glory\n-\nСлава"), { topLanguage: "ru" })
    expect(slides[0].fill.primary).toBe("Слава")
    expect(slides[0].fill.tertiary).toBe("Glory")
  })

  it("leaves untranslated songs unchanged", () => {
    const slides = buildSongSlides(song("Line one\nLine two"))
    expect(slides).toHaveLength(1)
    expect(slides[0].fill.tertiary).toBeUndefined()
  })
})

describe("translateLyrics", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("keeps blank lines in place and falls back on a missing model", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(["Glory", "Amen"]) }] } }],
          }),
          { status: 200 }
        )
      )
    vi.stubGlobal("fetch", fetchMock)
    const out = await translateLyrics("Слава\n\nАминь", "en", {
      apiKey: "k",
      model: "gemini-flash-latest",
      topLanguage: "as-written",
    })
    expect(out).toBe("Glory\n\nAmen")
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1][0])).toContain("gemini-3.6-flash")
  })

  it("asks for a key when none is set", async () => {
    await expect(
      translateLyrics("Слава", "en", { apiKey: "", model: "", topLanguage: "as-written" })
    ).rejects.toThrow(/API key/)
  })
})

describe("decodeEntities", () => {
  it("turns HTML entities from the translator back into characters", () => {
    expect(decodeEntities("He said &quot;Come&quot;")).toBe('He said "Come"')
    expect(decodeEntities("Lord&#39;s &amp; King&#x27;s")).toBe("Lord's & King's")
    expect(decodeEntities("&amp;quot;Holy&amp;quot;")).toBe('"Holy"')
    expect(decodeEntities("Grace & peace; &unknown;")).toBe("Grace & peace; &unknown;")
  })
})
