import { describe, expect, it } from "vitest"
import { fuseGuess, splitLanguages, type QuoteFound } from "./listener"

const ps23ru = { book: "Psalms", chapter: 22, verse: 1, text: "Господь - Пастырь мой", score: 0.2, rstChapter: 22, rstVerse: 1, kjvChapter: 23, kjvVerse: 1 }
const ps23en = { book: "Psalms", chapter: 23, verse: 1, text: "The Lord is my shepherd", score: 0.2, rstChapter: 22, rstVerse: 1, kjvChapter: 23, kjvVerse: 1 }
const other = { book: "John", chapter: 10, verse: 11, text: "I am the good shepherd", score: 0.15, rstChapter: 10, rstVerse: 11, kjvChapter: 10, kjvVerse: 11 }

describe("fuseGuess", () => {
  it("one language: as found", () => {
    const g = fuseGuess([{ tr: "RST", found: [ps23ru], at: 1 }], [], "", 1, "RST")!
    expect(g.matches[0]).toMatchObject({ key: "Psalms 22:1", both: false })
  })
  it("Russian then English of the same verse: near certain, in the screen's numbering", () => {
    const ru: QuoteFound = { tr: "RST", found: [ps23ru], at: 1000 }
    const one = fuseGuess([ru], [], "", 1000, "KJV")!.matches[0].confidence
    const g = fuseGuess([{ tr: "KJV", found: [ps23en, other], at: 5000 }], [ru], "", 5000, "KJV")!
    expect(g.matches[0]).toMatchObject({ key: "Psalms 23:1", both: true })
    expect(g.matches[0].confidence).toBeGreaterThan(one + 15)
    expect(g.matches[1]).toMatchObject({ key: "John 10:11", both: false })
    expect(fuseGuess([{ tr: "KJV", found: [ps23en], at: 5000 }], [ru], "", 5000, "RST")!.matches[0].key).toBe("Psalms 22:1")
  })
  it("an old find in the other language doesn't count, nor bring back its verse", () => {
    const ru: QuoteFound = { tr: "RST", found: [ps23ru], at: 0 }
    const g = fuseGuess([{ tr: "KJV", found: [other], at: 60_000 }], [ru], "", 60_000, "KJV")!
    expect(g.matches.map((m) => m.key)).toEqual(["John 10:11"])
  })
  it("splits Russian and English words", () => {
    expect(splitLanguages("Господь пастырь мой. The Lord is my shepherd 23")).toEqual({ RST: "Господь пастырь мой.", KJV: "The Lord is my shepherd" })
  })
})

import { checkRef } from "./listener"
describe("checkRef", () => {
  const counts = { John: [51, 25, 36] }
  const r = (chapter: number, verseStart?: number, verseEnd?: number) => ({ book: "John", chapter, verseStart, verseEnd, said: "" })
  it("keeps real references", () => {
    expect(checkRef(r(3, 16), counts)).toEqual(r(3, 16))
    expect(checkRef(r(3), counts)).toEqual(r(3))
  })
  it("drops misheard ones", () => {
    expect(checkRef(r(3, 61), counts)).toBeNull()
    expect(checkRef(r(30, 1), counts)).toBeNull()
  })
  it("cuts a range at the chapter's end, and passes everything before counts load", () => {
    expect(checkRef(r(3, 35, 40), counts)?.verseEnd).toBe(36)
    expect(checkRef(r(3, 61), undefined)).toEqual(r(3, 61))
  })
})

describe("the verse being read now", () => {
  it("beats the one the last few seconds point to", () => {
    const old = { book: "Hebrews", chapter: 13, verse: 12, text: "", score: 0.84, rstChapter: 13, rstVerse: 12, kjvChapter: 13, kjvVerse: 12 }
    const cur = { ...old, verse: 14, rstVerse: 14, kjvVerse: 14, score: 0.6 }
    const g = fuseGuess([{ tr: "RST", found: [old], at: 1 }, { tr: "RST", found: [cur], at: 1, now: true }], [], "", 1, "KJV")!
    expect(g.matches[0].key).toBe("Hebrews 13:14")
  })
})
