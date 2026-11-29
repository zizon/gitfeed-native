/** One article, with the sanitized feed HTML and its actions. */

import { useEffect, useMemo, useRef, useState } from '../react.js'
import {
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconRightUpOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ArticleProps, ClientState, Controller } from '../types.js'
import type { Translate } from '../locales.js'
import type { Feed } from '../../shared/types.js'
import { folderNames } from '../derive.js'
import { EmptyArticle } from './Placeholders.js'
import { IconButton } from './Controls.js'
import { FolderMenu } from './FolderMenu.js'
import { IconFolder, IconStar, IconUnreadDot } from '../icons.js'
import { fmtDate, sanitize } from '../util.js'

/**
 * The article's metadata row: where it came from, its actions, and where to read
 * it in the original. The source is named beside these, which is why a source can
 * be moved from here while the article is open.
 */
function ArticleTopBar({ state, controller, t, compact, feed, host, starred, unread, meta }: {
  state: ClientState
  controller: Controller
  t: Translate
  compact?: boolean
  feed: Feed | null | undefined
  host: string | null
  starred: boolean
  unread: boolean
  meta: string[]
}) {
  return (
    <div className="gf-article-top">
      {compact ? (
        <IconButton
          icon={<IconChevronLeftOutlineRegular size={16} />}
          label={t('action.back')}
          onClick={function () { controller.closeArticle() }}
        />
      ) : null}
      <div className="gf-article-meta">{meta.join(' · ')}</div>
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
              onMove={function (name) { void controller.setFeedFolder(feed.id, name) }}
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
          onClick={function () { controller.toggleStar() }}
        />
        {/* The mark reads as what the article is now: a filled dot for an unread
            piece, an empty ring once it has been read. */}
        <IconButton
          icon={<IconUnreadDot size={16} filled={unread} />}
          label={t('action.markUnread')}
          onClick={function () { controller.toggleRead() }}
        />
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
        {compact ? null : (
          <IconButton
            icon={<IconCloseOutlineRegular size={16} />}
            label={t('action.close')}
            onClick={function () { controller.closeArticle() }}
          />
        )}
      </div>
    </div>
  )
}

export function Article({ state, controller, t, compact }: ArticleProps) {
  const item = state.byId.get(state.current || '')
  const itemId = item ? item.id : ''
  const itemSummary = item ? item.summary : ''
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Past the opening of the article the reading flow matters more than the
  // metadata, so a compact "next" control follows the viewport instead of
  // sitting at the top of the pane.
  const [deep, setDeep] = useState(false)
  const feed = item ? state.feedMap.get(item.feed) : null
  const host = item && item.link && /^https?:/i.test(item.link) ? item.link : null
  const base = host || (feed && feed.siteUrl) || window.location.href
  const html = useMemo(function () {
    return sanitize(itemSummary || '', base)
  }, [itemSummary, base])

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

  useEffect(function () {
    const el = scrollRef.current
    if (!el) return
    // React reuses the scroller when the open row changes, so a new article
    // would otherwise open at the previous one's depth with its float control
    // already showing.
    el.scrollTop = 0
    setDeep(false)
    const onScroll = function () { setDeep(el.scrollTop > 240) }
    el.addEventListener('scroll', onScroll, { passive: true })
    return function () { el.removeEventListener('scroll', onScroll) }
  }, [itemId])

  if (!item) {
    return compact ? null : <EmptyArticle t={t} />
  }

  const starred = state.starred.has(item.id)
  const unread = !state.read.has(item.id)
  const meta: string[] = []
  meta.push(feed ? feed.title : item.feed)
  meta.push(fmtDate(item.date))
  if (item.author) meta.push(`${t('article.by')} ${item.author}`)

  const topBar = (
    <ArticleTopBar
      state={state}
      controller={controller}
      t={t}
      compact={compact}
      feed={feed}
      host={host}
      starred={starred}
      unread={unread}
      meta={meta}
    />
  )

  const body = html.trim()
    ? <div className="gf-article-body" ref={bodyRef} dangerouslySetInnerHTML={{ __html: html }} />
    : <p className="gf-muted">{t('article.noSummary')}</p>

  const scroller = (
    <div className="gf-article-scroll" ref={scrollRef}>
      <h1>
        {host
          ? <a href={host} target="_blank" rel="noopener noreferrer">{item.title || t('article.untitled')}</a>
          : (item.title || '(untitled)')}
      </h1>
      {body}
    </div>
  )

  // Past the opening of the piece, offer the next article where the reader
  // already is instead of asking them to scroll back up to the metadata row.
  const nextFloat = deep
    ? (
      <div className="gf-readfloat">
        <button
          type="button"
          className="gf-markfloat-main gf-nextbtn"
          title={t('action.next')}
          onClick={function () { controller.move(1) }}
        >
          <span className="gf-markfloat-label">{t('action.next')}</span>
          <IconChevronRightOutlineRegular size={14} />
        </button>
      </div>
    )
    : null

  return (
    <div className={`gf-article${compact ? ' compact' : ''}`}>
      {topBar}
      {scroller}
      {nextFloat}
    </div>
  )
}
