/**
 * The toolbar's icons: strokes on a 20-unit square, drawn in the text colour
 * so they follow the theme. Shipped as paths rather than fetched as a font or
 * a sprite: the installed app works offline and loads nothing it did not ship.
 */
const PATHS = {
  undo: ['M7.5 5.5 4 9l3.5 3.5', 'M4 9h8.5a4.5 4.5 0 0 1 0 9H9'],
  redo: ['M12.5 5.5 16 9l-3.5 3.5', 'M16 9H7.5a4.5 4.5 0 0 0 0 9H11'],
  topic: ['M3 3.5h10v4.5H3z', 'M3 12h10v4.5H3z', 'M16.5 11.5v5.5M13.75 14.25h5.5'],
  subtopic: ['M2.5 3h9v4.5h-9z', 'M6 7.5v6h3.5', 'M9.5 11.25h8v4.75h-8z'],
  link: [
    'M4.5 15.5c.8-6.5 6-10.5 11-10',
    'M12.5 3.5 15.5 5.5 13.5 8.5',
    'M4.5 15.5m-1.75 0a1.75 1.75 0 1 0 3.5 0a1.75 1.75 0 1 0 -3.5 0',
  ],
  delete: ['M4 6h12', 'M8 6V4h4v2', 'M5.5 6l1 10.5h7l1-10.5', 'M8.5 9v5M11.5 9v5'],
  fold: ['M3 3.5h14v13H3z', 'M7 10h6'],
  notes: ['M5 2.5h7l3 3v12H5z', 'M12 2.5v3h3', 'M8 9.5h4.5M8 12.5h4.5M8 15.5h2.5'],
  details: ['M2.5 4h15v12h-15z', 'M12 4v12', 'M14 7h1.5M14 9.5h1.5'],
  suggestions: ['M3 3.5h14v9.5H9.5L6 16.5V13H3z', 'M7 8.5l2 2 4-4'],
  today: [
    'M3.5 4.5h13v12h-13z',
    'M3.5 8h13',
    'M7 2.5v3.5M13 2.5v3.5',
    'M7.5 12.5l2 2 3.5-3.5',
  ],
  filter: ['M3 4h14l-5.5 6.5v5l-3 1.5v-6.5z'],
  find: ['M8.5 8.5m-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0', 'M12.25 12.25 17 17'],
  zoomOut: [
    'M8.5 8.5m-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0',
    'M12.25 12.25 17 17',
    'M6 8.5h5',
  ],
  zoomIn: [
    'M8.5 8.5m-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0',
    'M12.25 12.25 17 17',
    'M6 8.5h5M8.5 6v5',
  ],
  fit: ['M3 7V3h4', 'M13 3h4v4', 'M17 13v4h-4', 'M7 17H3v-4'],
  gantt: ['M3 3v14h14', 'M5.5 6h6', 'M8.5 10h6.5', 'M7 14h4'],
  print: ['M5.5 7.5V3h9v4.5', 'M5.5 14.5H3v-7h14v7h-2.5', 'M5.5 11.5h9V17h-9z'],
  help: [
    'M10 10m-7.5 0a7.5 7.5 0 1 0 15 0a7.5 7.5 0 1 0 -15 0',
    'M7.75 7.75a2.25 2.25 0 1 1 3.4 1.95c-.7.4-1.15.9-1.15 1.7v.35',
    'M10 14.1v.15',
  ],
} as const;

export type IconName = keyof typeof PATHS;

const SVG = 'http://www.w3.org/2000/svg';

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of PATHS[name]) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
