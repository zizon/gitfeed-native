// Rewriting one item shard in place, for the two passes that do it: the fetch's
// healing pass (a feed now serves a longer body than the archive holds) and the
// repair queue the fetch books when the body lives in a store it may not write.
// One copy keeps the length rule from drifting between them.

import { updateNdjson } from './store.js'
import type { Item } from '../shared/types.js'

/**
 * Replace the archived bodies of the rows one shard carries, keeping everything
 * else, and only where the new body is longer than the one held.
 * @param file - the shard to rewrite.
 * @param longer - item id to the longer summary the feed serves.
 * @returns the ids this shard actually rewrote.
 */
export async function patchShard(file: string, longer: Map<string, string>): Promise<string[]> {
  // A boxed list: the map callback runs synchronously, but a plain `let` trips
  // the unnecessary-condition rule because TS cannot see the write.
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
