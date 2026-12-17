/**
 * Accuracy-oriented image preparation on top of sharp:
 * DPI/width normalization, optional deskew, and region crops that are
 * upscaled before recognition.
 *
 * Everything here uses sharp, which the plugin already depends on for page
 * rendering, so the accuracy features add no new packages.
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/** Width used for skew detection, in pixels. */
const SKEW_WIDTH = 800

/** Width used for the orientation projection, in pixels. */
const ORIENT_WIDTH = 600

/** Angles probed by the skew detector, in degrees. */
const SKEW_RANGE = 4
const SKEW_STEP = 0.5

/** Read width, height and EXIF orientation of one encoded image. */
export async function imageSize(input) {
  const sharp = require('sharp')
  const meta = await sharp(input, { failOn: 'none' }).metadata()
  const width = Number(meta.width) || 0
  const height = Number(meta.height) || 0
  const orientation = Number(meta.orientation) || 1
  const swapped = orientation >= 5 && orientation <= 8
  return { width: swapped ? height : width, height: swapped ? width : height, orientation }
}

/**
 * Estimate the page skew from the horizontal projection of dark pixels.
 * Returns 0 when the estimate is weak or below half a degree.
 * @param input - encoded image bytes.
 * @returns best angle in degrees (clockwise positive) and its evidence.
 */
export async function detectSkew(input) {
  const sharp = require('sharp')
  let raw
  try {
    raw = await sharp(input, { failOn: 'none' })
      .greyscale()
      .resize({ width: SKEW_WIDTH, fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true })
  } catch {
    return { angle: 0, gain: 0 }
  }
  const { data, info } = raw
  const width = info.width
  const height = info.height
  if (width < 40 || height < 40) return { angle: 0, gain: 0 }
  let sum = 0
  let sumSquares = 0
  for (let index = 0; index < data.length; index += 1) {
    sum += data[index]
    sumSquares += data[index] * data[index]
  }
  const mean = sum / data.length
  const deviation = Math.sqrt(Math.max(0, sumSquares / data.length - mean * mean))
  const threshold = Math.max(32, mean - 1.2 * deviation)
  const points = []
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[y * width + x] < threshold) points.push([x, y])
    }
  }
  if (points.length < 80) return { angle: 0, gain: 0 }
  const step = Math.max(1, Math.ceil(points.length / 60_000))
  const sampled = points.filter((_, index) => index % step === 0)
  const scoreAt = (angle) => {
    const tangent = Math.tan((angle * Math.PI) / 180)
    const offset = Math.ceil(width * Math.abs(tangent)) + 2
    const bins = new Float64Array(height + 2 * offset)
    for (const [x, y] of sampled) {
      const projected = Math.round(y + x * tangent) + offset
      if (projected >= 0 && projected < bins.length) bins[projected] += 1
    }
    let binsMean = 0
    let binsSquares = 0
    for (const value of bins) {
      binsMean += value
      binsSquares += value * value
    }
    binsMean /= bins.length
    return binsSquares / bins.length - binsMean * binsMean
  }
  let bestAngle = 0
  let bestScore = -1
  for (let angle = -SKEW_RANGE; angle <= SKEW_RANGE + 1e-9; angle += SKEW_STEP) {
    const score = scoreAt(angle)
    if (score > bestScore) {
      bestScore = score
      bestAngle = angle
    }
  }
  const baseline = scoreAt(0)
  const gain = baseline > 0 ? bestScore / baseline : 0
  if (Math.abs(bestAngle) < SKEW_STEP || gain < 1.05) return { angle: 0, gain }
  return { angle: bestAngle, gain }
}

/**
 * Normalize one page for recognition: EXIF orientation, width target, deskew.
 * @param input - encoded image bytes.
 * @param options - targetWidth/scaleCap/deskew.
 * @returns the encoded PNG plus its geometry and the applied rotation.
 */
export async function prepareImage(input, options = {}) {
  const sharp = require('sharp')
  const targetWidth = Number(options.targetWidth) || 1200
  const upscaleBelow = Number(options.upscaleBelow) || 900
  const scaleCap = Number(options.scaleCap) || 4
  const { width } = await imageSize(input)
  let pipeline = sharp(input, { failOn: 'none' })
  pipeline = typeof pipeline.autoOrient === 'function' ? pipeline.autoOrient() : pipeline.rotate()
  if (width > 0 && width < upscaleBelow) {
    const factor = Math.min(scaleCap, Math.ceil(targetWidth / width))
    if (factor > 1) pipeline = pipeline.resize({ width: width * factor, kernel: 'lanczos3' })
  }
  let angle = 0
  if (options.deskew === true) {
    const estimate = await detectSkew(input)
    if (estimate.angle !== 0) {
      angle = estimate.angle
      pipeline = pipeline.rotate(-angle, { background: '#ffffff' })
    }
  }
  const result = await pipeline.png({ compressionLevel: 3 }).toBuffer({ resolveWithObject: true })
  return { buffer: result.data, width: result.info.width, height: result.info.height, angle }
}

/**
 * Rotate a prepared page clockwise by a quarter-turn multiple.
 *
 * Auto-orientation probes the four right angles on a small copy and then turns
 * the whole page the same way, so the coordinate system downstream (line boxes,
 * table geometry, `region`) always describes an upright page.
 *
 * @param input - encoded image bytes.
 * @param degrees - 0, 90, 180 or 270, clockwise.
 * @returns the rotated PNG, or the input unchanged for 0.
 */
export async function rotateBuffer(input, degrees) {
  const angle = ((Number(degrees) % 360) + 360) % 360
  if (angle === 0) return input
  const sharp = require('sharp')
  return await sharp(input, { failOn: 'none' })
    .rotate(angle, { background: '#ffffff' })
    .png({ compressionLevel: 3 })
    .toBuffer()
}

/**
 * How strongly the dark pixels of an image line up in rows.
 *
 * Upright text produces long, evenly spaced dark rows and a large variance in
 * the horizontal projection; the same page turned a quarter has its rows along
 * the columns instead. The score is scale-free (variance of the normalized
 * profile), so the two orientations of one page are comparable.
 *
 * @param input - encoded image bytes.
 * @param width - working width of the projection, in pixels.
 * @returns the projection variance; 0 when the image cannot be read.
 */
export async function rowProjectionScore(input, width = ORIENT_WIDTH) {
  const sharp = require('sharp')
  let raw
  try {
    raw = await sharp(input, { failOn: 'none' })
      .greyscale()
      .resize({ width, fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true })
  } catch {
    return 0
  }
  const { data, info } = raw
  const height = info.height
  const imageWidth = info.width
  if (imageWidth < 32 || height < 32) return 0
  let sum = 0
  let sumSquares = 0
  for (let index = 0; index < data.length; index += 1) {
    sum += data[index]
    sumSquares += data[index] * data[index]
  }
  const mean = sum / data.length
  const deviation = Math.sqrt(Math.max(0, sumSquares / data.length - mean * mean))
  const threshold = Math.max(32, mean - 1.2 * deviation)
  const rows = new Float64Array(height)
  for (let y = 0; y < height; y += 1) {
    let dark = 0
    const offset = y * imageWidth
    for (let x = 0; x < imageWidth; x += 1) {
      if (data[offset + x] < threshold) dark += 1
    }
    rows[y] = dark
  }
  let rowsMean = 0
  for (const value of rows) rowsMean += value
  rowsMean /= height
  if (rowsMean === 0) return 0
  let variance = 0
  for (const value of rows) variance += (value - rowsMean) * (value - rowsMean)
  return variance / height / (rowsMean * rowsMean)
}

/**
 * Keep the top share of an image, leaving short images whole.
 *
 * Orientation probes only need a readable band: the top of a page holds text in
 * every layout worth reading, and half a page makes one recognition noticeably
 * cheaper than a whole one.
 *
 * @param input - encoded image bytes.
 * @param share - fraction of the height to keep, between 0 and 1.
 * @returns encoded PNG bytes.
 */
export async function cropTopShare(input, share) {
  const sharp = require('sharp')
  const fraction = Math.min(1, Math.max(0.1, Number(share) || 1))
  if (fraction >= 1) return input
  let meta
  try {
    meta = await sharp(input, { failOn: 'none' }).metadata()
  } catch {
    return input
  }
  const width = Number(meta.width) || 0
  const height = Number(meta.height) || 0
  if (width < 32 || height < 160) return input
  const cut = Math.max(120, Math.round(height * fraction))
  try {
    return await sharp(input, { failOn: 'none' })
      .extract({ left: 0, top: 0, width, height: Math.min(height, cut) })
      .png({ compressionLevel: 3 })
      .toBuffer()
  } catch {
    return input
  }
}

/**
 * Downscale one page image to a probe width, never enlarging it.
 *
 * @param input - encoded image bytes.
 * @param width - target width, in pixels.
 * @returns encoded PNG bytes, or the input when sharp cannot read it.
 */
export async function shrinkForProbe(input, width) {
  const sharp = require('sharp')
  try {
    return await sharp(input, { failOn: 'none' })
      .resize({ width, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 3 })
      .toBuffer()
  } catch {
    return input
  }
}

/**
 * Crop one region and upscale it so small text survives recognition.
 * @param input - encoded page bytes.
 * @param box - `{ x, y, width, height }` in page pixels.
 * @param options - padding fraction and target width for the crop.
 * @returns the crop PNG, its scale, and the offset of the crop in the page.
 */
export async function cropRegion(input, box, options = {}) {
  const sharp = require('sharp')
  const padding = Number.isFinite(options.padding) ? options.padding : 0.03
  const targetWidth = Number(options.targetWidth) || 1400
  const page = await imageSize(input)
  const padX = Math.round(box.width * padding)
  const padY = Math.round(box.height * padding)
  const left = Math.max(0, Math.floor(box.x) - padX)
  const top = Math.max(0, Math.floor(box.y) - padY)
  const right = Math.min(page.width, Math.ceil(box.x + box.width) + padX)
  const bottom = Math.min(page.height, Math.ceil(box.y + box.height) + padY)
  const width = Math.max(8, right - left)
  const height = Math.max(8, bottom - top)
  const scale = Math.max(1, Math.min(4, Math.ceil(targetWidth / width)))
  const result = await sharp(input)
    .extract({ left, top, width, height })
    .resize({ width: width * scale, kernel: 'lanczos3' })
    .png()
    .toBuffer({ resolveWithObject: true })
  return { buffer: result.data, width: result.info.width, height: result.info.height, scale, left, top }
}
