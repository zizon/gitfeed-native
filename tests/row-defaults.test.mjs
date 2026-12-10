// The shipped defaults, in the places a reader can meet them.
//
// They used to be three tables: `settings.ts` for the data root's config, the
// profile patch for the Host row, and a starter `config.json` typed out by the
// scaffolder — and the row's switches were resolved twice more, in the plugin
// and again in the service, where the two copies had already drifted apart
// (`refreshMinutes` 5 against 0, `adaptive` "true" against "anything but
// false"). The code now reads one table. What a table cannot stop is an
// artefact beside it drifting, so the artefacts are held against it here.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { finish, lib, ok, repoRoot } from './harness.mjs'

const { DEFAULTS, ROW_DEFAULTS } = await import(lib('host', 'settings.js'))
const { scaffoldData } = await import(lib('host', 'scaffold.js'))

/** The `config:` block of the profile patch, as the scalars YAML would give. */
function patchConfig() {
  const lines = readFileSync(path.join(repoRoot, 'cordis.patch.yml'), 'utf8').split('\n')
  const start = lines.findIndex(function (line) { return /^\s+config:\s*$/.test(line) })
  if (start < 0) return {}
  const indent = lines[start].search(/\S/)
  const config = {}
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue
    if (line.search(/\S/) <= indent) break
    const match = /^\s+([A-Za-z0-9_]+):\s*(.*?)\s*$/.exec(line)
    if (!match) continue
    const raw = match[2]
    config[match[1]] = raw === "''" || raw === '""'
      ? ''
      : raw === 'true' ? true : raw === 'false' ? false : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw
  }
  return config
}

const patch = patchConfig()
const switches = Object.entries(ROW_DEFAULTS)
ok(Object.keys(patch).length > 0, 'the profile patch has a config block', Object.keys(patch))
for (const [key, value] of switches) {
  ok(patch[key] === value, `cordis.patch.yml ships ${key}: ${String(value)}`, patch[key])
}
ok(typeof patch.repo === 'string', 'and the row names its data root, empty meaning the default')

const root = mkdtempSync(path.join(tmpdir(), 'gitfeed-defaults-'))
try {
  ok(scaffoldData(root).seeded === true, 'an empty root is seeded')
  const written = JSON.parse(readFileSync(path.join(root, 'config.json'), 'utf8'))
  ok(JSON.stringify(written) === JSON.stringify(DEFAULTS),
    'the starter config.json is the defaults table, not a copy of it', written)
} finally {
  rmSync(root, { recursive: true, force: true })
}

finish()
