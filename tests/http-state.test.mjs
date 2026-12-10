// The /state protocol through the real plugin entry: a payload without rows is
// only valid when it names the item model the caller already holds.
import http from 'node:http'
import os from 'node:os'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { makeDataRoot, removeRoot, sampleLibrary } from './fixtures.mjs'
import { finish, lib, nodeTimers, ok } from './harness.mjs'

const { feeds, items } = sampleLibrary(16)
const root = makeDataRoot({ feeds, items })
const timers = nodeTimers()

const routes = []
const disposers = []
// The feed fixture and the API share one origin, so a feed URL and an API
// request are the same host; the port is ephemeral, so two runs cannot collide.
let origin = ''
let apiHandler = null
let feedsByPath = null
const server = http.createServer((req, res) => {
  const body = feedsByPath === null ? undefined : feedsByPath[req.url]
  if (body !== undefined) {
    res.writeHead(200, { 'content-type': 'application/rss+xml' })
    res.end(body)
    return
  }
  if (apiHandler === null) {
    res.writeHead(503)
    res.end()
    return
  }
  apiHandler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
origin = `http://127.0.0.1:${server.address().port}`

const ctx = {
  logger: { info() {}, warn() {}, error(...a) { console.error('log', ...a) } },
  effect(fn) {
    const value = fn()
    if (typeof value === 'function') disposers.push(value)
    return value
  },
  inject() {},
  timeout: timers.timeout,
  webServer: { getOrigin: () => origin, register(route) { routes.push(route); return () => {} } },
}

const plugin = await import('../lib/index.js')
await plugin.apply(ctx, { repo: root, allowGit: false, refreshMinutes: 0, syncMinutes: 0 })

const route = routes[0]
apiHandler = route.handler
ok(route && route.path === '/gitfeed/api' && route.kind === 'prefix', 'the plugin mounts its API prefix', route && route.path)

// A feed to subscribe to, served by the same server the plugin answers on, so
// discovery and the initial fetch are real HTTP round trips.
function feed(title) {
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <title>${title}</title>
  <link>${origin}/</link>
  <item>
    <title>${title} item</title>
    <link>${origin}/${title}</link>
    <guid>${title}-1</guid>
    <pubDate>${new Date().toUTCString()}</pubDate>
    <description>body</description>
  </item>
</channel></rss>`
}
feedsByPath = { '/feed-a.xml': feed('alpha'), '/feed-b.xml': feed('beta') }

async function post(url, body) {
  const res = await fetch(`${origin}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let parsed = null
  try { parsed = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, body: parsed }
}

async function get(url) {
  const res = await fetch(`${origin}${url}`, { headers: { 'content-type': 'application/json' } })
  const text = await res.text()
  let body = null
  try { body = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, body, bytes: Buffer.byteLength(text) }
}

const full = await get('/gitfeed/api/state')
ok(full.status === 200 && Array.isArray(full.body.items), 'GET /state returns the reader plus rows')
ok(typeof full.body.itemsVersion === 'string', 'the payload names the item model')

const known = await get(`/gitfeed/api/state?version=${full.body.version}`)
ok(known.body.unchanged === true && !known.body.items, 'a known state version returns a short payload')

await fetch(`${origin}/gitfeed/api/mark`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ids: [full.body.items[0].id], read: true }),
})
const marked = await get(`/gitfeed/api/state?version=${full.body.version}&itemsVersion=${full.body.itemsVersion}`)
ok(marked.status === 200, 'GET /state with an itemsVersion answers')
ok(marked.body.itemsUnchanged === true, 'an unchanged item model is flagged')
ok(!marked.body.items, 'an unchanged item model sends no rows')
ok(Array.isArray(marked.body.read) && marked.body.read.length > 0, 'the read set still arrives')
console.log(`     ${(full.bytes / 1e3).toFixed(1)} KB with rows, ${(marked.bytes / 1e3).toFixed(1)} KB without`)
ok(marked.bytes < full.bytes, 'the rowless payload is smaller')

// An unmark is a line of its own, not a deletion, so the state can say "unread"
// again and a merge has both acts to choose from.
await fetch(`${origin}/gitfeed/api/mark`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ids: [full.body.items[0].id], read: false }),
})
const unmarked = await get('/gitfeed/api/state')
ok(
  Array.isArray(unmarked.body.read) && !unmarked.body.read.includes(full.body.items[0].id),
  'an unmark takes the id out of the read set', unmarked.body.read,
)
const logLines = readFileSync(path.join(root, 'data', 'marks.ndjson'), 'utf8').split('\n').filter(Boolean)
ok(logLines.length >= 2, 'and the log kept both acts instead of deleting the mark', logLines.length)
ok(
  logLines.some(function (line) { return JSON.parse(line).read === false }),
  'with the unmark as an event of its own', logLines,
)

// Attention: an act, not a mark. It is recorded against the source the order
// is built from and it does not move the state version, so a surface that has
// loaded keeps the order it drew.
const shown = full.body.items[0]
const act = await post('/gitfeed/api/attention', { kind: 'open', item: shown.id, feed: shown.feed })
ok(act.status === 200 && act.body.recorded === true, 'an open is recorded', act.body)
const again = await post('/gitfeed/api/attention', { kind: 'open', item: shown.id, feed: shown.feed })
ok(again.status === 200 && again.body.recorded === false, 'the same row is one act, answered ok', again.body)
const notAnAct = await post('/gitfeed/api/attention', { kind: 'shrug', item: shown.id, feed: shown.feed })
ok(notAnAct.status === 400, 'an act that is not one is the caller\'s error', notAnAct.status)
const scored = await get('/gitfeed/api/state')
ok(scored.body.interest[shown.feed] === 1, 'the state carries the point the open earned', scored.body.interest)
// The log is part of the version the surfaces compare: a reload in the same
// process takes its order from the held copy, and that copy only refreshes when
// the version moves. A star is a different act, so it is recorded.
const beforeAct = (await get('/gitfeed/api/state')).body.version
const starredAct = await post('/gitfeed/api/attention', { kind: 'star', item: shown.id, feed: shown.feed })
const afterAct = (await get('/gitfeed/api/state')).body.version
ok(starredAct.body.recorded === true, 'a star is a second act', starredAct.body)
ok(afterAct !== beforeAct, 'and it moves the state version, so the next load draws the order it earned', [beforeAct, afterAct])
ok(Object.keys(scored.body.interest).length === 1, 'and only for the source that earned it', scored.body.interest)
ok(readFileSync(path.join(root, '.gitattributes'), 'utf8').includes('data/interest.ndjson merge=union'),
  'the data root is told to merge the log, not conflict on it')

const stale = await get('/gitfeed/api/state?version=nope&itemsVersion=some-older-model')
ok(Array.isArray(stale.body.items), 'a stale item model always gets rows back')

// Two subscribes at once: the subscription list is a read-modify-write, so
// without a queue both reads see the same list and the second write drops the
// first subscription.
const [subA, subB] = await Promise.all([
  post('/gitfeed/api/feeds', { url: `${origin}/feed-a.xml`, folder: 'News' }),
  post('/gitfeed/api/feeds', { url: `${origin}/feed-b.xml`, folder: 'News' }),
])
const subscribed = JSON.parse(readFileSync(path.join(root, 'feeds.json'), 'utf8')).feeds
const added = subscribed.filter((entry) => /feed-[ab]\.xml$/.test(entry.url))
ok(subA.status === 200 && subB.status === 200, 'two subscribes at once both answer ok', [subA.status, subB.status, subA.body, subB.body])
ok(added.length === 2, 'two subscribes at once both land in the list', added.map((entry) => entry.id))

// Importing an OPML export from the reader: the document travels as text, and
// merge/replace are the two answers the Host applies to the subscription list.
function opml(urls) {
  const outlines = urls.map((url, i) => `    <outline type="rss" text="Imported ${i + 1}" xmlUrl="${url}" />`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n<body>\n  <outline text="Imported">\n${outlines}\n  </outline>\n</body>\n</opml>\n`
}
const beforeImport = JSON.parse(readFileSync(path.join(root, 'feeds.json'), 'utf8')).feeds
const feedA = beforeImport.find((entry) => /feed-a\.xml$/.test(entry.url))
const feedB = beforeImport.find((entry) => /feed-b\.xml$/.test(entry.url))
const mergeImport = await post('/gitfeed/api/import-opml', { opml: opml([feedA.url, `${origin}/feed-c.xml`]) })
ok(mergeImport.status === 200 && mergeImport.body.summary.added === 1 && mergeImport.body.summary.updated === 1,
  'an import merges: one new source, one re-described', mergeImport.body)
ok(mergeImport.body.summary.kept === beforeImport.length - 1, 'and keeps the subscriptions the document does not mention', mergeImport.body.summary)
const mergedList = JSON.parse(readFileSync(path.join(root, 'feeds.json'), 'utf8')).feeds
ok(mergedList.some((entry) => /feed-c\.xml$/.test(entry.url)), 'the new subscription is in the list', mergedList.map((entry) => entry.url))
ok(mergedList.find((entry) => entry.url === feedA.url).folder === 'Imported', 'the re-described one takes the file folder')
const afterImport = await get('/gitfeed/api/state')
ok(afterImport.body.feeds.length === mergedList.length, 'the reader state carries the imported list', afterImport.body.feeds.length)

const replaceImport = await post('/gitfeed/api/import-opml', { opml: opml([feedA.url]), replace: true })
ok(replaceImport.status === 200 && replaceImport.body.summary.total === 1 && replaceImport.body.summary.kept === 0,
  'a replace makes the document the whole list', replaceImport.body)
const replacedState = await get('/gitfeed/api/state')
ok(!replacedState.body.feeds.some((entry) => entry.id === feedB.id), 'the source the document does not mention is gone', replacedState.body.feeds)
ok(!replacedState.body.items.some((item) => item.feed === feedB.id),
  'and its rows leave the digest, because the list shows what the reader follows', replacedState.body.items.length)
// The rows are the reader's past, and an unsubscribe — a replace included —
// is a statement about future updates rather than a deletion.
const committed = readFileSync(path.join(root, 'data', 'items', '2026-01.ndjson'), 'utf8')
ok(committed.includes('"feed":"feed-b"'), 'the rows themselves are still in the store', committed.slice(0, 80))


const emptyImport = await post('/gitfeed/api/import-opml', { opml: '<opml version="2.0"><body></body></opml>' })
ok(emptyImport.status === 400 && /no feed outlines/.test(emptyImport.body.error), 'a document with no feeds is the caller\'s error', [emptyImport.status, emptyImport.body])

// Export is the same document in the other direction, served as a download.
const exported = await fetch(`${origin}/gitfeed/api/export-opml`)
const exportedText = await exported.text()
ok(exported.status === 200 && exportedText.startsWith('<?xml'), 'GET /export-opml answers with the document', exported.status)
ok(/^text\/x-opml/.test(exported.headers.get('content-type') || ''), 'as an OPML file, not JSON', exported.headers.get('content-type'))
ok(/attachment; filename="gitfeed-subscriptions\.opml"/.test(exported.headers.get('content-disposition') || ''),
  'and the browser is told to save it', exported.headers.get('content-disposition'))
ok(exportedText.includes(feedA.url), 'the subscriptions in the list are in the document', exportedText.slice(0, 120))
ok(!exportedText.includes(feedB.url), 'and the ones a replace removed are not', feedB.url)

// Subscribing to a source again brings the rows it left behind straight back:
// the digest is a view over the stores, not a copy that was thrown away.
const listNow = JSON.parse(readFileSync(path.join(root, 'feeds.json'), 'utf8'))
listNow.feeds.push(feedB)
writeFileSync(path.join(root, 'feeds.json'), `${JSON.stringify(listNow, null, 2)}\n`)
const restored = await get('/gitfeed/api/state')
ok(restored.body.items.some((item) => item.feed === feedB.id), 'subscribing to a removed source again brings its rows back')

// A request the caller got wrong is 400, not 500. The status used to be chosen
// by matching the message against a regular expression, so a reworded sentence
// changed the code and any new message answered 500.
const noUrl = await post('/gitfeed/api/feeds', {})
ok(noUrl.status === 400 && /URL is required/.test(noUrl.body.error), 'an add with no URL is the caller\'s error', [noUrl.status, noUrl.body])
const duplicate = await post('/gitfeed/api/feeds', { url: `${origin}/feed-a.xml` })
ok(duplicate.status === 400 && /already subscribed/.test(duplicate.body.error), 'so is a subscription that already exists', [duplicate.status, duplicate.body])
const broken = await fetch(`${origin}/gitfeed/api/mark`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '{not json',
})
ok(broken.status === 400, 'and a body that is not JSON', broken.status)

// A field of the wrong type is the caller's error as well: it used to reach
// String.trim or the store and answer 500.
const wrongIds = await post('/gitfeed/api/mark', { ids: 5 })
ok(wrongIds.status === 400 && /ids must be an array/.test(wrongIds.body.error),
  'an ids field that is not a list of strings is a 400', [wrongIds.status, wrongIds.body])
const wrongOpml = await post('/gitfeed/api/import-opml', { opml: 5 })
ok(wrongOpml.status === 400 && /opml must be a string/.test(wrongOpml.body.error),
  'and an opml that is not text', [wrongOpml.status, wrongOpml.body])
const notObject = await fetch(`${origin}/gitfeed/api/mark`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '[]',
})
ok(notObject.status === 400, 'and a body that is not an object', notObject.status)

// The data root: GITFEED_REPO answers before the row's `repo`, which is what
// lets one machine read another checkout without editing the profile.
const { resolveRoot } = await import(lib('host', 'settings.js'))
process.env.GITFEED_REPO = '/tmp/gitfeed-env-root'
ok(resolveRoot('/tmp/gitfeed-row-root') === '/tmp/gitfeed-env-root', 'GITFEED_REPO answers before the row')
delete process.env.GITFEED_REPO
ok(resolveRoot('/tmp/gitfeed-row-root') === '/tmp/gitfeed-row-root', 'without it the row answers')
ok(resolveRoot('') === path.join(os.homedir(), 'gitfeed'), 'with neither, the default is ~/gitfeed', resolveRoot(''))

server.close()
for (const fn of disposers) {
  try { fn() } catch { /* already disposed */ }
}
removeRoot(root)
finish()
