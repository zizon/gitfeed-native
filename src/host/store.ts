// Tiny NDJSON/JSON helpers shared by the fetcher and the reader.
//
// Three rules hold for every file here. A file is replaced by rename, never
// truncated in place, so a crash or a full disk leaves the previous contents
// rather than half of the new ones — through a private, exclusively-created
// sibling, so two processes cannot share one. A file has one writer at a time:
// the fetch appends rows to a shard while an unsubscribe rewrites the same
// shard, and an append that lands between that read and that write would
// vanish. And a line that cannot be parsed is a torn tail from a crash: the
// reader drops it and rewrites the file without it, so what is on disk is what
// was served and the fragment is not carried into the next rewrite.

import { randomBytes } from 'node:crypto'
import { readFile, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { warn } from './log.js'

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
}

/**
 * The shard one item belongs to: its calendar month, `YYYY-MM`.
 *
 * The fetcher, the repair queue and the test fixtures all name shards this way,
 * so the rule lives in one function rather than in the `slice(0, 7)` that each
 * of them used to write.
 * @param date - the item's ISO timestamp.
 * @returns the shard's name, without the extension.
 */
export function itemMonth(date: string): string {
  return date.slice(0, 7)
}

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

/**
 * Read a committed JSON file, with only "missing" answered by the fallback.
 *
 * `readJson` is deliberately forgiving for machine-local caches. The files the
 * reader commits are not: a `feeds.json` with a syntax error used to read as
 * "no subscriptions", and the next subscribe wrote that empty list back,
 * losing every entry. A parse failure is therefore a reportable error, not a
 * default.
 * @param file - absolute path.
 * @param fallback - the value for a file that does not exist.
 * @returns the parsed value.
 */
export async function readJsonStrict<T>(file: string, fallback: T): Promise<T> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw err
  }
  try {
    return JSON.parse(text) as T
  } catch (err) {
    throw new Error(`${path.basename(file)} is not valid JSON: ${(err as Error).message}`)
  }
}

/** One writer at a time, per file, for the life of the process. */
const queues = new Map<string, Promise<void>>()

/**
 * Run one write after whatever is already queued for that file.
 * @param file - absolute path whose queue to join.
 * @param task - the write, which must not call back into this file's queue.
 * @returns the task's value.
 */
function serialized<T>(file: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(file) ?? Promise.resolve()
  const run = previous.then(task, task)
  // The queue only orders writes; a failed write is answered to the caller that
  // asked for it, so the tail carries no outcome of its own.
  const tail = run.then(chainStep, chainStep)
  queues.set(file, tail)
  // Forgotten once it is the tail: a later write may have chained on, and its
  // entry is the one the map must keep.
  const settle = function (): void {
    if (queues.get(file) === tail) queues.delete(file)
  }
  void tail.then(settle, settle)
  return run
}

/** A chain step whose result is answered elsewhere. */
function chainStep(): void { /* the outcome is not the queue's */ }

/**
 * Replace a file's contents in one step: write a sibling, sync it, rename it over.
 *
 * The sibling is private to this call — pid and randomness in the name, opened
 * with `wx` so an existing file is never reused — because the queue below is per
 * process and the plugin and the CLI can write the same file from two of them. A
 * fixed `${file}.tmp` let one process truncate the other's temp and rename it
 * into place, which is exactly the torn file the rename was meant to rule out.
 * A crash between the write and the rename leaves one orphaned sibling; it
 * matches the `*.tmp` ignore rule and nothing will ever pick it up, so it is
 * litter rather than damage.
 */
async function writeAtomic(file: string, text: string): Promise<void> {
  await ensureDir(path.dirname(file))
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  // The rename is atomic, but the bytes it points at are only on disk once the
  // temp has been synced: without that, a power cut can leave a zero-length
  // file where the comment above promises the previous contents.
  const handle = await open(temp, 'wx')
  try {
    await handle.writeFile(text)
    await handle.sync()
  } catch (err) {
    await handle.close()
    await unlink(temp).catch(chainStep)
    throw err
  }
  await handle.close()
  await rename(temp, file)
}

export function writeJson(file: string, value: unknown): Promise<void> {
  return serialized(file, function () { return writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`) })
}

/**
 * Parse one file's lines, counting the ones that are not rows.
 * @param file - the file to read.
 * @param warn - whether a dropped line is worth saying out loud; a repair's own
 *   re-read of the same file is not.
 * @returns the rows, and how many lines were dropped.
 */
async function parseNdjson(file: string, announce = true): Promise<{ rows: unknown[]; dropped: number }> {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return { rows: [], dropped: 0 }
  }
  const rows: unknown[] = []
  const lines = raw.split('\n')
  let dropped = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    // A blank line is not damage: the split leaves one after the trailing
    // newline, and a hand edit can leave more. `JSON.parse` accepts the spaces
    // and carriage returns itself, so the only thing `trim` decides is this
    // test — and it has to be made here, or a file that merely ends with an
    // extra newline would count as a dropped line and be rewritten.
    if (line.trim() === '') continue
    try {
      rows.push(JSON.parse(line) as unknown)
    } catch {
      dropped += 1
      // A half-written line should never take the whole reader down — but it is
      // still data this reader is not getting, so it is said out loud rather
      // than dropped in silence.
      if (announce) warn(`gitfeed: ${file}:${i + 1} is not a readable row; skipped`)
    }
  }
  return { rows: rows, dropped: dropped }
}

/**
 * Read one file's rows, and make the file agree with what was returned.
 *
 * A line that cannot be parsed is a torn tail left by a crash (or a hand edit):
 * the reader drops it, and the file keeps it, so the next read drops it again
 * and a rewrite of the file — an unsubscribe, a repair, a sink — carries the
 * fragment along as if it were data. Rewriting it out once, with only the rows
 * that parsed, is what makes disk and reader the same thing; it happens only
 * when something was dropped, so a clean file is never touched, and the check
 * and the rewrite both run inside the file's queue so a concurrent append can
 * never be the row that vanishes.
 *
 * The rewrite is best effort: a read-only checkout still gets its rows, with the
 * fragment left where it is and a warning saying so.
 * @param file - the file to read.
 * @returns the rows it holds.
 */
export async function readNdjson<T = Record<string, unknown>>(file: string): Promise<T[]> {
  const parsed = await parseNdjson(file)
  if (parsed.dropped > 0) await repairFile(file)
  return parsed.rows as T[]
}

/**
 * Drop a file's unreadable lines, if it has any.
 * @param file - the file to repair.
 */
async function repairFile(file: string): Promise<void> {
  try {
    await serialized(file, async function () {
      // Re-read inside the queue: another writer may have repaired it already,
      // or appended a whole row while this read was parsing.
      const again = await parseNdjson(file, false)
      if (again.dropped === 0) return
      await writeAtomic(file, ndjsonText(again.rows))
      warn(`gitfeed: ${file} repaired: ${again.dropped} unreadable line(s) dropped, ${again.rows.length} kept`)
    })
  } catch (err) {
    warn(`gitfeed: ${file} could not be repaired (${(err as Error).message}); its unreadable lines stay`)
  }
}

/** One shard's on-disk text: a row per line, trailing newline when not empty. */
function ndjsonText(rows: unknown[]): string {
  return rows.map(function (r) { return JSON.stringify(r) }).join('\n') + (rows.length ? '\n' : '')
}

/**
 * Append lines to a file, starting on a fresh line.
 *
 * A process killed mid-append leaves the file ending in half a row. Appending
 * straight onto that joins the partial line to the next one, so `readNdjson`
 * cannot parse either and the *new* row is lost along with the torn one. The
 * tail byte is checked through the same open handle the append writes through:
 * one open, one stat, one read, one write.
 * @param file - the file to append to.
 * @param rows - the lines to add.
 */
export async function appendNdjson(file: string, rows: unknown[]): Promise<void> {
  if (rows.length === 0) return Promise.resolve()
  return serialized(file, async function () {
    await ensureDir(path.dirname(file))
    // `a+`: O_APPEND for the write, plus read permission for the one-byte look
    // at the tail. An explicit position keeps the read independent of it.
    const handle = await open(file, 'a+')
    try {
      const info = await handle.stat()
      let lead = ''
      if (info.size > 0) {
        const last = Buffer.alloc(1)
        await handle.read(last, 0, 1, info.size - 1)
        if (last[0] !== 10) lead = '\n'
      }
      await handle.writeFile(lead + ndjsonText(rows))
    } finally {
      await handle.close()
    }
  })
}

export function writeNdjson(file: string, rows: unknown[]): Promise<void> {
  return serialized(file, function () { return writeAtomic(file, ndjsonText(rows)) })
}

/**
 * Rewrite one file from the rows it holds right now, without an append
 * slipping between the read and the write.
 * @param file - absolute path.
 * @param transform - the rows to keep, or null to leave the file untouched.
 * @returns how many rows the rewrite removed; negative when it added some.
 */
export function updateNdjson<T>(file: string, transform: (rows: T[]) => T[] | null): Promise<number> {
  return serialized(file, async function () {
    // Parsed here rather than through `readNdjson`: this task already holds the
    // file's queue, and a repair would wait on it. A rewrite drops the fragment
    // anyway, which is the same result.
    const { rows } = await parseNdjson(file)
    const next = transform(rows as T[])
    if (next === null) return 0
    await writeAtomic(file, ndjsonText(next))
    return rows.length - next.length
  })
}

export async function listShards(dir: string): Promise<string[]> {
  let names
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  return names
    .filter(function (name) { return name.endsWith('.ndjson') })
    .sort()
    .map(function (name) { return path.join(dir, name) })
}
