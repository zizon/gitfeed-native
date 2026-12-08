// The write contract every caller of store.ts leans on: a file has one writer
// at a time, so a read-modify-write cannot swallow an append that landed
// between the two, and a replacement is a rename rather than a truncation.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { finish, lib, ok } from './harness.mjs'

const { appendNdjson, readJson, readNdjson, updateNdjson, writeJson, writeNdjson } = await import(lib('host', 'store.js'))

// The durability rules: what a replacement leaves behind, and what an append
// does to a file whose last line never got its newline (a process killed
// mid-append). Temps are private to a write now — pid and randomness in the name
// — so the check is for any sibling, not one fixed name.
const temps = (dir) => readdirSync(dir).filter((name) => name.endsWith('.tmp'))

const dir = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-store-'))
try {
  // Three readers of the same file at once. Each one appends what it read plus
  // a row, so an unserialized read-modify-write would leave one row: every
  // transform would see the same base file and the last write would win.
  const shard = path.join(dir, 'items', '2026-11.ndjson')
  const bump = () => updateNdjson(shard, function (rows) {
    return rows.concat([{ id: `row-${rows.length}` }])
  })
  await Promise.all([bump(), bump(), bump()])
  const rows = await readNdjson(shard)
  ok(rows.length === 3, 'concurrent rewrites of one file cannot lose each other', rows)
  ok(rows.map((row) => row.id).join(',') === 'row-0,row-1,row-2', 'each rewrite sees the rows before it', rows.map((r) => r.id))

  // A replacement leaves no temp behind, and a file that ends mid-line still
  // takes an append: the two rows must both be readable afterwards.
  const replaced = path.join(dir, 'replaced.json')
  await writeJson(replaced, { a: 1 })
  ok(temps(dir).length === 0, 'a replacement leaves no temp file beside it', temps(dir))
  const torn = path.join(dir, 'torn.ndjson')
  writeFileSync(torn, '{"id":"a"}')
  await appendNdjson(torn, [{ id: 'b' }])
  const tornRows = await readNdjson(torn)
  ok(tornRows.length === 2 && tornRows[1].id === 'b',
    'an append onto a file with no trailing newline keeps both rows', tornRows)

  // Blank lines and carriage returns are not damage: the split leaves one empty
  // element after the trailing newline, and a file checked out with CRLF or
  // hand-edited with a blank line must read clean — otherwise the repair below
  // would rewrite a file that has nothing wrong with it.
  const crlf = path.join(dir, 'crlf.ndjson')
  writeFileSync(crlf, '{"id":"a"}\r\n\r\n{"id":"b"}\r\n\n')
  const crlfRows = await readNdjson(crlf)
  ok(crlfRows.length === 2 && crlfRows.map((row) => row.id).join(',') === 'a,b',
    'blank lines and carriage returns still read as rows', crlfRows)
  ok(readFileSync(crlf, 'utf8') === '{"id":"a"}\r\n\r\n{"id":"b"}\r\n\n',
    'and such a file is not rewritten', readFileSync(crlf, 'utf8'))

  // A line that cannot be parsed is a torn tail: the reader serves what it can,
  // and the file is rewritten to hold exactly that, so the next read — and the
  // next rewrite of the file — never carries the fragment along as data.
  const tornTail = path.join(dir, 'torn-tail.ndjson')
  writeFileSync(tornTail, '{"id":"a"}\n{"id":"b"}\n{"id":"c"')
  const served = await readNdjson(tornTail)
  ok(served.length === 2 && served.map((row) => row.id).join(',') === 'a,b',
    'the readable rows are served', served)
  ok(readFileSync(tornTail, 'utf8') === '{"id":"a"}\n{"id":"b"}\n',
    'and the file on disk holds exactly those', readFileSync(tornTail, 'utf8'))
  ok(await readNdjson(tornTail).then((rows) => rows.length === 2), 'reading it again is unchanged')

  // A clean file is never rewritten: the repair is for a fragment, not for
  // every read.
  const clean = path.join(dir, 'clean.ndjson')
  writeFileSync(clean, '{"id":"x"}\n')
  const stampBefore = statSync(clean).mtimeMs
  await readNdjson(clean)
  ok(statSync(clean).mtimeMs === stampBefore, 'a clean file is left untouched', statSync(clean).mtimeMs - stampBefore)

  // An append joins the same queue, so it lands either before or after a
  // rewrite and is never discarded by it.
  await Promise.all([
    updateNdjson(shard, function (current) { return current.filter(function (row) { return row.id !== 'row-1' }) }),
    appendNdjson(shard, [{ id: 'late' }]),
  ])
  const after = (await readNdjson(shard)).map(function (row) { return row.id })
  ok(!after.includes('row-1'), 'a rewrite takes the row it was asked to remove', after)
  ok(after.includes('late'), 'an append racing a rewrite is kept', after)

  // The untouched case: a transform that has nothing to do writes nothing.
  const before = readFileSync(shard, 'utf8')
  const removed = await updateNdjson(shard, function () { return null })
  ok(removed === 0 && readFileSync(shard, 'utf8') === before, 'a transform with nothing to keep writes nothing')

  // Replacing a file is atomic: the sibling used for the swap is gone and the
  // result parses, so a reader never sees a half file.
  const configFile = path.join(dir, 'config.json')
  writeFileSync(configFile, '{"fetch":{"concurrency":2}}')
  await writeJson(configFile, { fetch: { concurrency: 4 } })
  ok(!existsSync(`${configFile}.tmp`), 'a replaced file leaves no temporary sibling')
  const parsed = await readJson(configFile, null)
  ok(parsed !== null && parsed.fetch.concurrency === 4, 'the replacement is complete', parsed)

  // An empty NDJSON file is empty, not a stray newline that parses to nothing.
  const empty = path.join(dir, 'empty.ndjson')
  await writeNdjson(empty, [])
  ok(readFileSync(empty, 'utf8') === '', 'an empty ndjson file holds no lines')
  ok((await readNdjson(empty)).length === 0, 'and reads back as no rows')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

finish()
