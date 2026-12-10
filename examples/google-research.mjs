// Google Research — Publications, as a custom gitfeed feed.
//
// The publication list has no feed and no API: it is one page of cards, and a
// card holds a title, a link and an author — no summary at all, which is why
// every item of this feed used to reach the reader as a bare headline. The
// card's link is not the paper itself: it is the paper's own page on
// research.google, and that page carries the abstract, sometimes a "Download"
// button pointed at arXiv. So one page per new card turns the description from
// nothing into the paper's own abstract, with the arXiv link beneath it when
// the page offers one.
//
// Copy this file into `<data root>/sources/`, declare it in feeds.json, and
// Refresh:
//
//   {
//     "id": "research-google-pubs",
//     "url": "https://research.google/pubs/",
//     "title": "Google Research — Publications",
//     "folder": "Papers",
//     "type": "custom",
//     "script": "sources/google-research.mjs"
//   }
//
// A custom feed script is the default export of a `.mjs` file in the data
// repository. It is called with the subscription and returns a pseudo feed; the
// fetcher then treats it exactly like an RSS feed. docs/custom-feeds.md has the
// whole interface.
//
// The memo below is why this is affordable. A refresh runs every few minutes
// and the list barely moves, so paying one request per card on every run would
// be fifteen requests for the same fifteen abstracts. The memo is module state,
// and the loader imports a script by its modification time: an unchanged file
// is the same module instance, so a refresh fetches only the cards this process
// has never seen. A Host restart costs one pass over the page's cards.

const UA = 'gitfeed/3 (+https://github.com/zizon/gitfeed-native)'
/** Pages fetched at once: the list is short and the fetcher's deadline is 25s. */
const CONCURRENCY = 6
/** Abstracts kept in memory; at ~2 KB each this is a few megabytes. */
const MEMO_LIMIT = 2000

/** Card link to the summary built from its page, kept across refreshes. */
const memo = new Map()

export default async function (input) {
  const html = await get(input, input.url)
  const cards = cardsOf(html, input.url)

  // An empty list is a redesign far more often than it is an empty year, and a
  // thrown error is what puts the feed's row in the reader's error colour.
  if (cards.length === 0) throw new Error('no publication cards on the page')

  await enrich(input, cards)

  // The cards carry no date, so the fetcher stamps each with the moment it was
  // first seen, in page order: the first card is the newest and stays so.
  return {
    title: 'Google Research — Publications',
    siteUrl: 'https://research.google/pubs/',
    items: cards,
  }
}

/** One card per publication, in page order. */
function cardsOf(html, base) {
  return html
    .split('<div class="row-card">')
    .slice(1)
    .map(function (chunk) {
      const title = /<a class="row-card__heading[^>]*>([\s\S]*?)<\/a>/.exec(chunk)
      const href = /<a class="row-card__heading[^>]*href=("[^"]*"|[^\s>]+)/.exec(chunk)
      const author = /<div class="row-card__subheading__item small-text">([\s\S]*?)<\/div>/.exec(chunk)
      if (!title || !href) return null
      return {
        title: text(title[1]),
        link: new URL(href[1].replace(/^"|"$/g, ''), base).href,
        author: author ? text(author[1]) : '',
      }
    })
    .filter(Boolean)
}

/**
 * Fill each card's summary from its own page, fetching only what the memo does
 * not already hold.
 */
async function enrich(input, cards) {
  const missing = cards.filter(function (card) { return !memo.has(card.link) })
  for (let at = 0; at < missing.length; at += CONCURRENCY) {
    const batch = missing.slice(at, at + CONCURRENCY)
    await Promise.all(batch.map(async function (card) {
      try {
        memo.set(card.link, summaryOf(await get(input, card.link)))
      } catch {
        // The list parsed, so this is one paper's page missing, not the feed's.
        // Nothing is remembered: the next refresh asks again.
      }
    }))
  }
  for (const card of cards) {
    const summary = memo.get(card.link)
    if (summary) card.summary = summary
  }
  // Map iterates in insertion order, so this drops the least recently added.
  while (memo.size > MEMO_LIMIT) memo.delete(memo.keys().next().value)
}

/** The abstract, then the arXiv link the page offers, as markup. */
function summaryOf(html) {
  const parts = []
  const abstract = abstractOf(html)
  // A few pages have no abstract of their own and only point at one: a Google
  // Doc, usually. That is a link, not prose, and printing the URL as the body
  // reads like a parsing miss — so it becomes one.
  const reference = /^(?:Abstract Link:\s*)?(https?:\/\/\S+)$/i.exec(abstract)
  if (reference) parts.push(`<p>Abstract: <a href="${escapeHtml(reference[1])}">${escapeHtml(reference[1])}</a></p>`)
  else if (abstract) parts.push(`<p>${escapeHtml(abstract)}</p>`)
  // `html` is the full text, `abs` the record, `pdf` the file: the reader wants
  // whichever the page offers, and a page that only links the full text would
  // otherwise lose the paper's one durable address.
  const arxiv = /href="(https?:\/\/arxiv\.org\/(?:abs|pdf|html)\/[^"?'#]+)/.exec(html)
  if (arxiv) {
    const id = arxiv[1].replace(/^.*\/arxiv\.org\/(?:abs|pdf|html)\//, '')
    parts.push(`<p><a href="${escapeHtml(arxiv[1])}">arXiv:${escapeHtml(id)}</a></p>`)
  }
  return parts.join('')
}

/**
 * The page's Abstract section, as one line of text. The section is a heading
 * and one column of prose: everything between them is the abstract.
 */
function abstractOf(html) {
  const head = />\s*Abstract\s*<\/h2>/.exec(html)
  if (!head) return ''
  const start = head.index + head[0].length
  const end = html.indexOf('</section>', start)
  const chunk = end < 0 ? html.slice(start) : html.slice(start, end)
  // The tags go first: a `&lt;` decoded before them would be stripped as one.
  return decode(text(chunk))
}

async function get(input, url) {
  const answer = await input.fetch(url, {
    headers: { 'user-agent': UA, accept: 'text/html' },
    redirect: 'follow',
    signal: input.signal,
  })
  if (!answer.ok) throw new Error(`HTTP ${answer.status} for ${url}`)
  return answer.text()
}

function decode(html) {
  return String(html)
    // First, because a page that double-encoded an apostrophe wrote `&amp;#x27;`
    // and the entity under it only becomes an entity once this one is gone.
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, function (all, hex) { return codePoint(hex, 16, all) })
    .replace(/&#(\d+);/g, function (all, digits) { return codePoint(digits, 10, all) })
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&rsquo;/g, '’')
    .replace(/&lsquo;/g, '‘')
    .replace(/&ldquo;/g, '“')
    .replace(/&rdquo;/g, '”')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

/** One numeric entity, left as written when it is not a code point. */
function codePoint(digits, base, all) {
  const value = parseInt(digits, base)
  if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff) return all
  try {
    return String.fromCodePoint(value)
  } catch {
    return all
  }
}

function text(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
