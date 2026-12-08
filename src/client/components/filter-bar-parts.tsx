/**
 * The list's own controls, shared by the page's toolbar and the rail's second
 * bar: the three filters as one chip row, and the search field.
 */

import { useEffect, useRef, useState } from '../react.js'
import {
  IconSearchOutlineRegular,
  Input,
  Pill,
  SegmentedTabs,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SegmentedTab } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Controller, Filter } from '../types.js'
import type { Translate } from '../locales.js'

/** The filter the list answers to: the three views of one list. */
const FILTERS = [
  ['unread', 'filter.unread'],
  ['all', 'filter.all'],
  ['starred', 'filter.starred'],
] as const satisfies ReadonlyArray<readonly [Filter, string]>

/** The tab each filter owns, so a call site can label the panel beside it. */
export function filterTabId(filter: Filter): string {
  return `gf-filter-${filter}`
}

/** The panel the filter tabs control: the one list, filtered three ways. */
export const FILTER_PANEL_ID = 'gf-list-panel'

/**
 * The three list filters. The page has room for the app's tablist, which is
 * what a view switch is; the rail's second bar is 150px wide at its narrowest
 * and keeps the compact chip row, since a tablist sized to its labels cannot
 * shrink into it.
 */
export function FilterTabs({ filter, controller, t, compact }: {
  filter: Filter
  controller: Controller
  t: Translate
  compact?: boolean
}) {
  if (compact) {
    return (
      <div className="gf-pills compact" role="group" aria-label={t('filter.label')}>
        {FILTERS.map(function (entry) {
          return (
            <Pill
              key={entry[0]}
              active={filter === entry[0]}
              aria-pressed={filter === entry[0]}
              onClick={function () { controller.scope.setFilter(entry[0]) }}
            >
              {t(entry[1])}
            </Pill>
          )
        })}
      </div>
    )
  }
  const [unread, all, starred] = FILTERS
  const tabOf = function (entry: readonly [Filter, string]): SegmentedTab<Filter> {
    return { value: entry[0], label: t(entry[1]), id: filterTabId(entry[0]), panelId: FILTER_PANEL_ID }
  }
  const items: [SegmentedTab<Filter>, SegmentedTab<Filter>, SegmentedTab<Filter>] = [
    tabOf(unread), tabOf(all), tabOf(starred),
  ]
  return (
    <SegmentedTabs
      className="gf-filtertabs"
      size="sm"
      label={t('filter.label')}
      value={filter}
      items={items}
      onChange={function (next) { controller.scope.setFilter(next) }}
    />
  )
}

export function SearchBox({ controller, t, value, inputRef, compact }: {
  controller: Controller
  t: Translate
  value: string
  inputRef: React.RefObject<HTMLInputElement | null>
  compact?: boolean
}) {
  const [text, setText] = useState(value)
  const timer = useRef(0)
  // A query that arrives from elsewhere (Escape, a source change) also cancels
  // the keystroke still waiting to be sent: otherwise it re-applies the text
  // the reader just cleared, a fifth of a second later.
  useEffect(function () {
    clearTimeout(timer.current)
    setText(value)
  }, [value])
  useEffect(function () {
    return function () { clearTimeout(timer.current) }
  }, [])
  function onChange(event: { target: { value: string } }) {
    const next = event.target.value
    setText(next)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(function () { controller.scope.setQuery(next) }, 120)
  }
  return (
    <Input
      ref={inputRef}
      className={`gf-search${compact ? ' compact' : ''}`}
      type="search"
      icon={<IconSearchOutlineRegular size={16} />}
      value={text}
      placeholder={t('search.placeholder')}
      aria-label={t('search.placeholder')}
      spellCheck={false}
      autoComplete="off"
      onChange={onChange}
    />
  )
}
