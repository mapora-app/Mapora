/** Asking the person something only they may say yes to: at a keyboard, or not at all. */
import { revealInvisible } from '@mapora/core';

/** Said to whoever asked, with a failing exit code - not a crash. */
export class Refused extends Error {}

/** How to run `mapora agents` on this map, as a line to copy. */
export type CommandLine = (
  action:
    | '--allow-direct'
    | '--suggest-only'
    | '--allow-linked'
    | '--no-linked'
    | '--known-maps'
    | '--forget-maps'
    | '--allow-known'
    | '--no-known',
) => string;

/** Whoever is in front of this, if anyone is. */
export interface Keyboard {
  /** A person at a terminal - not a pipe, a file or another program. */
  readonly interactive: boolean;
  ask(question: string): Promise<string>;
}

/** What the person types to allow it. */
export const ALLOW_WORD = 'allow';

/**
 * What `answer` allows of `list`: all of it for the word alone, some by
 * number after it. Undefined for anything else - one wrong number is a no.
 */
export function picked<T>(answer: string, list: readonly T[]): readonly T[] | undefined {
  const [word, ...numbers] = answer
    .trim()
    .toLowerCase()
    .split(/[\s,]+/);
  if (word !== ALLOW_WORD) return undefined;
  if (numbers.length === 0) return list;
  const chosen = new Set<number>();
  for (const n of numbers) {
    const at = /^\d{1,3}$/.test(n) ? Number(n) - 1 : -1;
    if (at < 0 || at >= list.length) return undefined;
    chosen.add(at);
  }
  return list.filter((_, i) => chosen.has(i));
}

/** Text from a map or a disk on a terminal: one line, nothing in it hidden. */
export const shown = (text: string) => revealInvisible(text.replace(/\s+/g, ' ')).trim();

export const label = (name: string) => `"${shown(name) || 'Untitled'}"`;
