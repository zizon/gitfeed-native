/** State and controller shapes shared by the reader components. */

import type { Feed, GroupBy, GitInfo, Item, ReaderPrefs, ScheduleJobInfo } from '../shared/types.js'
import type { Translate } from './locales.js'

export type Filter = 'unread' | 'all' | 'starred'
export type Status = 'idle' | 'loading' | 'ready' | 'error'

export interface Toast {
  text: string
  error: boolean
  at: number
  /** The toast carries an undo for the mark that produced it. */
  undo?: boolean
}

/**
 * What the data root answered: the archive, the marks, the repository facts,
 * and how the last load went. The transport half of the snapshot.
 */
export interface ReaderData {
  status: Status
  error: string | null
  loadError: string | null
  loadedOnce: boolean
  items: Item[]
  byId: Map<string, Item>
  /** Version of the item model these rows came from; marks do not move it. */
  itemsVersion: string | null
  /** Rows that arrived while the reader was open, so their first paint fades. */
  fresh: Set<string>
  read: Set<string>
  starred: Set<string>
  feeds: Feed[]
  feedMap: Map<string, Feed>
  /**
   * The sources the reader actually reads, scored by the Host when this load
   * began. The order is settled here and never recomputed: a rail that re-ranks
   * itself as the reader reads is the list that moves under the pointer.
   */
  ranks: Map<string, number>
  reader: ReaderPrefs
  git: GitInfo | null
  schedule: ScheduleJobInfo[]
  version: string | null
  repo: string
  allowGit: boolean
}

/** What the reader is looking at, and what the surface is doing while it looks. */
export interface ReaderUi {
  filter: Filter
  query: string
  /**
   * The ids the Host matched, filed with the query they answer: a set that
   * described an older query is not an answer to the one in the box, and the
   * list draws nothing for a query that has no answer yet. The body text is the
   * Host's to search; the reader filters by these ids.
   */
  searchIds: { query: string; ids: Set<string> } | null
  feedId: string | null
  current: string | null
  groupBy: GroupBy | null
  hideEmpty: boolean | null
  markOnScroll: boolean | null
  showDigest: boolean | null
  /** Order sources by what the reader reads; null means the default (on). */
  interestOrder: boolean | null
  folderOpen: Record<string, boolean>
  railW: number
  /** Whether the source list is collapsed; its width is kept for when it isn't. */
  railHidden: boolean
  listEpoch: number
  busy: Record<string, boolean>
  toast: Toast | null
}

/** The published snapshot both halves merge into: what a surface reads. */
export type ClientState = ReaderData & ReaderUi

/** The list's viewport bookkeeping: its rows, and the keeps that hold them. */
export interface ControllerList {
  getList(): Item[]
  /** How many rows the current view has, counted from the archive. */
  countInView(): number
  /** How many rows a refresh is holding back until the reader asks for them. */
  heldCount(): number
  /**
   * Say whether the surface with this id is showing a list with rows. A refresh
   * lands its rows on a list that has none, and holds them for one that has rows
   * the reader is looking at.
   */
  setHold(surface: string, value: boolean): void
  /** Let go of rows a section the reader finished was holding on screen. */
  releaseSticky(ids: string[]): void
  /**
   * Let go of rows a scroll left behind.
   * @returns whether that rebuilt the list, so the caller can leave the rest of
   *   its decisions to the pass the rebuild runs.
   */
  trimSticky(ids: string[]): boolean
  /**
   * Let the arrivals a refresh held back land.
   * @returns whether that rebuilt the list.
   */
  releaseHeld(): boolean
  /**
   * The height the piece opened on one row reported, when its block has been
   * measured. The list places the rows after the article from it, so it outlives
   * the render that measured it.
   */
  articleHeight(id: string): number | undefined
  /** File a measure against its row. */
  setArticleHeight(id: string, height: number): void
}

/** What the reader does with a row: open it, mark it, move through it. */
export interface ControllerReading {
  /**
   * Mark rows; resolves when the Host has the flush, rejects when it did not.
   * @param ids - item ids.
   * @param value - target read state.
   * @param [keepList] - keep the rows listed until the scope changes.
   */
  mark(ids: string[], value: boolean, keepList?: boolean): Promise<void>
  /** Open a row's article, or close it with null. */
  select(id: string | null): void
  /** Close the open article; says whether one was open. */
  closeArticle(): boolean
  /** Move the selection by rows; the list reveals it. */
  move(offset: number): void
  toggleRead(): void
  /** Star or unstar one item; the open article when no id is given. */
  toggleStar(id?: string): void
  openCurrent(): void
  /** Esc: close the article, then clear the query, then the source. */
  escape(): void
}

/** Bulk marking, by the scope the reader points at. */
export interface ControllerMarks {
  markAll(): void
  markEverything(): void
  markGroup(key: string): void
  markFeed(feedId: string): void
  markFolder(folder: string): void
  /** Take back the last explicit scope mark. */
  undoMark(): void
}

/** What the list is showing: the filter, the query, the source. */
export interface ControllerScope {
  selectFeed(id: string | null): void
  setFilter(filter: Filter): void
  setQuery(query: string): void
}

/** The display preferences the reader chooses, stored per browser. */
export interface ControllerPrefs {
  setGroupBy(value: string): void
  setHideEmpty(value: boolean): void
  setMarkOnScroll(value: boolean): void
  setShowDigest(value: boolean): void
  setInterestOrder(value: boolean): void
  setFolderOpen(name: string, open: boolean): void
  /** The source list's width, as its divider's drag writes it. */
  setRailWidth(width: number): void
  /** Collapse or show the source list; the choice is a preference. */
  setRailHidden(hidden: boolean): void
}

/** The subscriptions, and the names the surfaces draw them by. */
export interface ControllerFeeds {
  addFeed(url: string, folder: string): Promise<boolean>
  /**
   * Merge or replace the subscription list from an OPML document.
   * @param opml the document's text.
   * @param replace whether it becomes the whole list instead of merging.
   * @returns whether the Host applied it.
   */
  importOpml(opml: string, replace: boolean): Promise<boolean>
  /** Download the subscription list as an OPML file. */
  exportOpml(): Promise<boolean>
  removeFeed(id: string): Promise<boolean>
  setFeedFolder(id: string, folder: string): Promise<boolean>
  feedTitle(id: string): string
  feedFolder(id: string): string
}

/** The repository side: the git actions and the digest a row's body is cached by. */
export interface ControllerGit {
  /** Run one git action (fetch, pull, sync) and settle when the Host has. */
  runAction(name: string): Promise<void>
  /** Replace the stream; the reader holds no state request to make. */
  reconnect(): void
  digest(item: Item): string
}

/**
 * The reader's command surface, grouped by what each part acts on.
 *
 * It is one object with named parts rather than forty-odd peers: a call says
 * what it is about (`controller.list.trimSticky`), and a new command has an
 * obvious home instead of joining a flat list that nothing describes.
 */
export interface Controller {
  get(): ClientState
  /**
   * The published snapshot the renderer binds into a `useReader(selector)`
   * prop; a reader never writes through it.
   */
  reader: ReaderSource
  /** Clear the transient banner, called when the shared toast has finished. */
  dismissToast(): void
  mount(): void
  unmount(): void
  dispose(): void
  list: ControllerList
  reading: ControllerReading
  marks: ControllerMarks
  scope: ControllerScope
  prefs: ControllerPrefs
  feeds: ControllerFeeds
  git: ControllerGit
}

/** What each marking scope would touch, shown in the mark-read menu. */
export interface MarkCounts {
  /** Unread rows in the list as filtered, searched, and scoped right now. */
  results: number
  /** Unread items of the selected source. */
  source: number
  /** Unread items of the selected source's folder. */
  folder: number
  folderName: string | null
  /** Unread items in the whole reader. */
  all: number
}

/** One marking target the floating bar can switch to as the reader scrolls. */
export interface MarkScope {
  kind: 'all' | 'results'
  label: string
  n: number
}

/** The selector hook the renderer synthesizes from the registration's hooks. */
export type ReaderHook = <S>(selector: (state: ClientState) => S) => S

/** The bare snapshot source a registration publishes for that hook. */
export interface ReaderSource {
  getSnapshot(): ClientState
  subscribe(listener: () => void): () => void
}

export interface SlotProps {
  controller: Controller
  t: Translate
}

export type GitfeedPageProps = SlotProps & { useReader: ReaderHook }

export interface GitfeedRailProps extends SlotProps {
  useReader: ReaderHook
  useTabInfo?: () => { tab?: { visible?: boolean } } | null
}

export interface HeaderButtonProps {
  open: () => void
  t: Translate
}

export interface IconProps {
  size?: number
}

export interface FeedRailProps extends SlotProps {
  state: ClientState
  compact?: boolean
  onPick?: () => void
}

export interface ItemListProps extends SlotProps {
  state: ClientState
}

export interface ArticleProps extends SlotProps {
  state: ClientState
}
