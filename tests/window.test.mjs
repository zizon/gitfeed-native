// What the viewport mounts, where its top edge sits, and which rows scrolling
// past marked. These are the list's invariants, and until now each one lived
// only in a comment beside code that could not be exercised without a browser.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { esbuildBin, finish, ok, repoRoot } from './harness.mjs'

const esbuild = esbuildBin()

if (esbuild === undefined) {
  console.log('skip the viewport suite (no esbuild to compile the client module)')
  finish()
} else {
  const out = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-window-'))
  const bundle = path.join(out, 'window.mjs')
  try {
    execFileSync(esbuild, [
      path.join(repoRoot, 'src', 'client', 'window.ts'),
      '--bundle',
      '--format=esm',
      '--platform=node',
      `--outfile=${bundle}`,
      '--log-level=warning',
    ])
    const windowModule = await import(pathToFileURL(bundle).href)
    const {
      articleOutOfBand, entryInView, groupFloorOf, lowerBound, offsetIndex, passOf, scrollAfterRebuild,
      scrollReads, settledAbove, windowOf, withoutArticle,
    } = windowModule

    const row = (id, h = 10) => ({ kind: 'row', key: id, item: { id: id }, h: h })
    const header = (key, h = 10) => ({ kind: 'group', key: `group:${key}`, group: { key: key, label: key, items: [] }, h: h })
    const rows = (n) => Array.from({ length: n }, (_, i) => row(`r${i}`))
    const pass = (entries, patch) => {
      const offsets = offsetIndex(entries)
      return windowOf(Object.assign({
        entries: entries,
        offsets: offsets,
        groupFloor: groupFloorOf(entries),
        top: 0,
        height: 100,
        groupBy: 'none',
      }, patch))
    }

    // lowerBound: the first entry that starts at or after an offset.
    const flat = rows(100)
    const flatOffsets = offsetIndex(flat)
    ok(lowerBound(flatOffsets, 0) === 0, 'an offset at the top reads as entry zero')
    ok(lowerBound(flatOffsets, 205) === 20, 'an offset inside a row reads as that row', lowerBound(flatOffsets, 205))
    ok(lowerBound(flatOffsets, 1000) === 100, 'an offset at the very end reads as one past the last row')
    ok(flatOffsets.length === 101 && flatOffsets[100] === 1000, 'the offset index ends with the full height')

    // The mounted band, with its overscan on both sides.
    const band = pass(flat, { top: 200 })
    ok(band.start === 16 && band.end === 35, 'the band is the visible rows plus overscan', band)
    ok(pass(flat, { top: 995, height: 100 }).end === 100, 'the band never runs past the last row')
    ok(pass([], { top: 0 }).start === 0 && pass([], { top: 0 }).end === 0, 'an empty list mounts nothing')

    // The anchor: the row under the viewport edge, and how far into it.
    const anchored = pass(flat, { top: 205 })
    ok(anchored.anchor && anchored.anchor.key === 'r20', 'the anchor is the row under the edge', anchored.anchor)
    ok(anchored.anchor && anchored.anchor.delta === 5, 'the anchor keeps the edge offset into the row', anchored.anchor)
    ok(pass(flat, { top: 12 }).anchor === null, 'at the very top there is no anchor to hold')
    ok(pass(flat, { top: 13 }).anchor !== null, 'just below the top the anchor is kept')

    // Read on scroll: a row is read once it has been on screen for the dwell
    // and the viewport has scrolled past it. The clock is passed in, so the rule
    // is checked rather than waited for.
    const dwell = (entries, patch) => {
      const offsets = offsetIndex(entries)
      const index = new Map()
      entries.forEach((entry, i) => { if (entry.kind === 'row') index.set(entry.item.id, i) })
      return scrollReads(Object.assign({
        entries: entries,
        offsets: offsets,
        index: index,
        top: 0,
        height: 100,
        seen: new Map(),
        read: new Set(),
        now: 1000,
      }, patch))
    }
    const visible = dwell(flat, { top: 0 })
    ok(visible.entering[0][0] === 'r0', 'the rows on screen start their clock', visible.entering[0])
    ok(visible.readIds.length === 0, 'and none of them is read while still on screen')
    ok(
      dwell(flat, { top: 100, seen: new Map([['r0', 0]]) }).readIds.join(',') === 'r0',
      'a row seen for the dwell and then left behind is read',
    )
    ok(
      dwell(flat, { top: 100, seen: new Map([['r0', 999]]) }).readIds.length === 0,
      'a row that only flashed past is not read',
    )
    const flashed = dwell(flat, { top: 100, seen: new Map([['r0', 999]]) })
    ok(flashed.leaving.join(',') === 'r0', 'and its clock still stops', flashed.leaving)
    ok(
      dwell(flat, { top: 900 }).readIds.length === 0,
      'a drag to the bottom marks nothing it skipped',
    )
    ok(dwell(flat, { top: 0, seen: new Map([['r0', 0]]), now: 5000 }).readIds.length === 0, 'a row still on screen is not read')
    // A rebuild or a refresh moves rows under a still viewport. A row that
    // ended up below the band was never scrolled past, so it stays unread and
    // keeps its clock for a pass that does carry the band over it.
    const pushed = dwell(flat, { top: 0, seen: new Map([['r50', 0]]), now: 9000 })
    ok(pushed.readIds.length === 0, 'a row pushed out below the band is not read', pushed.readIds)
    ok(pushed.leaving.length === 0, 'and it keeps its clock', pushed.leaving)
    ok(
      dwell(flat, { top: 510, seen: new Map([['r50', 0]]) }).readIds.join(',') === 'r50',
      'the row is read once the viewport scrolls past it',
    )
    ok(
      dwell(flat, { top: 0, read: new Set(['r0']) }).entering.every(function (row) { return row[0] !== 'r0' }),
      'a row that is already read is not timed',
    )
    // The list scrolls one viewport past its last row, so the rows it ends on
    // leave the viewport like any other row once the reader scrolls into it.
    ok(
      dwell(flat, { top: 1000, seen: new Map([['r99', 0]]) }).readIds.includes('r99'),
      'the last row is read once the end screen scrolls past it',
    )
    ok(
      dwell(flat, { top: 995, seen: new Map([['r99', 0]]) }).readIds.length === 0,
      'a row still showing under the edge is not read',
    )
    ok(
      dwell(flat, { top: 1000, seen: new Map([['r99', 999]]) }).readIds.length === 0,
      'and the last row still has to have been seen for the dwell',
    )

    // The open article is the list's own block of flow. It is drawn under its
    // row, and it is what keeps that row listed, so the list only holds it while
    // some of it is on screen: a block the reader has scrolled the whole way past
    // is a piece nobody is reading, with a read row anchored behind it.
    const spliced = (n, at, h) => {
      const out = rows(n)
      out.splice(at, 0, { kind: 'article', key: 'article:a', itemId: 'a', h: h })
      return out
    }
    const underRow0 = spliced(100, 1, 50)
    const underOffsets = offsetIndex(underRow0)
    // The block sits at 10..60: r0 is 0..10, the piece 10..60, r1 from 60.
    ok(articleOutOfBand(underRow0, underOffsets, 0, 100) === null, 'a piece wholly in the window is being read')
    ok(articleOutOfBand(underRow0, underOffsets, 59, 100) === null, 'its last pixel on screen still counts as on screen')
    ok(articleOutOfBand(underRow0, underOffsets, 60, 100) === 'above', 'scrolled past its foot, it has left by the top edge')
    ok(articleOutOfBand(underRow0, underOffsets, 10, 100) === null, 'a piece starting at the edge is not past it')
    const lowArticle = spliced(100, 60, 50)
    const lowOffsets = offsetIndex(lowArticle)
    // The block sits at 600..650, the viewport is measured from the top.
    ok(articleOutOfBand(lowArticle, lowOffsets, 0, 601) === null, 'a piece starting at the bottom edge is in the window')
    ok(articleOutOfBand(lowArticle, lowOffsets, 0, 600) === 'below', 'a piece wholly past the bottom edge has left by it')
    ok(articleOutOfBand(lowArticle, lowOffsets, 100, 400) === 'below', 'the window, not the list, decides where the edges are')
    ok(articleOutOfBand(flat, flatOffsets, 900, 100) === null, 'with no article open there is nothing to close')
    ok(articleOutOfBand(underRow0, underOffsets, 60, 0) === null, 'an unmeasured viewport closes nothing')
    // A piece whose block has not answered yet carries the first frame's
    // estimate. Judging it by that says it is off screen while the reader is
    // inside it, and closing it takes the block — and the scroll — with it.
    const estimated = underRow0.map(function (entry) {
      return entry.kind === 'article' ? Object.assign({}, entry, { assumed: true }) : entry
    })
    const estimatedOffsets = offsetIndex(estimated)
    ok(articleOutOfBand(estimated, estimatedOffsets, 60, 100) === null,
      'a piece still carrying the estimate is not judged off screen, however far the reader has scrolled')
    ok(articleOutOfBand(estimated, estimatedOffsets, 5000, 100) === null,
      'which holds deep inside a long one, where the placeholder is far above the window')

    // Closing a piece is the block leaving the flow; the anchor rule answers the
    // rest of what moved with it, which is why this is a preprocessing step and
    // not a second anchoring rule.
    const closing = spliced(100, 1, 50)
    const closingOffsets = offsetIndex(closing)
    const midBlock = withoutArticle(closing, closingOffsets, 30)
    ok(
      midBlock.entries.length === closing.length - 1
        && !midBlock.entries.some(function (entry) { return entry.kind === 'article' }),
      'the block is out of the flow', midBlock.entries.length,
    )
    ok(midBlock.top === 10, 'the part of it above the edge comes out of the offset', midBlock.top)
    ok(midBlock.offsets[1] === 10 && midBlock.offsets[2] === 20,
      'and the rows after it move up by the block', midBlock.offsets.slice(0, 3))
    ok(withoutArticle(closing, closingOffsets, 100).top === 50,
      'a block wholly above the edge gives back its whole height')
    ok(withoutArticle(closing, closingOffsets, 0).top === 0,
      'a block wholly below it gives back nothing')
    const untouched = withoutArticle(flat, flatOffsets, 205)
    ok(untouched.entries === flat && untouched.offsets === flatOffsets && untouched.top === 205,
      'with no article open the list is handed back unchanged')

    // The pass: what one viewport pass asks the reader for. This is the list's
    // whole side-effect surface, so every rule is checked here against a
    // snapshot — including the two the component used to decide for itself.
    const indexOfRows = (entries) => {
      const map = new Map()
      entries.forEach((entry, i) => { if (entry.kind === 'row') map.set(entry.item.id, i) })
      return map
    }
    const decision = (patch) => {
      const entries = patch.entries || flat
      return passOf(Object.assign({
        entries: entries,
        offsets: offsetIndex(entries),
        groupFloor: groupFloorOf(entries),
        groupBy: 'none',
        itemIndex: indexOfRows(entries),
        top: 0,
        height: 100,
        cause: 'scroll',
        read: new Set(),
        filter: 'unread',
        markOnScroll: true,
        current: null,
        leftTop: false,
        seen: new Map(),
        now: 1000,
        trimAt: 24,
      }, patch))
    }
    const kinds = (plan) => plan.writes.map((write) => write.kind).join(',')

    // Back at the top after leaving it is where a refresh's held rows land, and
    // only the reader's own scroll can do that.
    const landed = decision({ leftTop: true })
    ok(kinds(landed) === 'releaseHeld' && landed.leftTop === false,
      'coming back to the top asks for the held rows', [kinds(landed), landed.leftTop])
    const rebuilt = decision({ leftTop: true, cause: 'rebuild' })
    ok(kinds(rebuilt) === '' && rebuilt.leftTop === true,
      'a rebuild that moved the offset to the top is not the reader coming back', [kinds(rebuilt), rebuilt.leftTop])
    ok(kinds(decision({ leftTop: false })) === '', 'nothing held and no latch lands nothing')
    const away = decision({ top: 100 })
    ok(away.leftTop === true && kinds(away) === '', 'leaving the top sets the latch and writes nothing', away.leftTop)

    // A piece the reader has scrolled whole past an edge is closed; a rebuild
    // that leaves it off the window is not the reader leaving it.
    const withPiece = spliced(100, 1, 50)
    ok(kinds(decision({ entries: withPiece, top: 0 })) === '', 'a piece in the window is left open')
    ok(kinds(decision({ entries: withPiece, top: 60 })) === 'closeArticle',
      'a piece scrolled past the top edge is closed')
    ok(kinds(decision({ entries: withPiece, top: 60, cause: 'rebuild' })) === '',
      'and a rebuild that left it there does not close it')
    ok(kinds(decision({ entries: lowArticle, top: 0, height: 600 })) === 'closeArticle',
      'a piece left below the window is closed as well')

    // The band lets go of read rows it left behind, in one batch, and never the
    // row the open article is drawn under.
    const readAbove = new Set(Array.from({ length: 26 }, (_, i) => `r${i}`))
    const released = decision({ top: 300, read: readAbove })
    const trimWrite = released.writes.find((write) => write.kind === 'trim')
    ok(kinds(released) === 'trim' && trimWrite.ids.length === 26,
      'a batch of read rows above the band is let go', [kinds(released), trimWrite && trimWrite.ids.length])
    ok(kinds(decision({ top: 300, read: new Set([...readAbove].slice(0, 23)) })) === '',
      'below the batch size nothing is let go')
    ok(kinds(decision({ top: 300, read: readAbove, filter: 'all' })) === '',
      'only the Unread list releases what it left behind')
    // The open row is a candidate for the batch like any other: the reason it
    // stays listed is its own (`kept`), not the pointer's keep the trim releases.
    const heldPlan = decision({ top: 300, read: readAbove })
    ok(heldPlan.writes.find((write) => write.kind === 'trim').ids.includes('r1'),
      'the row the open article hangs off is let go like any other read row',
      heldPlan.writes.find((write) => write.kind === 'trim').ids)

    // The rows the scroll read are marked only once they have been seen for the
    // dwell and the band has carried the edge over them.
    const readPlan = decision({ top: 100, seen: new Map([['r0', 0]]), now: 5000 })
    ok(kinds(readPlan) === 'mark' && readPlan.writes[0].ids.join(',') === 'r0',
      'a row seen for the dwell and scrolled past is read', kinds(readPlan))
    ok(kinds(decision({ top: 100, seen: new Map([['r0', 0]]), now: 500 })) === '',
      'a row that only flashed past is not read')
    const untimed = decision({ top: 100, seen: new Map([['r0', 0]]), now: 5000, markOnScroll: false })
    ok(kinds(untimed) === '' && untimed.seen.size === 0,
      'with the preference off nothing is timed and the clock is dropped', [kinds(untimed), untimed.seen.size])
    ok(!decision({ top: 100, seen: new Map([['gone', 0]]) }).seen.has('gone'),
      'a clock for a row the list no longer holds is dropped')
    ok(decision({ top: 100 }).seen.has('r10'),
      'and a row the band just showed starts its clock')
    ok(kinds(decision({ top: 100, seen: new Map([['r0', 0]]), now: 5000, read: new Set(['r0']) })) === '',
      'a row already read is neither timed nor marked')

    // The order is the reader's: land what is held, close what was scrolled
    // away from, let the band's rows go, and only then count the read.
    const together = decision({
      entries: withPiece, top: 400, read: readAbove, leftTop: true,
      seen: new Map([['r30', 0]]), now: 5000,
    })
    ok(kinds(together) === 'closeArticle,trim,mark',
      'every decision can be asked for in one plan, in the reader\'s order', kinds(together))

    // A rebuild under a live viewport: the entry under the edge has to stay
    // under the edge. This is the transition the component applies before it
    // paints, and the one whose absence showed up as the list jumping.
    const rebuild = (next, top) => scrollAfterRebuild({
      prev: flat,
      prevOffsets: flatOffsets,
      next: next,
      nextOffsets: offsetIndex(next),
      top: top,
      height: 100,
      groupBy: 'none',
    })
    const named = (prefix, n) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`))
    ok(rebuild(flat, 205) === 205, 'a rebuild that changed nothing keeps the viewport where it was', rebuild(flat, 205))
    ok(rebuild(flat, 0) === 0 && rebuild(flat, 5) === 0, 'at the top the viewport stays at the top', [rebuild(flat, 0), rebuild(flat, 5)])
    const grown = named('new', 3).concat(flat)
    ok(rebuild(grown, 205) === 235, 'rows inserted above are paid for in scroll offset, not in the text moving', rebuild(grown, 205))
    const shrunk = flat.slice(3)
    ok(rebuild(shrunk, 205) === 175, 'rows removed above are given back the same way', rebuild(shrunk, 205))
    const trimmed = flat.filter((entry) => entry.key !== 'r20')
    // r21 was 5px below the edge; it is still 5px below the edge afterwards.
    ok(rebuild(trimmed, 205) === 195, 'when the anchored row itself is gone, the row below it takes the place the edge had', rebuild(trimmed, 205))
    const cut = flat.slice(25)
    ok(rebuild(cut, 205) === 0, 'when everything up to the anchored row went, the list starts at its top', rebuild(cut, 205))
    ok(rebuild([], 205) === 0, 'an empty list has no position to hold')
    const taller = flat.map((entry) => Object.assign({}, entry, { h: 20 }))
    const tallerTarget = rebuild(taller, 205)
    ok(tallerTarget === 405, 'a row that got taller keeps the edge inside the row it was in', tallerTarget)
    // The band that follows the rebuilt list covers the viewport: the whole
    // point is that the painted frame is consistent with the rows it draws.
    const cases = [
      [grown, 205, rebuild(grown, 205)],
      [shrunk, 205, rebuild(shrunk, 205)],
      [trimmed, 205, rebuild(trimmed, 205)],
    ]
    for (const [next, top, target] of cases) {
      const nextOffsets = offsetIndex(next)
      const band = windowOf({ entries: next, offsets: nextOffsets, groupFloor: groupFloorOf(next), top: target, height: 100, groupBy: 'none' })
      ok(
        nextOffsets[band.start] <= target && nextOffsets[band.end] >= Math.min(nextOffsets[next.length], target + 100),
        'the band drawn after a rebuild covers the viewport it was put back on',
        [band.start, band.end, target],
      )
    }

    // The sticky section header stays mounted under the edge.
    const grouped = []
    grouped.push(header('Alpha'))
    for (let i = 0; i < 30; i++) grouped.push(row(`a${i}`))
    grouped.push(header('Beta'))
    for (let i = 0; i < 30; i++) grouped.push(row(`b${i}`))
    const floors = groupFloorOf(grouped)
    ok(floors[0] === 0 && floors[15] === 0 && floors[31] === 31, 'each row names its own section header', floors.slice(0, 3))
    // The header covering the band is reported for pinning; the band itself
    // stays at the overscan, so a tall section costs one header, not its rows.
    const beta = pass(grouped, { top: 500, height: 100, groupBy: 'folder' })
    ok(beta.start === 46 && beta.headerIndex === 31, 'a row deep in a section reports its header, not its rows', beta)
    const alpha = pass(grouped, { top: 250, height: 100, groupBy: 'folder' })
    ok(alpha.start === 21 && alpha.headerIndex === 0, 'the first section reports its header too', alpha)
    const nearHeader = pass(grouped, { top: 340, height: 100, groupBy: 'folder' })
    ok(nearHeader.headerIndex === null, 'a header already inside the band needs no pin', nearHeader)
    ok(pass(grouped, { top: 500, height: 100 }).headerIndex === null, 'without grouping nothing is pinned')

    // The regression this guards: one section holding thousands of rows must
    // still mount only the band. The archive really has a 2,334-row section.
    const huge = [header('Fresh')]
    for (let i = 0; i < 3000; i++) huge.push(row(`f${i}`))
    const deep = pass(huge, { top: 20000, height: 600, groupBy: 'folder' })
    ok(deep.end - deep.start <= 80, 'a three-thousand-row section mounts only the band', deep.end - deep.start)
    ok(deep.headerIndex === 0, 'and reports the one header it needs', deep.headerIndex)
    const ungrouped = pass(grouped, { top: 250, height: 100, groupBy: 'none' })
    ok(ungrouped.start === 21, 'with no grouping the band is the plain overscan', ungrouped.start)

    // Rows a scroll left behind: read rows above the band. A grouped list lets
    // them go by fading their section; a flat one has no section, which is why
    // the band is the rule there.
    const read = new Set(['r0', 'r1', 'r5', 'r30'])
    const settled = settledAbove(flat, 16, read)
    ok(settled.join(',') === 'r0,r1,r5', 'read rows above the band are settled', settled)
    ok(settledAbove(flat, 0, read).length === 0, 'nothing above the top is settled')
    ok(settledAbove(flat, 16, new Set()).length === 0, 'an unread list settles nothing')
    ok(settledAbove(flat, 500, read).length === 4, 'a scroll past the end settles every read row above it')
    ok(settledAbove(grouped, 40, new Set(['a29', 'b0'])).join(',') === 'a29,b0', 'section headers are not rows to settle')
    // The row the open article hangs off is a candidate like any other: what
    // keeps it listed is its own reason, not the pointer's keep this releases.
    ok(settledAbove(flat, 16, read).join(',') === 'r0,r1,r5',
      'every read row above the band settles, whichever row the article is on',
      settledAbove(flat, 16, read))
    // The band carries an overscan, so "is it mounted" and "does the reader see
    // it" are different questions: the article's bar asks the second one.
    const sight = [row('a', 66), row('b', 66)]
    const sightOffsets = offsetIndex(sight)
    ok(entryInView(sight, sightOffsets, 0, 0, 100) === true, 'a row inside the viewport is in view')
    ok(entryInView(sight, sightOffsets, 1, 0, 100) === true, 'one straddling the bottom edge is in view')
    ok(entryInView(sight, sightOffsets, 0, 70, 100) === false, 'a row scrolled above the viewport is not')
    ok(entryInView(sight, sightOffsets, 2, 0, 100) === false, 'an index past the end is not in view')
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

finish()
