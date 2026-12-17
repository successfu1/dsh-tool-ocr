/**
 * Table cell re-read: crop each uncertain cell of a detected table, enlarge it,
 * and read it on its own.
 *
 * A table cell is the hardest thing on the page to read: it is small, it has no
 * sentence context, and the detector often merges it with the rule lines around
 * it. Reading the cell alone, enlarged, gives the recognizer one short line of
 * text and no neighbours to confuse it with. The pass is bounded twice — a
 * per-mode limit on the number of cells and a wall-clock budget — and it only
 * runs when a table was actually found, so prose pages pay nothing.
 *
 * The refined text replaces the words the cell was built from, so the whole
 * line model (page text, `boxes`, the Markdown table) stays consistent instead
 * of the table disagreeing with the text above it.
 */
import { abortError } from './errors.js'
import { cropRegion } from './image.js'
import { MARK_BELOW, linesFromRegions } from './lines.js'
import { acceptable } from './refine.js'
import { tableLayout } from './table.js'

/** How many cells are re-read concurrently. */
const CELL_CONCURRENCY = 3

/** Padding around the cell crop, as a share of its size. */
const CELL_PADDING = 0.12

/** Absolute cap for the upscaled cell width, to keep one call bounded. */
const CELL_MAX_WIDTH = 3_000

/** Smallest cell that is worth a crop, in pixels. */
const CELL_MIN_WIDTH = 8
const CELL_MIN_HEIGHT = 6

/**
 * Rebuild one line from its words: text, average confidence and the uncertain
 * words, using the same confidence policy `linesFromRegions` applies.
 *
 * @param line - line model object, updated in place.
 * @returns the same line.
 */
export function refreshLine(line) {
  const words = Array.isArray(line?.words) ? line.words : []
  if (words.length === 0) return line
  line.text = words.map(word => (word.uncertain ? `[[${word.text}]]` : word.text)).join(' ')
  line.confidence = Math.round(
    words.reduce((sum, word) => sum + (Number(word.confidence) || 0), 0) / words.length,
  )
  line.uncertain = words
    .filter(word => (Number(word.confidence) || 0) < MARK_BELOW)
    .map(word => word.text)
  return line
}

/**
 * The cells worth re-reading on one page, worst first.
 *
 * @param lines - final line model of the page.
 * @param below - confidence threshold from the accuracy profile.
 * @param limit - maximum number of cells.
 * @returns candidate cells with their line, bounded by the limit.
 */
export function cellCandidates(lines, below, limit) {
  if (!(limit > 0)) return []
  const layout = tableLayout(lines)
  if (layout === undefined) return []
  return layout.cells
    .filter(cell => (cell.confidence < below
      || (cell.members ?? []).some(word => word.uncertain === true))
      && cell.right - cell.x >= CELL_MIN_WIDTH
      && cell.height >= CELL_MIN_HEIGHT
      && cell.text.trim().length > 0)
    .sort((a, b) => a.confidence - b.confidence)
    .slice(0, limit)
}

/**
 * Replace the words of one cell with a single refined word.
 *
 * @returns whether the line model changed.
 */
export function replaceCellText(cell, { text, confidence }) {
  const line = cell.line
  const members = new Set(Array.isArray(cell.members) ? cell.members : [])
  if (line === undefined || members.size === 0) return false
  const firstIndex = line.words.findIndex(word => members.has(word))
  if (firstIndex < 0) return false
  const refined = {
    text,
    confidence,
    uncertain: confidence < MARK_BELOW,
    x: cell.x,
    y: cell.y,
    width: Math.max(1, cell.right - cell.x),
    height: cell.height,
  }
  const kept = []
  let position = 0
  line.words.forEach((word, index) => {
    if (members.has(word)) {
      if (index < firstIndex) position += 1
      return
    }
    kept.push(word)
  })
  kept.splice(position, 0, refined)
  line.words = kept
  cell.text = text
  cell.confidence = confidence
  cell.members = [refined]
  refreshLine(line)
  return true
}

/** Recover one cell from its enlarged crop, or undefined when not acceptable. */
async function recoverCell({ cell, pageBuffer, model, engine, signal }) {
  const width = Math.max(CELL_MIN_WIDTH, cell.right - cell.x)
  const crop = await cropRegion(
    pageBuffer,
    { x: cell.x, y: cell.y, width, height: cell.height },
    { padding: CELL_PADDING, targetWidth: Math.min(width * 3, CELL_MAX_WIDTH) },
  )
  const result = await engine.recognizeBuffer(crop.buffer, model, signal)
  const recovered = linesFromRegions(result.regions, { page: cell.line?.page })
  if (recovered.length === 0) return undefined
  const text = recovered.map(item => item.text).join(' ')
  const confidence = Math.round(
    recovered.reduce((sum, item) => sum + item.confidence, 0) / recovered.length,
  )
  if (!acceptable({ confidence: cell.confidence, text: cell.text }, text, confidence)) return undefined
  return { text, confidence }
}

/**
 * Re-read the uncertain cells of the page's table.
 *
 * @param options.lines - final line model of one page.
 * @param options.pageBuffer - the prepared page the lines were read from.
 * @param options.model - recognition model of the current accuracy mode.
 * @param options.engine - OCR engine.
 * @param options.profile - accuracy profile (`cellRetryBelow`, `cellRetryLimit`, `cellBudgetMs`).
 * @param options.signal - caller cancellation.
 * @returns the same line model (updated in place) plus counters.
 */
export async function refineTableCells({ lines, pageBuffer, model, engine, profile, signal }) {
  const below = Number(profile?.cellRetryBelow)
  const limit = Number(profile?.cellRetryLimit) || 0
  const stats = { retried: 0, replaced: 0 }
  if (!(below > 0) || limit <= 0) return { lines, ...stats }
  const candidates = cellCandidates(lines, below, limit)
  if (candidates.length === 0) return { lines, ...stats }
  const budget = Number(profile?.cellBudgetMs) || 0
  const deadline = budget > 0 ? Date.now() + budget : Infinity
  let cursor = 0
  const worker = async () => {
    while (cursor < candidates.length) {
      if (Date.now() > deadline) return
      const cell = candidates[cursor]
      cursor += 1
      if (cell === undefined) return
      if (signal?.aborted) throw abortError()
      stats.retried += 1
      try {
        const recovered = await recoverCell({ cell, pageBuffer, model, engine, signal })
        if (recovered !== undefined && replaceCellText(cell, recovered)) stats.replaced += 1
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        // A failed cell keeps the first-pass text: one bad crop never fails the page.
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CELL_CONCURRENCY, candidates.length) }, () => worker()),
  )
  return { lines, ...stats }
}
