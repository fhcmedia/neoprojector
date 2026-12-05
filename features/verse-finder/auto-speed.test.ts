import { describe, expect, it, vi } from "vitest"
import { Listener } from "./listener"

function make() {
  const start = vi.fn(async (id: string) => ({ model: id, modelId: id, mode: "server", gpu: false }))
  const l = new Listener({ start, stop: async () => {}, transcribe: async () => "" })
  const p = l as unknown as { auto: boolean; ladder: string[]; rung: number; gen: number; climbAfter: number; tune: (ms: number, gen: number) => Promise<void> }
  p.auto = true
  p.ladder = ["whisper-turbo", "whisper-small", "whisper-base"]
  p.rung = 0
  return { l, p, start }
}

describe("auto speed", () => {
  it("drops to a faster model after two slow phrases", async () => {
    const { p, start } = make()
    await p.tune(4000, p.gen)
    expect(start).not.toHaveBeenCalled()
    await p.tune(4000, p.gen)
    expect(start).toHaveBeenCalledWith("whisper-small")
    expect(p.rung).toBe(1)
  })
  it("one slow phrase among fast ones does not switch", async () => {
    const { p, start } = make()
    for (const ms of [4000, 500, 4000, 500]) await p.tune(ms, p.gen)
    expect(start).not.toHaveBeenCalled()
  })
  it("climbs back after a run of fast phrases, but not right after dropping", async () => {
    const { p, start } = make()
    await p.tune(4000, p.gen)
    await p.tune(4000, p.gen)
    for (let i = 0; i < 20; i++) await p.tune(400, p.gen)
    expect(start).toHaveBeenCalledTimes(1) // locked for 5 min
    p.climbAfter = 0
    for (let i = 0; i < 15; i++) await p.tune(400, p.gen)
    expect(start).toHaveBeenLastCalledWith("whisper-turbo")
    expect(p.rung).toBe(0)
  })
  it("never goes past the fastest model", async () => {
    const { p, start } = make()
    p.rung = 2
    for (let i = 0; i < 6; i++) await p.tune(9000, p.gen)
    expect(start).not.toHaveBeenCalled()
  })
})
