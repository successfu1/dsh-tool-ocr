/**
 * Optional vision-model escalation for content local OCR cannot read
 * (handwriting, photos, unusual fonts).
 *
 * Nothing here is enabled by default and nothing is downloaded: the plugin
 * calls one or more OpenAI-compatible chat endpoints the user configured, with
 * the page image, and turns the answer into page text. Local-only deployments
 * simply leave `vlm.enabled` false.
 */
import { OcrError, abortError } from './errors.js'

/** Default instruction sent with the page image. */
const DEFAULT_PROMPT = [
  'Extract every visible character from the image verbatim, preserving line breaks and reading order.',
  'Return only the extracted text, without commentary or markdown fences.',
].join(' ')

/** Default per-provider timeout. */
const DEFAULT_TIMEOUT_MS = 60_000

/** Normalize the `vlm` plugin setting. */
export function resolveVlm(value) {
  const source = value ?? {}
  const providers = Array.isArray(source.providers)
    ? source.providers
      .map(provider => ({
        baseUrl: String(provider?.baseUrl ?? '').trim(),
        model: String(provider?.model ?? '').trim(),
        apiKeyEnv: String(provider?.apiKeyEnv ?? '').trim(),
      }))
      .filter(provider => provider.baseUrl !== '' && provider.model !== '')
    : []
  return {
    enabled: source.enabled === true,
    auto: source.auto === true,
    providers,
    prompt: typeof source.prompt === 'string' && source.prompt.trim() ? source.prompt.trim() : DEFAULT_PROMPT,
    timeoutMs: Number.isFinite(source.timeoutMs) && source.timeoutMs > 0 ? Math.floor(source.timeoutMs) : DEFAULT_TIMEOUT_MS,
  }
}

/** Whether a usable provider (with its key, if one is required) is configured. */
export function vlmReady(vlm) {
  if (!vlm?.enabled) return false
  return vlm.providers.some(provider => provider.apiKeyEnv === '' || Boolean(process.env[provider.apiKeyEnv]))
}

/** Human-readable configuration state for `status`. */
export function vlmState(vlm) {
  return {
    enabled: vlm.enabled,
    ready: vlmReady(vlm),
    providers: vlm.providers.map(provider => ({
      baseUrl: provider.baseUrl,
      model: provider.model,
      apiKeyEnv: provider.apiKeyEnv || undefined,
      keyPresent: provider.apiKeyEnv === '' || Boolean(process.env[provider.apiKeyEnv]),
    })),
  }
}

/** Join an abort signal with a per-provider timeout. */
function withTimeout(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs)
  if (!signal) return timeout
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout])
  return timeout
}

/** Extract text from the chat-completions answer. */
function answerText(payload) {
  const content = payload?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part === 'string' ? part : part?.type === 'text' ? String(part.text ?? '') : ''))
      .join('')
  }
  return ''
}

/**
 * Recognize one page image with the configured provider chain.
 * @param options.buffer - encoded page image.
 * @param options.mime - image media type.
 * @param options.vlm - normalized VLM config.
 * @param options.signal - caller cancellation.
 * @returns extracted text, the provider that answered, and elapsed time.
 */
export async function recognizeWithVlm({ buffer, mime = 'image/png', vlm, signal }) {
  if (!vlm?.enabled) {
    throw new OcrError('OCR_UNAVAILABLE', 'vision-model escalation is not enabled; set the "vlm" plugin setting first')
  }
  if (signal?.aborted) throw abortError()
  const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`
  const failures = []
  for (const provider of vlm.providers) {
    if (provider.apiKeyEnv !== '' && !process.env[provider.apiKeyEnv]) {
      failures.push(`${provider.model}: ${provider.apiKeyEnv} is not set`)
      continue
    }
    const started = Date.now()
    try {
      const headers = { 'content-type': 'application/json' }
      if (provider.apiKeyEnv !== '') {
        headers.authorization = `Bearer ${process.env[provider.apiKeyEnv]}`
      }
      const response = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: provider.model,
          temperature: 0,
          max_tokens: 4096,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: vlm.prompt },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          }],
        }),
        signal: withTimeout(signal, vlm.timeoutMs),
      })
      if (!response.ok) {
        failures.push(`${provider.model}: HTTP ${response.status}`)
        continue
      }
      const payload = await response.json()
      const text = answerText(payload)
      if (!text.trim()) {
        failures.push(`${provider.model}: empty answer`)
        continue
      }
      return { text: text.trim(), provider: { baseUrl: provider.baseUrl, model: provider.model }, ms: Date.now() - started }
    } catch (error) {
      if (signal?.aborted) throw abortError()
      failures.push(`${provider.model}: ${String((error && error.message) || error)}`)
    }
  }
  throw new OcrError(
    'OCR_UNAVAILABLE',
    `no vision provider answered: ${failures.join('; ') || 'no providers configured'}`,
  )
}
