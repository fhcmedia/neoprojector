import { useEffect, useMemo, useRef, useState } from "react"
import { libraryDragProps } from "@/features/schedule/library-drag"
import { AnimatePresence, motion } from "motion/react"
import { Loader2Icon, RotateCcwIcon, Trash2Icon, XIcon } from "lucide-react"
import { Events } from "@wailsio/runtime"
import { useQueryClient } from "@tanstack/react-query"
import { Service as Media } from "@/bindings/neoprojector/services/media"
import { openFilesSafe } from "@/lib/open-files"
import { pictureSize, upscalePicture, useUpscaleProgress } from "@/lib/upscale"
import { isSmallPicture } from "@/lib/upscale-size"
import { Button } from "@/components/button"
import {
  DEFAULT_IMAGE_CONFIG,
  IMAGE_ENGINE,
  IMAGE_PATTERN,
  isImagePath,
  nameFromTitle,
  parseImageConfig,
} from "@/features/backgrounds/image"
import { cn } from "@/lib/utils"
import { useDebounce } from "@/hooks/use-debounce"
import {
  backgroundKeys,
  useBackgrounds,
  useCreateBackground,
  useDeleteBackground,
  useUpdateBackground,
} from "@/features/backgrounds/api"
import { BackgroundView } from "@/features/backgrounds/background-view"
import {
  isDefaultBackgroundId,
  type BackgroundDoc,
} from "@/features/backgrounds/presets"
import { AddTile } from "@/features/library/add-tile"

type Props = {
  search: string
  onOpen: (background: BackgroundDoc) => void
}

// BackgroundsTab — tile grid mirroring Templates / Overlays. Each tile
// is a LIVE BackgroundView (the whole point of a background is its
// motion; a static thumbnail sells none of it). The grid holds a
// handful of small canvases, bounded by how many backgrounds exist.
// Seeds carry a Default badge (Edited when shadowed); deleting a
// shadow restores the seed, deleting a user row removes it (schedule
// assignments pointing at it fall back to inherit).
// Picture files dropped here (from Explorer / Finder) become backgrounds:
// each is imported into Media, then gets its own image background.
const DROP_TARGET = "library-backgrounds"

type SmallPicture = { backgroundId: number; mediaId: number; w: number; h: number }

export function BackgroundsTab({ search, onOpen }: Props) {
  const { data: backgrounds, rows, isLoading } = useBackgrounds()
  const createMut = useCreateBackground()
  const deleteMut = useDeleteBackground()
  const debounced = useDebounce(search, 200)
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [note, setNote] = useState("")
  const updateMut = useUpdateBackground()
  // pictures just added that are small for a projector: ask before upscaling
  const [small, setSmall] = useState<SmallPicture[]>([])
  const [upscaling, setUpscaling] = useState(false)
  const upscaleDetail = useUpscaleProgress(undefined)

  async function upscaleSmall() {
    setUpscaling(true)
    setNote("")
    let done = 0
    try {
      for (const p of small) {
        const m = await upscalePicture(p.mediaId)
        // the background as it is now: it may have been renamed, dimmed or
        // given another picture while this ran
        const now = qc.getQueryData<BackgroundDoc[]>(backgroundKeys.list)?.find((b) => b.id === p.backgroundId)
        const cfg = now && parseImageConfig(now.config_json)
        if (now && cfg?.mediaId === p.mediaId)
          await updateMut.mutateAsync({ id: now.id, name: now.name, engine: now.engine, configJSON: JSON.stringify({ ...cfg, mediaId: m.id }) })
        setSmall((s) => s.filter((x) => x.backgroundId !== p.backgroundId))
        done++
      }
      setNote(`Upscaled ${done} picture${done > 1 ? "s" : ""}. The original${done > 1 ? "s are" : " is"} still in Media.`)
    } catch (e) {
      setNote(`Couldn't upscale: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setUpscaling(false)
      qc.invalidateQueries({ queryKey: ["media", "list"] })
    }
  }

  async function addImages(paths: string[]) {
    const images = paths.filter(isImagePath)
    const skipped = paths.length - images.length
    const skippedNote = skipped ? `${skipped} file${skipped > 1 ? "s" : ""} skipped: only pictures can be backgrounds (PNG, JPG, GIF, WebP, BMP).` : ""
    setNote(skippedNote)
    if (!images.length) return
    setAdding(true)
    try {
      const media = await Media.ImportFiles(images)
      qc.invalidateQueries({ queryKey: ["media", "list"] })
      let added = 0
      const tooSmall: SmallPicture[] = []
      for (const m of media.filter((x) => x.type === "image")) {
        const bg = await createMut.mutateAsync({
          name: nameFromTitle(m.title),
          engine: IMAGE_ENGINE,
          configJSON: JSON.stringify({ mediaId: m.id, ...DEFAULT_IMAGE_CONFIG }),
        })
        added++
        const [w, h] = await pictureSize(m.id)
        if (isSmallPicture(w, h) && !/\.gif$/i.test(m.original_filename)) tooSmall.push({ backgroundId: bg.id, mediaId: m.id, w, h })
      }
      if (tooSmall.length) setSmall((s) => [...s, ...tooSmall])
      // stay on the grid: the new pictures show there, ready to drag onto the
      // schedule (click one to darken / blur it)
      if (added) setNote(`Added ${added} picture background${added > 1 ? "s" : ""}. Drag onto a schedule section or item to use it. ${skippedNote}`.trim())
    } catch (e) {
      setNote(`Couldn't add the picture: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setAdding(false)
    }
  }
  const addImagesRef = useRef(addImages)
  addImagesRef.current = addImages

  useEffect(() => {
    const off = Events.On("media:files-dropped", (event: { data?: { target_id?: string; paths?: string[] } }) => {
      const data = event?.data ?? {}
      if (data.target_id !== DROP_TARGET || !data.paths?.length) return
      void addImagesRef.current(data.paths)
    })
    return () => {
      off?.()
    }
  }, [])

  async function pickImages() {
    const picked = await openFilesSafe({
      Title: "Add picture backgrounds",
      AllowsMultipleSelection: true,
      CanChooseFiles: true,
      CanChooseDirectories: false,
      Filters: [{ DisplayName: "Images", Pattern: IMAGE_PATTERN }],
    })
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : []
    await addImages(paths)
  }

  const filtered = useMemo(() => {
    const list = backgrounds ?? []
    const needle = debounced.trim().toLowerCase()
    if (!needle) return list
    return list.filter((b) => b.name.toLowerCase().includes(needle))
  }, [backgrounds, debounced])

  if (isLoading) return <Empty>Loading…</Empty>

  return (
    <div
      data-file-drop-target={DROP_TARGET}
      className="relative h-full w-full overflow-y-auto p-3 [&.file-drop-target-active]:bg-foreground/5 [&.file-drop-target-active]:outline [&.file-drop-target-active]:outline-1 [&.file-drop-target-active]:-outline-offset-1 [&.file-drop-target-active]:outline-foreground/40"
    >
      {(adding || note) && (
        <div className="mb-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          {adding && <Loader2Icon className="size-3 animate-spin" />}
          {adding ? "Adding pictures…" : note}
        </div>
      )}
      {small.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-2 border border-border/50 bg-muted/40 px-2.5 py-2 text-[11px]">
          <span className="min-w-0 flex-1">
            {upscaling
              ? upscaleDetail || "Starting…"
              : `${small.length === 1 ? `This picture is small (${small[0].w}×${small[0].h})` : `${small.length} pictures are small`} and will look blurry on a big screen. Upscale with AI? Best done before a service.`}
          </span>
          {upscaling ? (
            <Loader2Icon className="size-3 animate-spin" />
          ) : (
            <>
              <Button size="sm" onClick={() => void upscaleSmall()}>
                Upscale
              </Button>
              <Button size="sm" variant="outline" onClick={() => setSmall([])}>
                Keep as is
              </Button>
            </>
          )}
        </div>
      )}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
        <AnimatePresence initial={false}>
          {filtered.map((b) => (
            <BackgroundTile
              key={b.id}
              background={b}
              shadowed={
                isDefaultBackgroundId(b.id) &&
                !!rows?.some((r) => r.id === b.id)
              }
              onOpen={() => onOpen(b)}
              onDelete={() => deleteMut.mutate(b.id)}
            />
          ))}
        </AnimatePresence>
        <AddTile
          label="Add background"
          sublabel="New"
          onClick={() =>
            createMut.mutate(
              {
                name: "Untitled background",
                engine: "gradflow",
                configJSON: JSON.stringify({
                  type: "silk",
                  color1: "#e0e0e0",
                  color2: "#0d0d0d",
                  color3: "#8c8c8c",
                  speed: 0.4,
                  scale: 1.2,
                  noise: 0.15,
                }),
              },
              { onSuccess: (created) => onOpen(created as BackgroundDoc) }
            )
          }
        />
        <AddTile
          label="Add picture"
          sublabel="Or drop images here"
          onClick={() => void pickImages()}
        />
      </div>
      {filtered.length === 0 && (
        <Empty>No matches.</Empty>
      )}
    </div>
  )
}

function BackgroundTile({
  background,
  shadowed,
  onOpen,
  onDelete,
}: {
  background: BackgroundDoc
  shadowed: boolean
  onOpen: () => void
  onDelete: () => void
}) {
  const isSeed = isDefaultBackgroundId(background.id)
  // Pristine seeds have no DB row — nothing to delete or restore.
  const deletable = !isSeed || shadowed

  const [pendingDelete, setPendingDelete] = useState(false)
  const tileRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!pendingDelete) return
    function handler(e: MouseEvent) {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (tileRef.current?.contains(target)) return
      setPendingDelete(false)
    }
    document.addEventListener("mousedown", handler)
    return () => document.removeEventListener("mousedown", handler)
  }, [pendingDelete])

  return (
    <motion.div
      ref={tileRef}
      layout
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ duration: 0.14, ease: [0.32, 0.72, 0, 1] }}
      className="group relative flex flex-col overflow-hidden border border-border/50 bg-background transition-colors hover:border-border"
    >
      <button
        type="button"
        onClick={onOpen}
        // Drag onto a schedule section or item to make it its background.
        {...libraryDragProps({ type: "background", id: background.id, label: background.name })}
        className="block text-left"
      >
        <div className="relative aspect-video w-full overflow-hidden bg-black">
          <BackgroundView
            background={{
              background_id: background.id,
              engine: background.engine,
              config_json: background.config_json,
            }}
          />
        </div>
      </button>
      <div className="flex items-center gap-1.5 border-t border-border/40 px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">
          {background.name}
        </span>
        {isSeed && (
          <span className="shrink-0 text-[9px] uppercase tracking-wider text-muted-foreground/60">
            {shadowed ? "Edited" : "Default"}
          </span>
        )}
      </div>
      {deletable && (
        <span
          role="button"
          aria-label={
            pendingDelete
              ? "Confirm"
              : isSeed
                ? "Restore default"
                : "Delete"
          }
          title={isSeed ? "Restore default" : "Delete"}
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation()
            if (pendingDelete) {
              onDelete()
              setPendingDelete(false)
            } else {
              setPendingDelete(true)
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault()
              e.stopPropagation()
              if (pendingDelete) {
                onDelete()
                setPendingDelete(false)
              } else {
                setPendingDelete(true)
              }
            }
          }}
          className={cn(
            "absolute right-1.5 top-1.5 grid size-6 cursor-pointer place-items-center transition-opacity",
            pendingDelete
              ? "bg-destructive text-destructive-foreground opacity-100"
              : "bg-background/70 text-muted-foreground backdrop-blur opacity-0 hover:bg-destructive/30 hover:text-destructive group-hover:opacity-100"
          )}
        >
          {pendingDelete ? (
            <XIcon className="size-3.5" />
          ) : isSeed ? (
            <RotateCcwIcon className="size-3.5" />
          ) : (
            <Trash2Icon className="size-3.5" />
          )}
        </span>
      )}
    </motion.div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid h-full place-items-center text-xs text-muted-foreground/40">
      {children}
    </div>
  )
}
