import { useState } from "react"
import { EyeIcon, EyeOffIcon, LoaderIcon } from "lucide-react"
import { Input } from "@/components/input"
import { OptionSelect } from "@/components/option-select"
import {
  MODEL_OPTIONS,
  TOP_LANGUAGE_OPTIONS,
  readSongTranslationSettings,
  setSongTranslationSettings,
  translateLyrics,
  useSongTranslationSettings,
  type TopLanguage,
} from "@/lib/song-translation"

// SongTranslationPanel — Settings → Song translation. The Gemini API
// key, the model, and which language goes on top on screen. How the
// translation LOOKS is not a setting here: it's the tertiary box of the
// bound song template (Templates → "Song - Two Languages", duplicate or
// edit to restyle), picked per display under Settings → Displays.
export function SongTranslationPanel() {
  const settings = useSongTranslationSettings()
  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<
    { ok: boolean; text: string } | null
  >(null)

  async function runTest() {
    setTesting(true)
    setTestResult(null)
    try {
      const out = await translateLyrics(
        "Glory to God in the highest",
        "ru",
        readSongTranslationSettings()
      )
      setTestResult({ ok: true, text: `Working — “${out}”` })
    } catch (err) {
      setTestResult({ ok: false, text: (err as Error)?.message || "Failed." })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="divide-y divide-border/40">
      <div className="space-y-2 py-3">
        <div className="text-xs font-medium">Gemini API key</div>
        <div className="text-[11px] text-muted-foreground">
          Free key from Google AI Studio (aistudio.google.com/apikey). Stored
          only on this computer. Each song section then gets a “Translate to
          English / Russian” button.
        </div>
        <div className="flex items-center gap-1.5 pt-1">
          <Input
            type={showKey ? "text" : "password"}
            value={settings.apiKey}
            onChange={(e) => {
              setTestResult(null)
              setSongTranslationSettings({ apiKey: e.target.value.trim() })
            }}
            placeholder="Paste your key here"
            spellCheck={false}
            autoComplete="off"
            className="h-8 w-80 font-mono text-xs"
          />
          <button
            type="button"
            onClick={() => setShowKey((v) => !v)}
            aria-label={showKey ? "Hide key" : "Show key"}
            className="grid size-8 place-items-center rounded-md border border-border/50 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {showKey ? (
              <EyeOffIcon className="size-3.5" />
            ) : (
              <EyeIcon className="size-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={runTest}
            disabled={!settings.apiKey || testing}
            className="flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-3 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            {testing && <LoaderIcon className="size-3 animate-spin" />}
            Test
          </button>
        </div>
        {testResult && (
          <div
            className={
              testResult.ok
                ? "text-[11px] text-chart-2"
                : "text-[11px] text-destructive"
            }
          >
            {testResult.text}
          </div>
        )}
      </div>
      <Row
        label="Translation model"
        description="Gemini model used for translating. If it's unavailable or out of free quota, the others are tried automatically."
      >
        <OptionSelect
          value={settings.model}
          options={MODEL_OPTIONS}
          onChange={(v) => setSongTranslationSettings({ model: v })}
          ariaLabel="Translation model"
          className="w-64"
        />
      </Row>
      <Row
        label="Top language on screen"
        description="For translated songs: which language fills the top (primary) box. The other fills the translation (tertiary) box."
      >
        <OptionSelect
          value={settings.topLanguage}
          options={TOP_LANGUAGE_OPTIONS}
          onChange={(v) =>
            setSongTranslationSettings({ topLanguage: v as TopLanguage })
          }
          ariaLabel="Top language on screen"
          className="w-56"
        />
      </Row>
      <div className="space-y-1 py-3 text-[11px] text-muted-foreground">
        <div className="text-xs font-medium text-foreground">
          Showing both languages
        </div>
        <p>
          Under Displays, set a display's song template to “Song - Two
          Languages” or “Song - Lower Thirds Two Languages”. To change how the
          translation looks, open that template in Templates and edit the
          “Tertiary / Song translation” box (font, size, color, position) — the
          same way any template is edited.
        </p>
      </div>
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
          <div className="text-[11px] text-muted-foreground">{description}</div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}
