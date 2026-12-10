/** Base geometry and the page bar. */

export const SHELL = `
.gf {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 13px;
  line-height: 20px;
}
.gf *, .gf *::before, .gf *::after { box-sizing: border-box; }
.gf b { font-weight: 500; }
.gf-muted { color: var(--dsw-alias-label-tertiary); }
.gf-warn { color: var(--dsw-alias-state-warn-primary); }
.gf-danger { color: var(--dsw-alias-state-error-primary); }

.gf-toolbar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  min-height: 44px;
  padding: 8px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  /* The bar is also the container that decides when its actions may drop
     their labels; below that width they become icon buttons with tooltips. */
  container: gf-pagebar / inline-size;
}
.gf-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
.gf-brand-name { font-size: 20px; line-height: 28px; font-weight: 500; }
.gf-search { flex: 0 1 220px; min-width: 120px; }
/* The status carries the auto margin, so it and the actions hold the right edge
   as one group, on one row or two. The spacer this replaces was a flex item
   whose own gap overflowed the default 920px bar by 10px and dropped the
   actions onto a second line. */
.gf-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
/* Page-toolbar actions keep the Harness page bar's control height and type
   size rather than the menu-sized 28px capsule. */
.gf-actbtn { height: 32px; padding: 0 12px; border-radius: var(--dsw-radius-md); font-size: 13px; line-height: 20px; }
/* The two things the bar acts on: the feeds' contents, and the git-backed
   archive that carries items and read state between machines. */
.gf-actionsep { width: 0.5px; align-self: stretch; margin: 6px 0; background: var(--dsw-alias-border-l1); }
@container gf-pagebar (max-width: 1140px) {
  .gf-actbtn { width: 32px; min-width: 32px; padding: 0; }
  .gf-actbtn-label { display: none; }
  /* The actions gave up their labels; the field gives up 70px so the bar
     stays one row instead of dropping the group under the filters. */
  .gf-search { flex-basis: 148px; }
}
.gf-search.compact { flex: 1 1 auto; width: auto; min-width: 90px; }
.gf-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.gf-pills.compact { flex-wrap: nowrap; gap: 4px; }
/* The tablist takes its own width; the bar wraps before it would squeeze it. */
.gf-filtertabs { flex: none; }

.gf-status {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin-left: auto;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
}
.gf-status b { color: var(--dsw-alias-label-primary); font-weight: 500; }
/* The dot is the app's state mark; the job's words sit beside it. */
.gf-statusjob { display: inline-flex; align-items: center; gap: 5px; }

/* Hover, focus ring and disabled fade are the app's own button; the reader keeps
   only the square box and the colour meanings its states carry. Scoped under
   the reader root so the glyph keeps its quieter tint, whatever order the atom's
   stylesheet is installed in. */
.gf .gf-iconbtn[data-size='20'] { width: 20px; height: 20px; padding: 0; }
.gf .gf-iconbtn[data-size='24'] { width: 24px; height: 24px; padding: 0; }
.gf .gf-iconbtn[data-size='28'] { width: 28px; height: 28px; padding: 0; }
.gf .gf-iconbtn { flex: none; color: var(--dsw-alias-label-secondary); }
.gf .gf-iconbtn.on { color: var(--dsw-alias-state-warn-primary); }
.gf .gf-iconbtn.danger { color: var(--dsw-alias-state-error-primary); }
.gf .gf-iconbtn.gf-ok { color: var(--dsw-alias-state-success-primary); }
@media (hover: hover) {
  .gf .gf-iconbtn:hover:not(:disabled) { color: var(--dsw-alias-label-primary); }
  .gf .gf-iconbtn.danger:hover:not(:disabled) { color: var(--dsw-alias-state-error-primary); }
}
.gf-iconbtn.spin svg { animation: gf-spin 1.1s linear infinite; }
@keyframes gf-spin { to { transform: rotate(360deg); } }
`
