/** The display-preference panel: four switches, the grouping chips, and the keys. */

import type { ReactNode } from '../react.js'
import { Pill, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientState, Controller } from '../types.js'
import type { Translate } from '../locales.js'

function prefRow(label: string, control: ReactNode) {
  return (
    <div className="gf-prefrow">
      <span className="gf-prefrow-label">{label}</span>
      {control}
    </div>
  )
}

export function DisplayPrefs({ state, controller, t }: {
  state: ClientState
  controller: Controller
  t: Translate
}) {
  const groupBy = state.groupBy || state.reader.groupBy || 'none'
  const hideEmpty = state.hideEmpty === null ? state.reader.hideEmptyFeeds : state.hideEmpty
  const markOnScroll = state.markOnScroll === null ? state.reader.markReadOnScroll : state.markOnScroll
  const showDigest = state.showDigest === null ? true : state.showDigest
  const interestOrder = state.interestOrder === null ? true : state.interestOrder
  const modes: Array<[string, string]> = [
    ['none', 'pref.none'],
    ['folder', 'pref.folder'],
    ['feed', 'pref.feed'],
  ]
  return (
    <>
      <div className="gf-prefgroup">
        <div className="gf-prefgroup-label">{t('pref.display')}</div>
        {prefRow(t('pref.hideEmpty'), (
          <Switch
            checked={hideEmpty}
            label={t('pref.hideEmpty')}
            onChange={function (value) { controller.prefs.setHideEmpty(value) }}
          />
        ))}
        {prefRow(t('pref.markOnScroll'), (
          <Switch
            checked={markOnScroll}
            label={t('pref.markOnScroll')}
            onChange={function (value) { controller.prefs.setMarkOnScroll(value) }}
          />
        ))}
        {prefRow(t('pref.showDigest'), (
          <Switch
            checked={showDigest}
            label={t('pref.showDigest')}
            onChange={function (value) { controller.prefs.setShowDigest(value) }}
          />
        ))}
        {prefRow(t('pref.interestOrder'), (
          <Switch
            checked={interestOrder}
            label={t('pref.interestOrder')}
            onChange={function (value) { controller.prefs.setInterestOrder(value) }}
          />
        ))}
      </div>
      <div className="gf-prefgroup">
        <div className="gf-prefgroup-label">{t('pref.groupBy')}</div>
        <div className="gf-pills">
          {modes.map(function (entry) {
            return (
              <Pill
                key={entry[0]}
                active={groupBy === entry[0]}
                aria-pressed={groupBy === entry[0]}
                onClick={function () { controller.prefs.setGroupBy(entry[0]) }}
              >
                {t(entry[1])}
              </Pill>
            )
          })}
        </div>
      </div>
      {/* The one place the reader learns the keys: everything else in the page
          is a pointer control, and a shortcut nobody can find is not one. */}
      <div className="gf-prefhint">{t('keys.hint')}</div>
    </>
  )
}
