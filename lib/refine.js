/**
 * Targeted second passes.
 *
 * 1. Weak lines are cropped from the prepared page, upscaled, and recognized
 *    again — clean pages never pay for it, hard pages spend a few extra engine
 *    calls instead of a full second page pass.
 * 2. On Cyrillic pages, Latin-dominant lines are re-read with the Latin model:
 *    the Cyrillic model reads English but makes predictable mistakes, and a
 *    mixed Russian/English page is common.
 */
import { textSimilarity } from './consensus.js'
import { abortError } from './errors.js'
import { cropRegion } from './image.js'
import { linesFromRegions } from './lines.js'

/** How many weak lines are retried concurrently. */
const RETRY_CONCURRENCY = 3

/** Absolute cap for the upscaled crop width, to keep one call bounded. */
const RETRY_MAX_WIDTH = 3000

/** Share of Latin letters above which a line is re-read with the Latin model. */
const LATIN_LINE_SHARE = 0.8

/** Share of Latin letters a Latin re-read must produce to replace a line. */
const LATIN_ACCEPT_SHARE = 0.5

/** Acceptance rules shared by both passes: never trade clear text for a guess. */
export function acceptable(oldLine, text, confidence) {
  const gain = confidence - oldLine.confidence
  if (gain < 3) return false
  const similarity = textSimilarity(oldLine.text, text)
  if (similarity < 0.7 && gain < 10) return false
  if (text.length < Math.max(4, Math.round(oldLine.text.length * 0.75)) && gain < 10) return false
  return true
}

/** Share of letters that are Latin. */
function latinShare(text) {
  const letters = String(text ?? '').match(/\p{L}/gu) ?? []
  if (letters.length === 0) return 0
  const latin = letters.filter(letter => /[A-Za-z]/.test(letter)).length
  return latin / letters.length
}

/** Recover one line from an enlarged crop, or undefined when not acceptable. */
async function recover({ line, index, pageBuffer, model, engine, signal, scaleCap, accept }) {
  const crop = await cropRegion(
    pageBuffer,
    { x: line.x, y: line.y, width: line.width, height: line.height },
    {
      padding: 0.06,
      targetWidth: Math.min(line.width * (scaleCap || 3), RETRY_MAX_WIDTH),
    },
  )
  const result = await engine.recognizeBuffer(crop.buffer, model, signal)
  const recovered = linesFromRegions(result.regions, { page: line.page })
  if (recovered.length === 0) return undefined
  const text = recovered.map(item => item.text).join(' ')
  const confidence = Math.round(
    recovered.reduce((sum, item) => sum + item.confidence, 0) / recovered.length,
  )
  if (!accept(text, confidence)) return undefined
  const words = recovered
    .flatMap(item => item.words)
    .map(word => ({
      ...word,
      x: Math.round(crop.left + word.x / crop.scale),
      y: Math.round(crop.top + word.y / crop.scale),
      width: Math.round(word.width / crop.scale),
      height: Math.round(word.height / crop.scale),
    }))
  return {
    index,
    text,
    confidence,
    uncertain: recovered.flatMap(item => item.uncertain),
    words,
  }
}

/** Run one retry pass over a bounded set of candidate lines. */
async function runPass({ lines, candidates, pageBuffer, model, engine, signal, scaleCap, accept, stats, maxMs }) {
  const updated = [...lines]
  const deadline = maxMs > 0 ? Date.now() + maxMs : Infinity
  let cursor = 0
  const worker = async () => {
    while (cursor < candidates.length) {
      if (Date.now() > deadline) return
      const candidate = candidates[cursor]
      cursor += 1
      if (!candidate) return
      if (signal?.aborted) throw abortError()
      const { line, index } = candidate
      stats.retried += 1
      try {
        const recovered = await recover({
          line,
          index,
          pageBuffer,
          model,
          engine,
          signal,
          scaleCap,
          accept: (text, confidence) => accept(line, text, confidence),
        })
        if (!recovered) continue
        updated[recovered.index] = {
          ...line,
          text: recovered.text,
          confidence: recovered.confidence,
          uncertain: recovered.uncertain,
          words: recovered.words,
        }
        stats.replaced += 1
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        // A failed retry never fails the page: the first-pass line stays.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(RETRY_CONCURRENCY, candidates.length) }, () => worker()))
  return updated
}

/**
 * Re-recognize lines whose confidence is below the mode threshold.
 * @param options.lines - line model of the first pass.
 * @param options.pageBuffer - prepared page the lines belong to.
 * @param options.model - recognition model used for both passes.
 * @param options.engine - OCR engine.
 * @param options.profile - accuracy profile (retryBelow/retryLimit/retryScaleCap).
 * @param options.signal - caller cancellation.
 * @returns the updated line model plus retry counters.
 */
export async function refineLines({ lines, pageBuffer, model, engine, profile, signal }) {
  const below = profile?.retryBelow
  const limit = Number(profile?.retryLimit) || 0
  if (!below || limit <= 0) return { lines, retried: 0, replaced: 0 }
  const candidates = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.confidence < below && line.width > 4 && line.height > 4)
    .sort((a, b) => a.line.confidence - b.line.confidence)
    .slice(0, limit)
  if (candidates.length === 0) return { lines, retried: 0, replaced: 0 }
  const stats = { retried: 0, replaced: 0 }
  const updated = await runPass({
    lines,
    candidates,
    pageBuffer,
    model,
    engine,
    signal,
    scaleCap: profile.retryScaleCap,
    accept: acceptable,
    stats,
    maxMs: Number(profile.retryBudgetMs) || 0,
  })
  return { lines: updated, ...stats }
}

/**
 * Re-read Latin-dominant lines with the Latin model on a Cyrillic page.
 * @param options.lines - line model produced by the Cyrillic pass.
 * @param options.pageBuffer - prepared page.
 * @param options.model - Latin recognition model for the current accuracy mode.
 * @param options.limit - bound on re-read lines.
 * @param options.signal - caller cancellation.
 * @returns the updated line model plus counters.
 */
export async function routeScriptLines({ lines, pageBuffer, model, engine, limit, signal }) {
  const bound = Number(limit) || 0
  if (bound <= 0) return { lines, retried: 0, replaced: 0 }
  const candidates = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => latinShare(line.text) >= LATIN_LINE_SHARE
      && /[A-Za-z]{2}/.test(line.text)
      && line.width > 4
      && line.height > 4
      && line.confidence < 98)
    .sort((a, b) => a.line.confidence - b.line.confidence)
    .slice(0, bound)
  if (candidates.length === 0) return { lines, retried: 0, replaced: 0 }
  const stats = { retried: 0, replaced: 0 }
  const updated = await runPass({
    lines,
    candidates,
    pageBuffer,
    model,
    engine,
    signal,
    scaleCap: 2,
    accept: (line, text, confidence) => {
      if (latinShare(text) < LATIN_ACCEPT_SHARE) return false
      return acceptable(line, text, confidence)
    },
    stats,
    maxMs: 0,
  })
  return { lines: updated, retried: stats.retried, replaced: stats.replaced }
}
