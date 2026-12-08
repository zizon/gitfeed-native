// Archived bodies a fetch booked but could not write: the queue the fetch
// leaves in `.local`, and the sync that applies it — the archive is git's to
// write, so the repair travels through the commit instead of a cache copy
// shadowing the committed row forever.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { finish, lib, ok } from './harness.mjs'

const { applyRepairs } = await import(lib('host', 'repairs.js'))
const { sync } = await import(lib('host', 'git.js'))

const SHORT = '<p>cut short</p>'
const LONG = '<p>' + 'complete sentence. '.repeat(1200) + '</p>'
const MONTH = '2026-12'
const row = (id, summary) => ({
  id: id, feed: 'feed-a', title: `Post ${id}`, link: `https://example.com/${id}`,
  date: `${MONTH}-01T00:00:00.000Z`, author: '', summary: summary,
})
const readRows = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
const queueFile = (root) => path.join(root, '.local', 'repairs.ndjson')

const base = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-repairs-'))
try {
  // --- a plain root: the queued body replaces the archived one ---
  const plain = path.join(base, 'plain')
  mkdirSync(path.join(plain, 'data', 'items'), { recursive: true })
  mkdirSync(path.join(plain, '.local'), { recursive: true })
  const shard = path.join(plain, 'data', 'items', `${MONTH}.ndjson`)
  writeFileSync(shard, `${JSON.stringify(row('a', SHORT))}\n`)
  writeFileSync(queueFile(plain), `${JSON.stringify(row('a', LONG))}\n${JSON.stringify(row('b', LONG))}\n`)

  const applied = await applyRepairs(plain)
  ok(applied === 2, 'both queued bodies are applied', applied)
  const archived = readRows(shard)
  ok(archived.filter(function (entry) { return entry.id === 'a' }).length === 1
    && archived.find(function (entry) { return entry.id === 'a' }).summary === LONG,
  'the archived row is replaced in place, not appended beside it', archived.map((entry) => entry.id))
  ok(archived.some(function (entry) { return entry.id === 'b' && entry.summary === LONG }),
    'a row no shard carried is added', archived.map((entry) => entry.id))
  ok(readRows(queueFile(plain)).length === 0, 'the queue is emptied by applying it')
  ok(await applyRepairs(plain) === 0, 'applying it again does nothing')

  // A queue written by a build this one cannot read is dropped, not applied.
  writeFileSync(queueFile(plain), '{not json}\n{"id":"x"}\n')
  ok(await applyRepairs(plain) === 0, 'an unusable queue applies nothing', await applyRepairs(plain))

  // --- through a sync: the repair reaches the remote ---
  const remote = path.join(base, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', remote])
  const seed = path.join(base, 'seed')
  const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git(base, ['init', '-q', '-b', 'main', path.join(base, 'seed')])
  mkdirSync(path.join(seed, 'data', 'items'), { recursive: true })
  writeFileSync(path.join(seed, 'feeds.json'), '{"feeds":[]}\n')
  writeFileSync(path.join(seed, '.gitignore'), '.local/\n')
  writeFileSync(path.join(seed, 'data', 'marks.ndjson'), '')
  writeFileSync(path.join(seed, 'data', 'schema.json'), '{"version":2}\n')
  writeFileSync(path.join(seed, 'data', 'items', `${MONTH}.ndjson`), `${JSON.stringify(row('c', SHORT))}\n`)
  git(seed, ['add', '-A'])
  git(seed, ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', 'seed'])
  git(seed, ['remote', 'add', 'origin', remote])
  git(seed, ['push', '-q', '-u', 'origin', 'main'])
  git(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  const work = path.join(base, 'work')
  git(base, ['clone', '-q', remote, work])
  git(work, ['config', 'user.name', 'T'])
  git(work, ['config', 'user.email', 't@t'])
  mkdirSync(path.join(work, '.local'), { recursive: true })
  writeFileSync(queueFile(work), `${JSON.stringify(row('c', LONG))}\n`)

  const synced = await sync(work)
  ok(synced.ok === true, 'the sync runs', synced)
  ok(readRows(path.join(work, 'data', 'items', `${MONTH}.ndjson`))[0].summary === LONG,
    'and the archived body is repaired', readRows(path.join(work, 'data', 'items', `${MONTH}.ndjson`))[0].summary)
  ok(!existsSync(queueFile(work)) || readRows(queueFile(work)).length === 0, 'the queue is empty afterwards')
  const remoteBody = JSON.parse(git(work, ['show', `origin/main:data/items/${MONTH}.ndjson`]).trim()).summary
  ok(remoteBody === LONG, 'and the repair reaches the remote', remoteBody.slice(0, 24))
} finally {
  rmSync(base, { recursive: true, force: true })
}
finish()
