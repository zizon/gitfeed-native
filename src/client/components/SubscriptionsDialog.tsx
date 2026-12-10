/** Importing an OPML export and exporting the current subscriptions.
 *
 * The rail has no room to explain an import: the two strategies are a choice
 * with consequences, and a file picker is the first thing that has to happen.
 * So the flow lives in the app's own dialog — a numbered guide, a drop target
 * that says what it wants, the two strategies as described cards, and the
 * export beside them. */

import { useMemo, useRef, useState } from '../react.js'
import {
  Button,
  IconCheckOutlineRegular,
  IconDownloadOutlineRegular,
  IconUploadOutlineRegular,
  IconWarningOutlineRegular,
  Modal,
  fileSizeText,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientState, Controller } from '../types.js'
import type { Translate } from '../locales.js'
import { outlineUrls, removedSubscriptionCount } from '../opml-outlines.js'

/** What the dialog needs from its opener. */
export interface SubscriptionsDialogProps {
  state: ClientState
  controller: Controller
  t: Translate
  onClose: () => void
}

/** One picked file, read as text once and held until the import runs. */
interface Picked {
  name: string
  text: string
  bytes: number
}

/**
 * The feed addresses one picked file names, or an empty list when the document
 * is not readable OPML. A parse failure is answered like a document with no
 * feeds: there is nothing to import, and the Host would refuse it too.
 * @param text the file, as read.
 * @returns the comparison keys the file names.
 */
function readOutlineUrls(text: string): string[] {
  try {
    const doc = new DOMParser().parseFromString(text, 'application/xml')
    if (doc.querySelector('parsererror') !== null) return []
    return outlineUrls(doc)
  } catch {
    return []
  }
}

/**
 * What the primary button says: the strategy, and — for a Replace that would
 * remove something — the armed confirm form that names the number.
 */
function actionLabel(t: Translate, picked: Picked | null, replace: boolean, armed: boolean, removed: number): string {
  if (picked === null) return t('subs.chooseFirst')
  if (!replace) return t('subs.mergeAction')
  if (armed && removed > 0) return t('subs.replaceConfirm', { n: removed })
  return t('subs.replaceAction')
}

/** Cancel, and the one action the picked file unlocks. */
function DialogFooter({ t, busy, ready, action, onClose, onPress }: {
  t: Translate
  busy: boolean
  ready: boolean
  action: string
  onClose: () => void
  onPress: () => void
}) {
  return (
    <>
      <Button variant="outline" disabled={busy} onClick={onClose}>{t('action.cancel')}</Button>
      <Button variant="primary" className="gf-subs-primary" disabled={!ready || busy} onClick={onPress}>{action}</Button>
    </>
  )
}

/** The export half: what the file will hold, and the download beside it. */
function ExportRow({ t, busy, exporting, count, onExport }: {
  t: Translate
  busy: boolean
  exporting: boolean
  count: number
  onExport: () => void
}) {
  return (
    <section className="gf-subs-export">
      <div className="gf-subs-export-text">
        <h3 className="gf-subs-step-title">{t('subs.exportTitle')}</h3>
        <p className="gf-subs-export-hint">{t('subs.exportHint', { n: count })}</p>
      </div>
      <Button
        className="gf-subs-download"
        variant="outline"
        size="sm"
        icon={<IconDownloadOutlineRegular size={14} />}
        disabled={busy || count === 0}
        onClick={onExport}
      >
        {exporting ? t('subs.exporting') : t('subs.download')}
      </Button>
    </section>
  )
}

/**
 * The two strategies as described cards: one is a choice, and each says what it
 * does before it is pressed.
 */
function ModeCards({ t, removed, replace, onReplace }: {
  t: Translate
  removed: number | null
  replace: boolean
  onReplace: (value: boolean) => void
}) {
  return (
    <div className="gf-subs-modes" role="radiogroup" aria-label={t('subs.stepMode')}>
      <button
        type="button"
        role="radio"
        aria-checked={!replace}
        className={`gf-subs-mode${replace ? '' : ' on'}`}
        onClick={function () { onReplace(false) }}
      >
        <span className="gf-subs-mode-head">
          <IconCheckOutlineRegular size={14} />
          <span className="gf-subs-mode-name">{t('subs.merge')}</span>
          {replace ? null : <span className="gf-subs-badge">{t('subs.recommended')}</span>}
        </span>
        <span className="gf-subs-mode-hint">{t('subs.mergeHint')}</span>
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={replace}
        className={`gf-subs-mode danger${replace ? ' on' : ''}`}
        onClick={function () { onReplace(true) }}
      >
        <span className="gf-subs-mode-head">
          <IconWarningOutlineRegular size={14} />
          <span className="gf-subs-mode-name">{t('subs.replace')}</span>
        </span>
        <span className="gf-subs-mode-hint">
          {removed ? t('subs.replaceHintCount', { n: removed }) : t('subs.replaceHint')}
        </span>
      </button>
    </div>
  )
}

/**
 * Step one: the file. A drop target that says what it wants, the browse button
 * inside it, and the file it now holds.
 */
export function FileStep({ t, busy, picked, error, onPick }: {
  t: Translate
  busy: boolean
  picked: Picked | null
  error: string | null
  onPick: (picked: Picked | null) => void
}) {
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  async function take(file: File | null | undefined) {
    if (!file || busy) return
    try {
      onPick({ name: file.name, text: await file.text(), bytes: file.size })
    } catch {
      onPick(null)
    }
  }

  function browse() {
    if (fileRef.current) fileRef.current.click()
  }

  return (
    <section className="gf-subs-step">
      <h3 className="gf-subs-step-title">
        <span className="gf-subs-step-num" aria-hidden="true">1</span>
        {t('subs.stepFile')}
      </h3>
      <div
        className={`gf-subs-drop${dragging ? ' dragging' : ''}${picked ? ' picked' : ''}`}
        role="button"
        tabIndex={0}
        onClick={browse}
        onKeyDown={function (event: { key: string; preventDefault: () => void }) {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          browse()
        }}
        onDragOver={function (event: { preventDefault: () => void }) { event.preventDefault(); setDragging(true) }}
        onDragEnter={function (event: { preventDefault: () => void }) { event.preventDefault(); setDragging(true) }}
        onDragLeave={function (event: { preventDefault: () => void }) { event.preventDefault(); setDragging(false) }}
        onDrop={function (event: { preventDefault: () => void; dataTransfer?: { files?: FileList | null } | null }) {
          event.preventDefault()
          setDragging(false)
          void take(event.dataTransfer?.files?.[0])
        }}
      >
        <input
          ref={fileRef}
          className="gf-subs-file"
          type="file"
          accept=".opml,.xml,application/xml,text/xml,text/x-opml"
          aria-label={t('subs.stepFile')}
          onChange={function (event: { target: { files?: FileList | null; value: string } }) {
            const file = event.target.files ? event.target.files[0] : null
            // Clearing the field lets the same file be chosen again after a
            // failed import; the input's own value would keep it.
            event.target.value = ''
            void take(file)
          }}
        />
        {picked === null
          ? (
            <>
              <IconUploadOutlineRegular size={22} />
              <span className="gf-subs-drop-main">{t('subs.dropHint')}</span>
              <span className="gf-subs-drop-sub">{t('subs.browse')}</span>
            </>
          )
          : (
            <>
              <span className="gf-subs-file-name" title={picked.name}>{picked.name}</span>
              <span className="gf-subs-file-size">{fileSizeText(picked.bytes)}</span>
              <span className="gf-subs-file-change">{t('subs.changeFile')}</span>
            </>
          )}
      </div>
      {error === null ? null : <span className="gf-subs-mode-hint" role="alert">{error}</span>}
    </section>
  )
}

export function SubscriptionsDialog({ state, controller, t, onClose }: SubscriptionsDialogProps) {
  const [picked, setPicked] = useState<Picked | null>(null)
  const [replace, setReplace] = useState(false)
  // Replace asks twice when it would remove something: the first press turns
  // the primary button into the number it is about to drop, the second runs it.
  const [armed, setArmed] = useState(false)

  const busyImport = state.busy.import
  const busyExport = state.busy.export
  const busy = busyImport || busyExport
  const count = state.feeds.length
  const fileUrls = useMemo(function () {
    return picked === null ? [] : readOutlineUrls(picked.text)
  }, [picked])
  const noFeeds = picked !== null && fileUrls.length === 0
  const removed = useMemo(function () {
    if (picked === null || noFeeds) return 0
    return removedSubscriptionCount(state.feeds.map(function (feed) { return feed.url }), fileUrls)
  }, [picked, noFeeds, fileUrls, state.feeds])
  const needsConfirm = replace && !noFeeds && removed > 0

  function close() {
    if (busy) return
    onClose()
  }

  function pick(next: Picked | null) {
    setPicked(next)
    setArmed(false)
  }

  function choose(value: boolean) {
    setReplace(value)
    setArmed(false)
  }

  async function submit() {
    if (!picked || busy || noFeeds) return
    const ok = await controller.feeds.importOpml(picked.text, replace)
    if (ok) onClose()
    else setArmed(false)
  }

  function press() {
    if (!picked || busy || noFeeds) return
    if (needsConfirm && !armed) {
      setArmed(true)
      return
    }
    void submit()
  }

  const action = busyImport
    ? t('subs.importing')
    : actionLabel(t, picked, replace, armed, removed)

  return (
    <Modal
      open
      title={t('subs.title')}
      closeLabel={t('action.cancel')}
      description={t('subs.description')}
      onClose={close}
      className="gf-subs-dialog"
      footer={<DialogFooter
        t={t}
        busy={busy}
        ready={picked !== null && !noFeeds}
        action={action}
        onClose={close}
        onPress={press}
      />}
    >
      <div className="gf-subs">
        <FileStep
          t={t}
          busy={busy}
          picked={picked}
          error={noFeeds ? t('subs.noOutlines') : null}
          onPick={pick}
        />

        <section className="gf-subs-step">
          <h3 className="gf-subs-step-title">
            <span className="gf-subs-step-num" aria-hidden="true">2</span>
            {t('subs.stepMode')}
          </h3>
          <ModeCards
            t={t}
            removed={picked === null || noFeeds ? null : removed}
            replace={replace}
            onReplace={choose}
          />
        </section>

        <ExportRow
          t={t}
          busy={busy}
          exporting={busyExport}
          count={count}
          onExport={function () { void controller.feeds.exportOpml() }}
        />
      </div>
    </Modal>
  )
}
