/** The compact reader that lives in the right Sidebar. */

import { useRef, useState } from '../react.js'
import type { ReactNode, RefObject } from '../react.js'
import {
  Button,
  IconBranchOutlineRegular,
  IconDownloadOutlineRegular,
  IconEllipsisOutlineRegular,
  IconRefreshOutlineRegular,
  MenuSurface,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Chevron } from '../icons.js'
import { useKeyboard, useMount, useOutsideClose, usePopoverFocus } from '../dom-hooks.js'
import type { ClientState, GitfeedRailProps } from '../types.js'
import type { Controller } from '../types.js'
import type { Translate } from '../locales.js'
import { FeedRail } from './FeedRail.js'
import { ItemList } from './ItemList.js'
import { IconButton } from './Controls.js'
import { FilterTabs, SearchBox } from './filter-bar-parts.js'
import { ErrorState } from './Placeholders.js'
import { DisplayPrefs } from './DisplayPrefs.js'
import { jobOf, RefreshState } from './Status.js'
import { jobWords } from '../job-words.js'
import { Toasts } from './Toasts.js'

function RailMenu({ state, controller, t, onClose, anchorRef }: {
  state: ClientState
  controller: Controller
  t: Translate
  onClose: () => void
  /** The ⋯ that opened it: pressing it is a toggle, not a click outside. */
  anchorRef: RefObject<HTMLElement | null>
}) {
  const ref = useRef<HTMLDivElement>(null)
  useOutsideClose(ref, true, onClose, anchorRef)
  usePopoverFocus(ref, true)
  /** One action in the panel: its glyph, its verb, and what disables it. */
  function actionRow(icon: ReactNode, label: string, disabled: boolean, run: () => void) {
    // The row carries the icon and the label together: the shared button lays
    // its own children out, and a full-width row is what keeps the verbs in
    // the same column as the section labels they belong to.
    return (
      <Button
        variant="ghost"
        size="sm"
        className="gf-menubtn"
        disabled={disabled}
        onClick={function () { onClose(); run() }}
      >
        <span className="gf-menu-row">
          {icon}
          <span>{label}</span>
        </span>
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
        <IconDownloadOutlineRegular size={14} />,
        t('action.pull'),
        state.busy.pull || !state.allowGit || !state.git || !state.git.repo,
        function () { void controller.git.runAction('pull') },
      )}
      {actionRow(
        <IconBranchOutlineRegular size={14} />,
        t('action.sync'),
        state.busy.sync || !state.allowGit || !state.git || !state.git.repo,
        function () { void controller.git.runAction('sync') },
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
 * The list, with the open article in its own flow under its row.
 *
 * The rail is the same reader with less room, so it draws the same list: the
 * container only has to be the box the scroller fills. Nothing here splits the
 * Surface in two — an article opens where its row is, and closing it leaves the
 * rows around it where they were.
 */
function RailBody({ state, controller, t }: {
  state: ClientState
  controller: Controller
  t: Translate
}) {
  return (
    <div className="gf-rail-body">
      <ItemList state={state} controller={controller} t={t} />
    </div>
  )
}

/**
 * The rail's two bars: the source it is showing with the two jobs beside it,
 * then the filters and the search. Two rows because this tab is narrow — the
 * trigger owns the first, the view controls share the second.
 * @param props - the snapshot, its commands, and the state of the popovers.
 */
function RailBar({ state, controller, t, searchRef, feedsOpen, menuOpen, onToggleFeeds, onToggleMenu, feedTriggerRef, moreRef }: {
  state: ClientState
  controller: Controller
  t: Translate
  searchRef: RefObject<HTMLInputElement | null>
  feedsOpen: boolean
  menuOpen: boolean
  onToggleFeeds: () => void
  onToggleMenu: () => void
  /** The two openers, so a press on one is not read as a click outside. */
  feedTriggerRef: RefObject<HTMLButtonElement | null>
  moreRef: RefObject<HTMLSpanElement | null>
}) {
  const feedLabel = state.feedId ? controller.feeds.feedTitle(state.feedId) : t('feed.all')
  const fetchRunning = !!jobOf(state, 'fetch')?.running
  return (
    <>
      <div className="gf-rail-bar">
        <button
          type="button"
          className="gf-feed-trigger"
          ref={feedTriggerRef}
          aria-haspopup="dialog"
          aria-expanded={feedsOpen}
          onClick={onToggleFeeds}
        >
          <span className="name">{feedLabel}</span>
          <Chevron open={feedsOpen} />
        </button>
        <IconButton
          icon={<IconRefreshOutlineRegular size={16} />}
          label={fetchRunning ? t('status.running') : t('action.fetchHint')}
          spin={fetchRunning}
          disabled={state.busy.fetch || fetchRunning}
          onClick={function () { void controller.git.runAction('fetch') }}
        />
        <span className="gf-rail-more" ref={moreRef}>
          <IconButton
            icon={<IconEllipsisOutlineRegular size={16} />}
            label={t('action.more')}
            hasPopup="dialog"
            expanded={menuOpen}
            onClick={onToggleMenu}
          />
        </span>
      </div>
      <div className="gf-rail-bar2">
        <FilterTabs filter={state.filter} controller={controller} t={t} compact />
        <SearchBox controller={controller} t={t} value={state.query} inputRef={searchRef} compact />
        <RefreshState state={state} t={t} />
      </div>
    </>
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
  // The two openers: their presses toggle a panel, they are not a click away.
  const feedTriggerRef = useRef<HTMLButtonElement>(null)
  const moreRef = useRef<HTMLSpanElement>(null)
  const [feedsOpen, setFeedsOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  // Always one hook call: the host that provides the tab hook is optional, but
  // the call cannot be. A fallback hook keeps the order fixed either way.
  const tabInfo = (typeof useTabInfo === 'function' ? useTabInfo : useNoTabInfo)()
  const visible = !tabInfo || !tabInfo.tab || tabInfo.tab.visible
  useMount(controller)
  useKeyboard(controller, searchRef, rootRef, visible)
  usePopoverFocus(feedsRef, feedsOpen)
  useOutsideClose(feedsRef, feedsOpen, function () { setFeedsOpen(false) }, feedTriggerRef)

  return (
    <div
      className="gf gf-railpage"
      ref={rootRef}
    >
      <RailBar
        state={state}
        controller={controller}
        t={t}
        searchRef={searchRef}
        feedsOpen={feedsOpen}
        menuOpen={menuOpen}
        onToggleFeeds={function () { setFeedsOpen(!feedsOpen); setMenuOpen(false) }}
        onToggleMenu={function () { setMenuOpen(!menuOpen); setFeedsOpen(false) }}
        feedTriggerRef={feedTriggerRef}
        moreRef={moreRef}
      />
      {state.loadError
        ? <div className="gf-banner">{t('status.banner', { error: state.loadError })}</div>
        : null}
      {state.status === 'error' && !state.items.length
        ? <ErrorState state={state} controller={controller} t={t} />
        : (
          <RailBody state={state} controller={controller} t={t} />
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
            anchorRef={moreRef}
          />
        )
        : null}
      <Toasts toast={state.toast} controller={controller} t={t} />
    </div>
  )
}
