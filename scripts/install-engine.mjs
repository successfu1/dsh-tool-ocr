#!/usr/bin/env node
/**
 * Install (or verify) the OCR engine outside the harness: downloads the pinned
 * nbocr release for this platform, verifies its checksum, and warms the model
 * cache. Runs in CI and on developer machines; the plugin itself exposes the
 * same work as `ocr_image({ action: "install" })`.
 */
import { createNodeRunner } from './node-runner.mjs'
import { OcrEngine } from '../lib/engine.js'
import { resolveConfig } from '../index.js'

const engine = new OcrEngine({
  runner: createNodeRunner(),
  config: resolveConfig({ timeoutMs: 300_000 }),
})

try {
  const report = await engine.install(new AbortController().signal, message => {
    console.error(`[engine] ${message}`)
  })
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  console.error(`[engine] ${error?.message ?? error}`)
  process.exitCode = 1
}
