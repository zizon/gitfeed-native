// Contract C1-C10 for the Host scheduler (docs/jobs.md), driven by a fake
// clock whose timer surface is the same one the plugin arms through ctx.timeout:
// time advances, deadlines fire, and each pass arms the next one.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createFetchJob, createSyncJob } from '../lib/host/jobs.js'
import { pull, readGitInfo, sync } from '../lib/host/git.js'
import { createJobRunner } from '../lib/host/runner.js'
import { finish, makeClock, ok } from './harness.mjs'

const clock = makeClock()
const log = { info() {}, warn() {}, error() {} }

// ---------- C1/C2: adaptive fetch, one clock per feed ----------
const rootA = mkdtempSync(path.join(tmpdir(), 'gitfeed-fetch-'))
const calls = []
const feeds = [{ id: 'a', url: 'x', title: 'A', folder: 'F' }, { id: 'b', url: 'y', title: 'B', folder: 'F' }]
const fetchJob = createFetchJob({
  refreshMinutes: 1,
  maxIntervalMinutes: 4,
  adaptive: true,
  idleMinutes: 0,
  loadFeeds: async () => feeds,
  fetch: async (opts) => {
    const ids = opts.only ? [opts.only] : (opts.feeds || ['a', 'b'])
    calls.push({ only: opts.only, feeds: opts.feeds })
    return {
      code: 0, logs: [], summary: 'test', feeds: ids.length, fresh: 0, unchanged: ids.length,
      expired: 0, failed: 0,
      perFeed: Object.fromEntries(ids.map((id) => [id, { added: 0, failed: false, notModified: true }])),
    }
  },
})
const schedA = createJobRunner({ timers: clock.timers, root: rootA, logger: log, idleMinutes: 15, now: clock.now })
const refresh = schedA.add(fetchJob)

await clock.advance(0)
ok(calls.length === 1 && calls[0].feeds.length === 2, 'the first deadline fetches both due feeds')
let statusA = await schedA.status()
ok(statusA[0].intervalMs === 60000, 'the fetch status reports its base interval, not one feed backoff')
const firstNext = Date.parse(statusA[0].nextDueAt)
ok(firstNext === clock.now() + 120000, 'a quiet feed backs off to two minutes', statusA[0].nextDueAt)

await clock.advance(60000)
ok(calls.length === 1, 'no fetch before the per-feed clock is due')

await clock.advance(60001)
ok(calls.length === 2 && calls[1].feeds.length === 2, 'due clocks fetch only the feeds that are due')

await refresh.runNow({ all: true })
ok(calls.length === 3 && calls[2].feeds.length === 2, 'manual Fetch ignores the clocks and fetches every feed')

const manualStatus = await schedA.status()
ok(manualStatus[0].last.ok === true && manualStatus[0].last.detail.feeds === 2, 'manual run is reported in the job status')

// ---------- C3: a job sleeps through an idle window and wakes on a request ----------
const rootE = mkdtempSync(path.join(tmpdir(), 'gitfeed-idle-'))
const callsE = []
const idleJob = createFetchJob({
  refreshMinutes: 1, maxIntervalMinutes: 4, adaptive: true, idleMinutes: 1,
  loadFeeds: async () => [{ id: 'a', url: 'x', title: null, folder: null }],
  fetch: async () => {
    callsE.push(1)
    return {
      code: 0, logs: [], summary: 'test', feeds: 1, fresh: 0, unchanged: 1, expired: 0, failed: 0,
      perFeed: { a: { added: 0, failed: false, notModified: true } },
    }
  },
})
const schedE = createJobRunner({ timers: clock.timers, root: rootE, logger: log, idleMinutes: 1, now: clock.now })
schedE.add(idleJob)
await clock.advance(0)
ok(callsE.length === 1, 'the first deadline runs while the reader is here')
// Three minutes of nothing: the deadline passes with no reader request.
await clock.advance(180000)
ok(callsE.length === 1, 'a gated job does not fetch while nobody is reading', callsE.length)
const asleep = await schedE.status()
ok(asleep[0].nextDueAt !== null, 'the deadline is still reported while the job sleeps', asleep[0].nextDueAt)
schedE.touch()
await clock.advance(0)
ok(callsE.length === 2, 'the next reader request wakes it and it catches up', callsE.length)

// ---------- C9: a failing run is a warning, not a crash ----------
const rootF = mkdtempSync(path.join(tmpdir(), 'gitfeed-fail-'))
const schedF = createJobRunner({ timers: clock.timers, root: rootF, logger: log, idleMinutes: 0, now: clock.now })
schedF.add({
  id: 'broken', label: 'Broken', baseMin: 1, maxMin: 4,
  initial: () => ({}),
  available: async () => ({ ok: true }),
  due: async () => ({ run: true }),
  run: async () => { throw new Error('boom') },
})
await clock.advance(0)
const failedStatus = await schedF.status()
ok(failedStatus[0].last !== null && failedStatus[0].last.ok === false, 'a throwing run is recorded as failed, not thrown', failedStatus[0].last)
ok(failedStatus[0].nextDueAt !== null, 'and the job stays armed for the next deadline', failedStatus[0].nextDueAt)
ok(failedStatus[0].last.summary === 'boom', 'the failure carries its reason', failedStatus[0].last.summary)

// ---------- C7: the clocks survive a restart ----------
const schedA2 = createJobRunner({ timers: clock.timers, root: rootA, logger: log, idleMinutes: 15, now: clock.now })
schedA2.add(fetchJob)
const persisted = await schedA2.status()
ok(persisted[0].lastRunAt !== null && persisted[0].last.detail.feeds === 2, 'job clocks and last run survive a restart')

// ---------- C7: the version-1 fetch-only file is still read ----------
const rootB = mkdtempSync(path.join(tmpdir(), 'gitfeed-migrate-'))
mkdirSync(path.join(rootB, '.local'), { recursive: true })
writeFileSync(path.join(rootB, '.local', 'schedule.json'), JSON.stringify({
  version: 1,
  lastRun: { at: '2026-01-01T00:00:00.000Z', summary: '3 new', fresh: 3, failed: 0, code: 0, feeds: 2 },
  feeds: { a: { intervalMin: 5, nextAt: clock.now() + 300000, quiet: 0, lastFetchAt: clock.now(), lastFreshAt: clock.now() } },
}))
const callsB = []
const fetchJobB = createFetchJob({
  refreshMinutes: 1, maxIntervalMinutes: 4, adaptive: true, idleMinutes: 0,
  loadFeeds: async () => [{ id: 'a', url: 'x', title: null, folder: null }],
  fetch: async () => {
    callsB.push(1)
    return {
      code: 0, logs: [], summary: 'test', feeds: 1, fresh: 0, unchanged: 1, expired: 0, failed: 0,
      perFeed: { a: { added: 0, failed: false, notModified: true } },
    }
  },
})
const schedB = createJobRunner({ timers: clock.timers, root: rootB, logger: log, idleMinutes: 15, now: clock.now })
const migratedJob = schedB.add(fetchJobB)
const migrated = await schedB.status()
ok(migrated[0].last && migrated[0].last.detail.added === 3, 'version-1 last run is read into the fetch job')
await clock.advance(0)
ok(callsB.length === 0, 'migrated per-feed clock is respected')
await migratedJob.runNow({ all: true })
const fileB = JSON.parse(readFileSync(path.join(rootB, '.local', 'schedule.json'), 'utf8'))
ok(fileB.version === 2 && fileB.jobs.fetch && fileB.jobs.fetch.data.feeds.a, 'the schedule is rewritten as version 2')

// ---------- C4/C5/C6: the sync job, its debounce, and manual actions ----------
const rootC = mkdtempSync(path.join(tmpdir(), 'gitfeed-sync-'))
const origin = path.join(rootC, 'origin.git')
const work = path.join(rootC, 'work')
const other = path.join(rootC, 'other')
const git = (...args) => execFileSync('git', args, { stdio: 'pipe' }).toString()
git('init', '--bare', '-b', 'main', origin)
git('init', '-b', 'main', work)
for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.com']]) {
  git('-C', work, 'config', k, v)
}
writeFileSync(path.join(work, 'feeds.json'), JSON.stringify({ feeds: [{ id: 'a', url: 'https://example.com/rss' }] }))
writeFileSync(path.join(work, 'config.json'), '{}')
mkdirSync(path.join(work, 'data'), { recursive: true })
writeFileSync(path.join(work, 'data', 'marks.ndjson'), `${JSON.stringify({ id: 'base', read: true, at: '2026-12-01T00:00:00.000Z' })}\n`)
writeFileSync(path.join(work, '.gitignore'), '.local/\n')
git('-C', work, 'add', '-A')
git('-C', work, 'commit', '-m', 'seed')
git('-C', work, 'remote', 'add', 'origin', origin)
git('-C', work, 'push', '-u', 'origin', 'main')

const version = async () => readFileSync(path.join(work, 'data', 'marks.ndjson'), 'utf8')
const schedC = createJobRunner({ timers: clock.timers, root: work, logger: log, idleMinutes: 15, now: clock.now })
const syncC = schedC.add(createSyncJob({
  allowGit: true, syncMinutes: 1, maxIntervalMinutes: 2,
  gitInfo: () => readGitInfo(work),
  pull: () => pull(work),
  sync: () => sync(work),
  version,
}))

let statusC = await schedC.status()
ok(statusC[0].enabled === true, 'sync job is available in a checkout with an origin')
ok(statusC[0].nextDueAt === new Date(clock.now() + 60000).toISOString(), 'the first sync waits one interval')

await clock.advance(30000)
ok(git('-C', work, 'rev-list', '--count', 'HEAD').trim() === '1', 'no sync before the first interval')

writeFileSync(path.join(work, 'data', 'marks.ndjson'), `${JSON.stringify({ id: 'base', read: true, at: '2026-12-01T00:00:00.000Z' })}\n${JSON.stringify({ id: 'local1', read: true, at: '2026-12-08T00:00:00.000Z' })}\n`)
syncC.nudge(20000, 300000)
await clock.advance(10000)
syncC.nudge(20000, 300000)
const pending = await schedC.status()
ok(Date.parse(pending[0].nextDueAt) === clock.now() + 20000, 'a second change extends the sync debounce')
await clock.advance(20000)
const headLocal = git('-C', work, 'log', '--format=%s', '-1').trim()
ok(headLocal === 'reader: sync state', 'a local mark is committed by the sync job')
ok(git('-C', work, 'rev-list', '--count', 'HEAD').trim() === '2', 'the commit was created')
statusC = await schedC.status()
ok(statusC[0].last.ok === true && statusC[0].last.fresh === true, 'the push is reported as fresh')
ok(git('-C', origin, 'log', '--format=%s', '-1', 'main').trim() === 'reader: sync state', 'the commit reached the origin')

const beforeQuiet = git('-C', work, 'rev-list', '--count', 'HEAD').trim()
await clock.advanceTo(Date.parse(statusC[0].nextDueAt) + 1000)
statusC = await schedC.status()
ok(git('-C', work, 'rev-list', '--count', 'HEAD').trim() === beforeQuiet, 'a quiet sync creates no commit')
ok(statusC[0].intervalMs === 120000, 'a quiet sync doubles its interval to the ceiling')

git('clone', origin, other)
git('-C', other, 'config', 'user.name', 'Other')
git('-C', other, 'config', 'user.email', 'other@example.com')
writeFileSync(path.join(other, 'data', 'marks.ndjson'),
  readFileSync(path.join(other, 'data', 'marks.ndjson'), 'utf8') + `${JSON.stringify({ id: 'remote1', read: true, at: '2026-12-08T01:00:00.000Z' })}\n`)
git('-C', other, 'commit', '-am', 'reader: remote marks')
git('-C', other, 'push')
await clock.advanceTo(Date.parse(statusC[0].nextDueAt) + 1000)
statusC = await schedC.status()
ok(readFileSync(path.join(work, 'data', 'marks.ndjson'), 'utf8').includes('remote1'), 'remote marks are pulled by the sync job')
ok(statusC[0].intervalMs === 60000, 'a productive sync returns to its base interval')

// ---------- C6/C8: a disabled sync reports why, manual actions still run ----------
const schedD = createJobRunner({ timers: clock.timers, root: work, logger: log, idleMinutes: 15, now: clock.now })
const syncD = schedD.add(createSyncJob({
  allowGit: true, syncMinutes: 0, maxIntervalMinutes: 2,
  gitInfo: () => readGitInfo(work),
  pull: () => pull(work),
  sync: () => sync(work),
  version,
}))
const statusD = await schedD.status()
ok(statusD[0].enabled === false && statusD[0].error.includes('syncMinutes'), 'a disabled sync job reports its switch')
const manualRun = await syncD.runNow({ action: 'sync' })
ok(manualRun.ok === true, 'a manual git action still runs when auto-sync is off')

// ---------- the archive is staged too ----------
// Unsubscribing rewrites the item shards in place, so a sync that staged only
// read/starred left that rewrite in the worktree forever: the status line said
// "uncommitted" for good and every later run rebased for a change it would
// never commit.
mkdirSync(path.join(work, 'data', 'items'), { recursive: true })
const shard = path.join(work, 'data', 'items', '2026-11.ndjson')
writeFileSync(shard, `${JSON.stringify({ id: 'i1', feed: 'a' })}\n${JSON.stringify({ id: 'i2', feed: 'b' })}\n`)
git('-C', work, 'add', '-A')
git('-C', work, 'commit', '-m', 'archive')
ok(git('-C', work, 'status', '--porcelain').trim() === '', 'the archive starts clean')
// The same rewrite removeFeed does: the feed's rows go, the shard stays.
writeFileSync(shard, `${JSON.stringify({ id: 'i1', feed: 'a' })}\n`)
ok(git('-C', work, 'status', '--porcelain').includes('data/items'), 'a rewritten shard shows as dirt')
const archiveRun = await syncD.runNow({ action: 'sync' })
ok(archiveRun.ok === true, 'the sync with a rewritten shard settles')
ok(git('-C', work, 'status', '--porcelain').trim() === '', 'sync stages the item shards and leaves no dirt')
ok(!git('-C', work, 'show', 'HEAD:data/items/2026-11.ndjson').includes('i2'), 'the removed row is committed')

// ---------- a first commit needs an ignore file ----------
// `add -A` on a root with no .gitignore would commit `.local/`, the whole
// machine-local refresh cache, into the data repository.
const rootG = mkdtempSync(path.join(tmpdir(), 'gitfeed-baseline-'))
const originG = path.join(rootG, 'origin.git')
const workG = path.join(rootG, 'work')
git('init', '--bare', '-b', 'main', originG)
git('init', '-b', 'main', workG)
for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.com']]) {
  git('-C', workG, 'config', k, v)
}
writeFileSync(path.join(workG, 'feeds.json'), JSON.stringify({ feeds: [] }))
git('-C', workG, 'remote', 'add', 'origin', originG)
const blocked = await sync(workG)
ok(blocked.ok === false && /\.gitignore/.test(blocked.error || ''), 'a first commit refuses to sweep the cache in', blocked.error)
writeFileSync(path.join(workG, '.gitignore'), '.local/\n*.tmp\n')
const allowed = await sync(workG)
ok(allowed.ok === true, 'with an ignore file the baseline commit goes ahead', allowed.error)
// This root has no data/read.ndjson: staging it anyway would fail the pathspec.
const minimal = await sync(workG)
ok(minimal.ok === true, 'a root without the state files still syncs', minimal.error)

finish()

// ---------- C1: a run that reached nothing is a retry, not a cadence ----------
// A laptop that wakes up offline must find the feeds one base interval away,
// not on the ladder the missed connections built, and must find the cadence
// each feed earned by answering exactly where it left it.
const rootH = mkdtempSync(path.join(tmpdir(), 'gitfeed-outage-'))
let network = false
const outageJob = createFetchJob({
  refreshMinutes: 1, maxIntervalMinutes: 4, adaptive: true, idleMinutes: 0,
  loadFeeds: async () => [{ id: 'a', url: 'x', title: null, folder: null }],
  fetch: async () => {
    if (network) {
      return {
        code: 1, logs: [], summary: '0 new item(s), no feed reachable (1 unreachable)',
        feeds: 1, fresh: 0, unchanged: 0, expired: 0, failed: 1, repaired: 0,
        unreachable: 1, offline: true,
        perFeed: { a: { added: 0, failed: true, notModified: false } },
      }
    }
    return {
      code: 0, logs: [], summary: '0 new item(s), 1 unchanged', feeds: 1, fresh: 0, unchanged: 1,
      expired: 0, failed: 0, repaired: 0, unreachable: 0, offline: false,
      perFeed: { a: { added: 0, failed: false, notModified: true } },
    }
  },
})
const schedH = createJobRunner({ timers: clock.timers, root: rootH, logger: log, idleMinutes: 0, now: clock.now })
schedH.add(outageJob)
await clock.advance(0)
let outageStatus = await schedH.status()
ok(Date.parse(outageStatus[0].nextDueAt) === clock.now() + 120000, 'one quiet answer puts the feed on a two-minute cadence', outageStatus[0].nextDueAt)

network = true
let due = Date.parse(outageStatus[0].nextDueAt)
await clock.advanceTo(due + 1000)
outageStatus = await schedH.status()
ok(outageStatus[0].last.ok === false, 'the outage is recorded as a failed run')
ok(outageStatus[0].last.detail.unreachable === 1, 'and the status line knows it was the network', outageStatus[0].last.detail)
ok(Date.parse(outageStatus[0].nextDueAt) === due + 60000, 'the next attempt is one base interval away', outageStatus[0].nextDueAt)
const outageFile = JSON.parse(readFileSync(path.join(rootH, '.local', 'schedule.json'), 'utf8'))
const outageClock = outageFile.jobs.fetch.data.feeds.a
ok(outageClock.intervalMin === 2, 'the cadence the feed earned is still there', outageClock)
ok(outageClock.failures === undefined, 'and the outage did not count against the feed', outageClock)

for (let i = 0; i < 20; i++) {
  due = Date.parse(outageStatus[0].nextDueAt)
  await clock.advanceTo(due + 1000)
  outageStatus = await schedH.status()
}
ok(Date.parse(outageStatus[0].nextDueAt) === due + 60000,
  'twenty attempts later the connection is still retried every base interval, not every day')

network = false
await clock.advanceTo(Date.parse(outageStatus[0].nextDueAt) + 1000)
outageStatus = await schedH.status()
ok(outageStatus[0].last.ok === true, 'the first run after the connection returns succeeds')
ok(outageStatus[0].intervalMs === 60000, 'the status line is back on the base interval')
const recovered = JSON.parse(readFileSync(path.join(rootH, '.local', 'schedule.json'), 'utf8')).jobs.fetch.data.feeds.a
ok(recovered.intervalMin === 4, 'and the quiet cadence resumes from where it was (2 → 4), not from base', recovered)

// ---------- the sync job tells an unreachable remote from a refusal ----------
const away = { ok: false, action: 'pull', error: "fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com" }
const refused = { ok: false, action: 'pull', error: 'fatal: Authentication failed for https://github.com/x/y.git/' }
const gitInfoIdle = async () => ({ repo: true, branch: 'main', dirty: false, remotes: ['origin'], ahead: 0, behind: 0 })
const rootI = mkdtempSync(path.join(tmpdir(), 'gitfeed-away-'))
const schedI = createJobRunner({ timers: clock.timers, root: rootI, logger: log, idleMinutes: 15, now: clock.now })
schedI.add(createSyncJob({
  allowGit: true, syncMinutes: 1, maxIntervalMinutes: 8,
  gitInfo: gitInfoIdle,
  pull: async () => away,
  sync: async () => away,
  version: async () => 'v1',
}))
await clock.advance(60000)
const awayStatus = await schedI.status()
ok(awayStatus[0].last.ok === false, 'an unreachable remote is a failed run')
ok(Date.parse(awayStatus[0].nextDueAt) === clock.now() + 60000, 'and it retries at the base cadence, not the ceiling')

const rootJ = mkdtempSync(path.join(tmpdir(), 'gitfeed-refused-'))
const schedJ = createJobRunner({ timers: clock.timers, root: rootJ, logger: log, idleMinutes: 15, now: clock.now })
schedJ.add(createSyncJob({
  allowGit: true, syncMinutes: 1, maxIntervalMinutes: 8,
  gitInfo: gitInfoIdle,
  pull: async () => refused,
  sync: async () => refused,
  version: async () => 'v1',
}))
await clock.advance(60000)
const refusedStatus = await schedJ.status()
ok(refusedStatus[0].last.ok === false, 'a refusal is a failed run too')
ok(Date.parse(refusedStatus[0].nextDueAt) === clock.now() + 120000, 'but it backs off: retrying a refusal is not the fix')

// ---------- a nudge that arrives while the schedule is still being read ----------
// `add` starts the read and returns at once, so a command that dirties the tree
// in the mount window nudges a state the load has not installed yet. Applying it
// there would be overwritten by the file when it lands; it has to wait for the
// load and be applied after it.
const rootK = mkdtempSync(path.join(tmpdir(), 'gitfeed-mount-nudge-'))
mkdirSync(path.join(rootK, '.local'), { recursive: true })
writeFileSync(path.join(rootK, '.local', 'schedule.json'), JSON.stringify({
  version: 2,
  jobs: { git: { intervalMin: 5, nextAt: clock.now() + 600000, last: null, data: null } },
}))
const schedK = createJobRunner({ timers: clock.timers, root: rootK, logger: log, idleMinutes: 15, now: clock.now })
const early = schedK.add(createSyncJob({
  allowGit: true, syncMinutes: 5, maxIntervalMinutes: 10,
  gitInfo: gitInfoIdle,
  pull: async () => away,
  sync: async () => away,
  version: async () => 'v1',
}))
early.nudge(20000, 300000)
const mounted = await schedK.status()
ok(Date.parse(mounted[0].nextDueAt) === clock.now() + 20000,
  'a nudge made before the schedule loads survives the load', mounted[0].nextDueAt)
