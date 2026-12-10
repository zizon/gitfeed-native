// The attention log: a committed, append-only record of the two acts that say a
// source is worth the reader's time. It lives beside the read and star state
// because it is the same kind of thing — reader state, written here, carried to
// another machine by Sync — and it is append-only for the same reason: two
// machines that write different rows can never conflict. The theory of what the
// rows mean is in `shared/interest.ts`; this module only reads, appends, and
// bootstraps the file.

import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { appendNdjson, readNdjson, updateNdjson } from './store.js'
import { interestKey, interestScores, isInterestKind } from '../shared/interest.js'
import type { InterestEvent } from '../shared/interest.js'
import type { Item } from '../shared/types.js'

/**
 * The merge rule the data repository needs for this file. Appending on two
 * machines is the normal case, not a race to resolve: `union` keeps both sides.
 */
const MERGE_RULE = 'data/interest.ndjson merge=union'
const MERGE_COMMENT = '# The attention log is append-only (one act per line).'
/** Roots whose `.gitattributes` this process has already looked at. */
const ruleChecked = new Set<string>()
/** Logs this process has read, the acts they held, and the file they were read from. */
const knownKeys = new Map<string, { stamp: string; keys: Set<string> }>()

/**
 * The acts the log holds, as far as they are readable as acts.
 *
 * A row a hand edit or an older build left unusable is dropped here rather than
 * at the score: a log is committed history, and one bad line must cost one line,
 * not the state read that would have shown the reader its list.
 * @param file - absolute path of the log.
 * @returns the usable rows, in the order they were appended.
 */
export async function readInterest(file: string): Promise<InterestEvent[]> {
  // A line can be any JSON value; `null` is what an emptied row parses to.
  const rows = await readNdjson<Record<string, unknown> | null>(file)
  const events: InterestEvent[] = []
  for (const row of rows) {
    if (!row || !isInterestKind(row.kind)) continue
    const feed = typeof row.feed === 'string' ? row.feed : ''
    const at = typeof row.at === 'string' ? row.at : ''
    if (!feed || !Number.isFinite(Date.parse(at))) continue
    events.push({
      kind: row.kind,
      feed: feed,
      item: typeof row.item === 'string' ? row.item : '',
      at: at,
    })
  }
  return events
}

/**
 * Score every source the reader has shown attention to.
 * @param file - absolute path of the log.
 * @param nowMs - the clock the decay is measured against.
 * @returns the ranked sources and their scores; the rest are absent.
 */
export async function interestOf(file: string, nowMs: number): Promise<Record<string, number>> {
  return interestScores(await readInterest(file), nowMs)
}

/** A file's change stamp: what says whether the copy in memory is still it. */
async function stampOf(file: string): Promise<string> {
  try {
    const info = await stat(file)
    return `${info.size}:${info.mtimeMs}`
  } catch {
    return 'missing'
  }
}

/**
 * The acts the log already holds, re-read whenever the file moves.
 *
 * The set is a cache, not a fact: another machine's pull rewrites the log, and a
 * cache that never looks again answers "not there" for every act it brought, so
 * the same act is appended a second time and counts twice.
 * @param file - absolute path of the log.
 * @returns the acts it holds.
 */
async function keysOf(file: string): Promise<Set<string>> {
  const stamp = await stampOf(file)
  const held = knownKeys.get(file)
  if (held && held.stamp === stamp) return held.keys
  const keys = new Set((await readInterest(file)).map(interestKey))
  knownKeys.set(file, { stamp: stamp, keys: keys })
  return keys
}

/**
 * Record one act, unless the log already holds it.
 *
 * A duplicate is answered without a write: the file is committed history, and
 * the same row twice is two arguments for a source that earned one.
 * @param file - absolute path of the log.
 * @param event - the act, already validated by the caller.
 * @returns whether the log grew.
 */
export async function recordAttention(file: string, event: InterestEvent): Promise<boolean> {
  const keys = await keysOf(file)
  const key = interestKey(event)
  if (keys.has(key)) return false
  await ensureMergeRule(path.dirname(path.dirname(file)))
  await appendNdjson(file, [event])
  // The cache follows the write: a key remembered before the append landed
  // would turn every retry of that act into "already recorded" for the life of
  // the process, and the act would be lost silently.
  keys.add(key)
  return true
}

/**
 * Give the log a first entry for the stars the reader already has.
 *
 * Before this feature there was no log, so the one explicit interest signal the
 * archive holds — the starred rows — would otherwise be ignored until the
 * reader starred something again. They are seeded at full weight once, on the
 * first read of a root that has stars and no log; the timestamp is the seed, not
 * a claim about when the star was clicked.
 * @param file - absolute path of the log.
 * @param starred - the starred item ids.
 * @param items - the rows the ids are looked up in, for the source each belongs to.
 * @param nowMs - the seed timestamp.
 * @returns whether a log was written.
 */
export async function seedFromStars(
  file: string,
  starred: readonly string[],
  items: readonly Item[],
  nowMs: number,
): Promise<boolean> {
  if (starred.length === 0) return false
  const feedOf = new Map<string, string>()
  for (const item of items) feedOf.set(item.id, item.feed)
  const at = new Date(nowMs).toISOString()
  const rows: InterestEvent[] = []
  for (const id of starred) {
    const feed = feedOf.get(id)
    if (feed) rows.push({ kind: 'star', feed: feed, item: id, at: at })
  }
  if (rows.length === 0) return false
  await ensureMergeRule(path.dirname(path.dirname(file)))
  // The decision is the content, not the file's existence: a scaffolded root
  // creates an empty log, and checking for the file meant the stars of every
  // root this version made were never seeded. The fold and the replace happen
  // in one step of the file's own queue, so an act appended by `recordAttention`
  // between a check and a rewrite cannot be wiped by it.
  // The delta is negative when the rewrite added rows, zero when it found a log
  // it left alone.
  const delta = await updateNdjson<InterestEvent>(file, function (existing) {
    return existing.length ? null : rows
  })
  if (delta >= 0) return false
  // The write is the log: a later act must not repeat one of these.
  knownKeys.set(file, { stamp: await stampOf(file), keys: new Set(rows.map(interestKey)) })
  return true
}

/**
 * Make sure the data repository merges this log instead of conflicting on it.
 *
 * The seeded roots carry the rule; a root from before this feature does not,
 * and a log pulled from another machine would then collide with the local one.
 * The line is added once, preserving what the file already says.
 * @param root - the data root.
 */
export async function ensureMergeRule(root: string): Promise<void> {
  if (ruleChecked.has(root)) return
  const file = path.join(root, '.gitattributes')
  let text = ''
  try {
    text = await readFile(file, 'utf8')
  } catch {
    // A hand-made root needs the rule as much as a seeded one.
  }
  const lines = text.split('\n')
  if (lines.some(function (line) { return line.trim() === MERGE_RULE })) {
    ruleChecked.add(root)
    return
  }
  const head = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`
  await writeFile(file, `${head}${MERGE_COMMENT}\n${MERGE_RULE}\n`)
  // Remembered only once the file says it: a failed write is retried by the
  // next reader instead of being assumed done.
  ruleChecked.add(root)
}
