// The visible window as the DOM sees it: mount the real ItemList against a
// stand-in controller and drive the transitions the review called out — a
// refresh arriving at the top, a rebuild above a live viewport, and a batch of
// read rows released under the reader. The pure rules are in window.test.mjs;
// this is the part that only exists in the component's effects, and it is where
// the flash and the jump lived.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { domModules, esbuildBin, finish, ok, repoRoot, skip } from './harness.mjs'
import { groupedController } from './fixtures.mjs'

const esbuild = esbuildBin()
const { primitivesStub } = await import('./dom-stub.mjs')
const dom = domModules()

if (esbuild === undefined || dom === null) {
  skip('the visible window in a DOM', 'no react-dom and jsdom to render the component with')
} else {
  const { reactDir, domDir, jsdomEntry } = dom
  const out = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-list-dom-'))
  const stub = path.join(out, 'primitives.mjs')
  const bundle = path.join(out, 'list.mjs')
  try {
    // The bundle stays external to React, and the modules are linked where it
    // can resolve them: two copies of React in one page is a hook error, not a
    // render.
    mkdirSync(path.join(out, 'node_modules'), { recursive: true })
    symlinkSync(reactDir, path.join(out, 'node_modules', 'react'), 'dir')
    symlinkSync(domDir, path.join(out, 'node_modules', 'react-dom'), 'dir')
    // The atom set is the shell's: one shared stand-in, so a control behaves
    // the same here as it does in the page and confirm suites.
    writeFileSync(stub, primitivesStub())

    execFileSync(esbuild, [
      path.join(repoRoot, 'src', 'client', 'components', 'ItemList.tsx'),
      '--bundle',
      '--format=esm',
      '--platform=node',
      '--jsx=automatic',
      '--external:react',
      '--external:react/jsx-runtime',
      '--external:react-dom',
      `--alias:@deepseek-ai/dsh-client-ui-primitives/client=${stub}`,
      `--outfile=${bundle}`,
      '--log-level=warning',
    ])

    const { JSDOM } = await import(pathToFileURL(jsdomEntry).href)
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true })
    const { window } = dom
    globalThis.window = window
    globalThis.document = window.document
    // Node's own navigator is a getter on the global; React only reads the DOM.
    globalThis.HTMLElement = window.HTMLElement
    globalThis.Node = window.Node
    globalThis.Event = window.Event
    globalThis.MouseEvent = window.MouseEvent
    globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window)
    globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window)
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    }
    // The article sanitizes feed HTML through DOMParser before it renders it,
    // and this suite mounts one for the first time.
    globalThis.DOMParser = window.DOMParser
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // jsdom has no layout: every element measures zero, so the open article
    // would take no room and the list would have no flow to place the rows after
    // it from. The one element that reports a height is the article's slot, at a
    // height a feed body actually takes.
    const ARTICLE_H = 800
    // The scroller's box: jsdom reports every element as zero high, and the
    // machine is supposed to read "no box" as "no viewport", so the height is a
    // value the suite sets — six hundred while a pane is showing, zero while it
    // is hidden, which is what a `hidden` ancestor does to it.
    let VIEW_H = 600
    Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: function () {
        return this.classList && this.classList.contains('gf-scroll') ? VIEW_H : 0
      },
    })
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      const h = this.classList && this.classList.contains('gf-article-slot') ? ARTICLE_H : 0
      return {
        x: 0, y: 0, top: 0, left: 0, right: 0, bottom: h, width: 0, height: h,
        toJSON: function () { return {} },
      }
    }

    const reactModule = await import(pathToFileURL(path.join(reactDir, 'index.js')).href)
    const React = reactModule.default
    const act = reactModule.act
    const domClient = await import(pathToFileURL(path.join(domDir, 'client.js')).href)

    const createRoot = domClient.createRoot || domClient.default.createRoot

    const { ItemList } = await import(pathToFileURL(bundle).href)

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const t = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key)
    const ROW = 66

    // One controller stand-in: it owns the facts the list reads, applies what
    // the list asks for the way the transport would, and records the rest.
    function fixture(n) {
      const db = {
        items: Array.from({ length: n }, (_, i) => ({
          id: `r${i}`, feed: 'f1', title: `r${i}`, link: `https://example.com/r${i}`,
          date: new Date(Date.UTC(2026, 10, 13, 12, 0, 0) - i * 60000).toISOString(),
          author: '', summary: `<p>r${i}</p>`,
        })),
        read: new Set(),
        held: new Set(),
        fresh: new Set(),
        hold: false,
        marked: [],
        current: null,
        closes: 0,
        holds: new Set(),
      }
      // The controller caches the list by what it is made of, like the real
      // one: an unchanged render must hand the component the same array, or
      // every render would look like a rebuild to it.
      let cachedKey = null
      let cachedList = []
      const controller = groupedController({
        getList() {
          const key = db.items.length + '|' + db.items.map(function (item) { return item.id }).join(',')
            + '|' + [...db.read].sort().join(',')
            + '|' + [...db.held].sort().join(',')
            + '|' + (db.current || '')
          if (key !== cachedKey) {
            cachedKey = key
            cachedList = db.items.filter(function (item) {
              if (db.held.has(item.id)) return false
              // One keep, the open article's row: every other read row leaves.
              if (db.read.has(item.id) && item.id !== db.current) return false
              return true
            })
          }
          return cachedList
        },
        // The measure outlives the render that reported it, as it does in the
        // controller: articleHeight is what a remount starts from.
        articleHeight(id) { return db.heights ? db.heights.get(id) : undefined },
        setArticleHeight(id, height) {
          if (!db.heights) db.heights = new Map()
          db.heights.set(id, height)
        },
        heldCount() { return db.held.size },
        releaseHeld() {
          if (!db.held.size) return false
          db.held.clear()
          return true
        },
        setHold(surface, value) {
          if (value) db.holds.add(surface)
          else db.holds.delete(surface)
          db.hold = db.holds.size > 0
        },
        mark(ids, value) {
          db.marked.push({ ids, value })
          for (const id of ids) {
            if (value) db.read.add(id)
            else db.read.delete(id)
          }
        },
        select(id) { db.selected = id },
        closeArticle() {
          if (!db.current) return false
          db.current = null
          db.closes += 1
          return true
        },
        toggleStar() {},
        markGroup() {},
        removeFeed() {},
        setFeedFolder() {},
        markCounts() { return { results: 0, source: 0, folder: 0, all: 0, folderName: null } },
        countInView() {
          return db.items.filter(function (item) {
            return !db.read.has(item.id) && !db.held.has(item.id)
          }).length
        },
        digest() { return '' },
        feedTitle(id) { return id },
        feedFolder() { return 'Uncategorized' },
      })
      function state() {
        const byId = new Map(db.items.map(function (item) { return [item.id, item] }))
        return {
          status: 'ready', error: null, loadError: null, loadedOnce: true,
          items: db.items, byId: byId, itemsVersion: 'm1',
          fresh: new Set(db.fresh), read: new Set(db.read), starred: new Set(),
          feeds: [], feedMap: new Map(),
          reader: { hideEmptyFeeds: true, markReadOnScroll: true, groupBy: 'none' },
          git: null, schedule: [], version: 'v1', repo: '/tmp/gitfeed', allowGit: false,
          filter: 'unread', query: '', searchIds: null, feedId: null, current: db.current,
          groupBy: 'none', hideEmpty: null, markOnScroll: null, showDigest: true,
          folderOpen: {}, railW: 220, listH: 340, listEpoch: 1, busy: {}, toast: null,
        }
      }
      return { db, controller, state }
    }

    let root = null
    let container = null
    async function mount(env) {
      container = window.document.getElementById('root')
      root = createRoot(container)
      await act(async function () {
        root.render(React.createElement(ItemList, { state: env.state(), controller: env.controller, t: t }))
      })
      return scroller()
    }
    async function render(env) {
      await act(async function () {
        root.render(React.createElement(ItemList, { state: env.state(), controller: env.controller, t: t }))
      })
    }
    function scroller() { return container.querySelector('.gf-scroll') }
    function titles() {
      return [...container.querySelectorAll('.gf-row .t')].map(function (node) { return node.textContent })
    }
    function scrollTo(top) {
      const el = scroller()
      el.scrollTop = top
      el.dispatchEvent(new window.Event('scroll'))
    }
    /** Let the rAF pass the scroll scheduled run, and React apply what it says. */
    async function settle(env) {
      await act(async function () { await sleep(30) })
      await render(env)
      await act(async function () { await sleep(30) })
    }

    // --- the first paint starts at the top of the list ---
    const first = fixture(100)
    await mount(first)
    ok(titles()[0] === 'r0', 'the list mounts at its first row', titles().slice(0, 3))
    ok(scroller().scrollTop === 0, 'at the top of the scroll', scroller().scrollTop)
    ok(first.db.hold === true, 'and it tells the transport a list is on screen', first.db.hold)

    // --- a row holds the digest's line even when the entry has no summary ---
    // The row is a fixed three-line grid, and the star is pinned to the row's
    // top inset — on the title's line. This stand-in digests every row to
    // nothing, which is the case the live library had: a row that dropped the
    // empty line centred two lines instead and left the star 10px above its
    // own title. jsdom has no layout, so the guard is the row's shape.
    const rowCount = container.querySelectorAll('.gf-row').length
    const digestLines = container.querySelectorAll('.gf-row .gf-row-digest')
    ok(digestLines.length === rowCount, 'every row keeps its digest line, summary or not', [digestLines.length, rowCount])
    ok([...digestLines].every(function (node) { return node.textContent === '' }), 'and here the line is empty')

    // --- an arrival at the top is held, counted, and offered ---
    first.db.items.unshift({
      id: 'new0', feed: 'f1', title: 'new0', link: 'https://example.com/new0',
      date: new Date(Date.UTC(2026, 10, 13, 13, 0, 0)).toISOString(), author: '', summary: '<p>new0</p>',
    })
    first.db.held.add('new0')
    await render(first)
    ok(!titles().includes('new0'), 'a row that arrives at the top is not inserted under the reader', titles().slice(0, 3))
    ok(titles()[0] === 'r0', 'the row being read stays where it was', titles()[0])
    ok(container.querySelector('.gf-newitems') !== null, 'the bar offers the row that is waiting')
    ok(container.querySelector('.gf-newitems').textContent.includes('list.newItems'), 'and says how many', container.querySelector('.gf-newitems').textContent)

    await act(async function () {
      container.querySelector('.gf-newitems').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    first.db.fresh.add('new0')
    await render(first)
    ok(titles()[0] === 'new0', 'asking for it lands it at the top', titles().slice(0, 3))
    ok(container.querySelector('.gf-newitems') === null, 'and the offer goes away', container.querySelector('.gf-newitems'))
    ok(container.querySelector('.gf-row .t').closest('.gf-row').className.includes('gf-row-in'),
      'the released row fades in where it belongs')
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- a rebuild above the viewport keeps the row under its edge ---
    const edge = fixture(100)
    await mount(edge)
    scrollTo(700)
    await settle(edge)
    const before = titles()
    ok(before.includes('r10'), 'the band covers the row under the scroll offset', before.slice(0, 4))
    // Three rows arrive above the reader and land (they were released, or the
    // list was rebuilt by a mark): every row below them shifts down by their
    // height, and the scroll offset has to carry that.
    edge.db.items.unshift(
      { id: 'a', feed: 'f1', title: 'a', link: '', date: '2026-11-13T13:00:00.000Z', author: '', summary: '' },
      { id: 'b', feed: 'f1', title: 'b', link: '', date: '2026-11-13T12:59:00.000Z', author: '', summary: '' },
      { id: 'c', feed: 'f1', title: 'c', link: '', date: '2026-11-13T12:58:00.000Z', author: '', summary: '' },
    )
    await render(edge)
    ok(scroller().scrollTop === 700 + 3 * ROW, 'the rebuild pays for the three rows above in scroll offset', scroller().scrollTop)
    ok(titles().includes('r10'), 'so the row under the edge is still mounted', titles().slice(0, 4))
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- a row read above the edge leaves, and the edge does not move ---
    // Marking a row read takes it out of the Unread list in the same render. The
    // rebuild drops it from above the viewport, and the scroll offset has to pay
    // for the height that left, or the rows under the edge slide up the screen.
    const trimmed = fixture(100)
    await mount(trimmed)
    scrollTo(2100)
    await settle(trimmed)
    ok(titles().includes('r31'), 'the band is on the row under the edge', titles().slice(0, 5))
    trimmed.db.read.add('r20')
    await render(trimmed)
    await act(async function () { await sleep(30) })
    ok(scroller().scrollTop === 2100 - ROW, 'the offset gives back the row that left above it', scroller().scrollTop)
    ok(titles().includes('r31'), 'and the row under the edge is still the same row', titles().slice(0, 5))
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- a close pays for everything that leaves with the block ---
    // The open row is listed while its block is drawn. Scrolling the piece out
    // drops the row in the same render as the block, and the offset has to give
    // back both heights — a rule that paid only for the block would jump the
    // list by one row.
    const dropping = fixture(100)
    await mount(dropping)
    dropping.db.current = 'r10'
    dropping.db.read.add('r10')
    await render(dropping)
    await act(async function () { await sleep(30) })
    ok(scroller().scrollTop === 10 * ROW, 'the piece opens on its row', scroller().scrollTop)
    scrollTo(10 * ROW + ROW + ARTICLE_H)
    await settle(dropping)
    ok(dropping.db.closes === 1, 'scrolling the piece out closes it', dropping.db.closes)
    ok(
      scroller().scrollTop === 10 * ROW,
      'and the offset pays for the row and the block that left with it',
      scroller().scrollTop,
    )
    ok(!titles().includes('r10'), 'the row is gone from the list', titles().slice(0, 4))
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- a rebuild under a piece keeps the reader where they are ---
    // The list rebuilds for reasons that are not the reader: a refresh lands, a
    // row is marked. The piece stays open across it, so the entry under the edge
    // is the piece itself — and anchoring on a list *without* it would put the
    // row after the block under the edge, which is the foot of a long article.
    const inside = fixture(100)
    await mount(inside)
    inside.db.current = 'r10'
    inside.db.read.add('r10')
    await render(inside)
    await act(async function () { await sleep(30) })
    const intoPiece = 10 * ROW + ROW + Math.floor(ARTICLE_H / 2)
    scrollTo(intoPiece)
    await settle(inside)
    ok(inside.db.closes === 0, 'a reader halfway down a piece keeps it open', inside.db.closes)
    inside.db.read.add('r60')
    await render(inside)
    await act(async function () { await sleep(30) })
    ok(inside.db.closes === 0, 'a rebuild that keeps the piece does not close it', inside.db.closes)
    ok(container.querySelector('.gf-article-slot') !== null, 'and it is still drawn')
    ok(scroller().scrollTop === intoPiece, 'with the viewport where the reader left it', scroller().scrollTop)
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- the piece closes once it has been scrolled off the window ---
    // The open article is what keeps its row listed whatever the filter reads it
    // as, which is only right while some of the piece is on screen. Scrolling the
    // whole block past an edge lets it go: the block leaves the flow, the row
    // goes back to its filter, and the offset pays for the part that was above
    // the edge. Without this, the reader who reads on carries a far read row.
    const reading = fixture(100)
    await mount(reading)
    // What opening a row does: it becomes the open article, and the row is read
    // but kept listed because the block hangs off it.
    reading.db.current = 'r10'
    reading.db.read.add('r10')
    await render(reading)
    await act(async function () { await sleep(30) })
    ok(container.querySelector('.gf-article-slot') !== null, 'the open article is drawn in the list flow')
    ok(scroller().scrollTop === 10 * ROW, 'with its row carried to the top of the band', scroller().scrollTop)
    // Reading on: the block runs from 726 to 726 + ARTICLE_H, so the whole of it
    // is past the top edge once the viewport starts where it ends.
    scrollTo(10 * ROW + ROW + ARTICLE_H)
    await settle(reading)
    ok(reading.db.closes === 1, 'scrolling the whole piece out of the window closes it', reading.db.closes)
    ok(container.querySelector('.gf-article-slot') === null, 'and the article leaves the list')
    // Both the closed row and its block leave the flow, so the offset gives back
    // the two heights and the row the reader moved on to stays under the edge.
    ok(
      scroller().scrollTop === 10 * ROW,
      'the rows the reader moved on to stay under the edge',
      scroller().scrollTop,
    )
    ok(titles().includes('r11'), 'which is the row after the piece', titles().slice(0, 4))
    // The other edge is the same rule: a piece the reader has gone back above is
    // no more on screen than one they scrolled past.
    reading.db.current = 'r30'
    reading.db.read.add('r30')
    await render(reading)
    await act(async function () { await sleep(30) })
    // The row the last piece closed on has left the list, so r30 sits one row
    // higher than its archive position.
    ok(scroller().scrollTop === 29 * ROW, 'opening a row further down carries it to the top', scroller().scrollTop)
    scrollTo(0)
    await settle(reading)
    ok(reading.db.closes === 2, 'and scrolling back above the piece closes it too', reading.db.closes)
    ok(container.querySelector('.gf-article-slot') === null, 'so it is gone from the flow')
    ok(scroller().scrollTop === 0, 'with nothing above the block to give back to the offset', scroller().scrollTop)
    // A scope change is not a scroll either. The new list starts at its own top,
    // which can leave the piece below the window: it goes on being open, because
    // the reader did not move away from it.
    reading.db.current = 'r15'
    reading.db.read.add('r15')
    await render(reading)
    await act(async function () { await sleep(30) })
    ok(scroller().scrollTop === 14 * ROW, 'another piece opens on its row', scroller().scrollTop)
    const closesBefore = reading.db.closes
    // The same reader under the All filter: one controller, one list, a new
    // scope. Held from here on, so `settle` renders the same view.
    const all = {
      state: function () { return Object.assign({}, reading.state(), { filter: 'all' }) },
      controller: reading.controller,
    }
    await render(all)
    await act(async function () { await sleep(30) })
    ok(scroller().scrollTop === 0, 'a scope change starts the new list at its own top')
    ok(
      reading.db.closes === closesBefore,
      'and it does not close the piece: nothing was scrolled',
      [closesBefore, reading.db.closes],
    )
    ok(reading.db.current === 'r15', 'so the piece stays the open one')
    // The new list starts at its top, so the block is out of the mounted band —
    // not drawn, not closed. Scrolling to it finds the same piece still open.
    scrollTo(15 * ROW)
    await settle(all)
    ok(container.querySelector('.gf-article-slot') !== null, 'and scrolling down to it still finds the piece there')
    ok(reading.db.closes === closesBefore, 'without the reader having to open it again', reading.db.closes)
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- two mounted lists share one controller, and each holds for itself ---
    // The page and the Sidebar tab are the same list on the same controller. A
    // single flag was last-writer-wins, so a Sidebar list that was empty cleared
    // the hold the page was relying on and a refresh landed rows under it.
    const shared = fixture(20)
    await mount(shared)
    ok(shared.db.hold === true, 'the list with rows asks to be held still', shared.db.hold)
    const second = window.document.createElement('div')
    window.document.body.appendChild(second)
    const other = createRoot(second)
    const emptyState = function () {
      return Object.assign({}, shared.state(), { items: [], byId: new Map(), status: 'ready' })
    }
    await act(async function () {
      other.render(React.createElement(ItemList, { state: emptyState(), controller: shared.controller, t: t }))
    })
    ok(shared.db.hold === true, 'a second surface with no rows does not clear the first one\'s hold', shared.db.hold)
    await act(async function () { other.unmount() })
    second.remove()
    ok(shared.db.hold === true, 'and the surface that went away takes its own with it', shared.db.hold)
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- a read row is gone in the same render as the mark ---
    // There is no kept row and no fade: the Unread list drops the row the moment
    // it is read, so the reader never finds a read row listed under that filter.
    const strict = fixture(30)
    await mount(strict)
    await act(async function () { await sleep(30) })
    ok(titles().includes('r0'), 'the unread list starts with the first row', titles().slice(0, 3))
    strict.db.read.add('r0')
    await render(strict)
    await act(async function () { await sleep(30) })
    ok(!titles().includes('r0'), 'a row marked read leaves in the same render', titles().slice(0, 3))
    ok(titles()[0] === 'r1', 'and the list closes up behind it', titles().slice(0, 2))
    strict.db.read.delete('r0')
    await render(strict)
    await act(async function () { await sleep(30) })
    ok(titles()[0] === 'r0', 'marking it unread puts it back where it belongs', titles().slice(0, 2))
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- a filter change is a new list, not a rebuild in place ---
    // Rows marked read under Unread leave the list when the reader comes back
    // to it, so the Unread list is shorter than the All list the reader was on.
    // Anchoring to the old position would land the band past its end; a new
    // filter starts the list at its own top.
    const filtered = fixture(200)
    await mount(filtered)
    scrollTo(1200)
    await settle(filtered)
    const beforeSwitch = scroller().scrollTop
    await render({
      state: function () { return Object.assign({}, filtered.state(), { filter: 'all' }) },
      controller: filtered.controller,
    })
    await act(async function () { await sleep(30) })
    ok(beforeSwitch > 0, 'the list is scrolled before the filter changes', beforeSwitch)
    ok(scroller().scrollTop === 0, 'and the new filter starts its list at its own top', scroller().scrollTop)
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- an empty list holds nothing back ---
    // The list that empties is the case that matters: the flag that says a
    // surface has a position must be cleared when the viewport goes away, or an
    // arrival would wait behind a state that is no longer showing rows.
    // --- a reveal to the first row is not the reader coming back to the top ---
    // Held arrivals land when the reader leaves the top and returns. A jump the
    // machine makes itself — a selection carried to the top of the band — is
    // neither, and landing them there inserts rows above the row the reader
    // just asked for, which is the movement the hold exists to prevent.
    const revealing = fixture(40)
    await mount(revealing)
    scrollTo(700)
    await settle(revealing)
    revealing.db.items.unshift({
      id: 'x0', feed: 'f1', title: 'x0', link: 'https://example.com/x0',
      date: '2026-11-13T14:00:00.000Z', author: '', summary: '<p>x0</p>',
    })
    revealing.db.held.add('x0')
    await render(revealing)
    ok(revealing.db.held.has('x0') && !titles().includes('x0'), 'the arrival is held while the reader is away')
    revealing.db.current = 'r0'
    await render(revealing)
    await act(async function () { await sleep(30) })
    ok(scroller().scrollTop === 0, 'selecting the first row carries it to the top of the band')
    ok(
      revealing.db.held.has('x0'),
      'and the rows nobody returned to the top for are still held',
      [...revealing.db.held],
    )
    // Coming back to the top by scrolling is the reader's own act, and it lands
    // them.
    scrollTo(700)
    await settle(revealing)
    scrollTo(0)
    await settle(revealing)
    ok(!revealing.db.held.has('x0'), 'scrolling back to the top lands the held row')
    ok(titles()[0] === 'x0', 'where the reader can see it', titles().slice(0, 3))
    await act(async function () { root.unmount() })
    container.replaceChildren()

    // --- a hidden pane has no window, and keeps the offset it was left at ---
    // The host keeps a docked tab mounted while it hides it, and a hidden
    // scroller reports no box and no offset. Writing an offset into it would
    // lose the place the reader left, and deciding against a made-up height
    // would run a pass for a surface nobody is looking at.
    const hiddenPane = fixture(40)
    await mount(hiddenPane)
    scrollTo(660)
    await settle(hiddenPane)
    ok(scroller().scrollTop === 660, 'the list is scrolled before the pane is hidden', scroller().scrollTop)
    VIEW_H = 0
    scroller().scrollTop = 0
    await render(hiddenPane)
    ok(scroller().scrollTop === 0, 'a pane with no box is not given an offset it cannot hold', scroller().scrollTop)
    VIEW_H = 600
    await render(hiddenPane)
    ok(
      scroller().scrollTop === 660,
      'and showing it again puts the band back where the reader left it',
      scroller().scrollTop,
    )
    await act(async function () { root.unmount() })
    container.replaceChildren()

    const empty = fixture(3)
    await mount(empty)
    ok(empty.db.hold === true, 'a list with rows asks to be held still', empty.db.hold)
    for (const item of empty.db.items) empty.db.read.add(item.id)
    await render(empty)
    ok(container.querySelector('.gf-scroll') === null, 'the empty view has no list on screen', container.querySelector('.gf-scroll'))
    ok(empty.db.hold === false, 'so a list with no rows protects nothing', empty.db.hold)
    await act(async function () { root.unmount() })

    // --- a section title opens the group it names ---
    // The title is a button of its own; the header's actions (mark read and,
    // for a source, move/unsubscribe) stay siblings, so a press on one never
    // reads as a request to open the section.
    const opened = []
    const sectioned = fixture(2)
    sectioned.controller.scope.openGroup = function (groupBy, key) { opened.push([groupBy, key]) }
    const sectionBase = sectioned.state()
    async function renderSection(patch) {
      const env = {
        db: sectioned.db,
        controller: sectioned.controller,
        state: function () { return Object.assign({}, sectionBase, { groupBy: patch.groupBy }) },
      }
      await mount(env)
      return env
    }

    await renderSection({ groupBy: 'folder' })
    const folderTitle = container.querySelector('.gf-group-open')
    ok(folderTitle !== null && folderTitle.textContent === 'Uncategorized',
      'a folder section draws its title as the group control', folderTitle && folderTitle.textContent)
    await act(async function () { folderTitle.click() })
    ok(
      opened.length === 1 && opened[0][0] === 'folder' && opened[0][1] === 'Uncategorized',
      'pressing it opens the folder by the key the section was grouped under',
      opened,
    )
    const markRead = container.querySelector('.gf-group-actions .gf-group-read')
    await act(async function () { markRead.click() })
    ok(opened.length === 1, 'a press on Mark read does not also open the group', opened)
    await act(async function () { root.unmount() })
    container.replaceChildren()

    await renderSection({ groupBy: 'feed' })
    const feedTitle = container.querySelector('.gf-group-open')
    ok(feedTitle !== null && feedTitle.textContent === 'f1',
      'a source section draws its title as the group control too', feedTitle && feedTitle.textContent)
    await act(async function () { feedTitle.click() })
    ok(
      opened.length === 2 && opened[1][0] === 'feed' && opened[1][1] === 'f1',
      'pressing it opens that source under the same rule',
      opened,
    )
    await act(async function () { root.unmount() })

    // --- the rail draws the reader's order, not the alphabet ---
    // The list and the rail share one order: the sources the reader reads come
    // first, then the rest by name. Rendering it is the acceptance test — a
    // rail that still shows A, B, C means the scores never reached it.
    const railBundle = path.join(out, 'rail.mjs')
    execFileSync(esbuild, [
      path.join(repoRoot, 'src', 'client', 'components', 'FeedRail.tsx'),
      '--bundle',
      '--format=esm',
      '--platform=node',
      '--jsx=automatic',
      '--external:react',
      '--external:react/jsx-runtime',
      '--external:react-dom',
      `--alias:@deepseek-ai/dsh-client-ui-primitives/client=${stub}`,
      `--outfile=${railBundle}`,
      '--log-level=warning',
    ])
    const { FeedRail } = await import(pathToFileURL(railBundle).href)
    const railFeeds = [
      { id: 'f-a', url: null, title: 'Alder', folder: 'Daily', siteUrl: null, error: null, checkedAt: null },
      { id: 'f-b', url: null, title: 'Birch', folder: 'Daily', siteUrl: null, error: null, checkedAt: null },
      { id: 'f-c', url: null, title: 'Cedar', folder: 'Weekly', siteUrl: null, error: null, checkedAt: null },
    ]
    function railEnv(patch, compact) {
      const state = Object.assign({
        items: [], feeds: railFeeds, read: new Set(), ranks: new Map(),
        filter: 'unread', feedId: null, hideEmpty: false, folderOpen: { Daily: true, Weekly: true },
        interestOrder: null, busy: {},
        reader: { hideEmptyFeeds: true, markReadOnScroll: true, groupBy: 'none' },
      }, patch)
      const controller = groupedController({
        selectFeed() {},
        removeFeed() { return Promise.resolve(true) },
        setFeedFolder() { return Promise.resolve(true) },
        addFeed() { return Promise.resolve(true) },
        setRailHidden() {},
      })
      return { state: state, controller: controller, compact: compact }
    }
    async function renderRail(env) {
      container.innerHTML = ''
      const host = document.createElement('div')
      container.appendChild(host)
      const railRoot = createRoot(host)
      await act(async function () {
        railRoot.render(React.createElement(FeedRail, {
          state: env.state, controller: env.controller, t: t, compact: env.compact,
        }))
      })
      // Folders and sources in the order they are drawn; the first three rows
      // are the fixed "All", "Add feed", and "Import OPML" entries every rail
      // has. Importing is a source-tree action, so it sits beside adding one.
      const names = [...host.querySelectorAll('.gf-folder [data-disclosure-row], .gf-feed .name')].map((el) => el.textContent)
      const imports = names[2] === t('action.importExport')
      // The fold control is the page rail's, at its header corner; the compact
      // rail is the Sidebar's own popover, where the page's panels are not its
      // business, so it must not carry one.
      const fold = host.querySelector('.gf-rail-head button[aria-label="action.collapseSources"]') !== null
      // The row opens the subscriptions dialog: the file first, then the two
      // strategies, with the import action naming what is still missing.
      const importRow = [...host.querySelectorAll('.gf-feed-main')][2]
      await act(async function () { importRow.click() })
      const dialog = host.querySelector('.gf-subs') !== null
      const steps = host.querySelectorAll('.gf-subs-step').length
      const waitsForFile = [...host.querySelectorAll('button')].some((button) => (
        button.disabled && button.textContent === t('subs.chooseFirst')
      ))
      // A row whose feed last failed carries the reason as text of its own,
      // not only as the title of its button (which the hover actions cover).
      const failedRow = host.querySelector('.gf-feed.error')
      const failedText = failedRow === null ? null : failedRow.querySelector('.gf-feed-error').textContent
      const failedTitle = failedRow === null ? null : failedRow.querySelector('.gf-feed-main').getAttribute('title')
      const folderOn = host.querySelector('.gf-folder.on .gf-folder-title')
      const allOn = host.querySelector('.gf-feed.on .name')
      await act(async function () { railRoot.unmount() })
      return {
        names: names, fold: fold, imports: imports, dialog: dialog, steps: steps, waitsForFile: waitsForFile,
        failedText: failedText, failedTitle: failedTitle,
        folderOn: folderOn === null ? null : folderOn.textContent,
        allOn: allOn === null ? null : allOn.textContent,
      }
    }

    const full = await renderRail(railEnv({}))
    ok(full.fold, 'the full rail folds from its own header corner')
    ok(full.failedText === null, 'a healthy rail prints no failure line', full.failedText)
    const compactRail = await renderRail(railEnv({}, true))
    ok(!compactRail.fold, 'the compact rail carries no page fold')
    ok(full.imports && compactRail.imports, 'the rail offers an OPML import beside Add feed')
    ok(full.dialog && full.steps === 2, 'the row opens the subscriptions dialog, one step per decision', full.steps)
    ok(full.waitsForFile, 'and the import action names the file it is waiting for')

    const alphabetical = (await renderRail(railEnv({}))).names
    ok(JSON.stringify(alphabetical.slice(3)) === JSON.stringify(['Daily', 'Alder', 'Birch', 'Weekly', 'Cedar']),
      'the rail lists folders and sources by name when nothing is known', alphabetical)

    const readOrder = (await renderRail(railEnv({
      ranks: new Map([['f-c', 4], ['f-b', 1.5]]),
    }))).names
    ok(JSON.stringify(readOrder.slice(3)) === JSON.stringify(['Weekly', 'Cedar', 'Daily', 'Birch', 'Alder']),
      'and by what the reader reads when the load carries scores', readOrder)

    const switchedOff = (await renderRail(railEnv({
      ranks: new Map([['f-c', 4], ['f-b', 1.5]]),
      interestOrder: false,
    }))).names
    ok(JSON.stringify(switchedOff.slice(3)) === JSON.stringify(['Daily', 'Alder', 'Birch', 'Weekly', 'Cedar']),
      'the preference turns the order back to the names', switchedOff)

    // A feed that failed is the one thing the reader has to be able to see, so
    // "hide feeds with nothing unread" does not hide it, and its folder opens
    // for it instead of standing there collapsed with no content.
    const failing = await renderRail(railEnv({
      feeds: [
        { id: 'f-d', url: null, title: 'Broken', folder: 'Paperwork', siteUrl: null, error: 'HTTP 404', checkedAt: null },
      ],
      filter: 'unread',
      hideEmpty: true,
      folderOpen: {},
    }))
    ok(JSON.stringify(failing.names.slice(3)) === JSON.stringify(['Paperwork', 'Broken']),
      'a broken feed is drawn with nothing unread, and its folder opens for it', failing.names)
    ok(failing.failedText === t('toast.failed', { error: 'HTTP 404' }),
      'and the row prints the failure reason under the feed name, where a hover is not needed to read it', failing.failedText)
    ok(failing.failedTitle === null,
      'the row carries no native title for the error, so the action tooltip below it is the only bubble', failing.failedTitle)

    // A folder opened from its section title is the scope the rail shows: the
    // folder row is marked, and All items steps aside.
    const folderScope = await renderRail(railEnv({ folder: 'Daily' }))
    ok(folderScope.folderOn === 'Daily', 'an open folder section highlights its folder in the rail', folderScope.folderOn)
    ok(folderScope.allOn === null, 'and All items is not also drawn as the active scope', folderScope.allOn)
    const allScope = await renderRail(railEnv({ folder: null }))
    ok(allScope.allOn === t('feed.all'), 'with no scope All items is the active one', allScope.allOn)

    // --- Replace names what it would remove, and asks twice ---
    // The review's two facts: the hint counted the whole list instead of what
    // the file leaves out, and one press dropped the rest with no second press
    // and no undo. The count is pure, so it is checked directly first; the
    // dialog is then driven through the two-press path.
    const outlineBundle = path.join(out, 'opml-outlines.mjs')
    execFileSync(esbuild, [
      path.join(repoRoot, 'src', 'client', 'opml-outlines.ts'),
      '--bundle',
      '--format=esm',
      '--platform=node',
      `--outfile=${outlineBundle}`,
      '--log-level=warning',
    ])
    const { normalizeFeedUrl, outlineUrls, removedSubscriptionCount } = await import(pathToFileURL(outlineBundle).href)
    const opmlDocument = (body) => `<?xml version="1.0"?><opml version="2.0"><body>${body}</body></opml>`
    const outlineDoc = new DOMParser().parseFromString(opmlDocument(
      '<outline text="Daily">'
        + '<outline text="A" xmlUrl="https://Example.com/a/"/>'
        + '<outline text="Empty" xmlUrl=""/>'
        + '</outline>'
        + '<outline text="C" xmlUrl="https://example.com/c"/>'
        + '<outline text="Folder only" title="No url"/>',
    ), 'application/xml')
    const named = outlineUrls(outlineDoc)
    ok(JSON.stringify(named) === JSON.stringify(['https://example.com/a', 'https://example.com/c']),
      'only outlines with a non-empty xmlUrl are feeds', named)
    const normalised = normalizeFeedUrl('  HTTPS://Example.com/a/ ')
    ok(normalised === 'https://example.com/a',
      'and a URL compares trimmed, lowercased, and without its trailing slash', normalised)
    const wouldGo = removedSubscriptionCount(
      ['https://example.com/a/', 'https://example.com/b', null],
      ['https://example.com/a', 'https://example.com/c'],
    )
    ok(wouldGo === 2, 'the removed count is the subscriptions the file does not name', wouldGo)

    const subsFeeds = [
      { id: 's-a', url: 'https://example.com/a/', title: 'Alpha', folder: 'Daily', siteUrl: null, error: null, checkedAt: null },
      { id: 's-b', url: 'https://example.com/b', title: 'Beta', folder: 'Daily', siteUrl: null, error: null, checkedAt: null },
      { id: 's-c', url: 'https://example.com/c', title: 'Gamma', folder: 'Weekly', siteUrl: null, error: null, checkedAt: null },
    ]
    let imported = null
    function subsEnv() {
      const env = railEnv({ feeds: subsFeeds })
      env.controller.feeds.importOpml = function (text, replaceMode) {
        imported = { text: text, replace: replaceMode }
        return Promise.resolve(true)
      }
      return env
    }
    async function openSubscriptions(env) {
      container.innerHTML = ''
      const host = document.createElement('div')
      container.appendChild(host)
      const root = createRoot(host)
      await act(async function () {
        root.render(React.createElement(FeedRail, {
          state: env.state, controller: env.controller, t: t, compact: false,
        }))
      })
      const importRow = [...host.querySelectorAll('.gf-feed-main')].find(function (button) {
        return button.textContent.includes(t('action.importExport'))
      })
      await act(async function () { importRow.click() })
      return { host: host, root: root }
    }
    async function pickFile(host, text) {
      const input = host.querySelector('.gf-subs-file')
      // The component reads a file through name, size, and text only, so a
      // plain object keeps the test off jsdom's File.text support.
      const file = { name: 'subscriptions.opml', size: text.length, text: async function () { return text } }
      Object.defineProperty(input, 'files', { configurable: true, value: [file] })
      await act(async function () {
        input.dispatchEvent(new Event('change', { bubbles: true }))
        await sleep(0)
      })
    }
    const pickUrls = (urls) => opmlDocument(urls.map(function (url, i) {
      return `<outline text="Feed ${i}" xmlUrl="${url}"/>`
    }).join(''))
    const primaryButton = (host) => host.querySelector('.gf-subs-primary')
    const replaceHint = (host) => host.querySelector('.gf-subs-mode.danger .gf-subs-mode-hint').textContent
    async function chooseMode(host, index) {
      await act(async function () { host.querySelectorAll('.gf-subs-mode')[index].click() })
    }

    {
      imported = null
      const view = await openSubscriptions(subsEnv())
      const host = view.host
      ok(replaceHint(host) === t('subs.replaceHint'),
        'before a file the Replace hint prints no count', replaceHint(host))
      await pickFile(host, pickUrls(['https://EXAMPLE.com/a/', 'https://example.com/b']))
      ok(replaceHint(host) === t('subs.replaceHintCount', { n: 1 }),
        'after a file the Replace hint counts only the subscriptions it leaves out', replaceHint(host))
      await chooseMode(host, 1)
      ok(primaryButton(host).textContent === t('subs.replaceAction'),
        'Replace with a file starts on the action label, not the confirm', primaryButton(host).textContent)
      await act(async function () { primaryButton(host).click() })
      ok(imported === null, 'the first press only arms the replace', imported)
      ok(primaryButton(host).textContent === t('subs.replaceConfirm', { n: 1 }),
        'and the armed button names the subscriptions it would remove', primaryButton(host).textContent)
      await act(async function () { primaryButton(host).click(); await sleep(0) })
      ok(imported !== null && imported.replace === true, 'the second press runs the replace', imported)
      ok(host.querySelector('.gf-subs') === null, 'and a successful import closes the dialog', host.querySelector('.gf-subs'))
      await act(async function () { view.root.unmount() })
    }

    {
      imported = null
      const view = await openSubscriptions(subsEnv())
      const host = view.host
      await pickFile(host, pickUrls(['https://example.com/a', 'https://example.com/b', 'https://example.com/c']))
      ok(replaceHint(host) === t('subs.replaceHint'),
        'a file that names every subscription says the file simply becomes the list', replaceHint(host))
      await chooseMode(host, 1)
      await act(async function () { primaryButton(host).click(); await sleep(0) })
      ok(imported !== null && imported.replace === true && host.querySelector('.gf-subs') === null,
        'with nothing to remove, one press replaces', imported)
      await act(async function () { view.root.unmount() })
    }

    {
      imported = null
      const view = await openSubscriptions(subsEnv())
      const host = view.host
      await pickFile(host, opmlDocument('<outline text="Daily"><outline text="Folder only" title="No url"/></outline>'))
      ok(host.textContent.includes(t('subs.noOutlines')),
        'a file with no feeds is refused in the dialog', host.textContent.includes(t('subs.noOutlines')))
      ok(primaryButton(host).disabled, 'and the primary action stays disabled', primaryButton(host).disabled)
      ok(replaceHint(host) === t('subs.replaceHint'), 'the refusal prints no removed count', replaceHint(host))
      await act(async function () { primaryButton(host).click(); await sleep(0) })
      ok(imported === null, 'so the Host never sees the file', imported)
      await act(async function () { view.root.unmount() })
    }

    {
      imported = null
      const view = await openSubscriptions(subsEnv())
      const host = view.host
      await pickFile(host, pickUrls(['https://example.com/a']))
      await chooseMode(host, 1)
      await act(async function () { primaryButton(host).click() })
      ok(primaryButton(host).textContent === t('subs.replaceConfirm', { n: 2 }),
        'the confirm names two removals while armed', primaryButton(host).textContent)
      await pickFile(host, pickUrls(['https://example.com/a']))
      ok(primaryButton(host).textContent === t('subs.replaceAction'),
        'choosing another file disarms the confirm', primaryButton(host).textContent)
      await act(async function () { primaryButton(host).click() })
      ok(primaryButton(host).textContent === t('subs.replaceConfirm', { n: 2 }),
        'and it can be armed again', primaryButton(host).textContent)
      await chooseMode(host, 0)
      await chooseMode(host, 1)
      ok(primaryButton(host).textContent === t('subs.replaceAction'),
        'changing the strategy disarms it too', primaryButton(host).textContent)
      await chooseMode(host, 0)
      await act(async function () { primaryButton(host).click(); await sleep(0) })
      ok(imported !== null && imported.replace === false && host.querySelector('.gf-subs') === null,
        'Merge still imports on one press', imported)
      await act(async function () { view.root.unmount() })
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

finish()
