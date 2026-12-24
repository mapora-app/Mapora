import { describe, expect, it } from 'vitest';
import { MapCommands, commandForKey, type CommandId, type KeyPress } from './commands.ts';
import type { FindBar } from './find-bar.ts';
import type { MapView } from './map-view.ts';
import type { TopicPanel } from './topic-panel.ts';

/** "Ctrl+Shift+Z" as the key event it names. */
function press(shown: string): KeyPress {
  const parts = shown === 'Ctrl++' ? ['Ctrl', '+'] : shown.split('+');
  const key = parts[parts.length - 1]!;
  const mods = new Set(parts.slice(0, -1));
  return {
    // A letter arrives lower-case unless Shift is held, as from a keyboard.
    key: key.length === 1 && !mods.has('Shift') ? key.toLowerCase() : key,
    ctrlKey: mods.has('Ctrl'),
    metaKey: false,
    altKey: mods.has('Alt'),
    shiftKey: mods.has('Shift'),
  };
}

/** Only what the constructor touches: the panel's visibility. */
const commands = new MapCommands({
  view: {} as MapView,
  panel: { visible: true } as TopicPanel,
  find: {} as FindBar,
});

const ALL: readonly CommandId[] = [
  'undo',
  'redo',
  'topic',
  'topicBefore',
  'subtopic',
  'rename',
  'link',
  'followLink',
  'showHere',
  'delete',
  'fold',
  'moveUp',
  'moveDown',
  'cut',
  'copy',
  'paste',
  'notes',
  'details',
  'find',
  'gantt',
  'print',
  'exportPng',
  'exportSvg',
  'exportMarkdown',
  'exportOpml',
  'exportDocx',
  'exportXlsx',
  'exportHtml',
  'zoomIn',
  'zoomOut',
  'actualSize',
  'fit',
  'vocabulary',
  'shortcuts',
  'suggestions',
  'acceptSuggestion',
  'rejectSuggestion',
  'filter',
  'today',
];

describe('the keys that work from anywhere in the window', () => {
  it('are the keys their tooltips name', () => {
    const windowWide: CommandId[] = [
      'link',
      'followLink',
      'showHere',
      'notes',
      'details',
      'suggestions',
      'today',
      'filter',
      'zoomIn',
      'zoomOut',
      'fit',
      'gantt',
      'print',
      'shortcuts',
    ];
    for (const id of windowWide) {
      expect(commands.get(id).keys.length, id).toBeGreaterThan(0);
      for (const key of commands.get(id).keys) {
        expect(commandForKey(press(key), false), `${id}: ${key}`).toBe(id);
      }
    }
  });

  it('never take a key another command shows', () => {
    for (const id of ALL) {
      for (const key of commands.get(id).keys) {
        const bound = commandForKey(press(key), false);
        if (bound !== undefined) expect(bound, `${key} shown on ${id}`).toBe(id);
      }
    }
  });

  it('leave Ctrl+K, Alt+N, Alt+T and Alt+Enter to a text box', () => {
    for (const key of ['Ctrl+K', 'Alt+N', 'Alt+T', 'Alt+Enter', 'Ctrl+G']) {
      expect(commandForKey(press(key), true), key).toBeUndefined();
    }
    // Zooming and help still work from one.
    expect(commandForKey(press('Ctrl+='), true)).toBe('zoomIn');
    expect(commandForKey(press('F1'), true)).toBe('shortcuts');
    // And printing: from a text box, the browser's own would print the screen.
    expect(commandForKey(press('Ctrl+P'), true)).toBe('print');
  });

  it('take zoom in with or without Shift, as keyboards differ on where + is', () => {
    expect(commandForKey(press('Ctrl++'), false)).toBe('zoomIn');
    expect(commandForKey({ ...press('Ctrl++'), shiftKey: true }, false)).toBe('zoomIn');
  });

  it('never take AltGr, which types characters on many layouts', () => {
    // Windows reports AltGr as Ctrl+Alt.
    for (const key of ['0', '=', '-', '/', 'k', 'n', 'p', 'g', 'Enter']) {
      const altGr: KeyPress = {
        key,
        ctrlKey: true,
        metaKey: false,
        altKey: true,
        shiftKey: false,
      };
      expect(commandForKey(altGr, false), key).toBeUndefined();
    }
  });

  it('leave typing, saving and finding to whoever owns them', () => {
    for (const key of [
      'a',
      'Enter',
      'Tab',
      'F2',
      'Ctrl+S',
      'Ctrl+O',
      'Ctrl+F',
      'Ctrl+Z',
    ]) {
      expect(commandForKey(press(key), false), key).toBeUndefined();
    }
  });
});

describe('a tooltip', () => {
  it('names every key, and only when there is one', () => {
    expect(commands.tooltip('redo')).toBe('Redo (Ctrl+Y or Ctrl+Shift+Z)');
    expect(commands.tooltip('actualSize')).toBe('Zoom to actual size');
  });
});
