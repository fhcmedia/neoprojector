import { useEffect, useRef } from "react"
import type { ImageConfig } from "@/features/backgrounds/image"

// ImageBG: a picture from the media library, full-bleed. Served through the
// same /media-asset/{id} route templates and media slides use, so it works in
// output windows too. Blur is drawn on a slightly enlarged copy so the edges
// don't fade to the black underneath.
export function ImageBG({ config, onReady }: { config: ImageConfig; onReady?: () => void }) {
  const ready = useRef(false)
  const fire = () => {
    if (ready.current) return
    ready.current = true
    onReady?.()
  }
  // a new picture: wait for it to load again before reporting ready
  useEffect(() => {
    ready.current = false
  }, [config.mediaId])

  const blur = config.blur > 0
  // only a cropped picture is drawn larger under blur: enlarging a whole picture
  // ("contain" / "fill") cut its edges off
  const grow = blur && config.fit === "cover"
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden", background: "#000" }}>
      <img
        src={`/media-asset/${config.mediaId}`}
        alt=""
        draggable={false}
        decoding="async"
        // a missing file still counts as painted (black): a crossfade must never wait forever
        onLoad={fire}
        onError={fire}
        style={{
          position: "absolute",
          inset: grow ? -config.blur * 2 : 0,
          width: grow ? `calc(100% + ${config.blur * 4}px)` : "100%",
          height: grow ? `calc(100% + ${config.blur * 4}px)` : "100%",
          objectFit: config.fit,
          filter: blur ? `blur(${config.blur}px)` : undefined,
          userSelect: "none",
        }}
      />
      {config.dim > 0 && <div style={{ position: "absolute", inset: 0, background: `rgba(0,0,0,${config.dim})` }} />}
    </div>
  )
}
