/**
 * Image attachments: resolve the `attachment_id` tool argument to a readable
 * image path.
 *
 * The conversation session log is the only place an image attachment reference
 * lives. A text-only model sees a placeholder that names the attachment digest
 * (`[image omitted because this model accepts text only; attachment
 * sha256:1a2b3c4d]`), so a short digest prefix is accepted as an id as well as
 * the full opaque id. The local backend exposes a host path for normalized
 * images; other backends fall back to reading the bytes into a temporary file.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { OcrError, abortError } from './errors.js'

/** Event data keys that may carry message content. */
const CONTENT_KEYS = ['content', 'message', 'inserted', 'data', 'blocks', 'parts']

/** Read the session event list through whichever reader the session exposes. */
function sessionEvents(session) {
  if (!session) return []
  if (typeof session.snapshotEvents === 'function') {
    try {
      return session.snapshotEvents() ?? []
    } catch {
      // Fall through to the other readers.
    }
  }
  if (typeof session.ownEvents === 'function') {
    try {
      return session.ownEvents() ?? []
    } catch {
      // Fall through.
    }
  }
  return Array.isArray(session.events) ? session.events : []
}

/** Collect unique image attachment references from one session log. */
export function findImageRefs(session) {
  const refs = []
  const seen = new Set()
  const visit = (value, depth) => {
    if (!value || typeof value !== 'object' || depth > 6) return
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1)
      return
    }
    if (value.type === 'image' && value.attachment && typeof value.attachment === 'object') {
      const ref = value.attachment
      const id = ref.attachmentId
      if (id !== undefined && id !== null) {
        const key = String(id)
        if (!seen.has(key)) {
          seen.add(key)
          refs.push(ref)
        }
      }
    }
    for (const key of CONTENT_KEYS) {
      if (key in value) visit(value[key], depth + 1)
    }
  }
  for (const event of sessionEvents(session)) visit(event, 0)
  return refs
}

/** Normalize one attachment id for comparison (drop the sha256 prefix). */
function digestOf(value) {
  return String(value ?? '').trim().replace(/^['"]|['"]$/g, '').replace(/^sha256:/i, '')
}

/**
 * Match a requested id against the session's image references.
 * Accepts the full opaque id or the digest prefix shown by the text-only
 * placeholder.
 */
export function matchAttachment(refs, requested) {
  const wanted = digestOf(requested)
  if (!wanted) throw new OcrError('OCR_INVALID_IMAGE', 'attachment_id must be a non-empty string')
  const exact = refs.find(ref => digestOf(ref.attachmentId) === wanted)
  if (exact) return exact
  if (wanted.length < 4) {
    throw new OcrError('OCR_INVALID_IMAGE', `attachment_id "${requested}" is too short to identify an image`)
  }
  const matches = refs.filter(ref => digestOf(ref.attachmentId).startsWith(wanted))
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) {
    throw new OcrError(
      'OCR_INVALID_IMAGE',
      `attachment_id "${requested}" matches ${matches.length} images; use more characters`,
    )
  }
  const available = refs.map(ref => `sha256:${digestOf(ref.attachmentId).slice(0, 8)}`)
  throw new OcrError(
    'OCR_INVALID_IMAGE',
    refs.length === 0
      ? `no image attachment in this conversation matches "${requested}"`
      : `no image attachment matches "${requested}"; available: ${available.join(', ')}`,
  )
}

/** File extension for one attachment media type. */
function extensionForMediaType(mediaType) {
  switch (mediaType) {
    case 'image/jpeg': return '.jpg'
    case 'image/webp': return '.webp'
    case 'image/gif': return '.gif'
    default: return '.png'
  }
}

/**
 * Resolve one `attachment_id` to a readable image path.
 * @param ctx - plugin context, used to look up the attachment service.
 * @param exec - tool run context, used to reach the live session log.
 * @param attachmentId - opaque id or visible digest prefix.
 * @param signal - caller cancellation.
 * @returns the image path plus an optional cleanup callback.
 */
export async function resolveAttachmentPath(ctx, exec, attachmentId, signal) {
  const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : ctx.attachments
  if (!attachments) {
    throw new OcrError(
      'OCR_UNAVAILABLE',
      'attachment_id needs the harness attachment service, which is not mounted in this composition',
    )
  }
  const session = exec?.agent?.session
  if (!session) {
    throw new OcrError('OCR_UNAVAILABLE', 'attachment_id is only available inside a session-bound tool call')
  }
  if (signal?.aborted) throw abortError()
  const refs = findImageRefs(session)
  const ref = matchAttachment(refs, attachmentId)
  try {
    const hostPath = attachments.imageHostPath(ref)
    if (typeof hostPath === 'string' && hostPath.length > 0) return { path: hostPath, ref }
  } catch {
    // Not host-file-backed: fall through to a temporary copy.
  }
  const stored = await attachments.readImage(ref, signal)
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ocr-attachment-'))
  const file = join(dir, `attachment${extensionForMediaType(ref.mediaType)}`)
  await writeFile(file, stored.data)
  return {
    path: file,
    ref,
    cleanup: () => rm(dir, { recursive: true, force: true }).catch(() => {}),
  }
}
