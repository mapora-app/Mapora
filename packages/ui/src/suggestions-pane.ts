/**
 * The suggestions pane: agents' proposals waiting for a person, beside the
 * map (ADR-0026). Each part says what it would do, with Accept and Reject;
 * a proposal's parts, or everything waiting, can be settled at once. Choosing
 * a part shows it on the map - a topic it adds is drawn there, pale and
 * dashed, until accepted.
 *
 * Three ways to settle a part, each one `view.run`: one undo step, saved and
 * merged like any edit, which is how the agent learns how it went.
 *
 * - its buttons here, or Accept all / Reject all;
 * - from the keys, in the list: ↑ and ↓ go through the parts, showing each
 *   on the map, Enter accepts and Delete rejects, and the next part comes up;
 * - on the map: a topic with a part waiting, selected, has a small bar
 *   beside it with ✓ and ✕ - the pane need not be open (ADR-0033).
 *
 * And the person's say over the map, where the host can keep it: a switch
 * that lets agents change this map directly, in place of suggesting
 * (ADR-0033). The host does the asking - in the desktop app, a dialog of
 * Windows' own - so nothing drawn in the page can turn it on.
 *
 * Under the parts waiting, what agents changed directly, to keep or undo one
 * by one, a write at a time, or all at once (ADR-0036). Undoing is one step
 * too, so Ctrl+Z brings the change back.
 *
 * What an agent wrote is shown as text and nothing else - names with their
 * invisible characters made visible - and says which agent wrote it.
 */
import {
  unreviewed,
  type MaporaDocument,
  type Operation,
  type PartRef,
  type TopicId,
  type WrittenOutcome,
} from '@mapora/core';
import {
  acceptOperations,
  alsoSettled,
  inListOrder,
  rejectOperations,
  suggestionFor,
  suggestionsAt,
  type Suggestion,
  type Suggestions,
} from './suggestions.ts';
import { reviewOperations, writtenRows, type WrittenRow } from './written.ts';

/** What the pane needs of the map view. */
export interface SuggestionsView {
  readonly document: MaporaDocument;
  readonly suggestions: Suggestions;
  readonly selected: TopicId | undefined;
  /** A name or label is being typed into: the bar on the map keeps out of the way. */
  readonly editing?: unknown;
  readonly linking?: boolean;
  run(operations: readonly Operation[]): boolean;
  goTo(id: TopicId): void;
  focus(): void;
  /** Where a topic is in the window, if it is on screen - for the bar beside it. */
  topicOnScreen?(id: TopicId):
    | {
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
      }
    | undefined;
}

/** What the person's own list says about the open map (ADR-0032). */
export interface DirectWrites {
  /** Agents may change this map directly. */
  readonly allowed: boolean;
  /** Since when, as the list has it. */
  readonly since?: string | null;
  /** Why the list could not be read: nothing is allowed then. */
  readonly problem?: string | null;
}

/**
 * The host's side of the switch. Each resolves with what the list says
 * afterwards, or `undefined` when the open map has no folder yet.
 */
export interface DirectWriteSwitch {
  read(): Promise<DirectWrites | undefined>;
  /** Asks the person, the host's own way, before anything is allowed. */
  allow(): Promise<DirectWrites | undefined>;
  suggestOnly(): Promise<DirectWrites | undefined>;
}

export interface SuggestionsPaneOptions {
  /** Told, in a sentence, when parts arrive while the pane is hidden. */
  readonly onArrived?: (text: string) => void;
  /** Where the host can keep the person's say over a map: the desktop app. */
  readonly direct?: DirectWriteSwitch;
  /** Told when the switch could not be read or set. */
  readonly onProblem?: (text: string) => void;
}

const SHOWN_KEY = 'mapora.suggestions';

function remembered(): boolean {
  try {
    return localStorage.getItem(SHOWN_KEY) === 'shown';
  } catch {
    return false; // blocked storage: hidden, for this window
  }
}

function remember(shown: boolean): void {
  try {
    localStorage.setItem(SHOWN_KEY, shown ? 'shown' : 'hidden');
  } catch {
    // remembered for this window only
  }
}

function button(text: string, title: string, className?: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.title = title;
  if (className !== undefined) b.className = className;
  return b;
}

/** "agent:claude" as "claude"; anything else as it is. */
const agentName = (actor: string) =>
  actor.startsWith('agent:') ? actor.slice(6) : actor;

/** When it was proposed: the time today, the day and time before. */
function when(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`;
}

const same = (a: PartRef, b: PartRef | undefined) =>
  b !== undefined && a.proposal === b.proposal && a.part === b.part;
const refKey = (r: PartRef) => `${r.proposal}/${r.part}`;
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

export class SuggestionsPane {
  readonly #root: HTMLElement;
  readonly #view: SuggestionsView;
  readonly #count = document.createElement('span');
  readonly #bulk = document.createElement('div');
  readonly #say = document.createElement('div');
  readonly #list = document.createElement('div');
  readonly #written = document.createElement('div');
  readonly #close = button('✕', 'Hide the suggestions');
  /** The bar beside a selected topic with a part waiting. */
  readonly #bar = document.createElement('div');
  readonly #options: SuggestionsPaneOptions;
  #shownDoc: MaporaDocument | undefined;
  #shownSelection: TopicId | undefined;
  /** Parts waiting when last looked: more since is something arriving to say. */
  #known = 0;
  /** The part the keys act on, in the list. */
  #cursor: PartRef | undefined;
  /** The parts as listed, top to bottom. */
  #order: Suggestion[] = [];
  /** What the bar was last drawn for, so it is built again only when that changes. */
  #barFor: string | undefined;
  #direct: DirectWrites | undefined;
  #directBusy = false;

  constructor(
    root: HTMLElement,
    view: SuggestionsView,
    options: SuggestionsPaneOptions | ((text: string) => void) = {},
  ) {
    this.#root = root;
    this.#view = view;
    this.#options = typeof options === 'function' ? { onArrived: options } : options;
    root.setAttribute('aria-label', 'Suggestions');
    const head = document.createElement('div');
    head.className = 'suggestions-head';
    const title = document.createElement('h2');
    title.className = 'suggestions-title';
    title.textContent = 'Suggestions';
    this.#count.className = 'suggestions-count';
    title.append(' ', this.#count);
    this.#close.setAttribute('aria-label', 'Hide the suggestions');
    this.#close.addEventListener('click', () => {
      this.visible = false;
      this.#view.focus();
    });
    head.append(title, this.#close);
    this.#say.className = 'suggestions-say';
    this.#bulk.className = 'suggestions-bulk';
    // Beside the list and not in it: its keys, Delete among them, are for parts waiting.
    const scroll = document.createElement('div');
    scroll.className = 'suggestions-list';
    scroll.append(this.#list, this.#written);
    root.replaceChildren(head, this.#say, this.#bulk, scroll);
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      this.#view.focus();
    });
    this.#list.addEventListener('keydown', (event) => this.#key(event));
    this.#bar.className = 'suggestion-bar';
    this.#bar.hidden = true;
    this.#bar.setAttribute('role', 'group');
    // Pressing a button there must not take the map's selection away first.
    this.#bar.addEventListener('mousedown', (event) => event.preventDefault());
    document.body.append(this.#bar);
    this.#root.hidden = !remembered();
    this.#renderSay();
  }

  get visible(): boolean {
    return !this.#root.hidden;
  }

  set visible(visible: boolean) {
    this.#root.hidden = !visible;
    remember(visible);
    if (visible) {
      this.update(true);
      void this.refreshDirect();
    }
  }

  /** Parts waiting. */
  get count(): number {
    return this.#view.suggestions.list.length;
  }

  /** Whether agents may change the open map directly, as last read - `undefined` where it is not known. */
  get direct(): DirectWrites | undefined {
    return this.#direct;
  }

  /**
   * Read the person's say over the open map again. Hosts call this when a
   * map is opened or saved somewhere new, and when the window comes back -
   * the command line may have changed it meanwhile.
   */
  async refreshDirect(): Promise<void> {
    const host = this.#options.direct;
    if (host === undefined) return;
    try {
      this.#direct = await host.read();
    } catch {
      this.#direct = undefined;
    }
    this.#renderSay();
  }

  /** Show what is waiting. Hosts call this on every status; it returns at once when nothing changed. */
  update(force = false): void {
    this.#placeBar();
    const doc = this.#view.document;
    const selected = this.#view.selected;
    if (!force && doc === this.#shownDoc && selected === this.#shownSelection) return;
    this.#announce();
    if (this.#root.hidden) return;
    this.#shownDoc = doc;
    this.#shownSelection = selected;
    const suggestions = this.#view.suggestions;
    const hadFocus = this.#list.contains(document.activeElement);
    this.#count.textContent =
      suggestions.list.length > 0 ? String(suggestions.list.length) : '';
    this.#renderBulk(suggestions);
    const written = this.#renderWritten(doc);
    if (suggestions.list.length === 0) {
      this.#order = [];
      this.#cursor = undefined;
      if (written) {
        this.#list.replaceChildren();
        if (hadFocus) this.#view.focus();
        return;
      }
      const empty = document.createElement('p');
      empty.className = 'suggestions-empty';
      empty.textContent =
        this.#direct?.allowed === true
          ? 'Nothing to review. Agents change this map directly; what they change is listed here, for you to keep or undo.'
          : 'Nothing waiting. An agent working on this map - started with mapora mcp - proposes its changes here, for you to accept or reject one by one.';
      this.#list.replaceChildren(empty);
      if (hadFocus) this.#view.focus();
      return;
    }
    const groups = inListOrder(suggestions);
    this.#order = groups.flat();
    // The keys follow the map: a topic selected there with parts waiting
    // brings the first of them up - unless they are on one of its parts already.
    const here = suggestionsAt(suggestions, selected);
    if (here.length > 0 && !here.some((s) => same(s, this.#cursor)))
      this.#cursor = here[0];
    if (!this.#order.some((s) => same(s, this.#cursor))) this.#cursor = this.#order[0];
    const current =
      here.find((s) => same(s, this.#cursor)) ?? suggestionFor(suggestions, selected);
    this.#list.replaceChildren(
      ...groups.map((parts) => this.#group(suggestions, parts, current)),
    );
    if (hadFocus) this.#focusCursor();
  }

  /** Say so when an agent's parts arrive - an agent's save taken in, a map opened - and the pane is shut. */
  #announce(): void {
    const list = this.#view.suggestions.list;
    const arrived = list.length - this.#known;
    this.#known = list.length;
    if (arrived <= 0 || !this.#root.hidden) return;
    const from = [...new Set(list.slice(-arrived).map((s) => agentName(s.by)))].join(
      ' and ',
    );
    this.#options.onArrived?.(
      `${from} suggests ${arrived === 1 ? 'a change' : `${arrived} changes`} to this map - Suggestions in the toolbar, or Alt+S, to accept or reject ${arrived === 1 ? 'it' : 'them'}.`,
    );
  }

  // ---- the person's say over the map ----

  #renderSay(): void {
    const host = this.#options.direct;
    if (host === undefined) {
      const note = document.createElement('p');
      note.className = 'suggestions-direct-note';
      note.textContent =
        'Agents suggest their changes here. To let them change a map directly instead, switch it on in the desktop app, or run mapora agents <map> --allow-direct in a terminal.';
      this.#say.replaceChildren(note);
      return;
    }
    const state = this.#direct;
    const label = document.createElement('label');
    label.className = 'suggestions-direct';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.setAttribute('role', 'switch');
    toggle.checked = state?.allowed === true;
    toggle.disabled =
      this.#directBusy ||
      state === undefined ||
      (state.problem != null && !toggle.checked);
    toggle.addEventListener('change', () => void this.#setDirect(toggle.checked));
    const text = document.createElement('span');
    text.className = 'suggestions-direct-text';
    const name = document.createElement('span');
    name.className = 'suggestions-direct-name';
    name.textContent = 'Agents change this map directly';
    const detail = document.createElement('span');
    detail.className = 'suggestions-direct-detail';
    detail.textContent =
      state === undefined
        ? 'Save the map first: it is allowed for a map in its folder.'
        : state.problem != null
          ? `Agents can only suggest: the list of maps they may change could not be read. ${state.problem}`
          : state.allowed
            ? `On${state.since ? ` since ${new Date(state.since).toLocaleDateString()}` : ''}: an agent's changes go straight in, and are listed here to keep or undo. Off, they wait here for you first.`
            : 'Off: an agent suggests, and its changes wait here for you. On, they go straight in.';
    text.append(name, detail);
    label.append(toggle, text);
    this.#say.replaceChildren(label);
  }

  async #setDirect(allow: boolean): Promise<void> {
    const host = this.#options.direct;
    if (host === undefined || this.#directBusy) return;
    this.#directBusy = true;
    this.#renderSay();
    try {
      this.#direct = await (allow ? host.allow() : host.suggestOnly());
    } catch (error) {
      this.#options.onProblem?.(
        `Could not change what agents may do to this map: ${String(error)}`,
      );
    } finally {
      this.#directBusy = false;
      this.#renderSay();
      this.update(true);
    }
  }

  // ---- the list ----

  #renderBulk(suggestions: Suggestions): void {
    if (suggestions.list.length < 2) {
      this.#bulk.replaceChildren();
      return;
    }
    const n = suggestions.list.length;
    const all = button(
      '✓ Accept all',
      `Accept every waiting part that can be made now - ${plural(n, 'part')}, one step`,
      'suggestion-everything',
    );
    const none = button(
      '✕ Reject all',
      `Reject all ${plural(n, 'waiting part')} - one step`,
      'suggestion-everything',
    );
    const accept = acceptOperations(suggestions, suggestions.list);
    all.disabled = accept.length === 0;
    all.addEventListener('click', () => this.#settle(accept));
    none.addEventListener('click', () =>
      this.#settle(rejectOperations(suggestions, suggestions.list)),
    );
    const hint = document.createElement('span');
    hint.className = 'suggestions-keys';
    hint.textContent = '↑↓ Enter Del';
    hint.title =
      'In the list: ↑ and ↓ go through the parts, Enter accepts one, Delete rejects it';
    this.#bulk.replaceChildren(all, none, hint);
  }

  #group(
    suggestions: Suggestions,
    parts: readonly Suggestion[],
    current: Suggestion | undefined,
  ): HTMLElement {
    const first = parts[0]!;
    const section = document.createElement('section');
    section.className = 'suggestion-group';
    const head = document.createElement('div');
    head.className = 'suggestion-from';
    const who = document.createElement('span');
    who.className = 'suggestion-who';
    who.textContent = agentName(first.by);
    who.title = `Proposed by ${first.by}`;
    const at = document.createElement('span');
    at.className = 'suggestion-when';
    at.textContent = when(first.at);
    head.append(who, at);
    if (parts.length > 1) {
      const all = button(
        'Accept all',
        'Accept every part of this that can be made now',
        'suggestion-all',
      );
      const none = button('Reject all', 'Reject every part of this', 'suggestion-all');
      all.addEventListener('click', () =>
        this.#settle(acceptOperations(suggestions, parts)),
      );
      none.addEventListener('click', () =>
        this.#settle(rejectOperations(suggestions, parts)),
      );
      all.disabled = acceptOperations(suggestions, parts).length === 0;
      head.append(all, none);
    }
    const list = document.createElement('ol');
    list.className = 'suggestion-parts';
    list.append(
      ...parts.map((part) => this.#part(suggestions, part, same(part, current))),
    );
    section.append(head, list);
    return section;
  }

  #part(suggestions: Suggestions, part: Suggestion, isCurrent: boolean): HTMLElement {
    const item = document.createElement('li');
    item.className = 'suggestion';
    item.dataset['part'] = refKey(part);
    // One stop for Tab: the part the keys are on.
    item.tabIndex = same(part, this.#cursor) ? 0 : -1;
    if (isCurrent) item.setAttribute('aria-current', 'true');
    item.addEventListener('focus', () => {
      this.#cursor = part;
    });
    const text = button(part.text, 'Show it on the map', 'suggestion-text');
    text.tabIndex = -1;
    text.addEventListener('click', () => {
      this.#cursor = part;
      this.#view.goTo(part.target);
      this.#focusCursor();
    });
    item.append(text);
    if (part.problem !== undefined) {
      const problem = document.createElement('div');
      problem.className = 'suggestion-problem';
      problem.textContent = `Cannot be made now: ${part.problem}.`;
      item.append(problem);
    }
    const actions = document.createElement('div');
    actions.className = 'suggestion-actions';
    const needs = alsoSettled(suggestions, part, 'accepted');
    const dependents = alsoSettled(suggestions, part, 'rejected');
    const accept = button(
      '✓ Accept',
      needs > 0
        ? `Accept - with the ${needs === 1 ? 'part' : `${needs} parts`} it needs first`
        : 'Accept: make this change (Enter)',
      'suggestion-accept',
    );
    const reject = button(
      '✕ Reject',
      dependents > 0
        ? `Reject - and the ${dependents === 1 ? 'part' : `${dependents} parts`} that need it`
        : 'Reject: leave the map as it is (Delete)',
      'suggestion-reject',
    );
    accept.tabIndex = -1;
    reject.tabIndex = -1;
    accept.disabled = acceptOperations(suggestions, [part]).length === 0;
    accept.addEventListener('click', () => this.#settleAt(part, 'accepted'));
    reject.addEventListener('click', () => this.#settleAt(part, 'rejected'));
    actions.append(accept, reject);
    item.append(actions);
    return item;
  }

  #key(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || this.#order.length === 0)
      return;
    // A button with the focus presses itself.
    if (
      event.target instanceof HTMLButtonElement &&
      (event.key === 'Enter' || event.key === ' ')
    )
      return;
    const at = Math.max(
      0,
      this.#order.findIndex((s) => same(s, this.#cursor)),
    );
    const move = (to: number) => {
      const next = this.#order[Math.min(Math.max(to, 0), this.#order.length - 1)]!;
      this.#cursor = next;
      // Shown on the map as it is reached - which draws this list again, focus kept.
      this.#view.goTo(next.target);
      this.update(true);
      this.#focusCursor();
    };
    const part = this.#order[at]!;
    switch (event.key) {
      case 'ArrowDown':
        move(at + 1);
        break;
      case 'ArrowUp':
        move(at - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(this.#order.length - 1);
        break;
      case 'Enter':
        if (acceptOperations(this.#view.suggestions, [part]).length === 0) return;
        this.#settleAt(part, 'accepted');
        break;
      case 'Delete':
      case 'Backspace':
        this.#settleAt(part, 'rejected');
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  /** Settle one part - and, from the list, carry on with the part that takes its place. */
  #settleAt(part: Suggestion, outcome: 'accepted' | 'rejected'): void {
    const suggestions = this.#view.suggestions;
    const at = this.#order.findIndex((s) => same(s, part));
    const ops =
      outcome === 'accepted'
        ? acceptOperations(suggestions, [part])
        : rejectOperations(suggestions, [part]);
    const settled = new Set(
      ops.map((op) => (op.op === 'settle' ? `${op.id}/${op.parts[0]}` : '')),
    );
    // The first part after it that this does not settle too - or, at the end, the one before.
    const rest = this.#order.filter((s) => !settled.has(refKey(s)));
    const next = rest.find((s) => this.#order.indexOf(s) > at) ?? rest[rest.length - 1];
    const fromList = this.#list.contains(document.activeElement);
    this.#cursor = next;
    if (!this.#settle(ops)) return;
    if (next !== undefined && fromList) {
      this.#view.goTo(next.target);
      this.update(true);
      this.#focusCursor();
    }
  }

  #focusCursor(): void {
    const cursor = this.#cursor;
    if (cursor === undefined) return;
    const item = this.#list.querySelector<HTMLElement>(
      `[data-part="${CSS.escape(refKey(cursor))}"]`,
    );
    if (item === null) return;
    for (const other of this.#list.querySelectorAll<HTMLElement>('.suggestion'))
      other.tabIndex = other === item ? 0 : -1;
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: 'nearest' });
  }

  #settle(operations: readonly Operation[]): boolean {
    if (operations.length === 0) return false;
    const done = this.#view.run(operations);
    this.update(true);
    return done;
  }

  // ---- what agents changed directly ----

  /** The direct changes nobody has looked at. True when there are any. */
  #renderWritten(doc: MaporaDocument): boolean {
    const { rows, total } = writtenRows(doc);
    if (total === 0) {
      if (this.#written.contains(document.activeElement)) this.#view.focus();
      this.#written.replaceChildren();
      return false;
    }
    const head = document.createElement('div');
    head.className = 'written-head';
    const title = document.createElement('h3');
    title.textContent = `Changed directly · ${total}`;
    const all = () => unreviewed(this.#view.document);
    const keep = button(
      '✓ Keep all',
      `Keep ${plural(total, 'change')} and clear the list`,
      'suggestion-all',
    );
    keep.addEventListener('click', () => this.#review(all(), 'kept'));
    const undo = button(
      '↶ Undo all',
      'Undo every one that can be undone now - one step, which Ctrl+Z takes back',
      'suggestion-all',
    );
    undo.disabled =
      total <= rows.length && rows.every((row) => row.problem !== undefined);
    undo.addEventListener('click', () => this.#review(all(), 'undone'));
    head.append(title, keep, undo);

    const groups = new Map<string, WrittenRow[]>();
    for (const row of rows)
      groups.set(row.proposal, [...(groups.get(row.proposal) ?? []), row]);
    this.#written.replaceChildren(
      head,
      ...[...groups.values()].map((group) => this.#writtenGroup(group)),
    );
    if (total > rows.length) {
      const more = document.createElement('p');
      more.className = 'suggestions-empty';
      more.textContent = `And ${total - rows.length} older, shown as these are settled.`;
      this.#written.append(more);
    }
    return true;
  }

  #writtenGroup(rows: readonly WrittenRow[]): HTMLElement {
    const first = rows[0]!;
    const section = document.createElement('section');
    section.className = 'suggestion-group';
    const head = document.createElement('div');
    head.className = 'suggestion-from';
    const who = document.createElement('span');
    who.className = 'suggestion-who';
    who.textContent = agentName(first.by);
    who.title = `Changed by ${first.by}`;
    const at = document.createElement('span');
    at.className = 'suggestion-when';
    at.textContent = when(first.at);
    head.append(who, at);
    if (rows.length > 1) {
      const keep = button('Keep', 'Keep all of this', 'suggestion-all');
      keep.addEventListener('click', () => this.#review(rows, 'kept'));
      const undo = button(
        'Undo',
        'Undo all of this that can be undone now',
        'suggestion-all',
      );
      undo.disabled = rows.every((row) => row.problem !== undefined);
      undo.addEventListener('click', () => this.#review(rows, 'undone'));
      head.append(keep, undo);
    }
    const list = document.createElement('ul');
    list.className = 'suggestion-parts';
    list.append(...rows.map((row) => this.#writtenRow(row)));
    section.append(head, list);
    return section;
  }

  #writtenRow(row: WrittenRow): HTMLElement {
    const item = document.createElement('li');
    item.className = 'suggestion written';
    const { target } = row;
    const text = button(
      row.text,
      target === undefined ? 'It is not on the map any more' : 'Show it on the map',
      'suggestion-text',
    );
    text.disabled = target === undefined;
    if (target !== undefined)
      text.addEventListener('click', () => this.#view.goTo(target));
    item.append(text);
    if (row.before !== undefined) {
      const was = document.createElement('details');
      was.className = 'written-before';
      const summary = document.createElement('summary');
      summary.textContent =
        row.written.change.kind === 'delete' ? 'What was under it' : 'The note before';
      const old = document.createElement('pre');
      old.textContent = row.before;
      was.append(summary, old);
      item.append(was);
    }
    const said =
      row.problem !== undefined
        ? `Cannot be undone: ${row.problem}.`
        : row.stays !== undefined
          ? `Changed again since, and stays: ${row.stays}.`
          : undefined;
    if (said !== undefined) {
      const problem = document.createElement('div');
      problem.className = 'suggestion-problem';
      problem.textContent = said;
      item.append(problem);
    }
    const actions = document.createElement('div');
    actions.className = 'suggestion-actions';
    const keep = button(
      '✓ Keep',
      'Keep this change, and take it off the list',
      'suggestion-accept',
    );
    keep.setAttribute('aria-label', `Keep: ${row.text}`);
    keep.addEventListener('click', () => this.#review([row], 'kept'));
    const undo = button(
      '↶ Undo',
      'Put back what was there before - Ctrl+Z changes your mind',
      'suggestion-reject',
    );
    undo.setAttribute('aria-label', `Undo: ${row.text}`);
    undo.disabled = row.problem !== undefined;
    undo.addEventListener('click', () => this.#review([row], 'undone'));
    actions.append(keep, undo);
    item.append(actions);
    return item;
  }

  /** Settle `refs` - and carry on, from the keys, with the change that takes the first one's place. */
  #review(refs: readonly PartRef[], outcome: WrittenOutcome): void {
    const buttons = () => [
      ...this.#written.querySelectorAll<HTMLButtonElement>(
        '.written .suggestion-actions button',
      ),
    ];
    const at = buttons().indexOf(document.activeElement as HTMLButtonElement);
    this.#view.run(reviewOperations(refs, outcome));
    this.update(true);
    if (at < 0) return;
    const next = buttons();
    (next[at] ?? next[next.length - 2 + (at % 2)])?.focus();
  }

  // ---- on the map ----

  /** Beside the selected topic, when a part waits on it: ✓ and ✕, there and then. */
  #placeBar(): void {
    const view = this.#view;
    const selected = view.selected;
    const parts =
      view.linking === true || Boolean(view.editing)
        ? []
        : suggestionsAt(view.suggestions, selected);
    const box =
      parts.length === 0 || selected === undefined
        ? undefined
        : view.topicOnScreen?.(selected);
    if (box === undefined) {
      this.#bar.hidden = true;
      this.#barFor = undefined;
      return;
    }
    const suggestions = view.suggestions;
    const forKey = `${parts.map(refKey).join(',')}|${suggestions.list.length}`;
    if (forKey !== this.#barFor) {
      this.#barFor = forKey;
      const who = [...new Set(parts.map((p) => agentName(p.by)))].join(' and ');
      const label = document.createElement('span');
      label.className = 'suggestion-bar-who';
      label.textContent = parts.length === 1 ? who : `${who} · ${parts.length}`;
      const what = parts.map((p) => p.text).join('\n');
      label.title = what;
      const accept = button(
        '✓',
        `Accept${parts.length > 1 ? ` all ${parts.length}` : ''}: ${what}`,
        'suggestion-bar-accept',
      );
      const reject = button(
        '✕',
        `Reject${parts.length > 1 ? ` all ${parts.length}` : ''}: ${what}`,
        'suggestion-bar-reject',
      );
      accept.setAttribute('aria-label', `Accept the suggestion: ${what}`);
      reject.setAttribute('aria-label', `Reject the suggestion: ${what}`);
      const acceptOps = acceptOperations(suggestions, parts);
      accept.disabled = acceptOps.length === 0;
      accept.addEventListener('click', () => {
        this.#settle(acceptOps);
        view.focus();
      });
      reject.addEventListener('click', () => {
        this.#settle(rejectOperations(suggestions, parts));
        view.focus();
      });
      this.#bar.replaceChildren(label, accept, reject);
    }
    this.#bar.hidden = false;
    // Just under the topic's right end, kept inside the window.
    const width = this.#bar.offsetWidth;
    const left = Math.min(Math.max(box.right - width, 4), window.innerWidth - width - 4);
    const below = box.bottom + 4;
    const top =
      below + this.#bar.offsetHeight > window.innerHeight - 4
        ? box.top - this.#bar.offsetHeight - 4
        : below;
    this.#bar.style.left = `${Math.round(left)}px`;
    this.#bar.style.top = `${Math.round(top)}px`;
  }
}
