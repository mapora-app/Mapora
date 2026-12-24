/**
 * The viewer's calendar day, where they are. Impure - it reads the clock and
 * the timezone - so it lives here, at the edge, and core and the renderer are
 * handed the answer.
 */
import type { PlainDate } from '@mapora/core';

const pad = (n: number): string => String(n).padStart(2, '0');

export function todayLocal(now: Date = new Date()): PlainDate {
  return `${String(now.getFullYear()).padStart(4, '0')}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` as PlainDate;
}
