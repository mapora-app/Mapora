/**
 * The deterministic serialiser. See docs/03-file-format.md.
 *
 * Determinism is not a nicety here: it is what makes git diffs readable, and it
 * is what lets CI assert `project(crdt_state) === document.json` byte-for-byte.
 * So this module is explicit rather than clever - every type has its own
 * emitter, and an unrecognised key throws instead of being given an arbitrary
 * position.
 *
 * Layout: the document is multi-line; `topics` and `relations` put ONE ELEMENT
 * PER LINE, so a changed topic is a changed line. Everything else is emitted
 * compactly on a single line, which is deterministic and keeps this module
 * small; it can be expanded later without changing what the bytes mean.
 */
import {
  ATTACHMENT_KEY_ORDER,
  BINDING_REF_KEY_ORDER,
  FIELD_KEY_ORDER,
  FIELD_VALUE_KEY_ORDER,
  IMAGE_KEY_ORDER,
  LEGEND_KEY_ORDER,
  LINK_KEY_ORDER,
  SOURCE_KEY_ORDER,
  MARKER_ENTRY_KEY_ORDER,
  PROPOSAL_KEY_ORDER,
  PROPOSAL_PART_KEY_ORDER,
  WRITTEN_BEFORE_KEY_ORDER,
  WRITTEN_PART_KEY_ORDER,
  PROPOSED_CHANGE_KEY_ORDER,
  PROPOSED_TASK_KEY_ORDER,
  PROPOSED_TOPIC_KEY_ORDER,
  PROVENANCE_KEY_ORDER,
  FILTER_KEY_ORDER,
  VIEW_KEY_ORDER,
  RELATION_KEY_ORDER,
  TAG_KEY_ORDER,
  TASK_KEY_ORDER,
  TEXT_RUN_KEY_ORDER,
  TOPIC_KEY_ORDER,
  type MaporaDocument,
  type Relation,
  type Topic,
} from '@mapora/schema';

/** Largest magnitude we will emit without exponent notation. */
const MAX_PLAIN_NUMBER = 1e21;

function emitString(value: string): string {
  // NFC so that the same text always produces the same bytes, whatever the
  // input method or platform produced.
  return JSON.stringify(value.normalize('NFC'));
}

function emitNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new TypeError(`cannot serialise non-finite number: ${String(value)}`);
  }
  if (Object.is(value, -0)) return '0';
  if (Math.abs(value) >= MAX_PLAIN_NUMBER) {
    throw new RangeError(`number too large for canonical form: ${String(value)}`);
  }
  return String(value);
}

/** Free-form values (`ext`, `style`, reserved `rules`): keys sorted by code unit. */
function emitFreeform(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return emitString(value);
    case 'number':
      return emitNumber(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'object':
      break;
    default:
      throw new TypeError(`cannot serialise ${typeof value}`);
  }
  if (Array.isArray(value)) {
    return `[${value.map(emitFreeform).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => [k.normalize('NFC'), v] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return `{${entries.map(([k, v]) => `${emitString(k)}:${emitFreeform(v)}`).join(',')}}`;
}

/**
 * Emit an object using a declared key order.
 *
 * `freeform` names the keys whose values are open-ended. An own key that is in
 * neither list throws: a field added to the type without being added to the
 * order would otherwise land wherever JavaScript felt like putting it, and the
 * determinism guarantee would quietly stop holding.
 */
function emitOrdered(
  what: string,
  value: Readonly<Record<string, unknown>>,
  order: readonly string[],
  freeform: ReadonlySet<string> = new Set(),
  nested: Readonly<Record<string, (v: unknown) => string>> = {},
): string {
  const known = new Set(order);
  for (const key of Object.keys(value)) {
    if (!known.has(key)) {
      throw new TypeError(
        `${what}: key "${key}" has no position in the canonical order. ` +
          `Add it to the key order in @mapora/schema and bump formatVersion.`,
      );
    }
  }

  const parts: string[] = [];
  for (const key of order) {
    const v = value[key];
    if (v === undefined) continue;
    let emitted: string;
    const custom = nested[key];
    if (custom !== undefined) emitted = custom(v);
    else if (freeform.has(key)) emitted = emitFreeform(v);
    else emitted = emitFreeform(v);
    parts.push(`${emitString(key)}:${emitted}`);
  }
  return `{${parts.join(',')}}`;
}

function emitRichText(value: unknown): string {
  if (!Array.isArray(value)) throw new TypeError('rich text must be an array of runs');
  return `[${value
    .map((run) =>
      emitOrdered('textRun', run as Record<string, unknown>, TEXT_RUN_KEY_ORDER),
    )
    .join(',')}]`;
}

function emitTask(value: unknown): string {
  return emitOrdered('task', value as Record<string, unknown>, TASK_KEY_ORDER);
}

function emitProvenance(value: unknown): string {
  return emitOrdered(
    'provenance',
    value as Record<string, unknown>,
    PROVENANCE_KEY_ORDER,
  );
}

/** A record keyed by id, in key order, each value emitted by `emit`. */
function emitById(value: unknown, emit: (v: unknown) => string): string {
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return `{${entries.map(([k, v]) => `${emitString(k)}:${emit(v)}`).join(',')}}`;
}

function emitFields(value: unknown): string {
  return emitById(value, (field) =>
    emitOrdered(
      'field',
      field as Record<string, unknown>,
      FIELD_KEY_ORDER,
      new Set(['ext']),
    ),
  );
}

function emitFieldValues(value: unknown): string {
  return emitById(value, (fieldValue) =>
    emitOrdered(
      'fieldValue',
      fieldValue as Record<string, unknown>,
      FIELD_VALUE_KEY_ORDER,
    ),
  );
}

function emitSources(value: unknown): string {
  if (value === null) return 'null'; // a proposal that clears them
  return `[${(value as readonly Record<string, unknown>[])
    .map((source) => emitOrdered('source', source, SOURCE_KEY_ORDER))
    .join(',')}]`;
}

function emitTopic(topic: Topic): string {
  return emitOrdered(
    'topic',
    topic as unknown as Record<string, unknown>,
    TOPIC_KEY_ORDER,
    new Set(['style', 'ext']),
    {
      text: emitRichText,
      note: emitRichText,
      task: emitTask,
      fields: emitFieldValues,
      link: emitLink,
      image: (v) => emitOrdered('image', v as Record<string, unknown>, IMAGE_KEY_ORDER),
      attachments: (v) =>
        `[${(v as readonly Record<string, unknown>[])
          .map((a) => emitOrdered('attachment', a, ATTACHMENT_KEY_ORDER))
          .join(',')}]`,
      sources: emitSources,
      provenance: emitProvenance,
    },
  );
}

function emitRelation(relation: Relation): string {
  return emitOrdered(
    'relation',
    relation as unknown as Record<string, unknown>,
    RELATION_KEY_ORDER,
    new Set(['style', 'ext']),
    { provenance: emitProvenance },
  );
}

function emitTags(value: unknown): string {
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return `{${entries
    .map(
      ([k, v]) =>
        `${emitString(k)}:${emitOrdered('tag', v as Record<string, unknown>, TAG_KEY_ORDER, new Set(['ext']))}`,
    )
    .join(',')}}`;
}

function emitLegend(value: unknown): string {
  return emitOrdered(
    'legend',
    value as Record<string, unknown>,
    LEGEND_KEY_ORDER,
    new Set(['ext']),
    {
      markers: (markers) => {
        const entries = Object.entries(markers as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        return `{${entries
          .map(
            ([k, v]) =>
              `${emitString(k)}:${emitOrdered(
                'markerLegendEntry',
                v as Record<string, unknown>,
                MARKER_ENTRY_KEY_ORDER,
                new Set(),
                { implies: emitTask },
              )}`,
          )
          .join(',')}}`;
      },
    },
  );
}

const orNull = (emit: (v: unknown) => string) => (v: unknown) =>
  v === null ? 'null' : emit(v);

function emitLink(value: unknown): string {
  return emitOrdered('link', value as Record<string, unknown>, LINK_KEY_ORDER);
}

function emitProposedTask(value: unknown): string {
  return emitOrdered(
    'proposedTask',
    value as Record<string, unknown>,
    PROPOSED_TASK_KEY_ORDER,
  );
}

function emitProposedTopic(value: unknown): string {
  return emitOrdered(
    'proposedTopic',
    value as Record<string, unknown>,
    PROPOSED_TOPIC_KEY_ORDER,
    new Set(),
    {
      task: emitProposedTask,
      sources: emitSources,
      link: emitLink,
      children: (children) =>
        `[${(children as readonly unknown[]).map(emitProposedTopic).join(',')}]`,
    },
  );
}

function emitProposal(value: unknown): string {
  return emitOrdered(
    'proposal',
    value as Record<string, unknown>,
    PROPOSAL_KEY_ORDER,
    new Set(),
    {
      parts: (parts) =>
        `[${(parts as readonly Record<string, unknown>[])
          .map((part) =>
            emitOrdered('proposalPart', part, PROPOSAL_PART_KEY_ORDER, new Set(), {
              change: emitProposedChange,
            }),
          )
          .join(',')}]`,
    },
  );
}

function emitProposedChange(change: unknown): string {
  return emitOrdered(
    'proposedChange',
    change as Record<string, unknown>,
    PROPOSED_CHANGE_KEY_ORDER,
    new Set(),
    {
      task: emitProposedTask,
      sources: emitSources,
      link: orNull(emitLink),
      topic: emitProposedTopic,
    },
  );
}

function emitWritten(value: unknown): string {
  const list = (emit: (v: never) => string) => (v: unknown) =>
    `[${(v as readonly never[]).map(emit).join(',')}]`;
  const before = (v: unknown) =>
    emitOrdered(
      'writtenBefore',
      v as Record<string, unknown>,
      WRITTEN_BEFORE_KEY_ORDER,
      new Set(),
      {
        text: emitRichText,
        note: orNull(emitRichText),
        task: orNull(emitTask),
        sources: emitSources,
        link: orNull(emitLink),
        topics: list(emitTopic),
        relations: list(emitRelation),
        blockedBy: list((e: Record<string, unknown>) =>
          emitOrdered('blockedBy', e, ['id', 'ids']),
        ),
      },
    );
  return emitOrdered(
    'written',
    value as Record<string, unknown>,
    PROPOSAL_KEY_ORDER,
    new Set(),
    {
      parts: list((part: Record<string, unknown>) =>
        emitOrdered('writtenPart', part, WRITTEN_PART_KEY_ORDER, new Set(), {
          change: emitProposedChange,
          before,
        }),
      ),
    },
  );
}

function byId<T extends { readonly id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Serialise a document to canonical bytes.
 *
 * Sorting happens here, so an unsorted input still produces canonical output and
 * `serialise` is total over any valid document.
 */
export function serialiseDocument(doc: MaporaDocument): string {
  const lines: string[] = ['{'];
  const field = (key: string, body: string, last: boolean): void => {
    lines.push(`  ${emitString(key)}: ${body}${last ? '' : ','}`);
  };

  // Which optional fields are actually present decides where the commas go.
  const present: string[] = ['formatVersion', 'id', 'root', 'topics'];
  for (const key of [
    'relations',
    'tags',
    'legend',
    'fields',
    'proposals',
    'written',
    'views',
    'rules',
    'bindingRefs',
    'ext',
  ] as const) {
    if (doc[key] !== undefined) present.push(key);
  }
  const isLast = (key: string): boolean => present[present.length - 1] === key;

  field('formatVersion', emitString(doc.formatVersion), false);
  field('id', emitString(doc.id), false);
  field('root', emitString(doc.root), false);

  // One topic per line: a changed topic is a changed line.
  const topics = byId(doc.topics);
  lines.push('  "topics": [');
  topics.forEach((topic, i) => {
    lines.push(`    ${emitTopic(topic)}${i === topics.length - 1 ? '' : ','}`);
  });
  lines.push(`  ]${isLast('topics') ? '' : ','}`);

  if (doc.relations !== undefined) {
    const relations = byId(doc.relations);
    if (relations.length === 0) {
      field('relations', '[]', isLast('relations'));
    } else {
      lines.push('  "relations": [');
      relations.forEach((relation, i) => {
        lines.push(
          `    ${emitRelation(relation)}${i === relations.length - 1 ? '' : ','}`,
        );
      });
      lines.push(`  ]${isLast('relations') ? '' : ','}`);
    }
  }

  if (doc.tags !== undefined) field('tags', emitTags(doc.tags), isLast('tags'));
  if (doc.legend !== undefined) field('legend', emitLegend(doc.legend), isLast('legend'));
  if (doc.fields !== undefined) field('fields', emitFields(doc.fields), isLast('fields'));
  // One entry per line, like topics: a part settled is a changed line.
  for (const [key, emit] of [
    ['proposals', emitProposal],
    ['written', emitWritten],
  ] as const) {
    const all = doc[key];
    if (all === undefined) continue;
    const entries = Object.entries(all).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (entries.length === 0) {
      field(key, '{}', isLast(key));
      continue;
    }
    lines.push(`  ${emitString(key)}: {`);
    entries.forEach(([id, entry], i) => {
      lines.push(
        `    ${emitString(id)}: ${emit(entry)}${i === entries.length - 1 ? '' : ','}`,
      );
    });
    lines.push(`  }${isLast(key) ? '' : ','}`);
  }
  if (doc.views !== undefined) {
    field(
      'views',
      emitById(doc.views, (view) =>
        emitOrdered('view', view as Record<string, unknown>, VIEW_KEY_ORDER, new Set(), {
          filter: (filter) =>
            emitOrdered('filter', filter as Record<string, unknown>, FILTER_KEY_ORDER),
        }),
      ),
      isLast('views'),
    );
  }
  if (doc.rules !== undefined) field('rules', emitFreeform(doc.rules), isLast('rules'));
  if (doc.bindingRefs !== undefined) {
    field(
      'bindingRefs',
      `[${doc.bindingRefs
        .map((b) =>
          emitOrdered(
            'bindingRef',
            b as unknown as Record<string, unknown>,
            BINDING_REF_KEY_ORDER,
          ),
        )
        .join(',')}]`,
      isLast('bindingRefs'),
    );
  }
  if (doc.ext !== undefined) field('ext', emitFreeform(doc.ext), isLast('ext'));

  lines.push('}');
  return lines.join('\n') + '\n';
}

/**
 * Parse canonical bytes back to a document.
 *
 * Structural assertions only - full schema validation lives in
 * `@mapora/schema/validate`, so that core acquires no validator.
 */
export function parseDocument(text: string): MaporaDocument {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('document must be a JSON object');
  }
  const doc = value as Record<string, unknown>;
  for (const key of ['formatVersion', 'id', 'root'] as const) {
    if (typeof doc[key] !== 'string') {
      throw new TypeError(`document.${key} must be a string`);
    }
  }
  if (!Array.isArray(doc['topics']) || doc['topics'].length === 0) {
    throw new TypeError('document.topics must be a non-empty array');
  }
  return value as MaporaDocument;
}
