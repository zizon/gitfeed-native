// The row's age, which is the only place the list turns a timestamp into words.
// The branches are pinned because the rail's refresh marker and the row's date
// share them: a relative age up to a week, then a calendar day.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { esbuildBin, finish, ok, repoRoot } from './harness.mjs'

/** The age words the reader's dictionary holds; the dictionary itself has its own suite. */
const AGE_WORDS = { 'age.now': 'now', 'age.minutes': '{n}m', 'age.hours': '{n}h', 'age.days': '{n}d' }

const esbuild = esbuildBin()
if (esbuild === undefined) {
  finish()
} else {
  const out = mkdtempSync(path.join(tmpdir(), 'gitfeed-time-'))
  const bundle = path.join(out, 'util.mjs')
  try {
    execFileSync(esbuild, [
      path.join(repoRoot, 'src', 'client', 'util.ts'),
      '--bundle',
      '--format=esm',
      '--platform=node',
      `--outfile=${bundle}`,
      '--log-level=warning',
    ])
    const { fmtTime } = await import(pathToFileURL(bundle).href)
    const t = (key, params) => {
      let text = AGE_WORDS[key]
      for (const [name, value] of Object.entries(params || {})) text = text.replace(`{${name}}`, String(value))
      return text
    }
    const now = Date.now()
    const ago = (ms) => new Date(now - ms).toISOString()

    ok(fmtTime(ago(30 * 1000), t) === 'now', 'a row under a minute old is "now"', fmtTime(ago(30000), t))
    ok(fmtTime(ago(5 * 60000), t) === '5m', 'then minutes', fmtTime(ago(5 * 60000), t))
    ok(fmtTime(ago(3 * 3600000), t) === '3h', 'then hours', fmtTime(ago(3 * 3600000), t))
    ok(fmtTime(ago(2 * 86400000), t) === '2d', 'then days inside the week', fmtTime(ago(2 * 86400000), t))
    const old = ago(30 * 86400000)
    const written = fmtTime(old, t)
    ok(!/^\d+d$/.test(written), 'past a week it is a calendar day, not an age', written)
    ok(written === new Date(old).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
      'the day is written the way the locale writes one, and the year is left off inside it', written)
    ok(fmtTime('not a date', t) === '', 'an unreadable timestamp says nothing', fmtTime('not a date', t))
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
  finish()
}
