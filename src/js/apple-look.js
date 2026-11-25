/** Pure helpers for the Apple style's system accent colour (unit-tested). */

/** 'RRGGBBAA' / '#rrggbb' from the OS → '#rrggbb', or null when it isn't a colour. */
export function normalizeAccent(raw) {
  const m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(String(raw || '').trim());
  return m ? '#' + m[1].toLowerCase() : null;
}

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/**
 * Text colour on an accent fill. macOS puts white on its accents; keep that while white still reaches
 * 3:1, and switch to near-black for light accents (yellow, orange) where it doesn't.
 */
export function accentInk(hex) {
  const c = normalizeAccent(hex);
  if (!c) return '#ffffff';
  const white = 1.05 / (luminance(c) + 0.05);
  return white >= 3 ? '#ffffff' : '#1d1d1f';
}
