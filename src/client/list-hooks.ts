// The list's machinery: its geometry, its rows, and the hooks that keep both
// true. `ItemList.tsx` is the component that composes them; the decisions live
// here so the component reads as a composition rather than a scroll engine.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from './react.js'
import type { RefObject } from './react.js'
import { AT_TOP, GROUP_H, ROW_H, ROW_H_PLAIN } from './constants.js'
import { entriesOf, exhaustedGroups, markCountsOf, sourceOrder } from './derive.js'
import type { Entry, InlineArticle, SourceOrder } from './derive.js'
import { groupFloorOf, offsetIndex, passOf, scrollAfterRebuild, windowOf, withoutArticle } from './window.js'
import type { PassCause, PassWrite } from './window.js'
import type { ClientState, Controller, Filter, MarkCounts, MarkScope } from './types.js'
import type { GroupBy, Item } from '../shared/types.js'
import type { Translate } from './locales.js'

export function entriesFor(
  list: Item[], groupBy: GroupBy, rowH: number, order: SourceOrder, controller: Controller,
  inline: InlineArticle | null,
): Entry[] {
  return entriesOf(
    list,
    groupBy,
    { row: rowH, group: GROUP_H },
    function (id) { return controller.feeds.feedTitle(id) },
    function (id) { return controller.feeds.feedFolder(id) },
    {
      rankOf: function (key) {
        const rank = groupBy === 'feed' ? order.rank.get(key) : order.folders.get(key)
        return rank === undefined ? order.next : rank
      },
      inline: inline || undefined,
    },
  )
}


/** How long a finished section fades before the list is rebuilt without it. */
export const FADE_MS = 380
/** Rows the first paint fakes: more than any pane of this list holds. */

/**
 * Read rows above the band before a scroll releases them in one batch. One
 * rebuild per row would re-derive the whole archive every 66 pixels; this is
 * roughly a screen and a half of slack.
 */
export const TRIM_AT = 24

/** What one paint of the list drew, which is what the next rebuild answers. */
export interface Drawn {
  entries: Entry[]
  offsets: number[]
  scope: string
  /** The row the reader had been moved to, so a rebuild does not drag them off it. */
  current: string | null
}

/** The records the list keeps between renders: what the last paint drew, and what the passes decided. */
export interface ListRefs {
  /** Where the list was last drawn from, so a rebuild can put the edge back. */
  drawn: { current: Drawn | null }
  /** Whether the viewport has left the top since a refresh held rows for it. */
  leftTop: { current: boolean }
  /** The rows that have been on screen, and since when; the pass returns the next. */
  seen: { current: ReadonlyMap<string, number> }
  /** The view this commit drew, so a queued scroll pass answers with it. */
  view: { current: ListView | null }
}

/** The render values one scroll pass works with. */
export interface ListView {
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
  /** Which mounted surface this view belongs to. */
  surface: string
  height: number
  band: ReturnType<typeof windowOf>
}

/** The rail's order over sources: the one the load settled, not the read set. */
export function sourceOrderOf(state: Pick<ClientState, 'feeds' | 'ranks' | 'interestOrder'>, t: Translate): SourceOrder {
  const interestOrder = state.interestOrder === null ? true : state.interestOrder
  const scores = interestOrder ? state.ranks : null
  return sourceOrder(state.feeds, scores, t('feed.uncategorized'))
}

/** The item index of the entries, for the row the keyboard moved to. */
export function itemIndexes(entries: Entry[]): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.kind === 'row') map.set(entry.item.id, i)
  }
  return map
}

/** Whether these entries carry the open article's block. */
function hasArticle(entries: readonly Entry[]): boolean {
  return entries.some(function (entry) { return entry.kind === 'article' })
}

/**
 * The section the open article is in keeps its rows, even once nothing in it is
 * unread: the reader is looking at that row, and fading it out under the click
 * is the one movement opening an article should not cause. The section leaves
 * when the reader closes the article or moves to another one.
 */
export function holdKeyOf(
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
 * Apply one write the pass asked for.
 * @param controller - the reader's commands.
 * @param write - the write, in the order the pass asked.
 * @returns whether it acted, which ends the pass: everything after it was
 *   decided against entries that the write is about to replace.
 */
export function applyWrite(controller: Controller, write: PassWrite): boolean {
  if (write.kind === 'releaseHeld') return controller.list.releaseHeld()
  if (write.kind === 'closeArticle') return controller.reading.closeArticle()
  if (write.kind === 'trim') return controller.list.trimSticky(write.ids)
  // An implicit mark keeps its rows: a row must not vanish from under the
  // pointer, and the section releases them once it has nothing unread left.
  void controller.reading.mark(write.ids, true, true)
  return true
}

/**
 * The list's side effects for one viewport pass, applied from the plan the pure
 * pass returned: the arrivals a refresh held back, the article the reader has
 * scrolled away from, the rows the band can let go, and the rows the scroll
 * read. The band is not one of them — it comes from the render that carries the
 * offset, and the clock is what the plan answers for when nothing writes.
 */
export function settleNow(refs: ListRefs, view: ListView, at: number, h: number, cause: PassCause): void {
  const plan = passOf({
    entries: view.entries,
    offsets: view.offsets,
    groupFloor: view.groupFloor,
    groupBy: view.groupBy,
    itemIndex: view.itemIndex,
    top: at,
    height: h,
    cause: cause,
    read: view.read,
    filter: view.filter,
    markOnScroll: view.markOnScroll,
    leftTop: refs.leftTop.current,
    seen: refs.seen.current,
    now: window.performance.now(),
    trimAt: TRIM_AT,
  })
  refs.leftTop.current = plan.leftTop
  for (const write of plan.writes) {
    if (!applyWrite(view.controller, write)) continue
    // The read that just ended the pass is the pass's own clock; any other
    // write rebuilt the list, and the rows it carried are the rebuild's to time.
    if (write.kind === 'mark') refs.seen.current = plan.seen
    return
  }
  refs.seen.current = plan.seen
}

/**
 * The scroll box and the numbers the list draws from it: one owner for the
 * offset, the height, the pending frame and the clamp the browser applies when
 * an offset is written. The band is a render of this state, never a copy of it,
 * so a pass and the band it corrects cannot be measured against different
 * heights.
 */
export interface Viewport {
  /** Attach to the scrolling element. */
  ref: RefObject<HTMLDivElement | null>
  /** The offset the band is drawn at. */
  top: number
  /** The height of the box as last measured; 0 until it is measured. */
  height: number
  /** The offset as the DOM has it, recorded by the scroll handler. */
  offset: { current: number }
  /** The pending scroll frame, so a scroll pass can be coalesced. */
  frame: { current: number }
  /** The element right now, or null when no viewport is on screen. */
  el(): HTMLDivElement | null
  /** The box's height right now; 0 for a pane the host keeps mounted but hides. */
  box(): number
  /** Draw at this offset: the band moved, and a render follows. */
  follow(at: number): void
  /** Put the offset where a rebuild says it goes, before paint; returns what the browser kept. */
  place(target: number): number
}

/**
 * The scroll box and its numbers.
 * @returns the element ref, the offset the band is drawn at, the measured
 *   height, and the operations a pass needs on both.
 */
export function useViewport(): Viewport {
  const ref = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const frame = useRef(0)
  const [top, setTop] = useState(0)
  const [height, setHeight] = useState(0)
  const el = useCallback(function () { return ref.current }, [])
  const box = useCallback(function () {
    const node = ref.current
    return node ? node.clientHeight : 0
  }, [])
  const follow = useCallback(function (at: number) {
    offset.current = at
    setTop(function (current) { return current === at ? current : at })
  }, [])
  const place = useCallback(function (target: number) {
    const node = ref.current
    if (!node) return 0
    if (node.scrollTop !== target) node.scrollTop = target
    // The browser clamps past the end of the list; what it kept is where the
    // band has to be drawn.
    const kept = node.scrollTop
    offset.current = kept
    setTop(function (current) { return current === kept ? current : kept })
    setHeight(function (current) { return current === node.clientHeight ? current : node.clientHeight })
    return kept
  }, [])
  // The frame is the viewport's own: it is cancelled where it was scheduled,
  // so no caller has to remember to, and a commit cannot cancel a pending pass.
  useEffect(function () {
    return function () {
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [])
  // The height is a measurement, not a fact of the list: an image in an article
  // landing changes it, and so does the window. Its owner is the element.
  useEffect(function () {
    const node = ref.current
    if (!node) return function () { /* no box to watch */ }
    let alive = true
    const observer = new ResizeObserver(function () {
      if (!alive) return
      const measured = ref.current
      if (!measured) return
      setHeight(function (current) { return current === measured.clientHeight ? current : measured.clientHeight })
    })
    observer.observe(node)
    return function () {
      alive = false
      observer.disconnect()
    }
  }, [])
  return useMemo(function () {
    return {
      ref: ref, top: top, height: height, offset: offset, frame: frame,
      el: el, box: box, follow: follow, place: place,
    }
  }, [top, height, el, box, follow, place])
}

/**
 * A rebuild, or a scope change, has to be dealt with before it is painted: the
 * scroll offset is the one part of the band a render cannot answer for. The band
 * is derived from the render that carries the corrected offset, so the frame
 * that reaches the screen is already consistent.
 */
export function rebuildNow(
  refs: ListRefs,
  viewport: Viewport,
  view: ListView,
  settle: (at: number, h: number, cause: PassCause) => void,
): void {
  // A list with rows on it is a position to protect, at the top as much as in
  // the middle: a row inserted above the reader pushes the reader down.
  view.controller.list.setHold(view.surface, view.listLen > 0)
  const el = viewport.el()
  if (!el) {
    // No viewport is on screen (loading, empty, or failed): there is no position
    // to hold, so the next list that appears starts at its own top. The offset
    // goes with the viewport — the header is drawn from it, and the "N new"
    // offer that reads it belongs to a list with rows.
    refs.drawn.current = null
    refs.leftTop.current = false
    refs.seen.current = new Map()
    viewport.follow(0)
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
  let target = viewport.offset.current
  if (!previous) {
    target = el.scrollTop
  } else if (previous.scope !== view.scopeKey) {
    // A new filter, search, or source is a new list: it starts at its own top.
    target = 0
    refs.seen.current = new Map()
    refs.leftTop.current = false
  } else if (previous.entries !== view.entries) {
    // A close is paid for first — the part of the block that sat above the edge
    // comes out of the offset — and the anchor rule then answers the rest of what
    // left in the same render, which is what a block-only pay-back could not do.
    // A close is not a scroll either, so the rows it carried past the edge are
    // not timed.
    //
    // Only a close is paid for this way. A rebuild that keeps the open piece is
    // a rebuild of the list around it: anchoring on the piece-less list would
    // put the row *after* the block under the edge, which is the foot of a long
    // article — and that scroll, not a reader, is what then puts the piece out
    // of band and closes it.
    const closed = hasArticle(previous.entries) && !hasArticle(view.entries)
    const before = closed
      ? withoutArticle(previous.entries, previous.offsets, viewport.offset.current)
      : { entries: previous.entries, offsets: previous.offsets, top: viewport.offset.current }
    if (before.entries !== previous.entries) refs.seen.current = new Map()
    target = scrollAfterRebuild({
      prev: before.entries,
      prevOffsets: before.offsets,
      next: view.entries,
      nextOffsets: view.offsets,
      top: before.top,
      height: h,
      groupBy: view.groupBy,
    })
  }
  // The row the reader moved to is an explicit act: the article opens under it,
  // so the row goes to the top of the band and the article fills what is left.
  // A jump is not reading, so the rows it carries past the edge are not timed.
  const lastCurrent = previous ? previous.current : null
  if (view.current !== lastCurrent) {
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
        refs.seen.current = new Map()
      }
    }
  }
  // The browser clamps past the end of the list; the viewport keeps what it
  // kept, and that is where the band is drawn.
  const settled = viewport.place(target)
  refs.drawn.current = {
    entries: view.entries, offsets: view.offsets, scope: view.scopeKey, current: view.current,
  }
  settle(settled, h, 'rebuild')
}

/** One throttled scroll pass: re-render only when the band or the top edge moves. */
export function scrollNow(
  refs: ListRefs,
  viewport: Viewport,
  settle: (at: number, h: number, cause: PassCause) => void,
  el: HTMLDivElement,
): void {
  // The offset a rebuild anchors on is the DOM's, recorded at the moment of the
  // scroll rather than at the frame that answers it.
  viewport.offset.current = el.scrollTop
  if (viewport.frame.current) return
  viewport.frame.current = requestAnimationFrame(function () {
    viewport.frame.current = 0
    const node = viewport.el()
    // A pane the host keeps mounted but hides has no box, and no pass runs for a
    // surface nobody is looking at.
    if (!node || !node.clientHeight) return
    // The view this frame answers with is the one the last commit drew, not the
    // one that scheduled it: a scope change between the scroll and its frame
    // replaces the entries, and deciding against the old ones would mark and
    // release rows from a list that is gone.
    const view = refs.view.current
    if (!view) return
    const at = node.scrollTop
    viewport.offset.current = at
    const h = node.clientHeight
    const next = windowOf({
      entries: view.entries, offsets: view.offsets, groupFloor: view.groupFloor,
      top: at, height: h, groupBy: view.groupBy,
    })
    // Re-render only when the band moves, or when the viewport crosses the top:
    // the overscan covers the rows between one band and the next, and the top is
    // what says whether a held arrival may land or the pill shows.
    const crossed = (at <= AT_TOP) !== (viewport.top <= AT_TOP)
    const moved = next.start !== view.band.start || next.end !== view.band.end
      || next.headerIndex !== view.band.headerIndex
    if (crossed || moved) viewport.follow(at)
    settle(at, h, 'scroll')
  })
}

/** Let the sections that finished reading leave once their fade is done. */
export function releaseFinished(entries: Entry[], finishedSet: Set<string>, controller: Controller): void {
  const ids: string[] = []
  for (const entry of entries) {
    if (entry.kind !== 'group' || !finishedSet.has(entry.group.key)) continue
    for (const item of entry.group.items) ids.push(item.id)
  }
  if (ids.length) controller.list.releaseSticky(ids)
}

/**
 * The bar follows the viewport, but the scope is picked from the strongest scope
 * that is actually in effect: a search, then a selected source, then the group
 * under the edge. A source always wins over grouping, so a folder that reaches
 * past the current source can never be marked from inside it.
 */
export function scopeOf(count: number, query: string, feedId: string | null, counts: MarkCounts, t: Translate): MarkScope | null {
  if (!count) return null
  // A single source is marked from that source's own row (here or in the feed
  // list), so the bar only speaks for a wider view.
  if (query.trim()) return { kind: 'results', label: t('action.markResults'), n: counts.results }
  if (feedId) return null
  return { kind: 'all', label: t('action.markAll'), n: counts.all }
}

/** Whether the entry at one index belongs to a section that is leaving. */

/**
 * Sections whose unread rows have all been read: they are kept on screen only so
 * nothing moves under the pointer, so they fade where they stand and the list is
 * rebuilt without them once the fade is done.
 */
export function useStickySections(input: {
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
  // The fade is the list changing, not the entries array: `entries` gets a new
  // identity on every render (a toast, a marker, a rebuild), and a timer keyed on
  // it restarted before the fade could finish, so a finished section stayed faded
  // and never left. The set and the entries it names are read through refs at the
  // end of the fade, which is the only moment they are needed.
  const latest = useRef({ entries: entries, set: finishedSet })
  useLayoutEffect(function () { latest.current = { entries: entries, set: finishedSet } })
  useEffect(function () {
    if (!finishedKey) return
    const timer = setTimeout(function () {
      releaseFinished(latest.current.entries, latest.current.set, controller)
    }, FADE_MS)
    return function () { clearTimeout(timer) }
  }, [finishedKey, controller])
  return finishedSet
}

/** The list's own reading of the reader's preferences. */
export function useListPrefs(state: ClientState, controller: Controller): {
  list: Item[]
  groupBy: GroupBy
  markOnScroll: boolean
  showDigest: boolean
  rowH: number
} {
  const list = controller.list.getList()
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
export function useListChrome(state: ClientState, controller: Controller, t: Translate, list: Item[], counts: MarkCounts): {
  remaining: number
  scope: MarkScope | null
  heldCount: number
} {
  const count = list.length
  // The count and the list are the same rule, so the count comes from the same
  // place the list does rather than a second derivation that would have to be
  // taught about `kept` separately.
  const remaining = controller.list.countInView()
  const scope = useMemo(function () {
    return scopeOf(count, state.query, state.feedId, counts, t)
  }, [count, state.query, state.feedId, counts, t])
  return { remaining: remaining, scope: scope, heldCount: controller.list.heldCount() }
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
/** The room the open article's block is assumed to take until it is measured. */
export const INLINE_H_ESTIMATE = 600

export function useInlineArticle(state: ClientState, controller: Controller): {
  inline: InlineArticle | null
  onHeight: (id: string, height: number) => void
} {
  const currentId = state.current
  // Seeded from the controller, not from nothing: the measure is a fact about
  // the piece, and a remount of this list is not a reason to forget it.
  const [measured, setMeasured] = useState<{ id: string; height: number } | null>(function () {
    const height = currentId ? controller.list.articleHeight(currentId) : undefined
    return currentId && height !== undefined ? { id: currentId, height: height } : null
  })
  const inline = useMemo(function () {
    if (!currentId) return null
    const own = measured && measured.id === currentId ? measured.height : undefined
    const height = own === undefined ? controller.list.articleHeight(currentId) : own
    return { itemId: currentId, height: height === undefined ? INLINE_H_ESTIMATE : height, assumed: height === undefined }
  }, [currentId, measured, controller])
  const onHeight = useCallback(function (id: string, height: number) {
    controller.list.setArticleHeight(id, height)
    setMeasured(function (current) {
      if (current && current.id === id && current.height === height) return current
      return { id: id, height: height }
    })
  }, [controller])
  return { inline: inline, onHeight: onHeight }
}

/**
 * The rows and the section headers the list derives from them, with the open
 * article's block spliced in under its own row.
 */
export function useListRows(state: ClientState, controller: Controller, t: Translate, list: Item[], layout: {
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

/**
 * The list's viewport: one owner for the offset, the height and the frame, and
 * the band the render draws from them.
 */
export function useListViewport(input: {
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
  /** Which mounted surface this pass belongs to; two can share one controller. */
  surface: string
}): {
  viewport: Viewport
  band: ReturnType<typeof windowOf>
  onScroll: (event: { currentTarget: HTMLDivElement }) => void
} {
  const {
    entries, offsets, groupFloor, groupBy, itemIndex, articleIndex,
    markOnScroll, read, filter, controller, current, listLen, scopeKey, surface,
  } = input
  const viewport = useViewport()
  const drawn = useRef<Drawn | null>(null)
  const leftTop = useRef(false)
  const seen = useRef<ReadonlyMap<string, number>>(new Map())
  const live = useRef<ListView | null>(null)
  // One bag for the life of the mount: every member is a stable ref, and a new
  // bag per render tore down the frame cleanup each time.
  const refs: ListRefs = useMemo(function () {
    return { drawn: drawn, leftTop: leftTop, seen: seen, view: live }
  }, [])
  // The first paint has no measurement; six hundred pixels of band is what it
  // draws, and the observer corrects it before anything is read.
  const height = viewport.height || 600
  const band = useMemo(function () {
    return windowOf({
      entries: entries, offsets: offsets, groupFloor: groupFloor,
      top: viewport.top, height: height, groupBy: groupBy,
    })
  }, [entries, offsets, groupFloor, viewport.top, height, groupBy])
  const view: ListView = useMemo(function () {
    return {
      entries: entries, offsets: offsets, groupFloor: groupFloor, groupBy: groupBy,
      itemIndex: itemIndex, articleIndex: articleIndex, markOnScroll: markOnScroll,
      read: read, filter: filter,
      controller: controller, current: current, listLen: listLen, scopeKey: scopeKey,
      surface: surface, height: height, band: band,
    }
  }, [entries, offsets, groupFloor, groupBy, itemIndex, articleIndex, markOnScroll,
    read, filter, controller, current, listLen, scopeKey, surface, height, band])

  // The pass answers with the view the last commit drew, so neither a queued
  // frame nor a stale closure can decide against a list that was replaced.
  const settle = useCallback(function (at: number, h: number, cause: PassCause) {
    const view = refs.view.current
    if (view) settleNow(refs, view, at, h, cause)
  }, [refs])
  useLayoutEffect(function () {
    refs.view.current = view
    rebuildNow(refs, viewport, view, settle)
  }, [refs, viewport, view, settle])
  // A surface that goes away stops protecting a position: the other mounted list
  // (or the next mount) must not inherit a hold from one that is gone.
  useEffect(function () {
    return function () { controller.list.setHold(surface, false) }
  }, [controller, surface])
  const onScroll = useCallback(function (event: { currentTarget: HTMLDivElement }) {
    scrollNow(refs, viewport, settle, event.currentTarget)
  }, [refs, viewport, settle])


  return { viewport: viewport, band: band, onScroll: onScroll }
}

