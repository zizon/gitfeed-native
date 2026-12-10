/**
 * The list's chrome around the rows: the count bar, the first-paint skeleton,
 * and the empty pane. They share the header and the row height with the list,
 * so they live together and stay out of the row renderer's file.
 */

import type { ReactNode } from '../react.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientState, Controller } from '../types.js'
import type { Translate } from '../locales.js'
import { EmptyState } from './Controls.js'

/** Rows the first paint fakes: more than any pane of this list holds. */
const SKELETON_ROWS = 8

/** One empty list, said as what it is empty of and the way out of it. */
interface EmptyView {
  title?: string
  hint?: string
  action?: ReactNode
}

function ListPlaceholder({ className, header, t, rowH, digest, loading, empty }: {
  className: string
  header: ReactNode
  t: Translate
  rowH: number
  digest: boolean
  loading?: boolean
  empty?: EmptyView
}) {
  return (
    <div className={className} aria-busy={loading ? 'true' : undefined}>
      {header}
      {loading
        ? <Skeleton height={rowH} digest={digest} label={t('status.loading')} />
        : <EmptyState className="compact" title={empty?.title} hint={empty?.hint} action={empty?.action} />}
    </div>
  )
}

export function ListHeader({ t, remaining, heldCount, atTop, onRelease, pending }: {
  t: Translate
  remaining: number
  heldCount: number
  atTop: boolean
  onRelease: () => void
  /** The Host has not answered the query in the box yet. */
  pending: boolean
}) {
  return (
    <div className="gf-listbar">
      <span className="gf-count-label">
        {pending
          ? t('search.searching')
          : t(remaining === 1 ? 'items.one' : 'items.count', { n: remaining })}
      </span>
      {/* At the top, arrivals are held rather than pushing the newest row down.
          This is how they are asked for; anywhere else the reader gets them by
          coming back to the top, which is why the control only appears here. */}
      {heldCount > 0 && atTop
        ? (
          <button
            type="button"
            className="gf-newitems"
            title={t('list.newHint')}
            onClick={onRelease}
          >
            {t('list.newItems', { n: heldCount })}
          </button>
        )
        : null}
    </div>
  )
}

function Skeleton({ height, digest, label }: { height: number; digest: boolean; label: string }) {
  return (
    <div className="gf-skel" role="status" aria-label={label}>
      {Array.from({ length: SKELETON_ROWS }, function (_, i) {
        return (
          <div key={i} className="gf-skel-row" style={{ height: height }}>
            <div className="gf-skel-line" style={{ width: '62%' }} />
            <div className="gf-skel-line" style={{ width: '34%' }} />
            {digest ? <div className="gf-skel-line" style={{ width: '88%' }} /> : null}
          </div>
        )
      })}
    </div>
  )
}

/**
 * What an empty list is empty of, in the reader's words, with the control that
 * leaves the view that is empty. "Nothing here." covered four different
 * situations and never named the one the reader was in.
 * @param state - the reader's snapshot.
 * @param pending - whether a query is still being answered.
 * @param controller - its commands, for the way out.
 * @param t - the translate seat.
 * @returns the title, the sentence, and the action the pane shows.
 */
function emptyViewOf(state: ClientState, pending: boolean, controller: Controller, t: Translate): EmptyView {
  if (pending) return { title: t('search.searching') }
  if (!state.feeds.length) return { title: t('empty.noFeedsTitle'), hint: t('empty.noFeedsHint') }
  const query = state.query.trim()
  if (query) {
    return {
      title: t('empty.searchTitle', { q: query }),
      action: (
        <Button variant="ghost" size="sm" onClick={function () { controller.scope.setQuery('') }}>
          {t('empty.clearSearch')}
        </Button>
      ),
    }
  }
  if (state.filter === 'starred') {
    return {
      title: t('empty.starredTitle'),
      hint: t('empty.starredHint'),
      action: (
        <Button variant="ghost" size="sm" onClick={function () { controller.scope.setFilter('all') }}>
          {t('empty.showAll')}
        </Button>
      ),
    }
  }
  if (state.filter === 'unread') {
    return {
      title: t('empty.unreadTitle'),
      hint: t('empty.unreadHint'),
      action: (
        <Button variant="ghost" size="sm" onClick={function () { controller.scope.setFilter('all') }}>
          {t('empty.showAll')}
        </Button>
      ),
    }
  }
  return {
    title: t('empty.noItems'),
    action: (
      <Button
        variant="ghost"
        size="sm"
        onClick={function () { void controller.git.runAction('fetch') }}
      >
        {t('action.fetch')}
      </Button>
    ),
  }
}

export function placeholderOf({ state, count, paneClass, header, t, rowH, digest, pending, controller }: {
  state: ClientState
  count: number
  paneClass: string
  header: ReactNode
  t: Translate
  rowH: number
  digest: boolean
  /** The Host has not answered the query in the box yet. */
  pending: boolean
  controller: Controller
}): ReactNode | null {
  if (state.status === 'loading' && !state.items.length) {
    return <ListPlaceholder className={paneClass} header={header} t={t} rowH={rowH} digest={digest} loading />
  }
  if (state.status === 'error' && !state.items.length) {
    return (
      <ListPlaceholder
        className={paneClass}
        header={header}
        t={t}
        rowH={rowH}
        digest={digest}
        empty={{ hint: state.error || t('status.error') }}
      />
    )
  }
  if (count) return null
  return (
    <ListPlaceholder
      className={paneClass}
      header={header}
      t={t}
      rowH={rowH}
      digest={digest}
      empty={emptyViewOf(state, pending, controller, t)}
    />
  )
}
