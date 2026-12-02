/** The compact reader that lives in the right Sidebar. */

import { useRef, useState } from '../react.js'
import type { CSSProperties } from '../react.js'
import {
  Button,
  IconEllipsisOutlineRegular,
  IconRefreshOutlineRegular,
  MenuSurface,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Chevron } from '../icons.js'
import { DEFAULT_LIST, LIST_MAX, LIST_MIN } from '../constants.js'
import { useElementWidth, useKeyboard, useMount, useOutsideClose, usePopoverFocus } from '../hooks.js'
import { clamp } from '../util.js'
import type { ClientState, GitfeedRailProps } from '../types.js'
import type { Controller } from '../types.js'
import type { Translate } from '../locales.js'
import { Article } from './Article.js'
import { FeedRail } from './FeedRail.js'
import { ItemList } from './ItemList.js'
import { IconButton } from './Controls.js'
import { FilterTabs, SearchBox } from './FilterBar.js'
import { ErrorState } from './Placeholders.js'
import { DisplayPrefs } from './Prefs.js'
import { jobOf, RefreshState } from './Status.js'
import { jobWords } from '../job-words.js'
import { Toasts } from './Toasts.js'

function RailMenu({ state, controller, t, onClose }: {
  state: ClientState
  controller: Controller
  t: Translate
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useOutsideClose(ref, true, onClose)
  usePopoverFocus(ref, true)
  function actionRow(label: string, disabled: boolean, run: () => void) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="gf-menubtn"
        disabled={disabled}
        onClick={function () { onClose(); run() }}
      >
        {label}
      </Button>
    )
  }
  const fetchJob = jobOf(state, 'fetch')
  const syncJob = jobOf(state, 'git')
  const fetch = jobWords(fetchJob, t)
  const sync = jobWords(syncJob, t)
  // A run in progress has no counts yet, and the previous run's figures would
  // be stale beside it, so the marker says "running" on its own.
  const fetchInfo = fetchJob
    ? [fetchJob.running ? t('status.running') : fetch.last, fetchJob.running ? '' : fetch.feeds, fetchJob.running ? '' : fetch.counts]
      .filter(Boolean).join(' · ')
    : ''
  const syncState = syncJob && syncJob.lastRunAt
    ? [sync.last, sync.verdict].filter(Boolean).join(' · ')
    : null
  return (
    /* Display preferences, the two clock rows, and the read-state actions, so
       the opener advertises a dialog and this is the dialog it opens. */
    <MenuSurface
      ref={ref}
      className="gf-popover gf-rail-menu"
      role="dialog"
      aria-modal="false"
      aria-label={t('action.more')}
    >
      <DisplayPrefs state={state} controller={controller} t={t} />
      <div className="gf-menu-sep" />
      <div className="gf-menu-label">{t('menu.refresh')}</div>
      <div className="gf-menu-info">
        {fetchJob && fetchJob.enabled ? [fetch.cadence, fetch.next].filter(Boolean).join(' · ') : t('status.autoOff')}
      </div>
      {fetchJob ? <div className="gf-menu-info">{fetchInfo}</div> : null}
      <div className="gf-menu-sep" />
      {/* The two manual actions sit under the object they move, not in a
          generic "Actions" section: this is the read-state half of the reader,
          and Refresh above is the feeds half. */}
      <div className="gf-menu-label">{t('menu.sync')}</div>
      {actionRow(
        t('action.pull'),
        state.busy.pull || !state.allowGit || !state.git || !state.git.repo,
        function () { void controller.runAction('pull') },
      )}
      {actionRow(
        t('action.sync'),
        state.busy.sync || !state.allowGit || !state.git || !state.git.repo,
        function () { void controller.runAction('sync') },
      )}
      <div className="gf-menu-info" title={syncJob?.error ?? undefined}>
        {syncJob && syncJob.enabled ? [sync.cadence, sync.next].filter(Boolean).join(' · ') : t('status.autoSyncOff')}
      </div>
      {syncState ? <div className="gf-menu-info">{syncState}</div> : null}
      <div className="gf-menu-sep" />
      <div className="gf-menu-label">{t('menu.repo')}</div>
      <div className="gf-menu-info">{state.repo || '~'}</div>
      {state.git && !state.git.repo
        ? <div className="gf-menu-info">{t('repo.hintLocal')}</div>
        : null}
    </MenuSurface>
  )
}

/**
 * The pointer handler that drags the list/article splitter.
 *
 * The list keeps at least 320px for the article, so the drag is clamped to this
 * Surface's own width, not only to the global range.
 * @param controller - the surface's commands.
 * @param start - the list width the drag began at.
 * @param total - the Surface's width.
 * @returns the pointer-down handler.
 */
function resizeHandler(controller: Controller, start: number, total: number): (event: React.PointerEvent) => void {
  return function (event) {
    event.preventDefault()
    const startX = event.clientX
    const max = Math.max(LIST_MIN, Math.min(LIST_MAX, total - 325))
    function move(moveEvent: PointerEvent) {
      controller.setWidths({ listW: clamp(start + (moveEvent.clientX - startX), LIST_MIN, max) })
    }
    function up() {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
}

/**
 * The list, and the article beside it (wide) or over it (one pane).
 *
 * The container is the same in every state on purpose. Swapping the list
 * between branches — a bare list when nothing is open, a wrapped one when an
 * article is — unmounts it, and a remounted list starts at the top: the reader
 * lost their place on every close. So the list is always this box's first child,
 * and an open article is only something added beside it or over it.
 */
function RailBody({ state, controller, t, wide, listW, total }: {
  state: ClientState
  controller: Controller
  t: Translate
  wide: boolean
  listW: number
  total: number
}) {
  return (
    <div
      className={`gf-rail-body${wide ? ' wide' : ''}${state.current ? ' split' : ''}`}
      style={{ '--gf-list': `${listW}px` } as CSSProperties}
    >
      <ItemList state={state} controller={controller} t={t} wide />
      {state.current
        ? wide
          ? (
            <>
              <div
                className="gf-splitter"
                role="separator"
                aria-orientation="vertical"
                title={t('action.resize')}
                onPointerDown={resizeHandler(controller, listW, total)}
                onDoubleClick={function () { controller.setWidths({ listW: DEFAULT_LIST }) }}
              />
              <div className="gf-wide-article">
                <Article state={state} controller={controller} t={t} />
              </div>
            </>
          )
          : (
            // One pane: the article is drawn over the list, so it carries its
            // own way back instead of the list's close button.
            <div className="gf-rail-article">
              <Article state={state} controller={controller} t={t} compact />
            </div>
          )
        : null}
    </div>
  )
}

/** The whole snapshot: the rail's bar, list, and article all read it. */
const wholeState = function (state: ClientState) { return state }

/** The rail without a tab host: the slot contract's shape, no state. */
function useNoTabInfo(): { tab?: { visible?: boolean } } | null {
  return null
}

export function GitfeedRail({ controller, t, useReader, useTabInfo }: GitfeedRailProps) {
  const state = useReader(wholeState)
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const feedsRef = useRef<HTMLDivElement>(null)
  const [feedsOpen, setFeedsOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const width = useElementWidth(rootRef)
  const wide = width >= 680
  // Always one hook call: the host that provides the tab hook is optional, but
  // the call cannot be. A fallback hook keeps the order fixed either way.
  const tabInfo = (typeof useTabInfo === 'function' ? useTabInfo : useNoTabInfo)()
  const visible = !tabInfo || !tabInfo.tab || tabInfo.tab.visible
  useMount(controller)
  useKeyboard(controller, searchRef, rootRef, visible)
  usePopoverFocus(feedsRef, feedsOpen)

  // The list keeps at least 320px for the article, so the stored width is
  // clamped to this Surface's own width instead of only to its global range.
  const wideListW = clamp(state.listW, LIST_MIN, Math.max(LIST_MIN, width - 325))

  const feedLabel = state.feedId ? controller.feedTitle(state.feedId) : t('feed.all')
  const fetchRunning = !!jobOf(state, 'fetch')?.running

  return (
    <div className="gf gf-railpage" ref={rootRef}>
      <div className="gf-rail-bar">
        <button
          type="button"
          className="gf-feed-trigger"
          aria-haspopup="dialog"
          aria-expanded={feedsOpen}
          onClick={function () { setFeedsOpen(!feedsOpen); setMenuOpen(false) }}
        >
          <span className="name">{feedLabel}</span>
          <Chevron open={feedsOpen} />
        </button>
        <IconButton
          icon={<IconRefreshOutlineRegular size={16} />}
          label={fetchRunning ? t('status.running') : t('action.fetchHint')}
          spin={fetchRunning}
          disabled={state.busy.fetch || fetchRunning}
          onClick={function () { void controller.runAction('fetch') }}
        />
        <IconButton
          icon={<IconEllipsisOutlineRegular size={16} />}
          label={t('action.more')}
          hasPopup="dialog"
          expanded={menuOpen}
          onClick={function () { setMenuOpen(!menuOpen); setFeedsOpen(false) }}
        />
      </div>
      <div className="gf-rail-bar2">
        <FilterTabs filter={state.filter} controller={controller} t={t} compact />
        <SearchBox controller={controller} t={t} value={state.query} inputRef={searchRef} compact />
        <RefreshState state={state} t={t} />
      </div>
      {state.loadError
        ? <div className="gf-banner">{t('status.banner', { error: state.loadError })}</div>
        : null}
      {state.status === 'error' && !state.items.length
        ? <ErrorState state={state} controller={controller} t={t} />
        : (
          <RailBody
            state={state}
            controller={controller}
            t={t}
            wide={wide}
            listW={wideListW}
            total={rootRef.current ? rootRef.current.clientWidth : width}
          />
        )}
      {feedsOpen
        ? (
          /* The trigger offers a dialog, so the panel it opens has to be one:
             the source list is a surface of its own, not a menu of actions. */
          <MenuSurface
            ref={feedsRef}
            className="gf-popover gf-feedpop"
            role="dialog"
            aria-modal="false"
            aria-label={t('rail.guideTitle')}
          >
            <FeedRail
              state={state}
              controller={controller}
              t={t}
              compact
              onPick={function () { setFeedsOpen(false) }}
            />
          </MenuSurface>
        )
        : null}
      {menuOpen
        ? (
          <RailMenu
            state={state}
            controller={controller}
            t={t}
            onClose={function () { setMenuOpen(false) }}
          />
        )
        : null}
      <Toasts toast={state.toast} controller={controller} t={t} />
    </div>
  )
}
