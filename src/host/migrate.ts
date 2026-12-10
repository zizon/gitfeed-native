// The data root's schema, and the migrations that move it forward.
//
// The reader's files outlive any one build: a root is a git repository the
// reader has had for months, cloned on a second machine, and carried through
// plugin upgrades in both directions. A change to that on-disk shape is a
// version, and a version is moved by one named, idempotent step — never by an
// upgrade path that only works if the reader ran every release in order.
//
// `data/schema.json` is the manifest: it is committed, so both machines agree
// on what the root is, and `migrate` refuses to touch a root a newer build has
// already moved. A root with no manifest is either brand new (nothing to do but
// write one) or from before the manifest existed, which the first migration
// recognises by its files.

import { existsSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readMarksWithTimes, writeFold } from './marks.js'
import type { MarkPaths } from './marks.js'
import { readJson, writeJson } from './store.js'

/** The schema this build writes and understands. */
export const SCHEMA_VERSION = 2

/** One step: the version it produces, what it is called, and what it does. */
export interface Migration {
  to: number
  name: string
  up: (root: string) => Promise<void>
}

/** What `migrate` did. */
export interface MigrateResult {
  from: number
  to: number
  /** The names of the steps that ran, in order. */
  applied: string[]
}

/** Where a root keeps its marks, in the order the fold wants them. */
export function markPaths(root: string): MarkPaths {
  return {
    marks: path.join(root, 'data', 'marks.ndjson'),
    read: path.join(root, 'data', 'read.ndjson'),
    starred: path.join(root, 'data', 'starred.ndjson'),
  }
}

/** The manifest's path. */
export function schemaPath(root: string): string {
  return path.join(root, 'data', 'schema.json')
}

/**
 * Make sure `.gitattributes` carries one merge rule.
 *
 * A migrated root needs the union rule for the file the migration introduces,
 * and a hand-made root needs it as much as a seeded one. The line is added once,
 * preserving what the file already says, and a file that already has it is left
 * untouched.
 * @param root - the data root.
 * @param rule - the attribute line, e.g. `data/marks.ndjson merge=union`.
 * @param comment - the line to write above it.
 */
async function ensureAttribute(root: string, rule: string, comment: string): Promise<void> {
  const file = path.join(root, '.gitattributes')
  let text = ''
  try {
    text = await readFile(file, 'utf8')
  } catch {
    // A hand-made root gets the rules like any other.
  }
  if (text.split('\n').some(function (line) { return line.trim() === rule })) return
  const head = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`
  await writeFile(file, `${head}${comment}\n${rule}\n`)
}

/**
 * Drop a file if it is there.
 * @param file - the path.
 */
async function remove(file: string): Promise<void> {
  try {
    await unlink(file)
  } catch {
    // Already gone: the migration is idempotent, so this is not a failure.
  }
}

/**
 * Fold any pre-merge files that are still here into the merged log, and remove
 * them.
 *
 * The versioned step below runs this as its work, and `migrate` runs it again on
 * every sync: a machine still on the old build writes `read.ndjson` /
 * `starred.ndjson` back into a migrated root, and those lines have to reach the
 * merged log rather than sit beside it forever (the reader folds them either
 * way, so the state is never wrong — but the commit is what the other machines
 * read). Idempotent: nothing to drain, nothing written.
 * @param root - the data root.
 * @returns whether it drained anything.
 */
async function drainLegacy(root: string): Promise<boolean> {
  const paths = markPaths(root)
  if (!existsSync(paths.read) && !existsSync(paths.starred)) return false
  const fold = await readMarksWithTimes(paths)
  await ensureAttribute(root, 'data/marks.ndjson merge=union',
    '# Read/star state is one append-only log of events (one per line), folded by')
  // The lines keep the times they had: a drain is a format move, not an event.
  await writeFold(paths.marks, fold)
  await remove(paths.read)
  await remove(paths.starred)
  return true
}

/** The steps, oldest first. Each is idempotent and safe to re-run after a crash. */
const MIGRATIONS: Migration[] = [
  {
    to: 2,
    name: 'one marks log',
    /**
     * Fold `read.ndjson` and `starred.ndjson` into `data/marks.ndjson`.
     *
     * The order is what makes a crash harmless: the merged file is written
     * first, the legacy pair deleted second, and the manifest last. Re-running
     * after a crash between any two of them folds whatever is left — including
     * the already-written merged log — and produces the same state.
     */
    up: async function (root: string) {
      await drainLegacy(root)
    },
  },
]

/**
 * The version a root is at.
 *
 * The manifest answers it when it exists. Without one, a root that carries the
 * pre-merge files is version 1 and anything else is a fresh root this build
 * created — which is current, so the first read of it writes the manifest
 * instead of replaying migrations over empty files.
 * @param root - the data root.
 * @returns the version.
 */
async function versionOf(root: string): Promise<number> {
  const manifest = await readJson<{ version?: unknown }>(schemaPath(root), {})
  if (typeof manifest.version === 'number' && Number.isFinite(manifest.version)) return manifest.version
  const paths = markPaths(root)
  if (existsSync(paths.read) || existsSync(paths.starred)) return 1
  return SCHEMA_VERSION
}

/**
 * Bring a root up to this build's schema.
 *
 * Runs under the caller's checkout lock — the only caller is a sync — so a pull
 * cannot rewrite the files a step is folding.
 * @param root - the data root.
 * @returns what ran, and the versions it moved between.
 * @throws when the root was written by a newer build, naming both versions.
 */
export async function migrate(root: string): Promise<MigrateResult> {
  const from = await versionOf(root)
  if (from > SCHEMA_VERSION) {
    throw new Error(
      `gitfeed: ${root} is at schema ${from}, and this build speaks ${SCHEMA_VERSION} — update the plugin on this machine`,
    )
  }
  const applied: string[] = []
  let version = from
  for (const step of MIGRATIONS) {
    if (step.to <= version) continue
    await step.up(root)
    applied.push(step.name)
    version = step.to
  }
  // A root already at this version can still have legacy files: an older build
  // on another machine writes them back. Draining is not a version step, it is
  // the input's shape.
  if (await drainLegacy(root)) applied.push('drain pre-merge marks')
  if (applied.length > 0 || !existsSync(schemaPath(root))) {
    await writeJson(schemaPath(root), { version: version })
  }
  return { from: from, to: version, applied: applied }
}
