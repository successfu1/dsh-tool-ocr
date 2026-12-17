/**
 * Accuracy modes: how much work the tool spends to get the text right.
 *
 * The priority order is accuracy, then speed, then weight, so the default is
 * `high` (PP-OCRv6 small) with a targeted second pass over weak lines; `max`
 * adds the medium tier and a full-page consensus check; `fast` keeps the old
 * single tiny-model pass.
 *
 * Besides the recognition tier, a profile carries two extra passes that only
 * pay for themselves on the pages that need them: `autoOrient` decides whether
 * the page is turned before anything else runs, and `cellRetry*` re-reads the
 * uncertain cells of a detected table. Both are switched off in `fast`.
 */

/** Supported accuracy modes, ordered from cheapest to most thorough. */
export const ACCURACY_MODES = ['fast', 'high', 'max']

/** Default mode: the best accuracy/speed balance for everyday documents. */
export const DEFAULT_ACCURACY = 'high'

/** Per-mode engine behaviour. */
export const ACCURACY_PROFILES = {
  fast: {
    mode: 'fast',
    tier: 'v6-tiny',
    targetWidth: 1000,
    upscaleBelow: 1000,
    scaleCap: 3,
    deskew: false,
    retryBelow: null,
    retryLimit: 0,
    retryScaleCap: 2,
    retryBudgetMs: 0,
    scriptRouting: 0,
    consensus: false,
    autoOrient: false,
    cellRetryBelow: null,
    cellRetryLimit: 0,
    cellBudgetMs: 0,
  },
  high: {
    mode: 'high',
    tier: 'v6-small',
    targetWidth: 1200,
    upscaleBelow: 900,
    scaleCap: 4,
    deskew: true,
    retryBelow: 85,
    retryLimit: 12,
    retryScaleCap: 3,
    retryBudgetMs: 2500,
    scriptRouting: 12,
    consensus: false,
    autoOrient: true,
    cellRetryBelow: 80,
    cellRetryLimit: 12,
    cellBudgetMs: 1500,
  },
  max: {
    mode: 'max',
    tier: 'v6-medium',
    targetWidth: 1500,
    upscaleBelow: 1000,
    scaleCap: 4,
    deskew: true,
    retryBelow: 92,
    retryLimit: 24,
    retryScaleCap: 3,
    retryBudgetMs: 5000,
    scriptRouting: 24,
    consensus: true,
    autoOrient: true,
    cellRetryBelow: 88,
    cellRetryLimit: 24,
    cellBudgetMs: 2500,
  },
}

/** Normalize a requested accuracy mode; unknown values fall back to the default. */
export function normalizeAccuracy(value) {
  const mode = String(value ?? '').trim().toLowerCase()
  return ACCURACY_MODES.includes(mode) ? mode : DEFAULT_ACCURACY
}

/** Profile for one mode. */
export function profileFor(value) {
  return ACCURACY_PROFILES[normalizeAccuracy(value)]
}

/** Human-readable model label for the review section. */
export function modelLabel(model) {
  return `${model?.det ?? '?'}/${model?.lang ?? '?'}`
}
