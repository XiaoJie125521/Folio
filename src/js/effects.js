/**
 * Theme effects that need a little script; the rest is CSS in styles/effects.css.
 *
 * The Apple palette's pointer light: while the pointer is over a control, its position
 * inside that control is written to --mx / --my, and the CSS draws a soft highlight
 * there. Work happens at most once per frame and only for html[data-effects="full"].
 */
const LIT = '.btn, .icon-btn, .btn-icon, .act-btn, .tab, .tree-row, .outline-row, .settings-nav-item, .cmdk, '
  + '.project-pill, .empty-recent-item, .seg button, .ptab, .sb-item, .menu-item, .palette-item';

export const EFFECT_LEVELS = ['full', 'subtle', 'off'];

export function effectLevel(value) {
  return EFFECT_LEVELS.includes(value) ? value : 'full';
}

export function initPointerLight(root = document.documentElement) {
  let pending = null, frame = 0;
  const paint = () => {
    frame = 0;
    const e = pending;
    pending = null;
    if (!e || root.dataset.effects !== 'full' || root.dataset.style !== 'apple') return;
    const el = e.target instanceof Element ? e.target.closest(LIT) : null;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${Math.round(e.clientX - r.left)}px`);
    el.style.setProperty('--my', `${Math.round(e.clientY - r.top)}px`);
  };
  document.addEventListener('pointermove', (e) => {
    pending = e;
    if (!frame) frame = requestAnimationFrame(paint);
  }, { passive: true });
}
