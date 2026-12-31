/** Deterministic data roots for the suites: no network, no user data. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { itemMonth } from '../lib/host/store.js'

/** The shard a dated item belongs in, as the fetcher itself names them. */
export function shardOf(isoDate) {
  return itemMonth(isoDate)
}

/**
 * Create a scratch data root.
 * @param {object} [options]
 * @param {Array<object>} [options.feeds] subscription entries.
 * @param {Array<object>} [options.items] item rows, sharded by month.
 * @param {string[]} [options.read] ids marked read.
 * @param {string[]} [options.starred] ids starred.
 * @returns {string} absolute root, to be removed with {@link removeRoot}.
 */
export function makeDataRoot(options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'gitfeed-test-'))
  mkdirSync(path.join(root, 'data', 'items'), { recursive: true })
  // Fixture dates are fixed so the assertions are; retention would eventually
  // expire them as the wall clock moves. These suites are not about pruning,
  // so their roots keep everything and stay independent of the calendar.
  writeFileSync(path.join(root, 'config.json'), JSON.stringify({ fetch: { keepMonths: 0 } }, null, 2) + '\n')
  writeFileSync(path.join(root, 'feeds.json'), JSON.stringify({ feeds: options.feeds || [] }, null, 2) + '\n')
  writeFileSync(path.join(root, 'data', 'marks.ndjson'), marksText(options.read || [], options.starred || []))
  writeFileSync(path.join(root, 'data', 'meta.json'), '{}\n')
  for (const item of options.items || []) {
    appendItem(path.join(root, 'data', 'items'), item)
  }
  return root
}

/** A fixed act time: the fixtures assert the state, not the clock. */
const MARKED_AT = '2026-01-01T00:00:00.000Z'

/**
 * The one marks log, in the shape `writeFold` writes: one line per id, both
 * fields on it when both hold, sorted by id.
 *
 * The fixtures used to write the pre-merge `read.ndjson`/`starred.ndjson` pair,
 * which meant every suite exercised the fold nobody's root has any more. A test
 * that *is* about that pair writes it itself.
 * @param {string[]} read - ids marked read.
 * @param {string[]} starred - ids starred.
 * @returns {string} the log's text.
 */
function marksText(read, starred) {
  const ids = Array.from(new Set([...read, ...starred])).sort()
  const lines = ids.map(function (id) {
    const line = { id: id }
    if (read.includes(id)) line.read = true
    if (starred.includes(id)) line.starred = true
    line.at = MARKED_AT
    return JSON.stringify(line)
  })
  return lines.length > 0 ? `${lines.join('\n')}\n` : ''
}

/** Write one item row into its shard, creating the shard when new. */
export function appendItem(itemsDir, item) {
  mkdirSync(itemsDir, { recursive: true })
  const file = path.join(itemsDir, `${shardOf(item.date)}.ndjson`)
  writeFileSync(file, `${JSON.stringify(item)}\n`, { flag: 'a' })
}

export function removeRoot(root) {
  rmSync(root, { recursive: true, force: true })
}

/**
 * A small, deterministic library: two feeds, tied timestamps, no network.
 * @param {number} [count] items per feed.
 * @returns {{feeds: Array<object>, items: Array<object>}}
 */
export function sampleLibrary(count = 32) {
  const feeds = [
    { id: 'feed-a', url: 'https://example.com/a.xml', title: 'Alpha Notes', folder: 'Daily' },
    { id: 'feed-b', url: 'https://example.com/b.xml', title: 'Beta Notes', folder: 'Weekly' },
  ]
  const items = []
  for (const feed of feeds) {
    for (let i = 0; i < count; i++) {
      // Every fourth item shares its timestamp with the next one, so the id
      // tie-break is exercised rather than assumed.
      const minute = (count - i) - ((count - i) % 4)
      const date = new Date(Date.UTC(2026, 0, 20, 12, minute, 0)).toISOString()
      items.push({
        id: `${feed.id}-${String(i).padStart(3, '0')}`,
        feed: feed.id,
        title: `${feed.title} item ${i}`,
        link: `https://example.com/${feed.id}/${i}`,
        date: date,
        author: 'Author',
        summary: `<p>${'summary text for ' + feed.id + ' item ' + i + '; '.repeat(12)}</p>`,
      })
    }
  }
  return { feeds, items }
}

function ndjson(ids) {
  return ids.map(function (id) { return `${JSON.stringify({ id })}\n` }).join('')
}

/** The controller's groups, for a fake built as one flat object. */
const GROUPS = {
  list: ['getList', 'countInView', 'heldCount', 'setHold', 'releaseSticky', 'trimSticky', 'releaseHeld',
    'articleHeight', 'setArticleHeight'],
  reading: ['mark', 'select', 'closeArticle', 'move', 'toggleRead', 'toggleStar', 'openCurrent', 'escape'],
  marks: ['markAll', 'markEverything', 'markGroup', 'markFeed', 'markFolder', 'undoMark'],
  scope: ['selectFeed', 'openGroup', 'setFilter', 'setQuery'],
  prefs: ['setGroupBy', 'setHideEmpty', 'setMarkOnScroll', 'setShowDigest', 'setInterestOrder',
    'setFolderOpen', 'setRailWidth', 'setRailHidden'],
  feeds: ['addFeed', 'importOpml', 'exportOpml', 'removeFeed', 'setFeedFolder', 'feedTitle', 'feedFolder'],
  git: ['runAction', 'reconnect', 'digest'],
}

/**
 * A fake controller: the flat object a test writes, grouped the way the real one
 * is. Only the members the test defined are carried, so a member the components
 * call but the test did not is still a plain failure.
 * @param flat - flat name to function, plus the published snapshot's own members.
 * @returns the grouped surface.
 */
export function groupedController(flat) {
  const out = {}
  const taken = new Set()
  for (const [group, names] of Object.entries(GROUPS)) {
    const part = {}
    for (const name of names) {
      if (typeof flat[name] === 'function') {
        part[name] = flat[name]
        taken.add(name)
      }
    }
    out[group] = part
  }
  for (const [name, value] of Object.entries(flat)) {
    if (!taken.has(name)) out[name] = value
  }
  return out
}
