// The in-place unsubscribe confirm, driven in a DOM. A review measured two
// things in the running app: the ✕ that armed the confirm unmounted, so focus
// fell to the document, and Escape went past the confirm to the reader's window
// handler and closed the open article instead. Both confirms — the rail's row
// and the list's section header — are checked here for the keyboard: where focus
// opens, that Escape stops inside the row, and that cancelling gives the
// keyboard back to the control the confirm replaced. The click paths are checked
// with them, because they are what the confirm is for.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { domModules, esbuildBin, finish, ok, repoRoot, skip } from './harness.mjs'
import { groupedController } from './fixtures.mjs'

const esbuild = esbuildBin()
const { primitivesStub } = await import('./dom-stub.mjs')
const dom = domModules()


if (esbuild === undefined || dom === null) {
  skip('the in-place unsubscribe confirm', 'no react-dom and jsdom to render it with')
} else {
  const { reactDir, domDir, jsdomEntry } = dom
  const out = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-confirm-dom-'))
  const stub = path.join(out, 'primitives.mjs')
  const railBundle = path.join(out, 'rail.mjs')
  const listBundle = path.join(out, 'list.mjs')
  try {
    mkdirSync(path.join(out, 'node_modules'), { recursive: true })
    symlinkSync(reactDir, path.join(out, 'node_modules', 'react'), 'dir')
    symlinkSync(domDir, path.join(out, 'node_modules', 'react-dom'), 'dir')
    writeFileSync(stub, primitivesStub())
    for (const [entry, bundle] of [
      ['FeedRail.tsx', railBundle],
      ['ItemList.tsx', listBundle],
    ]) {
      execFileSync(esbuild, [
        path.join(repoRoot, 'src', 'client', 'components', entry),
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
    }

    const { JSDOM } = await import(pathToFileURL(jsdomEntry).href)
    const page = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true })
    const { window } = page
    globalThis.window = window
    globalThis.document = window.document
    globalThis.HTMLElement = window.HTMLElement
    globalThis.Node = window.Node
    globalThis.Event = window.Event
    globalThis.MouseEvent = window.MouseEvent
    globalThis.KeyboardEvent = window.KeyboardEvent
    globalThis.DOMParser = window.DOMParser
    globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window)
    globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window)
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    // jsdom has no layout, and the list reads its viewport's box: one height for
    // the scroller, nothing for the rest, so a pane is showing.
    Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: function () {
        return this.classList && this.classList.contains('gf-scroll') ? 600 : 0
      },
    })
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: function () { return {} } }
    }

    const reactModule = await import(pathToFileURL(path.join(reactDir, 'index.js')).href)
    const React = reactModule.default
    const act = reactModule.act
    const domClient = await import(pathToFileURL(path.join(domDir, 'client.js')).href)
    const createRoot = domClient.createRoot || domClient.default.createRoot

    const { FeedRail } = await import(pathToFileURL(railBundle).href)
    const { ItemList } = await import(pathToFileURL(listBundle).href)

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const t = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key)

    /**
     * What the reader's own window handler sees. It is the same question
     * `useKeyboard` asks of the event (`event.defaultPrevented`), so a confirm
     * that leaves this false is one Escape away from closing the article.
     */
    function recordWindowKeys() {
      const seen = []
      function onKey(event) { seen.push({ key: event.key, prevented: event.defaultPrevented }) }
      window.addEventListener('keydown', onKey)
      return {
        seen: seen,
        stop: function () { window.removeEventListener('keydown', onKey) },
      }
    }
    async function pressEscape() {
      const recorder = recordWindowKeys()
      try {
        await act(async function () {
          document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', {
            key: 'Escape', bubbles: true, cancelable: true,
          }))
        })
      } finally {
        recorder.stop()
      }
      return recorder.seen
    }

    // --- the rail's row: ✕, then the confirm in its place ---
    const feed = { id: 'f1', url: null, title: 'Alpha Notes', folder: 'Daily', siteUrl: null, error: null, checkedAt: null }
    const removed = []
    const railState = {
      items: [], feeds: [feed], read: new Set(), ranks: new Map(),
      filter: 'unread', feedId: null, hideEmpty: false, folderOpen: { Daily: true },
      interestOrder: null, busy: {},
      reader: { hideEmptyFeeds: true, markReadOnScroll: true, groupBy: 'none' },
    }
    const railController = groupedController({
      selectFeed() {},
      removeFeed(id) { removed.push(id); return Promise.resolve(true) },
      setFeedFolder() { return Promise.resolve(true) },
      addFeed() { return Promise.resolve(true) },
      setRailHidden() {},
    })
    const railHost = window.document.createElement('div')
    window.document.body.appendChild(railHost)
    const railRoot = createRoot(railHost)
    await act(async function () {
      railRoot.render(React.createElement(FeedRail, { state: railState, controller: railController, t: t }))
    })
    const opener = railHost.querySelector('.gf-rail-x')
    ok(opener !== null && opener.getAttribute('aria-label') === 'action.remove: Alpha Notes',
      'the source row carries the ✕ that unsubscribes it', opener && opener.getAttribute('aria-label'))
    // A browser focuses a pressed button; the confirm then has to take the
    // keyboard from an element that is about to leave the DOM.
    await act(async function () { opener.focus() })
    await act(async function () {
      opener.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    const confirm = railHost.querySelector('.gf-confirm')
    ok(confirm !== null, 'pressing the ✕ arms the in-place confirm in its place')
    const cancel = confirm === null ? null : confirm.querySelector('.gf-confirm-cancel')
    ok(cancel !== null && document.activeElement === cancel,
      'and the confirm opens on its Cancel button, not on the document',
      document.activeElement && document.activeElement.textContent)

    const railKeys = await pressEscape()
    ok(railHost.querySelector('.gf-confirm') === null, 'Escape cancels the armed confirm')
    ok(railKeys.length === 1 && railKeys[0].prevented === true,
      'and the window handler sees it as handled, so it cannot close the article', railKeys)
    const back = railHost.querySelector('.gf-rail-x')
    ok(back !== null && document.activeElement === back,
      'cancelling hands the keyboard back to the ✕ the confirm replaced',
      document.activeElement && document.activeElement.getAttribute('aria-label'))

    // Unarmed, the same key is the reader's again: the confirm only owns the
    // keys while it is on screen.
    const idleKeys = await pressEscape()
    ok(idleKeys.length === 1 && idleKeys[0].prevented === false,
      'with the confirm gone, Escape reaches the window unhandled again', idleKeys)

    // The click path is unchanged: Remove still removes, and says nothing about
    // the keyboard.
    await act(async function () {
      back.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    const again = railHost.querySelector('.gf-confirm')
    ok(again !== null, 'the confirm can be armed again')
    await act(async function () {
      again.querySelector('.gf-danger').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    await act(async function () { await sleep(0) })
    ok(removed.join() === 'f1', 'and its Remove button still unsubscribes the source', removed)
    ok(railHost.querySelector('.gf-confirm') === null, 'the confirm leaves once the Host answered')
    await act(async function () { railRoot.unmount() })
    railHost.remove()

    // --- the list's section header: the same confirm, the same keys ---
    const listFeed = { id: 'f1', url: null, title: 'Alpha Notes', folder: 'Daily', siteUrl: null, error: null, checkedAt: null }
    const db = {
      items: [0, 1, 2].map(function (i) {
        return {
          id: `r${i}`, feed: 'f1', title: `r${i}`, link: `https://example.com/r${i}`,
          date: new Date(Date.UTC(2026, 10, 13, 12, 0, 0) - i * 60000).toISOString(),
          author: '', summary: `<p>r${i}</p>`,
        }
      }),
      read: new Set(),
      removed: [],
    }
    const listController = groupedController({
      getList() { return db.items.filter(function (item) { return !db.read.has(item.id) }) },
      articleHeight() { return undefined },
      setArticleHeight() {},
      heldCount() { return 0 },
      releaseHeld() { return false },
      setHold() {},
      releaseSticky() {},
      trimSticky() { return false },
      mark(ids, value) { for (const id of ids) { if (value) db.read.add(id); else db.read.delete(id) } },
      select(id) { db.selected = id },
      closeArticle() { return false },
      toggleStar() {},
      markGroup() {},
      removeFeed(id) { db.removed.push(id); return Promise.resolve(true) },
      setFeedFolder() { return Promise.resolve(true) },
      markCounts() { return { results: 0, source: 0, folder: 0, all: 0, folderName: null } },
      countInView() { return db.items.length },
      digest() { return '' },
      feedTitle(id) { return id === listFeed.id ? listFeed.title : id },
      feedFolder() { return 'Daily' },
    })
    function listState() {
      return {
        status: 'ready', error: null, loadError: null, loadedOnce: true,
        items: db.items, byId: new Map(db.items.map(function (item) { return [item.id, item] })),
        itemsVersion: 'm1', fresh: new Set(), read: new Set(db.read), starred: new Set(),
        feeds: [listFeed], feedMap: new Map([[listFeed.id, listFeed]]),
        ranks: new Map(), reader: { hideEmptyFeeds: true, markReadOnScroll: true, groupBy: 'feed' },
        git: null, schedule: [], version: 'v1', repo: '/tmp/gitfeed', allowGit: false,
        filter: 'unread', query: '', searchIds: null, feedId: null, current: null,
        groupBy: 'feed', hideEmpty: null, markOnScroll: null, showDigest: true,
        interestOrder: null, folderOpen: {}, railW: 220, listEpoch: 1, busy: {}, toast: null,
      }
    }
    const listHost = window.document.createElement('div')
    window.document.body.appendChild(listHost)
    const listRoot = createRoot(listHost)
    await act(async function () {
      listRoot.render(React.createElement(ItemList, { state: listState(), controller: listController, t: t }))
    })
    const unsub = listHost.querySelector('.gf-group-unsub')
    ok(unsub !== null, 'a source section carries the Unsubscribe button the confirm replaces it with')
    ok(unsub !== null && unsub.getAttribute('aria-label') === 'action.remove: Alpha Notes',
      'and it names the source it would remove, so the keyboard can find it again',
      unsub && unsub.getAttribute('aria-label'))
    await act(async function () { unsub.focus() })
    await act(async function () {
      unsub.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    const sectionCancel = listHost.querySelector('.gf-group-actions .gf-confirm-cancel')
    ok(sectionCancel !== null, 'pressing it swaps the section actions for the same confirm')
    ok(document.activeElement === sectionCancel,
      'which opens on Cancel here too',
      document.activeElement && document.activeElement.textContent)

    const sectionKeys = await pressEscape()
    ok(listHost.querySelector('.gf-confirm-cancel') === null, 'Escape closes the section confirm')
    ok(sectionKeys.length === 1 && sectionKeys[0].prevented === true,
      'marked as handled before the reader\'s own handler could take it', sectionKeys)
    const unsubAgain = listHost.querySelector('.gf-group-unsub')
    ok(unsubAgain !== null && document.activeElement === unsubAgain,
      'and the keyboard goes back to the section\'s Unsubscribe button',
      document.activeElement && document.activeElement.getAttribute('aria-label'))

    // The click path again: the confirm's Remove asks the Host, and the confirm
    // takes itself away once the Host has answered.
    await act(async function () {
      unsubAgain.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    const armed = listHost.querySelector('.gf-group-actions .gf-danger')
    ok(armed !== null && armed.disabled === false, 'the armed confirm offers Remove while nothing is busy')
    await act(async function () {
      armed.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    await act(async function () { await sleep(0) })
    ok(db.removed.join() === 'f1', 'and pressing it unsubscribes the source', db.removed)
    ok(listHost.querySelector('.gf-confirm-cancel') === null, 'with the confirm gone from the header')
    await act(async function () { listRoot.unmount() })
    listHost.remove()
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

finish()
