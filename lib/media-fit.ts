import { useSyncExternalStore } from "react"

// How pictures and videos fill the screen (Settings → Output).
// "fill" (the default) stretches a picture to the screen's shape, so the
// whole picture shows and no black bars are left; "contain" shows the whole
// picture in its own shape, with black bars where it differs from the
// screen's (portrait photos, 4:3 projectors); "cover" fills the screen and
// crops whatever spills over the edges. Videos are never stretched: with
// "fill" they are shown whole (videoFit below).
//
// Every picture follows this, whatever framing its slide or template
// carries (deck pages and template backgrounds included), so one setting
// decides how all pictures look. Videos keep their own framing.
//
// Stored in localStorage like the transition speed (lib/transition-speed.ts)
// so the operator window and every output window share it; the "storage"
// event carries a change to open projector windows at once.

export type MediaFit = "fill" | "contain" | "cover"

// A new key from v0.1.93: every install starts again on "fill", so a
// screen left on the old cropping choice stops cutting pictures off.
const KEY = "neoprojector.pictureFit"

export const MEDIA_FIT_OPTIONS: readonly { value: MediaFit; label: string }[] = [
  { value: "fill", label: "Stretch to fill the screen (default)" },
  { value: "contain", label: "Keep the picture's shape (black bars)" },
  { value: "cover", label: "Fill the screen (crops edges)" },
]

const listeners = new Set<() => void>()

export function readMediaFit(): MediaFit {
  try {
    const v = window.localStorage.getItem(KEY)
    return v === "cover" || v === "contain" ? v : "fill"
  } catch {
    return "fill"
  }
}

export function setMediaFit(fit: MediaFit) {
  try {
    if (fit === "fill") window.localStorage.removeItem(KEY)
    else window.localStorage.setItem(KEY, fit)
  } catch {
    // Storage unavailable: setting won't stick.
  }
  for (const l of listeners) l()
}

function subscribe(l: () => void) {
  listeners.add(l)
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) l()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(l)
    window.removeEventListener("storage", onStorage)
  }
}

export function useMediaFit(): MediaFit {
  return useSyncExternalStore(subscribe, readMediaFit, () => "fill")
}

// resolveFit: a media ref's own framing wins ("contain"/"cover");
// anything else ("", legacy "loop", unset) falls back to `fallback`.
export function resolveFit(mode: string | undefined, fallback: MediaFit): MediaFit {
  return mode === "contain" || mode === "cover" ? mode : fallback
}

// videoFit: a video keeps its shape. Stretching is for pictures only.
export function videoFit(fit: MediaFit): "contain" | "cover" {
  return fit === "fill" ? "contain" : fit
}
