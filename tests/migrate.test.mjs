// The data root's schema and its steps: a pre-merge root is folded into one
// marks log, the manifest records what the root is, re-running changes nothing,
// and a root a newer build has moved is left alone rather than half-upgraded.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { finish, lib, ok } from './harness.mjs'

const { migrate, SCHEMA_VERSION } = await import(lib('host', 'migrate.js'))

const root = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-migrate-'))
const data = path.join(root, 'data')
const at = (n) => `2026-12-08T0${n}:00:00.000Z`
const file = (name) => path.join(root, name)
const lines = (name) => readFileSync(file(name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
const state = () => {
  const rows = lines('data/marks.ndjson')
  return {
    read: rows.filter((row) => row.read).map((row) => row.id).sort().join(','),
    starred: rows.filter((row) => row.starred).map((row) => row.id).sort().join(','),
    rows: rows,
  }
}

try {
  // --- a root from before the merge: two files, no manifest ---
  mkdirSync(data, { recursive: true })
  writeFileSync(file('data/read.ndjson'), `{"id":"a"}\n{"id":"b","read":false,"at":"${at(2)}"}\n`)
  writeFileSync(file('data/starred.ndjson'), '{"id":"a"}\n')

  const first = await migrate(root)
  ok(first.from === 1, 'a root with the old files is version one', first)
  ok(first.to === SCHEMA_VERSION && first.applied.join(',') === 'one marks log',
    'the merge step is the one that runs', first)

  const merged = state()
  ok(merged.read === 'a', 'the readable rows fold into the merged log', merged)
  ok(merged.starred === 'a', 'and the star comes along', merged)
  // A line names the field it moved: b's read is off and says so, while the star
  // it never touched is absent (absence folds as off, and there is no stale
  // star line to outrank).
  ok(merged.rows.some(function (row) { return row.id === 'b' && row.read === false }),
    'an id that is off keeps a line saying so', merged.rows)
  ok(!existsSync(file('data/read.ndjson')) && !existsSync(file('data/starred.ndjson')),
    'the two old files are gone')
  ok(JSON.parse(readFileSync(file('data/schema.json'), 'utf8')).version === SCHEMA_VERSION,
    'the manifest records the version')
  ok(readFileSync(file('.gitattributes'), 'utf8').includes('data/marks.ndjson merge=union'),
    'and the merged log gets the merge rule the old files had')

  // --- running it again does nothing ---
  const second = await migrate(root)
  ok(second.applied.length === 0, 'a root at this version has nothing to do', second)
  ok(state().read === 'a', 'and its state is untouched', state())

  // --- an older build on another machine writes the old files back ---
  writeFileSync(file('data/read.ndjson'), '{"id":"c"}\n')
  const third = await migrate(root)
  ok(third.applied.join(',') === 'drain pre-merge marks', 'a legacy file that reappears is drained', third)
  ok(!existsSync(file('data/read.ndjson')), 'and removed', existsSync(file('data/read.ndjson')))
  ok(state().read === 'a,c', 'its marks reached the merged log', state())

  // --- a root a newer build has moved is refused, not half-upgraded ---
  writeFileSync(file('data/schema.json'), `${JSON.stringify({ version: SCHEMA_VERSION + 1 })}\n`)
  let refused = null
  try {
    await migrate(root)
  } catch (err) {
    refused = err
  }
  ok(refused !== null && new RegExp(`schema ${SCHEMA_VERSION + 1}`).test(refused.message),
    'a newer schema is named rather than touched', refused && refused.message)
  ok(state().read === 'a,c', 'and the root is left as it was', state())
} finally {
  rmSync(root, { recursive: true, force: true })
}
finish()
