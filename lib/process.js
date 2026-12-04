/**
 * Thin adapter over the harness subprocess service: no shell interpretation, a
 * bounded collected output, and one explicit spawn per engine call.
 *
 * The adapter also owns engine failure classification: a missing executable is
 * OCR_UNAVAILABLE, while a non-zero exit is OCR_ENGINE_FAILED (or
 * OCR_UNAVAILABLE when the message is clearly a model download problem).
 */
import { OcrError } from './errors.js'

/** Build the runner used by the OCR engine from `ctx.subprocess`. */
export function createRunner(subprocess) {
  if (!subprocess || typeof subprocess.spawn !== 'function') {
    throw new OcrError(
      'OCR_UNAVAILABLE',
      'the harness subprocess service is not mounted; OCR needs it to run the nbocr engine',
    )
  }
  return {
    /** Resolve one executable in the harness execution world. */
    async resolve(command, signal) {
      return await subprocess.resolveExecutable(command, undefined, signal)
    },
    /** Run one process to completion and return its collected output. */
    async run({ argv, cwd, signal, env, maxStdoutBytes = 4 * 1024 * 1024, maxStderrBytes = 256 * 1024, graceMs = 5_000 }) {
      const handle = subprocess.spawn({
        argv,
        cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: maxStdoutBytes },
          stderr: { maxBytes: maxStderrBytes },
        },
        graceMs,
        ...(signal === undefined ? {} : { signal }),
        ...(env === undefined ? {} : { env }),
      })
      const outcome = await handle.done
      const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
      const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
      return { exitCode: outcome.exitCode, signal: outcome.signal, stdout, stderr }
    },
  }
}

/** Classify one engine failure into an OcrError with a stable code. */
export function engineFailure(error, { command, detail } = {}) {
  if (error instanceof OcrError) return error
  const message = String((error && error.message) || error)
  const text = detail ? `${message}: ${detail}` : message
  if (/ENOENT|not found|executable|spawn .* ENOENT/i.test(text)) {
    return new OcrError(
      'OCR_UNAVAILABLE',
      `the OCR engine (${command || 'nbocr'}) is not installed or not found. Run the tool with action "install", or set the "command" setting to an nbocr executable.`,
    )
  }
  if (/download|fetch|network|HTTP \d|timed? ?out|ENOTFOUND|EAI_AGAIN|ECONN/i.test(text)) {
    return new OcrError(
      'OCR_UNAVAILABLE',
      `the OCR engine could not fetch its model files: ${text}. Models are downloaded on first use; check the network connection and the models directory.`,
    )
  }
  return new OcrError('OCR_ENGINE_FAILED', `OCR engine failed: ${text}`)
}

/** Extract the JSON document from engine stdout polluted by MNN diagnostics. */
export function extractJsonDocument(stdout) {
  const first = String(stdout ?? '').indexOf('{')
  const last = String(stdout ?? '').lastIndexOf('}')
  if (first < 0 || last <= first) return undefined
  return String(stdout).slice(first, last + 1)
}

/** Parse one nbocr JSON document into recognized regions. */
export function parseRegions(stdout) {
  const document = extractJsonDocument(stdout)
  if (document === undefined) {
    throw new OcrError('OCR_ENGINE_FAILED', 'OCR engine returned no JSON document')
  }
  let parsed
  try {
    parsed = JSON.parse(document)
  } catch (error) {
    throw new OcrError('OCR_ENGINE_FAILED', `OCR engine returned malformed JSON: ${String((error && error.message) || error)}`)
  }
  const results = Array.isArray(parsed?.results) ? parsed.results : []
  return results.map(region => ({
    text: String(region?.text ?? ''),
    confidence: Number(region?.confidence) || 0,
    bbox: {
      x: Number(region?.bbox?.x) || 0,
      y: Number(region?.bbox?.y) || 0,
      width: Number(region?.bbox?.width) || 0,
      height: Number(region?.bbox?.height) || 0,
    },
  }))
}
