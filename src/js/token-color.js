/**
 * Read a CSS colour token from :root as plain #rrggbb (what Monaco's theme colours accept).
 * Only use it on solid tokens; alpha is dropped.
 */
export function tokenColorReader() {
  const tokens = getComputedStyle(document.documentElement);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  return (name) => {
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = '#000000';
    paint.fillStyle = tokens.getPropertyValue(name).trim();
    paint.fillRect(0, 0, 1, 1);
    return '#' + [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');
  };
}
