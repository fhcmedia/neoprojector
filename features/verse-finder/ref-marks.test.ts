import { describe, expect, it } from "vitest"
import { refMarks } from "./spot-refs"

const marked = (t: string) => refMarks(t).map(([a, b]) => t.slice(a, b))

describe("refMarks", () => {
  it("marks references as written, Russian and English", () => {
    expect(marked("Откроем Евангелие от Иоанна третья глава шестнадцатый стих.")).toEqual(["Евангелие от Иоанна третья глава шестнадцатый стих"])
    expect(marked("Galatians chapter 2, verse 20 says this")).toEqual(["Galatians chapter 2, verse 20"])
    expect(marked("read John 3:16 with me")).toEqual(["John 3:16"])
    expect(marked("Первое послание к Коринфянам 13 глава")).toEqual(["Первое послание к Коринфянам 13 глава"])
  })
  it("marks a chapter or verse said on its own", () => {
    expect(marked("и дальше в двадцатом стихе написано")).toEqual(["двадцатом стихе"])
    expect(marked("look at verse 20 again")).toEqual(["verse 20"])
    expect(marked("глава 5 стих 3 и 4")).toEqual(["глава 5 стих 3 и 4"])
  })
  it("leaves ordinary words alone", () => {
    expect(marked("Бог любит нас всех и каждый день с нами")).toEqual([])
    expect(marked("we have two services today")).toEqual([])
    expect(marked("Иоанн сказал им")).toEqual([])
  })
})
