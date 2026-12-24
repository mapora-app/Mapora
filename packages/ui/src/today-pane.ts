/**
 * The Today pane: what the map has on today, beside it - the tasks due, the
 * habits, the time fields - each to tick, count or time from here, without
 * going to its topic first.
 *
 * What it lists is derived (`agenda` in core); what its controls do is what
 * the topic panel's do (`topic-edits.ts`), one `view.run` each: one undo
 * step, saved and merged like any edit.
 *
 * A task ticked here stays in the list, struck through, until the pane is
 * shut: a row that vanished under the pointer would put the next one there.
 *
 * Built with DOM calls and `textContent`, never `innerHTML`: names are text
 * from files someone sent, shown with their invisible characters made visible.
 */
import {
  agenda,
  countsTicks,
  formatMinutes,
  revealInvisible,
  type Agenda,
  type AgendaHabit,
  type AgendaTask,
  type AgendaTime,
  type MaporaDocument,
  type Operation,
  type PlainDate,
  type Rollup,
  type Topic,
  type TopicId,
} from '@mapora/core';
import { timerControl, type TimerControl } from './timer-control.ts';
import { todayLocal } from './today.ts';
import {
  addTick,
  logMinutes,
  removeTick,
  setTaskField,
  startTimer,
  stopTimer,
  toggleDay,
} from './topic-edits.ts';

/** What the pane needs of the map view. */
export interface TodayView {
  readonly document: MaporaDocument;
  /** The map's own roll-ups, for the progress it shows. */
  readonly rollups: { readonly rollups: ReadonlyMap<TopicId, Rollup> };
  /** Changes when another map is opened: what was ticked here is forgotten. */
  readonly openCount: number;
  run(operations: readonly Operation[]): boolean;
  goTo(id: TopicId): void;
  focus(): void;
  draw(): void;
}

const SHOWN_KEY = 'mapora.today';

/** How often the pane looks whether the day has changed. */
const CLOCK_MS = 30_000;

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

const named = (label: string): string => revealInvisible(label).trim() || 'Untitled';
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A calendar day as a person reads it: "Thu 19 Nov". */
function dayText(day: PlainDate): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/** When a task is due, in words - and how far along, when it says. */
export function dueText(task: AgendaTask): string {
  const when =
    task.days < 0
      ? `${plural(-task.days, 'day')} late`
      : task.days === 0
        ? 'due today'
        : task.days === 1
          ? 'due tomorrow'
          : `due ${dayText(task.due)}`;
  const parts = [when];
  if (task.priority !== undefined) parts.push(`priority ${task.priority}`);
  if (!task.done && task.progress !== undefined && task.progress > 0) {
    parts.push(
      task.rolledUp ? `${task.progress}% of its subtopics` : `${task.progress}%`,
    );
  }
  return parts.join(' · ');
}

/** How a habit stands, in words. */
export function habitText(habit: AgendaHabit): string {
  const { goal, streak } = habit;
  if (countsTicks(goal)) {
    return `${streak.today} of ${goal.times} today · ${plural(streak.current, 'day')} in a row`;
  }
  return goal.per === 'day'
    ? `${plural(streak.current, 'day')} in a row`
    : `${streak.thisPeriod} of ${goal.times} this ${goal.per}`;
}

/** How a time field stands, in words. */
export function timeText(entry: AgendaTime): string {
  const { goal, summary } = entry;
  const spent = formatMinutes(summary.thisPeriod, true);
  const period = goal.per === 'day' ? 'today' : `this ${goal.per}`;
  return summary.goal === undefined
    ? `${spent} ${period}`
    : `${spent} of ${formatMinutes(summary.goal, true)} ${period}`;
}

interface Section {
  readonly root: HTMLElement;
  readonly rows: HTMLElement;
  key: string;
}

export class TodayPane {
  readonly #root: HTMLElement;
  readonly #view: TodayView;
  readonly #date = el('span', { className: 'today-date' });
  readonly #close = el('button', { text: '✕', title: 'Hide Today' });
  readonly #empty = el('p', {
    className: 'today-empty',
    text: 'Nothing for today. Tasks with a due date, habits and time fields show here - set them in a topic’s details.',
  });
  readonly #due = this.#section('Due');
  readonly #habits = this.#section('Habits');
  readonly #time = this.#section('Time');
  readonly #soon = this.#section('Coming up');
  /** Each habit's and time field's way of showing how it stands without being rebuilt. */
  #habitRows = new Map<string, (habit: AgendaHabit) => void>();
  #timeRows = new Map<string, (entry: AgendaTime) => void>();
  /** Tasks ticked here, with the progress each had before: still listed, and unticked back to it. */
  readonly #kept = new Map<TopicId, number | undefined>();
  #keptVersion = 0;
  #keptFor: number;
  #shownDoc: MaporaDocument | undefined;
  #shownDay: PlainDate | undefined;
  #clockDay = todayLocal();
  #cache:
    | {
        readonly of: MaporaDocument;
        readonly day: PlainDate;
        readonly kept: number;
        readonly value: Agenda;
      }
    | undefined;

  constructor(root: HTMLElement, view: TodayView) {
    this.#root = root;
    this.#view = view;
    this.#keptFor = view.openCount;
    root.setAttribute('aria-label', 'Today');
    const title = el('h2', { className: 'today-title', text: 'Today' }, ' ', this.#date);
    this.#close.setAttribute('aria-label', 'Hide Today');
    this.#close.addEventListener('click', () => {
      this.visible = false;
      this.#view.focus();
      // A status, so the toolbar's Today button shows the new state.
      this.#view.draw();
    });
    root.replaceChildren(
      el('div', { className: 'today-head' }, title, this.#close),
      el(
        'div',
        { className: 'today-list' },
        this.#empty,
        this.#due.root,
        this.#habits.root,
        this.#time.root,
        this.#soon.root,
      ),
    );
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      this.#view.focus();
    });
    this.#root.hidden = !remembered();
    // Past midnight the list is another day's - and so is the toolbar's count.
    setInterval(() => {
      const day = todayLocal();
      if (day === this.#clockDay) return;
      this.#clockDay = day;
      this.#view.draw();
    }, CLOCK_MS);
  }

  get visible(): boolean {
    return !this.#root.hidden;
  }

  set visible(visible: boolean) {
    this.#root.hidden = !visible;
    remember(visible);
    if (visible) this.update(true);
    else this.#forget();
  }

  /** What is still to do today, for the toolbar. */
  get open(): number {
    return this.#agenda(todayLocal()).open;
  }

  /** Show how today stands. Hosts call this on every status; it returns at once when nothing changed. */
  update(force = false): void {
    if (this.#view.openCount !== this.#keptFor) {
      this.#keptFor = this.#view.openCount;
      this.#forget();
    }
    if (this.#root.hidden) return;
    const doc = this.#view.document;
    const day = todayLocal();
    if (!force && doc === this.#shownDoc && day === this.#shownDay) return;
    if (day !== this.#shownDay) this.#forget();
    this.#shownDoc = doc;
    this.#shownDay = day;
    this.#render(this.#agenda(day), day);
  }

  #forget(): void {
    if (this.#kept.size === 0) return;
    this.#kept.clear();
    this.#keptVersion++;
  }

  #agenda(day: PlainDate): Agenda {
    const doc = this.#view.document;
    const cache = this.#cache;
    if (cache?.of === doc && cache.day === day && cache.kept === this.#keptVersion)
      return cache.value;
    const derived = this.#view.rollups;
    const value = agenda(doc, day, {
      rollups: derived.rollups,
      keep: new Set(this.#kept.keys()),
    });
    this.#cache = { of: doc, day, kept: this.#keptVersion, value };
    return value;
  }

  #section(title: string): Section {
    const rows = el('div', { className: 'today-rows' });
    const root = el(
      'section',
      { className: 'today-section' },
      el('h3', { text: title }),
      rows,
    );
    root.hidden = true;
    return { root, rows, key: '' };
  }

  /**
   * Put `rows` in `section` when what it lists has changed - `key` says what
   * that is - keeping the focus on the same control where it is still there.
   */
  #fill(section: Section, key: string, rows: () => HTMLElement[]): void {
    if (key === section.key) return;
    section.key = key;
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement && section.rows.contains(active)
        ? active.dataset['focus']
        : undefined;
    const built = rows();
    section.rows.replaceChildren(...built);
    section.root.hidden = built.length === 0;
    if (focused !== undefined) {
      section.rows
        .querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)
        ?.focus();
    }
  }

  #render(now: Agenda, day: PlainDate): void {
    this.#date.textContent = new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
    const due = now.tasks.filter((task) => task.when !== 'soon');
    const soon = now.tasks.filter((task) => task.when === 'soon');
    this.#empty.hidden = now.tasks.length + now.habits.length + now.time.length > 0;

    // Tasks are rebuilt on any change: nothing typed lives in their rows.
    this.#fill(this.#due, JSON.stringify(due), () =>
      due.map((task) => this.#taskRow(task)),
    );
    this.#fill(this.#soon, JSON.stringify(soon), () =>
      soon.map((task) => this.#taskRow(task)),
    );

    // Habits and time are rebuilt only when WHICH are listed changes, and
    // shown their values in place: + is clicked again and again, and a
    // timer's stop box holds what was typed.
    const habitKey = now.habits.map((h) => [
      h.topic,
      h.field,
      h.label,
      h.topicLabel,
      h.goal,
    ]);
    this.#fill(this.#habits, JSON.stringify(habitKey), () => {
      this.#habitRows = new Map();
      return now.habits.map((habit) => this.#habitRow(habit));
    });
    for (const habit of now.habits)
      this.#habitRows.get(`${habit.topic}:${habit.field}`)?.(habit);

    const timeKey = now.time.map((t) => [
      t.topic,
      t.field,
      t.label,
      t.topicLabel,
      t.goal,
    ]);
    this.#fill(this.#time, JSON.stringify(timeKey), () => {
      this.#timeRows = new Map();
      return now.time.map((entry) => this.#timeRow(entry));
    });
    for (const entry of now.time)
      this.#timeRows.get(`${entry.topic}:${entry.field}`)?.(entry);
  }

  /** Run what `make` says for the topic as it is NOW - a row outlives many edits. */
  #edit(id: TopicId, make: (topic: Topic) => Operation[]): void {
    const topic = this.#view.document.topics.find((t) => t.id === id);
    if (topic === undefined) return;
    const operations = make(topic);
    if (operations.length > 0) this.#view.run(operations);
    this.update();
  }

  /** A row's name: a button that goes to its topic on the map. */
  #name(id: TopicId, text: string, focus: string): HTMLButtonElement {
    const name = el('button', {
      className: 'today-name',
      text,
      title: 'Show it on the map',
    });
    name.dataset['focus'] = focus;
    name.addEventListener('click', () => this.#view.goTo(id));
    return name;
  }

  #taskRow(task: AgendaTask): HTMLElement {
    const label = named(task.label);
    let lead: HTMLElement;
    if (task.rolledUp) {
      // Done when its subtopics are: not something a tick can say.
      lead = el('span', {
        className: 'today-percent',
        text: `${task.progress ?? 0}%`,
        title: 'What its subtopics add up to - it is done when they are',
      });
    } else {
      const check = el('button', { className: 'today-check', text: '✓' });
      check.setAttribute('aria-pressed', String(task.done));
      check.setAttribute(
        'aria-label',
        task.done ? `Not done after all: ${label}` : `Done: ${label}`,
      );
      check.title = task.done ? 'Not done after all' : 'Mark it done';
      check.dataset['focus'] = `task:${task.topic}:check`;
      check.addEventListener('click', () => {
        if (task.done) {
          const before = this.#kept.get(task.topic);
          this.#edit(task.topic, (topic) => setTaskField(topic, 'progress', before));
          return;
        }
        this.#edit(task.topic, (topic) => {
          // Kept in the list, and what to go back to if unticked.
          this.#kept.set(task.topic, topic.task?.progress);
          this.#keptVersion++;
          return setTaskField(topic, 'progress', 100);
        });
      });
      lead = check;
    }
    const row = el(
      'div',
      { className: 'today-row task' },
      lead,
      el(
        'div',
        { className: 'today-body' },
        this.#name(task.topic, label, `task:${task.topic}:name`),
        el('div', { className: 'today-meta', text: dueText(task) }),
      ),
    );
    row.classList.toggle('done', task.done);
    row.classList.toggle('late', task.when === 'overdue' && !task.done);
    return row;
  }

  /** "Health · " before a habit's or time field's state, when its topic is not named as it is. */
  #where(topicLabel: string, label: string): string {
    const topic = named(topicLabel);
    return topic.toLocaleLowerCase() === label.trim().toLocaleLowerCase()
      ? ''
      : `${topic} · `;
  }

  #habitRow(habit: AgendaHabit): HTMLElement {
    const { topic: id, field, label } = habit;
    const key = `${id}:${field}`;
    const meta = el('div', { className: 'today-meta' });
    const where = this.#where(habit.topicLabel, label);
    const several = countsTicks(habit.goal);
    let lead: HTMLElement;
    let show: (now: AgendaHabit) => void;
    if (several) {
      const fewer = el('button', { text: '−', title: 'One fewer today' });
      fewer.setAttribute('aria-label', `One ${label} fewer today`);
      fewer.dataset['focus'] = `habit:${key}:fewer`;
      const more = el('button', { text: '+', title: 'One more today' });
      more.setAttribute('aria-label', `One more ${label} today`);
      more.dataset['focus'] = `habit:${key}:more`;
      fewer.addEventListener('click', () =>
        this.#edit(id, (topic) => removeTick(topic, field, todayLocal())),
      );
      more.addEventListener('click', () =>
        this.#edit(id, (topic) => addTick(topic, field, todayLocal())),
      );
      lead = el('div', { className: 'today-ticks' }, fewer, more);
      show = (now) => {
        fewer.disabled = now.streak.today === 0;
      };
    } else {
      const check = el('button', { className: 'today-check', text: '✓' });
      check.dataset['focus'] = `habit:${key}:check`;
      check.addEventListener('click', () =>
        this.#edit(id, (topic) => toggleDay(topic, field, todayLocal())),
      );
      lead = check;
      show = (now) => {
        check.setAttribute('aria-pressed', String(now.streak.doneToday));
        check.setAttribute(
          'aria-label',
          now.streak.doneToday
            ? `Not done today after all: ${label}`
            : `Done today: ${label}`,
        );
        check.title = now.streak.doneToday ? 'Not done today after all' : 'Done today';
      };
    }
    const row = el(
      'div',
      { className: 'today-row habit' },
      lead,
      el(
        'div',
        { className: 'today-body' },
        this.#name(id, label, `habit:${key}:name`),
        meta,
      ),
    );
    this.#habitRows.set(key, (now) => {
      show(now);
      meta.textContent = `${where}${habitText(now)}`;
      // Nothing left for it today: its day, or its week, is made.
      row.classList.toggle('made', !now.open);
    });
    return row;
  }

  #timeRow(entry: AgendaTime): HTMLElement {
    const { topic: id, field, label } = entry;
    const key = `${id}:${field}`;
    const meta = el('div', { className: 'today-meta' });
    const where = this.#where(entry.topicLabel, label);
    const timing: TimerControl = timerControl(label, {
      start: (at) => this.#edit(id, (topic) => startTimer(topic, field, at)),
      stop: (minutes) =>
        this.#edit(id, (topic) => stopTimer(topic, field, todayLocal(), minutes)),
    });
    timing.button.dataset['focus'] = `time:${key}:timer`;
    const plus = (minutes: number, text: string): HTMLButtonElement => {
      const button = el('button', { text, title: `${text} more today` });
      button.setAttribute('aria-label', `${text} more ${label} today`);
      button.dataset['focus'] = `time:${key}:${minutes}`;
      button.addEventListener('click', () =>
        this.#edit(id, (topic) => logMinutes(topic, field, todayLocal(), minutes)),
      );
      return button;
    };
    const row = el(
      'div',
      { className: 'today-row time' },
      el(
        'div',
        { className: 'today-body' },
        this.#name(id, label, `time:${key}:name`),
        meta,
      ),
      el(
        'div',
        { className: 'today-log' },
        timing.button,
        plus(15, '+15m'),
        plus(30, '+30m'),
        plus(60, '+1h'),
      ),
      timing.stopping,
    );
    this.#timeRows.set(key, (now) => {
      timing.show(now.running);
      meta.textContent = `${where}${timeText(now)}`;
      row.classList.toggle('made', now.summary.met);
    });
    return row;
  }
}
