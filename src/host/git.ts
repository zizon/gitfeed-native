// Git operations for the reader: state, pull, and the commit/push sync.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { GitActionResult } from './types.js'
import type { GitInfo } from '../shared/types.js'
import { messageOf } from '../shared/errors.js'
import { compactMarks } from './marks.js'
import { markPaths, migrate } from './migrate.js'
import { applyRepairs } from './repairs.js'
import { warn } from './log.js'

const execFileAsync = promisify(execFile)

/**
 * A git failure: the command writes its reason to stderr, which the generic
 * message helper never sees.
 * @param err - the rejected exec.
 * @returns the first lines of stderr, or the message.
 */
function gitMessage(err: unknown): string {
  const failure = err as { stderr?: unknown } | null
  const raw = typeof failure?.stderr === 'string' ? failure.stderr : ''
  // Git's reason is the first lines of stderr; anything else is the message the
  // rest of the package would have reported.
  return raw.trim().split('\n').slice(0, 6).join('\n') || messageOf(err)
}

/**
 * Run one git command in the checkout.
 * @param {string} root checkout directory.
 * @param {string[]} args git arguments.
 * @returns {Promise<string>} stdout.
 */
export async function runGit(root: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', args, {
    cwd: root,
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
  })
  return result.stdout || ''
}

/**
 * What `git status --porcelain=v2 --branch` says, in the shape the status line
 * wants. Branch, upstream, and divergence come from the `#` headers, and any
 * non-header line is a changed path — which is the dirty flag.
 * @param text - the command's stdout.
 * @returns the parsed facts; branch is null on an empty or detached HEAD.
 */
export function parseStatusV2(text: string): { branch: string | null; ahead: number; behind: number; dirty: boolean } {
  let branch: string | null = null
  let ahead = 0
  let behind = 0
  let dirty = false
  for (const line of text.split('\n')) {
    if (line === '') continue
    if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim()
      branch = head === '' || head === '(detached)' ? null : head
      continue
    }
    if (line.startsWith('# branch.ab ')) {
      const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line)
      if (counts) {
        ahead = Number(counts[1])
        behind = Number(counts[2])
      }
      continue
    }
    if (line.startsWith('#')) continue
    dirty = true
  }
  return { branch: branch, ahead: ahead, behind: behind, dirty: dirty }
}

/**
 * Branch, dirty state, remotes, and divergence for the status line.
 *
 * Three commands, not five: `status --porcelain=v2 --branch` answers branch,
 * divergence, and dirty state together, which removes a `rev-parse` and a
 * `rev-list` from every read. That read is on the critical path of the first
 * frame after a restart, so the commands are also started together.
 *
 * The check is `rev-parse --git-dir`, not a branch lookup: a freshly
 * `git init` -ed directory has no HEAD yet but is still a working tree the
 * reader may commit into.
 * @param {string} root checkout directory.
 * @returns {Promise<object>} repository facts.
 */
/** The directories a sync commits: the archive and the custom feed scripts. */
const SYNC_DIRS = ['data', 'sources']
/** The files a sync commits: the state, the subscriptions, and the merge rules. */
const SYNC_FILES = ['feeds.json', 'config.json', '.gitattributes', '.gitignore']

/**
 * Everything a sync commits, which is also everything that makes the checkout
 * dirty.
 *
 * It is one list because the sync job chooses between sync and pull from the
 * status line: a path that can be committed but never counts as dirty can stay
 * uncommitted forever, and a path that counts as dirty but is never staged takes
 * the push path for a difference it will never commit. `sources/` is where a
 * custom feed's script lives — `feeds.json` names it, so it has to travel with
 * the subscriptions that name it.
 */
export const SYNC_PATHS: readonly string[] = SYNC_DIRS.concat(SYNC_FILES)


export async function readGitInfo(root: string): Promise<GitInfo> {
  try {
    await runGit(root, ['rev-parse', '--git-dir'])
  } catch (err) {
    return { repo: false, error: gitMessage(err) }
  }
  try {
    // `--no-optional-locks` keeps these out of the index: without it a status
    // can take index.lock while the sync job is staging, and the loser reports
    // the checkout as no repository at all.
    const [status, remotes] = await Promise.all([
      runGit(root, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--'].concat(SYNC_PATHS)),
      runGit(root, ['remote']),
    ])
    const parsed = parseStatusV2(status)
    return {
      repo: true,
      branch: parsed.branch,
      dirty: parsed.dirty,
      remotes: remotes.trim().split('\n').filter(Boolean),
      ahead: parsed.ahead,
      behind: parsed.behind,
    }
  } catch (err) {
    return { repo: false, error: gitMessage(err) }
  }
}

/**
 * Refuse a push-only operation on a checkout that has nowhere to push.
 *
 * A scaffolded root is a repository on `main` with no remote yet. Without this
 * check the first Sync reported git's own "no configured push destination",
 * which names a setting rather than the one step the reader is missing.
 * @param {string} root checkout directory.
 */
async function requireRemote(root: string): Promise<void> {
  const remotes = (await runGit(root, ['remote'])).trim()
  if (!remotes) throw new Error(`gitfeed: ${root} has no git remote; add an origin, then try again`)
}

/** Whether git has a rebase in progress in this checkout. */
export function rebaseInProgress(root: string): boolean {
  return existsSync(path.join(root, '.git', 'rebase-merge')) || existsSync(path.join(root, '.git', 'rebase-apply'))
}

/** Whether the branch has an upstream to pull from. */
async function hasUpstream(root: string): Promise<boolean> {
  try {
    await runGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
    return true
  } catch {
    return false
  }
}

/**
 * The answer for a pull that stopped on a conflict.
 *
 * A conflict leaves the checkout mid-rebase, and every later `git commit`
 * refuses until someone resolves it. The plugin cannot resolve `feeds.json`
 * itself, but it can undo the rebase it started so the checkout is usable, and
 * say the one thing the reader has to do.
 * @param root - checkout directory.
 * @param action - the action that hit the conflict.
 * @returns the settled result to answer with.
 */
async function conflictResult(root: string, action: string): Promise<GitActionResult> {
  // The unmerged paths are the answer's content: they are what the reader has to
  // resolve, and they need not be the two hand-edited files the message used to
  // assume — a shard, the meta file, or a custom feed's script conflict the same
  // way.
  const stuck = await unmergedPaths(root)
  try {
    await runGit(root, ['rebase', '--abort'])
  } catch (err) {
    // Best effort: even when git will not abort, the message names the state.
    warn(`gitfeed: ${root}: could not abort the rebase (${messageOf(err)}) — the checkout is still mid-rebase`)
  }
  const files = stuck.length ? stuck.join(', ') : 'feeds.json, config.json, or a file under data/'
  return {
    ok: false,
    action: action,
    error: `gitfeed: ${root} has a merge conflict in ${files} — resolve it on a machine with a shell, then ${action} again`,
  }
}

/**
 * The paths git reports as unmerged right now.
 * @param root - checkout directory.
 * @returns the paths, empty when the index is resolved.
 */
async function unmergedPaths(root: string): Promise<string[]> {
  try {
    const out = await runGit(root, ['diff', '--name-only', '--diff-filter=U'])
    return out.split('\n').map(function (line) { return line.trim() }).filter(Boolean)
  } catch {
    return []
  }
}

/**
 * The answer for a pull whose own autostash could not be put back.
 *
 * `git pull --rebase --autostash` exits 0 in this state: the rebase finished,
 * the reapply of the stash the pull made did not, and the tree is left with
 * conflict markers in it. Answering `ok` there is how a mark quietly left the
 * read set — the reapply's conflict is not a rebase in progress, so the
 * conflict path below never saw it.
 * @param root - checkout directory.
 * @param action - `pull` or `sync`, for the message.
 * @param files - the unmerged paths.
 * @returns the failure to answer with.
 */
function autostashConflict(root: string, action: string, files: string[]): GitActionResult {
  return {
    ok: false,
    action: action,
    error: `gitfeed: ${root} could not reapply the changes it set aside around ${action} (${files.join(', ')}) — they are safe in the git stash; run \`git stash pop\` there, resolve the markers, and ${action} again`,
  }
}

/**
 * Rebase the checkout on its upstream, keeping uncommitted state aside.
 *
 * Both `Pull` and `Sync` run this one protocol: set the working changes aside,
 * fast-forward or replay, and answer a conflict the same way — the rebase is
 * undone and the file named, with the reader's own stash untouched. A failure
 * that is not a conflict is passed back for the caller to word, because only the
 * caller knows whether the command was a pull or a sync.
 * @param root - checkout directory.
 * @param action - the command that asked, for its own words.
 * @returns the failure to answer with (or null), and the command's output.
 */
async function rebaseOnUpstream(root: string, action: string): Promise<{ failure: GitActionResult | null; output: string }> {
  const rebasing = rebaseInProgress(root)
  try {
    const output = await runGit(root, ['pull', '--rebase', '--autostash'])
    const stuck = await unmergedPaths(root)
    if (stuck.length) return { failure: autostashConflict(root, action, stuck), output: output }
    return { failure: null, output: output }
  } catch (err) {
    // The rebase this command started, not one the user was already resolving.
    if (!rebasing && rebaseInProgress(root)) return { failure: await conflictResult(root, action), output: '' }
    return { failure: { ok: false, action: action, error: gitMessage(err) }, output: '' }
  }
}

/**
 * Pull with a rebase, preserving uncommitted read state.
 * @param {string} root checkout directory.
 * @returns {Promise<{ok:boolean, action:string, output?:string, error?:string}>} settled result.
 */
export async function pull(root: string): Promise<GitActionResult> {
  try {
    await requireRemote(root)
    const { failure, output } = await rebaseOnUpstream(root, 'pull')
    if (failure) return failure
    return { ok: true, action: 'pull', output: output.trim() }
  } catch (err) {
    return { ok: false, action: 'pull', error: gitMessage(err) }
  }
}

/**
 * Rebase a just-committed sync onto its upstream.
 *
 * A conflict is answered by undoing the rebase and naming the file; any other
 * failure is reported rather than swallowed, because a push after a failed
 * pull only repeats the remote's complaint. A checkout with no upstream has
 * nothing to rebase onto, and the push's `-u` fallback is its setup.
 * @param root - checkout directory.
 * @returns the failure to answer with, or null when the sync may push.
 */
async function rebaseForSync(root: string): Promise<GitActionResult | null> {
  if (!(await hasUpstream(root))) return null
  return (await rebaseOnUpstream(root, 'sync')).failure
}

/**
 * Commit the reader's state files, rebase on the remote, and push.
 *
 * A local copy that was attached to a repository in place (`git init`, then a
 * remote) may have no upstream yet and no merge history; the pull is skipped
 * when there is nothing to rebase onto, and the push falls back to
 * `-u origin HEAD`. A rejected push still surfaces the remote's own error. The
 * very first commit of such a directory takes the whole seeded tree as the
 * baseline, so the item shards it copied from the bundle are tracked from then
 * on.
 * @param {string} root checkout directory.
 * @returns {Promise<{ok:boolean, action:string, committed?:boolean, output?:string, error?:string}>} settled result.
 */
export async function sync(root: string): Promise<GitActionResult> {
  try {
    await requireRemote(root)
    // Never stage or commit on a checkout somebody else stopped in the middle
    // of: `git add` resolves an unmerged path with whatever bytes the worktree
    // holds (possibly the markers), and a commit made there sits on the
    // rebase's detached HEAD, where `git rebase --abort` throws it away.
    if (rebaseInProgress(root)) {
      return {
        ok: false,
        action: 'sync',
        error: `gitfeed: ${root} has a rebase in progress — finish it (\`git rebase --continue\`) or drop it (\`git rebase --abort\`), then Sync`,
      }
    }
    const stuck = await unmergedPaths(root)
    if (stuck.length) {
      return {
        ok: false,
        action: 'sync',
        error: `gitfeed: ${root} has unresolved conflicts in ${stuck.join(', ')} — resolve them, then Sync`,
      }
    }
    let hasHead = true
    try {
      await runGit(root, ['rev-parse', '--verify', 'HEAD'])
    } catch {
      hasHead = false
    }
    // The root's schema first: a migration rewrites files, and the commit below
    // is the only place the rewritten shape reaches the remote. Then one winning
    // line per id — the marks log is append-only between syncs, and a commit is
    // the natural place to fold it. Both are safe under the union merge because
    // nothing is dropped: an id that is off keeps a line that says so, and a
    // stale line from another machine loses on time.
    // The root moves itself forward here, on the sync that follows an upgrade:
    // the reader does not ask, because a root left at the old shape is a root the
    // next commit would carry half-migrated. It runs under the checkout lock that
    // the caller already holds, and the commit below is what publishes it.
    const migration = await migrate(root)
    const applied = migration.applied.join(', ')
    const moved = migration.applied.length === 0
      ? ''
      : migration.from === migration.to
        ? applied
        : `schema ${migration.from} -> ${migration.to}: ${applied}`
    if (moved) warn(`gitfeed: ${root} migrated (${moved})`)
    // Archived bodies a fetch could not write itself: the fetch never touches
    // the committed archive, so it queues them; here the checkout is held and the
    // commit below is where that change belongs.
    const repaired = await applyRepairs(root)
    if (repaired > 0) warn(`gitfeed: ${root} repaired ${repaired} archived body(ies)`)
    const folded = await compactMarks(markPaths(root).marks)
    if (hasHead) {
      // The same paths the status line counts, staged with `-A` so a file a
      // hand edit or a fetch removed is committed as a deletion instead of
      // leaving the worktree dirty forever. A path is named only when it
      // exists, because a pathspec that matches nothing is fatal and a
      // hand-made root need not carry every file; a deletion *inside* a
      // directory this list names is still staged, because the directory is.
      const targets = SYNC_PATHS.filter(function (rel) {
        return existsSync(path.join(root, rel))
      })
      if (targets.length) await runGit(root, ['add', '-A', '--'].concat(targets))
    } else {
      // The first commit takes the whole tree, and `add -A` would sweep
      // `.local/` — the machine-local cache — into the data repository when
      // there is no ignore file to stop it.
      if (!existsSync(path.join(root, '.gitignore'))) {
        throw new Error(`gitfeed: ${root} has no .gitignore, so a first commit would include .local/ (the refresh cache) — add one, then Sync again`)
      }
      await runGit(root, ['add', '-A'])
    }
    let staged = ''
    try {
      staged = await runGit(root, ['diff', '--cached', '--name-only'])
    } catch {
      staged = ''
    }
    let committed = false
    if (staged.trim()) {
      await runGit(root, ['commit', '-m', 'reader: sync state'])
      committed = true
    }
    const rebaseFailure = await rebaseForSync(root)
    if (rebaseFailure) return rebaseFailure
    try {
      await runGit(root, ['push'])
    } catch {
      await runGit(root, ['push', '-u', 'origin', 'HEAD'])
    }
    const lines: string[] = []
    if (moved) lines.push(`migrated the data root (${moved})`)
    lines.push(folded > 0 ? `read state pushed (${folded} log line(s) folded)` : 'read state pushed')
    return { ok: true, action: 'sync', committed: committed, output: lines.join('\n') }
  } catch (err) {
    return { ok: false, action: 'sync', error: gitMessage(err) }
  }
}
