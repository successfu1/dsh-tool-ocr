/** Structured OCR failure with a stable code. */
export class OcrError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.name = 'OcrError'
    this.code = code
  }
}

/** Cancellation error matching the shared pipeline's abort convention. */
export function abortError() {
  const error = new Error('OCR cancelled')
  error.name = 'AbortError'
  return error
}
