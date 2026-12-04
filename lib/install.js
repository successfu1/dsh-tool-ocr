/**
 * Engine provisioning: download the pinned `nbocr` release for this platform,
 * verify its published SHA-256, unpack it next to the harness home, and warm
 * the model cache.
 *
 * The plugin itself stays tiny: the engine is one self-contained binary with
 * the PP-OCRv6 tiny models embedded, and heavier PP-OCRv5 script models are
 * fetched by the engine on first use.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

import { OcrError } from './errors.js'

/** Pinned engine release; bump deliberately after verifying a new release. */
export const NBOCR_VERSION = '0.2.3'

/** Release download base for the pinned version. */
const RELEASE_BASE = `https://github.com/zibo-chen/newbee-ocr-cli/releases/download/v${NBOCR_VERSION}`

/** Engine platform triples published by the release. */
const ASSETS = {
  'win32-x64': 'newbee_ocr_cli-x86_64-pc-windows-msvc.zip',
  'win32-arm64': null,
  'darwin-arm64': 'newbee_ocr_cli-aarch64-apple-darwin.tar.xz',
  'darwin-x64': 'newbee_ocr_cli-x86_64-apple-darwin.tar.xz',
  'linux-x64': 'newbee_ocr_cli-x86_64-unknown-linux-gnu.tar.xz',
  'linux-arm64': 'newbee_ocr_cli-aarch64-unknown-linux-gnu.tar.xz',
}

/** Executable name for this platform. */
export const BINARY_NAME = process.platform === 'win32' ? 'nbocr.exe' : 'nbocr'

/** Directory the engine binary is installed into. */
export function engineDir() {
  return join(homedir(), '.dsh', 'ocr-engine')
}

/** Absolute path the installer writes the binary to. */
export function enginePath() {
  return join(engineDir(), BINARY_NAME)
}

/** Release asset name for a platform/arch pair, or undefined when unsupported. */
export function assetFor(platform, arch) {
  return ASSETS[`${platform}-${arch}`] ?? undefined
}

/** Parse the published `<asset>.sha256` file and return its hex digest. */
export function parseSha256File(text) {
  const match = String(text ?? '').match(/\b([0-9a-f]{64})\b/i)
  return match ? match[1].toLowerCase() : undefined
}

/** SHA-256 of one buffer, lowercase hex. */
export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

/**
 * Extract one file from a ZIP archive using its central directory.
 * Supports stored (0) and deflate (8) entries, which is all the release uses.
 * @param buffer - complete archive bytes.
 * @param match - predicate over the entry basename.
 * @returns the entry bytes.
 */
export function extractZipEntry(buffer, match) {
  const eocd = findEndOfCentralDirectory(buffer)
  const entries = readCentralDirectory(buffer, eocd)
  for (const entry of entries) {
    if (!match(basename(entry.name))) continue
    return readEntryData(buffer, entry)
  }
  throw new OcrError('OCR_UNAVAILABLE', 'the downloaded engine archive does not contain an executable')
}

function findEndOfCentralDirectory(buffer) {
  const min = Math.max(0, buffer.length - 65_557)
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset
  }
  throw new OcrError('OCR_UNAVAILABLE', 'the downloaded engine archive is not a valid ZIP file')
}

function readCentralDirectory(buffer, eocd) {
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries = []
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new OcrError('OCR_UNAVAILABLE', 'the downloaded engine archive has a corrupt central directory')
    }
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    entries.push({
      method: buffer.readUInt16LE(offset + 10),
      compressedSize: buffer.readUInt32LE(offset + 20),
      name: buffer.toString('utf8', offset + 46, offset + 46 + nameLength),
      localOffset: buffer.readUInt32LE(offset + 42),
    })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function readEntryData(buffer, entry) {
  const local = entry.localOffset
  if (buffer.readUInt32LE(local) !== 0x04034b50) {
    throw new OcrError('OCR_UNAVAILABLE', 'the downloaded engine archive has a corrupt local header')
  }
  const nameLength = buffer.readUInt16LE(local + 26)
  const extraLength = buffer.readUInt16LE(local + 28)
  const start = local + 30 + nameLength + extraLength
  const data = buffer.subarray(start, start + entry.compressedSize)
  if (entry.method === 0) return Buffer.from(data)
  if (entry.method === 8) return inflateRawSync(data)
  throw new OcrError('OCR_UNAVAILABLE', `the downloaded engine archive uses unsupported compression ${entry.method}`)
}

/** Download one URL with retries disabled and a readable failure. */
async function download(url, signal) {
  let response
  try {
    response = await fetch(url, { signal, redirect: 'follow' })
  } catch (error) {
    throw new OcrError('OCR_UNAVAILABLE', `cannot download the OCR engine: ${String((error && error.message) || error)}`)
  }
  if (!response.ok) {
    throw new OcrError('OCR_UNAVAILABLE', `cannot download the OCR engine (HTTP ${response.status} for ${url})`)
  }
  return Buffer.from(await response.arrayBuffer())
}

/** Install the pinned engine binary when it is not present yet. */
export async function installEngine({ runner, signal, fetchImpl = fetch, onProgress = () => {} }) {
  const target = enginePath()
  if (existsSync(target)) {
    return { enginePath: target, reused: true, version: NBOCR_VERSION }
  }
  const asset = assetFor(process.platform, process.arch)
  if (!asset) {
    throw new OcrError(
      'OCR_UNAVAILABLE',
      `no prebuilt OCR engine is published for ${process.platform}/${process.arch}; set the "command" setting to an nbocr executable`,
    )
  }
  onProgress(`downloading ${asset}`)
  const archiveUrl = `${RELEASE_BASE}/${asset}`
  const fetchOne = (url) => (fetchImpl === fetch ? download(url, signal) : fetchImpl(url, signal))
  const archive = await fetchOne(archiveUrl)
  const checksumText = await fetchOne(`${archiveUrl}.sha256`)
  const expected = parseSha256File(checksumText.toString('utf8'))
  if (!expected) {
    throw new OcrError('OCR_UNAVAILABLE', 'the engine release did not publish a SHA-256 checksum')
  }
  const actual = sha256Hex(archive)
  if (actual !== expected) {
    throw new OcrError('OCR_UNAVAILABLE', `the downloaded engine archive failed its SHA-256 check (${actual} != ${expected})`)
  }
  const staging = await mkdtemp(join(tmpdir(), 'dsh-ocr-engine-'))
  try {
    const binary = await extractArchive(archive, asset, staging, runner, signal)
    await mkdir(dirname(target), { recursive: true })
    const partial = `${target}.part`
    await writeFile(partial, binary)
    if (process.platform !== 'win32') await chmod(partial, 0o755)
    await rename(partial, target)
    return { enginePath: target, reused: false, version: NBOCR_VERSION }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** Unpack the release archive; ZIP in Node, tar.xz through the system tar. */
async function extractArchive(archive, asset, staging, runner, signal) {
  if (asset.endsWith('.zip')) {
    return extractZipEntry(archive, name => name === BINARY_NAME)
  }
  const archivePath = join(staging, asset)
  await writeFile(archivePath, archive)
  let tar
  try {
    tar = await runner.resolve('tar', signal)
  } catch {
    throw new OcrError(
      'OCR_UNAVAILABLE',
      'the .tar.xz engine archive needs the system "tar" command; install it or unpack the release manually and set the "command" setting',
    )
  }
  const outcome = await runner.run({
    argv: [tar, '-xJf', archivePath, '-C', staging],
    cwd: staging,
    signal,
  })
  if (outcome.exitCode !== 0) {
    throw new OcrError('OCR_UNAVAILABLE', `cannot unpack the engine archive: ${outcome.stderr.trim().slice(-400)}`)
  }
  const found = await findFile(staging, BINARY_NAME, 3)
  if (!found) throw new OcrError('OCR_UNAVAILABLE', 'the unpacked engine archive does not contain an executable')
  return await readFile(found)
}

/** Bounded recursive search for one file name. */
async function findFile(dir, name, depth) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isFile() && entry.name === name) return full
    if (entry.isDirectory() && depth > 0) {
      const found = await findFile(full, name, depth - 1)
      if (found) return found
    }
  }
  return undefined
}

/** Whether one path names a readable file. */
async function isFile(path) {
  if (!path) return false
  try {
    const info = await stat(path)
    return info.isFile()
  } catch {
    return false
  }
}

/** Whether one bare executable name resolves on `PATH`. */
async function onPath(name) {
  for (const entry of String(process.env.PATH ?? '').split(delimiter)) {
    if (entry && await isFile(join(entry, name))) return true
  }
  return false
}

/**
 * Whether an OCR engine can be found, in the order the tool resolves one:
 * the configured command, `NBOCR_BIN`, the installed copy, then `PATH`.
 *
 * The card calls this to say whether the engine is ready; it must mirror the
 * tool's own resolution, or the card reports a working engine as missing.
 *
 * @param command - the configured `command` setting, when set.
 */
export async function engineBinaryInstalled(command) {
  for (const candidate of [command, process.env.NBOCR_BIN, enginePath()]) {
    if (await isFile(candidate)) return true
  }
  return await onPath(BINARY_NAME)
}
