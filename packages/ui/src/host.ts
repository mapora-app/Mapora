/**
 * What every host around a MapView needs and none of them should write twice:
 * a fresh map, real topic ids, the toolbar's view controls, and the status
 * line. Used by the Tauri shell and the browser build.
 */
import {
  documentIdFromBytes,
  orderKeyAt,
  relationIdFromBytes,
  topicIdFromBytes,
  type ActorRef,
  type MaporaDocument,
  type DocumentId,
  type Instant,
  type RelationId,
  type TopicId,
} from '@mapora/core';
import { LAYOUT_LABELS, LAYOUT_ORDER, isLayoutName } from './layouts.ts';
import type { MapView, MapViewStatus } from './map-view.ts';
import type { NoticeKind } from './session.ts';

/**
 * Real random ids, from the platform CSPRNG.
 *
 * `core` is pure and will not mint these; `deriveAliases` assumes they are
 * random throughout, so a counter would quietly break the short-alias scheme
 * the moment two topics shared a prefix.
 */
export function randomTopicId(): TopicId {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return topicIdFromBytes(bytes);
}

/** The same, for a relation. */
export function randomRelationId(): RelationId {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return relationIdFromBytes(bytes);
}

/** The same, for a map. */
function randomDocumentId(): DocumentId {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return documentIdFromBytes(bytes);
}

/**
 * A one-topic map called "New map", authored by `actor`, with ids of its own.
 *
 * Not `syntheticDocument`: its ids are fixed so benchmarks compare, and every
 * map made from it shared one document id and one central-topic id.
 */
export function blankMap(actor: ActorRef, at: Instant): MaporaDocument {
  const root = randomTopicId();
  return {
    formatVersion: '0.1.0',
    id: randomDocumentId(),
    root,
    topics: [
      {
        id: root,
        parent: null,
        order: orderKeyAt(0),
        text: [{ t: 'New map' }],
        type: 'topic',
        provenance: { createdBy: actor, createdAt: at, changedBy: actor, changedAt: at },
      },
    ],
    relations: [],
  };
}

export interface ViewControls {
  readonly layout: HTMLSelectElement;
  readonly routing: HTMLSelectElement;
  readonly fit: HTMLElement;
}

/** Fill the layout menu and wire the layout, edge-style and Fit controls. */
export function bindViewControls(controls: ViewControls, view: MapView): void {
  for (const name of LAYOUT_ORDER) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = LAYOUT_LABELS[name];
    option.selected = name === view.layoutName;
    controls.layout.append(option);
  }
  controls.layout.addEventListener('change', () => {
    if (isLayoutName(controls.layout.value)) view.setLayout(controls.layout.value);
    view.focus();
  });
  controls.routing.addEventListener('change', () => {
    view.setRouting(controls.routing.value === 'orthogonal' ? 'orthogonal' : 'straight');
    view.focus();
  });
  controls.fit.addEventListener('click', () => {
    view.fit();
    view.focus();
  });
}

/**
 * The status line, as HTML: empty unless there is something to act on - an
 * edit refused, a relation being made, merge state that no longer matches
 * the map. Counts and timings were a developer's instruments; the dev
 * harness keeps them. Fixed words, or escaped text.
 */
export function statusHtml(status: MapViewStatus): string {
  if (status.rejected !== undefined) {
    const escape = (text: string): string =>
      text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    return `<span class="bad">${escape(status.rejected.code)}: ${escape(status.rejected.message)}</span>`;
  }
  if (status.linking) {
    return '<span class="ok"><b>Linking</b> - click the topic to link to, or move to it and press Enter. Esc cancels.</span>';
  }
  // Only when it no longer matches. "checking…" after every edit was a
  // flicker that meant nothing, and "in step" is what it should always say.
  return status.duality === 'broken'
    ? '<span class="bad">merge state <b>BROKEN</b></span>'
    : '';
}

/** How long a notice that needs nothing done stays before it goes by itself. */
const NOTICE_MS = 5000;

/**
 * The notice line under the toolbar, as a function to say things with.
 *
 * Information - "Saved" - goes by itself after a few seconds. A warning
 * stays until dismissed, because it is something to act on; a line that sat
 * there for good either way was a banner people learned to ignore.
 */
export function noticeBar(
  element: HTMLElement,
): (text: string, kind?: NoticeKind) => void {
  const message = document.createElement('span');
  const dismiss = document.createElement('button');
  dismiss.textContent = '×';
  dismiss.title = 'Dismiss';
  dismiss.setAttribute('aria-label', 'Dismiss');
  element.replaceChildren(message, dismiss);
  element.setAttribute('role', 'status');
  element.hidden = true;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const hide = (): void => {
    element.hidden = true;
    message.textContent = '';
  };
  dismiss.addEventListener('click', hide);

  return (text, kind = 'info') => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    message.textContent = text;
    element.dataset['kind'] = kind;
    element.hidden = text === '';
    if (text !== '' && kind === 'info') timer = setTimeout(hide, NOTICE_MS);
  };
}
