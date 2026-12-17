/**
 * Raster input pipeline: page rendering for PDF/TIFF/HEIC and the light
 * preprocessing applied before the engine sees an image.
 *
 * PDF pages are rasterized by PDFium compiled to WebAssembly
 * (`@hyzyla/pdfium`, the engine Chrome uses) and encoded to PNG with sharp; no
 * separate canvas implementation is needed. HEIC is converted with
 * `heic-convert`, TIFF pages are read by sharp.
 *
 * The OCR engine decodes images itself, so preprocessing stays small: EXIF
 * rotation, PNG encoding of rendered pages, and upscaling of small images.
 * Tone changes and binarization are avoided — they cost accuracy on photos and
 * add noise on clean pages.
 */
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'

const require = createRequire(import.meta.url)

/** Width below which a page is upscaled so small print survives detection. */
const UPSCALE_BELOW_WIDTH = 1000
const UPSCALE_MAX_FACTOR = 3

/** Width of the language-detection probe, in pixels. */
const PROBE_WIDTH = 900

/** PDF rasterization scale; PDFium's base resolution is 72 DPI. */
const PDF_RENDER_SCALE = 2

/** Lazily initialized PDFium library, reused across calls in one process. */
let pdfiumLibrary

/** Initialize the PDFium WebAssembly library once. */
async function pdfium() {
  if (!pdfiumLibrary) {
    pdfiumLibrary = import('@hyzyla/pdfium').then(async ({ PDFiumLibrary }) => await PDFiumLibrary.init())
    pdfiumLibrary.catch(() => { pdfiumLibrary = undefined })
  }
  return await pdfiumLibrary
}

/** Render one raw PDFium RGBA bitmap into a PNG buffer. */
async function bitmapToPng({ data, width, height }) {
  const sharp = require('sharp')
  return await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer()
}

/** Render pages of the input one at a time so memory stays flat. */
export async function* renderPages(imagePath, extension, selected) {
  if (extension === '.pdf') {
    yield* renderPdfPages(imagePath, selected)
    return
  }
  if (extension === '.heic' || extension === '.heif') {
    yield { bytes: await convertHeic(imagePath) }
    return
  }
  if (extension === '.tif' || extension === '.tiff') {
    yield* renderTiffPages(imagePath, selected)
    return
  }
  yield { path: imagePath }
}

/** Render selected PDF pages one by one. */
async function* renderPdfPages(imagePath, selected) {
  const library = await pdfium()
  const data = await readFile(imagePath)
  const document = await library.loadDocument(data)
  try {
    const total = document.getPageCount()
    const indices = selected ?? Array.from({ length: total }, (_, index) => index + 1)
    for (const index of indices) {
      if (index > total) continue
      const page = document.getPage(index - 1)
      try {
        const image = await page.render({ scale: PDF_RENDER_SCALE, render: bitmapToPng })
        yield { bytes: Buffer.from(image.data), page: index, total }
      } finally {
        page.close()
      }
    }
  } finally {
    document.destroy()
  }
}

/** Render selected pages of a multi-page TIFF one by one. */
async function* renderTiffPages(imagePath, selected) {
  const sharp = require('sharp')
  const meta = await sharp(imagePath).metadata()
  const total = Number(meta.pages) || 1
  if (total <= 1) {
    yield { bytes: await sharp(imagePath).png().toBuffer(), page: 1, total: 1 }
    return
  }
  const indices = selected ?? Array.from({ length: total }, (_, index) => index + 1)
  for (const index of indices) {
    if (index > total) continue
    yield { bytes: await sharp(imagePath, { page: index - 1 }).png().toBuffer(), page: index, total }
  }
}

/** Convert HEIC/HEIF to JPEG. */
async function convertHeic(imagePath) {
  const convert = require('heic-convert')
  const buffer = await readFile(imagePath)
  const output = await convert({ buffer, format: 'JPEG', quality: 1 })
  return Buffer.from(output)
}

/** Rotate by EXIF, upscale small pages and normalize to PNG. */
export async function preprocess(input) {
  const sharp = require('sharp')
  const meta = await sharp(input).metadata()
  const width = Number(meta.width) || 0
  const factor = width > 0 && width < UPSCALE_BELOW_WIDTH
    ? Math.min(UPSCALE_MAX_FACTOR, Math.ceil(UPSCALE_BELOW_WIDTH / width))
    : 1
  let pipeline = sharp(input, { failOn: 'none' }).rotate()
  if (factor > 1) pipeline = pipeline.resize({ width: width * factor, kernel: 'lanczos3' })
  return await pipeline.png().toBuffer()
}

/** Read the geometry an image would have after EXIF orientation is applied. */
export async function imageInfo(input) {
  const sharp = require('sharp')
  const meta = await sharp(input, { failOn: 'none' }).metadata()
  const width = Number(meta.width) || 0
  const height = Number(meta.height) || 0
  const orientation = Number(meta.orientation) || 1
  const swapped = orientation >= 5 && orientation <= 8
  return { width: swapped ? height : width, height: swapped ? width : height, orientation }
}

/** Small, fast copy of a page used only to probe the page language. */
export async function makeProbe(input) {
  const sharp = require('sharp')
  const meta = await sharp(input, { failOn: 'none' }).metadata()
  const width = Number(meta.width) || 0
  const height = Number(meta.height) || 0
  if (width < 8 || height < 8) return await sharp(input).png().toBuffer()
  // A crop of the top of a tall page keeps text legible at original resolution
  // and stays small enough for a fast probe. Short images are used whole.
  const cropHeight = height > 800 ? Math.max(200, Math.min(500, Math.round(height * 0.25))) : height
  let pipeline = sharp(input, { failOn: 'none' })
    .extract({ left: 0, top: 0, width, height: cropHeight })
  if (width > PROBE_WIDTH) pipeline = pipeline.resize({ width: PROBE_WIDTH, kernel: 'lanczos3' })
  return await pipeline.png().toBuffer()
}
