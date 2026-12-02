/**
 * Local controls the shared atom set does not carry: the icon button the reader
 * uses wherever a glyph stands for an action, and the centered empty state used
 * by the list, the article pane, and the rail.
 *
 * The button is the app's button in its icon-only size, so the glyph, the hover
 * and focus behaviour, and the disabled fade come from the atom; the reader
 * states only the square box (28, 24, or 20) and its own colour meanings.
 */

import type { ReactNode, ReactMouseEvent } from '../react.js'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'

export function IconButton({ icon, label, onClick, disabled, active, size, spin, expanded, hasPopup, danger, tabIndex, className }: {
  icon: ReactNode
  label: string
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  active?: boolean
  /** The square box: 28 by default, 24 in a menu row, 20 inside a list row. */
  size?: 20 | 24 | 28
  spin?: boolean
  expanded?: boolean
  hasPopup?: 'menu' | 'dialog'
  danger?: boolean
  /** Override the tab stop, e.g. -1 for a button inside a list of rows. */
  tabIndex?: number
  className?: string
}) {
  const classes = [
    'gf-iconbtn',
    active ? 'on' : '',
    spin ? 'spin' : '',
    danger ? 'danger' : '',
    className ?? '',
  ].filter(Boolean).join(' ')
  // The app's default button is transparent until it is hovered, which is what
  // a row of glyphs wants. Its padding is sized for a label, so an icon-only
  // control states its square in the stylesheet instead (`.gf-iconbtn[data-size]`).
  const edge = size ?? 28
  // A disabled control keeps its tooltip: the label explains why it is inert.
  return (
    <Tooltip label={label} side="bottom" delayMs={500} disabled={false}>
      <Button
        variant="ghost"
        size="sm"
        className={classes}
        data-size={edge}
        icon={icon}
        aria-label={label}
        aria-haspopup={hasPopup}
        aria-expanded={expanded === undefined ? undefined : expanded}
        disabled={!!disabled}
        tabIndex={tabIndex}
        onClick={onClick}
      />
    </Tooltip>
  )
}

export function EmptyState({ icon, title, hint, action, className, children }: {
  icon?: ReactNode
  title?: string
  hint?: string
  action?: ReactNode
  className?: string
  children?: ReactNode
}) {
  return (
    <div className={`gf-placeholder${className ? ` ${className}` : ''}`}>
      {icon ? <div className="gf-placeholder-glyph">{icon}</div> : null}
      {title ? <div className="gf-placeholder-title">{title}</div> : null}
      {hint ? <p className="gf-placeholder-hint">{hint}</p> : null}
      {children}
      {action}
    </div>
  )
}
