/**
 * Theme effects: the levels of the 特效与光效 setting. The effects themselves are CSS in
 * styles/effects.css, switched by html[data-effects].
 */
export const EFFECT_LEVELS = ['full', 'subtle', 'off'];

export function effectLevel(value) {
  return EFFECT_LEVELS.includes(value) ? value : 'full';
}
