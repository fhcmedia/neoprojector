// Image backgrounds: engine "image", config_json points at a picture in the
// media library (imported like any media) plus how to lay it out. The
// picture itself stays in Media, so one file can back several backgrounds
// (e.g. the same photo dimmed and blurred).

export const IMAGE_ENGINE = "image"

export type ImageFit = "contain" | "cover" | "fill"

export type ImageConfig = {
  mediaId: number
  /** fill: stretch to the screen exactly (default: whole picture, no bars); contain:
   *  whole picture, black bars; cover: fill the screen, cropping the edges */
  fit: ImageFit
  /** true once someone picks a Fit in the editor. A saved "contain"/"cover" without
   *  it is the old default, not a choice, and is shown stretched like the rest. */
  fitSet?: boolean
  /** 0-0.9: darken the picture so text on top reads */
  dim: number
  /** 0-40 px: soften the picture behind text */
  blur: number
}

export const DEFAULT_IMAGE_CONFIG: Omit<ImageConfig, "mediaId"> = { fit: "fill", dim: 0, blur: 0 }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** null when the config doesn't name a picture (a bad row renders black, never throws) */
export function parseImageConfig(json: string): ImageConfig | null {
  try {
    const p = JSON.parse(json || "{}") as Partial<ImageConfig>
    if (typeof p.mediaId !== "number" || !Number.isFinite(p.mediaId)) return null
    return {
      mediaId: p.mediaId,
      fit: p.fitSet === true && (p.fit === "cover" || p.fit === "contain") ? p.fit : "fill",
      ...(p.fitSet === true ? { fitSet: true } : {}),
      dim: typeof p.dim === "number" ? clamp(p.dim, 0, 0.9) : 0,
      blur: typeof p.blur === "number" ? clamp(p.blur, 0, 40) : 0,
    }
  } catch {
    return null
  }
}

/** picture files the Backgrounds tab takes (dropped or picked) */
export const IMAGE_PATTERN = "*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp"
export const isImagePath = (p: string) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(p)

/** "C:\\Pics\\Easter sunrise.jpg" → "Easter sunrise" */
export const nameFromTitle = (title: string) => title.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").trim() || "Image background"
