// A pull that stops on a conflict must not leave the checkout mid-rebase.
// This is the two-machine setup: both machines edit feeds.json (it has no
// union merge), so the rebase stops there. The plugin undoes the rebase it
// started, names the file, and leaves a rebase the user started alone.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pull, readGitInfo, rebaseInProgress, sync } from '../lib/host/git.js'
import { withCheckout } from '../lib/host/service-snapshot.js'
import { finish, ok } from './harness.mjs'

const base = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-conflict-'))
const env = Object.assign({}, process.env, {
  GIT_AUTHOR_NAME: 'Gitfeed Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Gitfeed Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_EDITOR: 'true',
  GIT_TERMINAL_PROMPT: '0',
})

function git(cwd, args) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' })
}

function writeFeeds(root, feeds) {
  writeFileSync(path.join(root, 'feeds.json'), JSON.stringify({ feeds }, null, 2) + '\n')
}

function makeTree(root) {
  mkdirSync(path.join(root, 'data'), { recursive: true })
  writeFileSync(path.join(root, '.gitignore'), '.local/\n')
  writeFileSync(path.join(root, 'data', 'read.ndjson'), '')
  writeFileSync(path.join(root, 'data', 'meta.json'), '{}\n')
}

const feed = function (id) { return { id: id, url: `https://${id}.example/feed` } }

// --- a remote two machines can diverge on ---
git(base, ['init', '-q', '--bare', 'remote.git'])
const seed = path.join(base, 'seed')
git(base, ['init', '-q', '-b', 'main', 'seed'])
makeTree(seed)
writeFeeds(seed, [feed('a')])
git(seed, ['add', '-A'])
git(seed, ['commit', '-qm', 'seed'])
git(seed, ['remote', 'add', 'origin', '../remote.git'])
git(seed, ['push', '-q', '-u', 'origin', 'main'])
// A bare repository keeps its own HEAD: point it at the branch that exists, or
// a clone lands on the default `master` and has no upstream to pull.
const remote = path.join(base, 'remote.git')
git(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main'])

const second = path.join(base, 'second')
git(base, ['clone', '-q', 'remote.git', 'second'])
// The service's own commit runs without the test's environment, so the clone
// carries the identity a real checkout would have configured.
git(second, ['config', 'user.email', 'test@example.com'])
git(second, ['config', 'user.name', 'Gitfeed Test'])
makeTree(second)

// The other machine adds a feed and pushes it.
writeFeeds(seed, [feed('a'), feed('c')])
git(seed, ['add', 'feeds.json'])
git(seed, ['commit', '-qm', 'add c'])
git(seed, ['push', '-q'])

// This machine adds a different feed and commits it.
writeFeeds(second, [feed('a'), feed('b')])
git(second, ['add', 'feeds.json'])
git(second, ['commit', '-qm', 'add b'])

// --- a manual Pull reports the conflict and leaves the checkout usable ---
const pulled = await pull(second)
ok(pulled.ok === false && /merge conflict/.test(pulled.error), 'Pull names the conflict', pulled)
ok(!rebaseInProgress(second), 'Pull undoes the rebase it started')

// --- Sync reports it too, instead of failing later with a push message ---
const first = await sync(second)
ok(first.ok === false && /merge conflict/.test(first.error), 'Sync names the conflict', first)
ok(!rebaseInProgress(second), 'Sync leaves no rebase behind')

// --- a rebase the user started is theirs: a Pull does not abort it ---
try { git(second, ['pull', '--rebase', '--autostash']) } catch { /* expected conflict */ }
ok(rebaseInProgress(second), 'the conflict is now in the user\'s hands')
const during = await pull(second)
ok(during.ok === false && rebaseInProgress(second), 'Pull does not abort a rebase it did not start')

// --- and Sync refuses to commit on top of it ---
// `git add` would resolve the unmerged path with whatever bytes the worktree
// holds — the markers — and the commit would sit on the rebase's detached HEAD,
// where the `git rebase --abort` the message recommends throws it away.
const stoppedAt = git(second, ['log', '-1', '--format=%s']).trim()
const halted = await sync(second)
ok(
  halted.ok === false && /rebase in progress/.test(halted.error || ''),
  'Sync refuses a checkout that is mid-rebase', halted,
)
ok(rebaseInProgress(second), 'and leaves the rebase to the reader')
ok(
  git(second, ['log', '-1', '--format=%s']).trim() === stoppedAt,
  'without committing anything on top of it',
  git(second, ['log', '-1', '--format=%s']),
)

// --- resolving by hand, the way the message says, lets Sync work again ---
writeFeeds(second, [feed('a'), feed('b'), feed('c')])
git(second, ['add', 'feeds.json'])
git(second, ['rebase', '--continue'])
ok(!rebaseInProgress(second), 'the resolution completes the rebase')
const recovered = await sync(second)
ok(recovered.ok === true, 'Sync works after the conflict is resolved', recovered)
const stored = JSON.parse(git(second, ['show', 'origin/main:feeds.json'])).feeds
ok(stored.length === 3 && stored.map(function (entry) { return entry.id }).join(',') === 'a,b,c',
  'the merged subscription list reached the remote', stored)

// --- a tracked file the run writes is committed with the rest ---
// `data/meta.json` is in the starter tree and a CLI fetch rewrites it. Leaving
// it out of the staged paths left the worktree dirty forever, and every
// automatic run took the push path for a difference it never committed.
writeFileSync(path.join(second, 'data', 'meta.json'), '{"feed-a":{"checkedAt":"2026-12-02T00:00:00.000Z"}}\n')
const metaSync = await sync(second)
ok(metaSync.ok === true && metaSync.committed === true, 'a change to the tracked meta file is committed', metaSync)
const remoteMeta = git(second, ['show', 'origin/main:data/meta.json'])
ok(remoteMeta.includes('checkedAt'), 'and it reaches the remote', remoteMeta.slice(0, 40))

// --- a custom feed's script travels with the subscriptions that name it ---
// `feeds.json` is committed by every sync; the script it names lived in
// `sources/`, which nothing staged and the status line did not count, so a
// second machine got a feed it could never load.
mkdirSync(path.join(second, 'sources'), { recursive: true })
writeFileSync(path.join(second, 'sources', 'daily.mjs'), 'export default async function () { return { items: [] } }\n')
const scriptInfo = await readGitInfo(second)
ok(scriptInfo.dirty === true, 'a new script counts as uncommitted state', scriptInfo)
const scriptSync = await sync(second)
ok(scriptSync.ok === true && scriptSync.committed === true, 'Sync commits it', scriptSync)
ok(
  git(second, ['show', 'origin/main:sources/daily.mjs']).includes('items'),
  'and it reaches the remote with the list that names it',
)

// --- the status line and the commit stage the same paths ---
// A path that can be committed but never counts as dirty stays uncommitted
// forever; one that counts as dirty but is never staged takes the push path for
// a difference it never commits. `.gitattributes` carries the merge rules the
// interest log depends on, so it has to do both.
writeFileSync(path.join(second, '.gitattributes'), 'data/read.ndjson merge=union\n')
const rulesInfo = await readGitInfo(second)
ok(rulesInfo.dirty === true, 'a merge-rule change counts as uncommitted state', rulesInfo)
const rulesSync = await sync(second)
ok(rulesSync.ok === true && rulesSync.committed === true, 'and Sync carries it', rulesSync)
ok(git(second, ['show', 'origin/main:.gitattributes']).includes('merge=union'), 'to the remote')

// --- a sync migrates the root, then folds the log it is about to commit ---
// This checkout still has the pre-merge `read.ndjson`, so the sync runs the
// migration: the two old files are folded into `data/marks.ndjson`, folded to one
// line per id, and the legacy pair is committed as deleted.
// Drop the manifest so the checkout is a pre-merge root again: an upgrade that
// lands on a root written before the merge is the case that must move itself.
rmSync(path.join(second, 'data', 'schema.json'), { force: true })
writeFileSync(
  path.join(second, 'data', 'read.ndjson'),
  '{"id":"a1"}\n{"id":"a2"}\n{"id":"a2","read":false,"at":"2026-12-08T08:00:00.000Z"}\n'
    + '{"id":"a1","read":false,"at":"2026-12-08T08:01:00.000Z"}\n',
)
const foldedSync = await sync(second)
ok(foldedSync.ok === true, 'Sync commits the migrated log', foldedSync)
ok(/migrated the data root \(schema 1 -> 2/.test(foldedSync.output || ''),
  'and says it moved the root, so the upgrade is not silent', foldedSync.output)
const remoteLog = git(second, ['show', 'origin/main:data/marks.ndjson']).trim().split('\n').map((line) => JSON.parse(line))
ok(remoteLog.length === 2, 'one line per id, not one per act', remoteLog.length)
// A line names the field it moved: each id's read says off, and the star these
// rows never carried is absent (which folds as off).
ok(remoteLog.every(function (row) { return row.read === false }),
  'and the folded lines still say those ids are unread', remoteLog)
ok(!remoteLog.some(function (row) { return row.starred === true }),
  'and none of them claims a star', remoteLog)
const remoteData = git(second, ['ls-tree', '--name-only', 'origin/main', 'data/']).split('\n').filter(Boolean)
ok(remoteData.includes('data/marks.ndjson'), 'the merged log is the one that travels', remoteData)
ok(!remoteData.includes('data/read.ndjson') && !remoteData.includes('data/starred.ndjson'),
  'and the legacy pair is gone from the remote tree', remoteData)

// --- the conflict message names the file that actually conflicts ---
// It used to assume `feeds.json` and `config.json`, but a shard, the meta file,
// or a custom feed's script conflict the same way, and the reader needs the name.
writeFileSync(path.join(second, 'data', 'meta.json'), '{"a":{"checkedAt":"2026-12-08T09:00:00.000Z"}}\n')
git(second, ['commit', '-qam', 'meta from this machine'])
git(seed, ['pull', '-q', '--rebase'])
writeFileSync(path.join(seed, 'data', 'meta.json'), '{"b":{"checkedAt":"2026-12-08T09:01:00.000Z"}}\n')
git(seed, ['add', 'data/meta.json'])
git(seed, ['commit', '-qm', 'meta from the other'])
git(seed, ['push', '-q'])
const metaPull = await pull(second)
ok(metaPull.ok === false && /data\/meta\.json/.test(metaPull.error || ''),
  'the conflict names the file that has to be resolved', metaPull)
ok(!/feeds\.json/.test(metaPull.error || ''), 'not the hand-edited files it used to assume')

// --- one writer per checkout ---
// A write that lands inside a pull's autostash round trip is invisible to git
// and lost by the reapply, so the reader's writes and git take the same lock.
const lock = { life: { checkout: Promise.resolve() } }
const order = []
let release = function () { /* replaced by the held task */ }
const held = withCheckout(lock, function () {
  order.push('git')
  return new Promise(function (resolve) { release = resolve })
})
const queued = withCheckout(lock, async function () { order.push('mark') })
await new Promise(function (resolve) { setTimeout(resolve, 0) })
ok(order.join(',') === 'git', 'a second mutation waits for the one in flight', order)
release()
await held
await queued
ok(order.join(',') === 'git,mark', 'and runs after it', order)

// --- a pull whose autostash reapply conflicts is reported, not answered ok ---
// `git pull --rebase --autostash` exits 0 here: the rebase finished, the reapply
// of the stash the pull made did not, and the tree is left with conflict
// markers — which is not a rebase in progress, so the conflict path never sees
// it. `readNdjson` skips lines it cannot parse, so answering ok would drop the
// reader's mark in silence.
const autoDir = path.join(base, 'autostash')
git(base, ['init', '-q', '--bare', path.join(autoDir, 'remote.git')])
const autoSeed = path.join(autoDir, 'seed')
git(base, ['init', '-q', '-b', 'main', path.join(autoDir, 'seed')])
makeTree(autoSeed)
writeFileSync(path.join(autoSeed, 'data', 'read.ndjson'), '{"id":"x1"}\n{"id":"x2"}\n')
git(autoSeed, ['add', '-A'])
git(autoSeed, ['commit', '-qm', 'seed'])
git(autoSeed, ['remote', 'add', 'origin', '../remote.git'])
git(autoSeed, ['push', '-q', '-u', 'origin', 'main'])
const autoRemote = path.join(autoDir, 'remote.git')
git(autoRemote, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
const autoSecond = path.join(autoDir, 'second')
git(base, ['clone', '-q', autoRemote, autoSecond])
git(autoSecond, ['config', 'user.email', 'test@example.com'])
git(autoSecond, ['config', 'user.name', 'Gitfeed Test'])
// The other machine rewrites the first line and pushes it.
writeFileSync(path.join(autoSeed, 'data', 'read.ndjson'), '{"id":"x1b"}\n{"id":"x2"}\n')
git(autoSeed, ['commit', '-qam', 'remote mark'])
git(autoSeed, ['push', '-q'])
// This machine has its own uncommitted change to the same line.
writeFileSync(path.join(autoSecond, 'data', 'read.ndjson'), '{"id":"x1a"}\n{"id":"x2"}\n')
const autoPulled = await pull(autoSecond)
ok(
  autoPulled.ok === false && /read\.ndjson/.test(autoPulled.error || ''),
  'a pull whose autostash could not be reapplied names the file', autoPulled,
)
ok(git(autoSecond, ['stash', 'list']).includes('autostash'), 'and says where the changes it set aside are')

rmSync(base, { recursive: true, force: true })
finish()
