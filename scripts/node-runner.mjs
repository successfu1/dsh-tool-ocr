/**
 * A standalone subprocess runner with the same `resolve`/`run` shape the plugin
 * expects from `ctx.subprocess`. Used by the maintenance scripts outside the
 * harness (engine installation, local checks).
 */
import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

/** Collect one stream into memory with an offset reader. */
function collector() {
  const chunks = []
  return {
    push(chunk) {
      chunks.push(chunk)
    },
    read() {
      return Buffer.concat(chunks).toString('utf8')
    },
  }
}

/** Whether one path exists and is executable. */
async function canExecute(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** Build the runner. */
export function createNodeRunner() {
  return {
    async resolve(command) {
      const candidates = isAbsolute(command)
        ? [command]
        : (process.env.PATH ?? '')
          .split(delimiter)
          .filter(Boolean)
          .flatMap(dir => [join(dir, command), join(dir, `${command}.exe`)])
      for (const candidate of candidates) {
        if (await canExecute(candidate)) return candidate
      }
      throw new Error(`executable not found: ${command}`)
    },
    async run({ argv, cwd, signal, maxStdoutBytes = 4 * 1024 * 1024, maxStderrBytes = 256 * 1024 }) {
      const child = spawn(argv[0], argv.slice(1), {
        cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      const stdout = collector()
      const stderr = collector()
      child.stdout.on('data', chunk => stdout.push(chunk))
      child.stderr.on('data', chunk => stderr.push(chunk))
      if (signal) {
        signal.addEventListener('abort', () => child.kill(), { once: true })
      }
      const outcome = await new Promise((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (exitCode, terminationSignal) => resolve({ exitCode, signal: terminationSignal }))
      })
      return {
        exitCode: outcome.exitCode,
        signal: outcome.signal,
        stdout: stdout.read().slice(-maxStdoutBytes),
        stderr: stderr.read().slice(-maxStderrBytes),
      }
    },
  }
}
