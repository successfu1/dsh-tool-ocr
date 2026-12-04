/**
 * Language -> nbocr model selection, and the script statistics used by the
 * automatic language probe.
 *
 * nbocr exposes three v6 detection/recognition tiers (one multilingual model
 * per tier) plus PP-OCRv5 script-specific recognition models. Codes stay
 * familiar (Tesseract-style: `rus`, `eng`, `chi_sim`, …), but one recognition
 * model is used per page.
 */
import { OcrError } from './errors.js'
import { ACCURACY_PROFILES, normalizeAccuracy } from './modes.js'

/** Detection/recognition tiers of PP-OCRv6. */
export const V6_TIERS = new Set(['v6-tiny', 'v6-small', 'v6-medium'])

/** v6 tiers whose recognition charset covers the official 50 languages. */
const FULL_V6_TIERS = new Set(['v6-small', 'v6-medium'])

/** Script family of one language code. */
const FAMILY = new Map()
const define = (family, codes) => {
  for (const code of codes) FAMILY.set(code, family)
}

define('cyrillic', [
  'rus', 'ukr', 'bel', 'bul', 'srp', 'mkd', 'bos', 'kaz', 'kir', 'tgk', 'mon', 'bak', 'che', 'oss', 'udm',
])
define('latin', [
  'eng', 'deu', 'fra', 'spa', 'por', 'ita', 'nld', 'pol', 'ces', 'slk', 'swe', 'nor', 'dan', 'fin', 'hun',
  'ron', 'tur', 'ind', 'msa', 'vie', 'cat', 'hrv', 'slv', 'lit', 'lav', 'est', 'eus', 'glg', 'isl', 'sqi',
  'afr', 'swa', 'fil', 'tgl', 'cym', 'gle', 'lat', 'epo',
])
define('cjk', ['chi_sim', 'chi_tra'])
define('japanese', ['jpn'])
define('korean', ['kor'])
define('arabic', ['ara', 'fas', 'urd'])
define('devanagari', ['hin', 'mar', 'nep'])
define('greek', ['ell'])
define('tamil', ['tam'])
define('telugu', ['tel'])
define('thai', ['tha'])

/** Language codes accepted by the `language` parameter. */
export const SUPPORTED_LANGUAGES = [...FAMILY.keys()].sort()

/** Families ordered by how specific their model is; the first match wins. */
const FAMILY_PRIORITY = [
  'cyrillic', 'japanese', 'korean', 'arabic', 'devanagari', 'greek', 'tamil', 'telugu', 'thai', 'cjk', 'latin',
]

/** Normalize a configured detection tier; unknown values fall back to v6-tiny. */
export function normalizeDetModel(value) {
  const tier = String(value ?? '').trim().toLowerCase()
  return V6_TIERS.has(tier) ? tier : 'v6-tiny'
}

/**
 * Map one language family onto a concrete nbocr model selection.
 * @param family - script family of the requested language.
 * @param detModel - configured PP-OCRv6 detection tier.
 * @returns {{ det: string, lang: string }} nbocr `-d` and `-l` values.
 */
function modelForFamily(family, detModel) {
  switch (family) {
    case 'cyrillic': return { det: 'v5', lang: 'cyrillic' }
    case 'korean': return { det: 'v5', lang: 'korean' }
    case 'arabic': return { det: 'v5', lang: 'arabic' }
    case 'devanagari': return { det: 'v5', lang: 'devanagari' }
    case 'greek': return { det: 'v5', lang: 'greek' }
    case 'tamil': return { det: 'v5', lang: 'tamil' }
    case 'telugu': return { det: 'v5', lang: 'telugu' }
    case 'thai': return { det: 'v5', lang: 'thai' }
    // PP-OCRv6 tiny has no kana; the v5 Chinese model covers Japanese.
    case 'japanese':
      return FULL_V6_TIERS.has(detModel)
        ? { det: detModel, lang: 'japanese' }
        : { det: 'v5', lang: 'chinese' }
    case 'cjk': return { det: detModel, lang: 'chinese' }
    default: return { det: detModel, lang: 'english' }
  }
}

/**
 * Resolve a language request ("rus", "eng+chi_sim", …) to one nbocr model.
 * Throws OCR_INVALID_IMAGE for an unknown code, so a typo never silently reads
 * the page with the wrong script.
 */
export function modelFor(language, detModel = 'v6-tiny') {
  const parts = String(language ?? '')
    .split('+')
    .map(part => part.trim().toLowerCase())
    .filter(Boolean)
  if (parts.length === 0) throw new OcrError('OCR_INVALID_IMAGE', 'empty language')
  const families = new Set()
  for (const part of parts) {
    const family = FAMILY.get(part)
    if (!family) {
      throw new OcrError(
        'OCR_INVALID_IMAGE',
        `unsupported language code: "${part}" (supported: ${SUPPORTED_LANGUAGES.join(', ')})`,
      )
    }
    families.add(family)
  }
  const chosen = FAMILY_PRIORITY.find(family => families.has(family)) ?? 'latin'
  const model = modelForFamily(chosen, normalizeDetModel(detModel))
  return { ...model, family: chosen, language: parts.join('+') }
}

/** Count letters, so script shares ignore digits and punctuation. */
function letterCount(text) {
  return (String(text ?? '').match(/\p{L}/gu) ?? []).length
}
export function scriptShare(text, pattern) {
  const letters = letterCount(text)
  if (letters === 0) return 0
  return (String(text ?? '').match(pattern) ?? []).length / letters
}

const CYRILLIC = /[\u0400-\u04FF]/gu
const KANA = /[\u3040-\u30FF]/gu
const CJK = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/gu

/** Share of Cyrillic letters in recognized text. */
export function cyrillicShare(text) {
  return scriptShare(text, CYRILLIC)
}

/** Share of CJK ideographs in recognized text. */
export function cjkShare(text) {
  return scriptShare(text, CJK)
}

/** Share of Japanese kana in recognized text. */
export function kanaShare(text) {
  return scriptShare(text, KANA)
}

/** Mean confidence (0..1) over recognized regions. */
export function meanConfidence(regions) {
  const values = (regions ?? []).map(region => Number(region?.confidence)).filter(value => Number.isFinite(value))
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** Script family of a language request, or undefined for an unknown code. */
export function familyOf(language) {
  const parts = String(language ?? '')
    .split('+')
    .map(part => part.trim().toLowerCase())
    .filter(Boolean)
  const families = new Set(parts.map(part => FAMILY.get(part)).filter(Boolean))
  return FAMILY_PRIORITY.find(family => families.has(family))
}

/**
 * Primary recognition model for one language request and accuracy mode.
 * Script-specific families keep their PP-OCRv5 model (there is no v6 tier for
 * them); Latin and CJK follow the requested PP-OCRv6 tier.
 */
export function primaryModelFor(language, accuracy) {
  const profile = ACCURACY_PROFILES[normalizeAccuracy(accuracy)]
  return modelFor(language, profile.tier)
}

/**
 * Second model used by the `max` consensus check. Returns undefined when the
 * family has no comparable alternative model.
 */
export function consensusModelFor(language) {
  switch (familyOf(language)) {
    case 'cyrillic': return { det: 'v5', lang: 'eslav' }
    case 'latin': return { det: 'v6-tiny', lang: 'english' }
    case 'cjk': return { det: 'v6-tiny', lang: 'chinese' }
    case 'japanese': return { det: 'v5', lang: 'chinese' }
    default: return undefined
  }
}
