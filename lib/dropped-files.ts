import { Service as Media } from "@/bindings/neoprojector/services/media"
import { droppedName } from "@/lib/dropped-name"

// Windows: Wails hands a file drop to Go through WebView2's
// postMessageWithAdditionalObjects, which throws for a File that isn't a
// file on disk: a picture dragged out of a web browser, Photos, WhatsApp, a
// zip, or an online-only OneDrive file ("additional File object is not a
// file on the disk"). The drop then did nothing. This catches that, reads
// the files here, has Go save them, and reports them as the same
// "media:files-dropped" event, so every drop zone takes them.

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ""
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** the drop target id Go would report (main.go dropTargetID) */
function targetAt(x: number, y: number): string {
  const el = document.elementFromPoint(x, y)?.closest("[data-file-drop-target]")
  return el?.getAttribute("data-file-drop-target") || el?.id || ""
}

async function dropFromMemory(x: number, y: number, files: File[]) {
  const target = targetAt(x, y)
  const paths: string[] = []
  for (const f of files) {
    try {
      paths.push(await Media.SaveDropped(droppedName(f.name, f.type), toBase64(await f.arrayBuffer())))
    } catch (e) {
      console.error("drop: couldn't save", f.name, e)
    }
  }
  if (paths.length) await Media.DropFiles(target, paths)
}

type WebView = { postMessageWithAdditionalObjects?: (msg: string, objs: unknown) => void }

export function installDroppedFiles() {
  const wv = (window as unknown as { chrome?: { webview?: WebView } }).chrome?.webview
  const post = wv?.postMessageWithAdditionalObjects
  if (!wv || !post) return
  wv.postMessageWithAdditionalObjects = (msg: string, objs: unknown) => {
    try {
      post.call(wv, msg, objs)
    } catch (e) {
      const m = /^file:drop:(-?[\d.]+):(-?[\d.]+)$/.exec(String(msg))
      if (!m) throw e
      void dropFromMemory(Number(m[1]), Number(m[2]), Array.from(objs as ArrayLike<File>))
    }
  }
}
