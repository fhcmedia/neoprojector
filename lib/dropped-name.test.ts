import { describe, expect, it } from "vitest"
import { droppedName } from "./dropped-name"

describe("droppedName", () => {
  it("keeps a name with an extension", () => expect(droppedName("Easter.JPG", "image/jpeg")).toBe("Easter.JPG"))
  it("adds the type's extension", () => expect(droppedName("image", "image/png")).toBe("image.png"))
  it("names a nameless picture", () => expect(droppedName("", "image/webp")).toBe("picture.webp"))
})
