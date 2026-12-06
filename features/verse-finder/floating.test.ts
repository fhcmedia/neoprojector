import { describe, expect, it } from "vitest"
import { clampRect, resizeRect } from "./floating"

const min = { w: 300, h: 200 }
const view = { w: 1920, h: 1080 }

describe("floating panel", () => {
  it("keeps a dragged panel on screen", () => {
    expect(clampRect({ x: -50, y: -10, w: 380, h: 500 }, min, view)).toEqual({ x: 4, y: 4, w: 380, h: 500 })
    expect(clampRect({ x: 1900, y: 1000, w: 380, h: 500 }, min, view)).toEqual({ x: 1536, y: 576, w: 380, h: 500 })
  })
  it("never smaller than the minimum or bigger than the window", () => {
    expect(clampRect({ x: 10, y: 10, w: 50, h: 50 }, min, view)).toMatchObject({ w: 300, h: 200 })
    expect(clampRect({ x: 0, y: 0, w: 5000, h: 5000 }, min, view)).toEqual({ x: 4, y: 4, w: 1912, h: 1072 })
  })
  it("resizing from the left or top keeps the opposite edge still", () => {
    const s = { x: 1000, y: 100, w: 380, h: 600 }
    expect(resizeRect(s, "w", -100, 0, min)).toEqual({ x: 900, y: 100, w: 480, h: 600 })
    expect(resizeRect(s, "nw", 200, 500, min)).toEqual({ x: 1080, y: 500, w: 300, h: 200 })
    expect(resizeRect(s, "se", 20, 40, min)).toEqual({ x: 1000, y: 100, w: 400, h: 640 })
  })
})
