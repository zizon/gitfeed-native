// The reader's command surface, driven headlessly: the published snapshot, the
// list cache, the retained rows, and the request the transport sends. These are
// the rules the components rely on and the only place the client half had no
// test at all — every fix to it so far was reasoned about, not exercised.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { esbuildBin, finish, ok, repoRoot, skip, storeEngine } from './harness.mjs'

const engine = storeEngine()
const esbuild = esbuildBin()

if (engine === undefined || esbuild === undefined) {
  skip('the client state layer', 'no DSH checkout with the shared store engine')
} else {
  const out = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-controller-'))
  const entry = path.join(out, 'entry.ts')
  const bundle = path.join(out, 'controller.mjs')
  try {
    // One bundle for the three modules under test, so they share one engine.
    writeFileSync(entry, [
      `export { createController } from ${JSON.stringify(path.join(repoRoot, 'src/client/controller.ts'))}`,
      `export { createPrefs } from ${JSON.stringify(path.join(repoRoot, 'src/client/prefs.ts'))}`,
      '',
    ].join('\n'))
    execFileSync(esbuild, [
      entry,
      '--bundle',
      '--format=esm',
      '--platform=node',
      `--alias:@deepseek-ai/dsh-client-store=${engine}`,
      `--outfile=${bundle}`,
      '--log-level=warning',
    ])

    // The browser pieces the client half touches, reduced to what it reads.
    const storage = new Map()
    globalThis.localStorage = {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)) },
      removeItem: (key) => { storage.delete(key) },
    }
    globalThis.DOMParser = class {
      parseFromString(html) {
        return { body: { textContent: String(html).replace(/<[^>]*>/g, ' ') } }
      }
    }
    globalThis.document = {
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
    }

    // The stream the reader opens, driven by the test: the only path its state
    // arrives on now.
    class FakeEventSource {
      constructor(url) {
        this.url = url
        this.closed = false
        this.listeners = new Map()
      }
      addEventListener(name, listener) {
        const list = this.listeners.get(name) || []
        list.push(listener)
        this.listeners.set(name, list)
      }
      close() { this.closed = true }
      fire(name, data) {
        const event = { data: data === undefined ? undefined : (typeof data === 'string' ? data : JSON.stringify(data)) }
        for (const listener of this.listeners.get(name) || []) listener(event)
      }
    }
    let lastSource = null
    globalThis.EventSource = class extends FakeEventSource {
      constructor(url) {
        super(url)
        lastSource = this
      }
    }

    // One Host: it records the commands it receives, and the test tells its
    // surfaces what changed.
    const host = {
      items: [],
      read: [],
      starred: [],
      feeds: null,
      marks: [],
      stars: [],
      attention: [],
      interest: {},
      queries: [],
      searchSignals: [],
    }
    const feed = { id: 'f1', title: 'Feed one', folder: 'News', siteUrl: null, url: null, error: null, checkedAt: null }
    globalThis.fetch = async function (url, init) {
      const target = String(url)
      const body = init && init.body ? JSON.parse(init.body) : {}
      if (target.indexOf('/search') !== -1) {
        host.queries.push(body.query)
        host.searchSignals.push(init && init.signal)
        const needle = String(body.query || '').trim().toLowerCase()
        const ids = host.items
          .filter((row) => `${row.title} ${String(row.summary).replace(/<[^>]*>/g, ' ')}`.toLowerCase().includes(needle))
          .map((row) => row.id)
        return { ok: true, status: 200, json: async function () { return { ok: true, ids } } }
      }
      if (target.indexOf('/mark') !== -1) {
        host.marks.push({ ids: body.ids, read: body.read })
        if (body.read) for (const id of body.ids) if (host.read.indexOf(id) === -1) host.read.push(id)
        else host.read = host.read.filter((id) => body.ids.indexOf(id) === -1)
        return { ok: true, status: 200, json: async function () { return { ok: true, changed: body.ids.length } } }
      }
      if (target.indexOf('/attention') !== -1) {
        host.attention.push({ kind: body.kind, item: body.item, feed: body.feed })
        return { ok: true, status: 200, json: async function () { return { ok: true, recorded: true } } }
      }
      if (target.indexOf('/star') !== -1) {
        host.stars.push({ ids: body.ids, star: body.star })
        for (const id of body.ids) {
          if (body.star) { if (host.starred.indexOf(id) === -1) host.starred.push(id) }
          else host.starred = host.starred.filter((kept) => kept !== id)
        }
        return { ok: true, status: 200, json: async function () { return { ok: true, changed: body.ids.length } } }
      }
      return { ok: true, status: 200, json: async function () { return { ok: true } } }
    }

    const { createController: createReader, createPrefs } = await import(pathToFileURL(bundle).href)
    const t = function (key, params) { return params ? `${key}:${JSON.stringify(params)}` : key }
    const item = (id, title) => ({
      id: id, feed: 'f1', title: title, link: `https://example.com/${id}`,
      date: new Date().toISOString(), author: '', summary: `<p>${title} body</p>`,
    })
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const ids = (controller) => controller.list.getList().map((row) => row.id)
    /** Every surface the test opened, and the stream it opened it on. */
    const streams = new Map()
    function createController(t, prefs) {
      const controller = createReader(t, prefs)
      controller.mount()
      streams.set(controller, lastSource)
      return controller
    }
    // The whole state, as the Host would announce it to a surface that holds
    // no revision it can extend.
    function welcome() {
      return {
        t: 'welcome',
        protocol: 1,
        rev: Date.now(),
        version: `v${host.items.length}-${host.read.length}`,
        itemsVersion: `m${host.items.length}`,
        items: host.items,
        feeds: host.feeds || [feed],
        read: host.read.slice(),
        starred: host.starred.slice(),
        reader: { hideEmptyFeeds: true, markReadOnScroll: true, groupBy: 'none' },
        interest: host.interest,
        repo: '/tmp/gitfeed-root',
        allowGit: false,
        git: null,
        schedule: [],
      }
    }
    const loaded = async function (controller) {
      const source = streams.get(controller)
      source.fire('open')
      source.fire('welcome', welcome())
      await sleep(0)
      return controller
    }

    // --- a stored rail width is not narrowed on the way in ---
    storage.set('gitfeed.prefs', JSON.stringify({
      groupBy: null, hideEmpty: null, markOnScroll: null, showDigest: null,
      folderOpen: {}, railW: 300,
    }))
    const sized = createController(t, createPrefs())
    ok(sized.get().railW === 300, 'a stored width comes back as it was stored', sized.get().railW)
    sized.prefs.setRailWidth(5000)
    ok(sized.get().railW === 460, 'and a wider request is clamped to the range the constant names', sized.get().railW)
    sized.prefs.setRailWidth(10)
    ok(sized.get().railW === 150, 'as is a narrower one', sized.get().railW)
    sized.dispose()
    storage.clear()

    // --- a snapshot that still carries the old list widths opens ---
    // The list is one column now, so the entries that sized a list pane have no
    // reader left; they are dropped rather than carried into the layout.
    storage.set('gitfeed.prefs', JSON.stringify({
      groupBy: null, hideEmpty: null, markOnScroll: null, showDigest: null,
      folderOpen: {}, railW: 220, listW: 430, listH: 340,
    }))
    const upgraded = createController(t, createPrefs())
    ok(upgraded.get().railW === 220, 'an older snapshot opens with the width it stored', upgraded.get().railW)
    const written = JSON.parse(storage.get('gitfeed.prefs'))
    ok(!('listW' in written) && !('listH' in written), 'and the list sizes it replaced are not carried along', written)
    upgraded.dispose()
    storage.clear()

    // --- the source list collapses as a preference, not a session flag ---
    // A stored snapshot from before the panel could be hidden says nothing
    // about it, and the panel starts shown.
    storage.set('gitfeed.prefs', JSON.stringify({
      groupBy: null, hideEmpty: null, markOnScroll: null, showDigest: null,
      folderOpen: {}, railW: 300, listH: 340,
    }))
    const panel = createController(t, createPrefs())
    ok(panel.get().railHidden === false, 'the source list starts shown', panel.get().railHidden)
    panel.prefs.setRailHidden(true)
    ok(panel.get().railHidden === true, 'the reader can hide it', panel.get().railHidden)
    ok(panel.get().railW === 300, 'and its width is kept for when it comes back', panel.get().railW)
    ok(JSON.parse(storage.get('gitfeed.prefs')).railHidden === true,
      'the choice is stored for the next visit', storage.get('gitfeed.prefs'))
    panel.prefs.setRailHidden(false)
    ok(panel.get().railHidden === false && JSON.parse(storage.get('gitfeed.prefs')).railHidden === false,
      'and bringing it back is stored as well', storage.get('gitfeed.prefs'))
    panel.dispose()
    storage.clear()

    // --- a read row leaves at once, and a scope change is a new list ---
    const controller = createController(t, createPrefs())
    host.items = [item('a', 'Alpha'), item('b', 'Beta')]
    host.read = []
    await loaded(controller)
    ok(ids(controller).join(',') === 'a,b', 'the list is the loaded rows', ids(controller))

    // Marking a row read takes it out of the Unread list in the same render,
    // whatever marked it: nothing keeps it listed.
    controller.reading.mark(['a'], true)
    ok(ids(controller).join(',') === 'b', 'a row marked read leaves the unread list at once', ids(controller))
    host.read = ['a']
    host.items = [item('c', 'Gamma'), item('a', 'Alpha'), item('b', 'Beta')]
    await loaded(controller)
    ok(ids(controller).join(',') === 'c,b', 'and a rebuild does not bring it back', ids(controller))

    // Escape is a scope change: the query goes.
    controller.scope.setQuery('beta')
    await sleep(0)
    ok(ids(controller).join(',') === 'b', 'a search narrows the list', ids(controller))
    controller.reading.escape()
    ok(ids(controller).join(',') === 'c,b', 'Escape clears the query and the whole list is back', ids(controller))

    // A change of scope closes the open piece: its row is not in the new list,
    // and keeping its block would put a piece the reader did not choose at the
    // top of a list it does not belong to. A rebuild of the same scope does not
    // come through here, which is what keeps one across a refresh.
    controller.reading.select('b')
    ok(controller.get().current === 'b', 'a selected row is the open piece', controller.get().current)
    controller.scope.setFilter('all')
    ok(controller.get().current === null, 'and a filter change closes it', controller.get().current)

    // Opening an article keeps its row listed while the block hangs off it;
    // closing the piece lets the row go like any other read row.
    controller.scope.setFilter('unread')
    host.items = [item('e', 'Epsilon')].concat(host.items)
    await loaded(controller)
    controller.reading.select('e')
    ok(ids(controller).includes('e'), 'opening an article keeps its row listed', ids(controller))
    ok(controller.get().read.has('e'), 'and reads it', [...controller.get().read])
    controller.reading.closeArticle()
    ok(!ids(controller).includes('e'), 'closing the piece drops the row it was read through', ids(controller))
    host.read = host.read.concat(['e'])
    await loaded(controller)
    ok(!ids(controller).includes('e'), 'and the row stays gone after a rebuild', ids(controller))

    // --- starring a row without opening it ---
    // The list is the only surface with the archive in front of it, so its star
    // acts on the row it sits on rather than on whatever article is open.
    host.items = [item('s1', 'Star one'), item('s2', 'Star two')]
    host.read = []
    host.starred = []
    const starring = createController(t, createPrefs())
    await loaded(starring)
    ok(starring.get().current === null, 'no article is open when a row is starred')
    starring.reading.toggleStar('s2')
    ok(starring.get().starred.has('s2'), 'the row is starred at once', [...starring.get().starred])
    await sleep(20)
    ok(host.stars.length && host.stars.at(-1).ids.join() === 's2' && host.stars.at(-1).star === true,
      'and the Host is asked for that row', host.stars)
    ok(host.marks.filter((mark) => mark.ids.includes('s2')).length === 0, 'starring a row does not mark it read')
    starring.scope.setFilter('starred')
    ok(ids(starring).join(',') === 's2', 'the Starred filter lists it', ids(starring))
    starring.reading.toggleStar('s2')
    ok(!ids(starring).includes('s2'), 'unstarring it in the Starred view drops the row at once', ids(starring))
    ok(starring.get().starred.size === 0, 'and the mark is gone', [...starring.get().starred])
    starring.dispose()

    // --- the open row is kept whatever the filter says ---
    // Under Starred, unstarring the open row used to drop it — and the article
    // drawn under it — while the reader was looking at it: the exemption had
    // been written into the Unread branch only. One map of reasons answers for
    // every filter now.
    host.items = [item('k1', 'Starred one'), item('k2', 'Starred two')]
    host.read = []
    host.starred = ['k1', 'k2']
    const keptOpen = createController(t, createPrefs())
    await loaded(keptOpen)
    keptOpen.scope.setFilter('starred')
    ok(ids(keptOpen).join(',') === 'k1,k2', 'the Starred view lists both rows', ids(keptOpen))
    keptOpen.reading.select('k1')
    keptOpen.reading.toggleStar('k1')
    ok(!keptOpen.get().starred.has('k1'), 'the open row is unstarred', [...keptOpen.get().starred])
    ok(ids(keptOpen).join(',') === 'k1,k2', 'and it is still listed, because the article hangs off it', ids(keptOpen))
    keptOpen.reading.closeArticle()
    // The open article is the only keep: once it closes, the filter has the row
    // back and the unstar the reader made decides.
    ok(ids(keptOpen).join(',') === 'k2', 'closing hands the row back to its filter', ids(keptOpen))
    keptOpen.dispose()

    // --- a refresh that lands under the reader moves no rows ---
    // A fetch brings rows older than the newest ones on screen, so they land
    // inside the band being read: inserting them there pushed every row below
    // them down, and the fade meant to soften that read as the page blinking.
    host.items = [item('r1', 'Row one'), item('r2', 'Row two'), item('r3', 'Row three')]
    host.read = []
    host.starred = []
    const still = createController(t, createPrefs())
    await loaded(still)
    ok(still.list.getList().length === 3, 'the list starts with the archive as loaded', still.list.getList().length)

    // The reader is scrolled into the list when the refresh lands.
    still.list.setHold('page', true)
    const added = item('r4', 'Row four')
    host.items = [host.items[0], host.items[1], added, host.items[2]]
    await loaded(still)
    ok(!ids(still).includes('r4'), 'a row that arrived under the reader is held back', ids(still))
    ok(still.list.getList().length === 3, 'and the rows being read do not move', still.list.getList().length)
    ok(still.list.countInView() === 4, 'the header still counts it as something to read', still.list.countInView())

    // Coming back to the top is where new rows belong.
    still.list.setHold('page', false)
    still.list.releaseHeld()
    ok(ids(still).includes('r4'), 'at the top the held row lands', ids(still))
    ok(still.list.getList().length === 4, 'and the list is whole again', still.list.getList().length)

    // --- the open article's row is not taken out from under it ---
    // A refresh can move the read state under the row the block is drawn in: a
    // mark from another surface. The reader is reading that block; losing its
    // row would take the block with it.
    host.items = [item('k1', 'Open one'), item('k2', 'Open two')]
    host.read = []
    host.starred = []
    const keeping = createController(t, createPrefs())
    await loaded(keeping)
    keeping.reading.select('k1')
    await sleep(0)
    ok(ids(keeping).join(',') === 'k1,k2', 'the row stays listed while the article is open', ids(keeping))
    // The list closes the piece itself once it has scrolled it off the window, so
    // the close has to say whether it closed one: a no-op must not republish the
    // snapshot a scroll pass is answering for.
    ok(keeping.reading.closeArticle() === true, 'closing the open article reports the close')
    ok(ids(keeping).join(',') === 'k2', 'closing gives the read row back to its filter', ids(keeping))
    ok(keeping.reading.closeArticle() === false, 'and closing again has nothing to report')

    // --- a list on screen is a position to protect, top or not ---
    // The surface says it is showing a list; the transport holds whatever a
    // refresh brings. The top is the place that used to be special-cased, and
    // it is exactly where a reader sits while the newest row is under them.
    host.items = [item('h1', 'Hold one'), item('h2', 'Hold two')]
    host.read = []
    host.starred = []
    const holding = createController(t, createPrefs())
    await loaded(holding)
    holding.list.setHold('page', true)
    ok(holding.list.heldCount() === 0, 'nothing is held while nothing new has arrived', holding.list.heldCount())
    host.items = [item('h0', 'Hold zero')].concat(host.items)
    await loaded(holding)
    ok(!ids(holding).includes('h0') && holding.list.heldCount() === 1,
      'a row that arrives on a list at its top is held, not inserted under the reader', ids(holding))
    ok(holding.list.countInView() === 3, 'and the count still says it is there', holding.list.countInView())
    holding.list.releaseHeld()
    ok(ids(holding).includes('h0'), 'asking for it lands it', ids(holding))
    ok(holding.get().fresh.has('h0'), 'and it fades in where it belongs', [...holding.get().fresh])

    // An act the reader asked for lands them too: the list may move because
    // they moved it.
    host.items = [item('h-1', 'Hold minus one')].concat(host.items)
    await loaded(holding)
    ok(!ids(holding).includes('h-1'), 'another arrival is held while the list is still', ids(holding))
    await holding.git.runAction('fetch')
    ok(ids(holding).includes('h-1'), 'an explicit refresh lands the rows it was holding', ids(holding))

    // The first frame of a new stream is the baseline, not a change to hold
    // back: a surface that just came on screen has no position yet.
    host.items = [item('h-2', 'Hold minus two')].concat(host.items)
    holding.git.reconnect()
    lastSource.fire('open')
    lastSource.fire('welcome', welcome())
    await sleep(0)
    ok(ids(holding).includes('h-2'), 'the first frame after reconnecting lands its rows', ids(holding))
    ok(holding.list.heldCount() === 0, 'and holds none of them', holding.list.heldCount())
    holding.dispose()

    // A scope change is the other way out: the reader moved the list themselves.
    still.list.setHold('page', true)
    host.items = [item('r5', 'Row five')].concat(host.items)
    await loaded(still)
    ok(!ids(still).includes('r5'), 'another arrival is held while reading', ids(still))
    still.scope.setQuery('row')
    await sleep(0)
    ok(ids(still).includes('r5'), 'a search lets the held row go with the old scope', ids(still))
    still.reading.escape()

    // With no surface asking to hold it, a refresh lands as it always did.
    const arriving = createController(t, createPrefs())
    host.items = [item('n1', 'New one')]
    host.read = []
    await loaded(arriving)
    host.items = [item('n2', 'New two')].concat(host.items)
    await loaded(arriving)
    ok(ids(arriving).join(',') === 'n2,n1', 'an unread arrival at the top is listed at once', ids(arriving))
    arriving.dispose()
    still.dispose()

    // --- a mark rebuilds the rows from what the reader holds, not from a load ---
    // Every mark used to be followed by a full /state load, which rebuilt the
    // rows, the count, and the digest text several times a second: the list
    // that flashed while it was being read. The row still leaves at once, from
    // the read set the reader published.
    host.items = [item('m1', 'Mark one'), item('m2', 'Mark two')]
    host.read = []
    host.starred = []
    const marker = createController(t, createPrefs())
    await loaded(marker)
    const rowsBefore = marker.list.getList().length
    ok(rowsBefore === 2, 'the list starts with both rows', rowsBefore)
    marker.reading.mark(['m1'], true)
    await sleep(500)
    ok(host.marks.some((mark) => mark.ids.includes('m1')), 'the mark reaches the Host', host.marks)
    ok(marker.list.getList().map((row) => row.id).join(',') === 'm2',
      'and the read row leaves the list at once', ids(marker))
    marker.dispose()

    // --- a query the reader replaced is cancelled, not just ignored ---
    // The Host's index build is the expensive part; a query nobody waits for
    // should stop where it is.
    host.queries = []
    host.searchSignals = []
    const searching = createController(t, createPrefs())
    host.items = [item('q1', 'Tides one')]
    host.read = []
    await loaded(searching)
    searching.scope.setQuery('tides')
    searching.scope.setQuery('one')
    await sleep(20)
    ok(host.searchSignals.length >= 2, 'both queries reached the Host', host.searchSignals.length)
    ok(host.searchSignals[0].aborted === true, 'and the replaced one was aborted', host.searchSignals.map((signal) => signal.aborted))
    ok(ids(searching).join(',') === 'q1', 'the newest answer is the one applied', ids(searching))
    searching.dispose()

    // --- an answer describes the query it answered ---
    // Between the keystroke and the Host's answer the box holds a query nothing
    // has answered yet: the previous answer is not it, so the list shows nothing
    // rather than rows that matched a different word.
    const answering = createController(t, createPrefs())
    host.items = [item('s1', 'Tides one'), item('s2', 'Mountains two')]
    host.read = []
    await loaded(answering)
    answering.scope.setQuery('tides')
    await sleep(30)
    ok(ids(answering).join(',') === 's1', 'the answer for the query in the box lists its rows', ids(answering))
    answering.scope.setQuery('mountains')
    ok(ids(answering).length === 0, 'and a query with no answer yet lists nothing, not the old answer', ids(answering))
    await sleep(30)
    ok(ids(answering).join(',') === 's2', 'until its own answer lands', ids(answering))
    answering.dispose()

    // --- a mark resolves when the Host has it ---
    const marking = createController(t, createPrefs())
    host.items = [item('k1', 'K one')]
    host.read = []
    await loaded(marking)
    await marking.reading.mark(['k1'], true, true)
    ok(host.marks.some((mark) => mark.ids.includes('k1')), 'a settled mark promise means the Host has it', host.marks.length)
    marking.dispose()

    // --- a 200 that says ok:false is a failure, decided in one place ---
    // A fetch that ran and failed answers `ok: false` under a 200: an answer,
    // not a status. The transport is where that becomes a rejection; three
    // commands used to re-check the field, and the fourth check sat two lines
    // above the catch that already handled the same failure.
    const originalFetch = globalThis.fetch
    globalThis.fetch = async function (url) {
      const target = String(url)
      if (target.indexOf('/feeds') !== -1) {
        return { ok: true, status: 200, json: async function () { return { ok: false, error: 'no feed at that URL' } } }
      }
      return { ok: true, status: 200, json: async function () { return { ok: false, output: 'two feeds failed' } } }
    }
    const refusing = createController(t, createPrefs())
    host.items = []
    host.read = []
    await loaded(refusing)
    const refusedAdd = await refusing.feeds.addFeed('https://example.com/none', 'News')
    ok(refusedAdd === false, 'a refused add answers false for the form', refusedAdd)
    ok(!!refusing.get().toast && refusing.get().toast.error === true && refusing.get().toast.text.includes('no feed at that URL'),
      'and the reason the Host gave is the one shown', refusing.get().toast)
    await refusing.git.runAction('fetch')
    ok(!!refusing.get().toast && refusing.get().toast.error === true && refusing.get().toast.text.includes('two feeds failed'),
      'a failed fetch is reported once, through the same path', refusing.get().toast)
    refusing.dispose()
    globalThis.fetch = originalFetch

    // --- attention: what the reader reads, recorded where the order comes from ---
    // The welcome is the only frame that carries the scores, and it sets the
    // order for the whole load: a source the reader reads comes first, and a
    // delta cannot move it.
    const attentive = createController(t, createPrefs())
    host.items = [item('o1', 'One'), item('o2', 'Two')]
    host.read = []
    host.starred = []
    host.interest = { f1: 2.5 }
    // Earlier sections selected and starred rows too; this section counts its own.
    host.attention = []
    await loaded(attentive)
    ok(attentive.get().ranks.get('f1') === 2.5, 'the welcome carries the order the rail will draw', Array.from(attentive.get().ranks.entries()))

    attentive.reading.select('o1')
    await sleep(0)
    ok(host.attention.length === 1 && host.attention[0].kind === 'open' && host.attention[0].item === 'o1' && host.attention[0].feed === 'f1',
      'opening a row is recorded against its source', host.attention)
    attentive.reading.select('o1')
    await sleep(0)
    ok(host.attention.length === 1, 'and opening it again in the same session is not a second act', host.attention)
    attentive.reading.toggleStar('o2')
    await sleep(10)
    ok(host.attention.some((act) => act.kind === 'star' && act.item === 'o2'), 'starring a row is a second one', host.attention)

    const source = streams.get(attentive)
    source.fire('delta', {
      t: 'delta',
      protocol: 1,
      rev: Date.now() + 10,
      version: 'v-next',
      itemsVersion: 'm-next',
      interest: { f1: 99 },
    })
    await sleep(0)
    ok(attentive.get().ranks.get('f1') === 2.5, 'a delta carrying newer scores leaves the order where the load put it', Array.from(attentive.get().ranks.entries()))

    attentive.prefs.setInterestOrder(false)
    ok(attentive.get().interestOrder === false, 'the switch turns the order off')
    ok(JSON.parse(storage.get('gitfeed.prefs')).interestOrder === false, 'and the choice is the browser remembers', storage.get('gitfeed.prefs'))
    attentive.dispose()
    host.attention = []

    // --- a digest is cached by the summary, not by its size ---
    // The open article's body arrives as a replacement for the summary it was
    // opened with. Two summaries of the same length are still two texts, and a
    // cache keyed by the length would have served the first one's digest.
    const digesting = await loaded(createController(t, createPrefs()))
    const summaryA = '<p>alpha alpha alpha alpha</p>'
    const summaryB = '<p>bravo bravo bravo bravo</p>'
    ok(summaryA.length === summaryB.length, 'the two summaries are the same size', [summaryA.length, summaryB.length])
    const digestItem = Object.assign(item('g1', 'Same size'), { summary: summaryA })
    const beforeDigest = digesting.git.digest(digestItem)
    digestItem.summary = summaryB
    streams.get(digesting).fire('delta', {
      t: 'delta',
      protocol: 1,
      rev: Date.now() + 30,
      version: 'v-digest',
      itemsVersion: 'm-digest',
      items: { updated: [digestItem], added: [], removed: [] },
    })
    await sleep(0)
    const afterDigest = digesting.git.digest(digestItem)
    ok(beforeDigest.length > 0 && beforeDigest !== afterDigest,
      'a summary replaced in place is digested again, not served from the cache', [beforeDigest, afterDigest])
    digesting.dispose()

    // --- a section title opens its group, read and unread ---
    const feedTwo = { id: 'f2', title: 'Feed two', folder: 'Weekly', siteUrl: null, url: null, error: null, checkedAt: null }
    const feedThree = { id: 'f3', title: 'Feed three', folder: null, siteUrl: null, url: null, error: null, checkedAt: null }
    host.feeds = [feed, feedTwo, feedThree]
    host.items = [
      item('n1', 'News one'),
      Object.assign(item('w1', 'Weekly one'), { feed: 'f2' }),
      Object.assign(item('u1', 'Loose one'), { feed: 'f3' }),
    ]
    host.read = ['n1']
    host.starred = []
    const sectioned = createController(t, createPrefs())
    await loaded(sectioned)
    ok(ids(sectioned).join(',') === 'w1,u1', 'the unread list starts without the read row', ids(sectioned))

    sectioned.scope.openGroup('folder', 'News')
    ok(
      sectioned.get().folder === 'News' && sectioned.get().feedId === null && sectioned.get().filter === 'all',
      'a folder section opens under All with no source scope',
      { folder: sectioned.get().folder, feedId: sectioned.get().feedId, filter: sectioned.get().filter },
    )
    ok(ids(sectioned).join(',') === 'n1', 'and lists the folder\'s read rows along with the unread ones', ids(sectioned))
    ok(sectioned.list.countInView() === 1, 'the header count includes them', sectioned.list.countInView())

    sectioned.scope.setFilter('unread')
    ok(ids(sectioned).join(',') === '', 'the Unread tab still filters inside the folder', ids(sectioned))
    sectioned.scope.openGroup('folder', 'News')
    ok(ids(sectioned).join(',') === 'n1', 'opening the same section returns it to All', ids(sectioned))

    sectioned.scope.openGroup('folder', t('feed.uncategorized'))
    ok(ids(sectioned).join(',') === 'u1', 'a folderless section opens its own source', ids(sectioned))
    sectioned.scope.openGroup('feed', 'f2')
    ok(
      ids(sectioned).join(',') === 'w1' && sectioned.get().feedId === 'f2' && sectioned.get().folder === null,
      'a source section opens that source under All',
      { rows: ids(sectioned), feedId: sectioned.get().feedId, folder: sectioned.get().folder },
    )

    sectioned.reading.escape()
    ok(
      sectioned.get().feedId === null && sectioned.get().folder === null,
      'Escape leaves both the source and the folder scope',
      { feedId: sectioned.get().feedId, folder: sectioned.get().folder },
    )

    sectioned.scope.openGroup('folder', 'News')
    sectioned.scope.selectFeed(null)
    ok(sectioned.get().folder === null, 'All items clears a folder scope as well as a source one', sectioned.get().folder)

    // The last source leaving a folder takes the group with it; a scope left
    // pointing at a group that no longer exists would only be an empty view.
    sectioned.scope.openGroup('folder', 'Weekly')
    host.feeds = [feed, feedThree]
    host.items = [item('n1', 'News one'), Object.assign(item('u1', 'Loose one'), { feed: 'f3' })]
    await loaded(sectioned)
    ok(sectioned.get().folder === null, 'a folder scope is dropped when its last source moves out', sectioned.get().folder)
    ok(ids(sectioned).join(',') === 'n1,u1', 'and the list falls back to every folder under the same filter', ids(sectioned))
    sectioned.dispose()
    host.feeds = null

    // --- a queued mark is sent before the surface goes ---
    const before = host.marks.length
    controller.reading.mark(['d'], true, true)
    controller.dispose()
    await sleep(20)
    ok(host.marks.length > before, 'a mark queued at dispose time still reaches the Host', host.marks.length - before)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

finish()
