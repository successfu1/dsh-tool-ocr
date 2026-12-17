/**
 * Line model built from nbocr regions.
 *
 * nbocr reports one recognized region per detected text box (a line in prose, a
 * cell in a table). Regions are clustered into reading rows, sorted left to
 * right inside a row, and then filtered by the same confidence policy the tool
 * has always used:
 *  - regions below DROP_BELOW percent are noise and are removed;
 *  - regions between DROP_BELOW and MARK_BELOW are wrapped in [[...]];
 *  - lines whose average confidence is below LINE_DROP_BELOW, and lines where
 *    every region is uncertain, are illustration noise and are dropped;
 *  - punctuation and code symbols are kept as-is: the tool is also used to read
 *    source code.
 */

/** Confidence policy, in percent. */
export const DROP_BELOW = 40
export const MARK_BELOW = 60
export const LINE_DROP_BELOW = 45

/** Cap for the `boxes` section. */
export const MAX_BLOCKS = 400

/** Convert a 0..1 confidence to whole percent; tolerates percent input. */
export function toPercent(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  const percent = number <= 1 ? number * 100 : number
  return Math.max(0, Math.min(100, Math.round(percent)))
}

/** Bounding box of one recognized region. */
function regionBox(region) {
  const box = region?.bbox ?? region?.box ?? {}
  return {
    x: Number(box.x) || 0,
    y: Number(box.y) || 0,
    width: Number(box.width) || 0,
    height: Number(box.height) || 0,
  }
}

/** Turn the retained regions of one row into a line, or undefined when it is noise. */
function buildLine(items, page) {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  const words = []
  const uncertain = []
  for (const item of items) {
    const confidence = item.confidence
    if (confidence < DROP_BELOW) continue
    if (item.x < left) left = item.x
    if (item.y < top) top = item.y
    if (item.x + item.width > right) right = item.x + item.width
    if (item.y + item.height > bottom) bottom = item.y + item.height
    const isUncertain = confidence < MARK_BELOW
    if (isUncertain) uncertain.push(item.text)
    words.push({ ...item, uncertain: isUncertain })
  }
  if (words.length === 0) return undefined
  const average = Math.round(words.reduce((sum, word) => sum + word.confidence, 0) / words.length)
  if (average < LINE_DROP_BELOW) return undefined
  if (words.every(word => word.uncertain)) return undefined
  return {
    page: Number.isFinite(page) ? page : 1,
    text: words.map(word => (word.uncertain ? `[[${word.text}]]` : word.text)).join(' '),
    confidence: average,
    x: left === Infinity ? 0 : Math.round(left),
    y: top === Infinity ? 0 : Math.round(top),
    width: right === -Infinity ? 0 : Math.round(right - left),
    height: bottom === -Infinity ? 0 : Math.round(bottom - top),
    uncertain,
    words,
  }
}

/**
 * Cluster recognized regions into reading rows and build the line model.
 * @param regions - nbocr results (`text`, `confidence`, `bbox`).
 * @param options - `page` number for the resulting lines.
 * @returns lines with text, geometry, confidence and word detail.
 */
export function linesFromRegions(regions, options = {}) {
  const page = options.page
  const items = []
  for (const region of regions ?? []) {
    const text = String(region?.text ?? '').trim()
    if (!text) continue
    const box = regionBox(region)
    items.push({
      text,
      confidence: toPercent(region?.confidence),
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
    })
  }
  if (items.length === 0) return []
  const heights = items.map(item => item.height).filter(height => height > 0).sort((a, b) => a - b)
  const medianHeight = heights[Math.floor(heights.length / 2)] ?? 0
  const tolerance = Math.max(8, medianHeight * 0.6)
  const rows = []
  for (const item of [...items].sort((a, b) => (a.y + a.height / 2) - (b.y + b.height / 2) || a.x - b.x)) {
    const center = item.y + item.height / 2
    const row = rows.find(candidate => Math.abs(candidate.center - center) <= tolerance)
    if (row) {
      row.items.push(item)
      row.center = row.items.reduce((sum, member) => sum + member.y + member.height / 2, 0) / row.items.length
    } else {
      rows.push({ center, items: [item] })
    }
  }
  rows.sort((a, b) => a.center - b.center)
  const lines = []
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x)
    const line = buildLine(row.items, page)
    if (line) lines.push(line)
  }
  return lines
}

/** Plain text of the line model, one line per line. */
export function textFromLines(lines) {
  return (lines ?? []).map(line => line.text).join('\n')
}

/** Compact geometry blocks for the `boxes` section. */
export function blocksFromLines(lines, limit = MAX_BLOCKS) {
  return (lines ?? []).slice(0, limit).map(line => ({
    page: line.page,
    text: line.text,
    confidence: line.confidence,
    x: line.x,
    y: line.y,
    w: line.width,
    h: line.height,
  }))
}
