# Review: the Host's state machine, 2026-12-08

Point-in-time review of the Host half at `7251a1e`: the published state and the
stream that carries it, the two write queues, the fetch job and the git sync.
Scope: `service-snapshot.ts`, `live.ts`, `service-core.ts`, `service.ts`,
`service-commands.ts`, `store.ts`, `fetch.ts` (the write path),
`git.ts`, `interest.ts`, `scaffold.ts`, `jobs.ts`/`runner.ts` as far as they
schedule the two jobs, plus the six suites that pin the write path. Gates at the
time: lint 0 / 0, typecheck ok, 44/44 suites, build ok. Nothing in the Host was
changed to write this document.

Verdict: **the state machine is coherent inside one process; what is not
coherent is its boundary to git.** The read path is serialized, the live copy is
pure, the per-file queue makes read-modify-write safe, and the tests pin the
parts that were once broken. But `pull` and `sync` act on a working tree whose
state they never check — and git answers `0` for a pull whose autostash reapply
conflicted — so the one class of bug that loses reader data has no guard at all.

Findings below are tagged **[bug]** (loses or doubles data today),
**[latent]** (a rule that holds only because the accident it guards against has
not happened) and **[convention]** (true by care, not by code). Every one names
the smallest change that removes it. §2 is the part the client needs: the
protocol contract it currently encodes in comments.

---

## 1. The machines

| machine | owner | what it must guarantee |
| --- | --- | --- |
| the read path | `service-snapshot.ts` | one snapshot per `/state`, `/stream` welcome, and probe: the version it names and the data it carries describe the same root |
| the live copy | `live.ts` | a revision per observable change; a delta that a surface at `rev - 1` can apply; a welcome when it cannot |
| the write queue (service) | `serialize()` in `service-snapshot.ts` | marks, stars, subscriptions, and the two snapshot builders never interleave |
| the write queue (file) | `serialized()` in `store.ts` | one read-modify-write per file, an atomic replace (temp + rename), an append that cannot be split |
| the fetch job | `fetch.ts` + `jobs.ts` | append, repair, prune in one order; the cache (`.local/`) is the only thing it writes |
| the sync job | `git.ts` + `jobs.ts` | pull, stage, commit, rebase, push on a checkout whose state it checked first |

The cycle a mark makes:

```
POST /mark ──► serialize(rec) ──► store queue(file) ──► append/rewrite
                                                    └─► live.mark() ──► delta ──► stream
GET /state ──► serialize(rec) ──► fileVersion ─► buildItems ─► buildSnapshot ─► live.apply ─► delta
```

and the cycle a run makes:

```
runner run ──► onRun ──► invalidate + refresh(force) ──► serialize(rec) ──► live.apply
            └─► nudge(sync job) ──► pull | sync ──► (git, no queue)
```

The last line is the seam: two drivers, one checkout, and only one of them
queued.

## 2. The protocol, as it stands

Six facts a client is entitled to rely on today, written down here because at
least three of them exist only as comments in the client:

1. **`version`** is a fingerprint of a fixed file set — `config.json`,
   `feeds.json`, `data/meta.json`, `read.ndjson`, `starred.ndjson`,
   `interest.ndjson`, `.local` meta, and every item shard — hashed as
   `path:size:mtimeMs` per file (`service-snapshot.ts:160-170`). It is a *change
   detector*, not a content hash: two writes with the same size in the same
   millisecond are invisible, and the label is measured *before* the data it
   describes is built, so a write that lands in between is labelled with the
   older version.
2. **`itemsVersion`** is the item model's fingerprint plus the ids of the
   followed feeds (`digestVersion`, `service-snapshot.ts:316-321`). So an
   unsubscribe moves it (rows leave the digest), a title change does not (rows
   stay), and an interest write does not (the rail order is load-time).
3. **`rev`** is the delta cursor. A delta carries only what moved *relative to
   the Host's held copy*, so it is valid only applied in order on top of the
   revision it names; `framesAfter` answers a welcome when the history cannot
   explain a revision (`live.ts:413-423`).
4. **Who may publish to the live copy**: `refresh()` and `getStateNow()` — both
   through `serialize()`, so they cannot interleave — and `mark()`/`star()`,
   which mutate it *after* their disk write lands
   (`service-commands.ts:61-70`). That ordering is what keeps an optimistic
   delta from being reverted by a snapshot read that raced the write.
5. **A write answer's `version` is not a cursor.** `POST /mark` answers with
   `fileVersion` read after the write (`service-commands.ts:74`); it describes
   the root, including shards the caller never loaded. The client refuses to
   adopt it, with a comment that says exactly why — and that refusal is the
   contract, not an implementation detail.
6. **The client keeps three sets because the Host's `read` set moves under it**:
   `stickyRead`, `heldArrivals`, and the open article's exemption. They are
   compensations for fact 4's eventual consistency, and they are the reason the
   client review's F5 (`kept`) needs this section to exist.

## 3. Findings

### H1. A pull can destroy a mark and still answer `ok: true` — and git can leave conflict markers in `read.ndjson` **[bug]**

`pull()` returns `ok: true` the moment `git pull --rebase --autostash` exits
zero (`git.ts:174-184`), and it looks for a half-finished rebase only to decide
whether to abort one it started:

```js
const output = await runGit(root, ['pull', '--rebase', '--autostash'])
return { ok: true, action: 'pull', output: output.trim() }
```

A rebase whose *autostash reapply* conflicts exits **0**, leaves the conflict in
the worktree, and leaves **no rebase in progress** — so `rebaseInProgress()` is
false and `conflictResult` never runs. Reproduced in a throwaway pair of clones
with this repo's shape:

```
$ git pull --rebase --autostash        # remote rewrote line 1, local uncommitted change to line 1
Applying autostash resulted in conflicts.
Your changes are safe in the stash.
EXIT=0
$ cat data/read.ndjson
<<<<<<< Updated upstream
{"id":"x1b"}
=======
{"id":"x1a"}
>>>>>>> Stashed changes
$ git status --porcelain=v2 → u UU …
```

`readNdjson` skips unparseable lines silently (`store.ts:107-111`), so the
reader's mark is gone from the set with no error, while the job reports
"pulled remote changes". The same shape on `data/meta.json` yields invalid JSON,
`readJson` returns `{}` (only `readJsonStrict` refuses), and every feed's title
and error disappear until the next fetch.

Why it is reachable: `pull`/`sync` do not share a lock with the write path —
`serialize()` orders marks against each other, never against git — so a mark
can land inside the autostash round trip. And the whole trigger is ordinary:
two machines, one unmarks while the other pulls.

**Smallest fix:** run `pull`/`sync` inside the same `serialize()` as the writes
(one lock per checkout), and after every pull check `git diff --name-only
--diff-filter=U`; a non-empty answer goes through `conflictResult` (the marks
are safe in the autostash — say so) instead of `ok: true`.

### H2. `sync()` stages and commits on a stopped rebase or an unmerged index **[bug]**

`sync()` has no state guard (`git.ts:240-288`). Because the sync job runs
`sync()` whenever the status line is dirty (`jobs.ts:222`), and a stopped rebase
*is* dirty, the automatic job does this while the reader is resolving a
conflict:

```
git add -- data/read.ndjson     ← resolves the unmerged path with the worktree bytes
git commit -m 'reader: sync state'   ← allowed on the rebase's detached HEAD
… then rebaseForSync fails, and the run is reported as an error
```

The marks now exist only in a commit on a detached HEAD; `git rebase --abort`,
the documented way out, discards them. The plugin's own message says to
"resolve it on a machine with a shell" and never mentions the commit. The
existing test pins the opposite intent for pull (`tests/git-conflict.test.mjs:86-87`:
"Pull does not abort a rebase it did not start") — sync has no such line.

**Smallest fix:** first statement of `sync()`: refuse when
`rebaseInProgress(root)` or `git diff --diff-filter=U` is non-empty, naming the
file. Two lines, and it also closes H1's commit path.

### H3. A custom feed's script is written into the root but nothing commits it **[bug]**

`sync()` stages a fixed list (`git.ts:250-252`) that does not include
`sources/`, while `scaffoldCustomFeed` writes `sources/<name>.mjs` there
(`custom.ts:300`) with no `nudge` (`service-commands.ts:119-131`). `feeds.json`
travels through Sync; the script it names does not — a second machine sees a
feed that can never load, and `readGitInfo`'s pathspec (`-- data feeds.json
config.json`, `git.ts:100`) cannot see it as dirty either.

**Smallest fix:** add `sources` to the staged targets (exists-checked), and
nudge the sync job after a scaffold.

### H4. A repair for a row that lives only in the committed archive can never land **[bug]**

The fetch always writes the cache (`dataDir: '.local'`, `service.ts:127`), while
the known-lengths map counts **both** stores (`archivedLengths` over
`buildItems`). So raising `summary.maxSummaryChars` books repairs for rows whose
longer body is needed in `data/`, and `writeRepairs` patches only
`plan.itemsDir` and scans only `plan.itemsDir` for its fallback
(`fetch.ts:804-846`). The repair is dropped without a message, every run, and
the setting looks broken.

**Smallest fix:** on a miss, append the longer row to the cache store — the
model already prefers the longer copy (`service-snapshot.ts:269-273`) — and log
the ids no shard carried.

### H5. `read.ndjson` is mutated, but `.gitattributes` declares it append-only **[latent, reported]**

The scaffold writes `data/interest.ndjson merge=union` and describes read state
as append-only (`scaffold.ts:31-36`), but "mark unread" deletes a line
(`service-commands.ts:45-51`, `updateNdjson`). The merge rule and the data type
disagree: a union driver cannot represent a deletion as a deletion, so two
machines disagreeing about one item have no way to resolve it and no conflict to
show.

My own reproduction attempt — a local unmark (uncommitted delete of one line)
against a remote append of a new line — merged *correctly*: the deletion and the
addition both survived. The second reader reported the opposite for overlapping
hunks, which I could not reproduce in that shape, so the failure is plausible but
**not demonstrated**. The finding stands on the mismatch itself, not on the
demonstration.

**Smallest fix (either):** store read/star as append-only events
(`{id, read:false}`) and derive the set in `buildSnapshot`; or drop `union` for
those files and let the conflict surface (which H1's fix then reports).

### H6. Two inventories of the archive disagree: what counts as dirty vs what is staged **[latent]**

`readGitInfo` asks `-- data feeds.json config.json` (`git.ts:100`); `sync`
stages `data/read.ndjson`, `data/starred.ndjson`, `data/interest.ndjson`,
`data/meta.json`, `feeds.json`, `config.json`, `data/items`, `.gitattributes`
and `.gitignore`, filtering out what does not exist (`git.ts:250-256`). Both
directions break: an `.gitattributes` change (the union rule the interest log
needs) is staged by sync but invisible to the dirty test that *chooses*
sync-or-pull, so it can sit uncommitted indefinitely; and a *deleted* tracked
file under `data/` is filtered out of the stage list, so the deletion can never
be committed while the worktree stays dirty forever.

**Smallest fix:** one exported target list, used by both; and stage with
`git add -A -- <paths>` so deletions count.

### H7. The attention log's duplicate check caches the log forever **[bug, small]**

`keysOf` reads `interest.ndjson` once per process and caches the set
(`interest.ts:66-72`). After a pull brings another machine's rows, the cache
still answers "not there", so the same act is appended a second time, and the
score counts it twice (the module's own contract: a duplicate is two votes).

**Smallest fix:** key the cache on the file's stat stamp, the way `shardRows`
already is.

### H8. `seedFromStars` checks-then-replaces outside any lock, and never runs on a scaffolded root **[bug]**

```js
try { await stat(file); return false } catch { /* No log yet */ }
…
await writeNdjson(file, rows)          // replaces the whole file
```

Two problems. The existence check is outside the queue while `attention`
appends (and `attention` is not inside `serialize()` at all,
`service-commands.ts:86-104`), so an append landing between the check and the
replace is wiped. And the starter tree *creates* an empty
`data/interest.ndjson` (`scaffold.ts:62`), so on any root this version scaffolds
`stat` succeeds and the seed — the one-time seeding from stars — never happens.

**Smallest fix:** `updateNdjson(file, rows => rows.length ? null : seeded)` and
decide by content, not existence; put `attention` inside the same queue.

### H9. Durability is asserted for a power cut but implemented for a process crash **[convention]**

`store.ts`'s header promises "a crash or a full disk leaves the previous
contents"; `writeAtomic` never `fsync`s the temp before renaming, so a power
loss can leave a zero-length `read.ndjson` — every mark gone, which is the
outcome the comment rules out. And `appendNdjson` does not check that the file
ends with a newline: a kill mid-append leaves a partial line, the next append
concatenates onto it, and `readNdjson` drops **both** rows.

**Smallest fix:** `fh.sync()` before the rename; on append, ensure the trailing
newline; log a dropped line instead of discarding it silently.

### H10. `conflictResult` names guessed files and swallows a failed abort **[convention]**

It always blames `feeds.json and config.json` (`git.ts:156-167`), though the
real conflicting path can be `sources/`, `data/meta.json`, or a shard, and its
`rebase --abort` failure is caught and dropped, so the message can tell the
reader to retry while the checkout is still mid-rebase.

**Smallest fix:** read `git diff --name-only --diff-filter=U` before aborting
and name it; log the abort failure.

## 4. Facts with more than one home

| fact | homes | who keeps them in step |
| --- | --- | --- |
| feed metadata | `data/meta.json` (committed) and `.local/meta.json` (cache) | `buildSnapshot` merges by `checkedAt` (`service-snapshot.ts:426-449`) — deliberate, and the only place that knows it |
| the archive inventory | `git` staged targets, `readGitInfo`'s pathspec, the fetch's store pair (`itemsDir`/`committedItems`), `scaffold.ts`'s merge rules, README's file list | nobody: H3, H4 and H6 are the four drifting apart |
| the interest log | the file, `knownKeys` (in-process cache), the star seed | nobody: H7, H8 |
| the dirty flag | the worktree, `gitCache`, `gitFacts`, and `markWorktreeDirty`'s correction | `markWorktreeDirty` (a write path correcting a cached read) |
| the read set | `read.ndjson` (one home, verified) | the client's three keeps are *its* copies of the same fact |

## 5. Where to cut

1. **One writer per checkout** (H1, H2). A single mutex shared by mark, star,
   attention, the subscription read-modify-write, and pull/sync's
   stash-rebase-push, plus one post-git `git diff --diff-filter=U` check that
   routes both the autostash conflict and a stopped rebase into the existing
   `conflictResult`. This is the only cut that stops data loss; everything else
   is tidiness.
2. **One inventory** (H3, H4, H6). A single exported table of what the archive
   is and what sync stages, used by the dirty test, the stage step, the fetch's
   repair path, and the scaffold's merge rules.
3. **The contract** (§2) written next to the protocol, so the client's keeps and
   its refusal to adopt a write's version stop being folklore.
4. Then the small ones: `sources/` (H3), the repair fallback (H4), the union
   decision (H5), the interest cache and seed (H7, H8), the fsync and trailing
   newline (H9), the conflict message (H10).

## 6. What the second reader checked and dropped

An independent read-only audit (`host-write-audit`) went through the same files.
Its findings are H1-H10 above; these were raised and then **disproven** on a
closer read, and are recorded so they are not re-investigated:

- *"A fetch appending to a shard while an unsubscribe rewrites it"* — `removeFeed`
  only rewrites `feeds.json`; the shards are untouched (`unsubscribe.test.mjs`
  pins it). The per-file queue's real purpose is two in-process writers of the
  *same* file, and its real gap is git.
- *"`git add data/items` stages `.tmp` files"* — the starter `.gitignore` has
  `*.tmp` and `git add <dir>` honours it.
- *"Read state has two homes"* — it does not; `read.ndjson`/`starred.ndjson` are
  the only homes (the client's sets are copies, not stores).
- *"A size+mtime fingerprint serves stale rows"* — a stale stamp forces a
  rebuild, and repairs always grow, so it self-heals.

H1's reproduction was re-run here independently (a pair of throwaway clones,
exit code, worktree and stash checked); H2-H4 and H6-H8 were verified by reading
the code paths each finding names; H5 is stated as a mismatch and explicitly
**not** demonstrated (my attempt merged cleanly); H9-H10 are conventions rather
than demonstrated.

## 7. Follow-through

H1 and H2 are fixed in the working tree, **uncommitted**, for review
(`git diff src/host tests/git-conflict.test.mjs`):

- one checkout lock — `rec.checkout` with `withCheckout()` in
  `service-snapshot.ts` — taken by the reader's writes (marks, stars, the
  interest append, the four subscription writes) and by `pull`/`sync`. The order
  is always checkout first, then the write queue, so a read never waits on a
  pull, and a pull never waits on a read;
- `sync()` refuses a checkout that is mid-rebase, or whose index has unmerged
  paths, before it stages anything;
- `pull()` and the sync's own rebase ask `git diff --diff-filter=U` after a
  zero exit and answer through a new `autostashConflict()`, which names the file
  and says the changes the pull set aside are in the stash.

Tests in `tests/git-conflict.test.mjs`: a stopped rebase is refused — the
assertion that fails without the guard is that no commit was made on top of it —
an autostash conflict is reported (`ok: false`, the file named, the stash entry
present), and the lock serializes two mutations. The first two were checked to
fail with the guard removed. Gates: lint 0 / 0, typecheck ok, 44/44 suites,
build ok.

Everything else in §5 is proposed, not started. No commit was made for this
document or for the fix: both wait for a human read of the diff.
