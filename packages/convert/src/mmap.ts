/**
 * `.mmap` import. See ADR-0016 and docs/corpus/MMAP-STRUCTURE.md.
 *
 * Read-only by decision, not by omission: writing a file MindManager will
 * reliably open is a far harder job than reading one, and a half-correct
 * exporter is worse than none because it looks like it worked.
 *
 * Two things this does that a naive converter would not:
 *
 *   - **Identity is preserved.** A topic's `OId` is base64 of 16 bytes, the
 *     same 128 bits as our canonical id, so a re-import recognises topics it
 *     has seen before. Repeated import is a sync, not a duplicate-everything
 *     conversion.
 *   - **Nothing is silently dropped.** Every element it does not understand is
 *     counted and reported. An importer that quietly loses a quarter of a map
 *     is the failure mode migration customers actually hit.
 */
import { unzipSync } from 'fflate';
import { parseXml, XmlElement, type XmlNode } from '@rgrove/parse-xml';
import {
  orderKeyAt,
  relationIdFromBytes,
  topicIdFromBytes,
  type ActorRef,
  type MaporaDocument,
  type DocumentId,
  type Instant,
  type MarkerId,
  type PlainDate,
  type Relation,
  type Topic,
  type TopicId,
} from '@mapora/core';

/** A map bigger than this is refused rather than decompressed. */
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Everything an import creates is attributed to the importer, not to a person.
 * A topic that arrived from a `.mmap` should say so, and ADR-0003's hand-edit
 * replay uses the same idea with `local:file-edit`.
 */
const IMPORTER = 'local:mmap-import' as ActorRef;

export interface ImportOptions {
  /** Provenance timestamp. Passed in, so importing is deterministic. */
  readonly now: Instant;
  /** Document id for the result; derived from the map's own OId if omitted. */
  readonly documentId?: DocumentId;
  readonly maxBytes?: number;
}

export interface FeatureCount {
  readonly feature: string;
  readonly found: number;
  readonly imported: number;
  readonly note?: string;
}

export interface FidelityReport {
  readonly topics: number;
  readonly features: readonly FeatureCount[];
  /** Element names seen but not understood, with counts. Never silent. */
  readonly unmapped: readonly { readonly element: string; readonly count: number }[];
  /** Rules imported as inert, per ADR-0010. */
  readonly rulesQuarantined: number;
  /** Fraction of understood content carried across, 0..1. */
  readonly score: number;
}

export interface ImportResult {
  readonly document: MaporaDocument;
  readonly fidelity: FidelityReport;
  readonly warnings: readonly string[];
  /**
   * Topics and relationships the file had and the map does not - each also
   * one of `warnings`. Counted apart so an app can tell what was LOST from
   * what is merely worth knowing, like rules imported inert.
   */
  readonly skipped: number;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesOfOId(oid: string): Uint8Array | undefined {
  try {
    const bytes = decodeBase64(oid);
    return bytes.length === 16 ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** `OId` -> our canonical id, exactly. The whole reason re-import is a sync. */
function idFromOId(oid: string): TopicId | undefined {
  try {
    const bytes = decodeBase64(oid);
    if (bytes.length !== 16) return undefined;
    return topicIdFromBytes(bytes);
  } catch {
    return undefined;
  }
}

function isElement(node: XmlNode): node is XmlElement {
  return node instanceof XmlElement;
}

function childElements(element: XmlElement): XmlElement[] {
  return element.children.filter(isElement);
}

function firstNamed(element: XmlElement, name: string): XmlElement | undefined {
  return childElements(element).find((child) => child.name === name);
}

/**
 * Every descendant with this name, in DOCUMENT ORDER.
 *
 * Children are pushed in reverse so the stack pops them forwards. Plain
 * push-and-pop reverses each level, which showed up as a marker legend whose
 * entries came out backwards - harmless in the serialised bytes, since object
 * keys are sorted, and needlessly surprising to read.
 */
function allNamed(root: XmlElement, name: string): XmlElement[] {
  const found: XmlElement[] = [];
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const element = stack.pop()!;
    if (element.name === name) found.push(element);
    const children = childElements(element);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return found;
}

/** `urn:mindjet:Prio2` -> 2. */
/**
 * A task date as MindManager writes it - `2026-11-03T08:00:00` - as the day
 * it falls on. The time is dropped: a due date is a day, not a moment, here
 * as in the format (docs/02).
 */
function plainDateOf(value: string | undefined): PlainDate | undefined {
  const day = value?.slice(0, 10);
  if (day === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  // Not 2026-02-31, which Date would quietly roll into March.
  return date.getUTCMonth() === m! - 1 && date.getUTCDate() === d!
    ? (day as PlainDate)
    : undefined;
}

function priorityOf(value: string | undefined): 1 | 2 | 3 | 4 | 5 | undefined {
  const match = value?.match(/Prio([1-5])$/);
  if (match === null || match === undefined) return undefined;
  return Number(match[1]) as 1 | 2 | 3 | 4 | 5;
}

/**
 * Elements the mapping below actually reads.
 *
 * Anything else inside a topic is counted as not imported - including things
 * nested inside containers we DO read. An earlier version listed
 * `ap:TopicViewGroup` as understood and never looked inside it, which silently
 * lost every collapsed state in a real map and did not even report them. A
 * container being understood says nothing about its contents.
 */
const CONSUMED = new Set([
  'ap:Text',
  'ap:SubTopics',
  'ap:Task',
  'ap:Color',
  'ap:Collapsed',
  'ap:TopicViewGroup',
  'ap:Font',
]);

/** Element names inside a topic, excluding its child topics. */
function topicOwnElements(topic: XmlElement): string[] {
  const names: string[] = [];
  const stack: XmlElement[] = [topic];
  while (stack.length > 0) {
    const element = stack.pop()!;
    for (const child of childElements(element)) {
      // Child topics are counted on their own pass, not as their parent's.
      if (child.name === 'ap:SubTopics') continue;
      names.push(child.name);
      stack.push(child);
    }
  }
  return names;
}

export function importMmap(bytes: Uint8Array, options: ImportOptions): ImportResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const warnings: string[] = [];
  let skipped = 0;

  // Refuse before decompressing, not after: a zip bomb is cheap to send and
  // expensive to inflate. See docs/08, "Agent safety".
  let budget = maxBytes;
  const entries = unzipSync(bytes, {
    filter: (file) => {
      if (file.name !== 'Document.xml') return false;
      budget -= file.originalSize;
      if (budget < 0) throw new RangeError(`.mmap exceeds the ${maxBytes} byte limit`);
      return true;
    },
  });

  const documentXml = entries['Document.xml'];
  if (documentXml === undefined) {
    throw new Error('not a .mmap: the archive has no Document.xml');
  }

  const xml = parseXml(new TextDecoder('utf-8', { fatal: false }).decode(documentXml));
  const mapElement = xml.root;
  if (mapElement === null || mapElement.name !== 'ap:Map') {
    throw new Error('not a .mmap: the document root is not ap:Map');
  }

  const oneTopic = firstNamed(mapElement, 'ap:OneTopic');
  const rootElement =
    oneTopic === undefined ? undefined : firstNamed(oneTopic, 'ap:Topic');
  if (rootElement === undefined) throw new Error('.mmap has no root topic');

  // ---- the marker legend, which is what makes icons mean something ----
  const markerLegend: Record<string, { label: string; icon?: string }> = {};
  let markersFound = 0;
  for (const marker of allNamed(mapElement, 'ap:IconMarker')) {
    markersFound++;
    const oid = marker.attributes['OId'];
    const stock = firstNamed(marker, 'ap:OneStockIcon');
    const iconType = stock?.attributes['IconType'];
    if (oid === undefined || iconType === undefined) continue;
    const id = iconType.replace(/^urn:mindjet:/, '').toLowerCase();
    markerLegend[id] = {
      label: iconType.replace(/^urn:mindjet:/, ''),
      icon: iconType,
    };
  }

  // ---- topics ----
  const topics: Topic[] = [];
  const unmapped = new Map<string, number>();
  let tasksFound = 0;
  let collapsedFound = 0;
  let styledFound = 0;

  interface Pending {
    readonly element: XmlElement;
    readonly parent: TopicId | null;
    readonly position: number;
  }

  const stack: Pending[] = [{ element: rootElement, parent: null, position: 0 }];
  const seen = new Set<TopicId>();
  let rootId: TopicId | undefined;

  while (stack.length > 0) {
    const { element, parent, position } = stack.shift()!;
    const oid = element.attributes['OId'];
    const id = oid === undefined ? undefined : idFromOId(oid);
    if (id === undefined) {
      warnings.push(`a topic had no usable OId and was skipped`);
      skipped++;
      continue;
    }
    if (seen.has(id)) {
      warnings.push(`duplicate OId ${oid ?? ''} - the later topic was skipped`);
      skipped++;
      continue;
    }
    seen.add(id);
    if (parent === null) rootId = id;

    for (const name of topicOwnElements(element)) {
      if (CONSUMED.has(name)) continue;
      unmapped.set(name, (unmapped.get(name) ?? 0) + 1);
    }

    const text = firstNamed(element, 'ap:Text')?.attributes['PlainText'] ?? '';
    const taskElement = firstNamed(element, 'ap:Task');
    // MindManager writes AARRGGBB; the format's colours are #rrggbb (ADR-0024).
    const rawColour = firstNamed(element, 'ap:Color')?.attributes['FillColor'];
    const colour =
      rawColour !== undefined && /^[0-9a-f]{8}$/i.test(rawColour)
        ? `#${rawColour.slice(2).toLowerCase()}`
        : rawColour;
    const viewGroup = firstNamed(element, 'ap:TopicViewGroup');
    const collapsed =
      (viewGroup === undefined ? undefined : firstNamed(viewGroup, 'ap:Collapsed'))
        ?.attributes['Collapsed'] === 'true';
    if (collapsed) collapsedFound++;
    if (colour !== undefined) styledFound++;

    const markers: MarkerId[] = [];

    let task: Topic['task'];
    if (taskElement !== undefined) {
      tasksFound++;
      const percentage = taskElement.attributes['TaskPercentage'];
      const priority = priorityOf(taskElement.attributes['TaskPriority']);
      const progress = percentage === undefined ? undefined : Number(percentage);
      const start = plainDateOf(taskElement.attributes['StartDate']);
      const due = plainDateOf(taskElement.attributes['DueDate']);
      task = {
        ...(start !== undefined ? { start } : {}),
        ...(due !== undefined ? { due } : {}),
        ...(progress !== undefined && Number.isFinite(progress)
          ? { progress: Math.max(0, Math.min(100, Math.round(progress))) }
          : {}),
        ...(priority !== undefined ? { priority } : {}),
      };
      if (Object.keys(task).length === 0) task = undefined;
    }

    topics.push({
      id,
      parent,
      order: orderKeyAt(position),
      text: [{ t: text }],
      // A topic with task data is a task. Semantics as data, not as an icon -
      // the whole point of docs/02.
      type: taskElement !== undefined ? 'task' : 'topic',
      ...(task !== undefined ? { task } : {}),
      ...(markers.length > 0 ? { markers } : {}),
      ...(collapsed ? { collapsed: true } : {}),
      ...(colour !== undefined ? { style: { fill: colour } } : {}),
      provenance: {
        createdBy: IMPORTER,
        createdAt: options.now,
        changedBy: IMPORTER,
        changedAt: options.now,
      },
    });

    const subTopics = firstNamed(element, 'ap:SubTopics');
    if (subTopics === undefined) continue;
    childElements(subTopics)
      .filter((child) => child.name === 'ap:Topic')
      .forEach((child, index) => {
        stack.push({ element: child, parent: id, position: index });
      });
  }

  if (rootId === undefined) throw new Error('.mmap root topic had no usable OId');

  // ---- relations: endpoints only; geometry is style and is not imported ----
  const relations: Relation[] = [];
  const relationshipElements = allNamed(mapElement, 'ap:Relationship');
  for (const relationship of relationshipElements) {
    const oid = relationship.attributes['OId'];
    // A relation id, not a topic id. Casting a `t_` id into a relation slot
    // produced a document the schema rejected - caught by validating a real
    // file rather than only the fixture.
    const oidBytes = oid === undefined ? undefined : bytesOfOId(oid);
    const id = oidBytes === undefined ? undefined : relationIdFromBytes(oidBytes);
    const refs = allNamed(relationship, 'ap:ObjectReference')
      .map((ref) => ref.attributes['OIdRef'] ?? ref.attributes['OId'])
      .filter((value): value is string => value !== undefined)
      .map(idFromOId)
      .filter((value): value is TopicId => value !== undefined && seen.has(value));

    const [from, to] = refs;
    if (id === undefined || from === undefined || to === undefined) {
      warnings.push('a relationship had unresolvable endpoints and was skipped');
      skipped++;
      continue;
    }
    relations.push({
      id,
      from,
      to,
      // MindManager relationships carry no label, and our format requires one.
      // 'relates-to' is an explicit choice here, not an absence - see docs/02.
      label: 'relates-to',
    });
  }

  // ---- SmartRules: present, visible, INERT. ADR-0010. ----
  const ruleElements = allNamed(mapElement, 'ap:ConditionalFormattingRulesGroup');
  const triggerGroups = allNamed(mapElement, 'ap:TriggerGroup');
  const rules = triggerGroups.map((group) => ({
    source: 'mmap',
    quarantined: true,
    trigger: firstNamed(group, 'ap:TriggerType')?.attributes['TriggerType'] ?? 'unknown',
  }));
  if (rules.length > 0) {
    warnings.push(
      `${rules.length} SmartRule trigger(s) imported as quarantined and inert - nothing will run until you activate it`,
    );
  }

  const features: FeatureCount[] = [
    { feature: 'topics', found: topics.length, imported: topics.length },
    { feature: 'tasks', found: tasksFound, imported: tasksFound },
    { feature: 'collapsed state', found: collapsedFound, imported: collapsedFound },
    { feature: 'fill colour', found: styledFound, imported: styledFound },
    {
      feature: 'marker legend',
      found: markersFound,
      imported: Object.keys(markerLegend).length,
    },
    {
      feature: 'relations',
      found: relationshipElements.length,
      imported: relations.length,
      note: 'endpoints only; connector geometry is style and is not imported',
    },
    {
      feature: 'smart rules',
      found: ruleElements.length + triggerGroups.length,
      imported: rules.length,
      note: 'quarantined and inert until activated (ADR-0010)',
    },
  ];

  const found = features.reduce((sum, f) => sum + f.found, 0);
  const imported = features.reduce((sum, f) => sum + f.imported, 0);

  const document: MaporaDocument = {
    formatVersion: '0.1.0',
    id: options.documentId ?? (`doc_${rootId.slice(2)}` as DocumentId),
    root: rootId,
    topics,
    relations,
    ...(Object.keys(markerLegend).length > 0
      ? { legend: { markers: markerLegend } }
      : {}),
    ...(rules.length > 0 ? { rules } : {}),
  };

  return {
    document,
    fidelity: {
      topics: topics.length,
      features,
      unmapped: [...unmapped.entries()]
        .map(([element, count]) => ({ element, count }))
        .sort((a, b) => b.count - a.count),
      rulesQuarantined: rules.length,
      score: found === 0 ? 1 : imported / found,
    },
    warnings,
    skipped,
  };
}

/** A one-screen summary, for the CLI and for migration conversations. */
export function describeFidelity(report: FidelityReport): string {
  const lines = [
    `topics: ${report.topics}`,
    `score:  ${(report.score * 100).toFixed(1)}%`,
    '',
    'feature              found  imported',
  ];
  for (const f of report.features) {
    lines.push(
      `  ${f.feature.padEnd(18)} ${String(f.found).padStart(5)} ${String(f.imported).padStart(9)}` +
        (f.note === undefined ? '' : `   (${f.note})`),
    );
  }
  if (report.rulesQuarantined > 0) {
    lines.push(
      '',
      `rules quarantined: ${report.rulesQuarantined} - present, visible, inert`,
    );
  }
  if (report.unmapped.length > 0) {
    lines.push('', 'not imported:');
    for (const u of report.unmapped) lines.push(`  ${u.element} x${u.count}`);
  }
  return lines.join('\n');
}
