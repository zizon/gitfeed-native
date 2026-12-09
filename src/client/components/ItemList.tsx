/** The list: the component that composes the machinery in `list-hooks.ts`. */

import { useId, useState } from '../react.js'
import { AT_TOP } from '../constants.js'
import type { ItemListProps } from '../types.js'
import { bandParts, ListBody, ListHeader, listRowsOf, MarkArea, placeholderOf } from './item-list-parts.js'
import {
  useInlineArticle, useListChrome, useListPrefs, useListRows, useListViewport, useStickySections,
} from '../list-hooks.js'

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

/** The rows and section headers for one list, in the order the rail shows. */
export function ItemList({ state, controller, t }: ItemListProps) {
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
      atTop={viewport.top <= AT_TOP}
      onRelease={function () { controller.list.releaseHeld() }}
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
