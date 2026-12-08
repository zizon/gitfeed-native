/** Fixed-height virtualized item list with group headers and read-on-scroll. */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../react.js'
import type { RefObject } from '../react.js'
import { AT_TOP, GROUP_H, ROW_H, ROW_H_PLAIN } from '../constants.js'
import { countInViewOf, entriesOf, exhaustedGroups, markCountsOf, sourceOrder } from '../derive.js'
import type { Entry, InlineArticle, SourceOrder } from '../derive.js'
import { articleOutOfBand, groupFloorOf, offsetIndex, scrollAfterRebuild, scrollReads, settledAbove, windowOf } from '../window.js'
import type { ClientState, Controller, Filter, ItemListProps, MarkCounts, MarkScope } from '../types.js'
import type { GroupBy, Item } from '../../shared/types.js'
import type { Translate } from '../locales.js'
import { bandParts, ListBody, ListHeader, listRowsOf, MarkArea, placeholderOf } from './item-list-parts.js'

/**
 * The list with no rows to show: the loading skeleton, or the reason there is
 * nothing. The count bar is the same one the rows get, so it does not jump.
 */

/** One menu row: the scope label on the left and what it would touch on the right. */
/**
 * The one menu row the view's own button does not cover: every unread item in the
 * library, offered only when that is a different set. Taking it back is a second
 * press, which is what `armed` is.
 */


/** One section header: its name, and the actions taken while reading a feed. */

/** The two buttons a confirming section header offers. */

/** A source section's actions: move it, stop following it, mark it read. */

/** One item row: the row's own target, its digest line, and the star beside it. */

/** The room the open article's block is assumed to take until it is measured. */
const INLINE_H_ESTIMATE = 600

/** The rows and section headers for one list, in the order the rail shows. */
function entriesFor(
  list: Item[], groupBy: GroupBy, rowH: number, order: SourceOrder, controller: Controller,
  inline: InlineArticle | null,
): Entry[] {
  return entriesOf(
    list,
    groupBy,
    { row: rowH, group: GROUP_H },
    function (id) { return controller.feedTitle(id) },
    function (id) { return controller.feedFolder(id) },
    {
      rankOf: function (key) {
        const rank = groupBy === 'feed' ? order.rank.get(key) : order.folders.get(key)
        return rank === undefined ? order.next : rank
      },
      inline: inline || undefined,
    },
  )
}

/** The bar over the list: how many rows the view has, and the arrivals it holds. */

/**
 * The floating bar that marks the current view, with the one scope the view does
 * not reach — every unread item in the library — in its menu.
 */


/** How long a finished section fades before the list is rebuilt without it. */
const FADE_MS = 380
/** Rows the first paint fakes: more than any pane of this list holds. */

/**
 * Row-shaped blocks at the height the rows will have, so the first paint does
 * not jump when the page lands.
 * @param props.height - the row height the list is about to use.
 * @param props.digest - whether the rows will carry a digest line.
 * @param props.label - what the loading state is called, for a screen reader.
 * @returns the placeholder rows.
 */
/**
 * Read rows above the band before a scroll releases them in one batch. One
 * rebuild per row would re-derive the whole archive every 66 pixels; this is
 * roughly a screen and a half of slack.
 */
const TRIM_AT = 24

/** The refs the scroll bookkeeping lives on; they outlive every render. */
interface ViewportRefs {
  viewportRef: RefObject<HTMLDivElement | null>
  /** The scroll offset as the DOM has it — a render cannot read the element. */
  topRef: { current: number }
  /** Where the list was last drawn from, so a rebuild can put the edge back. */
  drawn: { current: { entries: Entry[]; offsets: number[]; scope: string } | null }
  /** Whether the viewport has left the top since a refresh held rows for it. */
  leftTop: { current: boolean }
  raf: { current: number }
  /** The row the reader was last moved to, so a rebuild does not drag them off it. */
  lastSelected: { current: string | null }
  /** The rows that have been on screen, and since when. */
  seen: { current: Map<string, number> }
}

/** A pending scroll frame, cancelled on unmount. */
function cancelFrame(refs: ViewportRefs): void {
  if (refs.raf.current) cancelAnimationFrame(refs.raf.current)
  refs.raf.current = 0
}

/** The render values one scroll pass works with. */
interface ListView {
  entries: Entry[]
  offsets: number[]
  groupFloor: number[]
  groupBy: GroupBy
  itemIndex: Map<string, number>
  /** The open article's entry, or -1 when none is in this list. */
  articleIndex: number
  markOnScroll: boolean
  read: Set<string>
  filter: Filter
  controller: Controller
  current: string | null
  listLen: number
  scopeKey: string
  height: number
  band: ReturnType<typeof windowOf>
}

/** The rail's order over sources: the one the load settled, not the read set. */
function sourceOrderOf(state: Pick<ClientState, 'feeds' | 'ranks' | 'interestOrder'>, t: Translate): SourceOrder {
  const interestOrder = state.interestOrder === null ? true : state.interestOrder
  const scores = interestOrder ? state.ranks : null
  return sourceOrder(state.feeds, scores, t('feed.uncategorized'))
}

/** The item index of the entries, for the row the keyboard moved to. */
function itemIndexes(entries: Entry[]): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.kind === 'row') map.set(entry.item.id, i)
  }
  return map
}

/**
 * The section the open article is in keeps its rows, even once nothing in it is
 * unread: the reader is looking at that row, and fading it out under the click
 * is the one movement opening an article should not cause. The section leaves
 * when the reader closes the article or moves to another one.
 */
function holdKeyOf(
  entries: Entry[], itemIndex: Map<string, number>, groupFloor: number[], current: string | null,
): string | null {
  if (!current) return null
  const index = itemIndex.get(current)
  if (index === undefined) return null
  const floor = groupFloor[index]
  if (floor < 0) return null
  const header = entries[floor]
  return header.kind === 'group' ? header.group.key : null
}

/**
 * Why a pass is running. The reader's scroll is the only cause that can mean
 * "they left this place and came back"; a rebuild is the list answering a
 * render, and it moves the offset itself — a reveal to the first row, an anchor
 * correction clamped to zero — so reading it as a scroll would land held rows on
 * top of the row the reader just asked for and close a block they never scrolled
 * away from.
 */
type PassCause = 'scroll' | 'rebuild'

/**
 * The list's side effects for one viewport pass: whether the open article is
 * still on screen, the rows the scroll read, the rows it can let go, and
 * whether a held arrival may land. The band is not one of them — it comes from
 * the render that carries the offset.
 *
 * Each decision writes to the reader, and a write that rebuilds the list hands
 * the rest of the pass to the rebuild — one write per pass, in the order the
 * reader would expect, instead of three decisions taken at once on entries that
 * are about to be replaced. A pass that writes nothing reaches the read timing
 * below.
 */
function settleNow(refs: ViewportRefs, view: ListView, at: number, h: number, cause: PassCause): void {
  // Held arrivals land when the reader leaves the top and comes back. Sitting
  // at the top is not leaving it: the rows would push the one being read down.
  if (at <= AT_TOP) {
    if (cause === 'scroll' && refs.leftTop.current) {
      refs.leftTop.current = false
      if (view.controller.releaseHeld()) return
    }
  } else {
    refs.leftTop.current = true
  }
  // The open article is the list's own block of flow, and it is what keeps its
  // row listed whatever the filter reads it as. That is only right while the
  // piece is on screen: once the reader has scrolled the whole block past an
  // edge, none of it is being read, and the row it hangs off is a read row left
  // listed above the band that nothing rolls out again — every update keeps
  // carrying it. Closing hands the row back to its filter, so the next trim lets
  // it go, and takes the block out of the flow a later rebuild would measure
  // against. The close is paid for out of the drawn entries, so the rows on
  // screen do not move.
  if (cause === 'scroll'
    && articleOutOfBand(view.entries, view.offsets, at, h) && view.controller.closeArticle()) return
  // Rows above the band that were read on the way here were kept only so the
  // list would not move; the anchor holds the position now. A flat list has no
  // section to fade them out, so the band is what lets them go.
  if (view.filter === 'unread') {
    const next = windowOf({
      entries: view.entries, offsets: view.offsets, groupFloor: view.groupFloor,
      top: at, height: h, groupBy: view.groupBy,
    })
    // The row the open article hangs off is held: it is above the band while the
    // piece is being read, and releasing it would take the article with it.
    const settled = settledAbove(view.entries, next.start, view.read, view.current)
    if (settled.length >= TRIM_AT && view.controller.trimSticky(settled)) return
  }
  // A row counts as read once it has been on screen long enough to be seen and
  // the viewport has scrolled past it; with the preference off, nothing is timed
  // and nothing is marked. This pass runs on a rebuild as well as on a scroll,
  // which is why only a row the band carried over is read: rows a rebuild pushed
  // down were never scrolled past.
  if (!view.markOnScroll) {
    refs.seen.current.clear()
    return
  }
  for (const id of refs.seen.current.keys()) {
    if (!view.itemIndex.has(id) || view.read.has(id)) refs.seen.current.delete(id)
  }
  const reads = scrollReads({
    entries: view.entries,
    offsets: view.offsets,
    index: view.itemIndex,
    top: at,
    height: h,
    seen: refs.seen.current,
    read: view.read,
    now: window.performance.now(),
  })
  for (const row of reads.entering) refs.seen.current.set(row[0], row[1])
  for (const id of reads.leaving) refs.seen.current.delete(id)
  // Implicit marks keep their rows: a row must not vanish from under the
  // pointer. The section releases them once it has nothing unread left.
  if (reads.readIds.length) void view.controller.mark(reads.readIds, true, true)
}

/** How much of the article block that just left the flow sat above the edge. */
function articleAbove(entries: readonly Entry[], offsets: readonly number[], top: number): number {
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].kind !== 'article') continue
    return Math.min(entries[i].h, Math.max(0, top - (offsets[i] || 0)))
  }
  return 0
}

/** Whether the open article's block left the entries between these two renders. */
function articleGone(prev: readonly Entry[], next: readonly Entry[]): boolean {
  let was = false
  for (const entry of prev) {
    if (entry.kind === 'article') {
      was = true
      break
    }
  }
  if (!was) return false
  for (const entry of next) {
    if (entry.kind === 'article') return false
  }
  return true
}

/**
 * A rebuild, or a scope change, has to be dealt with before it is painted: the
 * scroll offset is the one part of the band a render cannot answer for. The band
 * is derived from the render that carries the corrected offset, so the frame
 * that reaches the screen is already consistent.
 */
function rebuildNow(
  refs: ViewportRefs,
  view: ListView,
  top: number,
  viewportH: number,
  io: {
    setTop: (value: number) => void
    setViewportH: (value: number) => void
    settle: (at: number, h: number, cause: PassCause) => void
  },
): void {
  // A list with rows on it is a position to protect, at the top as much as in
  // the middle: a row inserted above the reader pushes the reader down.
  view.controller.setHold(view.listLen > 0)
  const el = refs.viewportRef.current
  if (!el) {
    // No viewport is on screen (loading, empty, or failed): there is no position
    // to hold, so the next list that appears starts at its own top. The offset
    // goes with the viewport — the header is drawn from it, and the "N new"
    // offer that reads it belongs to a list with rows.
    refs.drawn.current = null
    refs.topRef.current = 0
    refs.leftTop.current = false
    refs.seen.current.clear()
    if (top !== 0) io.setTop(0)
    return
  }
  if (!el.clientHeight) {
    // A pane the host keeps mounted but hides has no box: no offset to answer
    // for, no height to decide against, and the offset it reports (0) would
    // both lose the place the reader left and run a pass for a surface nobody
    // is looking at. What it remembers stays as it was, so showing the pane
    // again puts the band back where the reader left it.
    return
  }
  const h = el.clientHeight
  const previous = refs.drawn.current
  let target = refs.topRef.current
  if (!previous) {
    target = el.scrollTop
  } else if (previous.scope !== view.scopeKey) {
    // A new filter, search, or source is a new list: it starts at its own top.
    target = 0
    refs.seen.current.clear()
    refs.leftTop.current = false
  } else if (previous.entries !== view.entries) {
    if (articleGone(previous.entries, view.entries)) {
      // Closing the article is not a scroll: only the part of the block that sat
      // above the viewport edge has to come back out of the offset, so the rows
      // the reader is looking at stay where they are. Nothing that slid past
      // the edge was read on the way.
      const at = refs.topRef.current
      target = Math.max(0, at - articleAbove(previous.entries, previous.offsets, at))
      refs.seen.current.clear()
    } else {
      target = scrollAfterRebuild({
        prev: previous.entries,
        prevOffsets: previous.offsets,
        next: view.entries,
        nextOffsets: view.offsets,
        top: refs.topRef.current,
        height: h,
        groupBy: view.groupBy,
      })
    }
  }
  // The row the reader moved to is an explicit act: the article opens under it,
  // so the row goes to the top of the band and the article fills what is left.
  // A jump is not reading, so the rows it carries past the edge are not timed.
  if (view.current !== refs.lastSelected.current) {
    refs.lastSelected.current = view.current
    const index = view.current ? view.itemIndex.get(view.current) : undefined
    if (index !== undefined) {
      const rowTop = view.offsets[index] || 0
      const row = view.entries[index]
      // Where the article starts, or where the row ends when its article is not
      // in this list; the opening decides whether the band already shows it.
      const opening = view.articleIndex > index
        ? (view.offsets[view.articleIndex] || 0)
        : rowTop + row.h
      if (opening > target + h / 2 || opening < target) {
        target = Math.max(0, rowTop)
        refs.seen.current.clear()
      }
    }
  }
  if (el.scrollTop !== target) el.scrollTop = target
  // The browser clamps past the end of the list; what it kept is where the band
  // has to be drawn.
  const settled = el.scrollTop
  refs.topRef.current = settled
  if (settled !== top) io.setTop(settled)
  if (el.clientHeight !== viewportH) io.setViewportH(el.clientHeight)
  refs.drawn.current = { entries: view.entries, offsets: view.offsets, scope: view.scopeKey }
  io.settle(settled, h, 'rebuild')
}

/** One throttled scroll pass: re-render only when the band or the top edge moves. */
function scrollNow(
  refs: ViewportRefs,
  view: ListView,
  top: number,
  setTop: (value: number) => void,
  settle: (at: number, h: number, cause: PassCause) => void,
  el: HTMLDivElement,
): void {
  refs.topRef.current = el.scrollTop
  if (refs.raf.current) return
  refs.raf.current = requestAnimationFrame(function () {
    refs.raf.current = 0
    const node = refs.viewportRef.current
    if (!node || !node.clientHeight) return
    const at = node.scrollTop
    refs.topRef.current = at
    const h = node.clientHeight
    const next = windowOf({
      entries: view.entries, offsets: view.offsets, groupFloor: view.groupFloor,
      top: at, height: h, groupBy: view.groupBy,
    })
    // Re-render only when the band moves, or when the viewport crosses the top:
    // the overscan covers the rows between one band and the next, and the top is
    // what says whether a held arrival may land or the pill shows.
    const crossed = (at <= AT_TOP) !== (top <= AT_TOP)
    if (crossed || next.start !== view.band.start || next.end !== view.band.end || next.headerIndex !== view.band.headerIndex) setTop(at)
    settle(at, h, 'scroll')
  })
}

/** Keep the viewport height in state, so the end screen is exactly one of them. */
function watchViewport(
  viewportRef: RefObject<HTMLDivElement | null>,
  setViewportH: (update: (current: number) => number) => void,
): () => void {
  const el = viewportRef.current
  if (!el) return function () { /* nothing to watch */ }
  let alive = true
  const observer = new ResizeObserver(function () {
    if (!alive) return
    const node = viewportRef.current
    if (!node) return
    setViewportH(function (current) { return current === node.clientHeight ? current : node.clientHeight })
  })
  observer.observe(el)
  return function () {
    alive = false
    observer.disconnect()
  }
}

/** Let the sections that finished reading leave once their fade is done. */
function releaseFinished(entries: Entry[], finishedSet: Set<string>, controller: Controller): void {
  const ids: string[] = []
  for (const entry of entries) {
    if (entry.kind !== 'group' || !finishedSet.has(entry.group.key)) continue
    for (const item of entry.group.items) ids.push(item.id)
  }
  if (ids.length) controller.releaseSticky(ids)
}

/**
 * The bar follows the viewport, but the scope is picked from the strongest scope
 * that is actually in effect: a search, then a selected source, then the group
 * under the edge. A source always wins over grouping, so a folder that reaches
 * past the current source can never be marked from inside it.
 */
function scopeOf(count: number, query: string, feedId: string | null, counts: MarkCounts, t: Translate): MarkScope | null {
  if (!count) return null
  // A single source is marked from that source's own row (here or in the feed
  // list), so the bar only speaks for a wider view.
  if (query.trim()) return { kind: 'results', label: t('action.markResults'), n: counts.results }
  if (feedId) return null
  return { kind: 'all', label: t('action.markAll'), n: counts.all }
}

/** Whether the entry at one index belongs to a section that is leaving. */

/** The mounted band's rows: section headers and item rows, each with its fade. */

/** The floating mark bar: its own open/armed state, and the scope it acts on. */

/** The mounted band's parts: its rows and the spacers above and below. */

/** The list with no rows yet, or why it has none; null when it has rows. */

/** The list's own frame: the rows, the end screen, the pinned header, the bar. */

/**
 * Sections whose unread rows have all been read: they are kept on screen only so
 * nothing moves under the pointer, so they fade where they stand and the list is
 * rebuilt without them once the fade is done.
 */
function useStickySections(input: {
  entries: Entry[]
  itemIndex: Map<string, number>
  groupFloor: number[]
  current: string | null
  read: Set<string>
  filter: Filter
  controller: Controller
}): Set<string> {
  const { entries, itemIndex, groupFloor, current, read, filter, controller } = input
  // The section the open article is in keeps its rows, even once nothing in it
  // is unread: the reader is looking at that row, and fading it out under the
  // click is the one movement opening an article should not cause.
  const holdKey = useMemo(function () {
    return holdKeyOf(entries, itemIndex, groupFloor, current)
  }, [current, itemIndex, groupFloor, entries])
  const finished = useMemo(function () {
    return exhaustedGroups(entries, read, filter, holdKey)
  }, [entries, read, filter, holdKey])
  const finishedKey = finished.join('\u0000')
  const finishedSet = useMemo(function () { return new Set(finished) }, [finished])
  useEffect(function () {
    if (!finishedKey) return
    const timer = setTimeout(function () { releaseFinished(entries, finishedSet, controller) }, FADE_MS)
    return function () { clearTimeout(timer) }
  }, [finishedSet, entries, finishedKey, controller])
  return finishedSet
}

/** The list's own reading of the reader's preferences. */
function useListPrefs(state: ClientState, controller: Controller): {
  list: Item[]
  groupBy: GroupBy
  markOnScroll: boolean
  showDigest: boolean
  rowH: number
} {
  const list = controller.getList()
  const groupBy = state.groupBy || state.reader.groupBy || 'none'
  const markOnScroll = state.markOnScroll === null ? state.reader.markReadOnScroll : state.markOnScroll
  const showDigest = state.showDigest === null ? true : state.showDigest
  const rowH = showDigest ? ROW_H : ROW_H_PLAIN
  return { list: list, groupBy: groupBy, markOnScroll: markOnScroll, showDigest: showDigest, rowH: rowH }
}

/**
 * The figures the list's own bar and mark area read: how many rows the view has,
 * the arrivals it is holding back, and the scope a mark from the bar would take.
 * @param state - the reader's snapshot.
 * @param controller - its commands.
 * @param t - the translate seat.
 * @param list - the rows the filter left.
 * @param counts - what a mark would touch, from the archive.
 * @returns the numbers the chrome draws.
 */
function useListChrome(state: ClientState, controller: Controller, t: Translate, list: Item[], counts: MarkCounts): {
  remaining: number
  scope: MarkScope | null
  heldCount: number
} {
  const count = list.length
  const remaining = useMemo(function () {
    return countInViewOf({
      items: state.items,
      read: state.read,
      starred: state.starred,
      filter: state.filter,
      query: state.query,
      searchIds: state.searchIds,
      feedId: state.feedId,
    })
  }, [state.items, state.read, state.starred, state.filter, state.query, state.searchIds, state.feedId])
  const scope = useMemo(function () {
    return scopeOf(count, state.query, state.feedId, counts, t)
  }, [count, state.query, state.feedId, counts, t])
  return { remaining: remaining, scope: scope, heldCount: controller.heldCount() }
}

/**
 * The open article as the list needs it: the height the block reported, filed
/**
 * The open article as the list needs it: the height the block reported, filed
 * against the item it was measured for, and the callback the block reports
 * through. A new article starts from the estimate until its own block answers.
 * @param state - the reader's snapshot.
 * @returns the inline entry to splice in, and the height reporter.
 */
function useInlineArticle(state: ClientState): {
  inline: InlineArticle | null
  onHeight: (id: string, height: number) => void
} {
  const [measured, setMeasured] = useState<{ id: string; height: number } | null>(null)
  const currentId = state.current
  const inline = useMemo(function () {
    if (!currentId) return null
    const height = measured && measured.id === currentId ? measured.height : INLINE_H_ESTIMATE
    return { itemId: currentId, height: height }
  }, [currentId, measured])
  const onHeight = useCallback(function (id: string, height: number) {
    setMeasured(function (current) {
      if (current && current.id === id && current.height === height) return current
      return { id: id, height: height }
    })
  }, [])
  return { inline: inline, onHeight: onHeight }
}

/**
 * The rows and the section headers the list derives from them, with the open
 * article's block spliced in under its own row.
 */
function useListRows(state: ClientState, controller: Controller, t: Translate, list: Item[], layout: {
  groupBy: GroupBy
  rowH: number
  inline: InlineArticle | null
}): {
  counts: MarkCounts
  entries: Entry[]
  offsets: number[]
  groupFloor: number[]
  itemIndex: Map<string, number>
  articleIndex: number
  total: number
  scopeKey: string
} {
  const counts = useMemo(function () {
    return markCountsOf({
      items: state.items,
      read: state.read,
      feeds: state.feedMap,
      feedId: state.feedId,
      uncategorized: t('feed.uncategorized'),
    }, list)
  }, [state.items, state.read, state.feedMap, state.feedId, list, t])
  const order = useMemo(function () {
    return sourceOrderOf({ feeds: state.feeds, ranks: state.ranks, interestOrder: state.interestOrder }, t)
  }, [state.feeds, state.ranks, state.interestOrder, t])
  const { groupBy, rowH, inline } = layout
  const entries = useMemo<Entry[]>(function () {
    return entriesFor(list, groupBy, rowH, order, controller, inline)
  }, [list, groupBy, controller, rowH, order, inline])
  const offsets = useMemo(function () { return offsetIndex(entries) }, [entries])
  const groupFloor = useMemo(function () { return groupFloorOf(entries) }, [entries])
  const itemIndex = useMemo(function () { return itemIndexes(entries) }, [entries])
  const articleIndex = useMemo(function () {
    return entries.findIndex(function (entry) { return entry.kind === 'article' })
  }, [entries])
  const total = offsets[entries.length] || 0
  // What makes a list a different list: a changed grouping, filter, search, or
  // source starts the reader at its own top instead of anchoring a row from the
  // list they just left — a filter change to a shorter list would otherwise
  // land past its end.
  const scopeKey = `${groupBy}\u0000${state.filter}\u0000${state.query}\u0000${state.feedId || ''}`
  return {
    counts: counts, entries: entries, offsets: offsets, groupFloor: groupFloor,
    itemIndex: itemIndex, articleIndex: articleIndex, total: total, scopeKey: scopeKey,
  }
}

/** The list's scroll machinery: its refs, its offset, and the band it draws. */
function useListViewport(input: {
  entries: Entry[]
  offsets: number[]
  groupFloor: number[]
  groupBy: GroupBy
  itemIndex: Map<string, number>
  articleIndex: number
  markOnScroll: boolean
  read: Set<string>
  filter: Filter
  controller: Controller
  current: string | null
  listLen: number
  scopeKey: string
}): {
  viewportRef: RefObject<HTMLDivElement | null>
  top: number
  viewportH: number
  band: ReturnType<typeof windowOf>
  onScroll: (event: { currentTarget: HTMLDivElement }) => void
} {
  const {
    entries, offsets, groupFloor, groupBy, itemIndex, articleIndex,
    markOnScroll, read, filter, controller, current, listLen, scopeKey,
  } = input
  const viewportRef = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const [viewportH, setViewportH] = useState(0)
  const topRef = useRef(0)
  const drawn = useRef<{ entries: Entry[]; offsets: number[]; scope: string } | null>(null)
  const leftTop = useRef(false)
  const raf = useRef(0)
  const lastSelected = useRef<string | null>(null)
  const seen = useRef<Map<string, number>>(new Map())
  // One bag for the life of the mount: every member is a stable ref, and a new
  // bag per render tore down the rAF cleanup and the ResizeObserver each time.
  const refs: ViewportRefs = useMemo(function () {
    return {
      viewportRef: viewportRef, topRef: topRef, drawn: drawn, leftTop: leftTop,
      raf: raf, lastSelected: lastSelected, seen: seen,
    }
  }, [])
  const height = viewportH || 600
  const band = useMemo(function () {
    return windowOf({
      entries: entries, offsets: offsets, groupFloor: groupFloor,
      top: top, height: height, groupBy: groupBy,
    })
  }, [entries, offsets, groupFloor, top, height, groupBy])
  const view: ListView = useMemo(function () {
    return {
      entries: entries, offsets: offsets, groupFloor: groupFloor, groupBy: groupBy,
      itemIndex: itemIndex, articleIndex: articleIndex, markOnScroll: markOnScroll,
      read: read, filter: filter,
      controller: controller, current: current, listLen: listLen, scopeKey: scopeKey,
      height: height, band: band,
    }
  }, [entries, offsets, groupFloor, groupBy, itemIndex, articleIndex, markOnScroll,
    read, filter, controller, current, listLen, scopeKey, height, band])

  const settle = useCallback(function (at: number, h: number, cause: PassCause) {
    settleNow(refs, view, at, h, cause)
  }, [refs, view])
  useLayoutEffect(function () {
    rebuildNow(refs, view, top, viewportH, { setTop: setTop, setViewportH: setViewportH, settle: settle })
  }, [refs, view, top, viewportH, settle])
  const onScroll = useCallback(function (event: { currentTarget: HTMLDivElement }) {
    scrollNow(refs, view, top, setTop, settle, event.currentTarget)
  }, [refs, view, top, settle])

  useEffect(function () {
    return function () { cancelFrame(refs) }
  }, [refs])

  useEffect(function () { return watchViewport(refs.viewportRef, setViewportH) }, [refs])

  return { viewportRef: viewportRef, top: top, viewportH: viewportH, band: band, onScroll: onScroll }
}

export function ItemList({ state, controller, t }: ItemListProps) {
  const [pendingUnsub, setPendingUnsub] = useState<string | null>(null)
  const { inline, onHeight: onArticleHeight } = useInlineArticle(state)
  const { list, groupBy, markOnScroll, showDigest, rowH } = useListPrefs(state, controller)
  const { counts, entries, offsets, groupFloor, itemIndex, articleIndex, total, scopeKey } = useListRows(
    state, controller, t, list, { groupBy: groupBy, rowH: rowH, inline: inline },
  )

  const { viewportRef, top, viewportH, band, onScroll } = useListViewport({
    entries: entries,
    offsets: offsets,
    groupFloor: groupFloor,
    groupBy: groupBy,
    itemIndex: itemIndex,
    articleIndex: articleIndex,
    markOnScroll: markOnScroll,
    read: state.read,
    filter: state.filter,
    controller: controller,
    current: state.current,
    listLen: list.length,
    scopeKey: scopeKey,
  })

  const finishedSet = useStickySections({
    entries: entries,
    itemIndex: itemIndex,
    groupFloor: groupFloor,
    current: state.current,
    read: state.read,
    filter: state.filter,
    controller: controller,
  })

  const { slice, lead, trail, pinned } = bandParts(entries, offsets, band, total)
  // With an article open the list does not pin the section head over it: the
  // article's own bar is what rides the top of the scroll, and two headers on
  // the same edge would overlap the text.
  // The article's bar sits at the top of the scroll while the piece is read,
  // and at its foot once the end is in view — unless the whole piece fits, in
  // which case its own place at the top already says everything.
  const articleEnd = articleIndex >= 0 && viewportH > 0
    && (offsets[articleIndex] || 0) < top
    && (offsets[articleIndex] || 0) + entries[articleIndex].h <= top + viewportH
  const count = list.length
  const { remaining, scope, heldCount } = useListChrome(state, controller, t, list, counts)
  const paneClass = `gf-listpane${showDigest ? '' : ' rows-plain'}`

  const listRows = listRowsOf({
    slice: slice,
    band: band,
    entries: entries,
    groupFloor: groupFloor,
    finishedSet: finishedSet,
    groupBy: groupBy,
    state: state,
    controller: controller,
    t: t,
    pendingUnsub: pendingUnsub,
    onPending: setPendingUnsub,
    showDigest: showDigest,
    onArticleHeight: onArticleHeight,
  })

  const markBar = scope
    ? <MarkArea t={t} counts={counts} scope={scope} controller={controller} />
    : null

  const header = (
    <ListHeader
      t={t}
      remaining={remaining}
      heldCount={heldCount}
      atTop={top <= AT_TOP}
      onRelease={function () { controller.releaseHeld() }}
    />
  )

  const placeholder = placeholderOf({
    state: state, count: count, paneClass: paneClass, header: header, t: t, rowH: rowH, digest: showDigest,
  })
  if (placeholder) return placeholder

  return (
    <ListBody
      paneClass={paneClass}
      header={header}
      markBar={markBar}
      viewportRef={viewportRef}
      onScroll={onScroll}
      lead={lead}
      trail={trail}
      listRows={listRows}
      viewportH={viewportH}
      pinned={articleIndex >= 0 ? undefined : pinned}
      finishedSet={finishedSet}
      groupBy={groupBy}
      state={state}
      controller={controller}
      t={t}
      pendingUnsub={pendingUnsub}
      onPending={setPendingUnsub}
      articleEnd={articleEnd}
      articleOpen={articleIndex >= 0}
    />
  )
}
