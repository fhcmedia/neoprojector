// When a picture is worth upscaling (lib/upscale.ts). Pure: unit-tested.

/** a picture this small looks soft on a 1920×1080 screen: its longer side
 *  under 1280 px (a 612×612 web photo, an 800×600 scan). Upscaling makes it
 *  4× as wide and tall. */
export const UPSCALE_BELOW = 1280

export const isSmallPicture = (w: number, h: number) => w > 0 && h > 0 && Math.max(w, h) < UPSCALE_BELOW

export function upscaleDetail(stage: string, pct: number): string {
  if (stage === "downloading") return `Getting the upscaler (one time only, 45 MB)${pct >= 0 ? ` ${pct}%` : "…"}`
  if (stage === "saving") return "Saving…"
  return `Upscaling${pct > 0 ? ` ${pct}%` : "…"}`
}
