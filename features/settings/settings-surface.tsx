import { useEffect, useMemo, useState } from "react"
import { Events } from "@wailsio/runtime"
import { Button } from "@/components/button"
import { Service as Presentations } from "@/bindings/neoprojector/services/presentations"
import { errorText } from "@/features/presentations/import-flow"
import { convertDetail } from "@/features/presentations/deck-import-text"
import * as AppService from "@/bindings/neoprojector/app"
import type { AppInfo } from "@/bindings/neoprojector/models"
import { useStartupNoticeSetting } from "@/features/whats-new/startup-notice"
import { StageDisplayCard } from "@/features/stage/stage-display"
import { InstantUpdateToggle } from "@/features/live/instant-update"
import { OptionSelect } from "@/components/option-select"
import {
  setTransitionMs,
  TRANSITION_PRESETS,
  useTransitionMs,
} from "@/lib/transition-speed"
import { MEDIA_FIT_OPTIONS, setMediaFit, useMediaFit, type MediaFit } from "@/lib/media-fit"
import { MAX_SHRINK, setShrink, useShrink } from "@/lib/screen-edges"
import { useDisplays } from "@/features/displays/api"
import { MinusIcon, PlusIcon } from "lucide-react"
import { Switch } from "@/components/switch"
import { Input } from "@/components/input"
import { useUiScale } from "@/hooks/use-ui-scale"
import { useAnimations } from "@/hooks/use-animations"
import { useVimMode } from "@/hooks/use-vim-mode"
import { useLibraryAutoCollapse } from "@/hooks/use-library-auto-collapse"
import {
  resolveServiceName,
  useServiceNameFormat,
  TOKEN_SPECS,
} from "@/hooks/use-service-name-format"
import { DisplaySettings } from "@/features/displays/display-pane"
import { RestoreDefaultsPanel } from "@/features/settings/restore-defaults"
import { SongTranslationPanel } from "@/features/settings/song-translation-panel"
import {
  useVerseFinderSupported,
  VerseFinderPanel,
} from "@/features/settings/verse-finder-panel"
import {
  useBypassDisplayCheck,
  useSetBypassDisplayCheck,
} from "@/features/displays/api"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Service as Bible } from "@/bindings/neoprojector/services/bible"
import type { Bible as BibleTranslation } from "@/bindings/neoprojector/database"
import { useBibleTranslations } from "@/hooks/use-bible-translations"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/dropdown-menu"
import { cn } from "@/lib/utils"

// SettingsSurface renders all settings as ONE scrollable column in the
// Show pane — no sidebar, no sub-navigation, no separate page. The
// schedule, displays preview, and library stay visible around it.
// Order: General, Output, Displays, Bibles, Song translation, AI Verse Finder.
export function SettingsSurface({ onClose }: { onClose: () => void }) {
  // Windows only for now: the Mac and Linux builds never show the section
  const verseFinder = useVerseFinderSupported()
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-10 px-8 py-6">
        <div className="flex items-center justify-between">
          <h1 className="text-sm font-medium tracking-tight">Settings</h1>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            Close (Esc)
          </button>
        </div>
        <section className="space-y-4">
          <SectionHeader title="General" description="Look and feel." />
          <GeneralPanel />
        </section>
        <section className="space-y-4">
          <SectionHeader title="Output" description="Go Live behavior." />
          <OutputPanel />
        </section>
        <section className="space-y-4">
          <SectionHeader
            title="Displays"
            description="Configured outputs and their template bindings."
          />
          <DisplaySettings />
        </section>
        <section className="space-y-4">
          <SectionHeader
            title="Bibles"
            description="Pick which translations fill the slots in multi-translation templates."
          />
          <BiblesPanel />
        </section>
        <section className="space-y-4">
          <SectionHeader
            title="Song translation"
            description="Translate song sections between Russian and English with Google Gemini, and show both languages on screen."
          />
          <SongTranslationPanel />
        </section>
        {verseFinder && (
          <section className="space-y-4">
            <SectionHeader
              title="AI Verse Finder"
              description="Local AI that listens to the sermon and suggests Bible verses for you to approve. Runs on this computer only; nothing is sent online."
            />
            <VerseFinderPanel />
          </section>
        )}
        <section className="space-y-4">
          <SectionHeader
            title="Library defaults"
            description="Built-in templates, overlays, and backgrounds you've edited. Restore returns one (or all) to its shipped state."
          />
          <RestoreDefaultsPanel />
        </section>
      </div>
    </div>
  )
}

function SectionHeader({
  title,
  description,
}: {
  title: string
  description: string
}) {
  return (
    <div className="border-b border-border/50 pb-4">
      <h2 className="text-sm font-medium tracking-tight">{title}</h2>
      <p className="mt-1 text-xs text-muted-foreground">{description}</p>
    </div>
  )
}

function Row({
  label,
  description,
  children,
}: {
  label: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div className="space-y-0.5">
        <div className="text-xs font-medium">{label}</div>
        {description && (
          <div className="text-[11px] text-muted-foreground">
            {description}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function UiScaleStepper() {
  const { scale, increment, decrement, min, max } = useUiScale()
  const pct = Math.round(scale * 100)
  const btn =
    "grid size-6 place-items-center border border-border/50 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        aria-label="Decrease UI scale"
        onClick={decrement}
        disabled={scale <= min}
        className={btn}
      >
        <MinusIcon className="size-3" />
      </button>
      <span className="w-11 text-center text-xs tabular-nums">{pct}%</span>
      <button
        type="button"
        aria-label="Increase UI scale"
        onClick={increment}
        disabled={scale >= max}
        className={btn}
      >
        <PlusIcon className="size-3" />
      </button>
    </div>
  )
}

function AnimationsToggle() {
  const { enabled, setEnabled } = useAnimations()
  return (
    <Switch
      checked={enabled}
      onCheckedChange={setEnabled}
      aria-label="Toggle UI animations"
    />
  )
}

function LibraryAutoCollapseToggle() {
  const { enabled, setEnabled } = useLibraryAutoCollapse()
  return (
    <Switch
      checked={enabled}
      onCheckedChange={setEnabled}
      aria-label="Toggle library auto-collapse"
    />
  )
}

function VimModeToggle() {
  const { enabled, setEnabled } = useVimMode()
  return (
    <Switch
      checked={enabled}
      onCheckedChange={setEnabled}
      aria-label="Toggle vim navigation"
    />
  )
}

function ServiceNameFormatField() {
  const { format, setFormat } = useServiceNameFormat()
  const preview = useMemo(() => resolveServiceName(format), [format])
  return (
    <div className="space-y-2">
      <Input
        value={format}
        onChange={(e) => setFormat(e.target.value)}
        spellCheck={false}
        className="h-8 w-72 text-xs"
      />
      <div className="text-[11px] text-muted-foreground">
        Preview: <span className="font-medium text-foreground">{preview}</span>
      </div>
      <div className="flex flex-wrap gap-1.5 pt-1">
        {TOKEN_SPECS.map((t) => (
          <button
            key={t.token}
            type="button"
            onClick={() => setFormat((format ? format + " " : "") + t.token)}
            title={`${t.label} — e.g. ${t.example}`}
            className="rounded border border-border/50 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:border-border hover:text-foreground"
          >
            {t.token}
          </button>
        ))}
      </div>
    </div>
  )
}

function GeneralPanel() {
  return (
    <div className="divide-y divide-border/40">
      <Row
        label="UI scale"
        description="Size of the operator interface on this machine. Cmd/Ctrl +/− also work; the audience output is never affected."
      >
        <UiScaleStepper />
      </Row>
      <Row
        label="UI animations"
        description="Subtle motion across the app. Disable for an instant, static interface."
      >
        <AnimationsToggle />
      </Row>
      <Row
        label="Vim navigation"
        description="Adds j/k for next/prev slide on top of the arrow keys. Esc still clears the live output either way."
      >
        <VimModeToggle />
      </Row>
      <Row
        label="Auto-collapse library"
        description="While presenting bible from the show pane with the Bible tab open, slide the library down to just its tabs (it's redundant then). Click any tab to bring it back."
      >
        <LibraryAutoCollapseToggle />
      </Row>
      <div className="space-y-2 py-3">
        <div className="text-xs font-medium">Service name format</div>
        <div className="text-[11px] text-muted-foreground">
          Used when creating a new service. Click a token to insert it.
        </div>
        <div className="pt-1">
          <ServiceNameFormatField />
        </div>
      </div>
      <Row
        label="Startup notification"
        description="Each time the app opens, show which version is running — and, after an update, what changed."
      >
        <StartupNoticeToggle />
      </Row>
      <Row
        label="Instant updates"
        description="Install a new version as soon as it's pushed, while the app is running, without waiting for a restart. What's on the screens stays up: the new version opens behind the scenes, picks up the same song, verse or slide, and takes over."
      >
        <InstantUpdateToggle />
      </Row>
      <Row
        label="Version"
        description="This build. Updates install automatically when the app opens, whenever a new version has been pushed to GitHub (dev builds never update)."
      >
        <VersionInfo />
      </Row>
    </div>
  )
}

function OutputPanel() {
  const { data: bypass = false } = useBypassDisplayCheck()
  const setMut = useSetBypassDisplayCheck()

  return (
    <div className="divide-y divide-border/40">
      <Row
        label="Bypass display check"
        description="Allow Go Live even when no displays are enabled or bound to a monitor. Useful for testing on single-screen machines."
      >
        <Switch
          checked={bypass}
          onCheckedChange={(v) => setMut.mutate(v)}
          aria-label="Bypass display requirement"
        />
      </Row>
      <Row
        label="Transition speed"
        description="How long slides, images and videos take to change on every screen. “Each template's own” keeps each template's and presentation's timing; the others apply one speed everywhere (the style — fade, slide… — stays)."
      >
        <TransitionSpeedSelect />
      </Row>
      <Row
        label="Picture fit"
        description="How every picture fills the screen (photos, picture slides, presentation pages, template pictures). “Stretch” shows the whole photo edge to edge with no black bars (a photo whose shape differs from the screen is stretched to fit). “Keep the picture's shape” never stretches, so black bars appear. “Fill the screen” has no bars but crops the edges. Videos are never stretched."
      >
        <MediaFitSelect />
      </Row>
      <ScreenEdges />
      <PowerPointSupport />
      <div className="py-3">
        <StageDisplayCard />
      </div>
    </div>
  )
}

// BiblesPanel: pick primary / secondary / tertiary translations. The
// primary always renders; secondary/tertiary are optional and only
// fill their slots when the bound template has matching boxes.
function BiblesPanel() {
  const { data: bibles, isLoading } = useQuery({
    queryKey: ["bible", "list"],
    queryFn: () =>
      Bible.ListBibles() as unknown as Promise<BibleTranslation[]>,
  })
  const {
    state,
    setPrimary,
    setSecondary,
    setTertiary,
    setNextVersePreview,
  } = useBibleTranslations()

  if (isLoading) {
    return (
      <div className="py-3 text-[11px] text-muted-foreground">Loading…</div>
    )
  }
  const options = bibles ?? []
  return (
    <div className="divide-y divide-border/40">
      <TranslationRow
        label="Primary"
        description="Default for picker and the primary slot in templates."
        value={state.primary}
        options={options}
        onChange={(v) => v && setPrimary(v)}
        clearable={false}
      />
      <TranslationRow
        label="Secondary"
        description="Fills the second slot in 'Two Translations' / 'Three Translations' templates."
        value={state.secondary}
        options={options}
        onChange={setSecondary}
        clearable
      />
      <TranslationRow
        label="Tertiary"
        description="Fills the third slot in 'Three Translations' templates."
        value={state.tertiary}
        options={options}
        onChange={setTertiary}
        clearable
      />
      <Row
        label="Next-verse preview"
        description="In the Show pane, show a dimmed preview of the verse just past the selected range so you can read ahead before advancing into it."
      >
        <Switch
          checked={state.nextVersePreview}
          onCheckedChange={setNextVersePreview}
          aria-label="Toggle next-verse preview"
        />
      </Row>
    </div>
  )
}

function TranslationRow({
  label,
  description,
  value,
  options,
  onChange,
  clearable,
}: {
  label: string
  description: string
  value: string | null
  options: BibleTranslation[]
  onChange: (translation: string | null) => void
  clearable: boolean
}) {
  const current = options.find((b) => b.translation === value)
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div className="space-y-0.5">
        <div className="text-xs font-medium">{label}</div>
        <div className="text-[11px] text-muted-foreground">{description}</div>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              "flex h-8 min-w-[180px] shrink-0 items-center justify-between gap-2 rounded-md border border-border/50 px-3 text-xs transition-colors hover:bg-muted",
              current ? "text-foreground" : "text-muted-foreground/60"
            )}
          >
            <span className="truncate">
              {current ? current.name : "None"}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground/50">
              {current?.translation ?? ""}
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={4} className="min-w-[220px]">
          {clearable && (
            <>
              <DropdownMenuItem
                onSelect={() => onChange(null)}
                className={cn(value === null && "font-medium")}
              >
                None
              </DropdownMenuItem>
              {options.length > 0 && <DropdownMenuSeparator />}
            </>
          )}
          {options.map((b) => (
            <DropdownMenuItem
              key={b.translation}
              onSelect={() => onChange(b.translation)}
              className={cn(value === b.translation && "font-medium")}
            >
              <span className="flex-1 truncate">{b.name}</span>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground/60">
                {b.translation}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

// VersionInfo shows the running build and its update channel — the quick
// way to tell what a given church PC is actually running.
function TransitionSpeedSelect() {
  const ms = useTransitionMs()
  return (
    <OptionSelect
      value={ms === null ? "default" : String(ms)}
      options={TRANSITION_PRESETS}
      onChange={(v) => setTransitionMs(v === "default" ? null : Number(v))}
      ariaLabel="Transition speed"
      className="w-56"
    />
  )
}

// PowerPoint import on a PC without Microsoft PowerPoint goes through
// LibreOffice, fetched once (~360 MB) and set up on first use. This does
// that ahead of time, only when clicked (never during a service).
function PowerPointSupport() {
  const qc = useQueryClient()
  const { data: info } = useQuery({
    queryKey: ["presentations", "converter"],
    queryFn: () => Presentations.ConverterStatus() as unknown as Promise<{ windows: boolean; ready: boolean }>,
  })
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState("")
  const [error, setError] = useState("")
  useEffect(() => {
    const off = Events.On("deck:progress", (e: { data?: { path: string; stage: string; pct: number } }) => {
      const d = e?.data
      if (d?.path === "converter") setDetail(convertDetail(d.stage, d.pct))
    })
    return () => {
      off?.()
    }
  }, [])
  async function prepare() {
    setBusy(true)
    setError("")
    setDetail("Starting…")
    try {
      await Presentations.PrepareConverter()
      qc.invalidateQueries({ queryKey: ["presentations", "converter"] })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
      setDetail("")
    }
  }
  return (
    <div className="flex items-start justify-between gap-6 py-3">
      <div className="space-y-0.5">
        <div className="text-xs font-medium">PowerPoint import</div>
        <div className="text-[11px] text-muted-foreground">
          Without Microsoft PowerPoint on this computer, PowerPoint files are converted with LibreOffice. The first
          time it downloads it (about 360 MB) and sets it up, which takes a few minutes. Do it here ahead of time
          (not during a service) so imports start right away.
        </div>
        {busy && <div className="text-[11px] text-foreground">{detail}</div>}
        {error && <div className="text-[11px] text-destructive">{error}</div>}
      </div>
      <div className="shrink-0">
        {info?.ready ? (
          <span className="text-[11px] text-emerald-600 dark:text-emerald-400">Ready</span>
        ) : (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void prepare()}>
            {busy ? "Getting ready…" : "Get PowerPoint support"}
          </Button>
        )}
      </div>
    </div>
  )
}

// Screen edges: per screen, shrink the picture when the projector / TV
// cuts its edges off (overscan). See lib/screen-edges.ts.
function ScreenEdges() {
  const { data: displays } = useDisplays()
  const list = (displays ?? []).filter((d) => d.enabled !== 0)
  return (
    <div className="space-y-2 py-3">
      <div className="space-y-0.5">
        <div className="text-xs font-medium">Screen edges</div>
        <div className="text-[11px] text-muted-foreground">
          If a projector or TV cuts off the edges of everything (text and pictures too), it's zooming the picture in
          (overscan). Make that screen's picture smaller until all four edges show; it updates live.
        </div>
      </div>
      {list.length === 0 && <div className="text-[11px] text-muted-foreground">No screens set up yet.</div>}
      {list.map((d) => (
        <ScreenEdgeRow key={d.id} id={d.id} name={d.name} />
      ))}
    </div>
  )
}

function ScreenEdgeRow({ id, name }: { id: number; name: string }) {
  const shrink = useShrink(id)
  return (
    <label className="flex items-center gap-3 text-[11px]">
      <span className="w-32 truncate font-medium">{name}</span>
      <input
        type="range"
        min={0}
        max={MAX_SHRINK}
        step={1}
        value={shrink}
        onChange={(e) => setShrink(id, Number(e.target.value))}
        aria-label={`Shrink ${name}`}
        className="flex-1"
      />
      <span className="w-20 text-right text-muted-foreground">{shrink ? `${shrink}% smaller` : "Full size"}</span>
    </label>
  )
}

function MediaFitSelect() {
  const fit = useMediaFit()
  return (
    <OptionSelect
      value={fit}
      options={MEDIA_FIT_OPTIONS}
      onChange={(v) => setMediaFit(v as MediaFit)}
      ariaLabel="Picture fit"
      className="w-56"
    />
  )
}

function StartupNoticeToggle() {
  const { enabled, setEnabled } = useStartupNoticeSetting()
  return (
    <Switch
      checked={enabled}
      onCheckedChange={setEnabled}
      aria-label="Toggle startup notification"
    />
  )
}

function VersionInfo() {
  const { data } = useQuery({
    queryKey: ["app", "info"],
    queryFn: () => AppService.Info() as unknown as Promise<AppInfo>,
    staleTime: Infinity,
  })
  if (!data) return null
  const channel =
    data.channel === "dev"
      ? "dev build · no auto-update"
      : data.channel === "beta"
        ? "beta · moves to stable at next update"
        : "stable · auto-updates when the app opens"
  return (
    <div className="flex flex-col items-end gap-0.5 text-right">
      <span className="font-mono text-xs text-foreground">{data.version}</span>
      <span className="text-[10px] text-muted-foreground">{channel}</span>
    </div>
  )
}
