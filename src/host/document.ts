// Reading a URL as a document: what the request says it is, what came back,
// and the one classifier that answers "is this a feed?".
//
// Both readers of a URL share this layer and differ above it. `resolveFeed`
// (feeds.ts) is the add-time resolver: a site page is normal there, so it
// discovers the feed behind it and rejects a bad add with a message a form can
// show. `fetchRss` (fetch.ts) is the poller: the URL is known to be a feed, the
// request is conditional, and a 304 is an answer rather than an error. The
// request itself, the user agent, the accepts, and the "is it a feed" rule are
// not two questions, so they live here.

/** What every request this package makes says it is. */
export const USER_AGENT = 'gitfeed/3 (+https://github.com/zizon/gitfeed-native)'

/** The accept a request for a known feed sends. */
export const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5'

/** The accept a request that may land on a site page sends. */
export const PAGE_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/html;q=0.8, */*;q=0.5'

/** The largest document a feed or a discovery page may make the Host buffer. */
const MAX_DOCUMENT_BYTES = 12 * 1024 * 1024

/** One response, body read, with the URL redirects landed on. */
interface DocumentResponse {
  status: number
  headers: Headers
  body: string
  finalUrl: string
}

/**
 * Request a URL and read it as text.
 *
 * The status is the caller's to judge: a resolver rejects a non-2xx with the
 * message its form shows, while a poller treats 304 as an answer and records
 * anything else per feed. Redirects are followed either way, and `finalUrl` is
 * where the document actually came from.
 * @param url - absolute http(s) URL.
 * @param options - headers to send and the clock that stops the read.
 * @returns the response.
 */
export async function readDocument(url: string, options: {
  headers: Record<string, string>
  signal: AbortSignal
}): Promise<DocumentResponse> {
  const res = await fetch(url, { headers: options.headers, redirect: 'follow', signal: options.signal })
  return {
    status: res.status,
    headers: res.headers,
    // A 304 carries no body; reading it is still correct, and keeps one shape.
    body: await readCapped(res, MAX_DOCUMENT_BYTES),
    finalUrl: res.url || url,
  }
}

/**
 * Read a response body, refusing one larger than the cap.
 *
 * The request side has always been bounded; a feed that starts streaming a
 * gigabyte used to be buffered whole. The content-length is checked first so a
 * declared giant is refused before a byte is read, and the stream counter then
 * covers a body that lies about it (or declares nothing).
 * @param res - the response to read.
 * @param cap - the most bytes this reader may hold.
 * @returns the body as text.
 */
async function readCapped(res: Response, cap: number): Promise<string> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > cap) throw tooLarge(cap)
  if (!res.body) return ''
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for (;;) {
    const step = await reader.read()
    if (step.done) break
    size += step.value.byteLength
    if (size > cap) {
      await reader.cancel()
      throw tooLarge(cap)
    }
    text += decoder.decode(step.value, { stream: true })
  }
  return text + decoder.decode()
}

function tooLarge(cap: number): Error {
  return new Error(`response body is larger than ${Math.round(cap / (1024 * 1024))} MB`)
}

/** What a response body is, as far as a feed reader is concerned. */
type DocumentKind = 'feed' | 'page' | 'other'

/**
 * Whether a response is a feed, a site page, or neither.
 *
 * The content-type alone is not enough in either direction. Sites serve XHTML as
 * `application/xhtml+xml`, which an /xml/ test accepts and then parses as an
 * empty feed; feeds are served as `text/plain`, or as a generic
 * `application/xml`. So the body opens the question — after the BOM, the XML
 * prolog, any further processing instruction, and a leading comment, each of
 * which a real feed may carry — and the content-type only answers when the body
 * does not.
 *
 * The match is anchored on the document's first markup on purpose: an HTML page
 * may legally contain a `<channel>` element, and scanning for one is how a page
 * gets mistaken for a feed.
 * @param contentType - the response's content-type, or null.
 * @param body - the body as text.
 * @returns the kind.
 */
export function classifyDocument(contentType: string | null, body: string): DocumentKind {
  const head = stripProlog(body.slice(0, 4000))
  if (/^<(rss|feed|rdf)(?=[\s:>])/i.test(head)) return 'feed'
  if (/^<(!doctype\s+html|html)(?=[\s>])/i.test(head)) return 'page'
  if (/(rss|atom)\+xml/i.test(contentType || '')) return 'feed'
  return 'other'
}

/**
 * Drop what may sit in front of the root element.
 *
 * The BOM, the XML declaration, and a leading comment were assumed; a feed that
 * names a stylesheet (`<?xml-stylesheet?>`, which Zola and several Hugo themes
 * emit) was refused as "not an XML feed" because the declaration was the only
 * instruction dropped. Any number of instructions and comments may precede the
 * root, in either order, so they are peeled until the body stops changing.
 * @param body - the document's opening bytes.
 * @returns the body from its first real markup.
 */
function stripProlog(body: string): string {
  let head = body.replace(/^\uFEFF/, '')
  for (;;) {
    const next = head
      .replace(/^\s*<\?[\s\S]*?\?>\s*/, '')
      .replace(/^\s*<!--[\s\S]*?-->\s*/, '')
    if (next === head) return next.trimStart()
    head = next
  }
}
