import { describe, expect, it } from "vitest"
import { pitchOf, voiceOf } from "./voice"

/** a voice-like tone: a fundamental with harmonics (stronger 2nd, like real speech) */
function tone(hz: number, sec = 2, rate = 16000) {
  const out = new Float32Array(rate * sec)
  for (let i = 0; i < out.length; i++) {
    const t = i / rate
    out[i] = 0.3 * Math.sin(2 * Math.PI * hz * t) + 0.4 * Math.sin(2 * Math.PI * 2 * hz * t) + 0.15 * Math.sin(2 * Math.PI * 3 * hz * t)
  }
  return out
}

describe("voice pitch", () => {
  it("measures the fundamental, not a harmonic", () => {
    expect(pitchOf(tone(110))).toBeGreaterThan(100)
    expect(pitchOf(tone(110))).toBeLessThan(120)
    expect(pitchOf(tone(220))).toBeGreaterThan(205)
    expect(pitchOf(tone(220))).toBeLessThan(235)
  })
  it("tells a low voice from a high one", () => {
    expect(voiceOf(tone(105))).toBe("male")
    expect(voiceOf(tone(210))).toBe("female")
  })
  it("doesn't guess in between, on silence or on noise", () => {
    expect(voiceOf(tone(157))).toBeUndefined()
    expect(voiceOf(new Float32Array(32000))).toBeUndefined()
    const noise = new Float32Array(32000).map(() => Math.random() - 0.5)
    expect(voiceOf(noise)).toBeUndefined()
  })
})
