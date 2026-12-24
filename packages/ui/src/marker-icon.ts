/**
 * A marker as a small picture for a button or a list - drawn by the
 * renderer's own code, so it shows exactly what the map draws.
 */
import { drawMarker, type MarkerShape, type Theme } from '@mapora/render';

export function markerIcon(
  shape: MarkerShape,
  theme: Theme,
  size = 16,
): HTMLCanvasElement {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const canvas = document.createElement('canvas');
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;
  const context = canvas.getContext('2d');
  if (context !== null) {
    context.scale(dpr, dpr);
    drawMarker(context, shape, 1, 1, size - 2, theme);
  }
  return canvas;
}
