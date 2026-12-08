// Archived bodies a fetch could not write: queued, then applied by the sync.
//
// The fetch writes the cache (`.local/items`) and never the committed archive
// (`data/items`, git's). A repair — a feed now serving a body longer than the
// archived copy, after the cap was raised — can therefore point at a row that
// lives only in the archive, where the fetch may not write. Shadowing it in the
// cache would heal the model and leave the archive short, with the truth in a
// gitignored directory: a second home for one fact.
//
// So the fetch books those rows in `.local/repairs.ndjson` and the sync applies
// them: it already holds the checkout, and its commit is exactly where an
// archive change belongs. Applying is idempotent — a row is replaced only when
// the body is longer — so a crash between the fetch and the sync re-applies to
// the same result.

import path from 'node:path'
import { appendNdjson, ensureDir, listShards, readNdjson, updateNdjson } from './store.js'
import { pathsFor } from './settings.js'
import type { Item } from '../shared/types.js'

/** The queue's path under the machine-local cache. */
export function repairsPath(root: string): string {
  return pathsFor(root).repairs
}

/**
 * Replace the archived body of one shard's rows, keeping everything else.
 * @param file - the shard to rewrite.
 * @param longer - item id to the longer body.
 * @returns how many rows it actually replaced.
 */
async function patchShard(file: string, longer: Map<string, string>): Promise<string[]> {
  const applied: string[] = []
  await updateNdjson<Item | null>(file, function (rows) {
    const next = rows.map(function (row) {
      if (!row) return row
      const summary = longer.get(row.id)
      if (summary === undefined || summary.length <= (row.summary || '').length) return row
      applied.push(row.id)
      return Object.assign({}, row, { summary: summary })
    })
    return applied.length ? next : null
  })
  return applied
}

/**
 * The queue's rows, as the ids to replace and the row each came from.
 * @param rows - the parsed queue.
 * @returns the longer body per id, and the row it was booked with.
 */
function pending(rows: ReadonlyArray<Item | null>): { longer: Map<string, string>; byId: Map<string, Item> } {
  const longer = new Map<string, string>()
  const byId = new Map<string, Item>()
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || typeof row.date !== 'string') continue
    if (typeof row.summary !== 'string' || longer.has(row.id)) continue
    longer.set(row.id, row.summary)
    byId.set(row.id, row)
  }
  return { longer: longer, byId: byId }
}

/**
 * Replace the bodies the archive already carries.
 * @param itemsDir - the committed shards.
 * @param longer - item id to the longer body; the ids it applies are removed.
 * @param byId - the row each id came from, for its month.
 * @returns how many rows were replaced.
 */
async function patchPending(
  itemsDir: string, longer: Map<string, string>, byId: Map<string, Item>,
): Promise<number> {
  let repaired = 0
  const byMonth = new Map<string, Map<string, string>>()
  for (const [id, summary] of longer) {
    const month = byId.get(id)?.date.slice(0, 7) || ''
    if (!month) continue
    let patch = byMonth.get(month)
    if (!patch) {
      patch = new Map<string, string>()
      byMonth.set(month, patch)
    }
    patch.set(id, summary)
  }
  for (const [month, patch] of byMonth) {
    for (const id of await patchShard(path.join(itemsDir, `${month}.ndjson`), patch)) {
      longer.delete(id)
      repaired += 1
    }
  }
  // A feed may have re-dated the row since it was archived: an id its own month
  // did not carry is looked for in the other shards.
  if (longer.size > 0) {
    for (const file of await listShards(itemsDir)) {
      if (longer.size === 0) break
      for (const id of await patchShard(file, longer)) {
        longer.delete(id)
        repaired += 1
      }
    }
  }
  return repaired
}

/**
 * Add the bodies no shard carries at all.
 *
 * The model resolves a duplicate id by the longer body, so an append is the same
 * answer as a patch for a row whose shard is gone.
 * @param itemsDir - the committed shards.
 * @param longer - the ids still to write.
 * @param byId - the row each id came from.
 * @returns how many rows were added.
 */
async function appendMissing(
  itemsDir: string, longer: Map<string, string>, byId: Map<string, Item>,
): Promise<number> {
  const byMonth = new Map<string, Item[]>()
  for (const [id] of longer) {
    const row = byId.get(id)
    if (!row) continue
    const month = row.date.slice(0, 7)
    const bucket = byMonth.get(month)
    if (bucket) bucket.push(row)
    else byMonth.set(month, [row])
  }
  let written = 0
  if (byMonth.size === 0) return 0
  await ensureDir(itemsDir)
  for (const [month, bucket] of byMonth) {
    await appendNdjson(path.join(itemsDir, `${month}.ndjson`), bucket)
    written += bucket.length
  }
  return written
}

/**
 * Apply the pending repairs to the committed archive, and clear the queue.
 *
 * Idempotent: a body is replaced only when the queued one is longer, and the
 * queue is emptied by replacing it, so a run that crashes halfway re-applies to
 * the same archive.
 * @param root - the data root.
 * @returns how many bodies were repaired.
 */
export async function applyRepairs(root: string): Promise<number> {
  const queue = repairsPath(root)
  const rows = await readNdjson<Item | null>(queue)
  if (rows.length === 0) return 0
  const { longer, byId } = pending(rows)
  if (longer.size === 0) return 0
  const itemsDir = pathsFor(root).items
  let repaired = await patchPending(itemsDir, longer, byId)
  repaired += await appendMissing(itemsDir, longer, byId)
  // The queue is machine-local work, not state: replacing it with nothing is how
  // it is cleared, and it cannot leave a line behind.
  await updateNdjson<Item | null>(queue, function () { return [] })
  return repaired
}
