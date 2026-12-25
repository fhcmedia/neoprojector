// Pure helper for lib/dropped-files.ts (no Wails runtime: unit-testable).

const EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "audio/mpeg": "mp3", "audio/wav": "wav",
  "application/pdf": "pdf",
}

/** a name with an extension (a picture from a browser can come without one) */
export function droppedName(name: string, type: string): string {
  const base = name.trim() || "picture"
  if (/\.[a-z0-9]{2,5}$/i.test(base)) return base
  const ext = EXT[type.toLowerCase()]
  return ext ? `${base}.${ext}` : base
}
