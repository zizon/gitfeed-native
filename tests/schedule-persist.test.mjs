// A nudge must write its deadline, not only arm a timer: a reload in the
// middle of a burst used to fall back to the pre-burst schedule, so marks sat
// uncommitted for the base interval.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createJobRunner } from '../lib/host/runner.js'
import { finish, makeClock, ok } from './harness.mjs'

const clock = makeClock()
const log = { info() {}, warn() {}, error() {} }
const root = mkdtempSync(path.join(os.tmpdir(), 'gitfeed-nudge-'))
let runs = 0

const job = {
  id: 'test',
  label: 'Test',
  baseMin: 1,
  maxMin: 1,
  initial() { return {} },
  available() { return { ok: true } },
  due() { return { run: true } },
  async run() {
    runs += 1
    return { summary: 'ran', intervalMin: 1, nextAt: clock.now() + 60000 }
  },
}

const runner = createJobRunner({ timers: clock.timers, root: root, logger: log, idleMinutes: 0, now: clock.now })
const handle = runner.add(job)
await clock.advance(0)
ok(runs === 1, 'the deadline runs once', runs)

handle.nudge(20000, 300000)
await new Promise(function (resolve) { setTimeout(resolve, 50) })
const stored = JSON.parse(readFileSync(path.join(root, '.local', 'schedule.json'), 'utf8'))
ok(stored.jobs.test.nextAt === clock.now() + 20000, 'the nudge wrote its deadline to the schedule', stored.jobs.test)

await clock.advance(19000)
ok(runs === 1, 'the job does not run before the nudged deadline', runs)
await clock.advance(2000)
ok(runs === 2, 'the job runs at the nudged deadline', runs)

// A fresh runner reads that deadline from disk, so a restart mid-burst keeps it.
const second = createJobRunner({ timers: clock.timers, root: root, logger: log, idleMinutes: 0, now: clock.now })
second.add(job)
const after = await second.status()
const persisted = JSON.parse(readFileSync(path.join(root, '.local', 'schedule.json'), 'utf8')).jobs.test.nextAt
ok(Date.parse(after[0].nextDueAt) === persisted, 'a restart reads the persisted deadline', after[0].nextDueAt)

runner.dispose()
second.dispose()
rmSync(root, { recursive: true, force: true })
finish()
