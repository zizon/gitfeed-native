// The read and star log is one store: an event names the fields it moves, the
// later event for a field wins, and both fields live in the same file — which is
// what lets a merge keep two machines' disagreeing acts instead of resolving
// them to "read" with nothing to show.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { finish, ok } from './harness.mjs'
import {
  appendMarks, compactMarks, foldMarks, foldMarksWithTimes, readMarks, writeFold,
} from '../lib/host/marks.js'

const dir = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-marks-'))
const file = path.join(dir, 'marks.ndjson')
const legacyRead = path.join(dir, 'read.ndjson')
const legacyStarred = path.join(dir, 'starred.ndjson')
const pathsFor = () => ({ marks: file, read: legacyRead, starred: legacyStarred })

/** The lines a log holds, as text. */
function lines(target = file) {
  try {
    return readFileSync(target, 'utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
}

/** Write a log from objects, one per line. */
function put(entries, target = file) {
  writeFileSync(target, entries.map(function (entry) { return `${JSON.stringify(entry)}\n` }).join(''))
  return entries
}

const ids = (set) => Array.from(set).join(',')
const stateOf = (entries) => foldMarks(entries)

// --- a line names the fields it moves, and one line can move both ---
const both = stateOf([{ id: 'a', read: true, starred: true, at: '2026-12-08T01:00:00.000Z' }])
ok(ids(both.read) === 'a' && ids(both.starred) === 'a', 'one line moves both fields', both)
const readOnly = stateOf([{ id: 'a', read: true, at: '2026-12-08T01:00:00.000Z' }])
ok(ids(readOnly.read) === 'a' && ids(readOnly.starred) === '', 'a line that names one field moves only it')

// --- the later event wins, per field, wherever the merge left it ---
const outOfOrder = stateOf([
  { id: 'a', read: false, at: '2026-12-08T04:00:02.000Z' },
  { id: 'a', read: true, starred: true, at: '2026-12-08T04:00:01.000Z' },
])
ok(ids(outOfOrder.read) === '' && ids(outOfOrder.starred) === 'a',
  'the unmark beats the stale mark, and the star stands on its own', outOfOrder)
const sameInstant = stateOf([
  { id: 'a', read: true, at: '2026-12-08T04:00:00.000Z' },
  { id: 'a', read: false, at: '2026-12-08T04:00:00.000Z' },
])
ok(ids(sameInstant.read) === '', 'the line order breaks a timestamp tie', sameInstant)

// --- the pre-merge pair still reads, its own field, folded in order ---
put([{ id: 'a' }, { id: 'b' }], legacyRead)
put([{ id: 'b' }], legacyStarred)
put([{ id: 'a', starred: false, at: '2026-12-08T02:00:00.000Z' }])
const legacy = await readMarks(pathsFor())
ok(ids(legacy.read) === 'a,b', 'a pre-merge read line is a read', legacy)
ok(ids(legacy.starred) === 'b', 'and a pre-merge starred line is a star', legacy)
ok(!legacy.starred.has('a'), 'a later merged event overrides a legacy star', legacy)

// --- a mark appends, an unmark appends, nothing is rewritten ---
put([{ id: 'a', read: true, at: '2026-12-08T03:00:00.000Z' }])
const marked = await appendMarks(file, 'read', ['b', 'c'], true, '2026-12-08T05:00:00.000Z')
ok(marked === 2 && lines().length === 3, 'two marks append two lines', [marked, lines().length])
const again = await appendMarks(file, 'read', ['b'], true, '2026-12-08T05:01:00.000Z')
ok(again === 0 && lines().length === 3, 're-stating a state that already holds writes nothing', [again, lines().length])
const unmarked = await appendMarks(file, 'read', ['b'], false, '2026-12-08T05:02:00.000Z')
ok(unmarked === 1 && lines().length === 4, 'an unmark is a line, not a deletion', [unmarked, lines().length])
ok(ids(foldMarks(lines().map((line) => JSON.parse(line))).read) === 'a,c', 'and the folded state leaves the id out')

// --- the star field is the same machinery in the same file ---
const starred = await appendMarks(file, 'starred', ['x'], true, '2026-12-08T06:00:00.000Z')
const unstarred = await appendMarks(file, 'starred', ['x'], false, '2026-12-08T06:01:00.000Z')
ok(starred === 1 && unstarred === 1, 'a star and an unstar are both lines', [starred, unstarred])
const afterStar = foldMarks(lines().map((line) => JSON.parse(line)))
ok(!afterStar.starred.has('x'), 'and unstarring wins by time', afterStar)

// --- compaction keeps the winning line's time and changes no state ---
put([
  { id: 'a', read: true, at: '2026-12-08T01:00:00.000Z' },
  { id: 'b', read: true, at: '2026-12-08T01:00:00.000Z' },
  { id: 'b', read: false, at: '2026-12-08T07:00:00.000Z' },
  { id: 'c', starred: true, at: '2026-12-08T07:00:00.000Z' },
])
const removed = await compactMarks(file)
ok(removed === 1, 'compaction drops the lines that are already explained', removed)
const compacted = lines().map((line) => JSON.parse(line))
ok(compacted.length === 3, 'one line per id remains', compacted.length)
ok(compacted.some(function (row) { return row.id === 'b' && row.read === false }),
  'including the id that is off, which is what stops a stale line winning later', compacted)
const folded = foldMarks(compacted)
ok(ids(folded.read) === 'a' && ids(folded.starred) === 'c', 'and the state it describes is unchanged', folded)
ok(compacted.every(function (row) {
  return typeof row.read === 'boolean' !== (typeof row.starred === 'boolean')
}), 'each line names the one field it moved', compacted)
ok(compacted.find(function (row) { return row.id === 'b' && row.read === false }).at === '2026-12-08T07:00:00.000Z',
  'a compacted line keeps the time of the event that won, not the time of the rewrite', compacted)
ok(await compactMarks(file) === 0, 'compacting a log with nothing to fold writes nothing')

// --- a stale line merged beside a compacted one loses on time ---
// The stale timestamp is derived from the compacted line's own, so the case does
// not depend on where the wall clock happens to be.
const staleAt = new Date(Date.parse(compacted[0].at) - 3600000).toISOString()
const merged = compacted.concat([{ id: 'b', read: true, at: staleAt }])
ok(ids(foldMarks(merged).read) === 'a',
  'a stale mark merged in after the fold does not resurrect the id', foldMarks(merged).read)

// The rewrite must not become an event of its own: an unmark written on another
// machine after the folded read still wins when it is merged in later. Stamping
// the kept lines with the compaction's clock would have made the read look newer
// than any unmark made before the compaction ran.
const recentUnmark = new Date(Date.now() - 3600000).toISOString()
const mergedUnmark = compacted.concat([{ id: 'a', read: false, at: recentUnmark }])
ok(!foldMarks(mergedUnmark).read.has('a'),
  'an unmark merged after the compaction still wins, because the kept line kept its own time',
  [...foldMarks(mergedUnmark).read])

// --- a fold can be written whole, which is what the migration does ---
put([])
await writeFold(file, foldMarksWithTimes([
  { id: 'm', read: true, at: '2026-12-08T09:00:00.000Z' },
  { id: 'n', starred: false, at: '2026-12-08T09:00:00.000Z' },
]))
const written = lines().map((line) => JSON.parse(line))
ok(written.length === 2, 'one line per field the fold knows', written.length)
ok(written.every(function (row) {
  return typeof row.read === 'boolean' || typeof row.starred === 'boolean'
}), 'each naming the field it moves', written)

rmSync(dir, { recursive: true, force: true })
finish()
