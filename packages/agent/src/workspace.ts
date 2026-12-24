/**
 * One agent's session on one map: what the agent toolset reads and writes.
 *
 * The map's folder is shared with whoever else saves it - the open app above
 * all (ADR-0021) - so every call first takes in what others saved, and every
 * write is saved at once, under the agent's own merge state.
 *
 * Every write obeys ADR-0012's rules here, below the tools, so no tool can
 * forget one:
 *
 * 1. `baseRev`: a write is refused, with the current rev and what changed,
 *    when a topic it touches changed since the agent last looked - not merged.
 * 2. Idempotency: a key seen before returns what it returned then.
 * 3. One batch: every operation applies, or none does.
 * 4. No geometry: the tools have no way to say where or how big.
 * 5. Provenance from the identity the server was started with, never from
 *    the payload.
 *
 * And one more, since ADR-0032: an agent started to WRITE changes the map
 * only while the person allows that for this map - asked of whoever started
 * it, before every write, and a no when there is nobody to ask.
 *
 * An agent started to SUGGEST writes the same way, and its writes are held
 * as a proposal instead of made (ADR-0026): the same checks, the same plan,
 * one `propose` where a writer's edits would be. It sees the map as it is,
 * and writes against its draft - the map with its own waiting parts in - so
 * it can add under a topic it proposed a moment ago.
 */
import {
  apply,
  createdBy,
  pendingParts,
  planChange,
  proposalIdFromBytes,
  relationIdFromBytes,
  topicIdFromBytes,
  unreviewed,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type Operation,
  type PlainDate,
  type PlannedChange,
  type Proposal,
  type ProposalId,
  type ProposedChange,
  type RelationId,
  type TopicId,
} from '@mapora/core';
import type { FileStore } from '@mapora/persist';
import { changesBetween, topicsIn, type Changes } from './changes.ts';
import type { KnownMap, MapList } from './known.ts';
import { walkLinked, type Linked, type MapReader } from './linked.ts';
import type { ProjectFiles } from './sources.ts';
import { SharedMap } from './shared-map.ts';

/**
 * `suggest`: its writes are held as proposals for a person to accept or reject.
 * `write`: written directly, and refused where the person has not allowed it.
 * `as-allowed`: the map decides, write by write - written directly where the
 * person allowed agents to change it, held as a proposal everywhere else
 * (ADR-0033).
 */
export type AgentLevel = 'read' | 'suggest' | 'write' | 'as-allowed';

/** Who the agent is and what it may do - set by the person who started it, never by a map. */
export interface AgentIdentity {
  /** `agent:<name>`, as every change it makes is stamped. */
  readonly actor: ActorRef;
  /** This run of it: what rolling back the session undoes. */
  readonly session: string;
  readonly level: AgentLevel;
  /**
   * For `write` and `as-allowed`: has the person allowed agents to change
   * this map directly? Asked before every write, so taking it back stops a
   * running agent - a writing one is refused, one `as-allowed` suggests from
   * then on. Without it neither writes directly: writing straight into a map
   * is never what an agent gets by default (ADR-0032, ADR-0033).
   */
  readonly mayWriteDirectly?: (map: MaporaDocument) => boolean | Promise<boolean>;
  /** Most writes in any minute - rule 8's rate limit. Default 120. */
  readonly writesPerMinute?: number;
}

/** What a writing agent is told when the person has not allowed direct writes to this map. */
export const DIRECT_NOT_ALLOWED =
  'the person has not allowed agents to change this map directly, or has taken that back - nothing was written. ' +
  'It is their decision, made at their own keyboard: tell them, and do not look for another way to write. ' +
  'Started to suggest, you can propose the same changes for them to accept or reject.';

/** What an agent `as-allowed` is told when it would undo direct edits the person no longer allows. */
export const UNDO_NOT_ALLOWED =
  'the person has taken back direct changes to this map, and undoing yours would be one - nothing was undone. ' +
  'Tell them what you changed: they can undo it in the app.';

/** Can an agent at this level have its changes held as proposals? */
export function mayPropose(level: AgentLevel): boolean {
  return level === 'suggest' || level === 'as-allowed';
}

/** Writes a minute when the person starting the agent named no limit. */
export const DEFAULT_WRITES_PER_MINUTE = 120;

export type WriteFailure =
  | 'read-only'
  | 'not-allowed'
  | 'rate-limited'
  | 'key-reused'
  | 'unknown-rev'
  | 'stale'
  | 'refused'
  | 'nothing-to-undo';

export type WriteResult =
  | {
      readonly ok: true;
      readonly rev: string;
      /** True when the key had been used before: this is what that call returned. */
      readonly repeated: boolean;
      readonly created?: readonly TopicId[];
      /** Suggesting: the proposal it was held as, and how many parts. */
      readonly proposal?: ProposalId;
      readonly parts?: number;
      /** Suggesting, rolling back: how many waiting parts were withdrawn. */
      readonly withdrawn?: number;
      /** Written directly: what the map records it as. */
      readonly written?: ProposalId;
      /** Rolling back: how many of this session's direct changes were undone. */
      readonly undone?: number;
      /** And how many stay, because someone changed them since. */
      readonly stays?: number;
    }
  | {
      readonly ok: false;
      readonly code: WriteFailure;
      readonly message: string;
      readonly rev: string;
      /** For `stale`: what changed since `baseRev`, so the agent can look again. */
      readonly changes?: Changes;
    };

/**
 * What a write tool asks for, read against the map as it is when the write
 * runs: changes, each one a part a person could accept alone.
 */
export type Planned =
  | { readonly changes: readonly ProposedChange[] }
  | { readonly refused: string }
  /** Undo everything this session did - its own edits only, as new edits. */
  | { readonly rollback: true };

export function mintTopicId(): TopicId {
  return topicIdFromBytes(crypto.getRandomValues(new Uint8Array(16)));
}

export function mintRelationId(): RelationId {
  return relationIdFromBytes(crypto.getRandomValues(new Uint8Array(16)));
}

export function mintProposalId(): ProposalId {
  return proposalIdFromBytes(crypto.getRandomValues(new Uint8Array(16)));
}

export class AgentWorkspace {
  readonly identity: AgentIdentity;
  readonly #map: SharedMap;
  readonly #now: () => Instant;
  readonly #keys = new Map<
    string,
    { readonly payload: string; readonly result: WriteResult }
  >();
  /** When the writes of the last minute were made, in milliseconds. */
  #recent: number[] = [];
  /** The draft, and the map it was made from: made again when the map changes. */
  #draft: { readonly of: MaporaDocument; readonly doc: MaporaDocument } | undefined;

  /** The files of the project this map is about, where there is one. */
  readonly files: ProjectFiles | undefined;
  /** Reads the maps this one links to, as far as the person allowed it. */
  readonly #reader: MapReader | undefined;
  /** The maps the person lets it know of. */
  readonly #known: MapList | undefined;

  private constructor(
    identity: AgentIdentity,
    map: SharedMap,
    now: () => Instant,
    files: ProjectFiles | undefined,
    reader: MapReader | undefined,
    known: MapList | undefined,
  ) {
    this.#known = known;
    this.#reader = reader;
    this.identity = identity;
    this.files = files;
    this.#map = map;
    this.#now = now;
  }

  /**
   * Open the map in `store` for `identity`. The store is the only map it can
   * write to; `files`, the project's files it may ask about, and `reader`, the
   * maps it may read through links, and `known`, those it may know of, if there
   * are any.
   */
  static async open(
    store: FileStore,
    identity: AgentIdentity,
    now: () => Instant = () => new Date().toISOString() as Instant,
    files?: ProjectFiles,
    reader?: (map: MaporaDocument) => MapReader,
    known?: (map: MaporaDocument) => MapList,
  ): Promise<AgentWorkspace> {
    const map = await SharedMap.open(store);
    return new AgentWorkspace(
      identity,
      map,
      now,
      files,
      reader?.(map.document),
      known?.(map.document),
    );
  }

  /** The instant now, by the workspace's clock. */
  get now(): Instant {
    return this.#now();
  }

  get document(): MaporaDocument {
    return this.#map.document;
  }

  /** How the person lets it know of more maps. */
  get howToListMaps(): string | undefined {
    return this.#known?.how;
  }

  /** The maps it may know of and link to, as the person's list is now. */
  async knownMaps(): Promise<{
    readonly maps: readonly KnownMap[];
    readonly gone: number;
  }> {
    return this.#known === undefined ? { maps: [], gone: 0 } : this.#known.read();
  }

  /** How the person lets it read more of the maps this one links to. */
  get howToAllowLinked(): string | undefined {
    return this.#reader?.how;
  }

  /** The maps it may read through links, as they are saved now; the ones it may not, named. */
  async linked(): Promise<Linked> {
    return this.#reader === undefined
      ? { maps: [], closed: [], more: false }
      : walkLinked(this.document, this.#reader);
  }

  /** Today where this runs - the person's machine - by the workspace's clock. */
  get today(): PlainDate {
    const now = new Date(this.#now());
    const two = (n: number): string => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}` as PlainDate;
  }

  /**
   * The map with this agent's waiting parts in, as if accepted - what a
   * suggesting agent writes against. A part that no longer fits is left out.
   * For an agent that only reads or only writes directly, the map.
   */
  get draft(): MaporaDocument {
    const live = this.document;
    if (!this.mayPropose) return live;
    if (this.#draft?.of === live) return this.#draft.doc;
    let doc = live;
    for (const part of pendingParts(doc)) {
      if (part.by !== this.identity.actor) continue;
      const planned = planChange(doc, part.change);
      if ('refused' in planned) continue;
      const result = apply(doc, planned.operations, this.#ctx());
      if (result.ok) doc = result.document;
    }
    this.#draft = { of: live, doc };
    return doc;
  }

  /** Can this agent's writes be held as proposals - always, or where it may not write directly? */
  get mayPropose(): boolean {
    return mayPropose(this.identity.level);
  }

  /**
   * Would a write now go straight into the map? Asks the person's allowance,
   * as a write does: for an agent `as-allowed`, whether it writes or suggests.
   */
  async writesDirectly(): Promise<boolean> {
    const level = this.identity.level;
    if (level === 'read' || level === 'suggest') return false;
    return this.#mayWriteDirectly();
  }

  /** This agent's proposals, oldest first. */
  get proposals(): readonly (readonly [ProposalId, Proposal])[] {
    return Object.entries(this.document.proposals ?? {})
      .filter(([, p]) => p.by === this.identity.actor)
      .sort(([, p], [, q]) => (p.at < q.at ? -1 : p.at > q.at ? 1 : 0)) as [
      ProposalId,
      Proposal,
    ][];
  }

  /** How many of this agent's parts are waiting. */
  get waiting(): number {
    return pendingParts(this.document).filter((p) => p.by === this.identity.actor).length;
  }

  /** The map's revision now: hand it back as `baseRev`, or to `changesSince`. */
  get rev(): string {
    return this.#map.rev;
  }

  /** Take in what anyone else saved since the last look. */
  async refresh(): Promise<void> {
    await this.#map.refresh();
  }

  /**
   * What changed since `rev`, or `undefined` for a rev this map cannot go
   * back to - with how its own proposals' parts were settled meanwhile.
   */
  changesSince(rev: string): Changes | undefined {
    const before = this.#map.projectAt(rev);
    return before === undefined
      ? undefined
      : changesBetween(before, this.document, this.identity.actor);
  }

  /**
   * Run one write: `plan` builds the operations against the map as it is
   * once others' changes are in. `payload` is what the agent sent, to tell a
   * retry from a different write under the same key.
   */
  async write(
    write: { readonly baseRev: string; readonly key: string; readonly payload: unknown },
    plan: (doc: MaporaDocument) => Planned,
  ): Promise<WriteResult> {
    const failed = (
      code: WriteFailure,
      message: string,
      changes?: Changes,
    ): WriteResult => ({
      ok: false,
      code,
      message,
      rev: this.rev,
      ...(changes !== undefined ? { changes } : {}),
    });
    if (this.identity.level === 'read') {
      return failed('read-only', 'this agent was started to read, not to write');
    }
    // Before the key is looked at: a write refused here is welcome later,
    // and one made earlier is not replayed once the person has said no.
    // As allowed, the same question decides whether it writes or suggests.
    const direct = await this.writesDirectly();
    if (this.identity.level === 'write' && !direct) {
      return failed('not-allowed', DIRECT_NOT_ALLOWED);
    }
    const payload = JSON.stringify(write.payload);
    const seen = this.#keys.get(write.key);
    if (seen !== undefined) {
      if (seen.payload !== payload) {
        return failed(
          'key-reused',
          `key ${JSON.stringify(write.key)} was used for a different write`,
        );
      }
      return seen.result.ok ? { ...seen.result, repeated: true } : seen.result;
    }

    // Not kept under the key: the same write, later, is welcome.
    const at = Date.parse(this.#now());
    this.#recent = this.#recent.filter((t) => at - t < 60_000);
    const limit = this.identity.writesPerMinute ?? DEFAULT_WRITES_PER_MINUTE;
    if (this.#recent.length >= limit) {
      return failed(
        'rate-limited',
        `more than ${limit} writes in a minute - nothing was written; wait, then try again`,
      );
    }
    this.#recent.push(at);

    await this.refresh();
    const result = await this.#apply(write.baseRev, plan, failed, direct);
    this.#keys.set(write.key, { payload, result });
    return result;
  }

  /**
   * Undo everything this session has done, as one write - and keep what
   * others did since. Suggesting: withdraw its parts still waiting.
   */
  async rollback(key: string): Promise<WriteResult> {
    return this.write({ baseRev: this.rev, key, payload: { rollback: true } }, () => ({
      rollback: true,
    }));
  }

  async #apply(
    baseRev: string,
    plan: (doc: MaporaDocument) => Planned,
    failed: (code: WriteFailure, message: string, changes?: Changes) => WriteResult,
    direct: boolean,
  ): Promise<WriteResult> {
    const changes = this.changesSince(baseRev);
    if (changes === undefined) {
      return failed(
        'unknown-rev',
        'baseRev is not a revision of this map: read it again and use the rev you are given',
      );
    }
    const suggests = !direct;
    // Written directly, against the map itself: a waiting part is not in it.
    const base = suggests ? this.draft : this.document;
    const planned = plan(base);
    if ('refused' in planned) return failed('refused', planned.refused);
    const ctx = this.#ctx();
    if ('rollback' in planned) return this.#rollback(ctx, failed, direct);

    // Every part, against the map it is written to: a suggesting agent's
    // draft, so a part may build on one of its own still waiting.
    const plans: PlannedChange[] = [];
    for (const change of planned.changes) {
      const one = planChange(base, change);
      if ('refused' in one) return failed('refused', one.refused);
      plans.push(one);
    }
    // Its own changes do not make a write stale: anyone else's to what it touches do.
    const theirs: Changes = {
      topics: changes.topics.filter((c) => c.by !== this.identity.actor),
      relations: changes.relations,
      settled: [],
    };
    const changed = topicsIn(theirs);
    const clash = [...new Set(plans.flatMap((p) => p.touched))].filter((id) =>
      changed.has(id),
    );
    if (clash.length > 0) {
      return failed(
        'stale',
        `${clash.length} topic${clash.length === 1 ? '' : 's'} this changes ${clash.length === 1 ? 'was' : 'were'} changed by someone else since baseRev - nothing was written; look at the changes and try again with the new rev`,
        theirs,
      );
    }

    const proposal = suggests ? mintProposalId() : undefined;
    // Straight in, and recorded with what it replaced, for the person to review (ADR-0036).
    const write = suggests ? undefined : mintProposalId();
    const operations: readonly Operation[] =
      proposal !== undefined
        ? [{ op: 'propose', id: proposal, changes: planned.changes }]
        : [{ op: 'write', id: write!, changes: planned.changes }];
    const result = apply(this.document, operations, ctx);
    if (!result.ok) return failed('refused', result.error.message);
    await this.#commit(result.document);
    const created = planned.changes.flatMap(createdBy);
    return {
      ok: true,
      rev: this.rev,
      repeated: false,
      ...(created.length > 0 ? { created } : {}),
      parts: planned.changes.length,
      ...(proposal !== undefined ? { proposal } : { written: write! }),
    };
  }

  async #rollback(
    ctx: OpContext,
    failed: (code: WriteFailure, message: string) => WriteResult,
    direct: boolean,
  ): Promise<WriteResult> {
    let doc = this.document;
    // Its parts still waiting, withdrawn; what a person accepted stays theirs.
    const mine = this.mayPropose
      ? pendingParts(doc).filter(
          (p) =>
            p.by === this.identity.actor &&
            doc.proposals?.[p.proposal]?.session === this.identity.session,
        )
      : [];
    if (mine.length > 0) {
      const byProposal = new Map<string, number[]>();
      for (const p of mine)
        byProposal.set(p.proposal, [...(byProposal.get(p.proposal) ?? []), p.part]);
      const result = apply(
        doc,
        [...byProposal].map(([id, parts]): Operation => ({
          op: 'settle',
          id: id as ProposalId,
          parts,
          outcome: 'withdrawn',
        })),
        ctx,
      );
      if (!result.ok) return failed('refused', result.error.message);
      doc = result.document;
    }
    // The session's own edits, reverted as new edits; anyone else's stay.
    // Undoing is writing directly: only while the person allows that.
    // From the map's own record of them, so what a person undid or kept is left alone.
    const wrote = unreviewed(doc).filter(
      (w) => w.by === this.identity.actor && w.session === this.identity.session,
    );
    let undone = 0;
    if (direct && wrote.length > 0) {
      const byWrite = new Map<ProposalId, number[]>();
      for (const w of wrote)
        byWrite.set(w.proposal as ProposalId, [
          ...(byWrite.get(w.proposal as ProposalId) ?? []),
          w.part,
        ]);
      const refs = [...byWrite].reverse().map(([id, parts]) => ({ id, parts }));
      const result = apply(
        doc,
        [{ op: 'review', refs, outcome: 'undone', whatCanBe: true }],
        ctx,
      );
      if (result.ok) {
        doc = result.document;
        const left = unreviewed(doc).filter((w) =>
          byWrite.has(w.proposal as ProposalId),
        ).length;
        undone = wrote.length - left;
      } else if (mine.length === 0) {
        return failed('nothing-to-undo', result.error.message);
      }
    }
    if (mine.length === 0 && undone === 0) {
      if (wrote.length > 0 && !direct) return failed('not-allowed', UNDO_NOT_ALLOWED);
      return failed(
        'nothing-to-undo',
        this.identity.level === 'suggest'
          ? 'none of your parts from this session is waiting'
          : 'none of your parts from this session is waiting, and none of your direct changes is left to undo',
      );
    }
    await this.#commit(doc);
    return {
      ok: true,
      rev: this.rev,
      repeated: false,
      ...(this.mayPropose ? { withdrawn: mine.length } : {}),
      ...(undone > 0 ? { undone, stays: wrote.length - undone } : {}),
    };
  }

  /** Anything but a plain yes is a no - a check that throws included. */
  async #mayWriteDirectly(): Promise<boolean> {
    try {
      return (await this.identity.mayWriteDirectly?.(this.document)) === true;
    } catch {
      return false;
    }
  }

  /** Into the merge state, and saved at once under this agent's own file. */
  async #commit(next: MaporaDocument): Promise<void> {
    await this.#map.commit(next);
  }

  #ctx(): OpContext {
    return {
      actor: this.identity.actor,
      at: this.#now(),
      session: this.identity.session,
    };
  }
}
