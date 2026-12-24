/**
 * This map's tags, counters, habits and markers in one list: renamed,
 * merged and deleted across the whole map. Opened from "Manage…" beside each
 * of those headings in the panel, or from the map's right-click menu.
 *
 * Every change is one `view.run` - one step that Ctrl+Z on the map undoes.
 * The rules are in `vocabulary.ts`; this is only controls over them.
 *
 * Built with DOM calls and `textContent`, never `innerHTML`: these labels are
 * text from files someone sent.
 *
 * Two things ask twice instead of once, without a pop-up. A name that is
 * another tag's merges the two, which changes topics, so Enter shows what it
 * will do and a second Enter does it. And Delete on something topics carry
 * says how many and waits for a second click.
 */
import type { MaporaDocument, Operation } from '@mapora/core';
import type { Theme } from '@mapora/render';
import { habitGoal, timeGoal } from '@mapora/core';
import {
  goalControls,
  goalOf,
  showTimeGoal,
  timeGoalControls,
  timeGoalOf,
} from './goal-controls.ts';
import { markerIcon } from './marker-icon.ts';
import {
  deleteField,
  deleteMarker,
  deleteTag,
  renameField,
  renameMarker,
  renameTag,
  setHabitGoal,
  setTimeGoal,
  vocabularyOf,
  type Rename,
} from './vocabulary.ts';

export type VocabularySection = 'tags' | 'fields' | 'markers';

/** What the dialog needs of a MapView. */
export interface VocabularyView {
  readonly document: MaporaDocument;
  run(operations: readonly Operation[]): boolean;
  focus(): void;
}

/** A focus key's prefix, to its section. */
const SECTION_OF: Readonly<Record<string, VocabularySection>> = {
  tag: 'tags',
  field: 'fields',
  marker: 'markers',
};

/** How long a Delete waits for its second click before it stands down. */
const CONFIRM_MS = 4000;

const topics = (n: number): string => (n === 1 ? '1 topic' : `${n} topics`);

/** What each kind of field is called in a sentence. */
const KIND_WORD = { counter: 'counter', habit: 'habit', time: 'time field' } as const;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; title?: string } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props.className !== undefined) element.className = props.className;
  if (props.text !== undefined) element.textContent = props.text;
  if (props.title !== undefined) element.title = props.title;
  element.append(...children);
  return element;
}

/** One row's name box: what it is called, and how to rename it. */
interface NameSpec {
  readonly key: string;
  readonly label: string;
  readonly what: string;
  readonly rename: (name: string) => Rename;
  /** For a merge: how many topics it changes. */
  readonly uses: number;
}

export class VocabularyDialog {
  readonly #view: VocabularyView;
  readonly #theme: () => Theme;
  readonly #dialog: HTMLDialogElement;
  readonly #lists: Record<VocabularySection, HTMLElement>;
  readonly #parts: Record<VocabularySection, HTMLElement>;

  constructor(view: VocabularyView, theme: () => Theme) {
    this.#view = view;
    this.#theme = theme;
    const dialog = el('dialog', { className: 'sheet vocabulary' });
    dialog.setAttribute('aria-labelledby', 'vocabulary-title');

    const close = el('button', {
      className: 'tool',
      text: 'Close',
      title: 'Close (Esc)',
    });
    close.addEventListener('click', () => dialog.close());
    const title = el('h2', { text: 'Tags, counters and markers' });
    title.id = 'vocabulary-title';

    const part = (
      heading: string,
      intro: string,
    ): { section: HTMLElement; list: HTMLElement } => {
      const list = el('div', { className: 'vocab-list' });
      return {
        section: el(
          'section',
          {},
          el('h3', { text: heading }),
          el('p', { className: 'vocab-intro', text: intro }),
          list,
        ),
        list,
      };
    };
    const tags = part(
      'Tags',
      'Rename one, or give it the name of another to join the two.',
    );
    const fields = part(
      'Counters, habits & time',
      'Rename one, or change a habit or time goal.',
    );
    const markers = part('Markers', 'Say what each marker means in this map.');
    // Its own columns: a kind beside each name, so the names line up.
    fields.list.classList.add('fields');
    this.#lists = { tags: tags.list, fields: fields.list, markers: markers.list };
    this.#parts = {
      tags: tags.section,
      fields: fields.section,
      markers: markers.section,
    };

    dialog.append(
      el('div', { className: 'sheet-head' }, title, close),
      el(
        'div',
        { className: 'sheet-body' },
        tags.section,
        fields.section,
        markers.section,
        el('p', {
          className: 'vocab-intro',
          text: 'Each change is one step: Ctrl+Z on the map undoes it.',
        }),
      ),
    );
    // A click on the backdrop lands on the dialog itself, outside its box.
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      const outside =
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom;
      if (outside) dialog.close();
    });
    dialog.addEventListener('close', () => view.focus());
    document.body.append(dialog);
    this.#dialog = dialog;
  }

  get isOpen(): boolean {
    return this.#dialog.open;
  }

  /** Open at `section` - or the top - its first name ready to edit. */
  open(section?: VocabularySection): void {
    this.#render();
    if (!this.#dialog.open) this.#dialog.showModal();
    if (section !== undefined) this.#parts[section].scrollIntoView({ block: 'start' });
    (section === undefined ? this.#dialog : this.#lists[section])
      .querySelector<HTMLElement>(
        '.vocab-list input, .vocab-list select, .vocab-list button',
      )
      ?.focus();
  }

  /** Run a change, redraw the lists, and put the focus back where it was. */
  #apply(operations: readonly Operation[], focusKey: string): void {
    if (operations.length > 0) this.#view.run(operations);
    this.#render(focusKey);
  }

  #render(focusKey?: string): void {
    const vocabulary = vocabularyOf(this.#view.document);
    const empty = (text: string): HTMLElement =>
      el('p', { className: 'vocab-empty', text });

    const tagRows = vocabulary.tags.map((entry, i, all) =>
      this.#row(
        this.#name({
          key: `tag:${entry.id}`,
          label: entry.tag.label,
          what: 'tag',
          uses: entry.uses,
          rename: (name) => renameTag(this.#view.document, entry.id, name),
        }),
        undefined,
        entry.uses,
        this.#delete(
          `tag:${entry.id}`,
          'tag',
          entry.uses,
          `tag:${all[i + 1]?.id ?? ''}:delete`,
          () => deleteTag(this.#view.document, entry.id),
        ),
      ),
    );
    this.#lists.tags.replaceChildren(
      ...(tagRows.length > 0
        ? tagRows
        : [empty('No tags yet. Tag a topic in the panel and it is listed here.')]),
    );

    const fieldRows = vocabulary.fields.map((entry, i, all) => {
      const { field } = entry;
      let kind: HTMLElement;
      if (field.kind === 'counter') {
        kind = el('span', { className: 'vocab-kind', text: 'Counter' });
      } else if (field.kind === 'time') {
        const amount = el('input');
        const per = el('select');
        timeGoalControls(amount, per, `“${field.label}”`);
        showTimeGoal(amount, per, timeGoal(field));
        amount.dataset['focus'] = `field:${entry.id}:amount`;
        per.dataset['focus'] = `field:${entry.id}:per`;
        const commit = (focus: string): void => {
          const goal = timeGoalOf(amount, per);
          // Not a length of time: put back what it was, rather than guess.
          if (goal === undefined) {
            showTimeGoal(amount, per, timeGoal(field));
            return;
          }
          this.#apply(
            setTimeGoal(this.#view.document, entry.id, goal),
            `field:${entry.id}:${focus}`,
          );
        };
        amount.addEventListener('change', () => commit('amount'));
        amount.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit('amount');
          }
        });
        per.addEventListener('change', () => commit('per'));
        kind = el(
          'span',
          { className: 'vocab-goal' },
          el('span', { text: 'Time' }),
          amount,
          per,
        );
      } else {
        const times = el('input');
        const per = el('select');
        goalControls(times, per, `“${field.label}”`);
        const goal = habitGoal(field);
        times.value = String(goal.times);
        per.value = goal.per;
        times.dataset['focus'] = `field:${entry.id}:times`;
        per.dataset['focus'] = `field:${entry.id}:per`;
        const commit = (focus: string): void =>
          this.#apply(
            setHabitGoal(this.#view.document, entry.id, goalOf(times, per)),
            `field:${entry.id}:${focus}`,
          );
        times.addEventListener('change', () => commit('times'));
        times.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit('times');
          }
        });
        per.addEventListener('change', () => commit('per'));
        kind = el(
          'span',
          { className: 'vocab-goal' },
          times,
          el('span', { text: '×' }),
          per,
        );
      }
      return this.#row(
        this.#name({
          key: `field:${entry.id}`,
          label: field.label,
          what: KIND_WORD[field.kind],
          uses: entry.uses,
          rename: (name) => renameField(this.#view.document, entry.id, name),
        }),
        kind,
        entry.uses,
        this.#delete(
          `field:${entry.id}`,
          KIND_WORD[field.kind],
          entry.uses,
          `field:${all[i + 1]?.id ?? ''}:delete`,
          () => deleteField(this.#view.document, entry.id),
        ),
      );
    });
    this.#lists.fields.replaceChildren(
      ...(fieldRows.length > 0
        ? fieldRows
        : [empty('No counters, habits or time yet. Add one to a topic in the panel.')]),
    );

    const markerRows = vocabulary.markers.map((entry, i, all) => {
      const { marker } = entry;
      const icon =
        marker.shape === undefined
          ? el('span', { className: 'vocab-icon' })
          : el(
              'span',
              { className: 'vocab-icon' },
              markerIcon(marker.shape, this.#theme()),
            );
      const name = this.#name({
        key: `marker:${marker.id}`,
        label: marker.entry.label,
        what: 'marker',
        uses: entry.uses,
        rename: (label) => {
          const operations = renameMarker(this.#view.document, marker.id, label);
          return operations.length > 0
            ? { kind: 'renamed', operations }
            : { kind: 'unchanged' };
        },
      });
      return this.#row(
        el('div', { className: 'vocab-marker' }, icon, name),
        undefined,
        entry.uses,
        this.#delete(
          `marker:${marker.id}`,
          'marker',
          entry.uses,
          `marker:${all[i + 1]?.marker.id ?? ''}:delete`,
          () => deleteMarker(this.#view.document, marker.id),
        ),
      );
    });
    this.#lists.markers.replaceChildren(
      ...(markerRows.length > 0
        ? markerRows
        : [
            empty(
              'No markers in use yet. Put one on a topic, then say here what it means.',
            ),
          ]),
    );

    if (focusKey === undefined) return;
    // Where it was; else - the last row deleted - the first thing left in
    // its section; else Close, rather than nowhere.
    const section = SECTION_OF[focusKey.slice(0, focusKey.indexOf(':'))];
    (
      this.#dialog.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusKey)}"]`) ??
      (section === undefined
        ? null
        : this.#lists[section].querySelector<HTMLElement>('input, select, button')) ??
      this.#dialog.querySelector<HTMLElement>('.sheet-head button')
    )?.focus();
  }

  #row(
    name: HTMLElement,
    kind: HTMLElement | undefined,
    uses: number,
    remove: HTMLElement,
  ): HTMLElement {
    return el(
      'div',
      { className: 'vocab-row' },
      name,
      kind ?? el('span'),
      el('span', {
        className: 'vocab-uses',
        text: uses === 0 ? 'not used' : `on ${topics(uses)}`,
      }),
      remove,
    );
  }

  /**
   * The name box. Enter or leaving it renames. A merge - the name of another
   * tag - is said first and done on a second Enter; leaving puts the name back.
   */
  #name(spec: NameSpec): HTMLElement {
    const input = el('input');
    input.value = spec.label;
    input.dataset['focus'] = `${spec.key}:name`;
    input.setAttribute('aria-label', `Name of the ${spec.what} “${spec.label}”`);
    const hint = el('span', { className: 'vocab-hint' });
    hint.setAttribute('role', 'status');
    let pendingMerge: string | undefined;

    const revert = (): void => {
      input.value = spec.label;
      hint.textContent = '';
      pendingMerge = undefined;
    };
    const commit = (enter: boolean): void => {
      const name = input.value.trim();
      const result = spec.rename(name);
      switch (result.kind) {
        case 'unchanged':
          revert();
          return;
        case 'renamed':
          this.#apply(result.operations, `${spec.key}:name`);
          return;
        case 'merge':
          if (enter && pendingMerge === name) {
            this.#apply(result.operations, `tag:${result.intoId}:name`);
            return;
          }
          if (!enter) {
            revert();
            return;
          }
          pendingMerge = name;
          hint.textContent = `“${result.into}” is a tag already. Enter again joins this one to it${
            spec.uses > 0 ? ` on ${topics(spec.uses)}` : ''
          }; Esc keeps them apart.`;
          return;
        case 'taken':
          if (!enter) {
            revert();
            return;
          }
          hint.textContent = `There is a “${result.by}” already - choose another name.`;
          return;
      }
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit(true);
      } else if (event.key === 'Escape' && input.value !== spec.label) {
        // The first Escape puts the name back; the next closes the dialog.
        event.preventDefault();
        revert();
      }
    });
    input.addEventListener('change', () => commit(false));
    return el('div', { className: 'vocab-name' }, input, hint);
  }

  /** Delete: at once when nothing uses it, after a second click when something does. */
  #delete(
    key: string,
    what: string,
    uses: number,
    /** Where the focus goes once this is gone: the next row's Delete, as in a list. */
    after: string,
    operations: () => Operation[],
  ): HTMLButtonElement {
    const label = 'Delete';
    const button = el('button', {
      className: 'vocab-delete',
      text: label,
      title:
        uses === 0
          ? `Delete this ${what} from the map`
          : `Take this ${what} off ${topics(uses)} and delete it from the map`,
    });
    button.dataset['focus'] = `${key}:delete`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const standDown = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      button.textContent = label;
      button.classList.remove('confirming');
    };
    button.addEventListener('click', () => {
      if (uses > 0 && timer === undefined) {
        button.textContent = `Delete from ${topics(uses)}?`;
        button.classList.add('confirming');
        timer = setTimeout(standDown, CONFIRM_MS);
        return;
      }
      standDown();
      this.#apply(operations(), after);
    });
    button.addEventListener('blur', standDown);
    return button;
  }
}
