// Voice pitch: tells a low (typically male) voice from a high (typically
// female) one for each transcript line, so a sermon and its translator, or
// two speakers, are told apart at a glance (Live sermon › Voices: blue / pink).
// It measures pitch only, so it can be wrong (a child, a deep female voice, a
// high male voice): lines in between get no colour rather than a guess.

export type Voice = "male" | "female"

const RATE = 16000
const DEC = 2 // work at 8 kHz: plenty for voice pitch, 4x less work
const WIN = 320 // 40 ms at 8 kHz: two periods of the lowest voice (70 Hz)
const HOP = 320
const MIN_HZ = 70
const MAX_HZ = 400
/** below this the voice counts as low (male), above HIGH_HZ as high (female) */
export const LOW_HZ = 150
export const HIGH_HZ = 165

/**
 * The stretch's typical pitch in Hz (median over its voiced frames), or 0 when
 * there isn't enough clear voice to tell. Autocorrelation per 40 ms frame.
 */
export function pitchOf(samples: Float32Array, rate = RATE): number {
  const dec = Math.max(1, Math.round((rate / RATE) * DEC))
  const r = rate / dec
  const x = new Float32Array(Math.floor(samples.length / dec))
  for (let i = 0; i < x.length; i++) x[i] = samples[i * dec]
  const minLag = Math.floor(r / MAX_HZ)
  const maxLag = Math.ceil(r / MIN_HZ)
  // loud frames only: the quietest are breaths and room noise
  let peak = 0
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]))
  if (peak === 0) return 0
  const pitches: number[] = []
  for (let s = 0; s + WIN + maxLag <= x.length; s += HOP) {
    let energy = 0
    for (let i = 0; i < WIN; i++) energy += x[s + i] * x[s + i]
    const rms = Math.sqrt(energy / WIN)
    if (rms < peak * 0.1) continue
    let best = 0
    let bestLag = 0
    const corr = new Float32Array(maxLag + 1)
    for (let lag = minLag; lag <= maxLag; lag++) {
      let c = 0
      let e2 = 0
      for (let i = 0; i < WIN; i++) {
        c += x[s + i] * x[s + i + lag]
        e2 += x[s + i + lag] * x[s + i + lag]
      }
      corr[lag] = c / Math.sqrt(energy * e2 || 1)
      if (corr[lag] > best) [best, bestLag] = [corr[lag], lag]
    }
    // unvoiced (s, f, sh) or noise: no clear period
    if (best < 0.6 || !bestLag) continue
    // the strongest peak can be a multiple of the true period (octave error):
    // take the shortest lag that's nearly as strong
    for (let k = 2; k <= 4; k++) {
      const lag = Math.round(bestLag / k)
      if (lag >= minLag && corr[lag] > best * 0.9) {
        bestLag = lag
      }
    }
    pitches.push(r / bestLag)
  }
  // too little voice in the stretch to judge
  if (pitches.length < 4) return 0
  pitches.sort((a, b) => a - b)
  return pitches[Math.floor(pitches.length / 2)]
}

/** low or high voice; undefined in between or when unclear */
export function voiceOf(samples: Float32Array, rate = RATE): Voice | undefined {
  const hz = pitchOf(samples, rate)
  if (!hz) return undefined
  if (hz < LOW_HZ) return "male"
  if (hz > HIGH_HZ) return "female"
  return undefined
}
