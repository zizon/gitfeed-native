/** The list's rows, section headers, and article chrome. */

export const LIST = `
.gf-listbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
}
.gf-count-label { flex: 1; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
/* A refresh's held rows, asked for from the bar that already counts them: a
   control, not a badge. It sits where the reader looks for the list's state. */
.gf-newitems {
  flex: none;
  height: 22px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
  cursor: pointer;
}
.gf-newitems:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 0;
}
@media (hover: hover) {
  .gf-newitems:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
/* The list's first paint: the rows it is about to draw, as their own height
   and the theme's skeleton wash, so the page does not jump when it lands. */
.gf-skel { flex: 1 1 auto; min-height: 0; overflow: hidden; padding: 4px 12px; }
.gf-skel-row { display: flex; flex-direction: column; justify-content: center; gap: 6px; }
.gf-skel-line { height: 10px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-bg-skeleton); }
.gf-scrollwrap { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; position: relative; }
/* The list owns the scroll position: a rebuild sets it before the frame is
   painted, so the browser's own anchoring must not move it somewhere else. */
.gf-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; position: relative; overflow-anchor: none; }
.gf-listpane .gf-scroll { padding-bottom: 52px; }
/* One viewport of scroll past the last row: the rows the list ends on have to
   be able to leave the viewport to be read, and this is where the reader
   learns the list is over. */
.gf-endnote {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.gf-group {
  position: sticky;
  top: 0;
  z-index: 2;
  height: 32px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-menu-group-header-fill);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
}
/* The header of the section the viewport sits in, while that header's own row
   is above the mounted band. It holds the top edge instead of pulling the rows
   back to it, so a section of thousands of rows costs one header, not all of
   them. */
.gf-group-pinned {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 3;
}
/* With an article open the top edge belongs to its bar: a section head that
   sticks would sit over the article it is not the head of. */
.gf-listpane[data-article-open] .gf-group { position: static; }

.gf-group-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gf-group-open {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
@media (hover: hover) {
  .gf-group-open:hover { color: var(--dsw-alias-label-primary); text-decoration: underline; text-underline-offset: 2px; }
}
.gf-group-open.on { color: var(--dsw-alias-label-primary); }
.gf-group-open:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
  border-radius: var(--dsw-radius-xs);
}
.gf-group-actions { margin-left: auto; display: flex; align-items: center; gap: 4px; }
.gf-group-unsub { color: var(--dsw-alias-label-tertiary); }
@media (hover: hover) {
  .gf-group-unsub:hover { color: var(--dsw-alias-state-error-primary); }
}

.gf-row {
  height: 66px;
  display: flex;
  align-items: flex-start;
  /* The star is laid over the row's right edge rather than taking a column of
     its own: it then shares the right alignment line with the age under it,
     where the earlier 20px column of its own put it a box to the right. */
  position: relative;
  padding: 4px 12px 4px 0;
  cursor: pointer;
  user-select: none;
}
/* A hairline at the row's foot, on the text axis. Three lines per row with
   nothing between them read as one block from the top of the list to its end;
   the rule is drawn rather than bordered so the fixed 66px height the list
   computes its offsets from does not change. */
.gf-row::after {
  content: '';
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 0;
  height: 0.5px;
  background: var(--dsw-alias-border-l1);
}
/* The row's target: title, meta and digest, with the star beside it. The lines
   start at the row's own 4px inset — where the star's 20px box starts — so the
   star sits on the title's line instead of floating above it. Rows are a fixed
   height because the list computes its offsets from it. */
.gf-row-main {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 2px;
  padding: 0 0 0 12px;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.gf-listpane.rows-plain .gf-row { height: 46px; }
.gf-row.active { background: var(--dsw-alias-interactive-bg-active); }
/* A row that landed while the reader was open fades in where it belongs
   instead of appearing as a hard cut in the middle of a scroll. */
.gf-row.gf-row-in { animation: gf-row-in var(--ds-transition-duration, 200ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)) both; }
@keyframes gf-row-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .gf-row.gf-row-in { animation: none; }
  /* The one spinner the reader draws stops turning; the state it carries is
     still the dot's. */
  .gf-iconbtn.spin svg { animation: none; }
  /* The fold happens, it just lands at once. */
  .gf-railpane,
  .gf-railpane.fading .gf-railclip,
  .gf-railpane.fading .gf-splitter,
  .gf-railclip,
  .gf-spine { transition: none; animation: none; }
}
@media (hover: hover) {
  /* The open row keeps its own fill under the pointer; the hover fill is the
     lighter of the two, so matching both made the selection look lost. */
  .gf-row:hover:not(.active) { background: var(--dsw-alias-interactive-bg-hover); }
}
/* The title stops where the star's box begins; the age and the digest below it
   run to the row's own edge, so the star sits on the same vertical line as
   they end on. */
.gf-row-title { display: flex; align-items: center; gap: 6px; min-width: 0; padding-right: 20px; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
.gf-row.unread .gf-row-title { color: var(--dsw-alias-label-primary); }
.gf-row.unread .gf-row-title .t { font-weight: 500; }
.gf-row-title .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gf-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-brand-primary-new-colorprimary-new-color);
}
/* The row's star: always there, holding its space, and shown on the row the
   pointer or the keyboard is on. A starred row shows its mark outright, and a
   device with no hover has no other way to reach the control. */
/* On the title's line, at the row's right edge: the age's right alignment
   lands on the same line, and the star's 13px glyph centres over it. */
.gf-row-actions {
  position: absolute;
  top: 4px;
  right: 12px;
  display: inline-flex;
  visibility: hidden;
}
/* Rows have fixed heights the list computes offsets from, so the control is
   sized to the title line rather than to the 24px small control it is. */
.gf-row:hover .gf-row-actions,
.gf-row.active .gf-row-actions,
.gf-row-actions.on { visibility: visible; }
@media (hover: none) {
  .gf-row-actions { visibility: visible; }
}
.gf-row-actions .gf-iconbtn { color: var(--dsw-alias-label-tertiary); }
.gf-row-actions .gf-iconbtn:hover { color: var(--dsw-alias-label-primary); }
.gf-row-actions.on .gf-iconbtn { color: var(--dsw-alias-state-warn-primary); }
.gf-row-meta { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 11px; line-height: 15px; color: var(--dsw-alias-label-tertiary); }
.gf-row-meta .feed-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gf-row-meta .when { flex: none; margin-left: auto; font-variant-numeric: tabular-nums; }
.gf-row-digest {
  min-width: 0;
  /* The line it holds, empty or not: the digest is one line of the row's
     shape, and the list's row height counts it. */
  height: 18px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gf-placeholder {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 24px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  line-height: 20px;
}
.gf-placeholder.compact { padding: 40px 16px; justify-content: flex-start; }
.gf-placeholder-glyph { color: var(--dsw-alias-label-tertiary); margin-bottom: 4px; display: inline-flex; }
.gf-placeholder-title { font-size: 16px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.gf-placeholder-hint { margin: 0; max-width: 52ch; color: var(--dsw-alias-label-tertiary); }
.gf-placeholder-hint.error { color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }

.gf-banner {
  flex: none;
  padding: 6px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent);
  color: var(--dsw-alias-state-warn-primary);
  font-size: 12px;
  line-height: 18px;
}

/* The article is a block in the list's flow, not a pane of its own: it sits
   between the rows, so the row it belongs to stays above it and the rows after
   it stay in the scroller the reader is already using. */
.gf-article {
  position: relative;
  display: block;
  /* A piece is set into the list's text box, not laid over it: the block takes
     the rows' own 12px gutters, and its left edge carries a rule, so an open
     article reads as something nested in the list rather than as another row of
     it. Rows keep the axis they had; the piece starts its own one step in. */
  margin: 0 12px;
  /* No bottom padding: at its end the bar is clamped to this box's bottom, and
     the piece should close on it rather than leave a stub of rule under itself. */
  padding: 2px 0 0;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
/* The piece's rule, drawn rather than bordered: inset at both ends and rounded,
   so it is a bracket around the piece instead of a table cell edge that meets
   the block's own hairlines at right angles. */
.gf-article::before {
  content: '';
  position: absolute;
  left: 0;
  top: 6px;
  bottom: 6px;
  width: 2px;
  border-radius: 1px;
  background: var(--dsw-alias-border-l2);
}
/* One bar, drawn once. It spans the row's width like the block it belongs to,
   and it follows the reader: pinned to the top of the scroll while the piece is
   being read, and handed to the foot once its end is in view, where the reader
   would otherwise have to scroll back up to act on it. */
.gf-article-bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 6px;
  /* The bar and the words under it share one axis, inside the piece's rule. */
  padding: 5px 12px 5px 14px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.gf-listpane[data-article-end] .gf-article-bar {
  /* The bar's own row, up from the scrollport's bottom edge. */
  top: calc(var(--gf-view-h, 100vh) - var(--gf-art-bar, 41px));
}
/* The piece's name and where it came from, on one chrome line: the title takes
   the space it needs and the source gives way to it. */
.gf-article-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  line-height: 18px;
}
.gf-article-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  /* Chrome, not a headline: an unread row's title is 13px at weight 500 on the
     primary label, and this line wearing the same weight made the bar read as
     another row. It sits a step darker than the source beside it, no louder. */
  color: var(--dsw-alias-label-secondary);
}
.gf-article-source {
  flex: 0 0 auto;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
}
.gf-article-actions { display: flex; align-items: center; gap: 2px; flex: none; }
/* An anchor that reads as the shared small ghost button. */
.gf-article-open {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  text-decoration: none;
  white-space: nowrap;
}
@media (hover: hover) {
  .gf-article-open:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
/* The bar's own row is kept at the end of the body: when the bar moves to the
   foot it rests under the last line rather than over it. The padding is the
   bar's, so the words and their chrome share one axis inside the piece, while
   the piece itself sits one step in from the rows. */
.gf-article-content { padding: 12px 12px calc(10px + var(--gf-art-bar, 41px)) 14px; }
.gf-article-body { font: var(--dsw-font-markdown-base); overflow-wrap: anywhere; }
.gf-article-body p { margin: 0 0 1em; }
.gf-article-body a { color: var(--dsw-alias-link); }
.gf-article-body img, .gf-article-body video { max-width: 100%; height: auto; border-radius: var(--dsw-radius-md); }
/* An image in the body opens at size, so it offers the zoom cursor. */
.gf-article-body img { cursor: zoom-in; }
.gf-article-body pre {
  overflow: auto;
  padding: 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  font: var(--dsw-font-markdown-code-block);
}
.gf-article-body code { font: var(--dsw-font-markdown-code); }
.gf-article-body pre code { font: inherit; }
.gf-article-body blockquote {
  margin: 0 0 1em;
  padding-left: 12px;
  border-left: 2px solid var(--dsw-alias-label-caption);
  color: var(--dsw-alias-label-secondary);
}
.gf-article-body table { max-width: 100%; border-collapse: collapse; }
.gf-article-body td, .gf-article-body th { padding: 4px 8px; border: 0.5px solid var(--dsw-alias-border-l1); }
.gf-article-body hr { border: 0; border-top: 0.5px solid var(--dsw-alias-border-l1); margin: 1.5em 0; }
.gf-article-body figure { margin: 0 0 1em; }

/* Floating surfaces near a scroll edge: the shared floating fill plus panel
   elevation, with the stroke carried by the elevation inside the shadow. */
.gf-markfloat {
  position: absolute;
  left: 50%;
  bottom: 14px;
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 2px;
  max-width: calc(100% - 20px);
  padding: 3px;
  border: 0;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-button-floating-fill);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l3);
  box-shadow: var(--dsw-elevation-panel);
  transform: translateX(-50%);
  transition: opacity var(--ds-transition-duration-fast, 100ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
.gf-markfloat.off { opacity: .55; }
/* The bar owns the foot of the scroll while a piece's end is in view: the
   capsule steps over it instead of painting on top of it. */
.gf-listpane[data-article-end] .gf-markfloat { bottom: calc(var(--gf-art-bar, 41px) + 14px); }
/* The bar's action keeps the capsule's own padding and radius, because the
   shared Button would otherwise draw its 28px rounded rectangle inside it. */
.gf-markfloat .gf-markfloat-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 340px;
  min-height: 28px;
  height: auto;
  padding: 4px 12px;
  border: 0;
  border-radius: 999px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
}
.gf-markfloat-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gf-markfloat-count {
  flex: none;
  padding-inline-end: 6px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
@media (hover: hover) {
  .gf-markfloat .gf-markfloat-main:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
}

.gf-rail-bar { flex: none; display: flex; align-items: center; gap: 4px; padding: 6px 8px 4px; }
/* The ⋯ and its panel: the wrapper is the anchor the outside-click test knows,
   so pressing the button is a toggle rather than a press outside the panel. */
.gf-rail-more { display: inline-flex; flex: none; }
.gf-rail-bar2 { flex: none; display: flex; align-items: center; gap: 6px; padding: 0 8px 8px; border-bottom: 0.5px solid var(--dsw-alias-border-l1); }
.gf-refresh-state {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  /* Fixed box so the age text does not reflow the bar as it ticks. */
  min-width: 4.4em;
  justify-content: flex-end;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
}
.gf-refresh-state.running { color: var(--dsw-alias-state-business-primary); }
.gf-refresh-state.warn { color: var(--dsw-alias-state-warn-primary); }
.gf-feed-trigger {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}
.gf-feed-trigger .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gf-feed-trigger:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 0;
}
/* The list stays mounted while an article is open, so closing one puts the
   reader back on the rows they left: the article is drawn in the list's own
   flow, under the row it belongs to, and the scroller never changes hands. */
.gf-rail-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; position: relative; }
.gf-rail-body > .gf-listpane { flex: 1 1 auto; min-height: 0; }
.gf-article-slot { position: relative; }

/* Placement only: the menu material, radius, and elevation come from the
   shared MenuSurface. */
.gf .gf-popover {
  position: absolute;
  z-index: 40;
  top: 44px;
  left: 8px;
  right: 8px;
  max-height: 70%;
  display: flex;
  flex-direction: column;
}
.gf .gf-popover .gf-feedrail { flex: 1 1 auto; border-right: 0; background: transparent; min-height: 0; }
/* The rail's own panel is a fixed column under the ⋯ that opened it, not a
   sheet stretched across the Surface: on a wide Sidebar a sheet puts every
   label and its control at opposite edges and the settings stop reading as
   rows. */
.gf .gf-rail-menu {
  top: 40px;
  right: 8px;
  left: auto;
  width: 320px;
  max-width: calc(100% - 16px);
  max-height: min(70%, 620px);
  overflow: auto;
  padding: 4px 0 6px;
}
.gf-prefs-wrap { position: relative; display: flex; }
.gf .gf-prefs { top: 34px; right: 0; left: auto; width: 288px; max-height: none; }
.gf-prefrow {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
  padding: 4px 8px;
  border-radius: var(--dsw-radius-sm);
  font-size: 13px;
  line-height: 20px;
}
.gf-prefrow-label { flex: 1; min-width: 0; }
.gf-prefgroup { padding: 6px 8px 4px; }
.gf-prefgroup-label { padding: 2px 0 6px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 15px; font-weight: 500; }
.gf-prefhint {
  margin-top: 2px;
  padding: 8px 8px 4px;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.gf-menubtn {
  justify-content: flex-start;
  width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  border-radius: var(--dsw-radius-sm);
  font-size: 13px;
  line-height: 20px;
  gap: 8px;
}
.gf-menu-row { display: flex; align-items: center; gap: 8px; width: 100%; }
.gf-menu-count { margin-inline-start: auto; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.gf-menu-label { padding: 10px 8px 2px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 15px; font-weight: 500; }
.gf-menu-info {
  padding: 2px 8px 6px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gf-menu-sep { height: 0.5px; margin: 6px 8px; background: var(--dsw-alias-border-l1); }

.gf-tab-title { display: inline-flex; align-items: center; gap: 6px; }

/* Native pages carry the macOS hidden-titlebar clearance above their own top inset. */
[data-platform='darwin'] .gf-page .gf-toolbar { padding-top: calc(8px + var(--dsh-frame-top-clearance, 0px)); }

@media (max-width: 760px) {
  .gf-toolbar { padding: 8px 10px; }
  .gf-brand-name { font-size: 18px; }
  /* One width drives the pane, the clip and the rail's inner column; setting
     only the inner basis left a 40px band of sidebar fill inside the pane. */
  .gf-railpane { --gf-rail: 180px; }
}
`
