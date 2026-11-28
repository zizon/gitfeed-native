/** Shared assertions for the plain-node suites: no runner, no globals. */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** A path inside the built Host half (`lib/`), which is what the tests load. */
export function lib(...parts) {
  return path.join(repoRoot, 'lib', ...parts)
}

/**
 * React, ReactDOM, and jsdom for the render suites: this package's own
 * devDependencies first (CI installs them), then a DSH checkout's copies for a
 * machine that builds against the Harness sources.
 * @returns the three module locations, or null when neither is available.
 */
export function domModules() {
  const require = createRequire(path.join(repoRoot, 'package.json'))
  try {
    return {
      reactDir: path.dirname(require.resolve('react/package.json')),
      domDir: path.dirname(require.resolve('react-dom/package.json')),
      jsdomEntry: require.resolve('jsdom'),
    }
  } catch {
    const checkout = process.env.DSH_CHECKOUT || path.join(os.homedir(), 'deepseek-harness')
    const reactDir = path.join(checkout, 'node_modules', '.pnpm', 'react@18.3.1', 'node_modules', 'react')
    const domDir = path.join(checkout, 'node_modules', '.pnpm', 'react-dom@18.3.1_react@18.3.1', 'node_modules', 'react-dom')
    const jsdomEntry = path.join(checkout, 'node_modules', 'jsdom', 'lib', 'api.js')
    if (!existsSync(reactDir) || !existsSync(domDir) || !existsSync(jsdomEntry)) return null
    return { reactDir: reactDir, domDir: domDir, jsdomEntry: jsdomEntry }
  }
}

/**
 * The Cordis runtime and its timer plugin for the timer suite: the published
 * packages this repository pins first (so CI runs it), then a DSH checkout's
 * vendor copies for a machine building against the sources.
 * @returns the two module entry files, or null when neither is available.
 */
export function timerRuntime() {
  const require = createRequire(path.join(repoRoot, 'package.json'))
  try {
    return {
      cordis: require.resolve('@deepseek-ai/cordis'),
      timer: require.resolve('@deepseek-ai/cordis-plugin-timer'),
    }
  } catch {
    const checkout = process.env.DSH_CHECKOUT || path.join(os.homedir(), 'deepseek-harness')
    const cordis = path.join(checkout, 'vendor', 'cordis', 'lib', 'index.js')
    const timer = path.join(checkout, 'vendor', 'timer', 'lib', 'index.js')
    if (!existsSync(cordis) || !existsSync(timer)) return null
    return { cordis: cordis, timer: timer }
  }
}

/**
 * The esbuild binary the client suites compile a module with: this package's
 * own toolchain, then the one of the checkout the package is developed against.
 * @returns the path, or undefined when neither is installed.
 */
export function esbuildBin() {
  const candidates = [
    path.join(repoRoot, 'node_modules', '.bin', 'esbuild'),
    process.env.DSH_CHECKOUT ? path.join(process.env.DSH_CHECKOUT, 'node_modules', '.bin', 'esbuild') : undefined,
    path.join(os.homedir(), 'deepseek-harness', 'node_modules', '.bin', 'esbuild'),
  ].filter(Boolean)
  return candidates.find((file) => existsSync(file))
}

/**
 * Where the shared snapshot-store engine lives. The checkout the package is
 * developed against wins, because that is what the running app uses; the
 * published copy installed as a devDependency is the fallback, so the client
 * suites also run where no checkout exists (CI).
 * @returns the engine's entry file, or undefined.
 */
export function storeEngine() {
  const candidates = [
    process.env.DSH_CHECKOUT ? path.join(process.env.DSH_CHECKOUT, 'packages', 'client', 'store', 'lib', 'index.js') : undefined,
    path.join(repoRoot, '..', 'deepseek-harness', 'packages', 'client', 'store', 'lib', 'index.js'),
    path.join(repoRoot, 'node_modules', '@deepseek-ai', 'dsh-client-store', 'lib', 'index.js'),
  ].filter(Boolean)
  return candidates.find((file) => existsSync(file))
}

let failures = 0

export function ok(cond, label, extra) {
  if (cond) {
    console.log(`ok   ${label}`)
  } else {
    failures += 1
    console.log(`FAIL ${label}`, extra === undefined ? '' : extra)
  }
}

/** A check that cannot run here: visible, but it does not pass or fail. */
export function skip(label, why) {
  console.log(`skip ${label} (${why})`)
}

/**
 * Node-backed timer surface, for suites that drive the scheduler by hand. The
 * plugin itself receives the Harness timer service; this is the test double.
 */
export function nodeTimers() {
  return {
    interval(callback, delayMs) {
      const handle = setInterval(callback, delayMs)
      if (typeof handle.unref === 'function') handle.unref()
      return function () { clearInterval(handle) }
    },
    timeout(callback, delayMs) {
      const handle = setTimeout(callback, delayMs)
      if (typeof handle.unref === 'function') handle.unref()
      return function () { clearTimeout(handle) }
    },
  }
}

/**
 * A fake timer surface that doubles as the clock: `timers` is what the
 * scheduler arms, `advance` moves time and fires what is due, awaiting the pass
 * a deadline starts. This is the same surface the plugin receives from
 * `ctx.timer`, so the suites exercise the real scheduling path.
 */
export function makeClock(startMs = Date.parse('2026-01-01T00:00:00Z')) {
  let now = startMs
  let seq = 0
  const pending = new Map()

  const timers = {
    timeout(callback, delayMs) {
      const id = ++seq
      pending.set(id, { at: now + Math.max(0, delayMs), callback })
      return function () { pending.delete(id) }
    },
  }

  async function advance(ms) {
    const target = now + ms
    for (;;) {
      let next = null
      for (const entry of pending) {
        if (entry[1].at > target) continue
        if (!next || entry[1].at < next[1].at) next = entry
      }
      if (!next) break
      pending.delete(next[0])
      now = Math.max(now, next[1].at)
      const result = next[1].callback()
      if (result && typeof result.then === 'function') await result
    }
    now = target
  }

  return {
    timers,
    now: () => now,
    advance,
    advanceTo(targetMs) { return advance(Math.max(0, targetMs - now)) },
    pending: () => pending.size,
  }
}

/** Run the suite's verdict and exit non-zero on failure. */
export function finish() {
  if (failures > 0) {
    console.log(`\n${failures} FAILURE${failures === 1 ? '' : 'S'}`)
    process.exitCode = 1
  } else {
    console.log('\nALL PASS')
  }
  return process.exitCode || 0
}
