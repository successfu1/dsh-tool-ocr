/**
 * nbocr engine driver: executable discovery, one engine process per
 * recognition, JSON parsing, automatic language detection, status/check and
 * self-provisioning.
 *
 * Every call spawns the standalone engine through the harness subprocess
 * service. That keeps the plugin free of native Node modules, isolates engine
 * crashes from the harness, and matches the engine's own invocation model.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { OcrError } from './errors.js'
import { installEngine, enginePath } from './install.js'
import { cyrillicShare, cjkShare, kanaShare, modelFor } from './lang.js'
import { engineFailure, parseRegions } from './process.js'
import { makeProbe } from './render.js'

/** Default model cache inside the harness home. */
export function defaultModelsDir() {
  return join(homedir(), '.dsh', 'ocr-cache', 'nbocr')
}

/** A minimal 1x1 transparent PNG used to probe the engine end to end. */
const PROBE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** Script shares that pick a recognition model. */
const CYRILLIC_SHARE_MIN = 0.1
const CJK_SHARE_MIN = 0.2
const KANA_SHARE_MIN = 0.1

/** Run a callback with a fresh temporary directory, always cleaned up. */
async function withTempDir(callback) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ocr-'))
  try {
    return await callback(dir)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** Model and dictionary files already downloaded into one models directory. */
export async function cachedModelFiles(dir) {
  const files = []
  const walk = async (current, depth) => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (depth > 0) await walk(join(current, entry.name), depth - 1)
      } else if (/\.(mnn|onnx|txt)$/i.test(entry.name)) {
        files.push(entry.name)
      }
    }
  }
  await walk(dir, 2)
  return files.sort()
}

/** The OCR engine bound to one plugin configuration. */
export class OcrEngine {
  constructor({ runner, config }) {
    this.runner = runner
    this.config = config
    this.commandPath = undefined
    this.bufferCounter = 0
  }

  /** Model cache directory, created on demand. */
  async modelsDir() {
    const dir = this.config.modelsDir || defaultModelsDir()
    await mkdir(dir, { recursive: true })
    return dir
  }

  /** Resolve the engine executable once, trying the configured path and known locations. */
  async ensureCommand(signal) {
    if (this.commandPath) return this.commandPath
    const candidates = []
    if (this.config.command) candidates.push(this.config.command)
    if (process.env.NBOCR_BIN) candidates.push(process.env.NBOCR_BIN)
    candidates.push(enginePath())
    candidates.push(process.platform === 'win32' ? 'nbocr.exe' : 'nbocr')
    const tried = []
    for (const candidate of candidates) {
      try {
        const resolved = await this.runner.resolve(candidate, signal)
        this.commandPath = resolved
        return resolved
      } catch (error) {
        tried.push(`${candidate} (${String((error && error.message) || error)})`)
      }
    }
    throw new OcrError(
      'OCR_UNAVAILABLE',
      `the OCR engine (nbocr) is not installed. Run the tool with action "install", or set the "command" setting to an nbocr executable. Tried: ${tried.join('; ')}`,
    )
  }

  /** Run one engine invocation and return its collected output. */
  async runEngine(args, signal) {
    const command = await this.ensureCommand(signal)
    const cwd = await this.modelsDir()
    let outcome
    try {
      outcome = await this.runner.run({ argv: [command, ...args], cwd, signal })
    } catch (error) {
      throw engineFailure(error, { command })
    }
    if (signal?.aborted) {
      throw Object.assign(new Error('OCR cancelled'), { name: 'AbortError' })
    }
    if (outcome.exitCode !== 0) {
      const detail = outcome.stderr.trim().slice(-600) || `exit code ${outcome.exitCode}`
      throw engineFailure(new Error(detail), { command, detail })
    }
    return outcome
  }

  /** Engine version banner. */
  async version(signal) {
    const outcome = await this.runEngine(['--version'], signal)
    return outcome.stdout.trim().split(/\r?\n/)[0] ?? ''
  }

  /**
   * Recognize one image file with one model selection.
   * @param imagePath - absolute path the engine process can read.
   * @param model - `{ det, lang }` from `modelFor`.
   * @param signal - caller cancellation.
   * @returns regions, joined text and elapsed milliseconds.
   */
  async recognizeFile(imagePath, model, signal) {
    const models = await this.modelsDir()
    const started = Date.now()
    const outcome = await this.runEngine(
      ['recognize', imagePath, '-d', model.det, '-l', model.lang, '-m', models, '-f', 'json', '--timing'],
      signal,
    )
    const regions = parseRegions(outcome.stdout)
    return {
      regions,
      text: regions.map(region => region.text).join('\n'),
      ms: Date.now() - started,
      model,
    }
  }

  /** Recognize the language probe of one image. */
  async recognizeProbe(probe, model, signal) {
    return await withTempDir(async (dir) => {
      const file = join(dir, 'probe.png')
      await writeFile(file, probe)
      return await this.recognizeFile(file, model, signal)
    })
  }

  /** Recognize an in-memory image (a crop or a prepared page) through a temp file. */
  async recognizeBuffer(buffer, model, signal) {
    return await withTempDir(async (dir) => {
      this.bufferCounter += 1
      const file = join(dir, `crop-${this.bufferCounter}.png`)
      await writeFile(file, buffer)
      return await this.recognizeFile(file, model, signal)
    })
  }

  /**
   * Detect the page language from a downscaled top-of-page probe.
   *
   * The default v6 model reads Latin and CJK. It cannot read Cyrillic — it
   * transliterates Russian into Latin lookalikes — so the Cyrillic model is the
   * only reliable witness for a Russian page. Both probes run for every file
   * (concurrently, once), which keeps detection under half a second.
   */
  async detectLanguage(imagePath, signal) {
    const probe = await makeProbe(imagePath)
    // The two probes touch disjoint model files, so they may run concurrently:
    // the default model is embedded, the Cyrillic model is script-specific.
    const [latin, cyrillic] = await Promise.all([
      this.recognizeProbe(probe, { det: this.config.detModel, lang: 'english' }, signal),
      this.recognizeProbe(probe, { det: 'v5', lang: 'cyrillic' }, signal),
    ])
    if (cjkShare(latin.text) >= CJK_SHARE_MIN) return 'chi_sim'
    if (kanaShare(latin.text) >= KANA_SHARE_MIN) return 'jpn'
    return cyrillicShare(cyrillic.text) >= CYRILLIC_SHARE_MIN ? 'rus' : 'eng'
  }

  /** Resolve a language request to one model, validating it eagerly. */
  modelFor(language) {
    return modelFor(language, this.config.detModel)
  }

  /** Readiness report that never throws. */
  async status(signal) {
    const models = this.config.modelsDir || defaultModelsDir()
    const files = await cachedModelFiles(models)
    let command
    let version
    let error
    try {
      command = await this.ensureCommand(signal)
      version = await this.version(signal)
    } catch (failure) {
      error = failure instanceof OcrError
        ? { code: failure.code, message: failure.message }
        : { code: 'OCR_ENGINE_FAILED', message: String((failure && failure.message) || failure) }
    }
    return {
      ready: Boolean(command),
      engine: 'nbocr',
      version,
      command,
      models: { path: models, files, ready: files.length > 0 },
      ...(error === undefined ? {} : { error }),
    }
  }

  /** Run one real recognition of a 1x1 probe image and report timings. */
  async check(signal) {
    const started = Date.now()
    try {
      await this.recognizeProbe(PROBE_PNG, { det: this.config.detModel, lang: 'english' }, signal)
      const models = this.config.modelsDir || defaultModelsDir()
      return {
        ready: true,
        engine: 'nbocr',
        version: await this.version(signal),
        probeMs: Date.now() - started,
        models: { path: models, files: await cachedModelFiles(models) },
      }
    } catch (failure) {
      return {
        ready: false,
        engine: 'nbocr',
        probeMs: Date.now() - started,
        error: failure instanceof OcrError
          ? { code: failure.code, message: failure.message }
          : { code: 'OCR_ENGINE_FAILED', message: String((failure && failure.message) || failure) },
      }
    }
  }

  /** Install the engine when missing, then warm the default model files. */
  async install(signal, onProgress) {
    const installed = await installEngine({ runner: this.runner, signal, onProgress })
    this.commandPath = installed.enginePath
    const version = await this.version(signal)
    const probe = await this.recognizeProbe(PROBE_PNG, { det: 'v5', lang: 'cyrillic' }, signal)
    const models = this.config.modelsDir || defaultModelsDir()
    return {
      ready: true,
      engine: 'nbocr',
      version,
      command: installed.enginePath,
      reused: installed.reused,
      probeMs: probe.ms,
      models: { path: models, files: await cachedModelFiles(models) },
    }
  }

  /** Whether the installed engine binary is present on disk. */
  installedOnDisk() {
    return existsSync(enginePath())
  }
}
