# Review: the list's scroll and update machine, 2026-12-08

Point-in-time review of the client list: the part that decides, for one viewport
pass, which rows are mounted, where the scroll offset goes when the entries
change under it, which rows are marked read, which retained rows are let go, and
whether a held arrival may land. Scope: `ItemList.tsx`, `window.ts`, the article
block and `bandParts` in `item-list-parts.tsx`, and the facts they read from
`derive.ts`, `controller.ts`, `transport.ts`, `transport-stream.ts`. Reviewed at
`4f1b708`; three findings were fixed while reviewing, so the code this describes
is `6ce20b3`. Gates at the end: lint 0 warnings / 0 errors, typecheck ok, 44/44
suites, build ok.

Verdict: **the rules are right and they are tested; the plumbing is what grows.**
Twenty-five commits have touched `ItemList.tsx` (+2,364/−1,203 with `window.ts`),
and each one landed correctly — but each landed as *five* edits, because a single
fact about the list has five homes. The growth is not in the number of rules. It
is in the number of places a rule has to be restated, and in a pass function that
stops at its first decision and depends on being run again to finish.

Three of the findings were live bugs, and two of those were in the newest commit:
the pass could not tell *why* it was running, so a change of filter closed the
article the reader had never scrolled away from, and a selection carried to the
first row landed a refresh's held rows on top of it. That is the shape of the
problem — the decisions are right one at a time, and the machine does not say
which one applies. The third is older: a pane the host keeps mounted but hides
was read as a live viewport at offset zero. All three are fixed (`6ce20b3`); the
rest is ordered work.

Nothing here is a suggestion to rewrite the list. Every finding names the
smallest change that removes it, and the two structural ones are ordered so the
first can land without the second.

---

## 1. What the machine actually is

A pass is not one function. It is a cycle of four stages, and the facts move
between four homes:

| home | what lives there | who writes it |
| --- | --- | --- |
| the render | `list` → `entries` → `offsets` → `band`, `scopeKey`, `articleIndex` | pure derivations, memoized |
| React state | `top`, `viewportH`, `pendingUnsub`, `measured` | the rAF pass, the observer, the article's measure |
| refs | `topRef`, `drawn`, `leftTop`, `raf`, `lastSelected`, `seen` | both passes |
| the controller / transport | `current`, `listEpoch`, `stickyRead`, `heldArrivals`, `hold`, the list cache | any pass, any surface |

The cycle, with what each stage can write:

```
scroll event ──► scrollNow ─┐
                            ├─► (rAF) band moved? ──► setTop ──► render
render ──► useLayoutEffect ─┴─► rebuildNow ──► settleNow ──► controller write
                                                    │              │
                                                    └──────────────┴──► render
sticky fade timer ──────────────────────────────────────────────────► releaseSticky
unmount ────────────────────────────────────────────────────────────► (nothing)
```

`settleNow` (ItemList.tsx:185) is reachable from *both* branches: from the rAF
pass with the DOM's fresh offset, and from the end of `rebuildNow` with the offset
it just applied. It makes up to five decisions — release held arrivals, close an
off-window article, trim settled rows, mark rows read, time the dwell clock — and
it makes the first one that fires, then returns (lines 191, 206, 218, 227). That
convention is written down ("one write per pass, in the order the reader would
expect") and it is what keeps the cycle terminating. It is also what makes the
machine stateful: the decisions it did *not* reach are re-derived on the next
render, against entries that the write may have replaced.

Since `6ce20b3` the pass also knows its cause (`'scroll'` or `'rebuild'`, line
171), because two of the decisions only make sense for the reader's own scroll.

## 2. Findings

Each one is a fact that can be wrong in a frame the reader sees, or a contract a
later change can break silently. Ordered by how much they constrain future work.

### F1. A pass could not say why it was running — so a filter change closed the article [fixed, 6ce20b3]

The close and the held-arrival landing are decisions about the *reader's* scroll.
Both were taken on every pass, and a rebuild moves the offset itself:

```js
} else if (previous.scope !== view.scopeKey) {
  // A new filter, search, or source is a new list: it starts at its own top.
  target = 0
```

With a piece open on a row below the first window, switching the filter left
`lastSelected === current`, so no reveal ran, `target` stayed 0, and the pass
decided the block was below the window and closed it. The model doc said the
opposite ("article open / close | … the list is untouched"), and no test covered
the route. The fix is a cause on the pass; it also made the doc's wording ("a
block the reader has *scrolled* wholly past") true, which it was not.

### F2. The top latch could not tell a scroll from the machine moving the reader [fixed, 6ce20b3]

`leftTop` was set by any pass above the top and honoured by any pass at it. A
selection carried to the first row jumps to zero (ItemList.tsx:360-362), so
"press `j` on the first row after a refresh" landed the held rows *on top of the
selected row* — the movement invariant 3 exists to prevent — and the reveal had
already been consumed, so nothing re-revealed it. Only a scroll may set or honour
the latch now.

### F3. A hidden pane was a live viewport at offset 0 [fixed, 6ce20b3]

The host keeps a docked tab mounted while it hides it (the right Sidebar's
Session container is `hidden={!active}`), and a hidden scroller reports
`clientHeight 0` and `scrollTop 0`. The pass read both as the reader's position:
`el.clientHeight || view.height` invented a 600px window, `settled =
el.scrollTop` wrote 0 into the offset it remembered, and the next show wrote that
0 back over the reader's place. `articleOutOfBand`'s `height <= 0` guard could
never fire because the call site had already replaced 0 with a default. A zero
box is now "no viewport": the pass keeps what it remembers and writes nothing.

### F4. There are two viewport machines and one controller [open]

`plugin.ts` creates one controller and registers two surfaces with it — the page
and the Sidebar tab — each mounting its own `ItemList`. The per-viewport facts
(`top`, `drawn`, `leftTop`, `lastSelected`, `seen`) are per-instance; the shared
facts (`current`, `stickyRead`, `heldArrivals`, `hold`) are written by whichever
instance ran last:

- `setHold(view.listLen > 0)` (ItemList.tsx:293) is last-writer-wins, so a Sidebar
  list that is empty — or filtered to nothing — clears the hold the page is
  relying on, and a refresh lands rows under the page's reader;
- either surface may `closeArticle()`, `trimSticky()` or `releaseHeld()` on
  behalf of the other (the cause gate removed the hidden-pane route, not the
  visible one);
- both run the same reveal, so both fight over one `current`.

`docs/history/list-state-2026-11-13.md` says "a surface" but every invariant is
written for one.
**Smallest fix:** make `hold` a count keyed by surface, and refuse the decisions
this instance does not own (close only when the block is in this instance's own
rendered band; trim only from the painted instance). The honest alternative, if
the two surfaces really are one reader, is to hoist the per-viewport refs into
the controller — same seam as §4.

### F5. "Listed" has no owner, and every rule adds another exception [open]

`listOf` (derive.ts:189-207) answers "is this row in the list" from five
predicates, two of which are *keeps* added by different commits for the same
class of report: `stickyRead` (a transport set) and `item.id !== view.current` (a
controller field).

The class is not closed. The `current` exemption is written into the Unread
branch only (derive.ts:201); the Starred branch does not have it (derive.ts:202).
Under **Starred**, unstarring the open row — one click on the article's own star
— takes the row out of the list while `current` still names it, so the block is
not drawn and the article is "open" in a view that shows nothing:

```
items a1, a2; starred a2; filter 'starred'; current a1
listOf(view)     → ['a2']    the open row is gone
entriesOf(list)  → ['a2']    no article entry: the block vanished in place
```

`withInline` takes the graceful path (no row, no block), and the state stays
`current: 'a1'`: `Esc` closes a block that is not on screen. That is the 3.12.0
report one filter over, and nothing covers it — the Starred cases in
`tests/derive.test.mjs` assert what the *filter* does, not what happens to the
open row.

The same fact is restated in four more places, each with its own argument:
`settledAbove(..., held)` (window.ts:74), `holdKeyOf` (ItemList.tsx:151), the
list cache key (controller.ts:347), and the auto-close (ItemList.tsx:205).
**Smallest fix:** one `kept: ReadonlyMap<string, 'pointer' | 'open' | 'fade'>`
owned by the controller, handed to `listOf` as one set; `settledAbove` and
`holdKeyOf` read the same map instead of taking `held`. One fact, one home, and
"does this row stay listed" becomes a single test instead of a filter matrix.

### F6. The pass is an early-return chain, not a plan [open]

The five decisions cannot fire in one pass: each returns. So the order of the
decisions *is* the order they appear in the source, and the rest is deferred to a
render whose inputs the first decision may have changed:

- every decision computes its inputs when it runs, from the render's snapshot, so
  a decision's correctness depends on where it sits relative to the ones above
  it — the `at <= AT_TOP` branch has to come before the trim, or a released
  arrival would be trimmed in the same pass;
- the read timing (lines 220-246) is skipped on any pass that wrote, so a scroll
  that both trims and reads marks its rows on the next pass. Harmless today, but
  a pass is not a closed set of decisions: finishing one requires a second pass.
- the cause (`6ce20b3`) is a first step: the same question — "which decisions
  apply here" — is now asked in two places, the caller and the function body.

**Smallest fix:** make the pass a pure function over an explicit input —
`passOf({entries, offsets, groupFloor, itemIndex, articleIndex, top, height,
cause, read, filter, markOnScroll, current, kept, drawn})` → `{top, writes:
Write[]}` with `Write = {kind: 'mark'|'trim'|'release'|'close'|'hold', …}` — and
apply the writes after the frame in the order the function returned. No early
exits, no re-entry required to finish, and every rule becomes testable the way
`tests/window.test.mjs` already tests `scrollAfterRebuild` and `settledAbove`.
This is the cheapest structural cut and it does not change a single rule.

### F7. Two anchoring algorithms, and the close branch is incomplete [open]

`rebuildNow` has two answers for "the entries changed under the viewport": the
generic one (`scrollAfterRebuild`, line 335) and the close one (lines 326-333),
which pays only for the block's above-edge part:

```js
target = Math.max(0, at - articleAbove(previous.entries, previous.offsets, at))
```

Anything else that left above the edge in that render is not paid for. The keep
is not what lists the open row any more — `current` is (F5) — and `clearSticky`
empties the keep on a scope change, so: switch filter, scroll past the piece,
close → the read row goes back to its filter *in the same rebuild as the block*,
and the offset is short by one row. The list jumps 66px (46px in the plain
density) under the reader. A section whose fade timer fired between the two
renders costs a whole section's height.

**Smallest fix:** compose instead of branching. `withoutArticle(entries, offsets,
top)` → `{entries, offsets, top}` (subtract `min(h, max(0, top − blockTop))`, drop
the entry, re-derive the offsets), then run the *existing* `scrollAfterRebuild`
between that result and the next entries. Both current outcomes reproduce by hand
— the auto-close case, and the close-while-reading case where the surviving row
after the block takes the edge — and any row that left above the edge in the same
render is now paid for by the rule that already knows how.

### F8. The scroll rAF rides the closure of an older render [open]

`scrollNow` schedules at most one rAF and the pending callback keeps the `view`,
`top` and `settle` it was created with, but nothing invalidates it when a new
render supplies a new `view`. The pass can therefore decide against a list that
no longer exists: a scope change clears `stickyRead` and replaces the entries, and
the queued pass then calls `mark(..., keepList = true)`, whose `shown` set is
built from the *new* `getList` (controller.ts:424) — re-populating `stickyRead`
with rows the scope change had just released, so they stay listed in Unread.

**Smallest fix:** keep the current view in a ref (`refs.view.current = view` on
each render) and have the rAF read it; `settle` then needs no `useCallback` and
cannot go stale.

### F9. Two copies of "what the last paint drew" [open]

`drawn` records entries, offsets and scope (line 373); `lastSelected` records the
selection (line 350). Both mean "the last pass", with different key sets, written
at different points in the same function. Nothing can make them disagree today,
but any early return added between them splits them.

**Smallest fix:** put `current` in `drawn` — `{entries, offsets, scope, top,
current, height}` — and compare the render's `current` against it. One record of
what the last paint showed, which is also what F6's pass needs as its `prev`.

### F10. Three offsets and four heights, six readers [open]

| fact | copies |
| --- | --- |
| scroll offset | `top` (state), `refs.topRef`, `el.scrollTop` |
| viewport height | `viewportH` (state), `view.height` (`viewportH \|\| 600`), `el.clientHeight` |

The split is deliberate — a render cannot read the element, a scroll pass must
not re-render — but the two passes take their geometry from different members on
purpose, and `scrollNow` compares a band computed at `node.clientHeight` with a
band rendered at `viewportH || 600`. On first paint those differ, so the first
scroll pass can re-render for a band that did not move, and `scrollReads` times
rows over a window the band was not drawn at. (F3 removed the worst case: a zero
box no longer reaches either.) **Smallest fix:** one `useViewportGeometry()` that
owns `top`, `viewportH`, `topRef`, the ref, `onScroll`, and `place(target)`
(write, read back the clamp, record); `h` stops being a parameter nobody can
check, and the clamp read-back (lines 366-370) stops being each caller's job.

### F11. `hold` is a derived fact that is stored, and nothing owns its lifetime [open]

`rebuildNow` writes it every render from `view.listLen > 0`; the controller
stores it (controller.ts:457); the stream reads it to decide whether arrivals are
held (transport-stream.ts:58, 143). Unmount clears nothing (`transport.ts:361`
only closes the stream), and `holdNow` only compensates for the empty-list case
(controller.ts:164-170). A surface that goes away with a list on screen leaves the
flag true, so a later refresh holds rows for a list nobody is showing. It
self-heals visibly — held rows are counted and offered — so it has never hurt,
but it is the shape of state that becomes a bug the day something else reads it.
**Smallest fix:** set it from the mount refcount the transport already owns, or
clear it in an effect cleanup next to `controller.unmount()`.

### F12. The list cache key is a contract nothing enforces [open]

`getList` caches on `[filter, query, feedId, listEpoch, current]`
(controller.ts:347). It deliberately omits `read`, `starred`, `stickyRead` and
`heldArrivals`, because a mark must not move rows under the pointer — the epoch
is the only thing that lets a read change rebuild the rows. The 3.12.0 report
was, mechanically, *this key missing one of `listOf`'s inputs*, and it took a
release to notice. A future rule that makes `listOf` depend on another field will
be silently cached out the same way. **Smallest fix:** derive the key from the
derivation's own inputs — a `ListView`-shaped record whose keys are the cache key
— or have `listOf` take a memoized view object and key on its identity.

### F13. Two reads during render that are not reads [open]

`getList()` (ItemList.tsx:508) writes `rec.listCache` while rendering, and
`heldCount()` (line 546) reads a transport set that no version tracks. React 19
may render twice or throw a render away; a discarded render still writes the
cache. The pill's count is correct only because every change to `heldArrivals`
arrives with a data commit. **Smallest fix:** publish both in the snapshot (the
list is already derivable from `state`).

### F14. Smaller seams [open]

- **"At the top" exists three times**: `top <= AT_TOP` (render), `refs.leftTop`
  (latch), and `windowOf`'s `anchor === null`. Only the latch is stateful, and it
  is the one no other value can reconstruct.
- **`windowOf`'s anchor is computed twice**: `scrollAfterRebuild` ignores
  `band.anchor.key` and re-derives the index (window.ts:240). If the top-edge rule
  changes, this copy silently keeps the old one.
- **`ArticleSide` is dead information**: `'above' | 'below'` is returned
  (window.ts:89-125) and consumed as a boolean (ItemList.tsx:205). The one place a
  side could matter — how much to pay back — is recomputed by `articleAbove`.
- **Three bands per pass**: `view.band` (render), a fresh `windowOf` inside
  `settleNow` (line 211), and `next` in `scrollNow`; `scrollReads` computes its
  own visible range a fourth time (window.ts:317).
- **`withInline` splices its argument** (derive.ts:333). Safe today because
  `entriesOf` just built that array; unsafe the day anyone passes a memoized list.
- **`entriesFor` reaches into the controller** for feed titles (ItemList.tsx:47)
  while its memo depends on `order`, not on `state.feedMap`; a rename updates only
  because `sourceOrder` happens to return a fresh object every time.
- **The empty view keeps the old offset**: the `!el` branch resets it now, so the
  header's `atTop` is honest, but nothing lands the held rows an empty list is
  supposed to take (invariants 3 and 5 disagree for one frame-state).
- **`TRIM_AT = 24` is a flat list's only exit.** Read rows within 23 of the band
  stay listed until a scope change. Invariant 4 is honest about it; the batch is
  deliberate (one rebuild per 66px is what the batching avoids), so this is a
  rule to state, not to fix.

## 3. Why it keeps growing

A rule lands as five edits, because the five homes in §1 each need one:

1. a predicate in `listOf` (or a new field in `ReaderView`),
2. a compensating argument in a second derivation (`settledAbove`'s `held`,
   `exhaustedGroups`'s `hold`, `holdKeyOf`'s floor),
3. an early return in the pass (or, now, a `cause` in its signature),
4. a branch in `rebuildNow`,
5. a test in the suite, plus the doc paragraph that explains the exception.

The rules are individually correct and every one is tested; the cost is paid in
the *number of homes*, which is why each new rule feels like a patch. The two
structural cuts (F5 and F6) move the homes from five to two: one answer to "which
rows are listed" and one answer to "what does this pass decide". F7 through F10
then have an obvious place to live.

## 4. Where to cut, in order

Each step is self-contained, lands green, and does not depend on the next. The
first four are `ItemList`-local; the fifth is the deep one.

1. **`passOf`** (F6) — turns the chain into a plan. Keeps every rule and comment;
   moves the decisions' inputs into one struct and their tests into the
   `window.test.mjs` style. Risk: a decision that today *relies* on being skipped
   has to be ordered explicitly.
2. **Geometry** (F10) — one owner for the offset, the height and the clamp.
   Risk: none visible; this is a rename plus a read-back in one place.
3. **`drawn` carries `current`** (F9) — retires `lastSelected`. Risk: none.
4. **Close by composition** (F7) — `withoutArticle` + the existing anchor rule,
   with both hand-computed cases as tests. Risk: the close-while-reading outcome
   has to stay exactly as it is.
5. **`kept`** (F5) — one set with reasons, read by `listOf`, `settledAbove`,
   `holdKeyOf` and the pass. This is the one that stops the *class* of bug behind
   the last three reports (the vanished row, the Starred hole, the kept row left
   behind). Risk: it touches the transport, the controller, the derivation, the
   list and its tests in one commit; the four cuts above make it smaller.
6. **Per-surface record** (F4) — `hold` as a count, refs hoisted or ownership made
   explicit, so the two mounted surfaces cannot act for each other.
7. The rest as they come: the view ref (F8), `hold`'s lifetime (F11), the cache
   key (F12), the untracked reads (F13), F14's cluster.

## 5. What not to do

- **No state-machine library.** The rules are four pure functions and one pass;
  the complexity is in the facts, not in the transitions.
- **Do not move the DOM reads into React state.** The reason the rebuild reads
  `el.scrollTop` back is that the browser clamps; a state copy reintroduces the
  stale frame.
- **Do not merge the two anchoring answers into one rule.** They answer different
  questions: "keep the entry under the edge" (a rebuild) and "the piece the
  reader was inside is gone, continue with the row after it" (a close). They
  should be *composed*, not unified — which is F7.
- **Do not add `read` to the list cache key.** That is the bug the design avoids:
  a mark would move rows under the pointer. The epoch is the mechanism that lets a
  read change rebuild deliberately.
- **Do not trim below the batch size in a flat list.** One rebuild per row is what
  the batching exists to prevent.

## 6. Gaps in the suite

The model doc's invariants are well covered; these are the holes this review
found. The first three are closed by `6ce20b3`; the rest are named with the
finding that would close them.

| gap | finding |
| --- | --- |
| a scope change with a piece open not closing it | F1 — **added** |
| a selection carried to the top not landing held rows | F2 — **added** |
| a pane with no box given no offset, and its place restored | F3 — **added** |
| an open article under Starred, unstarred from its own bar | F5 |
| a row that leaves the list in the same render as its block | F7 |
| a queued scroll pass after a scope change (sticky re-populated) | F8 |
| a panel unmounted while its list is on screen (`hold` left true) | F11 |
| a fade interrupted by updates (timer restarting) | F13 |
| two surfaces mounted on one controller | F4 |

## 7. Second reader

`machine-audit` went through the same files independently (read-only) while this
was written. Its findings are folded in where they added to or corrected the
list: F1, F2 and F3 are its §1, §3 and §2 (the first two it found from the code,
the third with the host's `hidden={!active}` container as evidence); F4 is its §5;
F8 is its §6; F11 is its §7; the top-edge and duplicate-anchor items in F14 are
its §9. It proposed trimming at one row for flat lists (§10) and this review
disagrees — one rebuild per row is what the batch avoids — and it read the pass's
"one write per pass" convention as sound, which §2/F6 also concludes but for a
different reason: the convention is sound, the *re-entry* it forces is the cost.

## 8. Follow-through

The review was written on one day and the work landed over the next two, so this
is where it stands rather than a rewrite of the record.

- **F1–F3** (the pass's cause, the top latch, the hidden pane) fixed in
  `6ce20b3`, with a component test each, and each test checked to fail with its
  fix reverted.
- **F6, the first cut** — the pass is a plan: `passOf` in `window.ts` decides,
  the component applies the writes in the reader's order and stops at the first
  that acts, and the dwell clock and the top latch are its outputs rather than
  refs it reaches into. Every rule is unchanged, the existing component suite
  needed no edit, and the pass now has a unit suite of its own. What it does
  *not* do is let two writes act in one pass: several still rebuild the list, and
  the second one's inputs would be stale. That opens up once F7 composes the
  close into the anchor rule, because then the removals above the edge are paid
  for by one rule instead of two.
- **F10, the second cut** — `useViewport` owns the element ref, the drawn offset,
  the measured height, the DOM-fresh offset, the coalescing frame and `place()`
  (write, read the clamp back, sync the height). The frame's cancellation moved
  into the hook, so a commit cannot cancel a pending pass. A hook rather than a
  component, because the machine has one virtualized surface and the cycle reads
  better in one file.
- **F7, the third** — the close is a preprocessing step, not a second anchoring
  rule: `withoutArticle(entries, offsets, top)` splices the block out and takes
  its above-edge part out of the offset, and `scrollAfterRebuild` then answers
  everything else that left in the same render. The special branch is gone
  (`articleGone`/`articleAbove` with it), and a close that drops the open row no
  longer comes up one row short: the component test for that case lands on 726
  with the old pay-back and on the row with the composed one.
- **F9 and F8** — `drawn` now carries the selection as well (`{entries,
  offsets, scope, current}`), so `lastSelected` is gone and a rebuild compares
  against the one record of what the last paint showed; and the scroll frame
  reads `refs.view` (set by the layout effect that commits a render), so a pass
  scheduled before a scope change answers with the list that was committed
  rather than the one that heard the scroll.
- **F4, the `hold` half** — the flag is a set of surface ids: each mounted list
  says for itself whether it has rows, and unmounting removes its entry. The
  page and the Sidebar tab no longer overwrite each other, and a surface that
  goes away cannot leave a hold behind. The component case mounts a second list
  with no rows on the same controller and asserts the first one's hold survives
  it. The *ownership* half of F4 — refusing a close or a trim the instance did
  not see — is still open.
- **F5, the deep cut** — `listOf` draws by one map now: `kept`, a
  `ReadonlyMap<id, 'pointer' | 'open'>` the controller builds from the
  transport's keep and the open article. A kept row is listed whatever the
  filter says (the scope — source or query — still decides, because that is the
  reader asking for a different list), which closes the Starred hole the review
  proved: unstarring the open row used to drop it and the block with it. The
  trim no longer takes a `held` argument at all — the row an article hangs off
  is a release candidate like any other, because its listing rests on its own
  reason, not the pointer's keep. `countInViewOf` follows the same rule, and the
  component takes the count from the controller so there is one place it is
  computed. Covered at the derivation (the Starred case), the controller (open,
  unstar, still listed; close keeps it while the read keep holds; the trim then
  hands it back) and the pass (the open row is released like any other).
- **F12, the enforceability half** — the list's cache key now carries the
  transport's `rowStamp`, and the two sets that decide which rows are listed
  (`sticky`, `held`) are `StampedSet`s whose every mutation bumps it. A new view
  field cannot be silently cached out: `tests/architecture.test.mjs` reads the
  fields off `ReaderView` and requires each to be named in the key, in the epoch
  bucket, or in the stamped bucket — adding a fourth way is a decision the test
  has to grow. The view also lost the two fields `listOf` never read (`feeds`,
  `uncategorized`), which is how the ratchet can be exact.
- **F11** is closed by the `hold` cut: a surface that unmounts deletes its entry,
  so the flag cannot outlive the list that set it.
- **F13** is accepted, not fixed: the component reads the list, the count and the
  held count from the controller during render, and it is correct only because
  the store is synchronous and every change to those facts arrives with a
  publish. Publishing the derived list would rebuild it on every quiet refresh,
  which is the cost the epoch design exists to avoid. It stays a wart with a
  named reason rather than a fix.
- **The list's machinery, out of the component** — `ItemList.tsx` was 840 lines
  with seven hooks, the pass applier and the scroll rebuilds in it, so the
  component's composition was buried under the engine. It is 143 lines now (the
  component and its JSX) and `src/client/list-hooks.ts` holds the machinery; the
  eight orphaned doc comments the earlier extractions had left behind were
  deleted with it.
- **The command surface, grouped** — the Controller was 51 flat peers on one
  object (stable at 51 across v3.10.0, v3.11.0 and 3.12.0 — wide rather than
  growing), so `trimSticky` and `setRailWidth` were neighbours. Three members
  nothing called (`subscribe`, `markCounts`, `groupKey`) were deleted, and the
  rest moved under the nouns they act on: `list`, `reading`, `marks`, `scope`,
  `prefs`, `feeds`, `git` — 48 commands in eight named parts, with `get`,
  `reader`, `mount`, `unmount`, `dispose` and `dismissToast` left on the object
  itself. A rename across 66 call sites and the two DOM fixtures, no semantics
  touched.
- **The section fade** — the review listed it among the gaps, and it was a real
  defect: its timer was keyed on the entries array, which gets a new identity on
  every render (a toast, a marker, any publish), so the fade restarted before it
  could finish and a finished section stayed faded where it stood instead of
  leaving. The timer is keyed on the finished set now and reads the entries
  through a ref; the component test renders ten times inside the fade window and
  asserts the section still leaves — which fails with the old dependency.
- **F4's ownership half** is closed by *design*, and the reason is worth
  stating: the pass can only close a block its own `entries` draw
  (`articleOutOfBand` finds the article entry in this instance's list), and both
  mounted surfaces build the same entries from the same controller, so a close
  always belongs to the surface that saw the block leave its window. The
  remaining cross-surface case — one surface's band having scrolled past the
  piece while the other still shows it — is the reader's own scroll in the
  surface they scrolled, so no guard is wanted.
