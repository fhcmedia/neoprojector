import { useEffect, useMemo } from "react"
import { GradflowGL } from "@/features/backgrounds/engines/gradflow-gl"
import { ImageBG } from "@/features/backgrounds/engines/image-bg"
import { IMAGE_ENGINE, parseImageConfig } from "@/features/backgrounds/image"
import type { BackgroundSnapshot } from "@/bindings/neoprojector/services/displays"

// BackgroundView renders one resolved background snapshot full-bleed.
// Single component shared by output windows, the operator preview
// tiles, and (later) the library tab + background editor — so every
// surface shows pixel-identical backgrounds.
//
// Engine dispatch: "gradflow" parses config_json as a gradflow
// GradientConfigInput; "image" shows a picture from the media library
// (features/backgrounds/image.ts). Unknown engines and corrupt config render
// black — never throw; a bad row must not take an output window down
// mid-service.
export function BackgroundView({
  background,
  className,
  onReady,
}: {
  background: BackgroundSnapshot
  className?: string
  // Fired once the background is actually painted (first engine frame,
  // or immediately for the black fallback).
  onReady?: () => void
}) {
  const image = useMemo(
    () => (background.engine === IMAGE_ENGINE ? parseImageConfig(background.config_json) : null),
    [background.engine, background.config_json]
  )
  const config = useMemo(() => {
    if (background.engine !== "gradflow") return null
    try {
      const parsed = JSON.parse(background.config_json || "{}")
      return typeof parsed === "object" && parsed !== null ? parsed : null
    } catch {
      return null
    }
  }, [background.engine, background.config_json])

  useEffect(() => {
    if (!config && !image) onReady?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, image])

  if (image) {
    return (
      <div className={className} style={{ position: "absolute", inset: 0 }}>
        <ImageBG config={image} onReady={onReady} />
      </div>
    )
  }

  if (!config) {
    return (
      <div
        className={className}
        style={{ position: "absolute", inset: 0, background: "#000" }}
      />
    )
  }

  return (
    <div className={className} style={{ position: "absolute", inset: 0 }}>
      <GradflowGL config={config} onReady={onReady} />
    </div>
  )
}
