import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowLeftIcon, ImageIcon, Loader2Icon, RotateCcwIcon } from "lucide-react"
import { Service as Media } from "@/bindings/neoprojector/services/media"
import { openFilesSafe } from "@/lib/open-files"
import { pictureSize, upscalePicture, useUpscaleProgress } from "@/lib/upscale"
import { isSmallPicture } from "@/lib/upscale-size"
import { IMAGE_ENGINE, IMAGE_PATTERN, isImagePath, type ImageConfig } from "@/features/backgrounds/image"
import { Input } from "@/components/input"
import {
  ColorField,
  FieldLabel,
  Grid2,
  NumberField,
  Section,
} from "@/features/templates/editor/fields"
import {
  GRADFLOW_TYPES,
  useBackgroundEditor,
} from "./background-editor"

// BackgroundEditorOptions renders in the LEFT (schedule) pane while
// the background-editor surface is open: identity header + every
// gradflow knob. All edits autosave (seeds shadow themselves on the
// first write) and preview live on the canvas.
export function BackgroundEditorOptions() {
  const {
    isSeed,
    isShadowed,
    isLoading,
    name,
    setName,
    engine,
    config,
    setConfig,
    image,
    setImage,
    restoreSeed,
    onClose,
  } = useBackgroundEditor()

  if (isLoading) {
    return (
      <div className="grid h-full place-items-center text-xs text-muted-foreground/60">
        Loading…
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border/50 px-2">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close editor"
          className="grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
        </button>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Background name"
          className="h-6 flex-1 rounded-none border-0 bg-transparent px-1 py-0 text-xs font-medium shadow-none focus-visible:bg-muted/40 focus-visible:ring-0 dark:bg-transparent"
        />
        {isSeed && (
          <span className="shrink-0 rounded bg-muted/60 px-1.5 py-px text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {isShadowed ? "Edited" : "Default"}
          </span>
        )}
      </header>

      {isShadowed && (
        <div className="flex shrink-0 items-center border-b border-border/40 px-2 py-1.5">
          <button
            type="button"
            onClick={restoreSeed}
            className="flex h-7 items-center gap-1.5 rounded border border-border/50 px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RotateCcwIcon className="size-3" />
            Restore default
          </button>
        </div>
      )}

      {engine === IMAGE_ENGINE ? (
        <ImageOptions image={image} setImage={setImage} />
      ) : (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <Section title="Shader">
          <FieldLabel>Type</FieldLabel>
          <select
            value={config.type}
            onChange={(e) => setConfig({ type: e.target.value })}
            className="h-7 rounded border border-border/50 bg-background px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {GRADFLOW_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Section>

        <Section title="Colors">
          <ColorField
            label="Color 1"
            value={config.color1}
            readOnly={false}
            onChange={(v) => setConfig({ color1: v })}
          />
          <ColorField
            label="Color 2"
            value={config.color2}
            readOnly={false}
            onChange={(v) => setConfig({ color2: v })}
          />
          <ColorField
            label="Color 3"
            value={config.color3}
            readOnly={false}
            onChange={(v) => setConfig({ color3: v })}
          />
        </Section>

        <Section title="Motion">
          <Grid2>
            <NumberField
              label="Speed"
              value={config.speed}
              step={0.05}
              min={0}
              readOnly={false}
              onChange={(v) => setConfig({ speed: v })}
            />
            <NumberField
              label="Scale"
              value={config.scale}
              step={0.1}
              min={0.1}
              readOnly={false}
              onChange={(v) => setConfig({ scale: v })}
            />
          </Grid2>
          <NumberField
            label="Noise"
            value={config.noise}
            step={0.01}
            min={0}
            readOnly={false}
            onChange={(v) => setConfig({ noise: v })}
          />
        </Section>
      </div>
      )}
    </div>
  )
}

// Image backgrounds: the picture (replaceable), how it fills the screen,
// and dim / blur so lyrics on top stay readable.
function ImageOptions({
  image,
  setImage,
}: {
  image: ImageConfig | null
  setImage: (patch: Partial<ImageConfig>) => void
}) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const mediaId = image?.mediaId
  // the picture shown now (undefined once closed): a finished upscale only
  // swaps in if its picture is still the one here
  const shown = useRef(mediaId)
  useEffect(() => {
    shown.current = mediaId
    return () => {
      shown.current = undefined
    }
  }, [mediaId])
  const [size, setSize] = useState<[number, number]>([0, 0])
  useEffect(() => {
    let on = true
    setSize([0, 0])
    if (mediaId) void pictureSize(mediaId).then((s) => on && setSize(s))
    return () => {
      on = false
    }
  }, [mediaId])
  const [upscaling, setUpscaling] = useState(false)
  const [upscaleError, setUpscaleError] = useState("")
  const upscaleDetail = useUpscaleProgress(mediaId)

  async function upscale() {
    if (!mediaId) return
    setUpscaling(true)
    setUpscaleError("")
    try {
      const m = await upscalePicture(mediaId)
      if (shown.current === mediaId) setImage({ mediaId: m.id })
      qc.invalidateQueries({ queryKey: ["media", "list"] })
    } catch (e) {
      setUpscaleError(e instanceof Error ? e.message : String(e))
    } finally {
      setUpscaling(false)
    }
  }

  async function replace() {
    const picked = await openFilesSafe({
      Title: "Choose a picture",
      AllowsMultipleSelection: false,
      CanChooseFiles: true,
      CanChooseDirectories: false,
      Filters: [{ DisplayName: "Images", Pattern: IMAGE_PATTERN }],
    })
    const path = Array.isArray(picked) ? picked[0] : picked
    if (!path || !isImagePath(path)) return
    setBusy(true)
    try {
      const [m] = await Media.ImportFiles([path])
      if (m) setImage({ mediaId: m.id })
      qc.invalidateQueries({ queryKey: ["media", "list"] })
    } finally {
      setBusy(false)
    }
  }

  if (!image) {
    return (
      <div className="p-3 text-[11px] text-muted-foreground">
        This background's picture is missing. Delete it and drop the picture onto Backgrounds again.
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Section title="Picture">
        <button
          type="button"
          onClick={replace}
          disabled={busy || upscaling}
          className="flex h-7 items-center justify-center gap-1.5 rounded border border-border/50 px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          {busy ? <Loader2Icon className="size-3 animate-spin" /> : <ImageIcon className="size-3" />}
          Replace picture…
        </button>
        {size[0] > 0 && (
          <div className="text-[11px] text-muted-foreground">
            {size[0]}×{size[1]}
            {isSmallPicture(...size) && " · small: looks blurry on a big screen"}
          </div>
        )}
        {(isSmallPicture(...size) || upscaling) && (
          <button
            type="button"
            onClick={() => void upscale()}
            disabled={busy || upscaling}
            className="flex h-7 items-center justify-center gap-1.5 rounded border border-border/50 px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            {upscaling && <Loader2Icon className="size-3 animate-spin" />}
            {upscaling ? upscaleDetail || "Starting…" : "Upscale with AI"}
          </button>
        )}
        {upscaleError && <div className="text-[11px] text-destructive">{upscaleError}</div>}
      </Section>

      <Section title="Fit">
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              ["contain", "Whole picture", "Shows all of the picture, nothing cut off (black bars if its shape differs from the screen)"],
              ["cover", "Fill & crop", "Fills the screen, cutting off the edges that don't fit"],
              ["fill", "Stretch", "Fills the screen with all of the picture, stretched to fit"],
            ] as const
          ).map(([fit, label, hint]) => (
            <button
              key={fit}
              type="button"
              title={hint}
              onClick={() => setImage({ fit, fitSet: true })}
              className={
                "h-7 rounded border border-border/50 text-[11px] " +
                (image.fit === fit ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")
              }
            >
              {label}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Readability">
        <Slider label="Darken" value={Math.round(image.dim * 100)} max={90} unit="%" onChange={(v) => setImage({ dim: v / 100 })} />
        <Slider label="Blur" value={image.blur} max={40} unit="px" onChange={(v) => setImage({ blur: v })} />
      </Section>
    </div>
  )
}

function Slider({
  label,
  value,
  max,
  unit,
  onChange,
}: {
  label: string
  value: number
  max: number
  unit: string
  onChange: (v: number) => void
}) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="flex justify-between">
        <FieldLabel>{label}</FieldLabel>
        <span className="text-[10px] text-muted-foreground">
          {value}
          {unit}
        </span>
      </span>
      <input type="range" min={0} max={max} step={1} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  )
}
