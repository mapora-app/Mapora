/**
 * Printing - and so saving as PDF, which is the print dialog's "Save as PDF"
 * destination in Edge and in the desktop shell's WebView2.
 *
 * What prints is a drawing made for paper (`mapToSvg`), not the screen: the
 * whole map rather than the part in view, on white, nothing selected, and in
 * vectors, so the PDF zooms without blurring and its text can be found and
 * copied. It is fitted to one page, never enlarged past actual size, turned
 * to landscape when it is wider than tall.
 *
 * No PDF writer of our own: one would have to embed fonts and shape Arabic
 * and Serbian itself, which the browser already does correctly.
 */
import type { PrintedMap } from '@mapora/render';

const SHEET_CLASS = 'print-sheet';

/** The SVG as an element of this page - or why it could not be. */
function parsed(svg: string): SVGSVGElement {
  const parsedDocument = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = parsedDocument.documentElement;
  if (root.nodeName !== 'svg' || parsedDocument.querySelector('parsererror') !== null) {
    throw new Error('the drawing to print is not well-formed SVG');
  }
  return document.importNode(root, true) as unknown as SVGSVGElement;
}

/**
 * Print `printed` on its own, titled `title` - which is also the name the
 * dialog suggests for a PDF. Returns once the dialog is open or closed,
 * whichever the browser does; the page is put back after printing.
 */
export function printDrawing(printed: PrintedMap, title: string): void {
  for (const old of document.querySelectorAll(`.${SHEET_CLASS}`)) old.remove();

  const svg = parsed(printed.svg);
  // The viewBox keeps the drawing's shape; these only cap its size - to the
  // page, and to actual size, so a small map is not blown up to fill it.
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.style.width = `${printed.width}px`;
  svg.style.height = `${printed.height}px`;

  const sheet = document.createElement('div');
  sheet.className = SHEET_CLASS;
  sheet.append(svg);
  const page = document.createElement('style');
  page.className = SHEET_CLASS;
  page.textContent = `@page { size: ${printed.width > printed.height ? 'landscape' : 'portrait'}; margin: 10mm; }`;

  const titleBefore = document.title;
  const putBack = (): void => {
    sheet.remove();
    page.remove();
    document.title = titleBefore;
  };
  // Only after printing: where print() does not wait for the dialog, putting
  // the page back when it returns would print the screen instead.
  window.addEventListener('afterprint', putBack, { once: true });
  document.head.append(page);
  document.body.append(sheet);
  document.title = title;
  window.print();
}
