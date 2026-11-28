// Two bounds on what a feed can make the Host do: a body is read only up to a
// cap, and the item scan moves forward instead of rescanning to the end of the
// document for every unclosed tag.
import { finish, lib, ok } from './harness.mjs'

const { parseFeed } = await import(lib('host', 'xml.js'))
const { readDocument } = await import(lib('host', 'document.js'))

// --- a well-formed feed still parses ---
const good = parseFeed('<rss><channel><title>T</title><item><title>One</title><link>https://e/1</link></item></channel></rss>')
ok(good.items.length === 1 && good.items[0].title === 'One', 'a normal item block is read', good.items)

// --- many unclosed tags are a bounded scan, not a quadratic one ---
const openers = '<item><title>x</title>'.repeat(20000)
const bomb = `<rss><channel><title>T</title>${openers}</channel></rss>`
const started = performance.now()
const parsed = parseFeed(bomb)
const spent = performance.now() - started
ok(parsed.items.length === 0, 'unclosed tags produce no items', parsed.items.length)
ok(spent < 2000, 'the scan stays linear on unclosed tags', Math.round(spent))

// --- a body over the cap is refused ---
globalThis.fetch = async function () {
  return new Response('x'.repeat(13 * 1024 * 1024))
}
let tooBig = null
try {
  await readDocument('https://example.com/huge', { headers: {}, signal: new AbortController().signal })
} catch (err) {
  tooBig = err
}
ok(tooBig && /larger than 12 MB/.test(tooBig.message), 'a body over the cap is refused', tooBig && tooBig.message)

// --- a declared giant is refused before it is read ---
globalThis.fetch = async function () {
  return new Response('small', { headers: { 'content-length': String(13 * 1024 * 1024) } })
}
let declared = null
try {
  await readDocument('https://example.com/huge', { headers: {}, signal: new AbortController().signal })
} catch (err) {
  declared = err
}
ok(declared && /larger than 12 MB/.test(declared.message), 'a declared giant is refused', declared && declared.message)

finish()
