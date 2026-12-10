/**
 * The display preferences' setters: each writes the persisted store and
 * publishes the change to every surface through the controller's UI state.
 *
 * They were the largest self-contained block of `controller.ts` — the client's
 * biggest unit — and they need nothing but the store and the publisher, so they
 * live beside the store's own type instead of inside the command record.
 */

import { RAIL_MAX, RAIL_MIN } from './constants.js'
import type { Prefs } from './prefs.js'
import type { Controller, ReaderUi } from './types.js'
import { clamp } from './util.js'

/** What a preference setter writes and publishes through. */
export interface PrefsPorts {
  /** Mutate the stored snapshot. */
  update(mutate: (draft: Prefs) => void): void
  /** The stored snapshot, for a value a setter has to copy before publishing. */
  snapshot(): Prefs
  /** Publish the part of the UI the preference moved. */
  publish(ui: Partial<ReaderUi>): void
}

/**
 * The controller's preference commands.
 * @param ports - the store and the publisher.
 * @returns the command surface the panels call.
 */
export function createPrefsCommands(ports: PrefsPorts): Controller['prefs'] {
  function store<K extends keyof Prefs>(key: K, value: Prefs[K], ui: Partial<ReaderUi>): void {
    ports.update(function (draft) { draft[key] = value })
    ports.publish(ui)
  }
  return {
    setGroupBy: function (value) {
      const next = value === 'folder' || value === 'feed' ? value : 'none'
      store('groupBy', next, { groupBy: next })
    },
    setHideEmpty: function (value) { store('hideEmpty', value, { hideEmpty: value }) },
    setMarkOnScroll: function (value) { store('markOnScroll', value, { markOnScroll: value }) },
    setShowDigest: function (value) { store('showDigest', value, { showDigest: value }) },
    setInterestOrder: function (value) { store('interestOrder', value, { interestOrder: value }) },
    setFolderOpen: function (name, open) {
      ports.update(function (draft) { draft.folderOpen[name] = open })
      ports.publish({ folderOpen: Object.assign({}, ports.snapshot().folderOpen) })
    },
    setRailWidth: function (width) {
      if (typeof width !== 'number' || !Number.isFinite(width)) return
      const railW = clamp(Math.round(width), RAIL_MIN, RAIL_MAX)
      store('railW', railW, { railW: railW })
    },
    setRailHidden: function (hidden) { store('railHidden', hidden, { railHidden: hidden }) },
  }
}
