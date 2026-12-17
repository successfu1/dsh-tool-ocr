/**
 * OCR tool for the DeepSeek Harness.
 *
 * Registers `ocr_image`: extracts text from a local image, PDF or multi-page
 * TIFF with the standalone `nbocr` engine (PP-OCRv6 / PP-OCRv5, Rust + MNN)
 * driven through the harness subprocess service.
 *
 * The tool is built around one order of priorities: accuracy, then speed, then
 * weight. `accuracy: "high"` (the default) uses PP-OCRv6 small, normalizes the
 * page, and re-reads weak lines enlarged; `max` adds the medium tier and a
 * second-model consensus check; `fast` keeps the old single tiny-model pass.
 * An optional vision-model escalation (`vlm`) covers what local OCR cannot read
 * (handwriting, photos) and is disabled unless configured.
 *
 * Pipeline: `lib/render.js` turns PDF/TIFF/HEIC input into page images,
 * `lib/image.js` normalizes and crops, `lib/engine.js` spawns the engine,
 * `lib/refine.js` re-reads weak lines, `lib/consensus.js` cross-checks passes,
 * `lib/lines.js` applies the confidence policy, `lib/review.js` builds the
 * verification section, `lib/table.js` rebuilds a Markdown table,
 * `lib/attachments.js` resolves `attachment_id`.
 */
import { extname, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'

import { OcrError, abortError } from './lib/errors.js'
import { createRunner, engineFailure, extractJsonDocument, parseRegions } from './lib/process.js'
import { OcrEngine, cachedModelFiles, defaultModelsDir } from './lib/engine.js'
import {
  SUPPORTED_LANGUAGES,
  consensusModelFor,
  familyOf,
  modelFor,
  normalizeDetModel,
  primaryModelFor,
} from './lib/lang.js'
import {
  ACCURACY_MODES,
  DEFAULT_ACCURACY,
  modelLabel,
  normalizeAccuracy,
  profileFor,
} from './lib/modes.js'
import { cropRegion, prepareImage, rotateBuffer } from './lib/image.js'
import { refineLines, routeScriptLines } from './lib/refine.js'
import { CONSENSUS_THRESHOLD, disagreements, textSimilarity } from './lib/consensus.js'
import { recognizeWithVlm, resolveVlm, vlmReady, vlmState } from './lib/vlm.js'
import { blocksFromLines, linesFromRegions, textFromLines } from './lib/lines.js'
import { reviewFromLines } from './lib/review.js'
import { buildMarkdownTable, layoutToMarkdown, tableLayout } from './lib/table.js'
import { refineTableCells } from './lib/cells.js'
import { detectAxis, detectDirection } from './lib/orient.js'
import { imageInfo, preprocess, renderPages } from './lib/render.js'
import { findImageRefs, matchAttachment, resolveAttachmentPath } from './lib/attachments.js'
import {
  SETTING_FIELDS,
  defaultValues,
  mergeSettingsConfig,
  readSettingsSync,
  settingsFilePath,
  unflattenSettings,
  validateSettings,
  writeSettings,
} from './lib/settings.js'
import { installSettingsRoutes, SETTINGS_PATH } from './lib/server.js'
import { checkForUpdate, compareVersions, readUpdateCache, updateNoticeLine } from './lib/update.js'
import { resolveLanguage, settingsStrings } from './lib/locales.js'
import {
  BINARY_NAME,
  NBOCR_VERSION,
  assetFor,
  engineBinaryInstalled,
  extractZipEntry,
  parseSha256File,
  sha256Hex,
} from './lib/install.js'

/** The published package name and version, read from this package's manifest. */
const PACKAGE_MANIFEST = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const PACKAGE_NAME = String(PACKAGE_MANIFEST.name ?? '')
const PACKAGE_VERSION = String(PACKAGE_MANIFEST.version ?? '')

export {
  ACCURACY_MODES,
  BINARY_NAME,
  DEFAULT_ACCURACY,
  NBOCR_VERSION,
  OcrError,
  SUPPORTED_LANGUAGES,
  assetFor,
  blocksFromLines,
  buildMarkdownTable,
  cachedModelFiles,
  consensusModelFor,
  createRunner,
  defaultModelsDir,
  defaultValues,
  detectAxis,
  detectDirection,
  disagreements,
  engineBinaryInstalled,
  engineFailure,
  extractJsonDocument,
  extractZipEntry,
  findImageRefs,
  imageInfo,
  layoutToMarkdown,
  linesFromRegions,
  matchAttachment,
  mergeSettingsConfig,
  modelFor,
  modelLabel,
  normalizeAccuracy,
  normalizeDetModel,
  parseRegions,
  parseSha256File,
  prepareImage,
  primaryModelFor,
  profileFor,
  readSettingsSync,
  recognizeWithVlm,
  refineTableCells,
  resolveAttachmentPath,
  resolveVlm,
  reviewFromLines,
  rotateBuffer,
  SETTINGS_PATH,
  SETTING_FIELDS,
  settingsFilePath,
  sha256Hex,
  tableLayout,
  textFromLines,
  textSimilarity,
  validateSettings,
  vlmReady,
  vlmState,
  writeSettings,
  cropRegion,
}

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-ocr'

/** Services required by the OCR tool. */
export const inject = ['tools', 'subprocess']

/** Extensions accepted by the explicit whitelist. */
export const SUPPORTED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp', '.tif', '.tiff', '.pdf', '.heic', '.heif',
])

/** Hard output cap independent of configuration. */
const MAX_OUTPUT_CHARS = 200_000

/** Defaults for the user-facing settings. */
const DEFAULTS = {
  command: '',
  language: 'auto',
  detModel: 'v6-tiny',
  modelsDir: '',
  maxImageBytes: 20 * 1024 * 1024,
  maxTextChars: MAX_OUTPUT_CHARS,
  timeoutMs: 180_000,
  accuracy: DEFAULT_ACCURACY,
  autoOrient: true,
  tableRefine: true,
  updateCheck: true,
}

/** Bounds for the cooperative tool-call timeout. */
const TIMEOUT_MIN_MS = 1_000
const TIMEOUT_MAX_MS = 600_000

/** Average confidence below which `vlm.auto` escalates the page. */
const AUTO_VLM_CONFIDENCE = 0.8

/** Directory the model picks up the newest image from when no path is given. */
const INBOX_DIR = join(homedir(), '.dsh', 'ocr-inbox')

/** System-prompt order for the OCR guidance section. */
const OCR_PROMPT_ORDER = 114

/** Model-facing guidance that teaches the agent when and how to use OCR. */
const OCR_PROMPT_TEXT = [
  '`ocr_image` extracts text from a local image, PDF, or multi-page TIFF with a local OCR engine (nbocr / PaddleOCR); use it when the model cannot see images.',
  '- Pass an absolute `path`; for an image already attached to the conversation pass `attachment_id` (the `sha256:…` digest shown in its placeholder). Omit both to read the newest file in the OCR inbox.',
  '- The language is detected automatically; set `language` only when you know the page is mixed ("rus+eng") or single ("rus", "eng", "chi_sim").',
  '- `accuracy` defaults to "high"; use "max" for hard scans (small print, tables, skew) and "fast" for clean pages.',
  '- `region: "x,y,w,h"` re-reads just one area enlarged (a stamp, a table cell, fine print).',
  '- Read long PDFs in chunks of a few pages: `pages: "1-5"`, then `pages: "6-10"` — a dense scanned page takes a few seconds.',
  '- Add `boxes: true` for line coordinates, `review: true` to list amounts, dates, numbers, quantities and uncertain lines, `table: true` for a Markdown table.',
  '- `[[line]]` marks a line the engine is unsure about; punctuation and code symbols are kept as-is.',
  '- If a vision model is configured, `vlm: true` reads the page with it (handwriting, photos); otherwise everything stays local.',
  '- Before a large batch, action "status" reports readiness; "check" runs a real probe; "install" downloads the OCR engine and its models.',
  '- It is not for Word, Excel, or ODF files.',
].join('\n')

/** Normalize the plugin row's config. */
export function resolveConfig(config) {
  const c = config ?? {}
  const language = typeof c.language === 'string' && c.language.trim() ? c.language.trim() : DEFAULTS.language
  const command = typeof c.command === 'string' ? c.command.trim() : DEFAULTS.command
  const modelsDir = typeof c.modelsDir === 'string' ? c.modelsDir.trim() : DEFAULTS.modelsDir
  const detModel = normalizeDetModel(c.detModel ?? DEFAULTS.detModel)
  const maxImageBytes = Number.isFinite(c.maxImageBytes) && c.maxImageBytes > 0 ? c.maxImageBytes : DEFAULTS.maxImageBytes
  const maxTextChars = Number.isFinite(c.maxTextChars) && c.maxTextChars > 0
    ? Math.min(Math.floor(c.maxTextChars), MAX_OUTPUT_CHARS)
    : DEFAULTS.maxTextChars
  const timeoutMs = Number.isFinite(c.timeoutMs) && c.timeoutMs > 0
    ? Math.min(Math.max(Math.floor(c.timeoutMs), TIMEOUT_MIN_MS), TIMEOUT_MAX_MS)
    : DEFAULTS.timeoutMs
  return {
    command,
    language,
    detModel,
    modelsDir,
    maxImageBytes,
    maxTextChars,
    timeoutMs,
    accuracy: normalizeAccuracy(c.accuracy ?? DEFAULTS.accuracy),
    // The two optional passes are user switches; a mode may forbid them (fast),
    // which the caller checks against the accuracy profile.
    autoOrient: c.autoOrient !== false,
    tableRefine: c.tableRefine !== false,
    // Checking npm for a newer version is a network call; allow turning it off.
    updateCheck: c.updateCheck !== false,
    vlm: resolveVlm(c.vlm),
  }
}

/**
 * Effective settings: the plugin row's config with the saved settings document
 * laid over it. Missing document fields keep the patch value.
 *
 * @param config - the plugin row's config.
 * @param stored - the saved settings document, when one exists.
 */
export function resolveSettings(config, stored) {
  return resolveConfig(mergeSettingsConfig(config, stored))
}

/** Validate the input file and return its lower-case extension. */
export async function validateImage(imagePath, maxImageBytes) {
  let info
  try {
    info = await stat(imagePath)
  } catch (error) {
    throw new OcrError('OCR_INVALID_IMAGE', `image not found: ${imagePath} (${String((error && error.message) || error)})`)
  }
  if (!info.isFile()) throw new OcrError('OCR_INVALID_IMAGE', `not a file: ${imagePath}`)
  if (info.size > maxImageBytes) {
    throw new OcrError('OCR_INVALID_IMAGE', `image too large (${info.size} bytes, max ${maxImageBytes})`)
  }
  const extension = extname(imagePath).toLowerCase()
  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    throw new OcrError('OCR_INVALID_IMAGE', `unsupported image type: ${imagePath}`)
  }
  return extension
}

/** Make sure the inbox directory exists. */
export async function ensureInbox(dir = INBOX_DIR) {
  await mkdir(dir, { recursive: true })
  return dir
}

/** Pick the newest supported file from the inbox directory. */
export async function pickNewestImage(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    throw new OcrError('OCR_INVALID_IMAGE', `inbox not found: ${dir}`)
  }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!SUPPORTED_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue
    const full = join(dir, entry.name)
    const info = await stat(full).catch(() => undefined)
    if (info) candidates.push({ path: full, mtimeMs: info.mtimeMs })
  }
  if (candidates.length === 0) throw new OcrError('OCR_INVALID_IMAGE', `no image found in inbox: ${dir}`)
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates[0].path
}

/**
 * Parse a page selection such as "1-5", "7" or "1-5,9".
 * Returns undefined for "all pages".
 */
export function parsePages(spec) {
  if (spec === undefined || spec === null) return undefined
  const text = String(spec).trim()
  if (!text) return undefined
  const pages = new Set()
  for (const part of text.split(',')) {
    const piece = part.trim()
    if (!piece) continue
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(piece)
    if (range) {
      const from = Number(range[1])
      const to = Number(range[2])
      if (from < 1 || to < from) throw new OcrError('OCR_INVALID_IMAGE', `invalid pages: ${piece}`)
      for (let page = from; page <= to; page++) pages.add(page)
      continue
    }
    if (/^\d+$/.test(piece)) {
      const page = Number(piece)
      if (page < 1) throw new OcrError('OCR_INVALID_IMAGE', `invalid pages: ${piece}`)
      pages.add(page)
      continue
    }
    throw new OcrError('OCR_INVALID_IMAGE', `invalid pages: ${piece}`)
  }
  return pages.size === 0 ? undefined : [...pages].sort((a, b) => a - b)
}

/** Parse a region selection "x,y,w,h" in page pixels. */
export function parseRegion(spec) {
  if (spec === undefined || spec === null) return undefined
  const text = String(spec).trim()
  if (!text) return undefined
  const parts = text.split(',').map(part => Number(part.trim()))
  if (parts.length !== 4 || parts.some(value => !Number.isFinite(value))) {
    throw new OcrError('OCR_INVALID_IMAGE', `invalid region: expected "x,y,w,h", got "${text}"`)
  }
  const [x, y, width, height] = parts
  if (x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new OcrError('OCR_INVALID_IMAGE', `invalid region: expected non-negative x/y and positive width/height, got "${text}"`)
  }
  return { x, y, width, height }
}

/**
 * Build the model-facing `ocr_image` definition.
 *
 * @param config - the live settings object; it is mutated in place when the
 *   settings card saves, so every read here sees the new values.
 * @param engine - the engine bound to the same live object.
 * @param ctx - the plugin context.
 * @param store - the settings store: `state()` for `status`, `save()` for the card.
 */
function buildDefinition(config, engine, ctx, store) {
  // The card and the tool output read this synchronously; the check itself runs
  // in the background and is cached for a day.
  const update = { latest: undefined, available: false }
  const refreshUpdate = () => {
    if (!config.updateCheck) return
    void checkForUpdate({ name: PACKAGE_NAME, current: PACKAGE_VERSION })
      .then((result) => {
        update.latest = result.latest
        update.available = result.available
      })
      .catch(() => {})
  }
  refreshUpdate()
  return {
    name: 'ocr_image',
    description:
      'Extract text from a local image, PDF or multi-page TIFF using a local OCR engine (nbocr / PaddleOCR, '
      + 'PP-OCRv6 and PP-OCRv5 models). Supports PNG, JPEG, BMP, GIF, WebP, TIFF, PDF and HEIC/HEIF. Accepts a '
      + 'local path, an image already attached to the conversation (attachment_id), or the newest image in the '
      + 'OCR inbox when neither is given. The language is detected automatically (English, Russian, Chinese, '
      + 'Japanese). Returns plain text; a line the engine is unsure about is wrapped in [[double brackets]] and '
      + 'punctuation is preserved. Accuracy modes high/max add page normalization and targeted re-reads; optional '
      + 'flags add text lines with coordinates (boxes), a review list of amounts, dates, numbers, quantities and '
      + 'uncertain lines (review), a Markdown table (table), and one enlarged region (region).',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Absolute path to a local file. Omit to use the newest file from the OCR inbox.',
        },
        attachment_id: {
          type: 'string',
          description: 'Id of an image already attached to the conversation: the "sha256:…" digest from its "[image omitted …]" placeholder. Use instead of path.',
        },
        language: {
          type: 'string',
          description: 'Language code such as "rus", "eng", "chi_sim", "jpn"; join codes with "+" for mixed pages ("rus+eng"). Default "auto" detects the page language. One recognition model is used per page.',
        },
        accuracy: {
          type: 'string',
          enum: [...ACCURACY_MODES],
          description: 'Accuracy mode: "fast" (tiny model, fastest), "high" (default: small model + weak-line re-read), "max" (medium model + second-model consensus).',
        },
        region: {
          type: 'string',
          description: 'Re-read one area, in page pixels: "x,y,w,h". The area is cropped and enlarged before recognition.',
        },
        vlm: {
          type: 'boolean',
          description: 'Read the page with the configured vision model instead of local OCR (for handwriting and photos). Requires the vlm plugin setting.',
        },
        pages: {
          type: 'string',
          description: 'Page selection for PDF or multi-page TIFF: "1-5", "7" or "1-5,9". Omit for all pages.',
        },
        boxes: {
          type: 'boolean',
          description: 'Append text lines with page, confidence and x/y/w/h coordinates. Defaults to false.',
        },
        review: {
          type: 'boolean',
          description: 'Append a review list of amounts, dates, numbers, quantities and uncertain lines. Defaults to false.',
        },
        table: {
          type: 'boolean',
          description: 'Append a heuristic Markdown table rebuilt from the line layout. Defaults to false.',
        },
        action: {
          type: 'string',
          enum: ['recognize', 'status', 'check', 'install'],
          description: 'What to do: recognize text (default), report readiness (status), run a real probe (check), or install the OCR engine and its models (install).',
        },
        max_text_chars: {
          type: 'number',
          description: 'Maximum characters of recognized text to return. Defaults to the configured limit (200000); the response reports truncation when it applies.',
        },
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => {
        const text = String(value)
        return [{
          type: 'text',
          text: update.available
            ? `${updateNoticeLine({ latest: update.latest, current: PACKAGE_VERSION })}\n\n${text}`
            : text,
        }]
      },
    },
    // Read on every call so a settings save changes the call timeout without
    // re-registering the tool.
    get timeoutMs() {
      return config.timeoutMs
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const action = typeof args.action === 'string' ? args.action : 'recognize'
      refreshUpdate()
      if (action === 'status') {
        const status = await engine.status(exec.signal)
        return `=== статус ===\n${JSON.stringify({
          ...status,
          languages: SUPPORTED_LANGUAGES,
          inbox: INBOX_DIR,
          accuracy: config.accuracy,
          autoOrient: config.autoOrient,
          tableRefine: config.tableRefine,
          settings: {
            file: settingsFilePath(),
            ...store.state(),
          },
          vlm: vlmState(config.vlm),
          update: {
            current: PACKAGE_VERSION,
            latest: update.latest,
            available: update.available,
          },
        })}`
      }
      if (action === 'check') {
        return `=== готовность ===\n${JSON.stringify(await engine.check(exec.signal))}`
      }
      if (action === 'install') {
        try {
          const installed = await engine.install(exec.signal)
          return `=== установка ===\n${JSON.stringify(installed)}`
        } catch (error) {
          const failure = error instanceof OcrError ? error : engineFailure(error)
          return `=== установка ===\n${JSON.stringify({ ready: false, code: failure.code, error: failure.message })}`
        }
      }

      const requestedPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined
      const requestedAttachment = typeof args.attachment_id === 'string' && args.attachment_id.trim()
        ? args.attachment_id.trim()
        : undefined
      if (requestedPath !== undefined && requestedAttachment !== undefined) {
        throw new OcrError('OCR_INVALID_IMAGE', 'pass either path or attachment_id, not both')
      }
      if (args.pages !== undefined && requestedAttachment !== undefined) {
        throw new OcrError('OCR_INVALID_IMAGE', 'pages is not supported for attachment_id; it is a single image')
      }
      if (args.region !== undefined && requestedAttachment !== undefined) {
        throw new OcrError('OCR_INVALID_IMAGE', 'region is supported for path input only')
      }

      const mode = normalizeAccuracy(args.accuracy ?? config.accuracy)
      const profile = profileFor(mode)
      const region = parseRegion(args.region)
      const forceVlm = args.vlm === true
      // The direction probes prefer the cheapest model that can read the page's
      // script: Latin for an upright page, and the page's own script for a page
      // that had to be turned a quarter first.
      const orientationProbe = { det: config.detModel, lang: 'english' }
      if (forceVlm && !config.vlm.enabled) {
        throw new OcrError('OCR_UNAVAILABLE', 'vlm: true needs the "vlm" plugin setting (providers, enabled: true)')
      }

      const startedAt = Date.now()
      const tempDir = await mkdtemp(join(tmpdir(), 'dsh-ocr-'))
      let attachment
      try {
        let imagePath = requestedPath
        let attachmentPrepared = false
        if (requestedAttachment !== undefined) {
          attachment = await resolveAttachmentPath(ctx, exec, requestedAttachment, exec.signal)
          imagePath = await prepareAttachment(attachment.path, config.maxImageBytes, tempDir)
          attachmentPrepared = true
        } else if (imagePath === undefined) {
          await ensureInbox()
          imagePath = await pickNewestImage(INBOX_DIR)
        }

        const extension = attachmentPrepared
          ? '.png'
          : await validateImage(imagePath, config.maxImageBytes)

        const requestedLanguage = (typeof args.language === 'string' && args.language.trim()) || config.language
        const selected = parsePages(args.pages)
        const wantBoxes = args.boxes === true
        const wantTable = args.table === true
        const wantReview = args.review === true
        let activeLanguage = requestedLanguage === 'auto' ? undefined : requestedLanguage
        let primary = activeLanguage === undefined ? undefined : primaryModelFor(activeLanguage, mode)
        let consensus = activeLanguage === undefined ? undefined : consensusModelFor(activeLanguage)

        const texts = []
        const allLines = []
        const refinements = { retried: 0, replaced: 0, cellsRetried: 0, cellsReplaced: 0 }
        const rotations = []
        const consensusChecks = []
        const vlmPages = []
        const vlmModels = new Set()
        let pageIndex = 0
        for await (const page of renderPages(imagePath, extension, selected)) {
          if (exec.signal?.aborted) throw abortError()
          pageIndex += 1
          const raw = page.path ? await readFile(page.path) : page.bytes
          const prepared = await prepareImage(raw, {
            targetWidth: profile.targetWidth,
            upscaleBelow: profile.upscaleBelow,
            scaleCap: profile.scaleCap,
            deskew: profile.deskew,
          })
          const multiPage = Boolean(page.total && page.total > 1)
          const pageNumber = multiPage ? page.page : 1
          let pageBuffer = prepared.buffer
          // Orientation is settled before anything reads the page: language
          // detection, line clustering, table geometry and `region` all assume
          // upright text. A caller-supplied `region` is never re-oriented,
          // because its coordinates describe the file as delivered.
          const autoOrient = profile.autoOrient && config.autoOrient
            && region === undefined && !forceVlm
          let pageAngle = 0
          if (autoOrient) {
            const axis = await detectAxis({ buffer: pageBuffer })
            if (axis.landscape) {
              pageBuffer = await rotateBuffer(pageBuffer, 90)
              pageAngle = 90
            }
          }
          // Language detection always sees the whole page, not a requested crop.
          const pagePath = join(tempDir, `page-${pageIndex}.png`)
          await writeFile(pagePath, pageBuffer)
          if (activeLanguage === undefined) {
            activeLanguage = await engine.detectLanguage(pagePath, exec.signal)
            primary = primaryModelFor(activeLanguage, mode)
            consensus = consensusModelFor(activeLanguage)
          }
          // A page that had to be turned a quarter is read back with a model of
          // its own script: the cheap Latin probe reads a Cyrillic page as
          // confident lookalike text in both directions. An upright page keeps
          // that cheap model, which is reliable when both probes read the same
          // band.
          if (autoOrient) {
            const runDirection = async (buffer, model) => {
              const direction = await detectDirection({
                buffer,
                recognize: probe => engine.recognizeBuffer(probe, model, exec.signal),
                signal: exec.signal,
              })
              return {
                ...direction,
                read: (direction.probes.upright ?? 0) + (direction.probes.flipped ?? 0),
              }
            }
            let direction = await runDirection(
              pageBuffer,
              pageAngle === 0 ? orientationProbe : probeModelFor(activeLanguage),
            )
            // A short image with few lines can defeat the projection, and then
            // the assumed axis reads nothing at all. One quarter-turn attempt
            // separates "sideways" from "blank or unreadable": the turn is kept
            // only when it makes the page readable.
            if (pageAngle === 0 && direction.read === 0) {
              const quarter = await rotateBuffer(pageBuffer, 90)
              const candidate = await runDirection(quarter, probeModelFor(activeLanguage))
              if (candidate.read > 0) {
                pageBuffer = quarter
                pageAngle = 90
                direction = candidate
              } else {
                direction = { angle: 0, probes: direction.probes, read: 0 }
              }
            }
            if (direction.angle !== 0) {
              pageBuffer = await rotateBuffer(pageBuffer, direction.angle)
              pageAngle = (pageAngle + direction.angle) % 360
            }
            if (pageAngle !== 0) {
              rotations.push({ page: pageNumber, angle: pageAngle, probes: direction.probes })
            }
          }
          if (region !== undefined) {
            const crop = await cropRegion(pageBuffer, region, { targetWidth: profile.targetWidth })
            pageBuffer = crop.buffer
          }
          let lines = []
          let pageText = ''
          if (forceVlm) {
            const answer = await recognizeWithVlm({ buffer: pageBuffer, vlm: config.vlm, signal: exec.signal })
            pageText = answer.text
            vlmPages.push(pageNumber)
            vlmModels.add(answer.provider.model)
          } else {
            const result = await engine.recognizeBuffer(pageBuffer, primary, exec.signal)
            lines = linesFromRegions(result.regions, { page: pageNumber })
            let pageConsensus
            if (profile.consensus && consensus !== undefined && region === undefined) {
              const second = await engine.recognizeBuffer(pageBuffer, consensus, exec.signal)
              const similarity = Number(
                textSimilarity(textFromLines(lines), second.text).toFixed(3),
              )
              pageConsensus = {
                models: [modelLabel(primary), modelLabel(consensus)],
                similarity,
                disagreements: similarity < CONSENSUS_THRESHOLD ? disagreements(lines, second.text) : [],
              }
              consensusChecks.push({ page: pageNumber, ...pageConsensus })
            }
            // Two models reading the page very differently means handwriting,
            // a photo or a non-text page: retrying weak lines cannot help, so
            // skip the expensive pass and flag the page for review instead.
            const hopeless = pageConsensus !== undefined && pageConsensus.similarity < 0.6
            if (!hopeless && profile.retryLimit > 0 && region === undefined) {
              const refined = await refineLines({
                lines,
                pageBuffer,
                model: primary,
                engine,
                profile,
                signal: exec.signal,
              })
              lines = refined.lines
              refinements.retried += refined.retried
              refinements.replaced += refined.replaced
            }
            // A Cyrillic page often carries English fragments; re-read Latin
            // lines with the Latin model instead of the Cyrillic one.
            if (!hopeless && profile.scriptRouting > 0 && region === undefined && familyOf(activeLanguage) === 'cyrillic') {
              const routed = await routeScriptLines({
                lines,
                pageBuffer,
                model: primaryModelFor('eng', mode),
                engine,
                limit: profile.scriptRouting,
                signal: exec.signal,
              })
              lines = routed.lines
              refinements.retried += routed.retried
              refinements.replaced += routed.replaced
            }
            // A detected table is also read cell by cell: each uncertain cell
            // is cropped and enlarged on its own, and the refined words replace
            // the ones the table was built from, so the table and the text
            // above it cannot disagree.
            if (!hopeless && wantTable && config.tableRefine
              && profile.cellRetryLimit > 0 && region === undefined) {
              const cellPass = await refineTableCells({
                lines,
                pageBuffer,
                model: primary,
                engine,
                profile,
                signal: exec.signal,
              })
              lines = cellPass.lines
              refinements.cellsRetried += cellPass.retried
              refinements.cellsReplaced += cellPass.replaced
            }
            const average = lines.length === 0
              ? 0
              : lines.reduce((sum, line) => sum + line.confidence, 0) / lines.length / 100
            const weak = pageConsensus !== undefined && pageConsensus.similarity < CONSENSUS_THRESHOLD
            if (config.vlm.auto && config.vlm.enabled && (weak || average < AUTO_VLM_CONFIDENCE)) {
              const answer = await recognizeWithVlm({ buffer: pageBuffer, vlm: config.vlm, signal: exec.signal })
              pageText = answer.text
              lines = []
              vlmPages.push(pageNumber)
              vlmModels.add(answer.provider.model)
            } else {
              pageText = textFromLines(lines)
            }
          }
          texts.push(multiPage ? `[страница ${page.page} из ${page.total}]\n${pageText}` : pageText)
          allLines.push(...lines)
        }

        const fullText = texts.join('\n\n').trim()
        const limit = Number.isFinite(args.max_text_chars) && args.max_text_chars > 0
          ? Math.min(Math.floor(args.max_text_chars), MAX_OUTPUT_CHARS)
          : config.maxTextChars
        const truncated = fullText.length > limit
        let output = truncated ? fullText.slice(0, limit) : fullText
        if (truncated) {
          output += `\n\n…(truncated: ${limit} of ${fullText.length} characters; set max_text_chars to change the limit)`
        }
        if (wantBoxes) {
          output += `\n\n=== блоки ===\n${JSON.stringify(blocksFromLines(allLines))}`
        }
        if (wantTable) {
          const table = buildMarkdownTable(allLines)
          output += `\n\n=== таблица ===\n${table || 'not detected'}`
        }
        if (wantReview) {
          const review = reviewFromLines(allLines, fullText)
          const consensusFlag = consensusChecks.some(check => check.similarity < CONSENSUS_THRESHOLD)
          const payload = {
            ...review,
            needsReview: review.needsReview || consensusFlag || vlmPages.length > 0,
            accuracy: mode,
            models: [
              ...(primary === undefined ? [] : [modelLabel(primary)]),
              ...(consensusChecks.length > 0 ? [modelLabel(consensus)] : []),
            ],
            refined: refinements,
            orientation: rotations.length === 0 ? undefined : rotations,
            consensus: consensusChecks.length === 0 ? undefined : consensusChecks,
            vlm: vlmPages.length === 0 ? undefined : { pages: vlmPages, models: [...vlmModels] },
            elapsedMs: Date.now() - startedAt,
            truncated,
          }
          output += `\n\n=== проверка ===\n${JSON.stringify(payload)}`
        }
        return output
      } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {})
        if (attachment?.cleanup) await attachment.cleanup()
      }
    },
  }
}

/** Normalize one conversation attachment into a PNG the engine can read. */
async function prepareAttachment(path, maxImageBytes, tempDir) {
  const info = await stat(path)
  if (!info.isFile()) throw new OcrError('OCR_INVALID_IMAGE', `attachment is not a file: ${path}`)
  if (info.size > maxImageBytes) {
    throw new OcrError('OCR_INVALID_IMAGE', `attachment too large (${info.size} bytes, max ${maxImageBytes})`)
  }
  const prepared = await preprocess(path)
  const file = join(tempDir, 'attachment.png')
  await writeFile(file, prepared)
  return file
}

/**
 * Cheap probe model of one language's own script, used only to read a page back
 * that had to be turned a quarter first.
 *
 * @param language - the language `detectLanguage` reported for the page.
 */
function probeModelFor(language) {
  return modelFor(language, 'v6-tiny')
}

/**
 * The settings the plugin is running with, plus the card's two operations.
 *
 * The settings object is mutated in place: the engine holds it as its config and
 * the tool definition closes over it, so a save from the card reaches both
 * without re-registering the tool.
 *
 * @param patchConfig - the plugin row's config from the profile.
 */
function createSettingsStore(patchConfig) {
  const file = settingsFilePath()
  let saved = readSettingsSync(file)
  const settings = resolveSettings(patchConfig, saved.values)
  const store = {
    /** The live settings object shared with the engine and the tool. */
    settings,
    /** The saved document path. */
    file,
    /** Whether the saved document is what supplies the current values. */
    state() {
      return {
        source: Object.keys(saved.values ?? {}).length === 0 ? 'patch' : 'saved',
        saved: Object.keys(saved.values ?? {}).length > 0,
        error: saved.error,
      }
    },
    /** What the card renders: the fields, the values, and copy in its language. */
    async describe(language) {
      const cachedUpdate = await readUpdateCache()
      return {
        fields: SETTING_FIELDS,
        values: flattenForCard(settings),
        defaults: defaultValues(),
        storage: { path: file, ...store.state() },
        readiness: {
          engine: await engineBinaryInstalled(settings.command),
          modelsDir: settings.modelsDir,
          timeoutMs: settings.timeoutMs,
        },
        update: {
          current: PACKAGE_VERSION,
          latest: cachedUpdate?.latest,
          available: cachedUpdate ? compareVersions(cachedUpdate.latest, PACKAGE_VERSION) > 0 : false,
        },
        // The card follows the interface language, so a new language is a new
        // `locale/<tag>.json` and nothing else.
        language: resolveLanguage(language),
        strings: settingsStrings(language),
      }
    },
    /**
     * Validate and persist a submitted document, then apply it live.
     *
     * @returns the canonical values and the rejected fields.
     */
    async save(input) {
      const { values, problems } = validateSettings(input)
      await writeSettings(values, file)
      // The document is stored nested; keep the in-memory copy in that shape so
      // the merge below reads exactly what a restart would read.
      saved = { values: unflattenSettings(values), error: undefined }
      Object.assign(settings, resolveSettings(patchConfig, saved.values))
      return { values, problems }
    },
  }
  return store
}

/** The settings as the card's flat field map. */
function flattenForCard(settings) {
  return {
    accuracy: settings.accuracy,
    language: settings.language,
    command: settings.command,
    modelsDir: settings.modelsDir,
    timeoutMs: settings.timeoutMs,
    autoOrient: settings.autoOrient,
    tableRefine: settings.tableRefine,
    'vlm.enabled': settings.vlm.enabled,
    'vlm.baseUrl': settings.vlm.providers[0]?.baseUrl ?? '',
    'vlm.model': settings.vlm.providers[0]?.model ?? '',
    'vlm.apiKeyEnv': settings.vlm.providers[0]?.apiKeyEnv ?? '',
  }
}

/** Register the OCR tool and report engine failures through tool errors. */
export function apply(ctx, config) {
  void ensureInbox().catch(() => {})
  const store = createSettingsStore(config)
  const engine = new OcrEngine({ runner: createRunner(ctx.subprocess), config: store.settings })
  ctx.tools.register(buildDefinition(store.settings, engine, ctx, store))
  // The settings card in the browser talks to this route: a profile without a
  // Web server simply has no card and keeps the tool.
  const installRoutes = (webServer, fiber) => installSettingsRoutes(webServer, fn => fiber.effect(fn), {
    describe: language => store.describe(language),
    save: input => store.save(input),
  })
  try {
    const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
    if (webServer && typeof webServer.register === 'function') installRoutes(webServer, ctx)
    else if (typeof ctx.inject === 'function') ctx.inject(['webServer'], sub => installRoutes(sub.webServer, sub))
  } catch {
    // A card is a convenience: never fail tool registration because of it.
  }
  // Teach the agent when to reach for OCR. The service is optional, so a
  // deployment without systemPrompt still loads the tool.
  try {
    const prompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
    if (prompt && typeof prompt.section === 'function') {
      prompt.section({ name: 'tool:ocr_image', order: OCR_PROMPT_ORDER, text: OCR_PROMPT_TEXT })
    }
  } catch {
    // Guidance is best-effort; never fail tool registration because of it.
  }
}
