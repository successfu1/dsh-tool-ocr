/**
 * Auto-orientation: decide whether a page is sideways or upside down, and how
 * much to turn it.
 *
 * A phone photo of a document, a fax header, or a page scanned landscape is a
 * common input, and every later stage — language detection, line clustering,
 * table geometry, the `region` crop — assumes an upright page. The question is
 * split into two stages, because they have very different costs and very
 * different witnesses:
 *
 * 1. **Axis** (`detectAxis`) comes from the row projection alone, with no
 *    recognition at all: upright text lines give a strong horizontal
 *    projection, a quarter-turned page gives it along its columns. It answers
 *    "is the text horizontal?" but not "is it right side up?".
 * 2. **Direction** (`detectDirection`) compares two recognition probes of the
 *    same band, one as delivered and one turned 180°. This is the only part
 *    that needs the engine: two concurrent calls, about one call's latency.
 *
 * Two details keep the comparison honest:
 *
 * - The band is cropped *after* the axis is settled, so both probes read the
 *   same physical part of the page in the same frame; comparing different
 *   regions would compare how much text they hold instead of which way it runs.
 * - The caller chooses the probe model. On a page that was already upright the
 *   cheap Latin model is enough: both readings cover the same band, so a
 *   lookalike transliteration bias cancels out. A page that had to be turned a
 *   quarter first may hold Cyrillic, where the Latin model produces confident
 *   garbage in both directions, so the caller passes a script-appropriate model
 *   for that rarer case.
 */
import { cropTopShare, rotateBuffer, rowProjectionScore, shrinkForProbe } from './image.js'
import { DROP_BELOW } from './lines.js'

/** Width of the working probe, in pixels: big enough to read a line, small
 * enough that turning it costs nothing. */
const PROBE_WIDTH = 420

/** Share of the probe's height a direction probe reads. */
const PROBE_TOP_SHARE = 0.45

/** Characters of one line that count toward its probe score. */
const SCORE_MAX_CHARS = 24

/** Score a direction must beat its inverse by to replace the default. */
const DIRECTION_MARGIN = 1.15

/** Projection ratio that turns a quarter-turned page into a landscape reading. */
const AXIS_MARGIN = 1.05

/**
 * Which axis the page's text runs along.
 *
 * @param options.buffer - the prepared page, upright by EXIF.
 * @param options.probe - an already downscaled copy, to avoid measuring twice.
 * @returns whether the page must be turned a quarter to make its lines horizontal.
 */
export async function detectAxis({ buffer, probe }) {
  const small = probe ?? await shrinkForProbe(buffer, PROBE_WIDTH)
  const portrait = await rowProjectionScore(small)
  const landscape = await rowProjectionScore(await rotateBuffer(small, 90))
  const upright = Number(portrait) || 0
  const turned = Number(landscape) || 0
  // A page with no readable geometry keeps its delivered orientation.
  if (upright === 0 && turned === 0) return { landscape: false, projection: { portrait: 0, landscape: 0 } }
  return {
    landscape: turned > upright * AXIS_MARGIN,
    projection: {
      portrait: Math.round(upright * 100) / 100,
      landscape: Math.round(turned * 100) / 100,
    },
  }
}

/**
 * How much readable text one probe produced, weighted by confidence.
 *
 * @param result - `{ regions }` from one recognition.
 * @returns the score; 0 when nothing usable was read.
 */
export function probeScore(result) {
  const regions = Array.isArray(result?.regions) ? result.regions : []
  let score = 0
  for (const region of regions) {
    const text = String(region?.text ?? '').trim()
    if (text.length === 0) continue
    const raw = Number(region?.confidence) || 0
    const confidence = raw <= 1 ? raw * 100 : raw
    if (confidence < DROP_BELOW) continue
    score += (confidence / 100) * Math.min(text.length, SCORE_MAX_CHARS)
  }
  return score
}

/**
 * Pick between the delivered page and its half-turn.
 *
 * @param upright - score of the page as prepared.
 * @param flipped - score of the same band turned 180°.
 * @returns 0 to keep the page, 180 to turn it.
 */
export function pickDirection(upright, flipped) {
  const first = Number(upright) || 0
  const second = Number(flipped) || 0
  if (second > first * DIRECTION_MARGIN) return 180
  return 0
}

/**
 * Decide whether the page is upside down.
 *
 * Both probes read the top band of the page as prepared (after any quarter-turn
 * the caller applied), one of them turned 180°, so they cover the same physical
 * lines. They run concurrently, and a probe that fails or reads nothing simply
 * loses the comparison.
 *
 * @param options.buffer - the page, already axis-corrected by the caller.
 * @param options.recognize - `(pngBuffer) => Promise<{ regions }>`; the caller
 *   binds the probe model and the abort signal.
 * @param options.signal - caller cancellation.
 * @returns the angle to apply (0 or 180) and the evidence behind it.
 */
export async function detectDirection({ buffer, recognize, signal }) {
  if (signal?.aborted) throw Object.assign(new Error('OCR cancelled'), { name: 'AbortError' })
  const probe = await shrinkForProbe(buffer, PROBE_WIDTH)
  const band = await cropTopShare(probe, PROBE_TOP_SHARE)
  const flipped = await rotateBuffer(band, 180)
  const read = async (image) => {
    try {
      return probeScore(await recognize(image))
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      // A probe that cannot be read is evidence too: this direction is empty.
      return 0
    }
  }
  const [uprightScore, flippedScore] = await Promise.all([read(band), read(flipped)])
  const angle = pickDirection(uprightScore, flippedScore)
  return {
    angle,
    probes: {
      upright: Math.round(uprightScore * 10) / 10,
      flipped: Math.round(flippedScore * 10) / 10,
    },
  }
}
