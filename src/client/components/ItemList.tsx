/** The list: the component that composes the machinery in `list-hooks.ts`. */

import { useId, useState } from '../react.js'
import { searchPending } from '../derive.js'
import { AT_TOP } from '../constants.js'
import { entryInView } from '../window.js'
import type { SurfaceProps } from '../types.js'
import { bandParts, ListBody, listRowsOf, MarkArea } from './item-list-parts.js'
import { ListHeader, placeholderOf } from './list-chrome.js'
import {
  useInlineArticle, useListChrome, useListPrefs, useListRows, useListViewport, useStickySections,
} from '../list-hooks.js'

/** The list: the component that composes the machinery in `list-hooks.ts`. */
export function ItemList({ state, controller, t }: SurfaceProps) {
  const [pendingUnsub, setPendingUnsub] = useState<string | null>(null)
  const { inline, onHeight: onArticleHeight } = useInlineArticle(state, controller)
  const { list, groupBy, markOnScroll, showDigest, rowH } = useListPrefs(state, controller)
  const { counts, entries, offsets, groupFloor, itemIndex, articleIndex, total, scopeKey } = useListRows(
    state, controller, t, list, { groupBy: groupBy, rowH: rowH, inline: inline },
  )

  // Which surface this list is: the page and the Sidebar tab mount the same
  // list on one controller, and each says for itself whether it is showing rows.
  const surface = useId()
  const { viewport, band, onScroll } = useListViewport({
    surface: surface,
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
  const articleEnd = articleIndex >= 0 && viewport.height > 0
    && (offsets[articleIndex] || 0) < viewport.top
    && (offsets[articleIndex] || 0) + entries[articleIndex].h <= viewport.top + viewport.height
  const count = list.length
  const { remaining, scope, heldCount } = useListChrome(state, controller, t, list, counts)
  const paneClass = `gf-listpane${showDigest ? '' : ' rows-plain'}`
  // A query in the box that the Host has not answered yet: the list is waiting,
  // not empty, and the count and the placeholder both say which one it is.
  const pending = searchPending(state)

  // The bar names the piece only when the row it hangs off has left the viewport.
  const rowInView = articleIndex > 0 && entryInView(entries, offsets, articleIndex - 1, viewport.top, viewport.height)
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
    rowInView: rowInView,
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
      atTop={viewport.top <= AT_TOP}
      onRelease={function () { controller.list.releaseHeld() }}
      pending={pending}
    />
  )

  const placeholder = placeholderOf({
    state: state, count: count, paneClass: paneClass, header: header, t: t, rowH: rowH, digest: showDigest,
    pending: pending, controller: controller,
  })
  if (placeholder) return placeholder

  return (
    <ListBody
      paneClass={paneClass}
      header={header}
      markBar={markBar}
      viewportRef={viewport.ref}
      onScroll={onScroll}
      lead={lead}
      trail={trail}
      listRows={listRows}
      viewportH={viewport.height}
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
