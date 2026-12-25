import { useEffect, useState } from "react"
import { Events } from "@wailsio/runtime"
import { Service as Media } from "@/bindings/neoprojector/services/media"
import type { Medium } from "@/bindings/neoprojector/database"
import { upscaleDetail } from "@/lib/upscale-size"

// AI upscaling of small pictures (Go: services/media/upscale.go).

/** a media picture's size in pixels ([0, 0] when it won't load) */
export function pictureSize(mediaId: number): Promise<[number, number]> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve([img.naturalWidth, img.naturalHeight])
    img.onerror = () => resolve([0, 0])
    img.src = `/media-asset/${mediaId}`
  })
}

/** a 4× sharper copy of the picture, added to Media (the original stays) */
export const upscalePicture = (mediaId: number) => Media.UpscaleImage(mediaId) as unknown as Promise<Medium>

/** what the upscale of this picture is doing right now ("" when idle) */
export function useUpscaleProgress(mediaId: number | undefined): string {
  const [detail, setDetail] = useState("")
  useEffect(() => {
    const off = Events.On("media:upscale-progress", (e: { data?: { id: number; stage: string; pct: number } }) => {
      const d = e?.data
      if (d && (mediaId === undefined || d.id === mediaId)) setDetail(upscaleDetail(d.stage, d.pct))
    })
    return () => {
      off?.()
    }
  }, [mediaId])
  return detail
}
