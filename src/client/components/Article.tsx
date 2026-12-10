/** One article, with the sanitized feed HTML and its actions. */

import { useCallback, useEffect, useMemo, useRef, useState } from '../react.js'
import type { ReactMouseEvent } from '../react.js'
import {
  IconCheckOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconRightUpOutlineRegular,
  ImageLightbox,
  useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientState, Controller, SurfaceProps } from '../types.js'
import type { Translate } from '../locales.js'
import type { Feed } from '../../shared/types.js'
import { folderNames } from '../derive.js'
import { IconButton } from './Controls.js'
import { FolderMenu } from './FolderMenu.js'
import { IconFolder, IconStar, IconUnreadDot } from '../icons.js'
import { fmtDate, sanitize } from '../util.js'

/**
 * The article's link, with the one-second confirmation the shared hook owns.
 * Mounted under the article's id, so the window cannot outlive the article it
 * was copied from and the next article starts from "Copy link" again.
 * @param props.href - the address to copy.
 * @param props.t - the reader's translate seat.
 */
function CopyLinkButton({ href, t }: { href: string; t: Translate }) {
  const copy = useClipboardCopy(href)
  return (
    <IconButton
      icon={copy.copied ? <IconCheckOutlineRegular size={16} /> : <IconCopyOutlineRegular size={16} />}
      label={copy.copied ? t('action.copied') : t('action.copyLink')}
      className={copy.copied ? 'gf-ok' : undefined}
      onClick={copy.onCopy}
    />
  )
}

/**
 * The article's bar: where it came from, its actions, and where to read it in
 * the original. The source is named beside these, which is why a source can be
 * moved from here while the article is open. The block spans the rows' width, so
 * the bar does too, and both start on the rows' text axis. The same bar frames
 * the piece at both ends.
 * @param props - the snapshot, its commands, the frame class, and the words.
 */
function ArticleBar({ className, state, controller, t, title, meta, feed, host, starred, unread }: {
  className: string
  state: ClientState
  controller: Controller
  t: Translate
  title: string
  meta: string
  feed: Feed | null | undefined
  host: string | null
  starred: boolean
  unread: boolean
}) {
  return (
    <div className={className}>
      {/* The piece names itself here rather than in a headline under the bar:
          the row above already carries the title as the list's entry, and a
          second, larger copy of it was one line of the same words twice. The
          bar keeps it in reach when the row has been scrolled away. */}
      <div className="gf-article-meta">
        {title ? <span className="gf-article-title">{title}</span> : null}
        <span className="gf-article-source">{meta}</span>
      </div>
      <div className="gf-article-actions">
        {/* The source is named in the metadata line right beside this, so the
            article is where a source is moved while it is being read. */}
        {feed
          ? (
            <FolderMenu
              folder={feed.folder}
              folders={folderNames(state.feeds)}
              label={t('action.moveSource')}
              t={t}
              align="end"
              onMove={function (name) { void controller.feeds.setFeedFolder(feed.id, name) }}
              trigger={function (picker) {
                return (
                  <IconButton
                    icon={<IconFolder size={14} />}
                    label={`${t('action.moveSource')}: ${feed.title}`}
                    hasPopup="menu"
                    expanded={picker.open}
                    onClick={picker.toggle}
                  />
                )
              }}
            />
          )
          : null}
        <IconButton
          icon={<IconStar filled={starred} size={16} />}
          label={starred ? t('action.unstar') : t('action.star')}
          active={starred}
          onClick={function () { controller.reading.toggleStar() }}
        />
        {/* The mark reads as what the article is now: a filled dot for an
            unread piece, an empty ring once it has been read. */}
        <IconButton
          icon={<IconUnreadDot size={16} filled={unread} />}
          label={t('action.markUnread')}
          onClick={function () { controller.reading.toggleRead() }}
        />
        {/* The reader already has the link in the title; this hands the same
            address to wherever they want to paste it. */}
        {host ? <CopyLinkButton key={host} href={host} t={t} /> : null}
        {host ? (
          <a
            className="gf-article-open"
            href={host}
            target="_blank"
            rel="noopener noreferrer"
            title={t('action.openOriginal')}
          >
            <IconRightUpOutlineRegular size={14} />
            {t('action.openOriginal')}
          </a>
        ) : null}
        <IconButton
          icon={<IconCloseOutlineRegular size={16} />}
          label={t('action.close')}
          onClick={function () { controller.reading.closeArticle() }}
        />
      </div>
    </div>
  )
}

/**
 * The sanitized feed body: a broken image disappears instead of leaving its
 * frame, and the reader's clicks land on the image they chose.
 * @param props.html - the sanitized body.
 * @param props.t - the reader's translate seat, for the empty-body line.
 * @param props.onImage - receives a click inside the body.
 */
function ArticleBody({ html, t, onImage }: {
  html: string
  t: Translate
  onImage: (event: ReactMouseEvent<HTMLDivElement>) => void
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(function () {
    const el = bodyRef.current
    if (!el) return
    const images = el.querySelectorAll('img')
    const broken: Array<[HTMLImageElement, () => void]> = []
    for (const img of images) {
      const handler = function () { img.style.display = 'none' }
      img.addEventListener('error', handler)
      broken.push([img, handler])
    }
    return function () {
      for (const pair of broken) pair[0].removeEventListener('error', pair[1])
    }
  }, [html])
  if (!html.trim()) return <p className="gf-muted">{t('article.noSummary')}</p>
  return (
    <div
      className="gf-article-body"
      ref={bodyRef}
      onClick={onImage}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

export function Article({ state, controller, t, rowInView }: SurfaceProps & { rowInView?: boolean }) {
  const item = state.byId.get(state.current || '')
  const itemSummary = item ? item.summary : ''
  /** The body image the reader opened, held by address so the article can change under it. */
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null)
  // The lightbox re-arms its listeners on every new callback, so a stable one
  // keeps a preview that the reader is looking at from being torn down.
  const closeZoom = useCallback(function () { setZoom(null) }, [])
  const feed = item ? state.feedMap.get(item.feed) : null
  const host = item && item.link && /^https?:/i.test(item.link) ? item.link : null
  const base = host || (feed && feed.siteUrl) || window.location.href
  const html = useMemo(function () {
    return sanitize(itemSummary || '', base)
  }, [itemSummary, base])

  // The block is only drawn for a row this list holds, and a row only exists
  // for an item the archive answered with, so there is nothing to draw without
  // one.
  if (!item) return null

  const starred = state.starred.has(item.id)
  const unread = !state.read.has(item.id)
  const meta: string[] = []
  meta.push(feed ? feed.title : item.feed)
  meta.push(fmtDate(item.date))
  if (item.author) meta.push(`${t('article.by')} ${item.author}`)

  // The bar is drawn once. The list pins it to the top of the scroll while the
  // piece is being read, and hands it to the bottom once its end is in view, so
  // the source and the actions are where the reader is without a second copy.

  /**
   * The body is feed HTML, so the click is delegated: a link keeps its own
   * behaviour, and an image opens at size instead of leaving the reader.
   * @param event - the click inside the rendered body.
   */
  function openImage(event: ReactMouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null
    const image = target && target.closest('img')
    if (!image) return
    event.preventDefault()
    setZoom({ src: image.getAttribute('src') || '', alt: image.getAttribute('alt') || '' })
  }

  return (
    <div className="gf-article">
      <ArticleBar
        className="gf-article-bar"
        state={state}
        controller={controller}
        t={t}
        title={rowInView ? '' : (item.title || t('article.untitled'))}
        meta={meta.join(' · ')}
        feed={feed}
        host={host}
        starred={starred}
        unread={unread}
      />
      {/* The list's scroller is the article's scroller: the body is laid out in
          the flow, so reading runs on past it into the rows below. It is as wide
          as the rows and starts on their axis: a piece is a block in the list,
          not a column beside it, so it uses the width the reader gave the list.
          The title is in the bar, which is why the body opens on its text. */}
      <div className="gf-article-content">
        <ArticleBody html={html} t={t} onImage={openImage} />
      </div>
      {zoom
        ? (
          <ImageLightbox
            src={zoom.src}
            alt={zoom.alt}
            labels={{ dialog: t('image.preview'), close: t('action.close') }}
            onClose={closeZoom}
          />
        )
        : null}
    </div>
  )
}
