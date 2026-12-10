/**
 * What the scheduler and the checkout are doing, as the status line, the rail
 * menu, and the rail's refresh marker report them. The sentences about a job
 * are built in `job-words.ts`; this module draws them.
 */

import type { ReactNode } from '../react.js'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ScheduleJobInfo } from '../../shared/types.js'
import type { ClientState } from '../types.js'
import type { Translate } from '../locales.js'
import { jobWords } from '../job-words.js'
import { fmtTime } from '../util.js'

/** One job of the reader's scheduler, by id; the fetch job drives the refresh UI. */
export function jobOf(state: ClientState, id: string): ScheduleJobInfo | undefined {
  return state.schedule.find(function (job) { return job.id === id })
}

/**
 * What one scheduler job is doing, in the app's state language: running, a run
 * that failed, a run that finished, or a job that has not run yet.
 * @param job - the job, when the reader has one.
 * @returns the dot state the status line shows beside the job's cadence.
 */
function jobState(job: ScheduleJobInfo | undefined): StateDotState {
  if (!job) return 'idle'
  if (job.running) return 'ongoing'
  if (job.last && !job.last.ok) return 'warning'
  return job.last ? 'done' : 'idle'
}

export function GitStatus({ state, t }: { state: ClientState; t: Translate }) {
  const git = state.git
  const fetchJob = jobOf(state, 'fetch')
  const syncJob = jobOf(state, 'git')
  const fetch = jobWords(fetchJob, t)
  const sync = jobWords(syncJob, t)
  const nodes: ReactNode[] = []
  if (!git || !git.repo) {
    nodes.push(<span key="nogit" className="gf-muted">{t('status.noGit')}</span>)
  } else {
    nodes.push(<b key="branch">{git.branch || '?'}</b>)
    if (git.behind) nodes.push(<span key="behind" className="gf-warn">{t('status.behind', { n: git.behind })}</span>)
    else if (git.ahead) nodes.push(<span key="ahead">{t('status.ahead', { n: git.ahead })}</span>)
    else if (git.dirty) nodes.push(<span key="dirty" className="gf-warn">{t('status.dirty')}</span>)
  }
  if (fetchJob && fetchJob.enabled) {
    const detail = [fetch.last, fetch.counts].filter(Boolean).join(' · ')
    nodes.push(
      <span
        key="auto"
        className="gf-statusjob"
        title={detail}
        /* The dot is decorative; a failed run has to be in the words. */
        aria-label={fetchJob.last && !fetchJob.last.ok
          ? [fetch.cadence, fetch.last, fetch.counts].filter(Boolean).join(' · ')
          : undefined}
      >
        <StateDot state={jobState(fetchJob)} />
        {fetch.cadence}
      </span>,
    )
  }
  if (fetchJob && fetchJob.running) nodes.push(<span key="running" className="gf-muted">{t('status.running')}</span>)
  // The sync cadence belongs to the rail's menu, which is where read state is
  // acted on; the bar carries only a *failure* of the push, so a healthy sync
  // does not spend the bar's width on a countdown nobody acts on here. At the
  // default window that width is what keeps the bar on one row.
  if (syncJob && syncJob.enabled && syncJob.last && !syncJob.last.ok) {
    const detail = [sync.cadence, sync.next, sync.last, sync.verdict].filter(Boolean).join(' · ')
    nodes.push(
      <span
        key="sync"
        className="gf-statusjob"
        title={detail}
        aria-label={[sync.last, sync.verdict].filter(Boolean).join(' · ')}
      >
        <StateDot state={jobState(syncJob)} />
        {sync.verdict || t('status.syncFailed')}
      </span>,
    )
  }
  return <div className="gf-status">{nodes}</div>
}

/** Compact background-refresh indicator: age of the last run, and a warn tint when it failed. */
export function RefreshState({ state, t }: { state: ClientState; t: Translate }) {
  const job = jobOf(state, 'fetch')
  if (!job || !job.enabled) return null
  const run = job.last
  // Partial failures stay quiet: the Feeds list marks those rows and the
  // tooltip carries the counts. Only a run where every feed failed is an alarm.
  const broken = run ? !run.ok : false
  // Said as when the run happened, not as an age with a suffix: fmtTime can
  // answer "now" or "3 Dec", and either one followed by "ago" is wrong.
  const age = job.lastRunAt
    ? t('status.updated', { age: fmtTime(job.lastRunAt, t) })
    : t('status.never')
  const words = jobWords(job, t)
  const title = [
    words.cadence,
    words.next,
    words.last,
    words.feeds,
    words.counts,
  ].filter(Boolean).join(' · ')
  // No glyph: the refresh button a few pixels above already carries one, and a
  // second arrow that does not act reads as a second button.
  return (
    <span
      className={`gf-refresh-state${job.running ? ' running' : broken ? ' warn' : ''}`}
      title={title}
      aria-label={title}
      role="status"
    >
      {job.running ? '…' : age}
    </span>
  )
}
