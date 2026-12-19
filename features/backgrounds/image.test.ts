import { describe, expect, it } from "vitest"
import { isImagePath, nameFromTitle, parseImageConfig } from "./image"

describe("image backgrounds", () => {
  it("reads a saved config and keeps values in range", () => {
    expect(parseImageConfig('{"mediaId":7,"fit":"fill","dim":2,"blur":-3}')).toEqual({ mediaId: 7, fit: "fill", dim: 0.9, blur: 0 })
    // no fit saved: the whole picture, nothing cut off
    expect(parseImageConfig('{"mediaId":7}')?.fit).toBe("contain")
  })
  it("renders nothing (black) for a config without a picture", () => {
    expect(parseImageConfig("{}")).toBeNull()
    expect(parseImageConfig("not json")).toBeNull()
  })
  it("takes only pictures and names them after the file", () => {
    expect(["a.JPG", "b.png", "c.mp4", "d.pdf"].filter(isImagePath)).toEqual(["a.JPG", "b.png"])
    expect(nameFromTitle("C:\\Pics\\Easter sunrise.jpg")).toBe("Easter sunrise")
  })
})
