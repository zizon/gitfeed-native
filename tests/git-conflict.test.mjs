// A pull that stops on a conflict must not leave the checkout mid-rebase.
// This is the two-machine setup: both machines edit feeds.json (it has no
// union merge), so the rebase stops there. The plugin undoes the rebase it
// started, names the file, and leaves a rebase the user started alone.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pull, rebaseInProgress, sync } from '../lib/host/git.js'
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

rmSync(base, { recursive: true, force: true })
finish()
