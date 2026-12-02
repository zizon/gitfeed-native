/**
 * Reader display preferences: one persisted snapshot behind every surface that
 * reads them. These values are per browser and never touch the checkout —
 * `config.json` in the data root holds the defaults the Host half resolves.
 */

import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GroupBy } from '../shared/types.js'
import { DEFAULT_RAIL } from './constants.js'

/** The display preferences the reader keeps between visits. */
export interface Prefs {
  /** Null means no explicit choice; the checkout's `config.json` answers. */
  groupBy: GroupBy | null
  hideEmpty: boolean | null
  markOnScroll: boolean | null
  showDigest: boolean | null
  /**
   * Order the rail and the grouped list by the sources the reader reads. Null
   * is the default, which is on: with no attention logged the order is the same
   * alphabetical one, so the switch only ever changes a list with evidence.
   */
  interestOrder: boolean | null
  /** Folder disclosure by name: a folder the reader opened or closed by hand. */
  folderOpen: Record<string, boolean>
  railW: number
  /**
   * Whether the source list is collapsed. A hidden panel keeps `railW`, so
   * bringing it back restores the width the reader chose.
   */
  railHidden: boolean
}

/** The one local-storage entry this snapshot persists under. */
const KEY = 'gitfeed.prefs'

/** The per-key entries the reader wrote before it kept one snapshot. */
const LEGACY = {
  groupBy: 'gitfeed.groupBy',
  hideEmpty: 'gitfeed.hideEmpty',
  markOnScroll: 'gitfeed.markOnScroll',
  showDigest: 'gitfeed.showDigest',
  folderOpen: 'gitfeed.folders',
  railW: 'gitfeed.railW',
} as const

function defaults(): Prefs {
  return {
    groupBy: null,
    hideEmpty: null,
    markOnScroll: null,
    showDigest: null,
    interestOrder: null,
    folderOpen: {},
    railW: DEFAULT_RAIL,
    railHidden: false,
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    // Private mode and a disabled store leave the built-in defaults in place.
    return null
  }
}

/** `'1'`/`'0'` and nothing else: an absent entry stays "no explicit choice". */
function asBool(raw: string | null): boolean | null {
  return raw === null ? null : raw !== '0'
}

function asGroupBy(raw: string | null): GroupBy | null {
  return raw === 'none' || raw === 'folder' || raw === 'feed' ? raw : null
}

/** A stored number, or the fallback when the entry is not one. */
function asNumber(raw: unknown, fallback: number): number {
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** A stored switch: `null` stays "no explicit choice". */
function asStoredBool(raw: unknown): boolean | null {
  return typeof raw === 'boolean' ? raw : null
}

/**
 * The whole snapshot this version reads, from whatever the browser stored.
 *
 * The store rehydrates the entry wholesale, so a key a later version added is
 * simply absent on an existing reader, and a key a version dropped is still
 * there: the snapshot is validated and rebuilt rather than trusted.
 * @param raw - the parsed entry, or null when there is none.
 * @returns the snapshot, or null when the entry is not an object.
 */
function restore(raw: unknown): Prefs | null {
  if (!raw || typeof raw !== 'object') return null
  const saved = raw as Partial<Prefs>
  return {
    groupBy: typeof saved.groupBy === 'string' ? asGroupBy(saved.groupBy) : null,
    hideEmpty: asStoredBool(saved.hideEmpty),
    markOnScroll: asStoredBool(saved.markOnScroll),
    showDigest: asStoredBool(saved.showDigest),
    interestOrder: asStoredBool(saved.interestOrder),
    folderOpen: saved.folderOpen && typeof saved.folderOpen === 'object' ? saved.folderOpen : {},
    railW: asNumber(saved.railW, DEFAULT_RAIL),
    railHidden: saved.railHidden === true,
  }
}

/** The browser's stored entry: its text, and what it parses to. */
interface StoredEntry {
  raw: string
  value: unknown
}

/** The browser's stored snapshot, or null when the key holds nothing. */
function stored(): StoredEntry | null {
  const raw = read(KEY)
  if (raw === null) return null
  try {
    return { raw: raw, value: JSON.parse(raw) }
  } catch {
    return { raw: raw, value: undefined }
  }
}

function asFolders(raw: string | null): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(raw === null ? '{}' : raw)
    return value && typeof value === 'object' ? value as Record<string, boolean> : {}
  } catch {
    return {}
  }
}

/**
 * Read the entries a browser wrote before this snapshot existed.
 * @returns the seeded preferences and the keys to clear, or null when the
 * browser never stored any.
 */
function legacy(): { prefs: Prefs; keys: string[] } | null {
  const written = Object.values(LEGACY).filter(function (key) { return read(key) !== null })
  if (written.length === 0) return null
  return {
    prefs: {
      groupBy: asGroupBy(read(LEGACY.groupBy)),
      hideEmpty: asBool(read(LEGACY.hideEmpty)),
      markOnScroll: asBool(read(LEGACY.markOnScroll)),
      showDigest: asBool(read(LEGACY.showDigest)),
      // The attention order arrived after the snapshot did: a legacy reader
      // has no entry for it, and the default is the behaviour it wants.
      interestOrder: null,
      folderOpen: asFolders(read(LEGACY.folderOpen)),
      railW: asNumber(read(LEGACY.railW), DEFAULT_RAIL),
      // The collapsed panel arrived with the snapshot: a legacy reader had no
      // way to hide it, so it starts shown.
      railHidden: false,
    },
    keys: written,
  }
}

/** The preferences source the controller reads at start and writes on change. */
export type PrefsStore = ReturnType<typeof createPrefs>

/**
 * Open the persisted preferences, seeding them from the pre-snapshot entries
 * the first time so an existing reader keeps the display it had.
 * @returns the live preferences snapshot.
 */
export function createPrefs(): ReturnType<typeof createSnapshotStore<Prefs>> {
  const seeded = legacy()
  const store = createSnapshotStore<Prefs>(
    seeded === null ? defaults() : seeded.prefs,
    { persist: { name: KEY } },
  )
  const entry = stored()
  const saved = entry === null ? null : restore(entry.value)
  if (saved !== null) {
    // Committing the validated snapshot as a new object also persists the keys
    // this version added, which the stored one cannot carry.
    store.set(saved)
  } else if (entry !== null) {
    // The key holds something this version cannot read as a snapshot — `null`,
    // a number, a string. The store rehydrated it whole, so it is replaced by a
    // snapshot before a surface reads a field off it.
    store.set(defaults())
  } else if (seeded !== null) {
    // The store persists from its change notification, which fires only when the
    // snapshot identity moves: commit the seed as a new object, before the
    // legacy entries go, or a reload reads defaults.
    store.set(Object.assign({}, store.getSnapshot()))
  }
  for (const key of seeded === null ? [] : seeded.keys) {
    try {
      localStorage.removeItem(key)
    } catch {
      // The seeded values are already in the snapshot; a stale entry is inert.
    }
  }
  return store
}
