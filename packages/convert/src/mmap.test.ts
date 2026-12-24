import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import {
  findViolations,
  serialiseDocument,
  topicIdFromBytes,
  type Instant,
} from '@mapora/core';
import { validateDocument } from '@mapora/schema/validate';
import { describeFidelity, importMmap } from './mmap.ts';

const NOW = '2026-10-20T10:00:00.000Z' as Instant;

/**
 * A `.mmap` built in memory rather than a committed binary.
 *
 * Reproducible, reviewable in the diff, and it keeps the corpus rule about
 * personal content honest - see docs/corpus/PROVENANCE.md. The shapes come from
 * a real file, written up in docs/corpus/MMAP-STRUCTURE.md.
 */
function buildMmap(body: string, extra: Record<string, string> = {}): Uint8Array {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="no"?>` +
    `<?xml-client name="MindManager" version="20.0.329" platform="Windows"?>` +
    `<ap:Map OId="AAAAAAAAAAAAAAAAAAAAAA==" ` +
    `xmlns:ap="http://schemas.mindjet.com/MindManager/Application/2003" ` +
    `xmlns:cor="http://schemas.mindjet.com/MindManager/Core/2003" ` +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    body +
    `</ap:Map>`;
  return zipSync({
    'Document.xml': strToU8(xml),
    'Preview.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, strToU8(v)])),
  });
}

/**
 * Deliberately NOT a counter.
 *
 * An earlier version used `bytes[15] = n`, which a counter-based minter
 * reproduces exactly - so a deliberate break that threw the OIds away still
 * passed. A fixture whose ids a bug can guess tests nothing.
 */
function oidBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes[0] = 0xa7;
  bytes[5] = 0x5c;
  bytes[11] = (n * 101) & 0xff;
  bytes[15] = (n * 37 + 19) & 0xff;
  return bytes;
}

function oid(n: number): string {
  return btoa(String.fromCharCode(...oidBytes(n)));
}

function topic(n: number, text: string, inner = ''): string {
  return `<ap:Topic OId="${oid(n)}"><ap:Text PlainText="${text}"/>${inner}</ap:Topic>`;
}

const SIMPLE = buildMmap(
  `<ap:OneTopic>` +
    `<ap:Topic OId="${oid(1)}">` +
    `<ap:Text PlainText="Root"/>` +
    `<ap:SubTopics>` +
    topic(2, 'First') +
    topic(
      3,
      'Second',
      `<ap:Task TaskPercentage="40" TaskPriority="urn:mindjet:Prio2"/>` +
        `<ap:TopicViewGroup ViewIndex="0"><ap:Collapsed Collapsed="true"/></ap:TopicViewGroup>`,
    ) +
    `</ap:SubTopics>` +
    `</ap:Topic>` +
    `</ap:OneTopic>`,
);

describe('.mmap import', () => {
  it('imports a tree, with text and structure', () => {
    const { document, warnings } = importMmap(SIMPLE, { now: NOW });

    expect(document.topics).toHaveLength(3);
    expect(document.topics.find((t) => t.parent === null)?.text[0]?.t).toBe('Root');
    const children = document.topics.filter((t) => t.parent !== null);
    expect(children.map((t) => t.text[0]?.t).sort()).toEqual(['First', 'Second']);
    expect(warnings).toEqual([]);
  });

  /**
   * The finding that makes re-import a sync rather than a duplicate-everything
   * conversion: OId is base64 of 16 bytes, the same 128 bits as our canonical
   * id. See ADR-0016.
   */
  it('preserves OId as topic identity, so a second import is idempotent', () => {
    const first = importMmap(SIMPLE, { now: NOW });
    const second = importMmap(SIMPLE, { now: NOW });
    expect(serialiseDocument(second.document)).toBe(serialiseDocument(first.document));
  });

  /**
   * The sharp version of the test above, and the one that matters.
   *
   * Comparing two imports only proves the importer is DETERMINISTIC - a
   * counter-based minter passes that happily, and one did when this was
   * deliberately broken. What makes re-import a sync rather than a
   * duplicate-everything conversion is that the id is derived from the file's
   * own OId, so it is asserted against a value computed independently here.
   */
  it('derives each id from the file OId, not from a counter', () => {
    const { document } = importMmap(SIMPLE, { now: NOW });

    for (const n of [1, 2, 3]) {
      expect(document.topics.map((t) => t.id)).toContain(topicIdFromBytes(oidBytes(n)));
    }
    expect(document.root).toBe(topicIdFromBytes(oidBytes(1)));
  });

  it('carries task progress and priority as data, not as an icon', () => {
    const { document } = importMmap(SIMPLE, { now: NOW });
    const second = document.topics.find((t) => t.text[0]?.t === 'Second');
    expect(second?.type).toBe('task');
    expect(second?.task?.progress).toBe(40);
    expect(second?.task?.priority).toBe(2);
    expect(second?.collapsed).toBe(true);
  });

  it("carries a task's start and due dates as days - and drops ones that are not", () => {
    const dated = (start: string, due: string) =>
      importMmap(
        buildMmap(
          `<ap:OneTopic><ap:Topic OId="${oid(1)}"><ap:Text PlainText="Root"/><ap:SubTopics>` +
            topic(2, 'Build', `<ap:Task StartDate="${start}" DueDate="${due}"/>`) +
            `</ap:SubTopics></ap:Topic></ap:OneTopic>`,
        ),
        { now: NOW },
      ).document.topics.find((t) => t.text[0]?.t === 'Build');
    const build = dated('2026-11-03T08:00:00', '2026-11-06T17:00:00');
    expect(build?.type).toBe('task');
    expect(build?.task).toEqual({ start: '2026-11-03', due: '2026-11-06' });
    expect(dated('2026-02-31T08:00:00', 'soon')?.task).toBeUndefined();
  });

  it('attributes everything it creates to the importer', () => {
    const { document } = importMmap(SIMPLE, { now: NOW });
    for (const t of document.topics) {
      expect(t.provenance?.createdBy).toBe('local:mmap-import');
      expect(t.provenance?.createdAt).toBe(NOW);
    }
  });

  it('produces a valid, invariant-clean document', () => {
    const { document } = importMmap(SIMPLE, { now: NOW });
    expect(findViolations(document)).toEqual([]);
    const validation = validateDocument(JSON.parse(serialiseDocument(document)));
    if (!validation.ok) throw new Error(JSON.stringify(validation.errors, null, 2));
  });

  it('builds a marker legend, so icons mean something an agent can read', () => {
    const withIcons = buildMmap(
      `<ap:IconMarkersSets><ap:IconMarkersSet>` +
        `<ap:IconMarker OId="${oid(90)}"><ap:OneStockIcon IconType="urn:mindjet:FlagGreen"/></ap:IconMarker>` +
        `<ap:IconMarker OId="${oid(91)}"><ap:OneStockIcon IconType="urn:mindjet:FlagYellow"/></ap:IconMarker>` +
        `</ap:IconMarkersSet></ap:IconMarkersSets>` +
        `<ap:OneTopic><ap:Topic OId="${oid(1)}"><ap:Text PlainText="Root"/></ap:Topic></ap:OneTopic>`,
    );
    const { document } = importMmap(withIcons, { now: NOW });
    expect(Object.keys(document.legend?.markers ?? {})).toEqual([
      'flaggreen',
      'flagyellow',
    ]);
  });

  /** ADR-0010: present, visible, inert. Never silently dropped, never run. */
  it('quarantines SmartRules and says so', () => {
    const withRules = buildMmap(
      `<ap:ConditionalFormattingRulesGroup><ap:TriggersGroup>` +
        `<ap:TriggerGroup><ap:TriggerType TriggerType="urn:mindjet:TaskAtRisk"/></ap:TriggerGroup>` +
        `</ap:TriggersGroup></ap:ConditionalFormattingRulesGroup>` +
        `<ap:OneTopic><ap:Topic OId="${oid(1)}"><ap:Text PlainText="Root"/></ap:Topic></ap:OneTopic>`,
    );
    const { document, fidelity, warnings } = importMmap(withRules, { now: NOW });

    expect(fidelity.rulesQuarantined).toBe(1);
    expect(document.rules?.[0]).toMatchObject({
      quarantined: true,
      trigger: 'urn:mindjet:TaskAtRisk',
    });
    expect(warnings.join(' ')).toMatch(/quarantined and inert/);
  });

  it('counts what it did not understand instead of dropping it silently', () => {
    const withExtras = buildMmap(
      `<ap:OneTopic><ap:Topic OId="${oid(1)}">` +
        `<ap:Text PlainText="Root"/>` +
        `<ap:Notes><ap:Para/></ap:Notes>` +
        `<ap:Hyperlink Url="https://example.test"/>` +
        `</ap:Topic></ap:OneTopic>`,
    );
    const { fidelity } = importMmap(withExtras, { now: NOW });
    const names = fidelity.unmapped.map((u) => u.element);
    expect(names).toContain('ap:Notes');
    expect(names).toContain('ap:Hyperlink');
  });

  it('rejects things that are not .mmap files', () => {
    expect(() =>
      importMmap(zipSync({ 'other.txt': strToU8('hi') }), { now: NOW }),
    ).toThrow(/no Document\.xml/);
    const notAMap = buildMmap('').subarray(0);
    // A well-formed archive whose root element is wrong.
    const wrongRoot = zipSync({ 'Document.xml': strToU8('<nope/>') });
    expect(() => importMmap(wrongRoot, { now: NOW })).toThrow(/not a \.mmap/);
    expect(notAMap.length).toBeGreaterThan(0);
  });

  it('refuses an archive that claims to be enormous, before inflating it', () => {
    expect(() => importMmap(SIMPLE, { now: NOW, maxBytes: 10 })).toThrow(/exceeds/);
  });
});

/**
 * Runs against a real MindManager file when one is pointed at:
 *
 *   CP_MMAP_SAMPLE="path/to/map.mmap" pnpm test
 *
 * An env var rather than a committed path, so a personal map validates the
 * importer locally without ever entering the repository - PROVENANCE rule 1.
 */
const sample = process.env['CP_MMAP_SAMPLE'];

describe.runIf(sample !== undefined)('.mmap import, against a real file', () => {
  it('imports it cleanly and reports fidelity', () => {
    const bytes = new Uint8Array(readFileSync(sample!));
    const { document, fidelity, warnings } = importMmap(bytes, { now: NOW });

    // eslint-disable-next-line no-console
    console.log(`\n${describeFidelity(fidelity)}\n`);
    for (const warning of warnings) console.log(`  warning: ${warning}`); // eslint-disable-line no-console

    expect(document.topics.length).toBeGreaterThan(1);
    expect(findViolations(document)).toEqual([]);
    const validation = validateDocument(JSON.parse(serialiseDocument(document)));
    if (!validation.ok)
      throw new Error(JSON.stringify(validation.errors.slice(0, 5), null, 2));
  });
});
