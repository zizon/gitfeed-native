# Jobs and timing

The reader has one job runner, in `src/host/runner.ts`, and two jobs in
`src/host/jobs.ts`. This note is the contract they implement, the primitives
they are built from, and the boundary between them — so a change can be
reviewed against behaviour instead of against the previous implementation.

## Contract

These are the behaviours the reader depends on. They are asserted by
`tests/runner.test.mjs` (C1–C10), `tests/schedule.test.mjs` (the per-feed
clocks behind C1 and C10), `tests/fetch-offline.test.mjs` (what a run tells
apart), and by the item-model and `/state` suites where marked.

| # | behaviour |
|---|---|
| C1 | each job owns its cadence: a run that produced something returns to base, a quiet run doubles, and a failure leaves the cadence alone and only schedules the retry at base, doubling per consecutive failure (capped); the runner stores what the job reports |
| C2 | the Refresh job keeps one clock per feed and runs when the earliest is due |
| C3 | Refresh pauses after `idleMinutes` without a reader request |
| C4 | local marks reach the remote about 20 s after the last one, and never later than the cap into a burst |
| C5 | a failing job backs off and is not retried early by a change of state |
| C6 | `Refresh`/`Sync reads`/`Pull` run now, serialized with any background run |
| C7 | deadlines survive a restart; the file is machine-local and never committed; version 1 is still read |
| C8 | the status line reports interval, next due, last run, last result, and running |
| C9 | a failing run is a warning, not a crash |
| C10 | a run that reached no feed is the connection, not the subscriptions: it judges no feed, advances no failure streak, and is due again in one base interval |

## Boundary

**The clock is the Host's.** The plugin declares
`inject: ['webServer', 'std:timer']` and passes `ctx.timeout` down as the
`JobTimers` surface (`src/index.ts`). Every wake-up a job has is one timeout on
the plugin's fiber.

**Each job is a timer chain, with a handle.** `runner.add(job)` returns a
`JobHandle`: the handle owns the verbs for that job (`runNow`, `nudge`), so no
caller names a job by string, and there is nothing to start — adding a job is
arming it. There is no global heartbeat, no wake-up arithmetic shared between
jobs, and no timer the runner keeps for itself.

**The runner has no backoff policy.** A run reports `nextAt` and `intervalMin`;
the runner stores those, wakes at the deadline, and renders the status line.
The cadence rule lives with the job (per feed for Refresh, one interval for
Sync), which is also why the stored row is four fields and not seven.

**A failure is a retry, not a cadence.** The two are different facts and the
Refresh job keeps them in different fields: `intervalMin` is what a feed earned
by answering, `nextAt` is when it is attempted next. A miss (or an
unreachable host, or a `500`) moves only `nextAt`, along a ladder that doubles
per consecutive failure up to the ceiling; the cadence waits. This is what a
laptop that sleeps or loses its connection needs — the retry is what gets
short again, and the cadence comes back exactly where it was. It also means a
genuinely broken source still decays to a daily attempt without teaching the
reader that an active source is quiet.

**A run that reached nothing is the network, not the feeds.** When every
attempted feed fails *without an answer* — no DNS, no route, a connection that
never opened, its own deadline aborted — and there are at least three of them,
the fetcher reports `offline`. Such a run judged no feed: it does not write a
per-feed error (an error badge says "this source is broken", not "the network
was away"), the job advances no failure streak and changes no cadence, and
every attempted feed is due again in one base interval. So a period without a
connection costs the reader minutes when it ends, not the hours the ladder had
built. The floor of three keeps a run whose due set happens to be one dead
host from being read as an outage; a single feed with a dead server keeps its
own error and its own ladder.

**Six verbs, and none of them a lifecycle.** Two belong to the runner (`add`,
`touch`), two to the handle a job keeps (`runNow`, `nudge`), and the last two
are the read and the teardown.

| verb | who calls it | what it does |
|---|---|---|
| `add(job)` | the service, twice, at construction | registers the job, arms its first deadline, returns its handle |
| `handle.runNow(scope)` | the Fetch/Sync buttons | runs the job in its chain, then re-arms |
| `handle.nudge(delay, cap)` | a mark, a star, a subscription change | moves the deadline to the end of the burst |
| `touch()` | every `/state` request and every stream connection | re-arms jobs that slept through an idle window |
| `status()` | `/state`, the agent tool | the job list the UI renders |
| `dispose()` | the plugin's teardown effect | stops the run in flight — no new feed starts, the reads in flight are cut — and makes a pending pass inert |

Start/stop are missing on purpose: the timers are created through `ctx.timeout`
(the mixin on `ctx.std.timer`) from the plugin's own context, so they belong to
its fiber and disappear with it. `tick` is missing too — a fake timer in the
suites advances time and awaits the pass a deadline started, which is the same
path production takes.

**Deadlines are data.** `.local/schedule.json` holds, per job: `nextAt`,
`intervalMin` (for the status line), `last` (what happened), and the job's own
`data` (Refresh: one clock per feed; Sync: the interval it is on). Losing a
timer to a reload loses no work: the next mount arms every job from the same
numbers.

**One writer per field.** A run's outcome writes `nextAt`/`intervalMin`/`last`;
`nudge` writes `nextAt` for a burst; the job's own policy writes its `data`;
`runNow` writes nothing, it runs the job directly; `touch` writes only
`lastActivity` and re-arms jobs that slept through an idle window.

## The primitives, and what each is used for

| primitive | here | why not more |
|---|---|---|
| `ctx.std.timer.timeout` | **the schedule**: one per job, disposed and re-armed as the deadline moves | — |
| `ctx.std.timer.interval` | not used | the fetch job's next run is the earliest per-feed clock, not a period; a fixed interval cannot express it |
| `ctx.std.timer.debounce` | not used | it is in-memory and dies on reload, and the burst cap ("never later than N from the start of the burst") is not expressible with it; the deadline is persisted instead |
| `ctx.std.timer.throttle` | not used | a burst cap is a deadline, not a rate limit |
| `ctx.schedule` | not used | durable Cron, but each occurrence is an Agent turn |

## Anatomy

```
arm(job)                     disarm previous, derive delay from nextAt
  ├ paused (reader away)     hold no timer; `touch` arms it again
  └ otherwise                ctx.timeout(fire, delay)             ← the wake-up

fire(job)   one pass in the job's chain, then arm(job) again
  guard: stopped / already running or queued   ► skip
  ensureLoaded()                               (once; persisted deadlines)
  paused?                                      ► hold no timer
  nextAt > now                                 ► arm for the remaining delay
  available()                                  ► false: nextAt = now + base
  due(now, data)                               ► false: nextAt = decision.nextAt ?? now + base
  run(context)                                 ► applyOutcome → nextAt, backoff, last
                                               ► persist
                                               ► onRun (drop caches)
                                               ► arm(job)
```

`runNow` disarms the job's timer, runs the job directly in the same chain, then
arms again. A manual run therefore cannot collide with a scheduled one, and it
does not disturb the backoff.

`applyOutcome` floors the next run at one second (`MIN_RERUN_MS`): a job that
asks to rerun immediately still waits a beat, so a nextAt in the past cannot
spin the reader. It never computes an interval itself — that is the job's last
word (`outcome.intervalMin`).

The same distinction the fetcher draws for feeds is drawn for the sync job: a
run that failed because the remote could not be reached retries at the base
interval (`Could not resolve host`, `Failed to connect`, a connection reset),
while a refusal (`Authentication failed`, a rejected push) backs off — retrying
a refusal sooner changes nothing.

## Deliberate behaviour changes from the hand-rolled clock

| change | reason |
|---|---|
| the first pass runs at mount instead of 12 s later | an overdue deadline should catch up, and nothing needs a settling wait |
| a paused job holds no timer | a timer for a deadline that will be skipped is waste; the reader's next request arms it |
| the debounce cap is a stored deadline, not a live debounce | it must survive a reload and it must not be swallowed by a running job |

## Cost

Measured with scratch scripts (not in CI): a deadline wake-up is O(1), and
re-arming a job disposes and creates one timeout (~80 µs). In steady state the
reader wakes when something is due — on the order of a few hundred wake-ups a
day — instead of on a fixed beat. Marks arm the sync job each time they move
its deadline; that is the only churn, and it is bounded by the mark rate.

## Ratchet

`tests/architecture.test.mjs` fails if:

- any Host module arms its own `setTimeout`/`setInterval` (`fetch.ts` is the
  documented exception: an HTTP abort deadline, shared with the CLI, not a
  schedule);
- `JobTimers` grows beyond its single `timeout` method;
- the plugin stops injecting `std:timer` or stops taking wake-ups from
  `ctx.timeout`.

`tests/plugin-timer.test.mjs` mounts the real plugin in a real Cordis context
with `@deepseek-ai/cordis-plugin-timer` and asserts one wake-up per job on
mount, that a self-rearming job keeps firing, and that disposal and reload
leave nothing armed. It needs a Harness checkout (`DSH_CHECKOUT` or a sibling
`deepseek-harness`) and skips visibly without one.

## Running

```bash
pnpm test        # builds, then runs every suite under tests/
```
