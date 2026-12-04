/**
 * The settings card's Host endpoint.
 *
 * The card renders on the Plugins page in the browser and cannot import the
 * Host half, so it talks to one loopback route:
 *
 *   GET  /dsh-tool-ocr/settings  → the editable fields, their current values,
 *                                  the defaults, and where the values live
 *   POST /dsh-tool-ocr/settings  { values }  → validate, persist, apply live
 *
 * Only the shape of the route lives here: validation and persistence belong to
 * `lib/settings.js` and the caller, which keeps the request handling testable
 * without a Web server.
 */
import { MAX_SETTINGS_BODY } from './settings.js'

/** The only route this plugin serves. */
export const SETTINGS_PATH = '/dsh-tool-ocr/settings'

/** Longest request path accepted before routing refuses it. */
const MAX_PATH = 512

/**
 * The interface language a request asked the copy in.
 *
 * The card names its own interface language, so the Host never guesses it; an
 * unknown or malformed value simply falls back to English copy.
 */
export function languageOf(url) {
  const query = String(url ?? '').split('?')[1] ?? ''
  for (const pair of query.split('&')) {
    const [key, value = ''] = pair.split('=')
    if (key !== 'lang') continue
    try {
      return decodeURIComponent(value).toLowerCase()
    } catch {
      return ''
    }
  }
  return ''
}

/**
 * Whether a request may write the settings.
 *
 * A browser request from another origin always carries an `Origin`; comparing
 * it with the `Host` the page used refuses a cross-site POST that would
 * otherwise ride the user's session. Requests without `Origin` (a same-origin
 * GET, a CLI probe) are accepted.
 */
export function originAllowed(origin, host) {
  if (origin === undefined || origin === null || origin === '') return true
  let parsed
  try {
    parsed = new URL(String(origin))
  } catch {
    return false
  }
  return typeof host === 'string' && host !== '' && parsed.host === host
}

/** Read a request body up to {@link MAX_SETTINGS_BODY} bytes. */
export async function readJsonBody(request, limit = MAX_SETTINGS_BODY) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new Error(`request body larger than ${limit} bytes`)
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (raw === '') return undefined
  return JSON.parse(raw)
}

/**
 * Answer one settings request.
 *
 * @param options.method - HTTP method of the request.
 * @param options.body - parsed JSON body, when the request carried one.
 * @param options.origin - the request's `Origin`, if any.
 * @param options.host - the request's `Host` header.
 * @param options.language - the interface language the card is in.
 * @param options.describe - returns the current card state, localized into
 *   `language`.
 * @param options.save - validates and persists submitted values; resolves to
 *   `{ values, problems }`.
 * @returns the HTTP status and JSON payload to send.
 */
export async function handleSettingsRequest({ method, body, origin, host, language, describe, save }) {
  if (!originAllowed(origin, host)) {
    return { status: 403, payload: { ok: false, code: 'forbidden', error: 'cross-origin request' } }
  }
  if (method === 'GET' || method === 'HEAD') {
    try {
      return { status: 200, payload: { ok: true, ...await describe(language) } }
    } catch (error) {
      return { status: 500, payload: { ok: false, code: 'internal', error: String((error && error.message) || error) } }
    }
  }
  if (method !== 'POST') {
    return { status: 405, payload: { ok: false, code: 'method', error: 'GET or POST only' } }
  }
  const input = body !== null && typeof body === 'object' && !Array.isArray(body) && 'values' in body
    ? body.values
    : body
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { status: 400, payload: { ok: false, code: 'invalid', error: 'expected a "values" object' } }
  }
  const asked = typeof body?.language === 'string' ? body.language : language
  try {
    const result = await save(input)
    const problems = result.problems ?? []
    // The write already happened, so a failing describe must not turn a saved
    // document into an error the card would retry.
    let state
    try {
      state = await describe(asked)
    } catch {
      state = undefined
    }
    return {
      status: problems.length === 0 ? 200 : 400,
      payload: {
        ok: problems.length === 0,
        ...problems.length === 0 ? {} : { code: 'invalid', error: 'some fields were rejected' },
        values: result.values,
        problems,
        ...state === undefined ? {} : {
          fields: state.fields,
          defaults: state.defaults,
          storage: state.storage,
          readiness: state.readiness,
          strings: state.strings,
          language: state.language,
        },
      },
    }
  } catch (error) {
    return { status: 500, payload: { ok: false, code: 'internal', error: String((error && error.message) || error) } }
  }
}

/** Write one JSON answer. */
export function sendJson(response, status, payload) {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    'x-content-type-options': 'nosniff',
  })
  response.end(text)
}

/**
 * Register the settings route on the Web server, keeping it for the lifetime of
 * the calling effect.
 *
 * @param webServer - the harness Web server service (`register({ kind, path, handler })`).
 * @param effect - `ctx.effect`: every registration is disposed with the plugin.
 * @param options.describe - see {@link handleSettingsRequest}.
 * @param options.save - see {@link handleSettingsRequest}.
 * @returns the effect's disposer.
 */
export function installSettingsRoutes(webServer, effect, { describe, save }) {
  return effect(() => webServer.register({
    kind: 'exact',
    path: SETTINGS_PATH,
    handler: async (request, response) => {
      const path = String(request.url ?? '').split('?')[0]
      if (path.length > MAX_PATH) {
        sendJson(response, 414, { ok: false, code: 'path', error: 'request path too long' })
        return
      }
      let body
      try {
        body = await readJsonBody(request)
      } catch (error) {
        sendJson(response, 400, { ok: false, code: 'invalid', error: String((error && error.message) || error) })
        return
      }
      const headers = request.headers ?? {}
      const result = await handleSettingsRequest({
        method: String(request.method ?? 'GET').toUpperCase(),
        body,
        origin: headers.origin,
        host: headers.host,
        language: languageOf(request.url),
        describe,
        save,
      })
      sendJson(response, result.status, result.payload)
    },
  }))
}
