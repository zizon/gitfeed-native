// What the fetcher archives for one item's body: whole by default, capped when
// configured, and repaired in place once a feed re-serves a longer copy than
// the archive holds (the migration path after raising or lifting the cap).

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { lib, ok, finish } from './harness.mjs'
import { appendItem, makeDataRoot, removeRoot } from './fixtures.mjs'

const { runFetch } = await import(lib('host', 'fetch.js'))

const BODY = '<p>' + 'complete sentence. '.repeat(1200) + '</p>'

function rss(summary) {
  const date = new Date().toUTCString()
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>Alpha Notes</title>
  <link>https://example.com/</link>
  <item>
    <title>One post</title>
    <link>https://example.com/one</link>
    <guid>post-1</guid>
    <pubDate>${date}</pubDate>
    <description>${summary.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</description>
  </item>
</channel></rss>`
}

/** Answer every request with one fixed feed body. */
function stubFetch(body) {
  const calls = []
  globalThis.fetch = async function (url) {
    calls.push(String(url))
    return new Response(body, { status: 200, headers: { 'content-type': 'application/xml' } })
  }
  return calls
}

function shardFile(root) {
  const rows = []
  const dir = path.join(root, 'data', 'items')
  const name = `${new Date().toISOString().slice(0, 7)}.ndjson`
  return { file: path.join(dir, name), rows }
}

function readRows(file) {
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function root(extra = {}) {
  return makeDataRoot({
    feeds: [{ id: 'feed-a', url: 'https://example.com/a.xml', title: 'Alpha Notes' }],
    ...extra,
  })
}

// 1. No cap by default: the whole body lands in the archive.
{
  const dir = root()
  stubFetch(rss(BODY))
  const result = await runFetch({ root: dir })
  const rows = readRows(shardFile(dir).file)
  const item = rows.find((row) => row.id !== undefined)
  ok(result.fresh === 1, 'a new item is archived', result.summary)
  ok(item && item.summary.length > 20000, 'the body is stored whole by default', item && item.summary.length)
  removeRoot(dir)
}

// 2. A configured cap still applies.
{
  const dir = root()
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ fetch: { maxSummaryChars: 500 } }) + '\n')
  stubFetch(rss(BODY))
  await runFetch({ root: dir })
  const item = readRows(shardFile(dir).file).find((row) => row.id !== undefined)
  ok(item && item.summary.length === 500, 'fetch.maxSummaryChars still caps the body', item && item.summary.length)
  removeRoot(dir)
}

// 3. A feed re-serving a longer body repairs the archived copy in place.
{
  const dir = root()
  const file = shardFile(dir).file
  // The id the fetcher derives for guid `post-1`, with a body cut short the way
  // an older 2500-character cap left it.
  const { createHash } = await import('node:crypto')
  const id = createHash('sha1').update('feed-a|post-1').digest('hex').slice(0, 16)
  appendItem(path.join(dir, 'data', 'items'), {
    id: id,
    feed: 'feed-a',
    title: 'One post',
    link: 'https://example.com/one',
    date: new Date().toISOString(),
    summary: '<p>cut short</p>',
  })
  stubFetch(rss(BODY))
  const first = await runFetch({ root: dir })
  const repaired = readRows(file).find((row) => row.id === id)
  ok(first.fresh === 0, 'the known item is not added twice', first.summary)
  ok(first.repaired === 1, 'the fetch reports the repaired item', first.repaired)
  ok(repaired && repaired.summary.length > 20000, 'the archived body is replaced by the longer one', repaired && repaired.summary.length)

  const second = await runFetch({ root: dir })
  ok(second.repaired === 0, 'a second pass has nothing left to repair', second.repaired)
  ok(readRows(file).length === 1, 'repairing rewrites rather than appends', readRows(file).length)
  removeRoot(dir)
}

// 3b. A row the committed archive holds is repaired by the next sync. The
// service fetches into `.local` and never writes the archive, so the body waits
// in the machine-local queue instead of a cache copy shadowing the archive.
{
  const dir = root()
  const { createHash } = await import('node:crypto')
  const id = createHash('sha1').update('feed-a|post-1').digest('hex').slice(0, 16)
  const month = new Date().toISOString().slice(0, 7)
  const committed = path.join(dir, 'data', 'items', `${month}.ndjson`)
  appendItem(path.join(dir, 'data', 'items'), {
    id: id,
    feed: 'feed-a',
    title: 'One post',
    link: 'https://example.com/one',
    date: new Date().toISOString(),
    summary: '<p>cut short</p>',
  })
  stubFetch(rss(BODY))
  const run = await runFetch({ root: dir, dataDir: '.local' })
  ok(run.fresh === 0, 'the known item is not added again', run.summary)
  ok(run.repaired === 1, 'the fetch reports the repair it could not patch in place', run.repaired)
  const queued = readRows(path.join(dir, '.local', 'repairs.ndjson'))
  ok(queued.length === 1 && queued[0].id === id, 'the body waits in the machine-local queue', queued)
  ok(queued[0].summary.length > 20000, 'with the longer body', queued[0].summary.length)
  ok(!existsSync(path.join(dir, '.local', 'items', `${month}.ndjson`)),
    'and the cache store is not given a shadow copy of it')
  ok(readFileSync(committed, 'utf8').includes('cut short'), 'the committed archive is left for the sync')
  const again = await runFetch({ root: dir, dataDir: '.local' })
  ok(again.repaired === 0, 'a second pass has nothing left to queue', again.repaired)
  ok(readRows(path.join(dir, '.local', 'repairs.ndjson')).length === 1, 'and the queue did not grow')
  removeRoot(dir)
}

// 4. A repair lands in the shard the row actually lives in.
// The feed dates the item in the current month, but the archived copy was
// written months ago; the repair has to follow the row, not the feed's date.
{
  const dir = root()
  const items = path.join(dir, 'data', 'items')
  const { createHash } = await import('node:crypto')
  const id = createHash('sha1').update('feed-a|post-1').digest('hex').slice(0, 16)
  const then = new Date()
  then.setUTCMonth(then.getUTCMonth() - 3)
  appendItem(items, {
    id: id,
    feed: 'feed-a',
    title: 'One post',
    link: 'https://example.com/one',
    date: then.toISOString(),
    summary: '<p>cut short</p>',
  })
  stubFetch(rss(BODY))
  const first = await runFetch({ root: dir })
  const archived = path.join(items, `${then.toISOString().slice(0, 7)}.ndjson`)
  const repaired = readRows(archived).find((row) => row.id === id)
  ok(first.fresh === 0, 'the re-dated item is not added twice', first.summary)
  ok(first.repaired === 1, 'a repair is found in the shard the row lives in', first.repaired)
  ok(repaired && repaired.summary.length > 20000, 'and that archived body grows there', repaired && repaired.summary.length)
  const nowShard = path.join(items, `${new Date().toISOString().slice(0, 7)}.ndjson`)
  ok(
    !existsSync(nowShard) || readRows(nowShard).every((row) => row.id !== id),
    'while the month the feed now names gains no copy of it',
  )
  const second = await runFetch({ root: dir })
  ok(second.repaired === 0, 'a second pass has nothing left to repair', second.repaired)
  removeRoot(dir)
}

// 5. A row the committed archive already holds is not new again.
// The refresh writes the cache, but the reader merges `data/` first: a dedupe
// that only knew the cache treated the whole committed archive as missing and
// re-appended it to `.local/items` on every run.
{
  const dir = root()
  stubFetch(rss('<p>plain body</p>'))
  const first = await runFetch({ root: dir, dataDir: '.local' })
  ok(first.fresh === 1, 'a first refresh lands its row in the cache', first.summary)
  const month = new Date().toISOString().slice(0, 7)
  const cached = path.join(dir, '.local', 'items', `${month}.ndjson`)
  const row = readRows(cached)[0]
  // Promote that row into the committed archive, the way a CLI run would.
  mkdirSync(path.join(dir, 'data', 'items'), { recursive: true })
  writeFileSync(path.join(dir, 'data', 'items', `${month}.ndjson`), `${JSON.stringify(row)}\n`)
  rmSync(cached)

  const second = await runFetch({ root: dir, dataDir: '.local' })
  ok(second.fresh === 0, 'a row the committed archive holds is not new again', second.summary)
  ok(!existsSync(cached), 'the cache keeps no second copy of it')
  removeRoot(dir)
}

// 5. A feed that answers 304 has recovered, so the old failure goes with it.
{
  const dir = root()
  const metaFile = path.join(dir, 'data', 'meta.json')
  writeFileSync(metaFile, `${JSON.stringify({
    'feed-a': {
      url: 'https://example.com/a.xml',
      etag: 'v1',
      lastError: 'HTTP 500',
      checkedAt: '2026-01-01T00:00:00.000Z',
    },
  }, null, 2)}\n`)
  globalThis.fetch = async function () { return new Response(null, { status: 304 }) }
  const result = await runFetch({ root: dir })
  const after304 = JSON.parse(readFileSync(metaFile, 'utf8'))['feed-a']
  ok(result.unchanged === 1, 'a 304 counts as unchanged', result.summary)
  ok(after304.lastError === null, 'a 304 clears the failure it recovers from', after304)
  ok(after304.etag === 'v1', 'the validators survive the 304', after304)
  removeRoot(dir)
}

// 6. A disabled feed is still subscribed: it is fetched by nobody and its
// archive must not be mistaken for orphans of a deleted subscription.
{
  const dir = makeDataRoot({
    feeds: [
      { id: 'feed-a', url: 'https://example.com/a.xml', title: 'Alpha Notes' },
      { id: 'feed-b', url: 'https://example.com/b.xml', title: 'Beta Notes', disabled: true },
    ],
  })
  const keptDate = new Date().toISOString()
  appendItem(path.join(dir, 'data', 'items'), {
    id: 'kept-b',
    feed: 'feed-b',
    title: 'Kept',
    link: 'https://example.com/b/kept',
    date: keptDate,
    author: '',
    summary: '<p>body</p>',
  })
  const calls = stubFetch(rss('<p>plain body</p>'))
  const result = await runFetch({ root: dir })
  const kept = readRows(path.join(dir, 'data', 'items', `${keptDate.slice(0, 7)}.ndjson`)).map((row) => row.id)
  ok(result.feeds === 1, 'a disabled feed is not fetched', result.feeds)
  ok(calls.length === 1, 'only the runnable feed is asked for', calls)
  ok(kept.includes('kept-b'), 'a disabled feed keeps the rows it already has', kept)
  removeRoot(dir)
}

// 7. A title that carries escaped markup keeps it. Decoding before stripping
// turned `&lt;div&gt;` into a tag and then deleted it with its text.
{
  const dir = root()
  stubFetch(rss('<p>body</p>').replace('<title>One post</title>', '<title>Using &lt;div&gt; as a box</title>'))
  await runFetch({ root: dir })
  const row = readRows(shardFile(dir).file).find((candidate) => candidate.id !== undefined)
  ok(row && row.title === 'Using <div> as a box', 'a title keeps escaped markup as text', row && row.title)
  removeRoot(dir)
}

// 8. A body that mixes CDATA with escaped text: the CDATA is literal markup and
// the text around it is still decoded.
{
  const dir = root()
  const mixed = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>Mixed</title>
  <item>
    <title>Mixed body</title>
    <guid>mixed-1</guid>
    <pubDate>${new Date().toUTCString()}</pubDate>
    <description><![CDATA[<p>literal &amp; kept</p>]]> between &amp; after</description>
  </item>
</channel></rss>`
  stubFetch(mixed)
  await runFetch({ root: dir })
  const row = readRows(shardFile(dir).file).find((candidate) => candidate.id !== undefined)
  ok(row && row.summary.includes('<p>literal &amp; kept</p>'), 'CDATA keeps its markup untouched', row && row.summary)
  ok(row && row.summary.includes('between & after'), 'and the escaped text around it is decoded', row && row.summary)
  removeRoot(dir)
}

finish()
