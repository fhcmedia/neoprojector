import { describe, expect, it } from "vitest"
import { isSmallPicture, upscaleDetail } from "./upscale-size"

describe("isSmallPicture", () => {
  it("flags a 612×612 web photo", () => expect(isSmallPicture(612, 612)).toBe(true))
  it("leaves a full HD picture", () => expect(isSmallPicture(1920, 1080)).toBe(false))
  it("leaves a tall phone photo", () => expect(isSmallPicture(1080, 1920)).toBe(false))
  it("ignores unknown size", () => expect(isSmallPicture(0, 0)).toBe(false))
  it("says what it's doing", () => expect(upscaleDetail("upscaling", 50)).toBe("Upscaling 50%"))
})
