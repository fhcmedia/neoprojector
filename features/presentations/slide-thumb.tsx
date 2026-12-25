import { ImageIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { useMediaFit, videoFit, type MediaFit } from "@/lib/media-fit"
import { useMediaItem } from "@/lib/media-item"
import { useVideoAssetUrl } from "@/lib/media-url"

// SlideMedia draws a presentation slide's image or video. thumb: a still
// (videos parked on an early frame, never playing); otherwise videos play
// muted and looping, like on the projector. fit: pass what the outputs
// use (resolveFit in lib/media-fit.ts) so the preview matches the screen.
export function SlideMedia({
  mediaId,
  fit,
  thumb = false,
  className,
}: {
  mediaId: number
  fit?: MediaFit
  thumb?: boolean
  className?: string
}) {
  const { item } = useMediaItem(mediaId)
  const videoSrc = useVideoAssetUrl(item?.type === "video" ? mediaId : undefined)
  // Literal class names so Tailwind keeps all three.
  const CLS = { fill: "object-fill", contain: "object-contain", cover: "object-cover" } as const
  // A preview (fit passed) frames a picture like the screen does: by the
  // Picture fit setting. A plain thumbnail (no fit) just fills its tile.
  const setting = useMediaFit()
  const objectFit = fit ? CLS[setting] : CLS.cover
  const videoCls = CLS[videoFit(fit ?? "cover")]
  if (!item) {
    return (
      <div className={cn("grid h-full w-full place-items-center bg-muted/30 text-muted-foreground/40", className)}>
        <ImageIcon className="size-5 opacity-60" />
      </div>
    )
  }
  if (item.type === "image") {
    return (
      <img
        src={`/media-asset/${mediaId}`}
        alt={item.title || ""}
        className={cn("absolute inset-0 h-full w-full", objectFit, className)}
        loading="lazy"
        draggable={false}
      />
    )
  }
  if (item.type === "video") {
    return thumb ? (
      <video
        src={videoSrc}
        muted
        playsInline
        preload="metadata"
        className={cn("absolute inset-0 h-full w-full", videoCls, className)}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget
          const t = Math.min(0.5, Math.max(0, (el.duration || 0) - 0.1))
          if (Number.isFinite(t) && t > 0) el.currentTime = t
        }}
      />
    ) : (
      <video
        src={videoSrc}
        muted
        playsInline
        autoPlay
        loop
        className={cn("absolute inset-0 h-full w-full", videoCls, className)}
      />
    )
  }
  return (
    <div className={cn("grid h-full w-full place-items-center bg-muted/30 text-muted-foreground/40", className)}>
      <ImageIcon className="size-5 opacity-60" />
    </div>
  )
}
