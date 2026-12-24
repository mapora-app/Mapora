/**
 * Making a map, and saving one so that it is known to be good: for the
 * commands that write a map and for the agent server, which makes one when
 * its person asks (ADR-0034). Everything here throws what went wrong rather
 * than ending the process - the server has to answer, not stop.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  documentIdFromBytes,
  findViolations,
  orderKeyAt,
  serialiseDocument,
  topicIdFromBytes,
  type ActorRef,
  type Instant,
  type MaporaDocument,
} from '@mapora/core';
import { loroFactory, randomPeer } from '@mapora/crdt';
import { SharedContainer, openContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import { validateDocument } from '@mapora/schema/validate';

function refuse(message: string): never {
  throw new Error(message);
}

/** Everything that must hold of a document before we are willing to save it. */
export function check(document: MaporaDocument, what: string): void {
  const violations = findViolations(document);
  if (violations.length > 0) {
    refuse(
      `${what} violates ${violations.length} invariant(s):\n` +
        violations
          .slice(0, 5)
          .map((v) => `  [${v.invariant}] ${v.detail}`)
          .join('\n'),
    );
  }
  const validation = validateDocument(JSON.parse(serialiseDocument(document)));
  if (!validation.ok) {
    refuse(
      `${what} does not match format v0:\n` +
        validation.errors
          .slice(0, 5)
          .map((e) => `  ${e.path}: ${e.message}`)
          .join('\n'),
    );
  }
}

/**
 * Save, then REOPEN AND COMPARE.
 *
 * A save that was never read back is a save nobody has verified, and the whole
 * point of the container's commit protocol is that reopening gives you exactly
 * what you wrote. Checking it here costs milliseconds.
 */
export async function saveAndVerify(
  document: MaporaDocument,
  target: string,
  quiet: boolean,
): Promise<void> {
  const store = new NodeFileStore(target);
  // Merge state seeded here, once, so every writer that opens this map - the
  // app, an agent - joins one history. Two seeding it separately from
  // document.json could never be merged (ADR-0021). What was in the folder
  // before is replaced, as an import always has: nothing of it is taken in.
  const replica = loroFactory.fromDocument(randomPeer(), document);
  const { meta } = await new SharedContainer(store, {
    name: replica.peer,
    current: () => ({ document, crdtState: replica.exportSnapshot() }),
    absorb: () => undefined,
  }).save();

  const reopened = await openContainer(store);
  const written = serialiseDocument(document);
  const read = serialiseDocument(reopened.document);
  if (written !== read) {
    refuse(`the container did not reopen identically - ${target} is not trustworthy`);
  }
  if (reopened.externallyEdited) {
    refuse(`meta.json and document.json disagree in ${target}`);
  }

  if (!quiet) {
    process.stdout.write(
      `\nwrote ${target}\n` +
        `  generation ${meta.generation}, sha256 ${meta.documentSha256.slice(0, 16)}...\n` +
        `  reopened and verified byte-identical\n` +
        `  merge state ${meta.crdtState ?? '(none)'}: the app and an agent can both open it\n`,
    );
  }
}

/**
 * A map of one topic, named after its folder, made at `root` with its merge
 * state seeded. Only where there is nothing at all, not even an empty folder,
 * so no map is ever made over something else. Its
 * id is new, so agents may only suggest changes to it, even where a map they
 * could change directly used to be (ADR-0032). Returns that id.
 */
export async function makeMap(
  root: string,
  actor: ActorRef,
  at: Instant,
): Promise<string> {
  const name = /^(.+)\.mapora$/i.exec(basename(root))?.[1];
  if (name === undefined)
    refuse(`no map at ${root} - to make one, name the folder <name>.mapora`);
  const there = lstatSync(root, { throwIfNoEntry: false });
  if (there !== undefined) {
    if (!there.isDirectory()) refuse(`${root} is there already, and is not a folder`);
    if (existsSync(join(root, 'document.json')))
      refuse(`${root} is a map already - it was left as it is`);
    refuse(
      readdirSync(root).length > 0
        ? `${root} is not a map and is not empty`
        : `${root} is there already, though empty: a map may be on its way into it. If not, remove it first`,
    );
  }
  // A plain mkdir of the map's own folder: of two programs making the same
  // map at once only one can succeed, so neither writes into the other's.
  mkdirSync(dirname(root), { recursive: true });
  try {
    mkdirSync(root);
  } catch (error) {
    refuse(
      (error as { code?: string }).code === 'EEXIST'
        ? `${root} was made by something else just now - it was left as it is`
        : `${root} could not be made: ${String(error)}`,
    );
  }
  const random = () => crypto.getRandomValues(new Uint8Array(16));
  const centre = topicIdFromBytes(random());
  const document: MaporaDocument = {
    formatVersion: '0.1.0',
    id: documentIdFromBytes(random()),
    root: centre,
    topics: [
      {
        id: centre,
        parent: null,
        order: orderKeyAt(0),
        text: [{ t: name }],
        type: 'topic',
        provenance: { createdBy: actor, createdAt: at, changedBy: actor, changedAt: at },
      },
    ],
  };
  check(document, 'the new map');
  await saveAndVerify(document, root, true);
  return document.id;
}
