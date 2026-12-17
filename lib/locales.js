/**
 * The card's own copy, read from the plugin's `locale/*.json` files.
 *
 * The plugin already ships one locale file per language for its title and
 * description; the settings card keeps its labels in the same file under
 * `settings`. That way a new interface language is a new `locale/<tag>.json`,
 * not a new branch in the browser bundle: the card asks the Host for the copy
 * of the language the interface is in, and the Host merges that file over
 * English.
 *
 * The files are small and read at most once per language per process, so a card
 * open and a settings save cost no extra I/O worth measuring.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The language every missing translation falls back to. */
export const FALLBACK_LANGUAGE = 'en'

/** Directory holding `locale/<tag>.json`, resolved from this module. */
export const LOCALES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'locale')

/** Shortest accepted language tag; anything else is treated as absent. */
const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i

/** One parsed locale file per language, or `null` when it is unreadable. */
const cache = new Map()

/** Normalize a language tag, or undefined when it cannot name a locale file. */
export function normalizeLanguageTag(value) {
  const tag = String(value ?? '').trim().toLowerCase().replace('_', '-')
  if (!LANGUAGE_PATTERN.test(tag)) return undefined
  // `ru-RU` and `ru` share a file; the region adds nothing here.
  return tag.split('-')[0]
}

/** Read and parse one locale file; unreadable or malformed files read as empty. */
function loadLocaleFile(language) {
  const key = normalizeLanguageTag(language) ?? FALLBACK_LANGUAGE
  if (cache.has(key)) return cache.get(key)
  const file = join(LOCALES_DIR, `${key}.json`)
  let document = null
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) document = parsed
    }
  } catch {
    document = null
  }
  cache.set(key, document)
  return document
}

/** Languages the plugin ships copy for. */
export function availableLanguages() {
  try {
    return readdirSync(LOCALES_DIR)
      .filter(name => /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?\.json$/i.test(name))
      .map(name => name.replace(/\.json$/i, ''))
      .sort()
  } catch {
    return []
  }
}

/** The `settings` section of one locale file, or an empty object. */
function settingsSection(language) {
  const document = loadLocaleFile(language)
  const section = document?.settings
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return {}
  return Object.fromEntries(
    Object.entries(section).filter(([, value]) => typeof value === 'string'),
  )
}

/**
 * The card's copy for one language: the language's own strings over English.
 *
 * @param language - the interface language the card reported.
 * @returns a flat `{ key: text }` map; English when the language is unknown.
 */
export function settingsStrings(language) {
  const base = settingsSection(FALLBACK_LANGUAGE)
  const own = normalizeLanguageTag(language) === FALLBACK_LANGUAGE
    ? {}
    : settingsSection(normalizeLanguageTag(language))
  return { ...base, ...own }
}

/** The language the returned copy is effectively in. */
export function resolveLanguage(language) {
  const tag = normalizeLanguageTag(language)
  if (tag === undefined) return FALLBACK_LANGUAGE
  return Object.keys(settingsSection(tag)).length === 0 ? FALLBACK_LANGUAGE : tag
}

/** Forget parsed files; used by tests that rewrite a locale between cases. */
export function clearLocaleCache() {
  cache.clear()
}
