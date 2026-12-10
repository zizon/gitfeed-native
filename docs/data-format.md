# Data format

What the data repository holds and how the two item stores are merged. The
reader's settings are in the README's [Configuration](../README.md#configuration)
section; a custom feed's declaration and script are covered in
[`custom-feeds.md`](custom-feeds.md).

`data/items/2026-11.ndjson`, one item per line:

```json
{"id":"b77b13687363294f","feed":"simonwillison","title":"Quoting Kyle Kingsbury","link":"https://simonwillison.net/2026/Nov/1/kyle-kingsbury/","date":"2026-11-01T16:49:04.000Z","author":"","summary":"<blockquote>..."}
```

`id` is `sha1(feedId + "|" + guid-or-link)` truncated to 16 hex chars, so the
same entry is never imported twice, even if a feed reorders or re-publishes it.
`summary` is the item HTML as the feed ships it. `fetch.maxSummaryChars` caps it when
set to a positive number; the default of 0 keeps the body whole.

`data/meta.json` holds per-feed ETag / Last-Modified so re-fetching a quiet feed
is a 304, plus the last error per feed, which the feed rail surfaces in red.

## Two item stores

Items live in two places, and the reader merges them on every model rebuild:

| store | written by | committed |
| --- | --- | --- |
| `data/items/*.ndjson` | the CLI; `Sync` commits what it wrote, and retention prunes old shards | yes |
| `.local/items/*.ndjson` | the plugin's own refresh, with the same retention | no — gitignored |

`data/` is listed first, then `.local/`; the first sighting of an id wins, with
one exception: when both hold the same id, the longer summary wins, because a
repair only ever lengthens a body. Neither store is swept when a subscription
leaves: the digest draws only the sources that are followed, so the rows of a
source that stopped being followed stay put — and come back if it is followed
again. A fetch counts **both** stores as already archived, so re-reading a feed
does not copy the committed archive into the cache, and `.local/` can be deleted
at any time — everything in it is either a row the committed store also holds or
a body the next fetch re-reads. Marks always go to `data/marks.ndjson`, whichever
store the item came from.

The same rule orders the two `meta.json` files (`.local/meta.json` is the
cache's): the entry whose `checkedAt` is newer describes the feed, and a changed
title or site URL therefore reaches the sidebar without a CLI run.

Read and star state are one **append-only event log** with `merge=union`, one
event per line, and an event names the fields it moves — `read`, `starred`, or
both:

```json
{"id":"a1b2c3","read":false,"starred":true,"at":"2026-12-08T08:01:00.000Z"}
```

A mark and an unmark are both events, so a merge never has to choose between
them: the two machines' lines both survive the union rule, and the state is the
fold of the log — the **later** event per id wins, by `at`, with the line order
breaking a tie. The line shape this replaced held only the ids that were on, so
an unmark was a deletion: two machines disagreeing about one item resolved to
"read" whenever the merge kept both, and a delete could be resurrected by a
later merge with no conflict to show. A line with no `read`/`starred` field is
from that older shape and still reads as on.

```
data/marks.ndjson merge=union
data/interest.ndjson merge=union
data/items/*.ndjson merge=union
```

A root written before the merge keeps its two files — `data/read.ndjson` and
`data/starred.ndjson`, one field per file — and is still read: the fold takes the
merged log plus whichever of the two old files is there. `Sync` runs the
migration, which folds them into `data/marks.ndjson` (one line per id, or one per
field where the two moved at different times, so an id that is *off* keeps a line
and a stale line from another machine loses on time), deletes the pair in the
same commit, and records the root's version in `data/schema.json`. A root a newer
build has already moved is refused
with both versions named rather than half-upgraded.

The log is bounded by `Sync`, which folds it to the winning lines before it
stages: an id that is *off* keeps a line saying so, so folding drops nothing and
a stale line merged in from another machine loses on time instead of coming
back. A kept line carries **the time of the event it kept**, never the time of
the rewrite: stamping a folded line with the sync's clock would make it newer
than an unmark another machine made before that sync ran, which is the
resurrection the log exists to prevent. Between syncs the file only grows by
appends.

A fetch only ever appends item shards, and the reader only ever appends read/star
state and attention; unsubscribing is the one operation that rewrites a shard in place, which
is why `Sync` stages `data/items/`.

A body a feed re-serves longer than the archive holds — the healing path after
`fetch.maxSummaryChars` is raised — is rewritten in the shard it lives in. When
the row lives only in `data/items` and the run is the cache, the fetch cannot
write it: it books the row in `.local/repairs.ndjson`, and the next `Sync` applies
it under the checkout, so the committed copy is the one that heals and the
committed tree is where the change lands. A row no shard carries at all is
appended, which the model resolves the same way (the longer body wins for a
duplicate id).

Files are written through a private temporary sibling (pid and a random suffix,
created exclusively) and renamed over the target, so a crash leaves the previous
contents rather than half of the new ones and two processes can never share one
temp. A line that cannot be parsed — the torn tail a crash leaves mid-append — is
dropped when the file is read, and the file is rewritten without it, so what the
reader served and what is on disk are the same rows; a clean file is never
touched by that repair.
