import { beforeEach, describe, expect, it, vi } from "vitest"
import { applyCorrections, decide, getCorrections, learnFromSong, lyricNames, mishearings, sureCorrections, vote } from "./song-learn"

const store = new Map<string, string>()
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) })
beforeEach(() => store.clear())

describe("learning from songs", () => {
  const lyrics = "Аллилуйя, слава Иисусу\nОн воскрес и живёт во мне"

  it("finds words misheard while the slide is sung", () => {
    expect(mishearings("Аллилуя слава Иисусу", lyrics)).toEqual([{ from: "аллилуя", to: "аллилуйя" }])
  })

  it("learns nothing when the line isn't this slide", () => {
    expect(mishearings("Откройте Евангелие от Иоанна", lyrics)).toEqual([])
  })

  it("uses a correction only after it's been heard a few times", () => {
    learnFromSong("Аллилуя слава Иисусу", lyrics)
    learnFromSong("Аллилуя слава Иисусу", lyrics)
    expect(sureCorrections()).toEqual([])
    learnFromSong("Аллилуя слава Иисусу", lyrics)
    expect(getCorrections()["аллилуя"]).toEqual({ to: "аллилуйя", n: 3 })
    expect(applyCorrections("Аллилуя! Бог верен.")).toBe("Аллилуйя! Бог верен.")
  })

  it("takes names from the middle of lyric lines", () => {
    expect(lyricNames("Слава Тебе, Иисус Христос\nВеликий Бог")).toEqual(["Тебе", "Иисус", "Христос", "Бог"])
  })
})

describe("auto language", () => {
  it("waits for enough speech, then locks the language", () => {
    let v = vote({}, "es", 0.9, 10)
    expect(decide(v)).toBeUndefined()
    v = vote(v, "es", 0.95, 15)
    expect(decide(v)).toBe("es")
  })

  it("ignores stretches whisper wasn't sure of", () => {
    expect(vote({}, "fr", 0.3, 30)).toEqual({})
  })

  it("locks RU + EN for a translated sermon", () => {
    let v = vote({}, "ru", 0.9, 14)
    v = vote(v, "en", 0.9, 10)
    expect(decide(v)).toBe("both")
  })
})
