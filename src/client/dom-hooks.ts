// The hooks that watch the document: mounting, outside clicks, popover focus,
// the in-place confirm's keyboard, and the one-keyboard-owner arbitration for
// multiple surfaces. The list's
// own machinery is `list-hooks.ts`; a module named for its subject says which.

import { focusWithoutRing, isBehindModal, modalSelector } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useRef } from './react.js'
import type { RefObject } from './react.js'
import type { Controller } from './types.js'

const keyboardSurfaces = new Set<string>()
const keyboardOwner: { id: string | null } = { id: null }
let keyboardSeq = 0

/**
 * Whether a dialog currently covers the reader, so the page must leave it its
 * keys. The shared layer set answers for the app's own modals; a dialog that
 * runs its own keyboard — the image lightbox renders one without registering a
 * layer — is only visible in the document, so the selector covers that case.
 * @param anchor - the reader's root, when it is mounted.
 * @returns true when the keys belong to a dialog instead of the page.
 */
function dialogOwnsKeys(anchor: HTMLElement | null): boolean {
  if (isBehindModal(anchor)) return true
  // A dialog that has the focus owns the keyboard, even when it sits inside the
  // reader's own root: the settings panel is deliberately not modal (the list
  // behind it answers the pointer so a switch shows its effect at once), but
  // the letters the reader would otherwise spend on the rows belong to the
  // controls it just focused.
  const active = document.activeElement
  if (active !== null && active.closest(`${modalSelector}, [role="dialog"]`) !== null) return true
  // A dialog that does not contain the reader covers it; asking only the first
  // match would answer with an outer surface.
  const covering = document.querySelectorAll(`${modalSelector}, [role="dialog"]`)
  for (const dialog of covering) {
    if (anchor === null || !dialog.contains(anchor)) return true
  }
  return false
}

/** The controls a popover hands its first Tab to, in the app's own order. */
const focusable = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'

/**
 * Give a non-modal popover the keyboard while it is open: move focus to its
 * first control, and hand it back to the control that opened it on close. The
 * panel carries `role="dialog"` without `aria-modal`, so the reader keeps its
 * keys and the dialog answers the ones it was given.
 * @param panel - the popover element.
 * @param open - whether the popover is showing.
 */
export function usePopoverFocus(panel: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(function () {
    if (!open) return
    const el = panel.current
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const first = el ? el.querySelector<HTMLElement>(focusable) : null
    if (first) focusWithoutRing(first)
    return function () {
      if (opener && opener.isConnected) focusWithoutRing(opener)
    }
  }, [panel, open])
}

/** The Cancel control inside an in-place confirm, wherever the row puts it. */
const confirmCancel = '.gf-confirm-cancel'

/**
 * The control that armed an in-place confirm, found by the label it carries.
 * The confirm replaced that control with rows of its own, so the element that
 * gets the keyboard back is a different node: the label is what outlives it.
 * @param label - the control's aria-label.
 * @returns the first element still in the document under that label.
 */
function labelled(label: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>('[aria-label]')) {
    if (element.getAttribute('aria-label') === label && element.isConnected) return element
  }
  return null
}

/** What an in-place confirm reads off a keydown. */
export interface ConfirmKeyEvent {
  key: string
  preventDefault: () => void
}

/**
 * The keyboard of an in-place confirm — the row that swaps a control for "are
 * you sure?".
 *
 * The control that armed it left the DOM with the row it was in, so the Cancel
 * button takes the keyboard when the confirm appears. Escape cancels from
 * inside the confirm and stops there: the surface's own window handler leaves a
 * handled Escape alone, and an unhandled one would close the open article
 * instead of putting this row away. A cancel hands the keyboard back to the
 * control the confirm replaced — read from the label it keeps, because the
 * element itself is new. A reader who moved on keeps wherever they went.
 * @param openerLabel - the aria-label of the control the confirm replaced.
 * @param active - whether the confirm is the row's current shape.
 * @param onCancel - what the Cancel button runs.
 * @returns the ref for the confirm row, and the keydown it answers.
 */
export function useConfirmRow(openerLabel: string, active: boolean, onCancel: () => void): {
  rowRef: RefObject<HTMLDivElement | null>
  onKeyDown: (event: ConfirmKeyEvent) => void
} {
  const rowRef = useRef<HTMLDivElement | null>(null)
  // The newest cancel, read through a ref: a re-render of the row must not
  // re-run the effect that holds the keyboard.
  const cancel = useRef(onCancel)
  cancel.current = onCancel

  useEffect(function () {
    if (!active) return
    const row = rowRef.current
    const button = row ? row.querySelector<HTMLElement>(confirmCancel) : null
    if (button) focusWithoutRing(button)
    return function () {
      // The confirm still holds the keyboard: its own buttons left, or focus
      // fell to the document when they did. Anything else is where the reader
      // moved, and is not ours to take back.
      const focus = document.activeElement
      const unclaimed = focus === null || focus === document.body || !focus.isConnected
      if (!unclaimed && row !== null && !row.contains(focus)) return
      const opener = labelled(openerLabel)
      if (!opener) return
      focusWithoutRing(opener)
      // A control a hover reveals cannot hold the keyboard while it is hidden,
      // so the row's own button takes it: the row then has focus-within, which
      // is what reveals the actions again, and Tab reaches them from there.
      if (document.activeElement !== opener) {
        const feed = opener.closest<HTMLElement>('.gf-feed')
        const main = feed ? feed.querySelector<HTMLElement>('.gf-feed-main') : null
        if (main) focusWithoutRing(main)
      }
    }
  }, [active, openerLabel])

  function onKeyDown(event: ConfirmKeyEvent): void {
    if (event.key !== 'Escape') return
    // Handled here, so the window handler leaves it alone: the confirm is armed
    // over an open article, and Escape is meant for the confirm.
    event.preventDefault()
    cancel.current()
  }

  return { rowRef: rowRef, onKeyDown: onKeyDown }
}

export function useMount(controller: Controller): void {
  useEffect(function () {
    controller.mount()
    return function () { controller.unmount() }
  }, [controller])
}

export function useOutsideClose(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onClose: () => void,
  ignore?: RefObject<HTMLElement | null>,
): void {
  useEffect(function () {
    if (!active) return
    const onPointer = function (event: PointerEvent) {
      const target = event.target as Node | null
      // The control that opened the panel is not outside it: closing on the
      // press would let the release's own click re-open what the press closed.
      if (ignore && ignore.current && target && ignore.current.contains(target)) return
      if (ref.current && target && !ref.current.contains(target)) onClose()
    }
    const onKey = function (event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      // The same Escape must not also close the article or clear the scope in
      // the surface's own window handler.
      event.preventDefault()
      onClose()
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey)
    return function () {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [active, ref, onClose, ignore])
}

export function useKeyboard(
  controller: Controller,
  searchRef: RefObject<HTMLInputElement | null>,
  rootRef: RefObject<HTMLElement | null>,
  enabled?: boolean,
): void {
  const idRef = useRef<string | null>(null)
  if (idRef.current === null) idRef.current = `gitfeed-keyboard-${++keyboardSeq}`

  useEffect(function () {
    if (enabled === false) return
    const id = idRef.current
    if (id === null) return
    const el = rootRef.current
    keyboardSurfaces.add(id)
    keyboardOwner.id = id
    const activate = function () { keyboardOwner.id = id }
    if (el) {
      el.addEventListener('pointerdown', activate, true)
      el.addEventListener('focusin', activate, true)
    }
    return function () {
      keyboardSurfaces.delete(id)
      if (el) {
        el.removeEventListener('pointerdown', activate, true)
        el.removeEventListener('focusin', activate, true)
      }
      if (keyboardOwner.id === id) {
        keyboardOwner.id = null
        for (const other of keyboardSurfaces) keyboardOwner.id = other
      }
    }
  }, [rootRef, enabled])

  useEffect(function () {
    function onKey(event: KeyboardEvent) {
      if (enabled === false) return
      if (keyboardOwner.id !== idRef.current) return
      const target = event.target as HTMLElement | null
      const tag = target && target.tagName ? target.tagName.toLowerCase() : ''
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || !!(target && target.isContentEditable)
      if (typing) {
        if (event.key === 'Escape') target?.blur()
        return
      }
      if (event.defaultPrevented) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      // A dialog owns the keyboard while it is open: the list behind it must
      // not mark, star, or move under the reader's hands. Asked after the
      // cheap guards, because the probe reads the document.
      if (dialogOwnsKeys(rootRef.current)) return
      switch (event.key) {
        case 'j':
        case 'ArrowDown':
          event.preventDefault()
          controller.reading.move(1)
          break
        case 'k':
        case 'ArrowUp':
          event.preventDefault()
          controller.reading.move(-1)
          break
        case 'm':
          event.preventDefault()
          controller.reading.toggleRead()
          break
        case 's':
          event.preventDefault()
          controller.reading.toggleStar()
          break
        case 'o':
          event.preventDefault()
          controller.reading.openCurrent()
          break
        case 'u':
          event.preventDefault()
          controller.scope.setFilter('unread')
          break
        case 'a':
          event.preventDefault()
          controller.scope.setFilter('all')
          break
        case '/':
          event.preventDefault()
          searchRef.current?.focus()
          break
        case 'Escape':
          event.preventDefault()
          controller.reading.escape()
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return function () { window.removeEventListener('keydown', onKey) }
  }, [controller, searchRef, rootRef, enabled])
}
