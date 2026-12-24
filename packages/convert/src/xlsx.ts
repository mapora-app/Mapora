/**
 * A map as an Excel workbook: an Outline sheet - every topic a row, grouped
 * so Excel folds and unfolds branches as the map does - and a Gantt sheet:
 * the plan in real Excel dates, with each task's days painted across a
 * column a day, weekends shaded, headings frozen. What MindManager's export
 * to Excel gives, written as plain SpreadsheetML in a zip: no library.
 *
 * Every text is a string cell, never a formula: a topic called
 * `=HYPERLINK("http://…")` - from a map someone sent - stays text in Excel.
 */
import { strToU8, zipSync } from 'fflate';
import {
  dayFromNumber,
  dayNumber,
  ganttRange,
  ganttRows,
  rollups,
  type MaporaDocument,
  type GanttRow,
  type PlainDate,
  type TopicId,
} from '@mapora/core';

export interface XlsxOptions {
  /** Today, as the person sees it - the chart's range opens round it when nothing is dated. */
  readonly today: PlainDate;
  /** Which sheet is in front when the workbook opens. */
  readonly open?: 'outline' | 'gantt';
}

/** Days a Gantt sheet draws at most: a year and a bit, so a stray date in 2090 cannot make a million columns. */
const MAX_DAYS = 400;
/** Excel's day number for 1970-01-01. */
const EXCEL_EPOCH = 25569;
/** What a cell can hold. */
const MAX_CELL = 32_000;

// ---- XML ----

function xml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** `A`, `B` … `Z`, `AA` … - a column's letters from its number, 1 first. */
export function columnName(n: number): string {
  let name = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26))
    name = String.fromCharCode(65 + ((k - 1) % 26)) + name;
  return name;
}

type Cell =
  | { readonly text: string; readonly style?: number }
  | { readonly number: number; readonly style?: number }
  | { readonly style: number };

function cellXml(column: number, row: number, cell: Cell): string {
  const ref = `${columnName(column)}${row}`;
  const s = cell.style === undefined ? '' : ` s="${cell.style}"`;
  if ('text' in cell) {
    const text = xml(
      cell.text.length > MAX_CELL ? `${cell.text.slice(0, MAX_CELL)}…` : cell.text,
    );
    return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${text}</t></is></c>`;
  }
  if ('number' in cell) return `<c r="${ref}"${s}><v>${cell.number}</v></c>`;
  return `<c r="${ref}"${s}/>`;
}

interface Row {
  readonly cells: ReadonlyMap<number, Cell>;
  readonly outlineLevel?: number;
  readonly height?: number;
}

interface Sheet {
  readonly rows: readonly Row[];
  readonly widths: readonly number[];
  /** Columns and rows frozen at the top left. */
  readonly freeze: { readonly columns: number; readonly rows: number };
  readonly filter?: { readonly columns: number };
}

function sheetXml(sheet: Sheet): string {
  const deepest = Math.max(0, ...sheet.rows.map((r) => r.outlineLevel ?? 0));
  const top = `${columnName(sheet.freeze.columns + 1)}${sheet.freeze.rows + 1}`;
  const rows = sheet.rows
    .map((row, i) => {
      const r = i + 1;
      const attrs = [
        `r="${r}"`,
        ...(row.outlineLevel !== undefined && row.outlineLevel > 0
          ? [`outlineLevel="${Math.min(7, row.outlineLevel)}"`]
          : []),
        ...(row.height !== undefined ? [`ht="${row.height}" customHeight="1"`] : []),
      ];
      const cells = [...row.cells.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([c, cell]) => cellXml(c, r, cell))
        .join('');
      return `<row ${attrs.join(' ')}>${cells}</row>`;
    })
    .join('');
  const cols = sheet.widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');
  const filter =
    sheet.filter === undefined || sheet.rows.length < 2
      ? ''
      : `<autoFilter ref="A${sheet.freeze.rows}:${columnName(sheet.filter.columns)}${sheet.rows.length}"/>`;
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    // Parents above their children, as in the map: the summary row comes first.
    '<sheetPr><outlinePr summaryBelow="0"/></sheetPr>' +
    `<sheetViews><sheetView workbookViewId="0"><pane xSplit="${sheet.freeze.columns}" ySplit="${sheet.freeze.rows}" topLeftCell="${top}" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15" outlineLevelRow="${Math.min(7, deepest)}"/>` +
    `<cols>${cols}</cols>` +
    `<sheetData>${rows}</sheetData>` +
    filter +
    '</worksheet>'
  );
}

// ---- styles: one table, numbered below ----

const FILLS = ['f3f4f6', 'e5e7eb', '93c5fd', '2563eb', '374151', 'fef3c7'] as const;
const FILL = { weekend: 2, header: 3, bar: 4, done: 5, summary: 6, today: 7 } as const;

/** The cell styles, by name: what `s=` in a cell means. */
const S = {
  plain: 0,
  header: 1,
  date: 2,
  percent: 3,
  bar: 4,
  done: 5,
  weekend: 6,
  summary: 7,
  wrap: 8,
  dayHeader: 9,
  monthHeader: 10,
  milestone: 11,
  summaryText: 12,
  summaryDate: 13,
  /** Indented names, a style a level: 14 + level, up to 9. */
  indent: 14,
} as const;

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="d"/></numFmts>' +
  '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><sz val="9"/><color rgb="FF6B7280"/><name val="Calibri"/></font></fonts>' +
  `<fills count="${2 + FILLS.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${FILLS.map(
    (c) =>
      `<fill><patternFill patternType="solid"><fgColor rgb="FF${c.toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`,
  ).join('')}</fills>` +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  `<cellXfs count="${S.indent + 10}">` +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' + // plain
  `<xf numFmtId="0" fontId="1" fillId="${FILL.header}" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` + // header
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // date
  '<xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // percent
  `<xf numFmtId="0" fontId="0" fillId="${FILL.bar}" borderId="0" xfId="0" applyFill="1"/>` + // bar
  `<xf numFmtId="0" fontId="0" fillId="${FILL.done}" borderId="0" xfId="0" applyFill="1"/>` + // done
  `<xf numFmtId="0" fontId="0" fillId="${FILL.weekend}" borderId="0" xfId="0" applyFill="1"/>` + // weekend
  `<xf numFmtId="0" fontId="0" fillId="${FILL.summary}" borderId="0" xfId="0" applyFill="1"/>` + // summary
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' + // wrap
  `<xf numFmtId="165" fontId="2" fillId="${FILL.header}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center"/></xf>` + // dayHeader
  `<xf numFmtId="0" fontId="1" fillId="${FILL.header}" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` + // monthHeader
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center"/></xf>' + // milestone
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' + // summaryText
  '<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' + // summaryDate
  Array.from(
    { length: 10 },
    (_, i) =>
      `<xf numFmtId="0" fontId="${i === 0 ? 1 : 0}" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment indent="${i}"/></xf>`,
  ).join('') +
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

// ---- the sheets ----

const excelDate = (day: number) => day + EXCEL_EPOCH;
const indentStyle = (depth: number) => S.indent + Math.min(9, depth);

/** Outline numbers - 1, 1.1, 1.2 - for each row under the central topic, which has none. */
function outlineNumbers(rows: readonly GanttRow[]): Map<TopicId, string> {
  const numbers = new Map<TopicId, string>();
  const counters: number[] = [];
  for (const row of rows) {
    if (row.depth === 0) continue;
    counters.length = row.depth;
    counters[row.depth - 1] = (counters[row.depth - 1] ?? 0) + 1;
    numbers.set(row.id, counters.slice(0, row.depth).join('.'));
  }
  return numbers;
}

function outlineSheet(
  doc: MaporaDocument,
  rows: readonly GanttRow[],
  numbers: ReadonlyMap<TopicId, string>,
): Sheet {
  const byId = new Map(doc.topics.map((t) => [t.id, t]));
  const headers = [
    '#',
    'Topic',
    'Type',
    'Priority',
    'Done',
    'Start',
    'Due',
    'Tags',
    'Note',
  ];
  const out: Row[] = [
    { cells: new Map(headers.map((h, i) => [i + 1, { text: h, style: S.header }])) },
  ];
  for (const row of rows) {
    const topic = byId.get(row.id)!;
    const cells = new Map<number, Cell>();
    const number = numbers.get(row.id);
    if (number !== undefined) cells.set(1, { text: number });
    cells.set(2, { text: row.label, style: indentStyle(row.depth) });
    if (topic.type !== 'topic') cells.set(3, { text: topic.type });
    if (topic.task?.priority !== undefined) cells.set(4, { number: topic.task.priority });
    if (topic.task?.progress !== undefined)
      cells.set(5, { number: topic.task.progress / 100, style: S.percent });
    if (topic.task?.start !== undefined)
      cells.set(6, { number: excelDate(dayNumber(topic.task.start)), style: S.date });
    if (topic.task?.due !== undefined)
      cells.set(7, { number: excelDate(dayNumber(topic.task.due)), style: S.date });
    const tags = (topic.tags ?? []).map((id) => doc.tags?.[id]?.label ?? id);
    if (tags.length > 0) cells.set(8, { text: tags.join(', ') });
    const note = (topic.note ?? [])
      .map((run) => run.t)
      .join('')
      .trim();
    if (note !== '') cells.set(9, { text: note, style: S.wrap });
    out.push({ cells, outlineLevel: row.depth });
  }
  return {
    rows: out,
    widths: [7, 44, 10, 8, 7, 11, 11, 18, 60],
    freeze: { columns: 2, rows: 1 },
    filter: { columns: headers.length },
  };
}

function ganttSheet(
  doc: MaporaDocument,
  rows: readonly GanttRow[],
  numbers: ReadonlyMap<TopicId, string>,
  today: number,
): Sheet {
  const range = ganttRange(rows, today);
  const end = Math.min(range.end, range.start + MAX_DAYS - 1);
  const FIRST_DAY = 8; // the column the first day is in
  const dayColumn = (day: number) => FIRST_DAY + (day - range.start);
  const weekend = (day: number) => {
    const weekday = (((day + 3) % 7) + 7) % 7; // Monday 0; 1970-01-01 was a Thursday
    return weekday >= 5;
  };

  const months = new Map<number, Cell>();
  const days = new Map<number, Cell>();
  const headers = ['#', 'Task', 'Start', 'Due', 'Days', 'Done', 'Waits for'];
  headers.forEach((h, i) => {
    months.set(i + 1, {
      text:
        i === 1
          ? doc.topics
              .find((t) => t.id === doc.root)
              ?.text.map((r) => r.t)
              .join('') || 'Plan'
          : '',
      style: S.monthHeader,
    });
    days.set(i + 1, { text: h, style: S.header });
  });
  for (let day = range.start; day <= end; day++) {
    const date = dayFromNumber(day);
    if (day === range.start || date.endsWith('-01')) {
      const [y, m] = date.split('-');
      months.set(dayColumn(day), {
        text: `${MONTHS[Number(m) - 1]} ${y}`,
        style: S.monthHeader,
      });
    } else {
      months.set(dayColumn(day), { style: S.monthHeader });
    }
    days.set(dayColumn(day), { number: excelDate(day), style: S.dayHeader });
  }
  const out: Row[] = [{ cells: months }, { cells: days }];

  for (const row of rows) {
    const cells = new Map<number, Cell>();
    const number = numbers.get(row.id);
    if (number !== undefined) cells.set(1, { text: number });
    const summary = row.span === undefined && row.summary !== undefined;
    cells.set(2, {
      text: row.label,
      style: summary || row.depth === 0 ? S.summaryText : indentStyle(row.depth),
    });
    const span = row.span ?? row.summary;
    if (span !== undefined) {
      const dateStyle = summary ? S.summaryDate : S.date;
      cells.set(3, { number: excelDate(span.start), style: dateStyle });
      cells.set(4, { number: excelDate(span.end), style: dateStyle });
      cells.set(5, { number: span.end - span.start + 1 });
    }
    if (row.progress !== undefined)
      cells.set(6, { number: row.progress / 100, style: S.percent });
    const waits = row.blockedBy
      .map((id) => numbers.get(id))
      .filter((n): n is string => n !== undefined);
    if (waits.length > 0) cells.set(7, { text: waits.join(', ') });

    // The bar: days done darker, the rest lighter; a summary dark; a milestone a diamond.
    for (let day = range.start; day <= end; day++) {
      const column = dayColumn(day);
      if (span !== undefined && day >= span.start && day <= span.end) {
        if (row.milestone) {
          cells.set(column, { text: '◆', style: S.milestone });
          continue;
        }
        if (summary) {
          cells.set(column, { style: S.summary });
          continue;
        }
        const doneDays = Math.round(
          ((span.end - span.start + 1) * (row.progress ?? 0)) / 100,
        );
        cells.set(column, { style: day - span.start < doneDays ? S.done : S.bar });
        continue;
      }
      if (weekend(day)) cells.set(column, { style: S.weekend });
    }
    out.push({ cells, outlineLevel: row.depth });
  }
  return {
    rows: out,
    widths: [
      7,
      40,
      11,
      11,
      6,
      7,
      10,
      ...Array.from({ length: end - range.start + 1 }, () => 3.2),
    ],
    freeze: { columns: FIRST_DAY - 1, rows: 2 },
  };
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** The map as an .xlsx workbook: an Outline sheet and a Gantt sheet. */
export function toXlsx(doc: MaporaDocument, options: XlsxOptions): Uint8Array {
  // The whole plan: a fold is a way of looking at the map, not what is in it.
  const rows = ganttRows(doc, { unfolded: true, rollups: rollups(doc).rollups });
  const numbers = outlineNumbers(rows);
  const today = dayNumber(options.today);
  const sheets = [
    outlineSheet(doc, rows, numbers),
    ganttSheet(doc, rows, numbers, today),
  ];
  const active = options.open === 'gantt' ? 1 : 0;
  const ns = 'http://schemas.openxmlformats.org';
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        `<Types xmlns="${ns}/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheets
          .map(
            (_, i) =>
              `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
          )
          .join('') +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        `<Relationships xmlns="${ns}/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
        '</Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        `<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships">` +
        `<bookViews><workbookView activeTab="${active}"/></bookViews>` +
        '<sheets><sheet name="Outline" sheetId="1" r:id="rId1"/><sheet name="Gantt" sheetId="2" r:id="rId2"/></sheets>' +
        '</workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        `<Relationships xmlns="${ns}/package/2006/relationships">` +
        sheets
          .map(
            (_, i) =>
              `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
          )
          .join('') +
        `<Relationship Id="rId${sheets.length + 1}" Type="${ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        '</Relationships>',
    ),
    'xl/styles.xml': strToU8(STYLES_XML),
  };
  sheets.forEach((sheet, i) => {
    let text = sheetXml(sheet);
    // The sheet in front is the one selected.
    if (i === active)
      text = text.replace(
        '<sheetView workbookViewId="0">',
        '<sheetView tabSelected="1" workbookViewId="0">',
      );
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(text);
  });
  return zipSync(files, { level: 6 });
}
