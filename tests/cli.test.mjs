// The shipped CLI is the package's other entry point: its commands, its exit
// codes, and the fact that --dry-run writes nothing are part of what a release
// promises. It is driven through the built `lib/cli.js`, like the bin does.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { finish, lib, ok } from './harness.mjs'

const { main } = await import(lib('cli.js'))

/** Run the CLI with its output captured. */
async function run(argv) {
  const out = []
  const err = []
  const log = console.log
  const error = console.error
  console.log = function (line) { out.push(String(line)) }
  console.error = function (line) { err.push(String(line)) }
  try {
    const code = await main(argv)
    return { code: code, out: out, err: err }
  } finally {
    console.log = log
    console.error = error
  }
}

delete process.env.GITFEED_REPO

// --- usage ---
const help = await run(['--help'])
ok(help.code === 0 && help.out.join('\n').includes('usage: gitfeed'), '--help explains the commands', help.out[0])
const none = await run([])
ok(none.code === 2 && none.err.join('\n').includes('usage: gitfeed'), 'no command is a usage error', none.code)
const unknown = await run(['nonsense'])
ok(unknown.code === 2 && unknown.err.join('\n').includes('unknown command'), 'an unknown command is refused', unknown.err[0])
const badFlag = await run(['fetch', '--nonsense'])
ok(badFlag.code === 2 && badFlag.err.join('\n').includes('unknown option'), 'an unknown option is refused', badFlag.err[0])

// --- init ---
const scratch = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-cli-'))
const root = path.join(scratch, 'reader')
const init = await run(['init', root])
ok(init.code === 0 && init.out.join('\n').includes('created'), 'init creates a data root', init.out)
ok(readdirSync(root).includes('feeds.json'), 'with a feeds.json')
const again = await run(['init', root])
ok(again.code === 1 && again.err.join('\n').includes('already has feeds.json'), 'a second init refuses to overwrite', again.err)

// --- fetch, against a stubbed feed ---
const FEED = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>CLI Notes</title><link>https://example.com/</link>
  <item><title>One</title><link>https://example.com/one</link><guid>one</guid>
  <pubDate>${new Date(Date.now() - 86400000).toUTCString()}</pubDate><description>body</description></item>
</channel></rss>`
const realFetch = globalThis.fetch
globalThis.fetch = async function () {
  return new Response(FEED, { status: 200, headers: { 'content-type': 'application/xml' } })
}
writeFileSync(path.join(root, 'feeds.json'), JSON.stringify({
  feeds: [{ id: 'cli', url: 'https://example.com/feed.xml', title: 'CLI Notes', folder: null }],
}, null, 2) + '\n')

const itemsDir = path.join(root, 'data', 'items')
const shardsOf = function () { try { return readdirSync(itemsDir) } catch { return [] } }
const dry = await run(['fetch', '--root', root, '--dry-run'])
ok(dry.code === 0, 'fetch --dry-run succeeds', dry.out)
ok(shardsOf().length === 0, 'and writes no item shard', shardsOf())

const once = await run(['fetch', '--root', root])
ok(once.code === 0, 'fetch archives the feed', once.out)
const shards = shardsOf()
ok(shards.length === 1, 'and writes one shard', shards)
const row = JSON.parse(readFileSync(path.join(root, 'data', 'items', shards[0]), 'utf8').trim())
ok(row.feed === 'cli', 'the row is keyed by the subscription id', row)

// --- import-opml, merge and replace ---
const opml = path.join(scratch, 'feeds.opml')
writeFileSync(opml, [
  '<?xml version="1.0"?>',
  '<opml version="2.0"><body>',
  '<outline text="News">',
  '<outline text="Second" type="rss" xmlUrl="https://example.com/second.xml"/>',
  '</outline></body></opml>',
].join('\n'))
const merge = await run(['import-opml', opml, '--root', root])
ok(merge.code === 0 && merge.out.join('\n').includes('imported'), 'import-opml reads the file', merge.out)
const stored = JSON.parse(readFileSync(path.join(root, 'feeds.json'), 'utf8')).feeds
ok(stored.some(function (feed) { return feed.url === 'https://example.com/second.xml' }), 'the feed is merged', stored)

globalThis.fetch = realFetch
rmSync(scratch, { recursive: true, force: true })
finish()
