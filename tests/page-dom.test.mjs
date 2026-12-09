// The page's own chrome, rendered: the source list is a panel *of the page*, so
// its own header folds it and the rows take the width. jsdom has no layout, so
// what this holds is the structure the geometry follows — folded, the rail and
// its splitter are gone and a spine carries the way back — and that the control
// is in the pane, not the page bar. The Sidebar tab is the same reader with less
// room, so its column is checked here too: the list's band over the article, the
// same divider, and no wide split left. The preference that remembers the choice
// is covered by the controller and prefs-store suites.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { domModules, esbuildBin, finish, ok, repoRoot, skip } from './harness.mjs'

const esbuild = esbuildBin()
const dom = domModules()

/** The shared atoms the page and its panes import, as renderable stand-ins. */
function primitivesStub() {
  const glyphs = {
    IconSearchOutlineRegular: 'search',
    IconCheckOutlineRegular: 'check',
    IconCloseOutlineRegular: 'close',
    IconChevronRightOutlineRegular: 'right',
    IconChevronLeftOutlineRegular: 'left',
    IconChevronDownOutlineRegular: 'down',
    IconPlusOutlineRegular: 'plus',
    IconRefreshOutlineRegular: 'refresh',
    IconDownloadOutlineRegular: 'download',
    IconEllipsisOutlineRegular: 'ellipsis',
    IconWarningOutlineRegular: 'warning',
    IconRightUpOutlineRegular: 'up',
    IconBranchOutlineRegular: 'branch',
    IconSlidersTwoOutlineRegular: 'sliders',
    IconPanelLeftOutlineRegular: 'panel',
    IconUploadOutlineRegular: 'upload',
    IconCopyOutlineRegular: 'copy',
  }
  return [
    "import * as React from 'react'",
    "import { createPortal } from 'react-dom'",
    'const button = (props) => React.createElement(\'button\', {',
    "  type: props.type || 'button', className: props.className, disabled: props.disabled,",
    "  title: props.title, 'aria-label': props['aria-label'], 'aria-pressed': props['aria-pressed'],",
    "  'aria-haspopup': props['aria-haspopup'], 'aria-expanded': props['aria-expanded'], onClick: props.onClick,",
    '}, props.children)',
    'export const Button = button',
    'export const MenuItemButton = button',
    'export const Pill = button',
    'export const Input = React.forwardRef((props, ref) => React.createElement(\'input\', {',
    '  ref: ref, className: props.className, type: props.type, value: props.value,',
    '  placeholder: props.placeholder, onChange: props.onChange, disabled: props.disabled,',
    "  'aria-label': props['aria-label'], autoComplete: props.autoComplete,",
    '}))',
    'export const Switch = (props) => React.createElement(\'input\', {',
    "  type: 'checkbox', checked: !!props.checked, disabled: props.disabled,",
    "  'aria-label': props.label, onChange: (event) => props.onChange && props.onChange(event.target.checked),",
    '})',
    'export const Menu = (props) => (props.open',
    "  ? React.createElement('div', { className: props.className }, props.children)",
    '  : (props.anchor || null))',
    'export const MenuSurface = (props) => React.createElement(\'div\', {',
    "  ref: props.ref, className: props.className, role: props.role, 'aria-modal': props['aria-modal'],",
    "  'aria-label': props['aria-label'],",
    '}, props.children)',
    'export const Tooltip = (props) => React.createElement(React.Fragment, null, props.children)',
    'export const Toast = () => null',
    'export const Modal = (props) => props.open',
    "  ? React.createElement('div', { className: props.className, role: 'dialog' }, props.children, props.footer)",
    '  : null',
    "export function fileSizeText(bytes) { return bytes + 'B' }",
    'export const ImageLightbox = (props) => createPortal(',
    "  React.createElement('div', { role: 'dialog', 'aria-modal': 'true', 'aria-label': props.labels.dialog },",
    "    React.createElement('img', { src: props.src, alt: props.alt }),",
    "    React.createElement('button', { type: 'button', 'aria-label': props.labels.close, onClick: props.onClose })),",
    '  document.body)',
    'export const SegmentedTabs = (props) => React.createElement(\'div\', {',
    "  role: 'tablist', 'aria-label': props.label,",
    '}, props.items.map((item) => React.createElement(\'button\', {',
    "  key: item.value, type: 'button', role: 'tab', id: item.id,",
    "  'aria-selected': item.value === props.value, 'aria-controls': item.panelId,",
    '  onClick: () => props.onChange(item.value),',
    '}, item.label)))',
    "export const StateDot = (props) => React.createElement('span', { 'data-state': props.state })",
    'export const DisclosureRow = (props) => React.createElement(\'div\', { className: props.className },',
    "  React.createElement('div', null, React.createElement('div', {",
    "    'data-disclosure-row': '', role: props.expandOnRowClick ? 'button' : undefined,",
    "    'aria-expanded': props.expandOnRowClick ? props.open : undefined,",
    '    onClick: props.expandOnRowClick ? props.onToggle : undefined,',
    "  }, React.createElement('span', { className: props.titleClassName }, props.title)), props.headerAccessory),",
    '  props.open ? props.children : null)',
    'export function useClipboardCopy(text) {',
    '  const [copied, setCopied] = React.useState(false)',
    '  return { copied, onCopy: () => { globalThis.__gitfeedCopied = text; setCopied(true) } }',
    '}',
    'export function focusWithoutRing(element) { if (element && element.focus) element.focus() }',
    // The page asks whether a dialog owns the keyboard; the lane drives it.
    "export const modalSelector = '[role=\"dialog\"][aria-modal=\"true\"], [data-menu-popup], [role=\"menu\"]'",
    'export function isBehindModal() { return globalThis.__gitfeedBehindModal === true }',
    ...Object.entries(glyphs).map(([name, key]) => (
      `export const ${name} = () => React.createElement('svg', { 'data-glyph': ${JSON.stringify(key)} })`
    )),
    '',
  ].join('\n')
}

if (esbuild === undefined || dom === null) {
  skip('the page hides its source list', 'no react-dom and jsdom to render the page with')
} else {
  const { reactDir, domDir, jsdomEntry } = dom
  const out = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-page-dom-'))
  const stub = path.join(out, 'primitives.mjs')
  const bundle = path.join(out, 'page.mjs')
  try {
    mkdirSync(path.join(out, 'node_modules'), { recursive: true })
    symlinkSync(reactDir, path.join(out, 'node_modules', 'react'), 'dir')
    symlinkSync(domDir, path.join(out, 'node_modules', 'react-dom'), 'dir')
    writeFileSync(stub, primitivesStub())
    execFileSync(esbuild, [
      path.join(repoRoot, 'src', 'client', 'components', 'GitfeedPage.tsx'),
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
    globalThis.HTMLElement = window.HTMLElement
    globalThis.Node = window.Node
    globalThis.Event = window.Event
    globalThis.MouseEvent = window.MouseEvent
    // The article sanitizes feed HTML through DOMParser before it renders it.
    globalThis.DOMParser = window.DOMParser
    globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window)
    globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window)
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true

    const reactModule = await import(pathToFileURL(path.join(reactDir, 'index.js')).href)
    const React = reactModule.default
    const act = reactModule.act
    const domClient = await import(pathToFileURL(path.join(domDir, 'client.js')).href)

    const createRoot = domClient.createRoot || domClient.default.createRoot

    const { GitfeedPage } = await import(pathToFileURL(bundle).href)
    const { groupedController } = await import('./fixtures.mjs')

    const t = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key)
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const calls = { railHidden: [], sizes: [], feeds: 0, actions: [], toggles: 0, escapes: 0, filters: [], folders: [], closes: 0 }

    // The command surface the page and its panes reach for. Only what they
    // call while a page with no rows is on screen, plus the toggle under test.
    function controller() {
      return groupedController({
        get() { return state },
        subscribe() { return function () {} },
        reader: { getSnapshot() { return state }, subscribe() { return function () {} } },
        getList() { return state.items },
        reconnect() {},
        mark() { return Promise.resolve() },
        select() {},
        closeArticle() { calls.closes += 1 },
        selectFeed() { calls.feeds += 1 },
        setFilter(next) { calls.filters.push(next) },
        setQuery() {},
        move() {},
        toggleRead() { calls.toggles += 1 },
        toggleStar() {},
        openCurrent() {},
        escape() { calls.escapes += 1 },
        markAll() {},
        markCounts() { return { results: 0, source: 0, folder: 0, all: 0, folderName: null } },
        markEverything() {},
        undoMark() {},
        dismissToast() {},
        releaseSticky() {},
        trimSticky() {},
        setHold() {},
        heldCount() { return 0 },
        articleHeight() { return undefined },
        setArticleHeight() {},
        releaseHeld() {},
        countInView() { return 0 },
        markGroup() {},
        markFeed() {},
        markFolder() {},
        setGroupBy() {},
        setHideEmpty() {},
        setMarkOnScroll() {},
        setShowDigest() {},
        setInterestOrder() {},
        digest() { return '' },
        setFolderOpen(name, next) { calls.folders.push([name, next]) },
        setPaneSizes(patch) { calls.sizes.push(patch) },
        setRailHidden(hidden) { calls.railHidden.push(hidden) },
        addFeed() { return Promise.resolve(true) },
        removeFeed() { return Promise.resolve(true) },
        setFeedFolder() { return Promise.resolve(true) },
        runAction(name) { calls.actions.push(name); return Promise.resolve() },
        mount() {},
        unmount() {},
        dispose() {},
        feedTitle(id) { return id },
        feedFolder() { return '' },
        groupKey() { return 'g' },
      })
    }

    const base = {
      status: 'ready', error: null, loadError: null, loadedOnce: true,
      items: [], byId: new Map(), itemsVersion: null,
      fresh: new Set(), read: new Set(), starred: new Set(),
      feeds: [], feedMap: new Map(), ranks: new Map(),
      reader: { hideEmptyFeeds: true, markReadOnScroll: true, groupBy: 'none' },
      git: null, schedule: [], version: null, repo: '/tmp/gitfeed', allowGit: false,
      filter: 'unread', query: '', searchIds: null, feedId: null, current: null,
      groupBy: 'none', hideEmpty: null, markOnScroll: null, showDigest: null,
      interestOrder: null, folderOpen: {}, railW: 220, listH: 340, railHidden: false,
      listEpoch: 1, busy: {}, toast: null,
    }
    let state = base

    const container = window.document.getElementById('root')
    const root = createRoot(container)
    const page = controller()
    const useReader = (selector) => selector(state)
    async function render() {
      await act(async function () {
        root.render(React.createElement(GitfeedPage, { controller: page, t: t, useReader: useReader }))
      })
    }

    await render()
    const shownRail = container.querySelector('.gf-feedrail')
    ok(shownRail !== null, 'the page draws the source list beside the rows')
    ok(container.querySelectorAll('.gf-splitter').length === 1,
      'and one splitter, the rail\'s, with no article open', container.querySelectorAll('.gf-splitter').length)
    // The control is the list's own, in its header corner — not the page bar,
    // where the app's sidebar toggle already is. Its label says what pressing
    // it does, like the app's own toggle.
    const fold = container.querySelector('.gf-rail-head button[aria-label]')
    ok(fold !== null && fold.getAttribute('aria-label') === 'action.collapseSources',
      'the list folds from its own header', fold && fold.getAttribute('aria-label'))
    ok(container.querySelector('.gf-toolbar button[aria-label="action.collapseSources"]') === null,
      'and the page bar carries no second panel control')
    ok(container.querySelector('.gf-listpane') !== null, 'the rows are drawn next to it')

    // The control folds the list: the page is told, not the DOM.
    await act(async function () {
      fold.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(calls.railHidden.length === 1 && calls.railHidden[0] === true,
      'pressing it asks for the list to be folded', calls.railHidden)

    // The pane's easing is off while the divider is dragged: the edge has to
    // follow the pointer rather than chase it (the app's frames do the same for
    // their columns).
    const splitter = container.querySelector('.gf-railpane .gf-splitter')
    await act(async function () {
      splitter.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 300 }))
    })
    ok(container.querySelector('.gf-page').hasAttribute('data-dragging'), 'a drag turns the pane\'s easing off')
    await act(async function () {
      window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true }))
    })
    ok(!container.querySelector('.gf-page').hasAttribute('data-dragging'), 'and letting go turns it back on')

    // Folding first fades the content in place while the pane clips it; only
    // when that fade is over does the rail leave and the spine arrive.
    state = Object.assign({}, base, { railHidden: true })
    await render()
    const pane = container.querySelector('.gf-railpane')
    ok(pane !== null && pane.className.includes('folded') && pane.className.includes('fading'),
      'the pane starts folding and its content fades where it stands', pane && pane.className)
    ok(container.querySelector('.gf-railclip .gf-feedrail') !== null,
      'the content is still mounted while it fades')
    ok(container.querySelector('.gf-spine') === null, 'and the spine has not arrived yet')
    ok(container.querySelector('.gf-listpane') !== null, 'the rows keep the width it gave up')

    // Past the fade the content leaves and the spine takes the spot: the control
    // the reader pressed went with it, so focus follows it there.
    await act(async function () { await sleep(220) })
    ok(container.querySelector('.gf-feedrail') === null, 'after the fade the folded list is gone')
    ok(container.querySelectorAll('.gf-splitter').length === 0,
      'nor is the drag handle that only resizes it', container.querySelectorAll('.gf-splitter').length)
    ok(container.querySelector('.gf-spine') !== null, 'a spine stands where the list was')
    const reopen = container.querySelector('.gf-spine button[aria-label]')
    ok(reopen !== null && reopen.getAttribute('aria-label') === 'action.expandSources',
      "and the spine's toggle offers to open the list again", reopen && reopen.getAttribute('aria-label'))
    ok(document.activeElement === reopen,
      'focus followed the control that left the DOM', document.activeElement && document.activeElement.getAttribute('aria-label'))

    // Unfolding mounts the content again at once — it fades in as the pane opens.
    await act(async function () {
      reopen.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(calls.railHidden.length === 2 && calls.railHidden[1] === false,
      'which asks for the list back', calls.railHidden)
    state = Object.assign({}, base, { railHidden: false })
    await render()
    const opening = container.querySelector('.gf-railpane')
    ok(opening !== null && !opening.className.includes('folded'),
      'the pane opens', opening && opening.className)
    ok(container.querySelector('.gf-feedrail') !== null, 'with its content mounted at once')
    ok(container.querySelector('.gf-spine') === null, 'and the spine gone')

    // The preferences panel changes the rows behind it, so it stays a popover;
    // what it must not do is advertise a dialog and then render a bare div.
    const prefsButton = container.querySelector('.gf-toolbar button[aria-label="action.prefs"]')
    ok(prefsButton !== null, 'the page bar offers the display preferences')
    ok(prefsButton.getAttribute('aria-haspopup') === 'dialog',
      'and says what it opens', prefsButton.getAttribute('aria-haspopup'))
    // A click focuses the opener in a browser, which the restore below relies on.
    await act(async function () { prefsButton.focus() })
    await act(async function () {
      prefsButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    const popover = container.querySelector('.gf-prefs')
    ok(popover !== null, 'pressing it shows the panel')
    ok(popover.getAttribute('role') === 'dialog' && popover.getAttribute('aria-label') === 'action.prefs',
      'which names itself as the dialog the opener advertises',
      popover.getAttribute('role') + '/' + popover.getAttribute('aria-label'))
    ok(popover.getAttribute('aria-modal') === 'false', 'and stays a non-modal one', popover.getAttribute('aria-modal'))
    ok(popover.contains(document.activeElement), 'the panel takes the focus it opened with',
      document.activeElement && document.activeElement.getAttribute('aria-label'))
    await act(async function () {
      prefsButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(container.querySelector('.gf-prefs') === null, 'and pressing it again puts the panel away')
    ok(document.activeElement === prefsButton, 'handing focus back to the control that opened it',
      document.activeElement && document.activeElement.getAttribute('aria-label'))

    // The reader owns its letters only while no dialog is up: a dialog covers
    // the page, and Escape there closes the dialog, not the reader.
    function press(key) {
      return act(async function () {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: key, bubbles: true }))
      })
    }
    await press('m')
    ok(calls.toggles === 1, 'a letter reads the list when the page has the keyboard', calls.toggles)
    await press('Escape')
    ok(calls.escapes === 1, 'and Escape is the reader\'s while nothing covers it', calls.escapes)
    globalThis.__gitfeedBehindModal = true
    try {
      await press('m')
      await press('Escape')
      ok(calls.toggles === 1 && calls.escapes === 1,
        'a dialog takes them both while it is up', [calls.toggles, calls.escapes])
    } finally {
      globalThis.__gitfeedBehindModal = false
    }
    await press('m')
    ok(calls.toggles === 2, 'and the list answers again once it closes', calls.toggles)

    // The settings panel is not modal — the list behind it still answers the
    // pointer — but the letters belong to the controls it focused, not to the
    // rows the reader cannot see it acting on.
    await act(async function () { prefsButton.focus() })
    await act(async function () {
      prefsButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(container.querySelector('.gf-prefs') !== null, 'the display panel is open again')
    const panelButton = container.querySelector('.gf-prefs button, .gf-prefs input')
    ok(panelButton !== null && document.activeElement === panelButton, 'with its first control focused',
      document.activeElement && document.activeElement.tagName)
    await press('m')
    ok(calls.toggles === 2, 'a letter there is not the reader marking the list behind it', calls.toggles)
    await act(async function () {
      prefsButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })

    // The page's filter row is the app's tablist, and the list is the panel it
    // names: one selected tab, one tab stop, and a panel that answers it.
    const tablist = container.querySelector('[role="tablist"]')
    ok(tablist !== null, 'the page draws its filters as the app tablist')
    const tabButtons = tablist === null ? [] : [...tablist.querySelectorAll('[role="tab"]')]
    ok(tabButtons.length === 3, 'with one tab per filter', tabButtons.length)
    const selectedTab = tablist === null ? null : tablist.querySelector('[role="tab"][aria-selected="true"]')
    ok(selectedTab !== null && selectedTab.textContent === 'filter.unread',
      "the reader's own filter is the one selected", selectedTab && selectedTab.textContent)
    const listPanel = container.querySelector('[role="tabpanel"]')
    ok(listPanel !== null && selectedTab !== null && listPanel.id === selectedTab.getAttribute('aria-controls'),
      'and the list is the panel that tab controls', listPanel && listPanel.id)
    ok(listPanel !== null && selectedTab !== null && listPanel.getAttribute('aria-labelledby') === selectedTab.id,
      'labelled by the tab that chose it', listPanel && listPanel.getAttribute('aria-labelledby'))
    const allTab = tabButtons.find((tab) => tab.textContent === 'filter.all')
    await act(async function () {
      allTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(calls.filters.length === 1 && calls.filters[0] === 'all', 'choosing a tab asks for that filter', calls.filters)

    // The status line marks each job with the app's state dot beside its words.
    state = Object.assign({}, base, {
      schedule: [{
        id: 'fetch', label: '', enabled: true, intervalMs: 600000, nextDueAt: null,
        lastRunAt: '2026-11-05T10:00:00.000Z', running: false,
        last: { ok: true, at: '2026-11-05T10:00:00.000Z', detail: null }, error: null,
      }],
    })
    await render()
    const done = container.querySelector('.gf-status [data-state]')
    ok(done !== null && done.getAttribute('data-state') === 'done',
      'a finished fetch is marked done beside its cadence', done && done.getAttribute('data-state'))
    state = Object.assign({}, base, {
      schedule: [{
        id: 'fetch', label: '', enabled: true, intervalMs: 600000, nextDueAt: null,
        lastRunAt: null, running: true, last: null, error: null,
      }],
    })
    await render()
    ok(container.querySelector('.gf-status [data-state="ongoing"]') !== null,
      'and a running one as ongoing')

    // A folder head is the app's disclosure row: the same row the tool surfaces
    // use, with the reader's count as its accessory.
    const feed = {
      id: 'f1', url: 'https://example.com/f.xml', title: 'One', folder: 'Research',
      siteUrl: 'https://example.com',
    }
    state = Object.assign({}, base, {
      feeds: [feed], feedMap: new Map([[feed.id, feed]]), hideEmpty: false,
    })
    await render()
    const folder = container.querySelector('[data-disclosure-row]')
    ok(folder !== null, 'a folder head is drawn as the app disclosure row')
    ok(folder !== null && folder.textContent.includes('Research'), 'which names the folder', folder && folder.textContent)
    ok(folder !== null && folder.getAttribute('role') === 'button' && folder.getAttribute('aria-expanded') === 'false',
      'as one button that says whether the folder is open',
      folder && folder.getAttribute('role') + '/' + folder.getAttribute('aria-expanded'))
    await act(async function () {
      folder.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(calls.folders.length === 1 && calls.folders[0][0] === 'Research' && calls.folders[0][1] === true,
      'and asks for the folder to open', calls.folders)

    // The open article is the page's third surface: an image in the feed HTML
    // opens at size, and the address the article already shows can be copied.
    const link = 'https://example.com/one'
    const body = '<p>a body</p><img src="https://example.com/a.png" alt="A picture">'
    const item = {
      id: 'i1', feed: 'f1', title: 'One', link: link,
      date: '2026-11-05T10:00:00.000Z', author: '', summary: body,
    }
    state = Object.assign({}, base, {
      items: [item], byId: new Map([[item.id, item]]), current: item.id,
    })
    await render()
    // The article opens in the list's own flow, under the row it belongs to:
    // one scroller, so reading carries on past it into the rows below.
    const scroller = container.querySelector('.gf-scroll')
    const activeRow = scroller === null ? null : scroller.querySelector('.gf-row.active')
    const article = scroller === null ? null : scroller.querySelector('.gf-article')
    ok(activeRow !== null, 'the row the article was opened from is marked as the open one')
    ok(article !== null, 'the article is drawn inside the list, not as a pane beside it')
    ok(
      scroller !== null && article !== null && activeRow !== null
      && [...scroller.children].indexOf(activeRow) < [...scroller.children].indexOf(article.parentElement),
      'and it follows that row in the scroll, with the rows still under it',
    )
    ok(container.querySelector('.gf-splitter.h') === null && container.querySelector('.gf-articlepane') === null,
      'so the list keeps the whole column: no divider, no article pane')
    // The article is under the list, so its own control is the way out of it —
    // and the end of the piece carries one too, so closing never means
    // scrolling back to the bar it opened under.
    const closeArticle = container.querySelector('.gf-article-actions button[aria-label="action.close"]')
    ok(closeArticle !== null, 'the open article carries its close control')
    // One bar, not a copy at each end: it pins to the top of the scroll while
    // the piece is read and is handed to the foot once the end is in view.
    const bars = container.querySelectorAll('.gf-article [class*="gf-article-bar"]')
    ok(bars.length === 1, 'the article draws its bar once, not once per end', bars.length)
    const articlePane = container.querySelector('.gf-listpane')
    ok(articlePane !== null && articlePane.hasAttribute('data-article-open'),
      'and the list says an article holds the top edge, so its section heads stop sticking')
    const bar = bars[0]
    ok(
      bar.querySelector('.gf-article-meta') !== null
      && bar.querySelector('button[aria-label="action.close"]') !== null,
      'with the source and the actions on it, the close included',
    )
    await act(async function () {
      closeArticle.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(calls.closes === 1, 'which asks the reader to close it, leaving the rows where they were', calls.closes)

    // An article whose row left the list is not drawn, and the list stops
    // behaving as if one were: the section heads key off the drawn entry, not
    // off the selection that outlived it.
    state = Object.assign({}, base, {
      items: [], byId: new Map([[item.id, item]]), current: item.id, feeds: [feed],
      feedMap: new Map([[feed.id, feed]]), hideEmpty: false,
    })
    await render()
    ok(container.querySelector('.gf-article') === null, 'a selection whose row is gone draws no article')
    const gonePane = container.querySelector('.gf-listpane')
    ok(gonePane !== null && !gonePane.hasAttribute('data-article-open'),
      'and the list does not claim an article holds its top edge')

    // Back to the item in the list, for the body assertions below.
    state = Object.assign({}, base, {
      items: [item], byId: new Map([[item.id, item]]), current: item.id,
    })
    await render()
    const image = container.querySelector('.gf-article-body img')
    ok(image !== null, 'the article body renders the feed image')
    ok(image !== null && image.getAttribute('referrerpolicy') === 'no-referrer',
      'asking for it with no referrer, so a hotlink check cannot answer it with a redirect',
      image && image.getAttribute('referrerpolicy'))
    await act(async function () {
      image.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    const lightbox = document.querySelector('[role="dialog"][aria-modal="true"]')
    const zoomed = lightbox === null ? null : lightbox.querySelector('img')
    ok(zoomed !== null && zoomed.getAttribute('src') === 'https://example.com/a.png',
      'clicking it opens the light box on that image', zoomed && zoomed.getAttribute('src'))
    ok(zoomed !== null && zoomed.getAttribute('alt') === 'A picture', 'which carries the image\'s alt text')
    ok(lightbox !== null && lightbox.getAttribute('aria-label') === 'image.preview',
      'and the reader\'s own dialog name', lightbox && lightbox.getAttribute('aria-label'))
    // The lightbox runs its own keyboard instead of registering a layer, so the
    // page has to notice the dialog it rendered rather than only the app's own.
    const beforeZoom = calls.toggles
    await press('m')
    ok(calls.toggles === beforeZoom, 'the light box takes the reader\'s letters while it is up', calls.toggles)
    await act(async function () {
      lightbox.querySelector('button[aria-label="action.close"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(document.querySelector('[role="dialog"][aria-modal="true"]') === null, 'and closing it returns the article')
    await press('m')
    ok(calls.toggles === beforeZoom + 1, 'with the page reading its keys again', calls.toggles)

    const copyButton = container.querySelector('.gf-article-actions button[aria-label="action.copyLink"]')
    ok(copyButton !== null, 'the article offers to copy its link')
    await act(async function () {
      copyButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(globalThis.__gitfeedCopied === link, 'pressing it copies the article address', globalThis.__gitfeedCopied)
    ok(container.querySelector('.gf-article-actions button[aria-label="action.copied"]') !== null,
      'and the control says so while it holds')

    await act(async function () { root.unmount() })

    // --- the Sidebar tab's reader is the same list ---
    // The tab beside a session has less room, and draws the same reader: the
    // article sits in the list's flow under its row. The split and the overlay
    // it replaced are gone, so nothing here may come back.
    const railBundle = path.join(out, 'rail.mjs')
    execFileSync(esbuild, [
      path.join(repoRoot, 'src', 'client', 'components', 'GitfeedRail.tsx'),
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
    const { GitfeedRail } = await import(pathToFileURL(railBundle).href)
    const railHost = document.createElement('div')
    container.appendChild(railHost)
    const railRoot = createRoot(railHost)
    const railState = Object.assign({}, base, {
      items: [item], byId: new Map([[item.id, item]]), current: item.id,
    })
    await act(async function () {
      railRoot.render(React.createElement(GitfeedRail, {
        controller: page, t: t, useReader: function (selector) { return selector(railState) },
      }))
    })
    const railScroll = railHost.querySelector('.gf-scroll')
    const railArticle = railScroll === null ? null : railScroll.querySelector('.gf-article')
    ok(railArticle !== null, 'the Sidebar reader draws the article in its list too')
    ok(railHost.querySelector('.gf-splitter') === null && railHost.querySelector('.gf-rail-article') === null,
      'with no divider and no article pane of its own')
    const railActive = railScroll === null ? null : railScroll.querySelector('.gf-row.active')
    ok(railActive !== null && [...railScroll.children].indexOf(railActive) < [...railScroll.children].indexOf(railArticle.parentElement),
      'and it follows the row it was opened from, keeping the rows below in the scroll')
    const railClose = railHost.querySelector('.gf-article-actions button[aria-label="action.close"]')
    ok(railClose !== null, 'the article under the row carries its own close control')
    const beforeRailClose = calls.closes
    await act(async function () {
      railClose.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    ok(calls.closes === beforeRailClose + 1, 'which asks the reader to close it', calls.closes)
    railState.current = null
    await act(async function () {
      railRoot.render(React.createElement(GitfeedRail, {
        controller: page, t: t, useReader: function (selector) { return selector(railState) },
      }))
    })
    ok(railHost.querySelector('.gf-article') === null, 'and with nothing open the list is only rows')

    // The ⋯ is a toggle: pressing it while the panel is open closes it. A press
    // that the outside-close handler reads as "outside" would close it on the
    // way down and let the click open it again.
    const more = railHost.querySelector('button[aria-label="action.more"]')
    ok(more !== null, 'the rail bar carries the panel trigger')
    async function tap(target) {
      await act(async function () {
        target.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }))
        target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      })
    }
    await tap(more)
    ok(railHost.querySelector('.gf-rail-menu') !== null, 'pressing it opens the panel')
    await tap(more)
    ok(railHost.querySelector('.gf-rail-menu') === null, 'and pressing it again closes it')
    await tap(more)
    const panel = railHost.querySelector('.gf-rail-menu')
    ok(panel !== null, 'opened once more')
    await act(async function () {
      railHost.querySelector('.gf-scroll').dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }))
    })
    ok(railHost.querySelector('.gf-rail-menu') === null, 'while a press anywhere else still closes it')
    await act(async function () { railRoot.unmount() })
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

finish()
