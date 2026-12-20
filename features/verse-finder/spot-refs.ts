// spotRefs finds Bible references in what the preacher said, in Russian or
// English, as speech recognition writes them: "Евангелие от Иоанна 3 глава
// 16 стих", "к Римлянам восьмая глава, двадцать восьмой стих",
// "1 Коринфянам 13:4-7", "John chapter 3 verse 16", "Psalm 23".
// Books come back as the DB's canonical names (bible_book.name).

export type SpottedRef = {
  book: string
  chapter: number
  verseStart?: number
  verseEnd?: number
  /** the words it was found in */
  said: string
}

// ---------- spoken numbers → digits ----------
const END = "(?:ья|ье|ьего|ьей|ьему|ьим|ьих|ь|й|ый|ий|ой|ая|яя|ое|ее|ого|его|ому|ему|ом|ем|ую|юю|ые|ых|и|я|ти|ью|ми|ух|ех|ёх|а)?"
const RU_NUMS: [string, number][] = [
  ["одиннадцат", 11], ["двенадцат", 12], ["тринадцат", 13], ["четырнадцат", 14], ["пятнадцат", 15],
  ["шестнадцат", 16], ["семнадцат", 17], ["восемнадцат", 18], ["девятнадцат", 19],
  ["двадцат", 20], ["тридцат", 30], ["сорок", 40], ["сороков", 40], ["пятьдесят", 50], ["пятидесят", 50],
  ["шестьдесят", 60], ["шестидесят", 60], ["семьдесят", 70], ["семидесят", 70], ["восемьдесят", 80],
  ["восьмидесят", 80], ["девяност", 90], ["девяносто", 90], ["сто", 100], ["сот", 100], ["сто", 100],
  ["десят", 10], ["перв", 1], ["один", 1], ["одн", 1], ["втор", 2], ["два", 2], ["две", 2], ["двух", 2],
  ["трет", 3], ["три", 3], ["трех", 3], ["трёх", 3], ["четвёрт", 4], ["четверт", 4], ["четыр", 4],
  ["пят", 5], ["шест", 6], ["седьм", 7], ["сем", 7], ["восьм", 8], ["восем", 8], ["девят", 9],
]
const EN_NUMS: Record<string, number> = {
  one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4, five: 5, fifth: 5,
  six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8, nine: 9, ninth: 9, ten: 10, tenth: 10,
  eleven: 11, eleventh: 11, twelve: 12, twelfth: 12, thirteen: 13, thirteenth: 13, fourteen: 14, fourteenth: 14,
  fifteen: 15, fifteenth: 15, sixteen: 16, sixteenth: 16, seventeen: 17, seventeenth: 17, eighteen: 18,
  eighteenth: 18, nineteen: 19, nineteenth: 19, twenty: 20, twentieth: 20, thirty: 30, thirtieth: 30,
  forty: 40, fortieth: 40, fifty: 50, fiftieth: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, hundredth: 100,
}

function wordNumber(w: string): number | null {
  if (w in EN_NUMS) return EN_NUMS[w]
  for (const [stem, n] of RU_NUMS) if (new RegExp(`^${stem}${END}$`).test(w)) return n
  return null
}

/** "двадцать восьмой" → "28", "one hundred nineteen" → "119"; other words untouched */
export function digitsFromWords(text: string): string {
  const parts = text.split(/(\s+|[,.;:!?—–-])/)
  const out: string[] = []
  let run: number[] = []
  let gap: string[] = []
  const flush = () => {
    if (run.length) {
      let total = 0
      let cur = 0
      for (const n of run) {
        if (n === 100) cur = (cur || 1) * 100
        else cur += n
      }
      total += cur
      out.push(String(total))
      run = []
    }
    out.push(...gap)
    gap = []
  }
  for (const p of parts) {
    if (!p) continue
    if (/^\s+$/.test(p) || p === "-") {
      if (run.length) gap.push(p)
      else out.push(p)
      continue
    }
    const n = wordNumber(p.toLowerCase())
    // only join numbers that can add up: 20 + 8, 100 + 19; "1 1" stays two numbers
    const last = run[run.length - 1]
    if (n !== null && (run.length === 0 || (n === 100 && last < 10) || (last >= 20 && last % 10 === 0 && n < last) || last === 100 || (last > 100 && n < 100))) {
      run.push(n)
      gap = []
      continue
    }
    if (n !== null) {
      flush()
      run.push(n)
      continue
    }
    if (p === "and" && run.length) continue // "one hundred and nineteen"
    flush()
    out.push(p)
  }
  flush()
  return out.join("")
}

// ---------- books ----------
// [canonical name, pattern]; numbered books take their number from the prefix
type Book = { name: string | ((n: number) => string | null); re: string; numbered?: boolean }
const W = "[а-яё]*"
const BOOKS: Book[] = [
  { name: "Lamentations", re: `плач${W}\\s+иереми${W}|lamentations` },
  { name: "Song of Solomon", re: `песн${W}\\s+песн${W}|song of (?:solomon|songs)` },
  { name: "Genesis", re: `бытие|бытия|бытии|genesis` },
  { name: "Exodus", re: `исход${W}|exodus` },
  { name: "Leviticus", re: `левит${W}|leviticus` },
  { name: "Numbers", re: `числ(?:а|ах)|numbers` },
  { name: "Deuteronomy", re: `второзакони${W}|deuteronomy` },
  { name: "Joshua", re: `иисус${W}\\s+навин${W}|навина|joshua` },
  { name: "Judges", re: `суд(?:ей|ьи|ьях)|judges` },
  { name: "Ruth", re: `руф${W}|ruth` },
  { name: (n) => ["I Samuel", "II Samuel", "I Kings", "II Kings"][n - 1] ?? null, re: `царств${W}`, numbered: true },
  { name: (n) => ["I Samuel", "II Samuel"][n - 1] ?? null, re: `samuel`, numbered: true },
  { name: (n) => ["I Kings", "II Kings"][n - 1] ?? null, re: `kings`, numbered: true },
  { name: (n) => ["I Chronicles", "II Chronicles"][n - 1] ?? null, re: `паралипоменон${W}|летопис${W}|chronicles`, numbered: true },
  { name: "Ezra", re: `ездр${W}|ezra` },
  { name: "Nehemiah", re: `неемии|неемия|nehemiah` },
  { name: "Esther", re: `есфир${W}|esther` },
  { name: "Job", re: `иова|иов|job` },
  { name: "Psalms", re: `псал${W}|psalms?` },
  { name: "Proverbs", re: `притч${W}|proverbs` },
  { name: "Ecclesiastes", re: `[еэ]кклесиаст${W}|[еэ]кклезиаст${W}|ecclesiastes` },
  { name: "Isaiah", re: `исаи${W}|isaiah` },
  { name: "Jeremiah", re: `иереми${W}|jeremiah` },
  { name: "Ezekiel", re: `и?езекиил${W}|ezekiel` },
  { name: "Daniel", re: `даниил${W}|daniel` },
  { name: "Hosea", re: `осии|осия|hosea` },
  { name: "Joel", re: `иоил${W}|joel` },
  { name: "Amos", re: `амос${W}|amos` },
  { name: "Obadiah", re: `авди${W}|obadiah` },
  { name: "Jonah", re: `ион(?:а|ы|е)|jonah` },
  { name: "Micah", re: `михе${W}|micah` },
  { name: "Nahum", re: `наум${W}|nahum` },
  { name: "Habakkuk", re: `аввакум${W}|habakkuk` },
  { name: "Zephaniah", re: `софони${W}|zephaniah` },
  { name: "Haggai", re: `агге${W}|haggai` },
  { name: "Zechariah", re: `захари${W}|zechariah` },
  { name: "Malachi", re: `малахи${W}|malachi` },
  { name: "Matthew", re: `матф?е${W}|матве${W}|matthew` },
  { name: "Mark", re: `марк${W}|mark` },
  { name: "Luke", re: `луки|лука|луке|luke` },
  { name: (n) => (n ? ["I John", "II John", "III John"][n - 1] ?? null : "John"), re: `иоанн${W}|john`, numbered: true },
  { name: "Acts", re: `деяни${W}|acts` },
  { name: "Romans", re: `римлян${W}|romans` },
  { name: (n) => ["I Corinthians", "II Corinthians"][(n || 1) - 1] ?? null, re: `коринфян${W}|corinthians`, numbered: true },
  { name: "Galatians", re: `галат${W}|galatians` },
  { name: "Ephesians", re: `[еэ]фесян${W}|ephesians` },
  { name: "Philippians", re: `филиппийц${W}|philippians` },
  { name: "Colossians", re: `колосс?ян${W}|colossians` },
  { name: (n) => ["I Thessalonians", "II Thessalonians"][(n || 1) - 1] ?? null, re: `фессалоникийц${W}|thessalonians`, numbered: true },
  { name: (n) => ["I Timothy", "II Timothy"][(n || 1) - 1] ?? null, re: `тимофе${W}|timothy`, numbered: true },
  { name: "Titus", re: `титу|тита|titus` },
  { name: "Philemon", re: `филимон${W}|philemon` },
  { name: "Hebrews", re: `евреям|евреев|hebrews` },
  { name: "James", re: `иакова|james` },
  { name: (n) => ["I Peter", "II Peter"][(n || 1) - 1] ?? null, re: `петра|peter`, numbered: true },
  { name: "Jude", re: `иуды|jude` },
  { name: "Revelation of John", re: `откровени${W}|апокалипсис${W}|revelation` },
]

const ORD = `(?:(1|2|3|4|i{1,3}|iv)\\s*)?`
const FILLER = `(?:(?:книг${W}|послани${W}|евангели${W}|the book of|book of|the gospel of|gospel of|the)\\s+)?(?:(?:от|к|ко|according to)\\s+)?`
const CH = `(?:глав${W}|chapter)`
const VS = `(?:стих${W}|verses?)`
const SEP = `[\\s,.:]*`
// "1 and 2" / "1 и 2": two verses read together, taken as a range
const RANGE = `(?:\\s*(?:-|–|—|по|до|through|to|and|и)\\s*(\\d{1,3}))?`

const romanOrDigit = (s?: string) => (!s ? 0 : /^\d$/.test(s) ? Number(s) : { i: 1, ii: 2, iii: 3, iv: 4 }[s] ?? 0)

const PATTERNS = BOOKS.map((b) => ({
  b,
  re: new RegExp(
    // ['’]?s: "Matthews chapter 7", "John's gospel 3" (said that way, or heard that way)
    `(?<![а-яёa-z])${ORD}${FILLER}(?:${b.re})(?:['’]?s)?(?![а-яёa-z])${SEP}(?:${CH}\\s*)?(\\d{1,3})(?!\\d)(?:\\s*${CH})?(?:${SEP}(?:${VS}\\s*)?(\\d{1,3})${RANGE}(?:\\s*${VS})?)?`,
    "gi"
  ),
}))

export function spotRefs(text: string): SpottedRef[] {
  const t = digitsFromWords(text.toLowerCase().replace(/ё/g, "е"))
  const out: (SpottedRef & { at: number })[] = []
  for (const { b, re } of PATTERNS) {
    re.lastIndex = 0
    for (let m = re.exec(t); m; m = re.exec(t)) {
      const [said, ord, ch, v1, v2] = m
      const n = romanOrDigit(ord)
      const name = typeof b.name === "function" ? b.name(n) : b.name
      if (!name) continue
      const chapter = Number(ch)
      if (!chapter || chapter > 150) continue
      const verseStart = v1 ? Number(v1) : undefined
      let verseEnd = v2 ? Number(v2) : verseStart
      if (verseStart && verseEnd && verseEnd < verseStart) verseEnd = verseStart
      // chapter-only mentions count only when the word "глава"/"chapter" was said, or for Psalms
      if (!verseStart && !new RegExp(CH, "i").test(said) && name !== "Psalms") continue
      out.push({ book: name, chapter, verseStart, verseEnd, said: said.trim(), at: m.index })
    }
  }
  // overlapping finds (e.g. "Плач Иеремии" also matches Jeremiah): keep the longest
  out.sort((a, b) => a.at - b.at || b.said.length - a.said.length)
  const kept: (SpottedRef & { at: number })[] = []
  for (const r of out) {
    const prev = kept[kept.length - 1]
    if (prev && r.at < prev.at + prev.said.length) continue
    kept.push(r)
  }
  return kept.map(({ at: _at, ...r }) => r)
}

/** "John 3:16-18" — the form the Bible search box understands */
export function refText(r: SpottedRef): string {
  return `${r.book} ${r.chapter}${r.verseStart ? `:${r.verseStart}${r.verseEnd && r.verseEnd !== r.verseStart ? `-${r.verseEnd}` : ""}` : ""}`
}

// ---------- highlighting ----------
// refMarks finds where a reference is being said in the words as written
// (before numbers become digits), so the transcript can highlight it while
// the preacher is still saying it: "к Галатам вторая глава", "глава 3 стих 16",
// "John chapter 3 verse 16". Returns [start, end) character ranges.
const NUM_WORD = `(?:${[...new Set(RU_NUMS.map(([s]) => s))].sort((a, b) => b.length - a.length).join("|")})${END}|${Object.keys(EN_NUMS).sort((a, b) => b.length - a.length).join("|")}`
const NUM = `(?:\\d{1,3}(?:-?(?:й|ый|ой|ий|я|е|ая|ое))?|(?:${NUM_WORD})(?![а-яёa-z]))`
const PIECE = `(?:${CH}|${VS}|${NUM}|(?:-|–|—|по|до|through|to|and|и)(?=\\s*(?:\\d|[а-яёa-z])))`
const BOOK_ANY = BOOKS.map((b) => `(?:${b.re})`).join("|")
const MARK = new RegExp(
  [
    // book name followed by chapter/verse words or numbers
    `(?:(?:\\d|i{1,3}|${NUM_WORD})\\s+)?${FILLER}(?:${BOOK_ANY})(?![а-яёa-z])(?:${SEP}${PIECE})+`,
    // "глава 3", "chapter three verse 16", "16 стих"
    `(?:${CH}|${VS})(?:${SEP}${PIECE})*${SEP}${NUM}(?:${SEP}${PIECE})*`,
    `${NUM}${SEP}(?:${CH}|${VS})(?:${SEP}${PIECE})*`,
  ]
    .map((p) => `(?<![а-яёa-z\\d])(?:${p})`)
    .join("|"),
  "gi"
)

export function refMarks(text: string): [number, number][] {
  const t = text.toLowerCase().replace(/ё/g, "е")
  if (t.length !== text.length) return [] // case folding changed lengths: ranges would be off
  const out: [number, number][] = []
  MARK.lastIndex = 0
  for (let m = MARK.exec(t); m; m = MARK.exec(t)) {
    if (!m[0]) {
      MARK.lastIndex++
      continue
    }
    let end = m.index + m[0].length
    while (end > m.index && /[\s,.:;-]/.test(t[end - 1])) end-- // no trailing commas or "and"
    const s = t.slice(m.index, end).replace(/\s+(?:and|и|to|по|до|through)$/, "")
    out.push([m.index, m.index + s.length])
  }
  return out
}
