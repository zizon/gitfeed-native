// A surface left open is not the reader still using the reader. The stream's
// probe used to refresh the activity clock every few seconds, so the idle gate
// never closed and a forgotten tab kept fetching all night.
import { finish, lib, makeClock, ok } from './harness.mjs'
import { makeDataRoot, removeRoot } from './fixtures.mjs'

const { createGitfeed } = await import(lib('host', 'service.js'))

const yesterday = new Date(Date.now() - 86400000).toUTCString()
const FEED = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>Idle Notes</title>
  <link>https://example.com/</link>
  <item><title>One</title><link>https://example.com/one</link><guid>one</guid><pubDate>${yesterday}</pubDate><description>body</description></item>
</channel></rss>`

let fetched = 0
const realFetch = globalThis.fetch
globalThis.fetch = async function () {
  fetched += 1
  return new Response(FEED, { status: 200, headers: { 'content-type': 'application/xml' } })
}

const root = makeDataRoot({ feeds: [{ id: 'idle', url: 'https://example.com/feed.xml', title: 'Idle', folder: null }] })
const clock = makeClock(Date.now())
const service = createGitfeed({
  root: root, timers: clock.timers, refreshMinutes: 1, maxIntervalMinutes: 4,
  idleMinutes: 1, syncMinutes: 0, allowGit: false, now: clock.now,
})

// A surface attaches: that connection is the reader arriving.
const stop = new AbortController()
const stream = service.frames(0, stop.signal)
const first = await stream.next()
ok(first.value.t === 'welcome', 'the surface receives its state', first.value.t)

// The first pass runs while the reader is still inside the idle window.
await clock.advance(0)
ok(fetched === 1, 'the first scheduled pass fetches', fetched)

// Half an hour with the page open and nobody touching it.
await clock.advance(30 * 60000)
ok(fetched === 2, 'the forgotten page does not keep fetching', fetched)

// A real act puts the reader back, and the job wakes at its stored deadline.
await service.mark(['x'], true)
await clock.advance(0)
ok(fetched === 3, 'a mark wakes the sleeping job', fetched)

stop.abort()
await stream.return?.(undefined)
service.dispose()
globalThis.fetch = realFetch
removeRoot(root)
finish()
