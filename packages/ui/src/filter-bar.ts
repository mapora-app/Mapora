/**
 * The filter bar: which topics the map shows - by tag, marker, type,
 * priority, whether done, when due - and saved views, filters kept in the
 * map by name (ADR-0028). Ctrl+Shift+F, or Filter in the toolbar.
 *
 * Every choice applies at once. What the map shows is each match and the way
 * to it, and - asked for - what is under it; roll-ups can count only what is
 * shown. A filter changes nothing in the map; saving one as a view is an
 * edit like any other, one Ctrl+Z.
 *
 * Built with DOM calls; names - of tags, of views - are only ever text.
 */
import type {
  MaporaDocument,
  Operation,
  SavedView,
  TagId,
  TopicFilter,
  TopicType,
} from '@mapora/core';
import type { MapViewStatus } from './map-view.ts';

/** What the bar needs of a MapView. */
export interface FilterView {
  readonly document: MaporaDocument;
  readonly filter:
    { readonly filter: TopicFilter; readonly rollupShown: boolean } | undefined;
  readonly status: MapViewStatus;
  setFilter(filter: TopicFilter | undefined, rollupShown?: boolean): void;
  run(operations: readonly Operation[]): boolean;
  focus(): void;
}

const TYPES: readonly (readonly [TopicType, string])[] = [
  ['task', 'Task'],
  ['decision', 'Decision'],
  ['question', 'Question'],
  ['risk', 'Risk'],
  ['idea', 'Idea'],
  ['reference', 'Reference'],
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className !== undefined) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/** A view id from its name: as the app makes tag ids, plain ASCII, numbered when taken. */
function viewIdFor(taken: Readonly<Record<string, unknown>>, name: string): string {
  const base =
    name
      .trim()
      .toLocaleLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[đ]/g, 'd')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56)
      .replace(/-+$/, '') || 'view';
  let id = base;
  for (let n = 2; id in taken; n++) id = `${base}-${n}`;
  return id;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A change to the filter: a kind set, or - undefined, empty - dropped. */
type FilterPatch = Readonly<Record<string, unknown>>;

export class FilterBar {
  readonly #root: HTMLElement;
  readonly #view: FilterView;
  readonly #views = el('select');
  readonly #count = el('span', 'filter-count');
  readonly #name = el('input');
  readonly #save = el('button', undefined, 'Save view');
  readonly #remove = el('button', undefined, 'Delete view');
  readonly #clear = el('button', undefined, 'Show all');
  readonly #rows = el('div', 'filter-rows');
  readonly #under = el('input');
  readonly #rollupShown = el('input');
  /** The view chosen, while the filter is still that view's. */
  #viewId: string | undefined;
  /** What the chips were last built from, so a status that changed nothing rebuilds nothing. */
  #builtFrom = '';

  constructor(root: HTMLElement, view: FilterView) {
    this.#root = root;
    this.#view = view;
    root.hidden = true;
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Filter');

    this.#views.setAttribute('aria-label', 'Saved views');
    this.#views.title = 'A view: a filter saved in this map by name';
    this.#views.addEventListener('change', () => {
      const id = this.#views.value;
      const saved = this.#view.document.views?.[id];
      this.#viewId = saved === undefined ? undefined : id;
      if (saved !== undefined)
        this.#view.setFilter(saved.filter, saved.rollupShown === true);
      this.update(true);
    });
    this.#name.type = 'text';
    this.#name.placeholder = 'Name this view…';
    this.#name.setAttribute('aria-label', 'Name for a new view');
    this.#name.maxLength = 100;
    this.#name.hidden = true;
    this.#name.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.#saveView();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.#name.hidden = true;
        this.#name.value = '';
      }
    });
    this.#save.title =
      'Save this filter in the map by a name, to show again with one choice';
    this.#save.addEventListener('click', () => {
      if (this.#name.hidden) {
        this.#name.hidden = false;
        this.#name.focus();
      } else this.#saveView();
    });
    this.#remove.title = 'Delete the chosen view from this map';
    this.#remove.addEventListener('click', () => {
      const id = this.#viewId;
      if (id === undefined) return;
      if (this.#view.run([{ op: 'defineView', id, view: undefined }]))
        this.#viewId = undefined;
      this.update(true);
    });
    this.#clear.title = 'Show every topic again';
    this.#clear.addEventListener('click', () => {
      this.#viewId = undefined;
      this.#view.setFilter(undefined);
      this.update(true);
    });
    const close = el('button', 'filter-close', '✕');
    close.title = 'Hide the filter - what it shows stays until Show all';
    close.setAttribute('aria-label', 'Hide the filter');
    close.addEventListener('click', () => this.close());
    this.#count.setAttribute('aria-live', 'polite');

    const head = el('div', 'filter-head');
    head.append(
      this.#views,
      this.#name,
      this.#save,
      this.#remove,
      this.#count,
      this.#clear,
      close,
    );

    const checks = el('div', 'filter-checks');
    const check = (input: HTMLInputElement, text: string, title: string) => {
      input.type = 'checkbox';
      input.addEventListener('change', () => this.#apply({}));
      const label = el('label');
      label.title = title;
      label.append(input, ` ${text}`);
      checks.append(label);
    };
    check(
      this.#under,
      "and what's under them",
      'Show everything under a matching topic, not only the topic and the way to it',
    );
    check(
      this.#rollupShown,
      'roll-ups count only what is shown',
      "A parent's rolled-up progress and dates count only the topics this filter shows",
    );

    root.replaceChildren(head, this.#rows, checks);
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
  }

  get isOpen(): boolean {
    return !this.#root.hidden;
  }

  open(): void {
    this.#root.hidden = false;
    this.update(true);
    (this.#root.querySelector<HTMLElement>('.filter-rows button') ?? this.#views).focus();
  }

  close(): void {
    this.#root.hidden = true;
    this.#view.focus();
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  /** Show the filter in force. Hosts call this on every status; it returns at once when nothing changed. */
  update(force = false): void {
    const doc = this.#view.document;
    const current = this.#view.filter;
    const filtered = this.#view.status.filtered;
    this.#count.textContent =
      filtered === undefined
        ? 'all topics'
        : `${filtered.shown} of ${filtered.total} topics`;
    this.#clear.disabled = current === undefined;
    this.#save.disabled = current === undefined;
    if (this.#root.hidden) return;
    const key = JSON.stringify([
      doc.tags,
      doc.legend?.markers,
      doc.fields,
      doc.views,
      current,
      this.#viewId,
    ]);
    if (!force && key === this.#builtFrom) return;
    this.#builtFrom = key;
    const filter = current?.filter ?? {};
    // Still the chosen view's filter, or a filter of the person's own now.
    const saved = this.#viewId === undefined ? undefined : doc.views?.[this.#viewId];
    if (
      saved === undefined ||
      !same(saved.filter, filter) ||
      (saved.rollupShown === true) !== (current?.rollupShown === true)
    ) {
      this.#viewId = undefined;
    }
    this.#renderViews(doc);
    this.#remove.disabled = this.#viewId === undefined;
    this.#under.checked = filter.withSubtopics === true;
    this.#rollupShown.checked = current?.rollupShown === true;

    const rows: HTMLElement[] = [];
    const tags = Object.entries(doc.tags ?? {}).sort(([, a], [, b]) =>
      a.label.localeCompare(b.label),
    );
    if (tags.length > 0) {
      rows.push(
        this.#row(
          'Tags',
          tags.map(([id, tag]) => [id, tag.label]),
          filter.tags ?? [],
          (tags) => ({ tags: tags as TagId[] }),
        ),
      );
    }
    const markers = Object.entries(doc.legend?.markers ?? {}).sort(([, a], [, b]) =>
      a.label.localeCompare(b.label),
    );
    if (markers.length > 0) {
      rows.push(
        this.#row(
          'Markers',
          markers.map(([id, m]) => [id, m.label]),
          filter.markers ?? [],
          (markers) => ({ markers: markers as never }),
        ),
      );
    }
    rows.push(
      this.#row('Type', TYPES, filter.types ?? [], (types) => ({
        types: types as TopicType[],
      })),
    );
    rows.push(
      this.#row(
        'Priority',
        [1, 2, 3, 4, 5].map((p) => [String(p), String(p)] as const),
        (filter.priorities ?? []).map(String),
        (ps) => ({ priorities: ps.map(Number) as (1 | 2 | 3 | 4 | 5)[] }),
      ),
    );
    rows.push(
      this.#choice(
        'Progress',
        [
          ['', 'Any'],
          ['open', 'Not done'],
          ['done', 'Done'],
        ],
        filter.progress ?? '',
        (v) => ({ progress: v === '' ? undefined : (v as 'open' | 'done') }),
      ),
    );
    rows.push(
      this.#choice(
        'Due',
        [
          ['', 'Any'],
          ['overdue', 'Overdue'],
          ['week', 'This week'],
        ],
        filter.due ?? '',
        (v) => ({ due: v === '' ? undefined : (v as 'overdue' | 'week') }),
      ),
    );
    // Only for a map that tracks time - or a filter that already asks.
    const tracksTime = Object.values(doc.fields ?? {}).some(
      (field) => field.kind === 'time',
    );
    if (tracksTime || filter.time !== undefined) {
      rows.push(
        this.#choice(
          'Time',
          [
            ['', 'Any'],
            ['behind', 'Behind on its goal'],
            ['running', 'Timer running'],
          ],
          filter.time ?? '',
          (v) => ({ time: v === '' ? undefined : (v as 'behind' | 'running') }),
        ),
      );
    }
    this.#rows.replaceChildren(...rows);
  }

  #renderViews(doc: MaporaDocument): void {
    const none = el(
      'option',
      undefined,
      this.#view.filter === undefined ? 'All topics' : 'This filter',
    );
    none.value = '';
    const options = Object.entries(doc.views ?? {})
      .sort(([, a], [, b]) => a.name.localeCompare(b.name))
      .map(([id, view]) => {
        const option = el('option', undefined, view.name);
        option.value = id;
        return option;
      });
    this.#views.replaceChildren(none, ...options);
    this.#views.value = this.#viewId ?? '';
  }

  /** A row of toggles, any of which match. */
  #row(
    title: string,
    values: readonly (readonly [string, string])[],
    chosen: readonly string[],
    patch: (chosen: string[]) => FilterPatch,
  ): HTMLElement {
    const row = el('div', 'filter-row');
    row.append(el('span', 'filter-label', title));
    const chips = el('div', 'filter-chips');
    for (const [value, label] of values) {
      const chip = el('button', 'filter-chip', label);
      chip.setAttribute('aria-pressed', String(chosen.includes(value)));
      chip.addEventListener('click', () => {
        const next = chosen.includes(value)
          ? chosen.filter((c) => c !== value)
          : [...chosen, value];
        this.#apply(patch(next));
      });
      chips.append(chip);
    }
    row.append(chips);
    return row;
  }

  /** A row of one choice among several. */
  #choice(
    title: string,
    values: readonly (readonly [string, string])[],
    chosen: string,
    patch: (value: string) => FilterPatch,
  ): HTMLElement {
    const row = el('div', 'filter-row');
    row.append(el('span', 'filter-label', title));
    const chips = el('div', 'filter-chips');
    for (const [value, label] of values) {
      const chip = el('button', 'filter-chip', label);
      chip.setAttribute('aria-pressed', String(chosen === value));
      chip.addEventListener('click', () => this.#apply(patch(value)));
      chips.append(chip);
    }
    row.append(chips);
    return row;
  }

  /** The filter in force, changed by `patch` and the two checkboxes - empty kinds dropped. */
  #apply(patch: FilterPatch): void {
    const next: Record<string, unknown> = {
      ...this.#view.filter?.filter,
      ...patch,
      withSubtopics: this.#under.checked,
    };
    for (const [key, value] of Object.entries(next)) {
      if (
        value === undefined ||
        value === false ||
        (Array.isArray(value) && value.length === 0)
      )
        delete next[key];
    }
    this.#view.setFilter(next as TopicFilter, this.#rollupShown.checked);
    this.update(true);
  }

  #saveView(): void {
    const name = this.#name.value.trim();
    const current = this.#view.filter;
    if (name === '' || current === undefined) return;
    const views = this.#view.document.views ?? {};
    // The same name again replaces that view; a new one gets an id of its own.
    const existing = Object.entries(views).find(
      ([, v]) => v.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    const id = existing?.[0] ?? viewIdFor(views, name);
    const view: SavedView = {
      name,
      filter: current.filter,
      ...(current.rollupShown ? { rollupShown: true } : {}),
    };
    if (this.#view.run([{ op: 'defineView', id, view }])) {
      this.#viewId = id;
      this.#name.value = '';
      this.#name.hidden = true;
    }
    this.update(true);
  }
}
