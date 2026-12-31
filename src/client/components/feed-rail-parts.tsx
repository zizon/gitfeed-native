import { useEffect, useRef, useState } from '../react.js'
import {
  Button,
  DisclosureRow,
  IconCheckOutlineRegular,
  IconCloseOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconPlusOutlineRegular,
  IconUploadOutlineRegular,
  IconWarningOutlineRegular,
  Input,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { IconFolder } from '../icons.js'
import { useConfirmRow } from '../dom-hooks.js'
import { FolderMenu } from './FolderMenu.js'
import type { MoveForm } from './FeedRail.js'
import type { ClientState, Controller } from '../types.js'
import type { Feed } from '../../shared/types.js'
import type { Translate } from '../locales.js'
import { IconButton } from './Controls.js'

export function FixedRows({ state, t, total, addOpen, onAll, onToggleAdd, onImport }: {
  state: ClientState
  t: Translate
  total: number
  addOpen: boolean
  onAll: () => void
  onToggleAdd: () => void
  onImport: () => void
}) {
  return (
    <>
      <div className={`gf-feed${state.feedId || state.folder ? '' : ' on'}`}>
        <button type="button" className="gf-feed-main" onClick={onAll}>
          <span className="name">{t('feed.all')}</span>
        </button>
        <span className="count">{total ? String(total) : ''}</span>
      </div>
      <div className="gf-feed gf-addbtn">
        <button type="button" className="gf-feed-main" onClick={onToggleAdd} aria-expanded={addOpen}>
          <IconPlusOutlineRegular size={14} />
          <span className="name">{t('action.addFeed')}</span>
        </button>
      </div>
      <div className="gf-feed gf-addbtn">
        <button type="button" className="gf-feed-main" onClick={onImport}>
          <IconUploadOutlineRegular size={14} />
          <span className="name">{t('action.importExport')}</span>
        </button>
      </div>
    </>
  )
}

export function RailHead({ compact, t, controller }: {
  compact?: boolean
  t: Translate
  controller: Controller
}) {
  return (
    <div className="gf-rail-head">
      <span className="gf-rail-title">{t('rail.guideTitle')}</span>
      {/* The list folds from its own corner. The compact rail lives inside the
          Sidebar's own popover, where the page's panels are not its business,
          so it carries no fold control. */}
      {compact
        ? null
        : (
          <IconButton
            icon={<IconPanelLeftOutlineRegular size={16} />}
            label={t('action.collapseSources')}
            size={20}
            onClick={function () { controller.prefs.setRailHidden(true) }}
          />
        )}
    </div>
  )
}

export function AddFeedForm({ controller, t, listId, busy, onDone }: {
  controller: Controller
  t: Translate
  listId: string
  busy: boolean
  onDone: () => void
}) {
  const [url, setUrl] = useState('')
  const [folder, setFolder] = useState('')

  async function submit(event: { preventDefault: () => void }) {
    event.preventDefault()
    const value = url.trim()
    if (!value) return
    const ok = await controller.feeds.addFeed(value, folder)
    if (!ok) return
    setUrl('')
    setFolder('')
    onDone()
  }

  return (
    <form className="gf-addform" onSubmit={function (event) { void submit(event) }}>
      <Input
        className="gf-addinput"
        type="url"
        value={url}
        required
        placeholder="https://example.com/feed.xml"
        aria-label={t('action.addFeed')}
        autoComplete="off"
        spellCheck={false}
        onChange={function (event: { target: { value: string } }) { setUrl(event.target.value) }}
      />
      <Input
        className="gf-addinput"
        type="text"
        value={folder}
        placeholder={t('pref.folder')}
        aria-label={t('pref.folder')}
        list={listId}
        autoComplete="off"
        onChange={function (event: { target: { value: string } }) { setFolder(event.target.value) }}
      />
      <div className="gf-addrow">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          {t('action.cancel')}
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          {busy ? t('action.adding') : t('action.add')}
        </Button>
      </div>
    </form>
  )
}

function ConfirmRow({ feed, busy, t, onConfirm, onCancel }: {
  feed: Feed
  busy: boolean
  t: Translate
  onConfirm: () => void
  onCancel: () => void
}) {
  // The ✕ that armed this was replaced by the row, so its label is how the
  // keyboard finds it again; Escape belongs to the confirm, not to the reader.
  const confirm = useConfirmRow(`${t('action.remove')}: ${feed.title}`, true, onCancel)
  return (
    <div className="gf-feed gf-confirm" ref={confirm.rowRef} onKeyDown={confirm.onKeyDown}>
      <span className="name">{t('confirm.unsubscribe')}</span>
      <Button variant="ghost" size="sm" className="gf-danger" disabled={busy} onClick={onConfirm}>
        {t('action.remove')}
      </Button>
      <Button variant="ghost" size="sm" className="gf-confirm-cancel" onClick={onCancel}>
        {t('action.cancel')}
      </Button>
    </div>
  )
}

function MoveForm({ feed, value, busy, t, onChange, onSubmit, onCancel }: {
  feed: Feed
  value: string
  busy: boolean
  t: Translate
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
}) {
  const nameRef = useRef<HTMLInputElement>(null)
  /** The field the reader is typing a folder name into holds the keyboard. */
  useEffect(function () {
    nameRef.current?.focus()
  }, [])

  return (
    <form className="gf-moveform" onSubmit={function (event) { event.preventDefault(); onSubmit() }}>
      <span className="gf-moveform-name" title={feed.title}>
        {t('action.newFolderTitle', { name: feed.title })}
      </span>
      <Input
        ref={nameRef}
        className="gf-addinput"
        type="text"
        value={value}
        placeholder={t('pref.folder')}
        aria-label={t('action.newFolder')}
        autoComplete="off"
        spellCheck={false}
        onChange={function (event: { target: { value: string } }) { onChange(event.target.value) }}
      />
      <div className="gf-addrow">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t('action.cancel')}
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={busy || !value.trim()}>
          {t('action.move')}
        </Button>
      </div>
    </form>
  )
}

function FeedActions({ feed, count, t, controller, folders, onCreating, onNewFolder, onRemove }: {
  feed: Feed
  count: number
  t: Translate
  controller: Controller
  folders: readonly string[]
  onCreating: (next: MoveForm | null) => void
  onNewFolder: (id: string) => void
  onRemove: (id: string) => void
}) {
  return (
    <span className="gf-rail-actions">
      <FolderMenu
        folder={feed.folder}
        folders={folders}
        label={t('action.moveFolder')}
        t={t}
        allowNew
        onMove={function (name) {
          onCreating(null)
          void controller.feeds.setFeedFolder(feed.id, name)
        }}
        onNew={function () { onNewFolder(feed.id) }}
        trigger={function (picker) {
          return (
            <IconButton
              icon={<IconFolder size={14} />}
              label={`${t('action.moveFolder')}: ${feed.title}`}
              size={24}
              hasPopup="menu"
              expanded={picker.open}
              onClick={picker.toggle}
            />
          )
        }}
      />
      {count ? (
        <IconButton
          icon={<IconCheckOutlineRegular size={14} />}
          label={`${t('action.markSource')}: ${feed.title}`}
          size={24}
          className="gf-rail-check"
          onClick={function () { controller.marks.markFeed(feed.id) }}
        />
      ) : null}
      <IconButton
        icon={<IconCloseOutlineRegular size={14} />}
        label={`${t('action.remove')}: ${feed.title}`}
        size={24}
        className="gf-rail-x"
        onClick={function () { onCreating(null); onRemove(feed.id) }}
      />
    </span>
  )
}

/**
 * What one row of the rail needs from the rail.
 *
 * The row asks a question ("unsubscribe this one?") and offers a folder field;
 * both are the rail's state, and the answers are the rail's commands. They
 * travelled as twelve separate props through two components, under names that
 * disagreed with each other — the row's `pending` was the folder's
 * `pendingRemove`, and `onRemove` asked while `onConfirmRemove` removed. One
 * object, one name per thing.
 */
export interface RailRowPorts {
  t: Translate
  controller: Controller
  busy: Record<string, boolean>
  folders: readonly string[]
  /** The feed whose name is asking to be unsubscribed, or null. */
  pending: string | null
  /** The feed whose folder field is open, with the value typed so far. */
  moving: MoveForm | null
  onPick: (id: string) => void
  /** Ask the pending-removal question about one feed. */
  onAsk: (id: string) => void
  /** Withdraw it, or the one on screen. */
  onCancel: () => void
  /** Answer it: unsubscribe. */
  onRemove: (id: string) => void
  onMoving: (next: MoveForm | null) => void
  onMove: (id: string, folder: string) => void
  onNewFolder: (id: string) => void
}

function FeedRow({ feed, count, selected, rail }: {
  feed: Feed
  count: number
  selected: boolean
  rail: RailRowPorts
}) {
  const { t, controller, busy, folders, pending, moving } = rail
  const nameRef = useRef<HTMLInputElement>(null)
  /** The field the reader is typing a folder name into holds the keyboard. */
  useEffect(function () {
    if (moving && moving.id === feed.id) nameRef.current?.focus()
  }, [moving, feed.id])

  if (pending === feed.id) {
    return (
      <ConfirmRow
        feed={feed}
        busy={busy.remove}
        t={t}
        onConfirm={function () { rail.onRemove(feed.id) }}
        onCancel={rail.onCancel}
      />
    )
  }

  if (moving && moving.id === feed.id) {
    return (
      <MoveForm
        feed={feed}
        value={moving.value}
        busy={busy.folder}
        t={t}
        onChange={function (value) { rail.onMoving({ id: feed.id, value: value }) }}
        onSubmit={function () { rail.onMove(feed.id, moving.value) }}
        onCancel={function () { rail.onMoving(null) }}
      />
    )
  }

  return (
    <div className={`gf-feed${selected ? ' on' : ''}${feed.error ? ' error' : ''}`}>
      <FeedMain feed={feed} reason={feed.error ? t('toast.failed', { error: feed.error }) : null} onPick={rail.onPick} />
      <span className="count">{count ? String(count) : ''}</span>
      <FeedActions
        feed={feed}
        count={count}
        t={t}
        controller={controller}
        folders={folders}
        onCreating={rail.onMoving}
        onNewFolder={rail.onNewFolder}
        onRemove={rail.onAsk}
      />
    </div>
  )
}

/**
 * A feed's name, and the reason it last failed under it: the row has to say
 * what happened without a hover, because the hand that reaches for the row's
 * actions would otherwise replace the only note of it with an action tooltip.
 * When the line is ellipsized, its own tooltip gives the whole reason; a
 * native title would paint under the action bubble instead of waiting its turn.
 */
function FeedMain({ feed, reason, onPick }: {
  feed: Feed
  reason: string | null
  onPick: (id: string) => void
}) {
  return (
    <button
      type="button"
      className="gf-feed-main"
      title={reason === null ? (feed.url || '') : undefined}
      onClick={function () { onPick(feed.id) }}
    >
      <span className="gf-feed-text">
        <span className="name">{feed.title}</span>
        {reason === null
          ? null
          : (
            <Tooltip label={reason} side="bottom" delayMs={300} maxWidth={320} portal onlyWhenClipped>
              <span className="gf-feed-error">
                <IconWarningOutlineRegular size={12} />
                <span className="gf-feed-error-text">{reason}</span>
              </span>
            </Tooltip>
          )}
      </span>
    </button>
  )
}

export function FolderBlock({ name, unread, open, feeds, counts, selected, currentFolder, rail }: {
  name: string
  unread: number
  open: boolean
  feeds: readonly Feed[]
  counts: Map<string, number>
  selected: string | null
  currentFolder: string | null
  rail: RailRowPorts
}) {
  const { t, controller } = rail
  return (
    <DisclosureRow
      className={`gf-folder${currentFolder === name ? ' on' : ''}`}
      icon={<IconFolder size={14} />}
      title={name}
      open={open}
      expandable
      expandOnRowClick
      rowClassName="gf-folder-row"
      titleClassName="gf-folder-title"
      onToggle={function () { controller.prefs.setFolderOpen(name, !open) }}
      headerAccessory={unread
        ? (
          <>
            <IconButton
              icon={<IconCheckOutlineRegular size={14} />}
              label={`${t('action.markFolder')}: ${name}`}
              size={24}
              className="gf-rail-check"
              onClick={function () { controller.marks.markFolder(name) }}
            />
            <span className="count">{String(unread)}</span>
          </>
        )
        : null}
    >
      {open ? feeds.map(function (feed) {
        return (
          <FeedRow
            key={feed.id}
            feed={feed}
            count={counts.get(feed.id) || 0}
            selected={selected === feed.id}
            rail={rail}
          />
        )
      }) : null}
    </DisclosureRow>
  )
}
