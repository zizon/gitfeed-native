/**
 * The reader's command surface: what the reader is looking at, the derivations
 * over it, and the commands a surface calls. The requests themselves live in
 * transport.ts; this file owns the published state both halves read.
 *
 * The state has two halves — the archive and repository facts a load brings in,
 * and what the reader is looking at — published as one snapshot. Every write
 * names the half it moves, so a transport change cannot rewrite the view by
 * accident.
 */

import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { Feed, GroupBy, Item } from '../shared/types.js'
import type { Translate } from './locales.js'
import {
  feedFolder,
  feedTitle,
  groupKey,
  countInViewOf,
  listOf,
} from './derive.js'
import type { ReaderView } from './derive.js'
import { RAIL_MAX, RAIL_MIN } from './constants.js'
import { createPrefsCommands } from './prefs-commands.js'
import { messageOf } from '../shared/errors.js'
import type { Prefs, PrefsStore } from './prefs.js'
import { createTransport } from './transport.js'
import type { Transport } from './transport.js'
import type {
  ClientState,
  Controller,
  Filter,
  ReaderData,
  ReaderSource,
  ReaderUi,
} from './types.js'
import { clamp, digestText } from './util.js'

/** The archive and repository facts a surface starts from, before any load. */
function initialData(): ReaderData {
  return {
    status: 'idle',
    error: null,
    loadError: null,
    loadedOnce: false,
    items: [],
    byId: new Map(),
    itemsVersion: null,
    fresh: new Set(),
    read: new Set(),
    starred: new Set(),
    feeds: [],
    feedMap: new Map(),
    ranks: new Map(),
    reader: { hideEmptyFeeds: true, markReadOnScroll: true, groupBy: 'none' },
    git: null,
    schedule: [],
    version: null,
    repo: '',
    allowGit: true,
  }
}

/**
 * The viewing state the stored preferences start, validated on the way in: the
 * snapshot crosses a file boundary, so nothing is trusted from its type.
 */
function initialUi(saved: Prefs, groupBy: GroupBy | null, railHidden: boolean): ReaderUi {
  return {
    filter: 'unread',
    query: '',
    searchIds: null,
    feedId: null,
    folder: null,
    current: null,
    groupBy: groupBy,
    hideEmpty: saved.hideEmpty,
    markOnScroll: saved.markOnScroll,
    showDigest: saved.showDigest,
    interestOrder: saved.interestOrder,
    folderOpen: saved.folderOpen,
    railW: clamp(saved.railW, RAIL_MIN, RAIL_MAX),
    railHidden: railHidden,
    listEpoch: 0,
    busy: {},
    toast: null,
  }
}

/** What the controller keeps between calls: the published halves and its caches. */
interface ControllerRecord {
  t: Translate
  prefs: PrefsStore
  data: ReaderData
  ui: ReaderUi
  store: ReturnType<typeof createSnapshotStore<ClientState>>
  /** The published snapshot; the renderer binds it, nothing writes through it. */
  reader: ReaderSource
  digestCache: Map<string, string>
  listCache: { key: string | null; items: Item[] }
  toastTimer: ReturnType<typeof setTimeout> | null
  /** The last explicit scope mark, so a too-wide action can be taken back. */
  lastScopeMark: string[] | null
  /** Which query the Host is answering, and how to cancel it. */
  searchSeq: number
  searchAbort: AbortController | null
  /** Rows whose body is being read, so an article opening twice reads it once. */
  bodyRequests: Set<string>
  /** The height each open article's block last reported, by row. */
  articleHeights: Map<string, number>
  /** Whether a surface is showing a list it wants held still. */
  /** Which mounted lists are showing rows: a surface that unmounts drops out. */
  hold: Set<string>
  attentionSent: Set<string>
  transport: Transport
}

export function createController(t: Translate, prefs: PrefsStore): Controller {
  const saved = prefs.getSnapshot()
  // Persisted JSON crosses a file boundary, so the grouping is re-validated on
  // the way in instead of trusted from the snapshot's type.
  const savedGroupBy: GroupBy | null = saved.groupBy === 'none' || saved.groupBy === 'folder' || saved.groupBy === 'feed'
    ? saved.groupBy
    : null
  // Likewise for a panel that had no preference when the snapshot was written:
  // a stored value that is not a boolean means the reader never hid it.
  const savedRailHidden = (saved.railHidden as boolean | undefined) === true
  const data = initialData()
  const ui = initialUi(saved, savedGroupBy, savedRailHidden)
  const store = createSnapshotStore<ClientState>(Object.assign({}, data, ui))
  const record: ControllerRecord = {
    t: t,
    prefs: prefs,
    data: data,
    ui: ui,
    store: store,
    reader: store,
    digestCache: new Map<string, string>(),
    listCache: { key: null, items: [] },
    toastTimer: null,
    lastScopeMark: null,
    searchSeq: 0,
    searchAbort: null,
    bodyRequests: new Set<string>(),
    articleHeights: new Map<string, number>(),
    hold: new Set<string>(),
    attentionSent: new Set<string>(),
    transport: null as unknown as Transport,
  }
  record.transport = createTransport({
    read: function () { return { data: record.data, ui: record.ui } },
    setData: function (patch) { setData(record, patch) },
    setUi: function (patch) { setUi(record, patch) },
    commit: function (dataPatch, uiPatch) { commit(record, dataPatch, uiPatch) },
    setBusy: function (key, value) { setBusy(record, key, value) },
    toast: function (text, error, undo) { toast(record, text, error, undo) },
    titleOf: function (feedId) { return feedTitleOf(record, feedId) },
    hold: function () { return holdNow(record) },
    refilter: function () { refilter(record) },
    refetchBody: function (id) { refetchBody(record, id) },
    resetText: function () { resetText(record) },
    t: t,
  })
  return apiOf(record)
}

/** Whether a refresh should hold its rows: a list is on screen to protect. */
function holdNow(rec: ControllerRecord): boolean {
  // A list with nothing on screen has no position to protect. The set can
  // outlive the list that filled it — a scroll to the end, then the filter
  // emptying it — and no scroll pass would clear it, because an empty list
  // renders no viewport.
  return rec.hold.size > 0 && getList(rec).length > 0
}

/** The model moved under a query: ask again for the text the reader left in the box. */
function refilter(rec: ControllerRecord): void {
  const needle = rec.ui.query.trim()
  if (!needle) return
  searchFor(rec, needle)
}

/** The article is showing a row that arrived as a digest: read its body again. */
function refetchBody(rec: ControllerRecord, id: string): void {
  rec.bodyRequests.delete(id)
  ensureBody(rec, id)
}

/** A new item model invalidates the body text this surface has read. */
function resetText(rec: ControllerRecord): void {
  rec.bodyRequests.clear()
}

/** The controller surface, built once the record and the transport exist. */
/**
 * The controller's surface, grouped by what each part acts on.
 *
 * One flat object of forty-odd methods read as one thing, and nothing said which
 * of them belong together: `releaseHeld` and `setRailWidth` were neighbours. The
 * groups are the nouns — the list's viewport bookkeeping, reading, marking,
 * scope, display preferences, sources, and the repository — so a call says what
 * it is about, and a new method has an obvious home instead of joining a list.
 */
function apiOf(rec: ControllerRecord): Controller {
  const list: Controller['list'] = {
    getList: function () { return getList(rec) },
    countInView: function () { return countInView(rec) },
    heldCount: function () { return heldCount(rec) },
    setHold: function (surface, value) { setHold(rec, surface, value) },
    releaseHeld: function () { return releaseHeld(rec) },
    // The article's own measurement, kept where a remount cannot drop it: the
    // list is what places the rows after the piece, so a piece that has answered
    // once answers for the rest of the session.
    articleHeight: function (id) { return rec.articleHeights.get(id) },
    setArticleHeight: function (id, height) { rec.articleHeights.set(id, height) },
  }
  const reading: Controller['reading'] = {
    mark: function (ids, value) { return mark(rec, ids, value) },
    select: function (id) { select(rec, id) },
    closeArticle: function () { return closeArticle(rec) },
    move: function (offset) { move(rec, offset) },
    toggleRead: function () { toggleRead(rec) },
    toggleStar: function (id) { toggleStar(rec, id) },
    openCurrent: function () { openCurrent(rec) },
    escape: function () { escape(rec) },
  }
  const marks: Controller['marks'] = {
    markAll: function () { markAll(rec) },
    markEverything: function () { markEverything(rec) },
    markGroup: function (key) { markGroup(rec, key) },
    markFeed: function (feedId) { markFeed(rec, feedId) },
    markFolder: function (folder) { markFolder(rec, folder) },
    undoMark: function () { undoMark(rec) },
  }
  const scope: Controller['scope'] = {
    selectFeed: function (id) { selectFeed(rec, id) },
    openGroup: function (groupBy, key) { openGroup(rec, groupBy, key) },
    setFilter: function (filter) { setFilter(rec, filter) },
    setQuery: function (query) { setQuery(rec, query) },
  }
  const prefs = createPrefsCommands({
    update: function (mutate) { rec.prefs.update(mutate) },
    snapshot: function () { return rec.prefs.getSnapshot() },
    publish: function (ui) { setUi(rec, ui) },
  })
  const feeds: Controller['feeds'] = {
    addFeed: function (url, folder) { return rec.transport.addFeed(url, folder) },
    importOpml: function (opml, replace) { return rec.transport.importOpml(opml, replace) },
    exportOpml: function () { return rec.transport.exportOpml() },
    removeFeed: function (id) { return rec.transport.removeFeed(id) },
    setFeedFolder: function (id, folder) { return rec.transport.setFeedFolder(id, folder) },
    feedTitle: function (id) { return feedTitleOf(rec, id) },
    feedFolder: function (id) { return feedFolderOf(rec, id) },
  }
  const git: Controller['git'] = {
    runAction: function (name) { return rec.transport.runAction(name) },
    reconnect: function () { rec.transport.reconnect() },
    digest: function (item) { return digestOf(rec, item) },
  }
  return {
    get: function () { return get(rec) },
    reader: rec.store,
    dismissToast: function () { dismissToast(rec) },
    mount: function () { mount(rec) },
    unmount: function () { unmount(rec) },
    dispose: function () { dispose(rec) },
    list: list,
    reading: reading,
    marks: marks,
    scope: scope,
    prefs: prefs,
    feeds: feeds,
    git: git,
  }
}

// Persisted JSON crosses a file boundary, so the grouping is re-validated on
// the way in instead of trusted from the snapshot's type.
// Likewise for a panel that had no preference when the snapshot was written:
// a stored value that is not a boolean means the reader never hid it.

function get(rec: ControllerRecord): ClientState {
  return rec.reader.getSnapshot()
}

/**
   * Publish one consistent snapshot. Both halves merge in the same step, so a
   * change that moves both — a load that also drops the selection — never
   * renders the intermediate one.
   * @param dataPatch - archive, marks, or repository facts that moved.
   * @param uiPatch - viewing state that moved.
   */
function commit(rec: ControllerRecord, dataPatch: Partial<ReaderData> | null, uiPatch: Partial<ReaderUi> | null): void {
  if (dataPatch) rec.data = Object.assign({}, rec.data, dataPatch)
  if (uiPatch) rec.ui = Object.assign({}, rec.ui, uiPatch)
  // A folder scope names a group the reader opened. When its last source has
  // left the folder, the group is gone: drop the scope instead of leaving an
  // empty view with no section left to click.
  if (rec.ui.folder && dataPatch && dataPatch.feeds) {
    const folder = rec.ui.folder
    const uncategorized = rec.t('feed.uncategorized')
    const remains = rec.data.feeds.some(function (feed) {
      return (feed.folder || uncategorized) === folder
    })
    if (!remains) rec.ui = Object.assign({}, rec.ui, { folder: null })
  }
  rec.store.set(Object.assign({}, rec.data, rec.ui))
}

/** Publish a change the transport made to the archive or the repository. */
function setData(rec: ControllerRecord, patch: Partial<ReaderData>): void {
  commit(rec, patch, null)
}

/** Publish a change the reader made to what it is looking at. */
function setUi(rec: ControllerRecord, patch: Partial<ReaderUi>): void {
  commit(rec, null, patch)
}


function setBusy(rec: ControllerRecord, key: string, value: boolean): void {
  const busy = Object.assign({}, rec.ui.busy)
  if (value) busy[key] = true
  else Reflect.deleteProperty(busy, key)
  setUi(rec, { busy: busy })
}

function toast(rec: ControllerRecord, text: string, error?: boolean, undo?: boolean): void {
  if (rec.toastTimer) clearTimeout(rec.toastTimer)
  setUi(rec, { toast: { text: text, error: !!error, at: Date.now(), undo: !!undo } })
  // An undoable mark stays on screen long enough to be taken back.
  rec.toastTimer = setTimeout(function () {
    rec.toastTimer = null
    setUi(rec, { toast: null })
  }, error || undo ? 8000 : 3500)
}

/** Dismiss the banner early, e.g. once the shared toast has faded out. */
function dismissToast(rec: ControllerRecord): void {
  if (rec.toastTimer) {
    clearTimeout(rec.toastTimer)
    rec.toastTimer = null
  }
  if (rec.ui.toast) setUi(rec, { toast: null })
}

/** The list's inputs, gathered from the snapshot the reader publishes. */
function view(rec: ControllerRecord): ReaderView {
  return {
    items: rec.data.items,
    read: rec.data.read,
    starred: rec.data.starred,
    filter: rec.ui.filter,
    query: rec.ui.query,
    searchIds: rec.ui.searchIds,
    feedId: rec.ui.feedId,
    folder: rec.ui.folder,
    feeds: rec.data.feedMap,
    uncategorized: rec.t('feed.uncategorized'),
    // The open article is the one row a filter is not allowed to take away: the
    // block is drawn under it, and a piece must not lose the row it hangs off.
    current: rec.ui.current,
    heldArrivals: rec.transport.held,
  }
}

function getList(rec: ControllerRecord): Item[] {
  // The epoch covers every rebuild the rows can see: a new item model, a
  // changed read/star set, or a fresh answer from the Host's search. The
  // state version is not part of the key, because it also moves for git and
  // schedule polling, and rebuilding the rows for those would hand the list
  // a fresh array on every quiet refresh.
  const key = [
    rec.ui.filter, rec.ui.query, rec.ui.feedId || '', rec.ui.folder || '', rec.ui.listEpoch, rec.ui.current || '',
    feedsKey(rec.data.feeds, rec.t('feed.uncategorized')),
    // The keeps and the held arrivals decide which rows are listed, and neither
    // is published: the transport's stamp is what makes a change to them move
    // the key. Without it, a release or an arrival landed in the list only
    // because some other writer happened to bump the epoch.
    rec.transport.rowStamp(),
  ].join('\u0000')
  if (rec.listCache.key !== key) {
    rec.listCache = { key: key, items: listOf(view(rec)) }
  }
  return rec.listCache.items
}

/** The source facts a folder scope reads: each source, and where it groups. */
function feedsKey(feeds: readonly Feed[], uncategorized: string): string {
  return feeds.map(function (feed) {
    return `${feed.id}\u0001${feed.title}\u0001${feed.folder || uncategorized}`
  }).join('\u0002')
}

/**
   * Ask the Host for the rows the query matches. The bodies are the Host's:
   * the reader carries what the list draws, not what it searches.
   * @param needle - the trimmed query.
   */
function searchFor(rec: ControllerRecord, needle: string): void {
  const seq = ++rec.searchSeq
  if (rec.searchAbort) rec.searchAbort.abort()
  const controller = new AbortController()
  rec.searchAbort = controller
  rec.transport.search(needle, controller.signal).then(function (ids) {
    // A newer query was typed while this one was answered.
    if (seq !== rec.searchSeq || controller.signal.aborted) return
    if (rec.ui.query.trim() !== needle) return
    setUi(rec, { searchIds: { query: needle, ids: new Set(ids) } })
    bumpList(rec)
  }).catch(function (err: unknown) {
    // A cancelled query says nothing: the reader already moved on.
    if (seq !== rec.searchSeq || controller.signal.aborted) return
    toast(rec, rec.t('toast.failed', { error: messageOf(err) }), true)
    setUi(rec, { searchIds: { query: needle, ids: new Set<string>() } })
    bumpList(rec)
  })
}

function digestOf(rec: ControllerRecord, item: Item): string {
  // The summary is the only input the digest has, so it is the key: a body that
  // arrives for the open article replaces the summary in place, and a length is
  // not a content — two summaries of the same size would serve each other's
  // text. The strings are the ones the items already hold, so the map costs its
  // entries, not copies of the bodies.
  const key = item.summary || ''
  let text = rec.digestCache.get(key)
  if (text === undefined) {
    text = digestText(item.summary)
    if (rec.digestCache.size > 4000) rec.digestCache.clear()
    rec.digestCache.set(key, text)
  }
  return text
}

function feedTitleOf(rec: ControllerRecord, id: string): string {
  return feedTitle(rec.data.feedMap, id)
}

function feedFolderOf(rec: ControllerRecord, id: string): string {
  return feedFolder(rec.data.feedMap, id, rec.t('feed.uncategorized'))
}

function groupKeyOf(rec: ControllerRecord, item: Item): string {
  const groupBy = rec.ui.groupBy || rec.data.reader.groupBy || 'none'
  return groupKey(item, groupBy, rec.data.feedMap, rec.t('feed.uncategorized'))
}

/**
   * Mark items read or unread.
   *
   * A read row leaves the Unread list at once, whatever marked it: a row the
   * scroll read is above the viewport by then, and the anchor holds the row
   * under its edge, so the list does not move. The open article is the one
   * exception, and it is not an exception to the mark: `listOf` keeps its row
   * because the block is drawn under it, not because the mark asked to.
   * @param ids item ids.
   * @param value target state.
   */
function mark(rec: ControllerRecord, ids: string[], value: boolean): Promise<void> {
  const clean = (Array.isArray(ids) ? ids : []).filter(function (id) {
    return typeof id === 'string' && id.length > 0 && id.length < 64
  })
  if (!clean.length) return Promise.resolve()
  const request = rec.transport.mark(clean, value)
  // The transport already reconnected and told the reader what failed; most
  // callers are event handlers that never look at this promise.
  request.catch(function () { /* reported by the transport */ })
  return request
}

/**
   * A scope change ends the reading context: waiting arrivals land, and a piece
   * that is no longer part of the list closes instead of hanging off a row the
   * new scope does not hold. A rebuild of the same scope never comes through
   * here, which is what keeps an open piece across a refresh.
   * @param rec - the controller's record.
   */
function scopeChanged(rec: ControllerRecord): void {
  rec.transport.releaseHeld()
  closeArticle(rec)
}

/**
   * Let a refresh's held arrivals land, rebuilding the list when that adds
   * rows. The list calls this once the viewport is back at the top, where new
   * rows are what the reader expects to find.
   */
function releaseHeld(rec: ControllerRecord): boolean {
  if (!rec.transport.releaseHeld()) return false
  bumpList(rec)
  return true
}

/**
   * Tell the transport whether a surface is showing a list it wants held
   * still, which is any list with rows on it.
   * @param value - whether a list with rows is on screen.
   */
/**
 * Say whether one surface is showing a list with rows on it.
 *
 * The page and the Sidebar tab mount the same list on one controller, so a
 * single flag was last-writer-wins: a Sidebar list that was empty — or filtered
 * to nothing — cleared the hold the page was relying on, and a refresh landed
 * rows under the page's reader. A surface that goes away takes its entry with
 * it, which is also what keeps the flag from outliving the list that set it.
 * @param rec - the controller's record.
 * @param surface - the mounting surface's id.
 * @param value - whether that surface is showing rows.
 */
function setHold(rec: ControllerRecord, surface: string, value: boolean): void {
  if (value) rec.hold.add(surface)
  else rec.hold.delete(surface)
}

/** How many rows a refresh is holding back until the reader asks for them. */
function heldCount(rec: ControllerRecord): number {
  return rec.transport.held.size
}

/**
   * Rows the current view has, counted from the archive instead of from the
   * list, so a row a refresh is holding still counts as something to read.
   */
function countInView(rec: ControllerRecord): number {
  return countInViewOf({
    items: rec.data.items,
    read: rec.data.read,
    starred: rec.data.starred,
    filter: rec.ui.filter,
    query: rec.ui.query,
    searchIds: rec.ui.searchIds,
    feedId: rec.ui.feedId,
    folder: rec.ui.folder,
    feeds: rec.data.feedMap,
    uncategorized: rec.t('feed.uncategorized'),
    current: rec.ui.current,
  })
}

function bumpList(rec: ControllerRecord) {
  setUi(rec, { listEpoch: rec.ui.listEpoch + 1 })
}

/**
   * Read the body of a row the wire only carried a digest of. The list draws a
   * digest and the text filter is the Host's, so the one body worth reading is
   * the one the reader is about to read.
   * @param id - the row the article is opening.
   */
function ensureBody(rec: ControllerRecord, id: string): void {
  const item = rec.data.byId.get(id)
  if (!item || !item.bodyChars || item.bodyChars <= item.summary.length) return
  if (rec.bodyRequests.has(id)) return
  rec.bodyRequests.add(id)
  // The answer describes the model it was asked for: a model that moved while
  // it was in flight carries its own row, and an older body would replace it.
  const asked = rec.data.itemsVersion
  rec.transport.body(id).then(function (full) {
    rec.bodyRequests.delete(id)
    if (!full) return
    if (rec.data.itemsVersion !== asked) return
    const before = rec.data
    if (!before.byId.has(id)) return
    const row = Object.assign({}, full)
    Reflect.deleteProperty(row, 'bodyChars')
    const byId = new Map(before.byId)
    byId.set(id, row)
    const items = before.items.map(function (item) { return item.id === id ? row : item })
    // No list epoch: the digest is unchanged, and rebuilding the rows under
    // the pointer to lengthen one body in the article is a reflow for nothing.
    setData(rec, { items: items, byId: byId })
  }).catch(function (err: unknown) {
    rec.bodyRequests.delete(id)
    toast(rec, rec.t('toast.failed', { error: messageOf(err) }), true)
  })
}

/**
   * The acts already told to the Host, so a j/k sweep through a list logs each
   * row once rather than once per visit.
   */

/**
   * Tell the Host which rows the reader is actually reading. Opening a row and
   * starring one are the two signals the source order is built from; a read
   * mark is not one, because scrolling and bulk marking saturate it.
   * @param kind - `open` for a selected row, `star` for an explicit one.
   * @param id - the row.
   */
function recordAttention(rec: ControllerRecord, kind: 'open' | 'star', id: string): void {
  const item = rec.data.byId.get(id)
  if (!item) return
  const key = `${kind}\u0000${id}`
  if (rec.attentionSent.has(key)) return
  rec.attentionSent.add(key)
  rec.transport.attention(kind, id, item.feed)
}

function select(rec: ControllerRecord, id: string | null): void {
  if (!id) {
    setUi(rec, { current: null })
    return
  }
  if (!rec.data.byId.has(id)) return
  setUi(rec, { current: id })
  ensureBody(rec, id)
  recordAttention(rec, 'open', id)
  if (!rec.data.read.has(id)) void mark(rec, [id], true)
}

/**
 * Close the open article, if one is open.
 * @param rec - the controller's record.
 * @returns whether there was an article to close, so a caller that has already
 *   checked can tell its own decision from a no-op republish.
 */
function closeArticle(rec: ControllerRecord): boolean {
  if (!rec.ui.current) return false
  setUi(rec, { current: null })
  return true
}

function selectFeed(rec: ControllerRecord, id: string | null): void {
  const next = id || null
  if (next !== rec.ui.feedId || rec.ui.folder !== null) scopeChanged(rec)
  setUi(rec, { feedId: next, folder: null })
}

/**
 * Open a section header's group: its own rows, read and unread. A folder keeps
 * every feed under it; a source is its own scope. Both clear the other scope.
 * @param rec - the controller's record.
 * @param groupBy - the grouping the clicked section belongs to.
 * @param key - the section's key in that grouping.
 */
function openGroup(rec: ControllerRecord, groupBy: GroupBy, key: string): void {
  if (groupBy === 'none' || !key) return
  const feedId = groupBy === 'feed' ? key : null
  const folder = groupBy === 'folder' ? key : null
  if (feedId !== rec.ui.feedId || folder !== rec.ui.folder || rec.ui.filter !== 'all') scopeChanged(rec)
  setUi(rec, { feedId: feedId, folder: folder, filter: 'all' })
}

function setFilter(rec: ControllerRecord, filter: Filter): void {
  if (filter !== rec.ui.filter) scopeChanged(rec)
  setUi(rec, { filter: filter })
}

function setQuery(rec: ControllerRecord, query: string): void {
  const next = query || ''
  if (next !== rec.ui.query) scopeChanged(rec)
  setUi(rec, { query: next })
  const needle = next.trim()
  if (needle) {
    searchFor(rec, needle)
    return
  }
  // An empty box is the whole view again, and no answer is pending for it.
  rec.searchSeq += 1
  if (rec.searchAbort) rec.searchAbort.abort()
  if (rec.ui.searchIds) setUi(rec, { searchIds: null })
}

function move(rec: ControllerRecord, offset: number): void {
  const list = getList(rec)
  if (!list.length) return
  let index = list.findIndex(function (item) { return item.id === rec.ui.current })
  if (index === -1) index = offset > 0 ? -1 : list.length
  const next = list.at(clamp(index + offset, 0, list.length - 1))
  if (next) select(rec, next.id)
}

function toggleRead(rec: ControllerRecord): void {
  const id = rec.ui.current
  if (!id) return
  const isRead = rec.data.read.has(id)
  // The mark publishes the new read set and the new list in one step, so the row
  // leaves (or comes back) in the same render, whichever direction it went.
  void mark(rec, [id], !isRead)
}

/**
   * Star or unstar one item.
   * @param [id] the row whose star was clicked; the open article when omitted.
   */
function toggleStar(rec: ControllerRecord, id?: string): void {
  const target = id || rec.ui.current
  if (!target) return
  const on = !rec.data.starred.has(target)
  const starred = new Set(rec.data.starred)
  if (on) starred.add(target)
  else starred.delete(target)
  setData(rec, { starred: starred })
  if (on) recordAttention(rec, 'star', target)
  // Under the Starred filter the star is what membership *is*, so that is
  // the one view that has to rebuild its rows; in the others the glyph
  // updates in place and the list stays where the reader left it.
  if (rec.ui.filter === 'starred') bumpList(rec)
  rec.transport.star(target, on).catch(function (err: unknown) {
    const revert = new Set(rec.data.starred)
    if (on) revert.delete(target)
    else revert.add(target)
    setData(rec, { starred: revert })
    toast(rec, rec.t('toast.failed', { error: messageOf(err) }), true)
  })
}

function openCurrent(rec: ControllerRecord): void {
  const id = rec.ui.current
  const item = id ? rec.data.byId.get(id) : undefined
  if (item && item.link && /^https?:/i.test(item.link)) {
    window.open(item.link, '_blank', 'noopener,noreferrer')
  }
}

function escape(rec: ControllerRecord): void {
  if (rec.ui.current) {
    closeArticle(rec)
    return
  }
  // Clearing the scope is a scope change like any other: the arrivals the old
  // scope held back land with it.
  if (rec.ui.query || rec.ui.feedId || rec.ui.folder) rec.transport.releaseHeld()
  rec.searchSeq += 1
  if (rec.searchAbort) rec.searchAbort.abort()
  setUi(rec, { query: '', feedId: null, folder: null, searchIds: null })
}

/**
   * Run one explicit scope mark: read rows leave the list, the toast offers to
   * take it back, and only the most recent one can be undone.
   */
function runScopeMark(rec: ControllerRecord, ids: string[]): void {
  if (!ids.length) return
  rec.lastScopeMark = ids.slice()
  void mark(rec, ids, true)
  toast(rec, rec.t('toast.marked', { n: ids.length }), false, true)
}

function markAll(rec: ControllerRecord): void {
  runScopeMark(rec, getList(rec)
    .filter(function (item) { return !rec.data.read.has(item.id) })
    .map(function (item) { return item.id }))
}

function markGroup(rec: ControllerRecord, key: string): void {
  runScopeMark(rec, getList(rec)
    .filter(function (item) { return groupKeyOf(rec, item) === key && !rec.data.read.has(item.id) })
    .map(function (item) { return item.id }))
}

/** Every unread item of one source, whatever the list filter is showing. */
function markFeed(rec: ControllerRecord, feedId: string): void {
  runScopeMark(rec, rec.data.items
    .filter(function (item) { return item.feed === feedId && !rec.data.read.has(item.id) })
    .map(function (item) { return item.id }))
}

/** Every unread item of one folder, whatever the list filter is showing. */
function markFolder(rec: ControllerRecord, folder: string): void {
  runScopeMark(rec, rec.data.items
    .filter(function (item) {
      return !rec.data.read.has(item.id) && feedFolderOf(rec, item.feed) === folder
    })
    .map(function (item) { return item.id }))
}

/** Take back the last scope mark; scroll and selection marks are not tracked. */
function undoMark(rec: ControllerRecord): void {
  const last = rec.lastScopeMark
  rec.lastScopeMark = null
  if (!last || !last.length) return
  void mark(rec, last, false)
  toast(rec, rec.t('toast.unmarked', { n: last.length }))
}

/**
   * How many unread items each marking scope would touch. The mark menu shows
   * these numbers before it acts, so a five-figure action never hides behind a
   * button that looks like the small one next to it.
   */

/** Mark every unread item in the reader, whatever the scope on screen is. */
function markEverything(rec: ControllerRecord): void {
  runScopeMark(rec, rec.data.items
    .filter(function (item) { return !rec.data.read.has(item.id) })
    .map(function (item) { return item.id }))
}

/** The mount refcount the transport polls on while any surface is on screen. */
function mount(rec: ControllerRecord): void {
  rec.transport.mount()
}

function unmount(rec: ControllerRecord): void {
  rec.transport.unmount()
}

function dispose(rec: ControllerRecord): void {
  if (rec.toastTimer) clearTimeout(rec.toastTimer)
  rec.toastTimer = null
  rec.transport.dispose()
}
