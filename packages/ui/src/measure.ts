/**
 * Text measured with the fonts the map is actually drawn in. See ADR-0018.
 *
 * Lives in `ui` rather than `render` because it needs a DOM canvas, and
 * `render` deliberately has none: its drawing surface arrives as a parameter.
 */
import { TextMeasurer, estimatedWidth, type WidthOf } from '@mapora/render';

/**
 * Width from a canvas of its own, never the one being drawn on, so measuring
 * cannot disturb drawing state mid-frame. `font` is reassigned only when the
 * size changes: setting it makes the browser parse the string again.
 */
function canvasWidthOf(fontFamily: string): WidthOf {
  const context = document.createElement('canvas').getContext('2d');
  // No 2D context at all - a locked-down webview, a test DOM. The estimate
  // still lays the map out; it just will not fit every font.
  if (context === null) return estimatedWidth;
  let current = '';
  return (text, fontSize, bold) => {
    const font = `${bold === true ? '600 ' : ''}${fontSize}px ${fontFamily}`;
    if (font !== current) {
      context.font = font;
      current = font;
    }
    return context.measureText(text).width;
  };
}

/** A measurer for `fontFamily` - which must be the family the map draws in. */
export function canvasTextMeasurer(fontFamily: string): TextMeasurer {
  return new TextMeasurer(canvasWidthOf(fontFamily));
}
