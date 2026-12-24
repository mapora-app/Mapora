/**
 * The camera. World coordinates come from layout; screen coordinates are
 * device pixels.
 *
 * Pure arithmetic, deliberately: panning, zooming and hit testing all depend on
 * getting this right, and a transform bug shows up as "clicking selects the
 * wrong topic", which is miserable to debug through a canvas. Here it is
 * testable without one.
 */
import type { Bounds } from '@mapora/layout';

export interface Viewport {
  /** World coordinate shown at the centre of the canvas. */
  readonly centreX: number;
  readonly centreY: number;
  /** Device pixels per world unit. */
  readonly scale: number;
  /** Canvas size in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** Device pixel ratio, so text is crisp on a high-DPI screen. */
  readonly dpr: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export const MIN_SCALE = 0.02;
export const MAX_SCALE = 8;

/**
 * The closest Fit goes: life size. Framing a map of three topics in the whole
 * window drew them 3-8 times over - a new map opened as one giant box. Fit is
 * for seeing the whole map; closer than life size is the wheel's to do.
 */
export const FIT_MAX_SCALE = 1;

export function createViewport(width: number, height: number, dpr = 1): Viewport {
  return { centreX: 0, centreY: 0, scale: 1, width, height, dpr };
}

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

export function worldToScreen(viewport: Viewport, point: Point): Point {
  return {
    x: (point.x - viewport.centreX) * viewport.scale + viewport.width / 2,
    y: (point.y - viewport.centreY) * viewport.scale + viewport.height / 2,
  };
}

export function screenToWorld(viewport: Viewport, point: Point): Point {
  return {
    x: (point.x - viewport.width / 2) / viewport.scale + viewport.centreX,
    y: (point.y - viewport.height / 2) / viewport.scale + viewport.centreY,
  };
}

/** The world rectangle currently on screen, with an optional margin. */
export function visibleWorld(viewport: Viewport, marginPx = 0): Rect {
  const halfWidth = (viewport.width / 2 + marginPx) / viewport.scale;
  const halfHeight = (viewport.height / 2 + marginPx) / viewport.scale;
  return {
    minX: viewport.centreX - halfWidth,
    minY: viewport.centreY - halfHeight,
    maxX: viewport.centreX + halfWidth,
    maxY: viewport.centreY + halfHeight,
  };
}

export function pan(viewport: Viewport, dxPx: number, dyPx: number): Viewport {
  return {
    ...viewport,
    centreX: viewport.centreX - dxPx / viewport.scale,
    centreY: viewport.centreY - dyPx / viewport.scale,
  };
}

/**
 * Zoom about a fixed screen point, so the world point under the cursor stays
 * under the cursor. Anything else feels broken, however correct the maths.
 */
export function zoomAt(viewport: Viewport, anchor: Point, factor: number): Viewport {
  const scale = clampScale(viewport.scale * factor);
  if (scale === viewport.scale) return viewport;

  const before = screenToWorld(viewport, anchor);
  const zoomed: Viewport = { ...viewport, scale };
  const after = screenToWorld(zoomed, anchor);
  return {
    ...zoomed,
    centreX: zoomed.centreX + (before.x - after.x),
    centreY: zoomed.centreY + (before.y - after.y),
  };
}

/** Frame the given bounds, leaving a margin in CSS pixels. */
export function fitTo(viewport: Viewport, bounds: Bounds, marginPx = 40): Viewport {
  const worldWidth = Math.max(1e-6, bounds.maxX - bounds.minX);
  const worldHeight = Math.max(1e-6, bounds.maxY - bounds.minY);
  const usableWidth = Math.max(1, viewport.width - marginPx * 2);
  const usableHeight = Math.max(1, viewport.height - marginPx * 2);

  return {
    ...viewport,
    centreX: (bounds.minX + bounds.maxX) / 2,
    centreY: (bounds.minY + bounds.maxY) / 2,
    scale: clampScale(
      Math.min(usableWidth / worldWidth, usableHeight / worldHeight, FIT_MAX_SCALE),
    ),
  };
}

export function resize(
  viewport: Viewport,
  width: number,
  height: number,
  dpr: number,
): Viewport {
  return { ...viewport, width, height, dpr };
}
