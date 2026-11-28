// Run every suite in its own process, in file order, and report one verdict.
// Each suite is a plain script: it prints its assertions and exits non-zero on
// a failure, so nothing here needs a test framework.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const suites = readdirSync(here).filter((name) => name.endsWith('.test.mjs')).sort()
const started = Date.now()
const failed = []
const skipped = []
// A suite that hangs must not hold the job until the runner's own cap, and a
// suite that skips must not look like a pass: on CI both are failures.
const TIMEOUT_MS = 120000

for (const suite of suites) {
  console.log(`\n── ${suite} ${'─'.repeat(Math.max(0, 60 - suite.length))}`)
  const run = spawnSync(process.execPath, [path.join(here, suite)], { encoding: 'utf8', timeout: TIMEOUT_MS })
  if (run.stdout) process.stdout.write(run.stdout)
  if (run.stderr) process.stderr.write(run.stderr)
  if (run.error && run.error.code === 'ETIMEDOUT') {
    failed.push(`${suite} (timeout)`)
    continue
  }
  if ((run.stdout || '').split('\n').some(function (line) { return line.startsWith('skip ') })) skipped.push(suite)
  if (run.status !== 0) failed.push(suite)
}

const seconds = ((Date.now() - started) / 1000).toFixed(1)
console.log(`\n${suites.length - failed.length}/${suites.length} suites passed in ${seconds}s`)
if (skipped.length) console.log(`skipped: ${skipped.join(', ')}`)
if (failed.length) {
  console.log(`failed: ${failed.join(', ')}`)
  process.exitCode = 1
}
if (skipped.length && process.env.CI) {
  console.log('CI requires every suite to run; a skipped suite is a failure')
  process.exitCode = 1
}
