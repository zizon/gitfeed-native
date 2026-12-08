// Read and star state: one append-only event log for what the reader has done
// with a row.
//
// An event is a line naming the fields it moves — `read`, `starred`, or both —
// so a mark and a star are the same kind of thing and neither needs a file of
// its own. Two machines' lines both survive `merge=union`, and {@link foldMarks}
// decides by time: the later event for a field wins, so an unmark written on
// another machine beats a stale mark instead of being resurrected by the merge.
//
// Roots written before this file existed kept their marks in `data/read.ndjson`
// and `data/starred.ndjson`, one field per file. Those are still read — the
// migration in `migrate.ts` folds them into this log and removes them — so a
// root works before, during, and after the move.

import { appendNdjson, readNdjson, updateNdjson, writeNdjson } from './store.js'

/** One field of the per-item state. */
export type MarkField = 'read' | 'starred'

/** What the reader has done with each row it has touched. */
export interface MarkState {
  read: Set<string>
  starred: Set<string>
  /**
   * Every id any line named, including the ones that are currently off. A
   * compacted log keeps a line for each of these: dropping an "off" id would let
   * a stale "on" line from another machine win the merge by being the only line
   * left — which is the resurrection the whole event log exists to prevent.
   */
  known: Set<string>
}

/** The three files a root's marks can live in, newest format first. */
export interface MarkPaths {
  /** The merged log this module writes. */
  marks: string
  /** A root written before the merge: read state only. */
  read: string
  /** A root written before the merge: star state only. */
  starred: string
}

/** One line's claim about one field: whether it was on, and the order seen. */
interface Claim {
  at: string | null
  seq: number
  on: boolean
}

/**
 * Fold one source's lines into a pair of sets.
 *
 * A line may name its own fields (the merged log) or, for a legacy file, carry
 * only the field that file held. `seq` is a counter across every source, so two
 * sources with equal timestamps fall back to the order they were folded in —
 * which is why the legacy files are folded before the merged one.
 * @param state - the state to fold into, updated in place.
 * @param seen - the winning claim per id and field.
 * @param rows - the lines.
 * @param legacy - the field of a pre-merge file, or null for the merged log.
 * @param next - a counter, by reference.
 */
function foldInto(
  state: MarkState,
  seen: Map<string, Claim>,
  rows: readonly unknown[],
  legacy: MarkField | null,
  next: { seq: number },
): void {
  const fields: MarkField[] = legacy ? [legacy] : ['read', 'starred']
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const line = row as Record<string, unknown>
    const id = typeof line.id === 'string' ? line.id : ''
    if (!id) continue
    state.known.add(id)
    const at = typeof line.at === 'string' ? line.at : null
    for (const field of fields) {
      // A line that names no field at all is a pre-merge line, whose presence
      // was the value: on.
      if (!legacy && line[field] === undefined) continue
      const on = line[field] === undefined ? true : line[field] !== false
      const key = `${field}\u0000${id}`
      const held = seen.get(key)
      next.seq += 1
      const claim: Claim = { at: at, seq: next.seq, on: on }
      if (held === undefined || laterThan(claim, held)) {
        seen.set(key, claim)
        if (on) state[field].add(id)
        else state[field].delete(id)
      }
    }
  }
}

/**
 * Whether one claim is later than another: by timestamp, then by the order the
 * lines were seen when the timestamps are equal or missing.
 * @param left - the claim to test.
 * @param right - the claim it is compared against.
 * @returns true when `left` is the later of the two.
 */
function laterThan(left: Claim, right: Claim): boolean {
  if (left.at !== null && right.at !== null && left.at !== right.at) return left.at > right.at
  if (left.at !== null && right.at === null) return true
  if (left.at === null && right.at !== null) return false
  return left.seq > right.seq
}

/**
 * Fold several sources into one state, oldest source first.
 * @param sources - the lines and whether each is a pre-merge file.
 * @returns the read and starred sets.
 */
function foldSources(sources: Array<{ rows: readonly unknown[]; legacy: MarkField | null }>): MarkState {
  const state: MarkState = { read: new Set<string>(), starred: new Set<string>(), known: new Set<string>() }
  const seen = new Map<string, Claim>()
  const next = { seq: 0 }
  for (const source of sources) foldInto(state, seen, source.rows, source.legacy, next)
  return state
}

/**
 * The state one merged log describes.
 * @param rows - the lines.
 * @returns the read and starred sets.
 */
export function foldMarks(rows: readonly unknown[]): MarkState {
  return foldSources([{ rows: rows, legacy: null }])
}

/**
 * The state a root's files describe: the merged log, then the pre-merge pair.
 * Missing files are empty, so a fresh root, a migrated one, and one that has
 * never been migrated all answer the same way.
 * @param paths - the three files.
 * @returns the read and starred sets.
 */
export async function readMarks(paths: MarkPaths): Promise<MarkState> {
  const legacyRead = await readNdjson<unknown>(paths.read)
  const legacyStarred = await readNdjson<unknown>(paths.starred)
  const merged = await readNdjson<unknown>(paths.marks)
  return foldSources([
    { rows: legacyRead, legacy: 'read' },
    { rows: legacyStarred, legacy: 'starred' },
    { rows: merged, legacy: null },
  ])
}

/**
 * Move ids to a state by appending one event each.
 *
 * Only the ids whose state actually moves are written: the log is a history of
 * changes, and re-stating a state that already holds would grow it for nothing.
 * The check is against the merged log alone — a pre-merge file still holding
 * the same fact would only produce an idempotent line, and the migration folds
 * both into one.
 * @param file - the merged log.
 * @param field - which field to move.
 * @param ids - the ids to move (already validated).
 * @param on - the state to put them in.
 * @param at - the act's timestamp, ISO with milliseconds.
 * @returns how many ids actually moved.
 */
export async function appendMarks(
  file: string, field: MarkField, ids: readonly string[], on: boolean, at: string,
): Promise<number> {
  if (ids.length === 0) return 0
  const state = foldMarks(await readNdjson<unknown>(file))
  const moving: string[] = []
  for (const id of ids) if (state[field].has(id) !== on) moving.push(id)
  if (moving.length === 0) return 0
  await appendNdjson(file, moving.map(function (id) {
    const row: Record<string, unknown> = { id: id }
    row[field] = on
    row.at = at
    return row
  }))
  return moving.length
}

/**
 * Rewrite a log as one winning line per id, naming both fields.
 *
 * Safe under `merge=union` precisely because nothing is dropped: every id keeps
 * a line, the line says what it is *not* as well as what it is, and a stale line
 * merged in beside it loses on time rather than coming back.
 * @param file - the merged log.
 * @returns how many lines the rewrite removed.
 */
export async function compactMarks(file: string): Promise<number> {
  const rows = await readNdjson<unknown>(file)
  if (rows.length === 0) return 0
  const state = foldMarks(rows)
  const at = new Date().toISOString()
  const kept = Array.from(state.known).sort().map(function (id) {
    return { id: id, read: state.read.has(id), starred: state.starred.has(id), at: at }
  })
  if (kept.length === rows.length) return 0
  await updateNdjson(file, function () { return kept })
  return rows.length - kept.length
}

/**
 * Write a state as one line per id, replacing whatever the file held.
 * @param file - the merged log.
 * @param state - the state to write.
 * @param at - the timestamp the lines carry.
 */
export async function writeMarks(file: string, state: MarkState, at: string): Promise<void> {
  await writeNdjson(file, Array.from(state.known).sort().map(function (id) {
    return { id: id, read: state.read.has(id), starred: state.starred.has(id), at: at }
  }))
}
