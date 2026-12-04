/**
 * User-editable settings stored outside the Cordis patch.
 *
 * The tool's plugin row keeps its configuration in the profile patch, which a
 * user edits by hand. The settings card on the Plugins page needs a writable
 * target that survives restarts without rewriting that YAML, so the card saves
 * a small JSON document here and the plugin resolves its effective settings as
 * `patch config ← this file`. A field the card never wrote keeps the value the
 * patch supplies, including `!!js` expressions the patch itself uses.
 *
 * Everything in this module is pure or filesystem-local so the card's host
 * routes and the offline test suite share exactly one validator.
 */
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { SUPPORTED_LANGUAGES } from './lang.js'
import { ACCURACY_MODES, DEFAULT_ACCURACY } from './modes.js'

/** Default location of the saved settings document. */
export const SETTINGS_FILE = join(homedir(), '.dsh', 'ocr-cache', 'settings.json')

/** Bounds accepted for the cooperative tool-call timeout. */
export const TIMEOUT_MIN_MS = 1_000
export const TIMEOUT_MAX_MS = 600_000

/** Longest accepted path, language or model string. */
const MAX_TEXT = 1_024

/** Longest accepted JSON body of one settings save. */
export const MAX_SETTINGS_BODY = 64 * 1024

/**
 * The editable fields, in card order.
 *
 * The Host serves this list to the card, so the card never hard-codes a field,
 * its bounds, or its default: adding a setting here is enough to render it.
 * `key` is the flattened path the card sends back; storage nests it again.
 */
export const SETTING_FIELDS = [
  {
    key: 'accuracy',
    kind: 'select',
    labelKey: 'fieldAccuracy',
    helpKey: 'helpAccuracy',
    options: [...ACCURACY_MODES],
    default: DEFAULT_ACCURACY,
  },
  {
    key: 'language',
    kind: 'text',
    labelKey: 'fieldLanguage',
    helpKey: 'helpLanguage',
    placeholder: 'auto, rus, eng, rus+eng',
    default: 'auto',
  },
  {
    key: 'command',
    kind: 'text',
    labelKey: 'fieldCommand',
    helpKey: 'helpCommand',
    placeholder: 'C:\\Users\\<you>\\.dsh\\ocr-engine\\nbocr.exe',
    default: '',
  },
  {
    key: 'modelsDir',
    kind: 'text',
    labelKey: 'fieldModels',
    helpKey: 'helpModels',
    placeholder: 'C:\\Users\\<you>\\.dsh\\ocr-cache\\nbocr',
    default: '',
  },
  {
    key: 'timeoutMs',
    kind: 'number',
    labelKey: 'fieldTimeout',
    helpKey: 'helpTimeout',
    min: TIMEOUT_MIN_MS,
    max: TIMEOUT_MAX_MS,
    step: 1_000,
    default: 180_000,
  },
  {
    key: 'autoOrient',
    kind: 'switch',
    labelKey: 'fieldOrient',
    helpKey: 'helpOrient',
    default: true,
  },
  {
    key: 'tableRefine',
    kind: 'switch',
    labelKey: 'fieldTable',
    helpKey: 'helpTable',
    default: true,
  },
  {
    key: 'vlm.enabled',
    kind: 'switch',
    labelKey: 'fieldVlm',
    helpKey: 'helpVlm',
    default: false,
  },
  {
    key: 'vlm.baseUrl',
    kind: 'text',
    labelKey: 'fieldVlmBase',
    helpKey: 'helpVlmBase',
    placeholder: 'http://127.0.0.1:11434/v1',
    default: '',
  },
  {
    key: 'vlm.model',
    kind: 'text',
    labelKey: 'fieldVlmModel',
    helpKey: 'helpVlmModel',
    placeholder: 'qwen2.5-vl',
    default: '',
  },
  {
    key: 'vlm.apiKeyEnv',
    kind: 'text',
    labelKey: 'fieldVlmKey',
    helpKey: 'helpVlmKey',
    placeholder: 'OPENAI_API_KEY',
    default: '',
  },
]

/** The settings document path, overridable for tests and unusual installs. */
export function settingsFilePath() {
  const override = String(process.env.DSH_OCR_SETTINGS ?? '').trim()
  return override === '' ? SETTINGS_FILE : override
}

/** Values of every editable field, all at their defaults. */
export function defaultValues() {
  const flat = {}
  for (const field of SETTING_FIELDS) flat[field.key] = field.default
  return flat
}

/** Turn a nested settings object into `{ 'vlm.enabled': true, … }`. */
export function flattenSettings(values) {
  const flat = {}
  const walk = (value, prefix) => {
    if (value === null || value === undefined) return
    if (typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) walk(child, prefix === '' ? key : `${prefix}.${key}`)
      return
    }
    flat[prefix] = value
  }
  walk(values ?? {}, '')
  return flat
}

/** Turn `{ 'vlm.enabled': true }` back into a nested object. */
export function unflattenSettings(flat) {
  const nested = {}
  for (const [path, value] of Object.entries(flat ?? {})) {
    const keys = path.split('.').filter(key => key !== '')
    if (keys.length === 0) continue
    let node = nested
    for (const key of keys.slice(0, -1)) {
      if (typeof node[key] !== 'object' || node[key] === null) node[key] = {}
      node = node[key]
    }
    node[keys[keys.length - 1]] = value
  }
  return nested
}

/** Longest accepted language expression: `auto`, `rus`, or `rus+eng`. */
function languageToken(token) {
  return token === 'auto' || SUPPORTED_LANGUAGES.includes(token)
}

/** Validate one flat language expression; returns its canonical form or undefined. */
function normalizeLanguage(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (text === '') return undefined
  if (text.includes('+')) {
    // `auto` names the whole-page probe; inside a combination it means nothing.
    const tokens = text.split('+').map(token => token.trim()).filter(token => token !== '')
    return tokens.every(token => token !== 'auto' && languageToken(token)) ? tokens.join('+') : false
  }
  return languageToken(text) ? text : false
}

/** Read one whole number inside bounds; `undefined` when it is not a number. */
function wholeNumber(value, min, max) {
  const number = typeof value === 'string' && value.trim() === '' ? Number.NaN : Number(value)
  if (!Number.isFinite(number)) return undefined
  return Math.min(Math.max(Math.round(number), min), max)
}

/** Read a trimmed string field, or `undefined` when it is not a usable string. */
function text(value, { allowEmpty = true } = {}) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length > MAX_TEXT) return undefined
  if (trimmed === '' && !allowEmpty) return undefined
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(trimmed)) return undefined
  return trimmed
}

/** Coerce a JSON boolean, accepting the strings a form may send. */
function flag(value) {
  if (typeof value === 'boolean') return value
  if (value === 'true' || value === 1 || value === '1') return true
  if (value === 'false' || value === 0 || value === '0') return false
  return undefined
}

/**
 * Validate a submitted settings document.
 *
 * Every problem names the field, and a field with a problem keeps its default
 * instead of rejecting the save: a card that mistypes one number must not lose
 * the other edits the user made in the same form.
 *
 * @param input - nested or flat settings sent by the card.
 * @returns the canonical flat values and the list of rejected fields.
 */
export function validateSettings(input) {
  const flat = flattenSettings(input)
  const values = defaultValues()
  const problems = []
  const reject = (field, message) => problems.push({ field, message })

  for (const field of SETTING_FIELDS) {
    if (!(field.key in flat)) continue
    const raw = flat[field.key]
    switch (field.kind) {
      case 'select': {
        const value = String(raw ?? '').trim().toLowerCase()
        if (!field.options.includes(value)) {
          reject(field.key, `expected one of ${field.options.join(', ')}`)
          break
        }
        values[field.key] = value
        break
      }
      case 'number': {
        // A cleared number field means "keep the default", not a rejected form.
        if (raw === '' || raw === null || raw === undefined) break
        const number = wholeNumber(raw, field.min, field.max)
        if (number === undefined) {
          reject(field.key, `expected a number between ${field.min} and ${field.max}`)
          break
        }
        values[field.key] = number
        break
      }
      case 'switch': {
        const value = flag(raw)
        if (value === undefined) {
          reject(field.key, 'expected true or false')
          break
        }
        values[field.key] = value
        break
      }
      default: {
        const value = text(raw)
        if (value === undefined) {
          reject(field.key, 'expected text')
          break
        }
        values[field.key] = value
      }
    }
  }

  // Cross-field rules the per-field pass cannot express.
  const language = normalizeLanguage(values.language)
  if (language === false) {
    reject('language', `expected "auto" or a language from ${SUPPORTED_LANGUAGES.slice(0, 6).join(', ')}, …`)
    values.language = defaultValues().language
  } else if (language !== undefined) {
    values.language = language
  }

  const baseUrl = values['vlm.baseUrl']
  if (baseUrl !== '') {
    let parsed
    try {
      parsed = new URL(baseUrl)
    } catch {
      reject('vlm.baseUrl', 'expected an http(s) URL')
      values['vlm.baseUrl'] = ''
    }
    if (parsed && !/^https?:$/.test(parsed.protocol)) {
      reject('vlm.baseUrl', 'expected an http(s) URL')
      values['vlm.baseUrl'] = ''
    }
  }

  const apiKeyEnv = values['vlm.apiKeyEnv']
  if (apiKeyEnv !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) {
    reject('vlm.apiKeyEnv', 'expected an environment variable name')
    values['vlm.apiKeyEnv'] = ''
  }

  if (values['vlm.enabled'] === true && (values['vlm.baseUrl'] === '' || values['vlm.model'] === '')) {
    reject('vlm.enabled', 'an enabled vision model needs a base URL and a model name')
    values['vlm.enabled'] = false
  }

  return { values, problems }
}

/**
 * Read the saved settings document.
 *
 * A missing file means "nothing saved yet". A corrupt file is reported and
 * ignored rather than erased: the user's next save rewrites it.
 *
 * @param file - document path, defaults to {@link settingsFilePath}.
 * @returns the stored document, or an empty one plus the read error.
 */
export function readSettingsSync(file = settingsFilePath()) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    const code = error && error.code
    return code === 'ENOENT' ? { values: {}, error: undefined } : { values: {}, error: String((error && error.message) || error) }
  }
  try {
    const parsed = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { values: {}, error: 'settings document must be a JSON object' }
    }
    return { values: parsed, error: undefined }
  } catch (error) {
    return { values: {}, error: `settings document is not valid JSON: ${String((error && error.message) || error)}` }
  }
}

/** Write the settings document atomically so a reader never sees half a file. */
export async function writeSettings(values, file = settingsFilePath()) {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}`
  await writeFile(temporary, `${JSON.stringify(unflattenSettings(values), null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, file)
  return file
}

/** Merge the saved vision settings over the patch value. */
function mergeVlm(base, stored) {
  if (stored === undefined || stored === null || typeof stored !== 'object') return base
  const providers = Array.isArray(base?.providers) ? [...base.providers] : []
  const baseUrl = typeof stored.baseUrl === 'string' ? stored.baseUrl.trim() : ''
  const model = typeof stored.model === 'string' ? stored.model.trim() : ''
  const apiKeyEnv = typeof stored.apiKeyEnv === 'string' ? stored.apiKeyEnv.trim() : ''
  if (baseUrl !== '' && model !== '') providers.unshift({ baseUrl, model, apiKeyEnv })
  const enabled = typeof stored.enabled === 'boolean' ? stored.enabled : base?.enabled === true
  return {
    ...(base ?? {}),
    enabled,
    auto: base?.auto === true,
    providers,
  }
}

/** Fields the saved document carries; missing ones keep the patch value. */
const OVERLAY_KEYS = ['accuracy', 'language', 'command', 'modelsDir', 'timeoutMs', 'autoOrient', 'tableRefine']

/**
 * Compose the effective raw configuration: the plugin row's config with the
 * saved document laid over it.
 *
 * The result is an ordinary config object for `resolveConfig`, so validation,
 * defaults and bounds keep living in one place.
 *
 * @param config - the plugin row's config from the profile.
 * @param stored - the saved settings document.
 */
export function mergeSettingsConfig(config, stored) {
  const base = config ?? {}
  const merged = { ...base }
  for (const key of OVERLAY_KEYS) {
    if (!(key in (stored ?? {}))) continue
    const value = stored[key]
    if (value === undefined || value === null) continue
    if (typeof value === 'string' && value.trim() === '') continue
    merged[key] = value
  }
  if ('vlm' in (stored ?? {})) merged.vlm = mergeVlm(base.vlm, stored.vlm)
  return merged
}
