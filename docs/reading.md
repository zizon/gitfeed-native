# Reading

What the page does, how the list stays still while it is being read, the order
the sources are drawn in, and the design language the page is built from. The
review that designed the list's model is
[`history/list-state-2026-11-13.md`](history/list-state-2026-11-13.md); the wire
behind its updates is [`state-stream.md`](state-stream.md).

## The page

The native page follows the Harness theme, including light/dark/auto. It does
not carry its own theme setting.

- **Filters**: Unread / All / Starred.
- **Search** over title, summary, and feed title, answered by the Host.
- **Feeds**: folders from the OPML import, collapsible; unread counts; a source
  whose last fetch failed turns red and prints why under its name (for example
  `Failed: HTTP 429`), so the reason is readable without hovering, and the line
  shows its whole message in a tooltip when it is ellipsized. One "Add feed" row
  opens the form. A feed row's actions — move it to another folder, mark it
  read, unsubscribe — take the count's place in the row while the pointer or
  the keyboard is on it, so the name and the failure line shorten with an
  ellipsis before the glyphs instead of running under them; a device with no
  hover keeps the actions in view. Unsubscribe is destructive only under its own
  glyph, and asks in place before it removes the subscription; that confirm
  takes the keyboard while it is up, so `Esc` cancels it instead of closing the
  page behind it. A feed that failed stays listed even with nothing unread, and
  so does its folder: a broken source is the one thing the reader has to be
  able to see. An unsubscribe is a statement about future updates: the articles
  the source already delivered stay in both stores, and because the list draws
  only the sources that are followed, the section leaves the list while its rows
  stay on disk. Subscribing again brings them back with their read marks. That
  row is the only unsubscribe entry.
- **Importing and exporting**: below **Add feed**, **Import / export…** opens the
  app's own dialog. It asks in order — a numbered **Choose an OPML file** step with
  a drop target and a browse button, then **What should it do?** as two described
  cards, **Merge** (recommended) and **Replace** — and the primary action is
  disabled with the words **Choose a file first** until there is one, rather than
  a grey button with no reason. **Merge** adds what is new and takes the folders
  the file carries, keeping the subscriptions it does not mention; **Replace**
  makes the file the whole list, and the sources it does not mention stop being
  followed — their articles stay in the archive, out of the list. The toast
  reports what changed, and a document with no feed outlines is
  refused rather than applied, so a wrong file cannot empty the list; the dialog
  states how many subscriptions the picked file leaves out, and **Replace** takes
  a second press that names that number before it applies. The sources that are
  new are fetched in the background, so their first items arrive without a
  **Refresh**. The same dialog's **Export** row downloads the
  list as `gitfeed-subscriptions.opml` — a copy, not a backup: a custom feed
  travels as its URL, so the script behind it stays in the data repository.
- **Moving a feed**: the folder control on a feed row opens a picker of the
  folders already in use — the current one is marked and cannot be picked
  again — so a move is one click and lands in a folder that exists.
  `New folder…` is its own row and swaps the feed's row for a field to name one.
  Nothing is re-fetched: the entry keeps its id, URL, title, and custom-feed
  declaration, so only the tree above it changes. The picker opens from three
  controls, one per place a source is in front of you: the feed row, the source
  section header next to `Unsubscribe` (the same grammar its other source
  actions use), and the article's action row — which is the only one reachable
  while reading in the Sidebar, where the list and its header sit behind the
  article.
- **List**: one line per item, grouped by folder or source on request. A
  section header sticks to the top while its section is in view and carries
  that section's actions — `Mark {n} read`, plus `Move` and `Unsubscribe` when
  the section is a source. Its title is a control of its own: pressing it opens
  that whole group under **All**, so a folder shows every feed under it, read
  and unread, and a source shows all of its own rows. **All items** in the Feeds
  list and `Esc` both leave that view. Rows are virtualized at fixed heights.
  A row that is marked read leaves the Unread list at once, whatever marked it.
  The rows scrolling reads are already above the window when they go, and the
  viewport is anchored to the row under its top edge, so the list does not move
  as they leave. The one row a filter may not take away is the open article's:
  the block is drawn under it, so it stays listed until the piece closes, and
  then it goes the way any read row does. A feed or folder that was on screen
  stays in the Feeds list for the same reason the open row does: the reader is
  looking at it.
  An empty list says what it is empty of and offers the way out: *All caught up*
  with **Show all**, *No matches for “…”* with **Clear search**, *No feeds yet*
  pointing at the Feeds list, *No items yet* with **Refresh**. While the Host is
  answering a query the list says **Searching…** rather than claiming a result
  it does not have. The marking capsule counts the whole library, so under
  Starred — the one filter the library's unread rows are not all in — it says
  **Mark everything read** instead of reading as "mark these".
- **Read on scroll**: a row counts as read once it has been on screen for a
  moment and the viewport has moved off it, so a fling or a scrollbar drag
  leaves everything it skipped unread. The list scrolls one screen past its
  last row — an end screen that says so — so the rows it closes with leave the
  viewport and are read like the rest.
- **Starring**: the star sits on the row itself, so an item can be kept without
  opening it; it holds its space and appears on the row the pointer or the
  keyboard is on, and a starred row shows it outright. Under the Starred filter
  the star *is* membership, so unstarring there drops the row at once.
- **Article**: sanitized feed HTML (element allowlist, `href`/`src`/`alt`/
  `title` only, http(s)/mailto URLs only), move its source to a folder, star,
  mark unread, copy its link, open original. An image in the body opens at size
  in the app's lightbox rather than leaving the reader, and an image that fails
  to load is dropped instead of leaving its frame.
  It opens in the list's own flow, under its row, and the rows continue below
  it, so moving on is simply scrolling on. One bar carries its source and its
  actions: it stays at the top of the scroll while the piece is read, and moves
  to the foot once the end is in view, so the row exists once and is always
  where the reader is. It keeps its own row at the foot, so moving there never
  covers the last line; while an article is open the list's own section heads
  stop sticking, because the top edge belongs to the article's bar. `Esc`
  closes it, and so does scrolling the whole piece past either edge of the
  window: a block the reader can no longer see is not a piece being read, and
  what it would otherwise leave behind is a read row held in the list above
  them. Nothing is marked read on the way out.
- **Two groups in the top bar**, separated where the object changes.
  **Refresh** reads the feeds — it fetches every subscription now, and the
  refresh age beside the branch is how stale that is. **Pull** and **Sync
  reads** move the git-backed archive: Pull takes the data root's commits from
  its remote (items another machine fetched and marks it made), Sync reads
  commits this machine's marks and pushes them. Their tooltips say the object
  in words: `Fetch every feed now`, `Download items and read state from the
  remote`, `Commit and push your read state`. Pull and Sync reads are disabled
  when the plugin `allowGit` switch is false, or when the data root is a local
  copy with no git repository; the rail menu then shows why. The rail has no
  room for a labelled bar, so its refresh button and its ⋯ menu carry the same
  split: Refresh first, and Pull/Sync reads under **Read state**.
  The status line carries the branch, its state, and the refresh cadence; a
  failed push says so there too, while a healthy one stays a rail-menu fact. The
  rail's marker is when the last run happened (`updated 4m`).
- **Display preferences**: four switches — hide feeds with nothing unread, mark
  read on scroll, show the digest line in the list, and order the rail and
  grouped list by what the reader reads (see below) or by name — and a
  none/folder/source grouping row. The source list also folds from the panel
  toggle in its header (folded, the toggle waits on the 32px spine). The toggle
  is the page's, not the app's, but it speaks the app's language: the same panel
  glyph as the sidebar's own, and its label says which way it goes.
  The fold's easing comes from the theme's own motion tokens; dragging the
  divider is never eased, and `prefers-reduced-motion` turns the animation off.
  The panel ends with the keys, which is the one place the reader can learn them.
  Per-browser, in one `localStorage` snapshot (`gitfeed.prefs`) held by the
  shared store engine; the values in `config.json` are the defaults.
- **Keyboard**: `j`/`k` move and open the row they land on, `m` toggle read, `s` star, `o` open original,
  `/` search, `u` unread, `a` all, `Esc` close article then clear search/feed.
  A dialog owns them while it is up: the import dialog, the image lightbox, and
  the reader's own panels — the display preferences and the rail's menu — take
  the letters as soon as one of their controls has the focus, and `Esc` closes
  the dialog rather than the page behind it. Those panels are still not modal:
  the list behind them keeps answering the pointer, so a switch shows what it
  does at once. Bulk marking is deliberately not on a key.
  Because `j`/`k` open the row, moving through a list is reading it: the row they
  land on is fetched, shown and marked read. A change of scope — filter, source,
  folder section, search — closes the open piece, since it is no longer part of
  the list; a refresh of the same scope keeps it.

The source list's width, the collapsed source list, and open folders are
remembered per browser; which article is open is not.

## A list that does not move

A refresh lands while someone is reading, so the list is built to absorb one.
An open article is added to the list's flow under its row rather than in place of
it, in both surfaces: the rows above it keep their offset, the rows below move
down by what the block took, and the scroller keeps its place. The block reports
its own height — an image that lands later re-measures it — so the rows after it
are placed from what the article actually took.

Closing takes the block back out of the flow and gives exactly the part of it
that sat above the viewport edge back out of the scroll offset, so the reader
stays on the rows they were looking at. And a close is not a scroll: the rows it
carries past the edge are not timed, so nothing is marked read on the way out.

The list closes the block itself once the reader has scrolled all of it past
either edge. A piece off the window is not a piece being read, and it is also
what keeps its row listed whatever the filter says: left open behind them, the
reader carries a read row in the list that only a scroll back or a change of
view would roll out, and every rebuild after that is placed with the block in
the flow. Closing on the way out is the same close the control and `Esc` make —
compensated out of the offset, so the rows on screen stay where they were — and
the row then leaves the way any read row does.

Three things follow from "nothing moves under the pointer". The header counts
what the view **has** rather than what the list happens to hold: it is counted
from the archive, so it is already right in the frame a read row leaves in. A
mark burst does not reload the state behind it — the reader already holds the
change it sent, and the rows rebuild from that change rather than from a
refetch that rebuilt the digest text under the pointer several times a second
while scrolling. And a refresh holds its new rows back while a surface shows a
list: the count says they are there, and the bar offers them. An empty list has
no spot to protect, so its arrivals land at once.

- **Sections hold one order.** Grouped sections follow the rail's order over
  sources (below) instead of being re-ranked by item count. Ranking by size
  meant that every fetch, and every read mark under the Unread filter, could
  move the section being read somewhere else; the order now changes only when
  the surface loads, so a section that grows or shrinks stays where it is.
- **The viewport is anchored to a row.** When the list is rebuilt under a live
  viewport, the list is put back on the entry that was under its top edge —
  from the entries the last paint drew and the scroll offset the scroll handler
  recorded, before paint — so the text being read does not slide down the
  screen. If that entry is gone, the nearest entry that survived keeps the
  place the edge had.
- **A rebuild under an open piece keeps the reader inside it.** The entry under
  the edge is then the piece itself, and an anchor rule that measured the list
  without it would put the row after the block at the edge — the foot of a long
  article. Only a close is paid for out of the offset that way. A piece whose
  block has not been measured yet is likewise not judged off screen: the
  estimate a first frame draws from is not a position.
- **A filter is a new list.** Switching between Unread, All, and Starred (or
  changing the search, the source, the open folder section, or the grouping)
  starts that list at its own top instead of anchoring a row from the one being
  left. The new list can hold
  fewer rows than the old one — a filter change while reading empties it, a
  source change narrows it — and anchoring to a row the shorter list does not
  reach would land the band past its end, on the gap before the end screen, with
  nothing in it. The same change closes the open piece: the row it hung off is
  not in the new list, and keeping its block would put a piece the reader did
  not choose at the top of a list it does not belong to.
- **Arrivals wait for the reader.** A fetch brings rows older than the newest
  ones on screen — feeds that were quiet for an hour deliver an hour's worth —
  so a new row lands *inside* the band being read, not only at its top, and
  inserting it pushes every row below it down. The fade meant to soften that
  read as the page blinking. Held rows are counted but not listed, at the top
  as much as in the middle; the bar says how many there are and offers them as
  `N new`. They also land when the reader leaves the top and comes back,
  changes the scope, or asks for a refresh/pull/sync. A released row fades in
  where it belongs (`gf-row-in`), and a quiet poll changes nothing. The first
  frame a surface receives — a page load, a reconnect — is a baseline, not a
  change to hold back.
- **The band is derived, never stored.** A painted frame draws the entries it
  was handed at the scroll offset it was handed, and a rebuild is applied
  before paint, so the list never shows one frame of the list it replaced. The
  browser's own scroll anchoring is off for the list, so there is exactly one
  owner of the scroll position. See the
  [list model review](history/list-state-2026-11-13.md).
- **Ties are broken by id**, on the Host (`compareItems`), so two items that
  share a timestamp cannot swap places between reloads.

## The order of the sources

The rail and a grouped list draw one order: the sources the reader actually
reads first, then everything else by name. Alphabetical order costs time on
every visit — the top of a 377-subscription rail is whichever names sort first,
punctuation and digits before A, not the sources the reader opens — and the
reader's own acts are the only honest evidence of which is which.

Two acts count. **Opening a row** (clicking it, or moving to it with `j`/`k`) is
the reader reading that article; **starring one** is the reader saying so on
purpose, and weighs as three opens. The read mark deliberately does not count:
scrolling past the band and bulk marking saturate it, so every source ends up
equally read and the marks that were a choice cannot be told apart from traffic.

An act weighs half as much a month later, and a source needs half an open to keep
a place in the ranked part — about one article opened in the last month. Under
that bar it is not ranked at all: it returns to the name order, among the sources
the reader has never opened, rather than sinking below them. An untried source is
never buried; it is simply not preferred. A folder takes the place of its best
source, so the top of the rail is where the reading is.

The order is settled when the surface loads (a page load, a reconnect). Reading a
source does not re-rank the rail under the pointer, for the same reason a fetch
does not re-rank the sections: a list must not move while it is being used. What
the reader reads now is what the next load draws. The Display preferences carry
the switch — **Order sources by what you read**, on by default; it re-applies the
order of the current load rather than re-learning it, and with no acts logged it
draws exactly the alphabetical list it always did.

The acts live in `data/interest.ndjson`: append-only, committed with the read
state, pulled with it, so another machine draws the same order. The first read of
a root from before the log seeds it from the stars the archive already holds —
the one explicit interest that was recorded before there was anywhere to record
it. Nothing else is inferred: an act is a row that was opened or starred, never
a guess about why the reader did not open it.

## Design language

The reader is built from the Harness client's own components, not a private
copy of them: the Client bundle requires
`@deepseek-ai/dsh-client-ui-primitives` from the shared module table and marks
it external, so the page gets the same buttons, inputs, menus, switches,
toasts, and icons the rest of the GUI renders, plus any theme change that
reaches them. Its own sheet covers only the surfaces kept custom below.

- **Adopted**: `Button` for the toolbar and inline actions, including the
  square icon-only size the row and pane controls use, `SegmentedTabs` for the
  page's filter row (the list is the panel its tabs name), `Pill` for the
  rail's compact filter chips and the group-by chips, `Input` for search and
  the add-feed form, `Menu` for the marking scope, `MenuItemButton`,
  `MenuSurface` for the preferences popover and the rail menu, `Switch` for the
  display prefs, `Tooltip` for the actions whose labels the page bar drops when
  it is narrow, `Toast` for transient banners with an inline **Undo**, `Modal`
  for the subscriptions dialog, `ImageLightbox` for a body image opened at
  size, `DisclosureRow` for the folder heads, `StateDot` for what the scheduler
  jobs are doing, `useClipboardCopy` for the article's link, and the product
  `Icon*` set for the chevrons, checks, close, copy, refresh, plus, ellipsis,
  and open-original glyphs. The keyboard arbitration asks `isBehindModal` and
  `modalSelector` whether a dialog owns the keys before the page takes them,
  `focusWithoutRing` hands focus to the spine when the source list folds, and
  the popovers use it to take focus into themselves and give it back.
- **Kept custom, deliberately**: feed and item rows, the section header (sticky
  in flow, re-rendered as a pinned bar when its own row is above the mounted
  band), and the float that follows the list's scroll edge — the atom set has no
  list-row or floating-bar primitive, so these are a small token-styled sheet
  rather than copies of a shared control. The RSS mark, the star, and the unread
  dot are artwork the theme does not carry.
- **Tokens**: hover and selected fills use
  `--dsw-alias-interactive-bg-*`, text uses `--dsw-alias-label-*`, hairline
  dividers are `0.5px` of `--dsw-alias-border-l*`, radii come from
  `--dsw-radius-*`, and floating surfaces use
  `--dsw-alias-button-floating-fill` with `--dsw-elevation-panel`. The blue
  accent is `--dsw-alias-brand-primary-new-colorprimary-new-color`;
  `--dsw-alias-brand-primary` is the near-black/near-white fill colour.

The article's prose is the theme's markdown ladder rather than a copy of it —
`--dsw-font-markdown-base` for the body, `--dsw-font-markdown-code` and
`-code-block` for code — so the reader's text-size setting reaches it, and the
measure is `40em` (about 80 characters at the default) rather than the pane's
width. Motion uses the theme's `--ds-transition-duration*` and
`--ds-ease-in-out` rather than literal times, and `prefers-reduced-motion` turns
the section fade, the row entrance, the fold and the spinners off.

Toasts are the shared banner, so they appear centred at the top of the page
and carry one action; Undo is the action rather than a link in a stack.

Where the reader's chrome still departs from the app's page bar — its action
sizes, label collapse, and tooltips — is recorded with the reasons in
[the UI audit of 2026-11-09](history/ui-audit-2026-11-09.md), written before
the controls moved onto the app's atoms.
