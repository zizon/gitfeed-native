// The reader's Host state machine, assembled: the record the other four modules
// work on, the objects it builds, and the entry that composes them.

import { loadRuntimeFeeds, runFetch } from './fetch.js'
import { createFetchJob, createSyncJob } from './jobs.js'
import { createJobRunner } from './runner.js'
import type { JobHandle, JobRunner } from './runner.js'
import { ROW_DEFAULTS, pathsFor } from './settings.js'
import { createLiveState } from './live.js'
import type { Item } from '../shared/types.js'


import { pull as pullRemote, sync as syncRemote } from './git.js'
import type { GitfeedOptions, ServiceRecord } from './service-core.js'
import {
  archivedLengths, disarmProbe, fileVersion, frames, getState, gitInfo, invalidate, invalidateGit,
  invalidateItems, itemBody, refresh, search, settings, withCheckout,
} from './service-snapshot.js'
import {
  addFeed, attention, checkCustomFeed, customFeeds, ensureLocalMeta, exportOpml, gitAction, importOpml,
  mark, removeFeed, runLocalFetch, scaffoldCustomFeed, setFeedFolder, star,
} from './service-commands.js'
import { getForTool, listForTool, statusForTool } from './service-tools.js'

export function createGitfeed(options: GitfeedOptions) {
  const root = options.root
  const record: ServiceRecord = {
    config: {
      root: root,
      logger: options.logger || console,
      paths: pathsFor(root),
      // Resolved against the one table, not against numbers written here: the
      // CLI and the suites build a service without the Host row, and they must
      // get the reader the row documents.
      refreshMinutes: Number.isFinite(Number(options.refreshMinutes))
        ? Math.max(0, Number(options.refreshMinutes))
        : ROW_DEFAULTS.refreshMinutes,
      idleMinutes: Number(options.idleMinutes) > 0 ? Number(options.idleMinutes) : ROW_DEFAULTS.idleMinutes,
      allowGit: options.allowGit ?? ROW_DEFAULTS.allowGit,
      adaptive: options.adaptive ?? ROW_DEFAULTS.adaptive,
      maxIntervalMinutes: Number.isFinite(Number(options.maxIntervalMinutes))
        ? Math.max(1, Number(options.maxIntervalMinutes))
        : ROW_DEFAULTS.maxIntervalMinutes,
      syncMinutes: Number.isFinite(Number(options.syncMinutes))
        ? Math.max(0, Number(options.syncMinutes))
        : ROW_DEFAULTS.syncMinutes,
      syncMaxMinutes: Number.isFinite(Number(options.syncMaxMinutes))
        ? Math.max(1, Number(options.syncMaxMinutes))
        : ROW_DEFAULTS.syncMaxMinutes,
    },
    cache: {
      itemsCache: { version: null, items: null },
      shardRows: new Map<string, { stamp: string; rows: Item[] }>(),
      gitCache: { at: 0, value: null },
      gitFacts: null,
      searchTexts: null,
      searchTitles: '',
      searchSig: new Map(),
    },
    life: {
      writeQueue: Promise.resolve(),
      checkout: Promise.resolve(),
      disposed: false,
      stopping: new AbortController(),
      timers: options.timers,
      clock: options.now ?? (function () { return Date.now() }),
      attached: 0,
      interestSeedQueued: false,
      probeWaker: null,
      runner: null as unknown as JobRunner,
      refreshJob: null as unknown as JobHandle,
      syncJob: null as unknown as JobHandle,
    },
    live: createLiveState(),
  }
  bootstrap(record)
  return apiOf(record)
}

function apiOf(rec: ServiceRecord) {
  return {
    root: rec.config.root,
    getState: getState.bind(null, rec),
    mark: mark.bind(null, rec),
    star: star.bind(null, rec),
    attention: attention.bind(null, rec),
    addFeed: addFeed.bind(null, rec),
    importOpml: importOpml.bind(null, rec),
    exportOpml: exportOpml.bind(null, rec),
    removeFeed: removeFeed.bind(null, rec),
    setFeedFolder: setFeedFolder.bind(null, rec),
    runLocalFetch: runLocalFetch.bind(null, rec),
    scaffoldCustomFeed: scaffoldCustomFeed.bind(null, rec),
    checkCustomFeed: checkCustomFeed.bind(null, rec),
    customFeeds: customFeeds.bind(null, rec),
    pull: function () { return gitAction(rec, 'pull') },
    sync: function () { return gitAction(rec, 'sync') },
    settings: settings.bind(null, rec),
    listForTool: listForTool.bind(null, rec),
    getForTool: getForTool.bind(null, rec),
    statusForTool: statusForTool.bind(null, rec),
    search: search.bind(null, rec),
    itemBody: itemBody.bind(null, rec),
    frames: frames.bind(null, rec),
    /** Re-read the data root and announce what changed (the stream's probe, by hand). */
    refresh: refresh.bind(null, rec),
    dispose: dispose.bind(null, rec),
  }
}

function bootstrap(rec: ServiceRecord): void {
  // The runner owns every periodic run: the fetch job's per-feed clocks
  // and the sync job's push/pull debounce both live here, not in a timer.
  rec.life.runner = createJobRunner({
    root: rec.config.root,
    logger: rec.config.logger,
    idleMinutes: rec.config.idleMinutes,
    timers: rec.life.timers,
    now: rec.life.clock,
    // A run wrote something: drop the caches keyed on those files and let the
    // stream read once and announce what the run actually changed. A refresh
    // run only writes the ignored local cache, so it does not invalidate what
    // git reports.
    onRun: function (id) {
      invalidateItems(rec)
      if (id !== 'fetch') invalidateGit(rec)
      void refresh(rec, { force: true, git: id !== 'fetch' })
    },
  })

  rec.life.refreshJob = rec.life.runner.add(createFetchJob({
    refreshMinutes: rec.config.refreshMinutes,
    maxIntervalMinutes: rec.config.maxIntervalMinutes,
    adaptive: rec.config.adaptive,
    idleMinutes: rec.config.idleMinutes,
    loadFeeds: function () { return loadRuntimeFeeds(rec.config.root) },
    fetch: async function (scope) {
      if (rec.life.disposed) throw new Error('gitfeed is unloading')
      await ensureLocalMeta(rec)
      return runFetch({
        root: rec.config.root,
        dataDir: '.local',
        only: scope.only,
        feeds: scope.feeds,
        // The merged model is already in memory; the run does not read the
        // archive again to learn which ids it holds.
        known: await archivedLengths(rec),
        signal: rec.life.stopping.signal,
      })
    },
  }))

  rec.life.syncJob = rec.life.runner.add(createSyncJob({
    allowGit: rec.config.allowGit,
    syncMinutes: rec.config.syncMinutes,
    maxIntervalMinutes: rec.config.syncMaxMinutes,
    gitInfo: gitInfo.bind(null, rec),
    // The checkout lock is what keeps a pull's autostash from swallowing a mark
    // that lands inside it: both sides of that race take this lock.
    pull: function () { return withCheckout(rec, function () { return pullRemote(rec.config.root) }) },
    sync: function () { return withCheckout(rec, function () { return syncRemote(rec.config.root) }) },
    version: fileVersion.bind(null, rec),
  }))
}

function dispose(rec: ServiceRecord): void {
  rec.life.disposed = true
  // Before the runner: a run it is about to forget should stop asking the
  // network for feeds.
  rec.life.stopping.abort()
  disarmProbe(rec)
  rec.live.wake()
  rec.life.attached = 0
  rec.life.runner.dispose()
  invalidate(rec)
}

export type GitfeedService = ReturnType<typeof createGitfeed>
