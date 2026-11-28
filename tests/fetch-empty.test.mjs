// A well-formed feed with no entries is a quiet source — a new blog, or one
// whose entries are all past retention — not a broken one. The row must not go
// red, and the next run must still poll it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { finish, lib, ok } from './harness.mjs'
import { makeDataRoot, removeRoot } from './fixtures.mjs'

const { runFetch } = await import(lib('host', 'fetch.js'))

const EMPTY = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>New Blog</title>
  <link>https://example.com/</link>
</channel></rss>`

let served = 0
globalThis.fetch = async function () {
  served += 1
  return new Response(EMPTY, { status: 200, headers: { 'content-type': 'application/xml' } })
}

const root = makeDataRoot({ feeds: [{ id: 'new', url: 'https://example.com/feed.xml', title: 'New Blog', folder: null }] })
try {
  const first = await runFetch({ root: root, dataDir: '.local' })
  ok(first.code === 0, 'an empty feed is not a failed run', first.code)
  ok(first.failed === 0 && first.fresh === 0, 'nothing was added and nothing failed', first)
  const meta = JSON.parse(readFileSync(path.join(root, '.local', 'meta.json'), 'utf8'))
  ok(!meta.new || !meta.new.lastError, 'the row keeps no error', meta.new)

  const again = await runFetch({ root: root, dataDir: '.local' })
  ok(again.failed === 0, 'the quiet feed is polled again', again.failed)
  ok(served === 2, 'and was actually requested twice', served)
} finally {
  removeRoot(root)
  finish()
}
