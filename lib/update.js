/**
 * "A newer version exists" check against the npm registry.
 *
 * The plugin never updates itself: DSH owns installation, so the most this
 * module does is notice a newer published version and let the tool output and
 * the settings card say so. The check is cached for a day, keeps no state
 * beyond one JSON file, and never throws — an offline machine simply gets no
 * notice.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Where the last successful check is remembered. */
export const UPDATE_CACHE_FILE = join(homedir(), '.dsh', 'ocr-cache', 'update-check.json')

/** How long a check is trusted before the registry is asked again. */
export const UPDATE_TTL_MS = 24 * 60 * 60 * 1000

const DEFAULT_REGISTRY = 'https://registry.npmjs.org'

/** The cache path, overridable for tests and unusual installs. */
export function updateCachePath(env = process.env) {
  const override = String(env.DSH_OCR_UPDATE_CACHE ?? '').trim()
  return override === '' ? UPDATE_CACHE_FILE : override
}

/**
 * Compare two `x.y.z` versions, ignoring anything after a `-`.
 *
 * @returns a negative number when `left` is older, zero when equal, positive
 *   when newer.
 */
export function compareVersions(left, right) {
  const parse = (version) => String(version ?? '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map(part => Number.parseInt(part, 10))
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < 3; index += 1) {
    const first = Number.isFinite(a[index]) ? a[index] : 0
    const second = Number.isFinite(b[index]) ? b[index] : 0
    if (first !== second) return first - second
  }
  return 0
}

/**
 * The version a registry currently publishes as `latest`.
 *
 * @param options.name - the package name, `@scope/name`.
 * @param options.registry - registry base URL; npm's own by default.
 * @param options.timeoutMs - deadline of the request, 10 s by default.
 * @param options.signal - caller cancellation.
 * @param options.fetchImpl - fetch to use; the global one by default.
 */
export async function latestVersion({ name, registry = DEFAULT_REGISTRY, timeoutMs = 10_000, signal, fetchImpl }) {
  const call = fetchImpl ?? globalThis.fetch
  if (typeof call !== 'function') throw new Error('fetch is not available')
  // `/latest` answers one small manifest instead of the whole packument.
  const url = `${registry.replace(/\/$/, '')}/${encodeURIComponent(name)}/latest`
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = typeof AbortSignal.any === 'function'
    ? AbortSignal.any([timeout, signal].filter(Boolean))
    : timeout
  const response = await call(url, { signal: combined, headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`registry answered ${response.status}`)
  const manifest = await response.json()
  const version = typeof manifest?.version === 'string' ? manifest.version : ''
  if (version === '') throw new Error('the registry manifest has no version')
  return version
}

/** Read the cached check, or undefined when it is missing or unreadable. */
export async function readUpdateCache(cachePath = updateCachePath()) {
  try {
    const parsed = JSON.parse(await readFile(cachePath, 'utf8'))
    if (typeof parsed?.latest !== 'string' || typeof parsed?.checkedAt !== 'string') return undefined
    return parsed
  } catch {
    return undefined
  }
}

/** Persist one check result; failures are ignored — the cache is an optimisation. */
async function writeUpdateCache(cachePath, entry) {
  try {
    await mkdir(dirname(cachePath), { recursive: true })
    await writeFile(cachePath, `${JSON.stringify(entry, null, 2)}\n`)
  } catch {
    // A read-only home directory only costs another request next time.
  }
}

/**
 * Whether a newer version is published, using the cache when it is fresh.
 *
 * Never throws: a network failure or a bad answer resolves to
 * `{ available: false, error }`, and the next call tries again.
 *
 * @returns `{ latest, checkedAt, available, error }`.
 */
export async function checkForUpdate({
  name,
  current,
  registry = DEFAULT_REGISTRY,
  ttlMs = UPDATE_TTL_MS,
  now = Date.now(),
  cachePath = updateCachePath(),
  timeoutMs = 10_000,
  signal,
  fetchImpl,
}) {
  const cached = await readUpdateCache(cachePath)
  if (cached) {
    const age = now - Date.parse(cached.checkedAt)
    if (Number.isFinite(age) && age >= 0 && age < ttlMs) {
      return { ...cached, available: compareVersions(cached.latest, current) > 0 }
    }
  }
  try {
    const latest = await latestVersion({ name, registry, timeoutMs, signal, fetchImpl })
    const entry = { latest, checkedAt: new Date(now).toISOString() }
    await writeUpdateCache(cachePath, entry)
    return { ...entry, available: compareVersions(latest, current) > 0 }
  } catch (error) {
    return {
      latest: cached?.latest,
      checkedAt: cached?.checkedAt,
      available: false,
      error: String((error && error.message) || error),
    }
  }
}

/** The one-line note the tool output carries when a newer version is published. */
export function updateNoticeLine({ latest, current }) {
  return `⬆ UPDATE AVAILABLE: ${latest} is published (this is ${current}). Ask the user to update the plugin: Plugins → Installed → Update.`
}
