/** The OPML side of the Import dialog: which feeds a picked document names, and
 *
 * how many of the current subscriptions Replace would drop. Kept free of the
 * DOM so the count is a plain function; the component parses the file with the
 * browser's `DOMParser` and hands the resulting document here. */

/** The one thing extraction needs from an element: its `xmlUrl`. */
export interface OutlineLike {
  getAttribute(name: string): string | null
}

/** A document or element the outlines can be found under. */
export interface OutlineRoot {
  querySelectorAll(selector: string): ArrayLike<OutlineLike>
}

/**
 * The comparison key two spellings of one feed share. It is the same fold the
 * Host applies when it merges an import (`src/host/feeds.ts` `normalizeUrl`):
 * parse to an origin, path and query, drop the fragment and one trailing
 * slash, fold case. A feed's own `url` is never rewritten; this only decides
 * whether a file mentions it, and a key that disagreed with the Host would
 * misstate the number Replace removes in both directions.
 * @param url address, or nothing for a row that carries none.
 * @returns the comparison key, or '' when there is no address.
 */
export function normalizeFeedUrl(url: string | null | undefined): string {
  const text = (url || '').trim()
  if (!text) return ''
  try {
    const parsed = new URL(text)
    parsed.hash = ''
    return (parsed.origin + parsed.pathname + parsed.search).replace(/\/$/, '').toLowerCase()
  } catch {
    // An address the Host's own parse would also refuse keeps the fold it can
    // manage, so the miss is the same on both sides.
    return text.toLowerCase()
  }
}

/**
 * Every feed address the document's `<outline>` elements name, normalised and
 * in document order. `xmlUrl` is the attribute OPML standardises and `url` is
 * the one the Host's importer also accepts, so a file that uses either is read
 * the way the Host would read it. An outline with neither, or an empty one, is
 * a folder or a malformed row and contributes nothing.
 * @param root parsed OPML document.
 * @returns comparison keys for the feeds the file names.
 */
export function outlineUrls(root: OutlineRoot): string[] {
  const urls: string[] = []
  for (const outline of Array.from(root.querySelectorAll('outline'))) {
    const url = outline.getAttribute('xmlUrl') || outline.getAttribute('url')
    if (!url) continue
    const key = normalizeFeedUrl(url)
    if (key) urls.push(key)
  }
  return urls
}

/**
 * How many of the current subscriptions the file does not name. Replace makes
 * the file the whole list, so this is exactly what it would remove. A
 * subscription whose own address is empty cannot be named by any file and
 * counts as removed, the way Replace would treat it.
 * @param current the subscription URLs on the list now.
 * @param fileUrls the comparison keys the file names.
 * @returns the number of subscriptions Replace would drop.
 */
export function removedSubscriptionCount(
  current: readonly (string | null)[],
  fileUrls: readonly string[],
): number {
  const named = new Set(fileUrls)
  let removed = 0
  for (const url of current) {
    if (!named.has(normalizeFeedUrl(url))) removed += 1
  }
  return removed
}
