import { describe, expect, it } from "vitest"
import { digitsFromWords, refText, spotRefs } from "./spot-refs"

const one = (s: string) => spotRefs(s).map(refText)

describe("digitsFromWords", () => {
  it("joins spoken numbers", () => {
    expect(digitsFromWords("двадцать восьмой стих")).toBe("28 стих")
    expect(digitsFromWords("третья глава, шестнадцатый стих")).toBe("3 глава, 16 стих")
    expect(digitsFromWords("psalm one hundred and nineteen")).toBe("psalm 119")
    expect(digitsFromWords("сто девятнадцатый псалом")).toBe("119 псалом")
  })
})

describe("spotRefs", () => {
  it("finds Russian references as whisper writes them", () => {
    expect(one("Откроем Евангелие от Иоанна 3 глава 16 стих, ибо так возлюбил Бог мир.")).toEqual(["John 3:16"])
    expect(one("Послание к Римлянам, восьмая глава, двадцать восьмой стих")).toEqual(["Romans 8:28"])
    expect(one("1 Коринфянам 13:4-7")).toEqual(["I Corinthians 13:4-7"])
    expect(one("второе послание к Тимофею 3 глава 16 стих")).toEqual(["II Timothy 3:16"])
    expect(one("Третья книга Царств 19 глава")).toEqual(["I Kings 19"])
    expect(one("Плач Иеремии 3:22")).toEqual(["Lamentations 3:22"])
    expect(one("в первом послании Иоанна 1 глава 9 стих")).toEqual(["I John 1:9"])
    expect(one("Исаия 53, 5")).toEqual(["Isaiah 53:5"])
    expect(one("читаем Псалом 22")).toEqual(["Psalms 22"])
  })
  it("finds English references", () => {
    expect(one("turn with me to John chapter 3 verse 16")).toEqual(["John 3:16"])
    expect(one("Romans 8:28 says")).toEqual(["Romans 8:28"])
    expect(one("first Corinthians thirteen verses four through seven")).toEqual(["I Corinthians 13:4-7"])
    expect(one("Psalm twenty three")).toEqual(["Psalms 23"])
  })
  it("ignores numbers that aren't references", () => {
    expect(one("Иоанн пришёл в 5 часов")).toEqual([])
    expect(one("числа 5 мы встретимся")).toEqual([])
    expect(one("Mark my words, 3 people came")).toEqual([])
  })
})

describe("heard at church", () => {
  it("takes a book said with an s", () => {
    expect(spotRefs("It's coming in Matthews chapter 7, verse 12.").map(refText)).toEqual(["Matthew 7:12"])
    expect(spotRefs("Matthew's 7 verse 12").map(refText)).toEqual(["Matthew 7:12"])
  })
  it("reads two verses joined by and / и as a range", () => {
    expect(spotRefs("Psalm 111, 1 and 2.").map(refText)).toEqual(["Psalms 111:1-2"])
    expect(spotRefs("Псалом 111 стих 1 и 2").map(refText)).toEqual(["Psalms 111:1-2"])
  })
})
