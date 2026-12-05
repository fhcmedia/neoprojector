import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { LinkIcon, UnlinkIcon } from "lucide-react"
import { Service as DevLink } from "@/bindings/neoprojector/services/devlink"
import type { Status } from "@/bindings/neoprojector/services/devlink/models"

// DevConnection — Settings › AI Verse Finder › Developer connection. Type
// the 6-digit PIN the developer gives you; while connected they can run
// diagnostics on this computer (a fixed list: hardware, model files, the
// speech engine's output, logs) and watch the Live sermon. Nothing else.
// It stays paired across restarts until Disconnect is pressed here.

export function DevConnection() {
  const qc = useQueryClient()
  const st = useQuery({
    queryKey: ["devlink"],
    queryFn: () => DevLink.Status() as unknown as Promise<Status>,
    refetchInterval: 3000,
  })
  const [pin, setPin] = useState("")
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: ["devlink"] })
  const connect = async () => {
    setBusy(true)
    setErr("")
    try {
      await DevLink.Connect(pin.replace(/\D/g, ""))
      setPin("")
    } catch (e) {
      setErr(String((e as Error)?.message || e).replace(/^.*"message":"([^"]+)".*$/, "$1"))
    }
    setBusy(false)
    refresh()
  }
  const s = st.data
  return (
    <div className="space-y-2 py-3">
      <div className="text-xs font-medium">Developer connection</div>
      {s?.connected ? (
        <>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-500">
            <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" /> Connected to the developer
            {s.since ? ` since ${new Date(s.since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}
            {s.last ? ` · last check: ${s.last}` : ""}
          </div>
          <div className="text-[11px] text-muted-foreground">
            Stays connected, also after restarts, until you press Disconnect. The developer can run diagnostics here
            (hardware, AI model files, the speech engine, logs) and watch the Live sermon. Nothing else.
          </div>
          <button
            type="button"
            onClick={() => DevLink.Disconnect().then(refresh)}
            className="flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-3 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <UnlinkIcon className="size-3.5" /> Disconnect
          </button>
        </>
      ) : (
        <>
          <div className="text-[11px] text-muted-foreground">
            If the developer asks, type the 6-digit PIN they give you. Only for troubleshooting, outside a service.
          </div>
          <div className="flex items-center gap-2">
            <input
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
              onKeyDown={(e) => e.key === "Enter" && pin.length === 6 && connect()}
              inputMode="numeric"
              placeholder="PIN"
              className="h-8 w-28 rounded-md border border-border/50 bg-transparent px-2 text-center font-mono text-sm tracking-[0.3em]"
            />
            <button
              type="button"
              disabled={pin.length !== 6 || busy}
              onClick={connect}
              className="flex h-8 items-center gap-1.5 rounded-md border border-border/50 px-3 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              <LinkIcon className="size-3.5" /> {busy ? "Connecting…" : "Connect"}
            </button>
          </div>
          {err && <div className="text-[11px] text-destructive">{err}</div>}
        </>
      )}
    </div>
  )
}
