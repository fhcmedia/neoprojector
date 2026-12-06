import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react"

// useFloating — lets a floating panel be dragged by its header and resized
// from its edges and corners. The position and size are saved per panel, so
// the panel opens where the operator left it. Double-click the header to put
// it back where it started.

export type Rect = { x: number; y: number; w: number; h: number }
type Dir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw"

const MARGIN = 4

/** the operator UI's zoom (Settings › UI scale): positions inside it are multiplied by it */
function uiZoom() {
  const z = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-zoom"))
  return z > 0 ? z : 1
}
/** the window size in the zoomed UI's own pixels */
const viewport = () => ({ w: window.innerWidth / uiZoom(), h: window.innerHeight / uiZoom() })
export const vw = () => viewport().w
export const vh = () => viewport().h

/** keeps a panel on screen, at least its minimum size and no bigger than the window */
export function clampRect(r: Rect, min: { w: number; h: number }, view = viewport()): Rect {
  // window hidden or not laid out yet: keep the panel as it is rather than squash it
  if (!(view.w > min.w + MARGIN * 2) || !(view.h > min.h + MARGIN * 2)) return { ...r, w: Math.max(r.w, min.w), h: Math.max(r.h, min.h) }
  const w = Math.min(Math.max(r.w, min.w), view.w - MARGIN * 2)
  const h = Math.min(Math.max(r.h, min.h), view.h - MARGIN * 2)
  const x = Math.min(Math.max(r.x, MARGIN), view.w - w - MARGIN)
  const y = Math.min(Math.max(r.y, MARGIN), view.h - h - MARGIN)
  return { x, y, w, h }
}

/** the rect after dragging edge(s) `dir` by dx/dy, from the rect at pointer-down */
export function resizeRect(start: Rect, dir: Dir, dx: number, dy: number, min: { w: number; h: number }): Rect {
  let { x, y, w, h } = start
  if (dir.includes("e")) w = Math.max(min.w, start.w + dx)
  if (dir.includes("s")) h = Math.max(min.h, start.h + dy)
  if (dir.includes("w")) {
    w = Math.max(min.w, start.w - dx)
    x = start.x + start.w - w
  }
  if (dir.includes("n")) {
    h = Math.max(min.h, start.h - dy)
    y = start.y + start.h - h
  }
  return { x, y, w, h }
}

function load(key: string): Rect | null {
  try {
    const r = JSON.parse(localStorage.getItem(key) || "null")
    return r && [r.x, r.y, r.w, r.h].every((n) => typeof n === "number" && isFinite(n)) ? r : null
  } catch {
    return null
  }
}

const INTERACTIVE = "button, select, input, textarea, a, label, [role=slider]"

export function useFloating(key: string, initial: () => Rect, min = { w: 260, h: 140 }) {
  const [rect, setRect] = useState<Rect>(() => clampRect(load(key) ?? initial(), min))
  const live = useRef(rect)
  live.current = rect
  const save = useCallback((r: Rect) => localStorage.setItem(key, JSON.stringify(r)), [key])

  // keep it on screen when the window shrinks
  useEffect(() => {
    const fit = () => setRect((r) => clampRect(r, min))
    window.addEventListener("resize", fit)
    return () => window.removeEventListener("resize", fit)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const track = (e: ReactPointerEvent, next: (dx: number, dy: number, start: Rect) => Rect) => {
    if (e.button !== 0) return
    e.preventDefault()
    const start = live.current
    const sx = e.clientX
    const sy = e.clientY
    const z = uiZoom()
    const move = (ev: PointerEvent) => setRect(clampRect(next((ev.clientX - sx) / z, (ev.clientY - sy) / z, start), min))
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      document.body.style.userSelect = ""
      save(live.current)
    }
    document.body.style.userSelect = "none"
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  const reset = () => {
    const r = clampRect(initial(), min)
    setRect(r)
    localStorage.removeItem(key)
  }

  /** spread on the header: drag to move, double-click to reset */
  const handle = {
    onPointerDown: (e: ReactPointerEvent) => {
      if ((e.target as HTMLElement).closest(INTERACTIVE)) return
      track(e, (dx, dy, s) => ({ ...s, x: s.x + dx, y: s.y + dy }))
    },
    onDoubleClick: (e: React.MouseEvent) => {
      if ((e.target as HTMLElement).closest(INTERACTIVE)) return
      reset()
    },
    style: { cursor: "move", touchAction: "none" } as CSSProperties,
    title: "Drag to move · double-click to reset",
  }

  const style: CSSProperties = { left: rect.x, top: rect.y, width: rect.w, height: rect.h }

  /** invisible grab strips on every edge and corner */
  const resizers = (
    <>
      {(
        [
          ["n", "top-0 left-2 right-2 h-1.5 cursor-ns-resize"],
          ["s", "bottom-0 left-2 right-2 h-1.5 cursor-ns-resize"],
          ["e", "right-0 top-2 bottom-2 w-1.5 cursor-ew-resize"],
          ["w", "left-0 top-2 bottom-2 w-1.5 cursor-ew-resize"],
          ["nw", "top-0 left-0 size-3 cursor-nwse-resize"],
          ["se", "bottom-0 right-0 size-3 cursor-nwse-resize"],
          ["ne", "top-0 right-0 size-3 cursor-nesw-resize"],
          ["sw", "bottom-0 left-0 size-3 cursor-nesw-resize"],
        ] as [Dir, string][]
      ).map(([d, cls]) => (
        <div
          key={d}
          aria-hidden
          className={`absolute z-10 ${cls}`}
          style={{ touchAction: "none" }}
          onPointerDown={(e) => track(e, (dx, dy, s) => resizeRect(s, d, dx, dy, min))}
        />
      ))}
    </>
  )

  return { rect, style, handle, resizers, reset }
}
