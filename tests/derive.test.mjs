// The rules that decide what the reader lists, exercised without a browser:
// the derivations are pure, so the filter, search, scope, and mark-scope
// counts can be checked against fixtures instead of by eye.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { finish, ok, repoRoot } from './harness.mjs'

const esbuild = [
  path.join(repoRoot, 'node_modules', '.bin', 'esbuild'),
  path.join(process.env.DSH_CHECKOUT || path.join(os.homedir(), 'deepseek-harness'), 'node_modules', '.bin', 'esbuild'),
].find(existsSync)

if (esbuild === undefined) {
  console.log('skip the derivations suite (no esbuild to compile the client module)')
  finish()
} else {
  const out = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-derive-'))
  const bundle = path.join(out, 'derive.mjs')
  try {
    execFileSync(esbuild, [
      path.join(repoRoot, 'src', 'client', 'derive.ts'),
      '--bundle',
      '--format=esm',
      '--platform=node',
      `--outfile=${bundle}`,
      '--log-level=warning',
    ])
    const {
      entriesOf,
      exhaustedGroups,
      feedFolder,
      feedTitle,
      folderNames,
      groupKey,
      listOf,
      markCountsOf,
      railGroups,
      searchPending,
      scopeOf,
      sourceOrder,
    } = await import(pathToFileURL(bundle).href)

    const feeds = new Map([
      ['feed-a', { id: 'feed-a', url: 'https://example.com/a.xml', title: 'Alpha Notes', folder: 'Daily' }],
      ['feed-b', { id: 'feed-b', url: 'https://example.com/b.xml', title: 'Beta Notes', folder: null }],
    ])
    function row(id, feed, title, summary) {
      return { id: id, feed: feed, title: title, link: `https://example.com/${id}`, date: '2026-01-20T12:00:00.000Z', author: 'Author', summary: summary }
    }
    const items = [
      row('a1', 'feed-a', 'First post', 'about <b>tides</b>'),
      row('a2', 'feed-a', 'Second post', 'about <b>weather</b>'),
      row('b1', 'feed-b', 'Third post', 'about <b>tides</b>'),
      row('b2', 'feed-b', 'Fourth post', 'closing note'),
    ]
    const none = new Set()
    // The kept map is what the controller builds: the pointer's keep, and the
    // article's. The helper takes the two raw facts so a case can say either one.
    function view(patch) {
      const kept = new Map()
      for (const id of patch?.stickyRead || []) kept.set(id, 'pointer')
      if (patch?.current) kept.set(patch.current, 'open')
      return Object.assign({
        items: items,
        read: none,
        starred: none,
        feeds: feeds,
        filter: 'unread',
        query: '',
        searchIds: null,
        feedId: null,
        kept: kept,
        heldArrivals: none,
        uncategorized: 'Uncategorized',
      }, patch, { kept: kept })
    }
    const ids = (rows) => rows.map((item) => item.id).join(',')

    ok(ids(listOf(view({}))) === 'a1,a2,b1,b2', 'unread with nothing marked shows everything in archive order')
    ok(ids(listOf(view({ read: new Set(['a1', 'b1']) }))) === 'a2,b2', 'a read row leaves the unread list')
    ok(
      ids(listOf(view({ read: new Set(['a1']), stickyRead: new Set(['a1']) }))) === 'a1,a2,b1,b2',
      'a row an implicit mark keeps stays put',
    )
    ok(
      ids(listOf(view({ heldArrivals: new Set(['a2']) }))) === 'a1,b1,b2',
      'a row a refresh is holding back stays out of the list',
    )
    // A refresh can move the read state under the row the article is drawn in
    // (a mark from another surface, a kept row the trim released): the block
    // must not lose the row it is drawn under.
    ok(
      ids(listOf(view({ read: new Set(['a1']), current: 'a1' }))) === 'a1,a2,b1,b2',
      'the open article keeps its row when a refresh marks it under the reader',
    )
    // The row the article hangs off is kept whatever the filter says — the
    // unstarring case is the one the old exemption missed entirely, so the block
    // vanished in place.
    ok(
      ids(listOf(view({ read: new Set(['a1']), current: 'a1', filter: 'starred', starred: new Set(['b2']) }))) === 'a1,b2',
      'a kept row is listed under the Starred filter too',
    )
    ok(
      ids(listOf(view({ filter: 'starred', starred: new Set(['b2']) }))) === 'b2',
      'the starred filter shows only starred rows',
    )
    ok(ids(listOf(view({ feedId: 'feed-a' }))) === 'a1,a2', 'a selected source scopes the list')
    ok(
      ids(listOf(view({ query: '  TIDES  ', searchIds: { query: 'TIDES', ids: new Set(['a1', 'b1']) } }))) === 'a1,b1',
      'search trims, lowercases, and matches the row text',
    )
    ok(
      ids(listOf(view({ query: 'beta', searchIds: { query: 'TIDES', ids: new Set(['a1', 'b1']) } }))).length === 0,
      'an answer filed for another query matches nothing until its own answer lands',
    )
    ok(ids(listOf(view({ query: 'nosuchword', searchIds: { query: 'nosuchword', ids: new Set() } }))).length === 0, 'a query with no match lists nothing')
    ok(
      ids(listOf(view({ query: 'beta', feedId: 'feed-a', searchIds: { query: 'beta', ids: new Set(['b1', 'b2']) } }))) === '',
      'search and scope narrow together',
    )
    ok(
      ids(listOf(view({ filter: 'all', read: new Set(['a1', 'a2', 'b1', 'b2']) }))) === 'a1,a2,b1,b2',
      'the all filter ignores read state',
    )

    const starTop = markCountsOf(view({ read: new Set(['a1', 'b2']), feedId: 'feed-a' }), listOf(view({ read: new Set(['a1', 'b2']), feedId: 'feed-a' })))
    ok(starTop.results === 1 && starTop.all === 2,
      'the marking scopes count what they would touch',
      starTop,
    )
    const unscoped = markCountsOf(view({}), listOf(view({})))
    ok(unscoped.results === unscoped.all, 'with nothing narrowing the view the two scopes agree', unscoped)
    ok(
      markCountsOf(view({ query: 'tides' }), listOf(view({ query: 'tides', searchIds: { query: 'tides', ids: new Set(['a1', 'b1']) } }))).results === 2,
      'the results scope counts the searched rows only',
    )
    const keptView = view({ read: new Set(['a1']), stickyRead: new Set(['a1']) })
    const keptCounts = markCountsOf(keptView, listOf(keptView))
    ok(
      keptCounts.results === 3,
      'a read row kept on screen is not counted as something to mark',
      keptCounts,
    )

    ok(feedTitle(feeds, 'feed-a') === 'Alpha Notes', 'a source is shown by its title')
    ok(feedTitle(feeds, 'feed-zzz') === 'feed-zzz', 'an unknown source id stays itself')
    ok(feedFolder(feeds, 'feed-a', 'Uncategorized') === 'Daily', 'a folder is the row grouping')
    ok(
      feedFolder(feeds, 'feed-b', 'Uncategorized') === 'Uncategorized',
      'a source without a folder lands in the fallback label',
    )
    ok(groupKey(items[0], 'feed', feeds, 'Uncategorized') === 'feed-a', 'grouping by source uses the id')
    ok(groupKey(items[2], 'folder', feeds, 'Uncategorized') === 'Uncategorized', 'grouping by folder uses the label')

    // A section is finished when nothing listed in it is still unread.
    const titleOf = (id) => feedTitle(feeds, id)
    const folderOf = (id) => feedFolder(feeds, id, 'Uncategorized')
    const sections = entriesOf(items, 'folder', { row: 10, group: 10 }, titleOf, folderOf)
    ok(
      sections.map((entry) => entry.kind).join(',') === 'group,row,row,group,row,row',
      'grouping flattens one header plus its rows per section',
      sections.map((entry) => entry.kind),
    )
    ok(
      exhaustedGroups(sections, new Set(['a1', 'a2']), 'unread').join(',') === 'Daily',
      'a section with nothing unread is finished',
      exhaustedGroups(sections, new Set(['a1', 'a2']), 'unread'),
    )
    ok(
      exhaustedGroups(sections, new Set(['a1']), 'unread').length === 0,
      'a section with one unread row is not finished',
    )
    ok(
      exhaustedGroups(sections, new Set(['a1', 'a2', 'b1', 'b2']), 'all').length === 0,
      'the all filter keeps finished sections',
    )
    ok(
      exhaustedGroups(sections, new Set(['a1', 'a2']), 'unread', 'Daily').length === 0,
      'the section the open article sits in keeps its rows until the reader leaves it',
    )
    const others = exhaustedGroups(sections, new Set(['a1', 'a2', 'b1', 'b2']), 'unread', 'Daily')
    ok(
      others.length === 1 && others[0] !== 'Daily',
      'and holding one section still retires the others',
      others,
    )
    ok(
      exhaustedGroups(entriesOf(items, 'none', { row: 10, group: 10 }, titleOf, folderOf), new Set(['a1', 'a2']), 'unread').length === 0,
      'an ungrouped list has no section to finish',
    )

    // --- the open article is an entry of the list, under its own row ---
    // The article is not a pane: it is drawn in the list's flow, so the entries
    // the viewport windows over carry it with the height its block took.
    const flat = entriesOf(items, 'none', { row: 10, group: 10 }, titleOf, folderOf, {
      inline: { itemId: 'b1', height: 240 },
    })
    ok(
      flat.map((entry) => entry.kind).join(',') === 'row,row,row,article,row',
      'an open article is one entry, drawn after the row it belongs to',
      flat.map((entry) => entry.kind),
    )
    const block = flat[3]
    ok(block.kind === 'article' && block.itemId === 'b1' && block.h === 240,
      'and it carries the height its block reported', block)
    ok(
      entriesOf(items, 'none', { row: 10, group: 10 }, titleOf, folderOf, {
        inline: { itemId: 'not-in-this-list', height: 240 },
      }).length === items.length,
      'an article whose row is not in this list adds no entry',
    )
    const grouped = entriesOf(items, 'folder', { row: 10, group: 10 }, titleOf, folderOf, {
      inline: { itemId: 'b1', height: 240 },
    })
    const at = grouped.findIndex((entry) => entry.kind === 'article')
    ok(at > 0 && grouped[at - 1].kind === 'row' && grouped[at - 1].item.id === 'b1',
      'the same holds for a grouped list', grouped.map((entry) => entry.kind).join(','))

    // --- the order over sources: what the reader reads, then the names ---
    const orderFeeds = [
      { id: 'f-c', url: null, title: 'Cedar', folder: 'Daily' },
      { id: 'f-a', url: null, title: 'Alder', folder: 'Daily' },
      { id: 'f-b', url: null, title: 'Birch', folder: 'Weekly' },
      { id: 'f-d', url: null, title: 'Dogwood', folder: 'Weekly' },
    ]
    const byName = sourceOrder(orderFeeds, null, 'Uncategorized')
    ok(byName.rank.get('f-a') === 0 && byName.rank.get('f-b') === 1 && byName.rank.get('f-c') === 2,
      'with no attention the order is the names', Object.fromEntries(byName.rank))
    ok(byName.folders.get('Daily') === 0 && byName.folders.get('Weekly') === 1, 'and a folder takes its first source place', Object.fromEntries(byName.folders))
    ok(byName.next === 4, 'an unknown source would sort after every one of them', byName.next)

    const scores = new Map([['f-d', 5], ['f-c', 2]])
    const byReading = sourceOrder(orderFeeds, scores, 'Uncategorized')
    ok(byReading.rank.get('f-d') === 0 && byReading.rank.get('f-c') === 1 && byReading.rank.get('f-a') === 2 && byReading.rank.get('f-b') === 3,
      'the sources the reader reads come first, by score', Object.fromEntries(byReading.rank))
    ok(byReading.folders.get('Weekly') === 0 && byReading.folders.get('Daily') === 1,
      'so the folder holding the best source leads, not the one that sorts first', Object.fromEntries(byReading.folders))

    const rail = railGroups(orderFeeds, byReading, 'Uncategorized')
    ok(rail.map((group) => group.name).join(',') === 'Weekly,Daily', 'the rail lists the folders in that order', rail.map((group) => group.name))
    ok(rail[0].feeds.map((feed) => feed.id).join(',') === 'f-d,f-b', 'and each folder its sources in that order', rail[0].feeds.map((feed) => feed.id))

    const unrankedRail = railGroups(orderFeeds, byName, 'Uncategorized')
    ok(unrankedRail.map((group) => group.name).join(',') === 'Daily,Weekly', 'without attention the rail keeps the name order', unrankedRail.map((group) => group.name))

    // The same rule over the two sources the fixture's rows belong to: Beta is
    // the one read, so both groupings must start with it.
    const itemFeeds = [
      { id: 'feed-a', url: null, title: 'Alpha Notes', folder: 'Daily' },
      { id: 'feed-b', url: null, title: 'Beta Notes', folder: null },
    ]
    const read = sourceOrder(itemFeeds, new Map([['feed-b', 5]]), 'Uncategorized')
    const rankedSections = entriesOf(items, 'folder', { row: 10, group: 10 }, titleOf, folderOf, {
      rankOf: (key) => (read.folders.get(key) === undefined ? read.next : read.folders.get(key)),
    })
    ok(rankedSections[0].kind === 'group' && rankedSections[0].group.key === 'Uncategorized',
      'the grouped list follows the same order as the rail', rankedSections.map((entry) => entry.kind === 'group' ? entry.group.key : '-'))
    const byFeed = entriesOf(items, 'feed', { row: 10, group: 10 }, titleOf, folderOf, {
      rankOf: (key) => (read.rank.get(key) === undefined ? read.next : read.rank.get(key)),
    })
    ok(byFeed[0].kind === 'group' && byFeed[0].group.key === 'feed-b',
      'and so do source sections, by the score their source earned', byFeed.map((entry) => entry.kind === 'group' ? entry.group.key : '-'))
    const alphabetically = entriesOf(items, 'feed', { row: 10, group: 10 }, titleOf, folderOf)
    ok(alphabetically[0].group.key === 'feed-a',
      'a list with no order to apply still reads by name', alphabetically.map((entry) => entry.kind === 'group' ? entry.group.key : '-'))

    // The folder picker writes into feeds.json, so its rows are the stored
    // names — never the label the list groups a folderless source under, which
    // would put the UI's language into the user's data.
    const names = folderNames([
      { id: 'x', folder: 'Papers' },
      { id: 'y', folder: 'Daily' },
      { id: 'z', folder: 'Papers' },
      { id: 'w', folder: null },
    ])
    ok(names.join(',') === 'Daily,Papers', 'the picker offers each stored folder once, sorted', names)
    ok(!names.includes('Uncategorized'), 'and no name that only the list uses', names)
    ok(folderNames([]).length === 0, 'an empty library has no folder to offer', folderNames([]))

    // The list waits for the answer to the query it is showing: an answer filed
    // with an older query is not this one's, so "nothing matched" would be a
    // claim the Host has not made yet.
    ok(searchPending({ query: 'tides', searchIds: null }) === true, 'a query with no answer is pending')
    ok(searchPending({ query: 'tides', searchIds: { query: 'waves' } }) === true,
      'an answer filed with another query is not this one\'s')
    ok(searchPending({ query: ' tides ', searchIds: { query: 'tides' } }) === false,
      'the box is trimmed before it is compared')
    ok(searchPending({ query: '', searchIds: null }) === false, 'an empty box asks nothing')

    // The capsule for the whole library must not read as "these rows": under
    // Starred the library's unread rows are not all in the view.
    const words = (key) => key
    const scopeOfStarred = scopeOf({ filter: 'starred', query: '', feedId: null }, 3, { results: 0, all: 5 }, words)
    ok(scopeOfStarred !== null && scopeOfStarred.label === 'action.markAllLibrary' && scopeOfStarred.n === 5,
      'under Starred the capsule names the library', scopeOfStarred)
    const scopeOfUnread = scopeOf({ filter: 'unread', query: '', feedId: null }, 3, { results: 0, all: 5 }, words)
    ok(scopeOfUnread !== null && scopeOfUnread.label === 'action.markAll',
      'under a filter the library rows are all in, it is the view', scopeOfUnread)
    ok(scopeOf({ filter: 'unread', query: '', feedId: null }, 3, { results: 0, all: 0 }, words) === null,
      'nothing to mark means no capsule')
    ok(scopeOf({ filter: 'unread', query: 'x', feedId: null }, 3, { results: 0, all: 5 }, words) === null,
      'a search with no unread hit has no scope either')
    ok(scopeOf({ filter: 'unread', query: '', feedId: 'feed-a' }, 3, { results: 0, all: 5 }, words) === null,
      'and a selected source is marked from its own row')
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

finish()
