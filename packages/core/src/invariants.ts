/**
 * The document invariants from docs/02-document-model.md.
 *
 * Checked after every `apply`, so a bug in an operation surfaces as a rejected
 * operation rather than as a document that serialises fine today and fails to
 * open next month. Invariants 7 (round trip) and 8 (determinism) are properties
 * of the serialiser and are tested there instead.
 */
import type { MaporaDocument, TopicId } from '@mapora/schema';
import { linkKind } from './links.ts';
import { sourcesProblem } from './sources.ts';
import { attachmentProblem, imageProblem } from './topic-files.ts';

export interface Violation {
  readonly invariant: string;
  readonly detail: string;
}

const MAX_DEPTH = 10_000;

export function findViolations(doc: MaporaDocument): Violation[] {
  const problems: Violation[] = [];
  const byId = new Map<TopicId, (typeof doc.topics)[number]>();

  // Topic ids are unique (part of invariant 4; reuse across history is the
  // history layer's business, since one document cannot see its own past).
  for (const topic of doc.topics) {
    if (byId.has(topic.id)) {
      problems.push({
        invariant: 'unique-ids',
        detail: `topic ${topic.id} appears twice`,
      });
      continue;
    }
    byId.set(topic.id, topic);
  }

  // 1. Exactly one root, and `parent === null` only for it.
  const roots = doc.topics.filter((t) => t.parent === null);
  if (roots.length !== 1) {
    problems.push({
      invariant: 'single-root',
      detail: `${roots.length} topics have parent null; exactly one must`,
    });
  } else if (roots[0]!.id !== doc.root) {
    problems.push({
      invariant: 'single-root',
      detail: `document.root is ${doc.root} but the parentless topic is ${roots[0]!.id}`,
    });
  }

  // 3a. Every parent resolves.
  for (const topic of doc.topics) {
    if (topic.parent !== null && !byId.has(topic.parent)) {
      problems.push({
        invariant: 'references-resolve',
        detail: `topic ${topic.id} has parent ${topic.parent}, which does not exist`,
      });
    }
  }

  // 2. Acyclic: no topic is its own ancestor.
  for (const topic of doc.topics) {
    let cursor = topic.parent;
    let depth = 0;
    while (cursor !== null && cursor !== undefined) {
      if (cursor === topic.id) {
        problems.push({
          invariant: 'acyclic',
          detail: `topic ${topic.id} is its own ancestor`,
        });
        break;
      }
      if (++depth > MAX_DEPTH) {
        problems.push({
          invariant: 'acyclic',
          detail: `ancestor chain of ${topic.id} exceeds ${MAX_DEPTH}; probably a cycle`,
        });
        break;
      }
      cursor = byId.get(cursor)?.parent ?? null;
    }
  }

  // 3b. blockedBy, relation endpoints and markers resolve.
  for (const topic of doc.topics) {
    for (const blocker of topic.task?.blockedBy ?? []) {
      if (!byId.has(blocker)) {
        problems.push({
          invariant: 'references-resolve',
          detail: `topic ${topic.id} is blockedBy ${blocker}, which does not exist`,
        });
      }
    }
    // A link leads to a map by a relative path, or to a web or mail address,
    // and nowhere else - see links.ts and ADR-0019. Checked here as well as
    // by the schema, so an agent cannot write one that saving would refuse.
    if (topic.link !== undefined && linkKind(topic.link.href) === undefined) {
      problems.push({
        invariant: 'links',
        detail: `topic ${topic.id} links to ${JSON.stringify(topic.link.href)}, which is not a map path or a web or mail address`,
      });
    }
    // A picture or an attachment is a file in the map's folder, named by its
    // hash, and nothing else - see topic-files.ts and ADR-0020. Here as well
    // as in the schema, for the reason links are.
    const imageWrong = topic.image === undefined ? undefined : imageProblem(topic.image);
    if (imageWrong !== undefined) {
      problems.push({
        invariant: 'files',
        detail: `topic ${topic.id}'s picture: ${imageWrong}`,
      });
    }
    for (const attachment of topic.attachments ?? []) {
      const wrong = attachmentProblem(attachment);
      if (wrong !== undefined) {
        problems.push({
          invariant: 'files',
          detail: `topic ${topic.id}'s attachment: ${wrong}`,
        });
      }
    }
    // A source is a file of the project, by a path that stays in it - see
    // sources.ts and ADR-0035.
    const sourcesWrong =
      topic.sources === undefined ? undefined : sourcesProblem(topic.sources);
    if (sourcesWrong !== undefined) {
      problems.push({
        invariant: 'sources',
        detail: `topic ${topic.id}'s sources: ${sourcesWrong}`,
      });
    }
    // Reserved in v0 and executed by nothing, but still VALIDATED: a document
    // can arrive carrying one from an import or a hand edit, and a dangling
    // reference is exactly what invariant 3 exists to catch. See ADR-0015.
    const transclude = topic.transclude;
    if (transclude !== undefined) {
      if (!byId.has(transclude.target)) {
        problems.push({
          invariant: 'references-resolve',
          detail: `topic ${topic.id} transcludes ${transclude.target}, which does not exist`,
        });
      }
      if (transclude.target === topic.id) {
        problems.push({
          invariant: 'references-resolve',
          detail: `topic ${topic.id} transcludes itself`,
        });
      }
    }
    if (doc.legend?.markers !== undefined) {
      for (const marker of topic.markers ?? []) {
        if (!(marker in doc.legend.markers)) {
          problems.push({
            invariant: 'references-resolve',
            detail: `topic ${topic.id} carries marker ${marker}, which the legend does not define`,
          });
        }
      }
    }
  }
  for (const relation of doc.relations ?? []) {
    for (const [end, id] of [
      ['from', relation.from],
      ['to', relation.to],
    ] as const) {
      if (!byId.has(id)) {
        problems.push({
          invariant: 'references-resolve',
          detail: `relation ${relation.id} has ${end} ${id}, which does not exist`,
        });
      }
    }
    if (relation.label.length === 0) {
      problems.push({
        invariant: 'relations-labelled',
        detail: `relation ${relation.id} has no label; 'relates-to' is a choice, not an absence`,
      });
    }
  }

  // 5. Sibling order keys unique within a parent.
  const ordersByParent = new Map<string, Set<string>>();
  for (const topic of doc.topics) {
    const key = topic.parent ?? '\u0000root';
    const seen = ordersByParent.get(key) ?? new Set<string>();
    if (seen.has(topic.order)) {
      problems.push({
        invariant: 'sibling-order-unique',
        detail: `two children of ${key} share order key ${topic.order}`,
      });
    }
    seen.add(topic.order);
    ordersByParent.set(key, seen);
  }

  // 6. Task field ranges and date sanity.
  for (const topic of doc.topics) {
    const task = topic.task;
    if (task === undefined) continue;
    if (task.progress !== undefined) {
      if (!Number.isInteger(task.progress) || task.progress < 0 || task.progress > 100) {
        problems.push({
          invariant: 'task-ranges',
          detail: `topic ${topic.id} has progress ${task.progress}; want an integer 0-100`,
        });
      }
    }
    if (task.start !== undefined && task.due !== undefined && task.due < task.start) {
      problems.push({
        invariant: 'task-ranges',
        detail: `topic ${topic.id} is due ${task.due}, before its start ${task.start}`,
      });
    }
    if (task.blockedBy?.includes(topic.id) === true) {
      problems.push({
        invariant: 'task-ranges',
        detail: `topic ${topic.id} is blocked by itself`,
      });
    }
  }

  // 6b. Field values: of a field the map defines, and of that field's kind.
  // A habit's days are ascending - the order the CRDT projects them in, so
  // the document and the merge state can agree - and a day appears once per
  // tick, so a day ticked twice is there twice, side by side.
  for (const topic of doc.topics) {
    for (const [id, value] of Object.entries(topic.fields ?? {})) {
      const field = doc.fields?.[id];
      if (field === undefined) {
        problems.push({
          invariant: 'references-resolve',
          detail: `topic ${topic.id} carries field ${id}, which the map does not define`,
        });
        continue;
      }
      if (field.kind === 'counter') {
        const count = (value as { count?: unknown }).count;
        if (!('count' in value) || !Number.isSafeInteger(count)) {
          problems.push({
            invariant: 'field-values',
            detail: `topic ${topic.id} has ${id} = ${JSON.stringify(value)}; a counter wants a whole count`,
          });
        }
        continue;
      }
      if (field.kind === 'time') {
        // Days as dates, each with whole minutes more than 0 - a day with
        // none is not in the log - and a timer's start as an instant.
        const logged = (value as { logged?: unknown }).logged;
        const running = (value as { running?: unknown }).running;
        const days =
          typeof logged === 'object' && logged !== null && !Array.isArray(logged)
            ? Object.entries(logged as Record<string, unknown>)
            : undefined;
        const sound =
          days !== undefined &&
          days.every(
            ([day, minutes]) =>
              /^\d{4}-\d{2}-\d{2}$/.test(day) &&
              Number.isSafeInteger(minutes) &&
              (minutes as number) > 0,
          ) &&
          (running === undefined ||
            (typeof running === 'string' && !Number.isNaN(Date.parse(running)))) &&
          Object.keys(value).every((key) => key === 'logged' || key === 'running');
        if (!sound) {
          problems.push({
            invariant: 'field-values',
            detail: `topic ${topic.id} has ${id} = ${JSON.stringify(value)}; a time field wants whole minutes above 0 by date, and a timer's start as an instant`,
          });
        }
        continue;
      }
      const done = (value as { done?: unknown }).done;
      const days = Array.isArray(done) ? (done as unknown[]) : undefined;
      const ascending =
        days !== undefined &&
        days.every(
          (day, i) =>
            typeof day === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(day) &&
            (i === 0 || (days[i - 1] as string) <= day),
        );
      if (!ascending) {
        problems.push({
          invariant: 'field-values',
          detail: `topic ${topic.id} has ${id} = ${JSON.stringify(value)}; a habit wants its days ascending, as dates`,
        });
      }
    }
  }

  return problems;
}

export function isValid(doc: MaporaDocument): boolean {
  return findViolations(doc).length === 0;
}
