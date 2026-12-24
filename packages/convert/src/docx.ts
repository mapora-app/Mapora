/**
 * A map as a Word document: the central topic the title, its topics
 * headings by depth - Heading 1 to 6, so Word's navigation pane is the map's
 * outline - and deeper ones a bulleted list; notes as paragraphs under their
 * topics, a task's dates and progress in a line of their own, pictures where
 * their topics are. What MindManager's export to Word gives, written as
 * plain WordprocessingML in a zip: no library.
 *
 * Lossy by nature: a document has no relations, markers, boundaries or
 * styles. Every text is escaped; nothing a map says becomes a field or a
 * hyperlink Word would follow on its own.
 */
import { strToU8, zipSync } from 'fflate';
import {
  ganttRows,
  rollups,
  type MaporaDocument,
  type GanttRow,
  type Topic,
  type TopicId,
} from '@mapora/core';

/** A topic's picture, read by the caller: bytes and type, at the size the map shows it. */
export interface DocxPicture {
  readonly bytes: Uint8Array;
  readonly type: string;
}

const NS = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
  types: 'http://schemas.openxmlformats.org/package/2006/content-types',
};

/** Pictures Word shows. A WebP is left out - Word cannot - and said so in its place. */
const WORD_PICTURES: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
};

/** English Metric Units in a CSS pixel. */
const EMU_PER_PX = 9525;
/** Widest a picture is placed: the text width of an A4 page. */
const MAX_WIDTH_PX = 600;

function xml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface Run {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly code?: boolean;
}

function runXml(run: Run): string {
  const props = [
    run.bold ? '<w:b/>' : '',
    run.italic ? '<w:i/>' : '',
    run.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : '',
  ].join('');
  return `<w:r>${props === '' ? '' : `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${xml(run.text)}</w:t></w:r>`;
}

function paragraph(runs: readonly Run[] | string, style?: string, list?: number): string {
  const props = [
    style === undefined ? '' : `<w:pStyle w:val="${style}"/>`,
    list === undefined
      ? ''
      : `<w:numPr><w:ilvl w:val="${Math.min(8, list)}"/><w:numId w:val="1"/></w:numPr>`,
  ].join('');
  const body =
    typeof runs === 'string' ? runXml({ text: runs }) : runs.map(runXml).join('');
  return `<w:p>${props === '' ? '' : `<w:pPr>${props}</w:pPr>`}${body}</w:p>`;
}

/**
 * A line of a note's Markdown as runs: **bold**, *italic* and `code` kept,
 * a link's words with its address after them, the rest as written.
 */
export function inlineRuns(line: string): Run[] {
  const runs: Run[] = [];
  const pattern = /\*\*(.+?)\*\*|\*(.+?)\*|_(.+?)_|`(.+?)`|!?\[([^\]]*)\]\(([^)]*)\)/g;
  let at = 0;
  for (const m of line.matchAll(pattern)) {
    if (m.index > at) runs.push({ text: line.slice(at, m.index) });
    if (m[1] !== undefined) runs.push({ text: m[1], bold: true });
    else if (m[2] !== undefined || m[3] !== undefined)
      runs.push({ text: (m[2] ?? m[3])!, italic: true });
    else if (m[4] !== undefined) runs.push({ code: true, text: m[4] });
    else {
      const words = m[5] ?? '';
      const href = m[6] ?? '';
      // A file of the map's has no address outside it: its name will do.
      runs.push({
        text: href.startsWith('asset:')
          ? words
          : words === ''
            ? href
            : `${words} (${href})`,
      });
    }
    at = m.index + m[0].length;
  }
  if (at < line.length) runs.push({ text: line.slice(at) });
  return runs;
}

/** A note's Markdown as paragraphs: list lines a list, headings bold, the rest as they read. */
function noteParagraphs(note: string, depth: number): string[] {
  const out: string[] = [];
  for (const raw of note.split(/\r\n|\r|\n/)) {
    const line = raw.trimEnd();
    if (line.trim() === '') continue;
    const bullet = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (bullet !== null) {
      out.push(
        paragraph(
          inlineRuns(bullet[2]!),
          'NoteList',
          Math.floor(bullet[1]!.length / 2) + Math.max(0, depth - 1),
        ),
      );
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading !== null) {
      out.push(
        paragraph(
          inlineRuns(heading[1]!).map((r) => ({ ...r, bold: true })),
          'Note',
        ),
      );
      continue;
    }
    out.push(paragraph(inlineRuns(line.replace(/^>\s?/, '')), 'Note'));
  }
  return out;
}

const plain = (topic: Topic) => topic.text.map((r) => r.t).join('') || 'Untitled';

/** "Start 3 Nov 2026 · Due 6 Nov 2026 · 50% done · Waits for Tiles" - or nothing for a topic that is no task. */
function taskLine(topic: Topic, names: ReadonlyMap<TopicId, string>): string | undefined {
  const task = topic.task;
  if (task === undefined) return undefined;
  const date = (d: string) => {
    const [y, m, day] = d.split('-').map(Number);
    return `${day} ${MONTHS[m! - 1]} ${y}`;
  };
  const parts = [
    task.start === undefined ? '' : `Start ${date(task.start)}`,
    task.due === undefined ? '' : `Due ${date(task.due)}`,
    task.progress === undefined ? '' : `${task.progress}% done`,
    task.priority === undefined ? '' : `Priority ${task.priority}`,
    (task.blockedBy ?? []).length === 0
      ? ''
      : `Waits for ${(task.blockedBy ?? []).map((id) => names.get(id) ?? '?').join(', ')}`,
  ].filter((p) => p !== '');
  return parts.length === 0 ? undefined : parts.join(' · ');
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${NS.w}">` +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style>' +
  [36, 30, 26, 24, 22, 22]
    .map(
      (size, i) =>
        `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${i < 2 ? 240 : 160}" w:after="80"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/>${i >= 4 ? '<w:i/>' : ''}<w:sz w:val="${size}"/></w:rPr></w:style>`,
    )
    .join('') +
  '<w:style w:type="paragraph" w:styleId="Note"><w:name w:val="Note"/><w:basedOn w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="NoteList"><w:name w:val="Note List"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="TopicList"><w:name w:val="Topic List"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="TaskInfo"><w:name w:val="Task Info"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:color w:val="555555"/><w:sz w:val="20"/></w:rPr></w:style>' +
  '</w:styles>';

const NUMBERING_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${NS.w}">` +
  '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>' +
  Array.from(
    { length: 9 },
    (_, i) =>
      `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${['•', '◦', '▪'][i % 3]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`,
  ).join('') +
  '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

/** The map as a .docx document. `pictures` are the topics' pictures, read by the caller, by file name. */
export function toDocx(
  doc: MaporaDocument,
  pictures: ReadonlyMap<string, DocxPicture> = new Map(),
): Uint8Array {
  const rows: GanttRow[] = ganttRows(doc, {
    unfolded: true,
    rollups: rollups(doc).rollups,
  });
  const byId = new Map(doc.topics.map((t) => [t.id, t]));
  const names = new Map(doc.topics.map((t) => [t.id, plain(t)]));
  const body: string[] = [];
  const media: { name: string; bytes: Uint8Array; rel: string }[] = [];
  const relFor = new Map<string, string>();
  let drawings = 0;

  const picture = (topic: Topic) => {
    const image = topic.image;
    if (image === undefined) return;
    const found = pictures.get(image.sha256);
    const extension = found === undefined ? undefined : WORD_PICTURES[found.type];
    if (found === undefined || extension === undefined) {
      body.push(
        paragraph(
          [
            {
              text:
                found === undefined
                  ? '[picture missing]'
                  : '[a WebP picture, which Word cannot show]',
              italic: true,
            },
          ],
          'Note',
        ),
      );
      return;
    }
    let rel = relFor.get(image.sha256);
    if (rel === undefined) {
      rel = `rIdImage${media.length + 1}`;
      relFor.set(image.sha256, rel);
      media.push({
        name: `image${media.length + 1}.${extension}`,
        bytes: found.bytes,
        rel,
      });
    }
    const scale = Math.min(1, MAX_WIDTH_PX / image.width);
    const cx = Math.round(image.width * scale * EMU_PER_PX);
    const cy = Math.round(image.height * scale * EMU_PER_PX);
    drawings++;
    body.push(
      `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${drawings}" name="Picture ${drawings}"/>` +
        `<a:graphic xmlns:a="${NS.a}"><a:graphicData uri="${NS.pic}"><pic:pic xmlns:pic="${NS.pic}"><pic:nvPicPr><pic:cNvPr id="${drawings}" name="Picture ${drawings}"/><pic:cNvPicPr/></pic:nvPicPr>` +
        `<pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
        `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
    );
  };

  for (const row of rows) {
    const topic = byId.get(row.id)!;
    const name = plain(topic);
    const link = topic.link?.href;
    const runs: Run[] = [{ text: name }];
    if (link !== undefined && /^(https?:|mailto:)/i.test(link))
      runs.push({ text: ` (${link})` });
    if (row.depth === 0) body.push(paragraph(runs, 'Title'));
    else if (row.depth <= 6) body.push(paragraph(runs, `Heading${row.depth}`));
    else body.push(paragraph(runs, 'TopicList', row.depth - 7));
    picture(topic);
    const task = taskLine(topic, names);
    if (task !== undefined) body.push(paragraph(task, 'TaskInfo'));
    const note = (topic.note ?? [])
      .map((r) => r.t)
      .join('')
      .trim();
    if (note !== '')
      body.push(...noteParagraphs(note, row.depth > 6 ? row.depth - 6 : 0));
  }

  const document =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:wp="${NS.wp}" xmlns:a="${NS.a}" xmlns:pic="${NS.pic}"><w:body>` +
    body.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>';

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS.types}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}">` +
        `<Relationship Id="rId1" Type="${NS.r}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}">` +
        `<Relationship Id="rIdStyles" Type="${NS.r}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rIdNumbering" Type="${NS.r}/numbering" Target="numbering.xml"/>` +
        media
          .map(
            (m) =>
              `<Relationship Id="${m.rel}" Type="${NS.r}/image" Target="media/${m.name}"/>`,
          )
          .join('') +
        '</Relationships>',
    ),
    'word/document.xml': strToU8(document),
    'word/styles.xml': strToU8(STYLES_XML),
    'word/numbering.xml': strToU8(NUMBERING_XML),
  };
  for (const m of media) files[`word/media/${m.name}`] = m.bytes;
  return zipSync(files, { level: 6 });
}
