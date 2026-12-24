import { describe, expect, it } from 'vitest';
import {
  apply,
  documentIdFromBytes,
  findViolations,
  syntheticDocument,
  topicIdFromBytes,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type TopicId,
} from '@mapora/core';
import {
  branchOf,
  branchToText,
  pasteOperations,
  textToOutline,
  type OutlineItem,
} from './clipboard.ts';

const CTX = { actor: 'user:test' as ActorRef, at: '2026-10-22T10:00:00.000Z' as Instant };

let counter = 0;
/** Fresh, random-looking ids, as the app mints them. */
const mintId = (): TopicId => {
  counter++;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = (counter * 131 + i * 17 + 7) & 0xff;
  return topicIdFromBytes(bytes);
};

const DOC = syntheticDocument({ topics: 40, branching: 3 });
const branchTop = DOC.topics.find((t) => t.parent === DOC.root)!.id;

function shape(items: readonly OutlineItem[]): unknown {
  return items.map((item) => [item.text, shape(item.children)]);
}

function applyPaste(
  target: MaporaDocument,
  operations: Parameters<typeof apply>[1],
): MaporaDocument {
  const result = apply(target, operations, CTX);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.document;
}

describe('text in, text out', () => {
  it('reads an indented list, dropping bullets, numbers and blank lines', () => {
    const text = [
      'Plan',
      '  - Učenje',
      '    1. Čitanje',
      '  * Zdravlje',
      '',
      '• Sport',
    ].join('\n');
    expect(shape(textToOutline(text))).toEqual([
      [
        'Plan',
        [
          ['Učenje', [['Čitanje', []]]],
          ['Zdravlje', []],
        ],
      ],
      ['Sport', []],
    ]);
  });

  // A tab is four columns, so a tab under two spaces is DEEPER, not level.
  it('reads tabs as indentation', () => {
    expect(shape(textToOutline('A\n\tB\n\t\tC\n\tD'))).toEqual([
      [
        'A',
        [
          ['B', [['C', []]]],
          ['D', []],
        ],
      ],
    ]);
    expect(shape(textToOutline('A\n  B\n\tC'))).toEqual([['A', [['B', [['C', []]]]]]]);
  });

  it('writes a branch that reads back as the same tree', () => {
    const branch = branchOf(DOC, branchTop)!;
    const text = branchToText(branch);
    expect(text.split('\n')).toHaveLength(branch.topics.length);
    const back = textToOutline(text);
    expect(back).toHaveLength(1);
    const count = (items: readonly OutlineItem[]): number =>
      items.reduce((n, item) => n + 1 + count(item.children), 0);
    expect(count(back)).toBe(branch.topics.length);
  });
});

describe('pasting', () => {
  it('pastes an outline as new topics under the target, in one valid batch', () => {
    const paste = pasteOperations(
      textToOutline('A\n  B\n  C\nD'),
      DOC,
      DOC.root,
      0,
      mintId,
    );
    const after = applyPaste(DOC, paste.operations);
    expect(paste.roots).toHaveLength(2);
    expect(after.topics.length).toBe(DOC.topics.length + 4);
    expect(findViolations(after)).toEqual([]);
    const a = after.topics.find((t) => t.id === paste.roots[0])!;
    expect(a.parent).toBe(DOC.root);
    expect(
      after.topics
        .filter((t) => t.parent === a.id)
        .map((t) => t.text[0]!.t)
        .sort(),
    ).toEqual(['B', 'C']);
  });

  it('pastes a copied branch into the same map with fresh ids and the same shape', () => {
    const branch = branchOf(DOC, branchTop)!;
    const paste = pasteOperations(branch, DOC, DOC.root, 0, mintId);
    const after = applyPaste(DOC, paste.operations);
    expect(after.topics.length).toBe(DOC.topics.length + branch.topics.length);
    expect(findViolations(after)).toEqual([]);
    const copy = branchOf(after, paste.roots[0]!)!;
    expect(branchToText(copy)).toBe(branchToText(branch));
    expect(copy.topics.some((t) => DOC.topics.some((o) => o.id === t.id))).toBe(false);
  });

  // The references a branch carries, made safe for wherever it lands.
  it('re-points blockers inside the branch, drops ones the target lacks, and unknown tags', () => {
    const child = DOC.topics.find((t) => t.parent === branchTop)!.id;
    const outsider = DOC.topics.at(-1)!.id;
    const source: MaporaDocument = {
      ...DOC,
      tags: { urgent: { label: 'urgent' } },
      topics: DOC.topics.map((t) =>
        t.id === child
          ? {
              ...t,
              task: { progress: 40, blockedBy: [branchTop, outsider] },
              tags: ['urgent' as never],
            }
          : t,
      ),
    };
    const branch = branchOf(source, branchTop)!;

    // Into another map: no \`outsider\` there, no 'urgent' tag either.
    const elsewhere: MaporaDocument = {
      ...syntheticDocument({ topics: 2 }),
      id: documentIdFromBytes(new Uint8Array(16).fill(9)),
    };
    const paste = pasteOperations(branch, elsewhere, elsewhere.root, 0, mintId);
    const after = applyPaste(elsewhere, paste.operations);
    expect(findViolations(after)).toEqual([]);

    const newTop = paste.roots[0]!;
    const pastedChild = after.topics.find(
      (t) => t.parent === newTop && t.task?.progress === 40,
    )!;
    expect(pastedChild.task?.blockedBy).toEqual([newTop]); // re-pointed; outsider dropped
    expect(pastedChild.tags).toBeUndefined(); // 'urgent' is not defined here
  });
});
