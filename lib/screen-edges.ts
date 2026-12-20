import { useSyncExternalStore } from "react"

// Screen edges (Settings → Output): many projectors and TVs "overscan",
// blowing the picture up a few percent and cutting off its edges, so
// everything on that screen (text, photos, slides) loses its border. The
// output can't see that, so the operator shrinks each screen's picture
// until the edges show again: 0 (off) to MAX percent smaller, centred,
// with black around it.
//
// Per display, in localStorage like the picture fit (lib/media-fit.ts), so
// the operator window and every output window share it and the "storage"
// event moves an open projector at once.

export const MAX_SHRINK = 15
const key = (displayId: number) => `neoprojector.screenShrink.${displayId}`

export function readShrink(displayId: number): number {
  try {
    const v = Number(window.localStorage.getItem(key(displayId)))
    return Number.isFinite(v) ? Math.max(0, Math.min(MAX_SHRINK, v)) : 0
  } catch {
    return 0
  }
}

const listeners = new Set<() => void>()

export function setShrink(displayId: number, pct: number) {
  const v = Math.max(0, Math.min(MAX_SHRINK, Math.round(pct)))
  try {
    if (v === 0) window.localStorage.removeItem(key(displayId))
    else window.localStorage.setItem(key(displayId), String(v))
  } catch {
    // Storage unavailable: setting won't stick.
  }
  for (const l of listeners) l()
}

function subscribe(l: () => void) {
  listeners.add(l)
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith("neoprojector.screenShrink.")) l()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(l)
    window.removeEventListener("storage", onStorage)
  }
}

/** how much smaller (percent) this display's picture is drawn */
export function useShrink(displayId: number): number {
  return useSyncExternalStore(subscribe, () => readShrink(displayId), () => 0)
}

/** CSS scale for a shrink percentage: 5 → 0.95 */
export const shrinkScale = (pct: number) => 1 - pct / 100
