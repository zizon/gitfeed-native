/**
 * The viewport half of the list: which entries are mounted, which one the top
 * edge sits on, and which rows scrolling past have been read.
 *
 * The band is derived, never stored: a render draws the entries it was handed
 * from the scroll offset it was handed, so a rebuild cannot leave the mounted
 * rows describing the list that was replaced. The one transition the browser
 * cannot make on its own is a rebuild under a live viewport, and
 * {@link scrollAfterRebuild} answers where the viewport has to go for the entry
 * under its edge to stay under its edge, and {@link passOf} answers what one
 * pass asks the reader for — the retained rows it can let go, the rows it read,
 * the arrivals it may land, the article it may close. The component owns the
 * rAF throttle and applying both answers before paint.
 */

import { AT_TOP } from './constants.js'
import type { Entry } from './derive.js'
import type { Filter } from './types.js'

/**
 * The entry whose band contains `y`; `y` past the end returns one past the last
 * entry, so callers clamp before indexing.
 * @param offsets - the offset index.
 * @param y - a scroll offset.
 * @returns the entry index.
 */
export function lowerBound(offsets: readonly number[], y: number): number {
  let lo = 0
  let hi = offsets.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid + 1] <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Running start offset per entry, plus one trailing total.
 * @param entries - the flattened list entries.
 * @returns `offsets[i]` is entry `i`'s top; the last value is the full height.
 */
export function offsetIndex(entries: readonly Entry[]): number[] {
  const out = new Array<number>(entries.length + 1)
  out[0] = 0
  for (let i = 0; i < entries.length; i++) out[i + 1] = out[i] + entries[i].h
  return out
}

/**
 * Which section header covers each entry, so a section can stay mounted under
 * the viewport edge instead of scrolling its header away.
 * @param entries - the flattened list entries.
 * @returns per entry, the index of its section header, or -1 before the first.
 */
export function groupFloorOf(entries: readonly Entry[]): number[] {
  const out = new Array<number>(entries.length)
  let owner = -1
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].kind === 'group') owner = i
    out[i] = owner
  }
  return out
}

/**
 * Rows above the mounted band the reader has already read. They were kept on
 * screen only so the list would not move under the pointer; the scroll anchor
 * holds that position now, and a flat list has no section to release them.
 * @param entries - the flattened list entries.
 * @param start - the first entry the band mounts.
 * @param read - the read set.
 * @returns the ids of the read rows above the band, in archive order.
 *
 * A row the open article hangs off is a candidate like any other: what keeps it
 * listed is its own reason (see `kept` in the derivation), not the pointer's
 * keep this releases, so letting go of that keep cannot take the article with
 * it.
 */
export function settledAbove(
  entries: readonly Entry[], start: number, read: ReadonlySet<string>,
): string[] {
  const out: string[] = []
  const end = Math.min(start, entries.length)
  for (let i = 0; i < end; i++) {
    const entry = entries[i]
    if (entry.kind !== 'row' || !read.has(entry.item.id)) continue
    out.push(entry.item.id)
  }
  return out
}

/**
 * Whether one entry is on screen.
 *
 * The band the list mounts carries an overscan, which is the right question for
 * "what to render" and the wrong one for "does the reader see this row": the
 * article's bar names the piece only when the row it hangs off has really left.
 * @param entries - the list's entries.
 * @param offsets - each entry's offset in the list.
 * @param index - which entry to ask about.
 * @param top - the viewport's top offset.
 * @param height - the viewport's height.
 * @returns whether any part of the entry is inside the viewport.
 */
export function entryInView(entries: Entry[], offsets: number[], index: number, top: number, height: number): boolean {
  if (index < 0 || index >= entries.length) return false
  const start = offsets[index] || 0
  return start + entries[index].h > top && start < top + height
}

/** Which edge the open article's block left the viewport by. */
export type ArticleSide = 'above' | 'below'

/**
 * Whether the open article's block is wholly outside the viewport, and by which
 * edge.
 *
 * The block is the list's own flow, and it is what keeps its row listed however
 * the filter reads it. That is only right while the piece is on screen: a block
 * the reader has scrolled past is not being read, and left in the flow it holds
 * a read row in the list that nothing rolls out again — every update keeps
 * carrying it, and only a scroll back or a change of scope lets it go. So the
 * list closes what it can no longer show, and the row goes back to its filter.
 *
 * @param entries - the flattened list entries.
 * @param offsets - the offset index.
 * @param top - the scroll offset.
 * @param height - the viewport height; zero means nothing is measured yet, and
 *   an unmeasured viewport is not one the piece can be said to have left.
 * @returns `above` when the whole block sits past the top edge, `below` when it
 *   sits past the bottom one, and null while any part of it is on screen.
 */
export function articleOutOfBand(
  entries: readonly Entry[], offsets: readonly number[], top: number, height: number,
): ArticleSide | null {
  if (height <= 0) return null
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.kind !== 'article') continue
    // The estimate a piece carries until its block has been measured is not a
    // position: judging it by one closes an article the reader is inside, and
    // the block leaving the flow takes their scroll with it.
    if (entry.assumed) continue
    const start = offsets[i] || 0
    if (start + entry.h <= top) return 'above'
    if (start >= top + height) return 'below'
    return null
  }
  return null
}

/** One viewport pass, before it decides anything. */
export interface WindowInput {
  entries: readonly Entry[]
  offsets: readonly number[]
  groupFloor: readonly number[]
  /** Scroll offset now. */
  top: number
  /** Viewport height; the caller substitutes a default before measuring. */
  height: number
  /** Grouping in effect; `none` turns the sticky floor off. */
  groupBy: string
}

/** What one pass decided to render. */
export interface ListWindow {
  /** First entry to mount. */
  start: number
  /** One past the last entry to mount. */
  end: number
  /** Entry under the viewport edge, and how far into it the edge sits. */
  anchor: { key: string; delta: number } | null
  /**
   * The section header covering the band when it sits above the mounted rows.
   * The caller pins that one header instead of pulling the band back to it.
   */
  headerIndex: number | null
}

/** How long a row has to stay on screen before the reader counts as having seen it. */
export const READ_DWELL_MS = 1000

/** Rows kept mounted beyond the visible band, so a fast scroll never shows a gap. */
const OVERSCAN = 4

/**
 * Decide one viewport pass.
 * @param input - the mounted entries, their offsets, and the scroll facts.
 * @returns the mounted band, the anchor, and the pinned section header.
 */
export function windowOf(input: WindowInput): ListWindow {
  const entries = input.entries
  const offsets = input.offsets
  const top = input.top
  const count = entries.length
  const visibleStart = lowerBound(offsets, top)
  const visibleEnd = Math.min(count, lowerBound(offsets, top + input.height) + 1)
  const start = Math.max(0, visibleStart - OVERSCAN)
  const end = Math.min(count, visibleEnd + OVERSCAN)
  const index = Math.min(count - 1, lowerBound(offsets, top + 1))
  // A section header above the band is not mounted, and mounting the rows back
  // to it would defeat the window: a tall section would mount from its own
  // header down. The caller pins that one header instead.
  const floor = input.groupBy === 'none' ? -1 : input.groupFloor[index] ?? -1
  const headerIndex = floor > -1 && floor < start ? floor : null
  // At the very top new rows should simply appear; anywhere else the entry
  // under the viewport edge is the landmark that must not move.
  const anchorIndex = Math.min(count - 1, lowerBound(offsets, top))
  const anchorEntry = top <= AT_TOP ? undefined : entries[anchorIndex]
  const anchor = anchorEntry
    ? { key: anchorEntry.key, delta: Math.max(0, top - offsets[anchorIndex]) }
    : null
  return {
    start: start,
    end: end,
    anchor: anchor,
    headerIndex: headerIndex,
  }
}

/** The entries a rebuild replaced, and the entries that replaced them. */
export interface RebuildInput {
  /** The entries that were on screen. */
  prev: readonly Entry[]
  prevOffsets: readonly number[]
  /** The entries the list was rebuilt from. */
  next: readonly Entry[]
  nextOffsets: readonly number[]
  /** The scroll offset just before the rebuild. */
  top: number
  /** Viewport height. */
  height: number
  /** Grouping in effect; a changed grouping is a new list, not a rebuild. */
  groupBy: string
}

/**
 * The entries, offsets and offset with the open article's block taken out of
 * the flow.
 *
 * Closing a piece is answered by the anchor rule rather than beside it: the part
 * of the block that sat above the viewport edge comes out of the offset here, and
 * {@link scrollAfterRebuild} then pays for everything else that left the list in
 * the same render — the row the block hung off, a section that finished fading —
 * which a "pay for the block" branch could not see. Splicing the block out first
 * also means the anchor lookup runs against the list the reader will actually
 * see.
 * @param entries - the entries as the last paint drew them.
 * @param offsets - their offset index.
 * @param top - the scroll offset.
 * @returns the same inputs when no article is open, otherwise the list without
 *   the block and the offset that keeps the rows under the edge where they were.
 */
export function withoutArticle(
  entries: readonly Entry[], offsets: readonly number[], top: number,
): { entries: readonly Entry[]; offsets: readonly number[]; top: number } {
  const at = entries.findIndex(function (entry) { return entry.kind === 'article' })
  if (at < 0) return { entries: entries, offsets: offsets, top: top }
  const height = entries[at].h
  const start = offsets[at] || 0
  const kept = entries.slice(0, at).concat(entries.slice(at + 1))
  const shifted: number[] = new Array<number>(kept.length + 1)
  shifted[0] = 0
  for (let i = 0; i < kept.length; i++) shifted[i + 1] = shifted[i] + kept[i].h
  // Only the part that sat above the edge has to come back out: the rest was on
  // screen (or below it) and the rows after the block move up by it anyway.
  const above = Math.min(height, Math.max(0, top - start))
  return { entries: kept, offsets: shifted, top: Math.max(0, top - above) }
}

/**
 * Where the viewport goes when the list is rebuilt under it.
 *
 * A rebuild replaces every entry object, so React has no key to keep the
 * browser's scroll position on: the entry under the viewport edge is the only
 * landmark that says what the reader is looking at. The answer puts that entry
 * back under the edge, at the same offset into it, so rows inserted or removed
 * above the viewport move the scroll offset instead of the text.
 *
 * Two cases have no landmark to hold. At the top there is no entry above the
 * edge to stand behind, so the top stays the top. And when the anchored entry
 * itself is gone — retention deleted it, or a mark dropped it — the first entry
 * after it that survived takes its place; if the whole tail went with it, the
 * list starts over at its top.
 *
 * @param input - the entries before and after, and where the viewport was.
 * @returns the scroll offset to apply before the next paint.
 */
export function scrollAfterRebuild(input: RebuildInput): number {
  const prev = input.prev
  if (!prev.length || !input.next.length) return 0
  const band = windowOf({
    entries: prev,
    offsets: input.prevOffsets,
    groupFloor: groupFloorOf(prev),
    top: input.top,
    height: input.height,
    groupBy: input.groupBy,
  })
  if (!band.anchor) return 0
  const anchorIndex = Math.min(prev.length - 1, lowerBound(input.prevOffsets, input.top))
  const nextAt = indexOf(input.next)
  const kept = nextAt.get(prev[anchorIndex].key)
  if (kept !== undefined) {
    const delta = Math.min(band.anchor.delta, Math.max(0, input.next[kept].h - 1))
    return Math.max(0, (input.nextOffsets[kept] || 0) + delta)
  }
  // The anchor is gone. The nearest entry after it that survived keeps the
  // screen position the anchor had, so the reader keeps looking at the same
  // part of the archive rather than at whatever slid into its place.
  for (let i = anchorIndex + 1; i < prev.length; i++) {
    const at = nextAt.get(prev[i].key)
    if (at === undefined) continue
    return Math.max(0, (input.nextOffsets[at] || 0) - (input.prevOffsets[i] - input.top))
  }
  for (let i = anchorIndex - 1; i >= 0; i--) {
    const at = nextAt.get(prev[i].key)
    if (at === undefined) continue
    return Math.max(0, (input.nextOffsets[at] || 0) - (input.prevOffsets[i] - input.top))
  }
  return 0
}

/** Every entry key to its index, for the rebuild's two lookups. */
function indexOf(entries: readonly Entry[]): Map<string, number> {
  const out = new Map<string, number>()
  for (let i = 0; i < entries.length; i++) out.set(entries[i].key, i)
  return out
}

/** One read-on-scroll pass. The caller owns `seen`, so a pass stays pure. */
export interface ScrollReadInput {
  entries: readonly Entry[]
  offsets: readonly number[]
  /** Row id to its entry index, for the rows the list still holds. */
  index: ReadonlyMap<string, number>
  /** Viewport top. */
  top: number
  /** Viewport height. */
  height: number
  /** When each row first came on screen, by id. */
  seen: ReadonlyMap<string, number>
  /** The rows already read; they are neither timed nor marked. */
  read: ReadonlySet<string>
  /** Now, on the same clock as `seen`. */
  now: number
}

/** What one read-on-scroll pass decides. */
export interface ScrollRead {
  /** Rows that came on screen this pass, and when. */
  entering: Array<[string, number]>
  /** Rows the viewport scrolled past, read or not: stop timing them. */
  leaving: string[]
  /** Rows that were on screen long enough and are now above the viewport. */
  readIds: string[]
}

/**
 * Decide which rows the reader has seen and can stop counting as unread.
 *
 * A row counts as read once it has been on screen for {@link READ_DWELL_MS}
 * and the viewport has scrolled *past* it: it sits wholly above the band. Rows
 * that only flashed past — a flicked scroll, a scrollbar drag — were never on
 * screen long enough and stay unread. The list scrolls one viewport past its
 * last row, so the rows it ends on can leave the viewport too, instead of
 * resting there unread.
 *
 * A row that left the band any other way keeps its clock and stays unread: the
 * list was rebuilt, rows arrived above it, or the view jumped back to the top.
 * Those rows were never scroll-past, and marking them is the reader losing
 * unread items to a refresh it did not ask for.
 *
 * @param input - the mounted entries, the scroll facts, and the dwell clock.
 * @returns the rows coming on screen, leaving, and read, plus the next wait.
 */
export function scrollReads(input: ScrollReadInput): ScrollRead {
  const first = lowerBound(input.offsets, input.top)
  const last = Math.min(input.entries.length, lowerBound(input.offsets, input.top + input.height) + 1)
  const now = input.now
  const entering: Array<[string, number]> = []
  const leaving: string[] = []
  const readIds: string[] = []
  const visible = new Set<string>()
  for (let i = first; i < last; i++) {
    const entry = input.entries[i]
    if (entry.kind !== 'row') continue
    const id = entry.item.id
    if (input.read.has(id)) continue
    visible.add(id)
    if (!input.seen.has(id)) entering.push([id, now])
  }
  for (const [id, at] of input.seen) {
    if (visible.has(id) || input.read.has(id)) continue
    const index = input.index.get(id)
    if (index === undefined) continue
    // Only the rows the viewport scrolled past are read. A row that left the
    // band downwards — pushed out by arrivals above it, or by the list jumping
    // to the top — was never scrolled past, so it keeps its clock and is
    // marked when a later pass carries the band over it.
    if (input.offsets[index] + input.entries[index].h > input.top) continue
    if (now - at >= READ_DWELL_MS) readIds.push(id)
    leaving.push(id)
  }
  return { entering: entering, leaving: leaving, readIds: readIds }
}

/**
 * Why a pass is running. The reader's scroll is the only cause that can mean
 * "they left this place and came back"; a rebuild is the list answering a
 * render, and it moves the offset itself — a new scope starts the list at its
 * top, a selection carried to the first row jumps to the top of the band — so
 * reading it as a scroll would land held rows on top of the row the reader just
 * asked for and close a piece they never scrolled away from.
 */
export type PassCause = 'scroll' | 'rebuild'

/** One thing a pass asks the reader for. */
export type PassWrite =
  /** Let the rows a refresh held back land, fading in. */
  | { kind: 'releaseHeld' }
  /** Close the open article: its block is no longer in the window. */
  | { kind: 'closeArticle' }
  /** Let go of read rows the band left behind, in one batch. */
  | { kind: 'trim'; ids: string[] }
  /** Mark the rows the scroll read, keeping them listed. */
  | { kind: 'mark'; ids: string[] }

/** Everything one pass decides from: the entries, the window, and the reader. */
export interface PassInput {
  entries: readonly Entry[]
  offsets: readonly number[]
  groupFloor: readonly number[]
  groupBy: string
  /** Row id to its entry index, for the rows the list still holds. */
  itemIndex: ReadonlyMap<string, number>
  /** The offset the pass answers for. */
  top: number
  /** The viewport height, measured. */
  height: number
  /** Why the pass is running. */
  cause: PassCause
  read: ReadonlySet<string>
  filter: Filter
  /** Whether scrolling marks rows read, from the reader's preferences. */
  markOnScroll: boolean
  /** Whether the reader has left the top since a refresh held rows for it. */
  leftTop: boolean
  /** When each row first came on screen, by id. */
  seen: ReadonlyMap<string, number>
  /** Now, on the same clock as `seen`. */
  now: number
  /** How many settled rows a batch releases at once. */
  trimAt: number
}

/** What one pass decided: the writes it asks for, and the state it leaves. */
export interface PassPlan {
  /**
   * In the reader's order, and each one may decline: the reader applies them in
   * turn and stops at the first that acted. That is what the order means — a
   * release that has nothing to land leaves the pass to the close, and so on —
   * and every write but `mark` rebuilds the list, which is why the pass hands
   * the rest to the rebuild instead of carrying on.
   *
   * The writes are not coalesced, and are not meant to be: ids survive a
   * rebuild, positions do not. A close and a trim are decided from the offsets
   * they were handed, so applying both would answer the second from a list the
   * first replaced; and a mark takes its keep from the list as it stands, so
   * applying it beside a trim would re-keep the row the trim just released. One
   * acting write per pass is what keeps every decision's inputs true when it
   * runs; the rest is the rebuild's pass, one frame later.
   */
  writes: PassWrite[]
  /** The dwell clock the pass leaves when nothing writes. */
  seen: ReadonlyMap<string, number>
  /** Whether the reader has left the top, after the pass. */
  leftTop: boolean
}

/**
 * Decide one pass: what the reader is owed for where the viewport now is.
 *
 * This is the list's whole side-effect surface in one pure function, so every
 * rule can be checked against a snapshot instead of against a mounted component,
 * and the order of the decisions is the order they are written here rather than
 * the order evidence happened to accumulate in the component. It is the reader's
 * order: land what a refresh held back when they come back to the top, close a
 * piece they have scrolled away from, let go of the rows the band left behind,
 * and only then count the rows the scroll read.
 *
 * A plan, not a log: nothing here is written down, no plan is replayed, and the
 * clock and latch come back as this pass leaves them rather than as records a
 * later pass reads. The durable log in this system is the Host's `marks.ndjson`
 * — appended before it is folded, compacted at a sync — and the two are shaped
 * the same way on purpose: decide from a snapshot, then apply what was decided.
 *
 * @param input - the entries, the window, and the reader's state.
 * @returns the writes to try, and the clock and latch as the pass leaves them.
 */
export function passOf(input: PassInput): PassPlan {
  const writes: PassWrite[] = []
  let leftTop = input.leftTop
  // Held arrivals land when the reader leaves the top and comes back. Sitting
  // at the top is not leaving it: the rows would push the one being read down.
  if (input.top > AT_TOP) leftTop = true
  else if (input.cause === 'scroll' && leftTop) {
    leftTop = false
    writes.push({ kind: 'releaseHeld' })
  }
  // The open article is the list's own block of flow, and it is what keeps its
  // row listed whatever the filter reads it as; that is only right while the
  // piece is on screen (see {@link articleOutOfBand}).
  if (input.cause === 'scroll'
    && articleOutOfBand(input.entries, input.offsets, input.top, input.height) !== null) {
    writes.push({ kind: 'closeArticle' })
  }
  // Rows above the band that were read on the way here were kept only so the
  // list would not move; the anchor holds the position now, and a flat list has
  // no section to fade them out, so the band is what lets them go.
  if (input.filter === 'unread') {
    const band = windowOf({
      entries: input.entries, offsets: input.offsets, groupFloor: input.groupFloor,
      top: input.top, height: input.height, groupBy: input.groupBy,
    })
    // The row the open article hangs off is held: it is above the band while the
    // piece is being read, and releasing it would take the article with it.
    const settled = settledAbove(input.entries, band.start, input.read)
    if (settled.length >= input.trimAt) writes.push({ kind: 'trim', ids: settled })
  }
  // A row counts as read once it has been on screen long enough to be seen and
  // the viewport has scrolled past it; with the preference off, nothing is timed
  // and nothing is marked, and the clock goes with the preference.
  if (!input.markOnScroll) return { writes: writes, seen: new Map<string, number>(), leftTop: leftTop }
  const seen = new Map(input.seen)
  for (const id of seen.keys()) {
    if (!input.itemIndex.has(id) || input.read.has(id)) seen.delete(id)
  }
  const reads = scrollReads({
    entries: input.entries,
    offsets: input.offsets,
    index: input.itemIndex,
    top: input.top,
    height: input.height,
    seen: seen,
    read: input.read,
    now: input.now,
  })
  for (const row of reads.entering) seen.set(row[0], row[1])
  for (const id of reads.leaving) seen.delete(id)
  // Implicit marks keep their rows: a row must not vanish from under the
  // pointer. The section releases them once it has nothing unread left.
  if (reads.readIds.length) writes.push({ kind: 'mark', ids: reads.readIds })
  return { writes: writes, seen: seen, leftTop: leftTop }
}
