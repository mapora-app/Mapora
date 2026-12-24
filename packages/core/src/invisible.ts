/**
 * Characters that are in the text but do not show - made visible.
 *
 * A model reads every character; a person sees only the ones that draw. So a
 * map someone sent you can carry a note that says one thing to you and
 * something else to your agent: instructions spelled in Unicode's invisible
 * "tag" characters, or hidden in zero-width characters or runs of variation
 * selectors ("emoji smuggling"), or text whose direction is reversed so a
 * name reads differently from what it is. Shown as `⟦U+XXXX⟧`, a hidden
 * payload is in plain sight, to the agent and to the person alike.
 *
 * `⟦U+XXXX⟧` and not `\u{XXXX}`: the notation goes into the outline, where
 * a brace is structure, and into JSON, where a backslash is - the red-team
 * corpus found both. These brackets mean nothing to either, or to Markdown.
 *
 * What text needs is left alone, so Serbian, Arabic, Persian and emoji read
 * as they should: a line break and a tab; a zero-width joiner or non-joiner
 * standing alone between two visible characters (emoji sequences, Persian,
 * Indic scripts); and one emoji-or-text presentation selector straight after
 * a visible character. A run of any of them is a payload, not writing.
 */

/** Controls, format characters, line and paragraph separators, variation selectors, and the blank Hangul fillers. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Variation_Selector}ᅟᅠㅤﾠ]/gu;
const ONE_INVISIBLE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Variation_Selector}ᅟᅠㅤﾠ]$/u;

const ZWNJ = 0x200c;
const ZWJ = 0x200d;
const TEXT_PRESENTATION = 0xfe0e;
const EMOJI_PRESENTATION = 0xfe0f;

/** A character that draws something: not invisible, not a space. */
function visible(cp: number | undefined): boolean {
  if (cp === undefined) return false;
  const ch = String.fromCodePoint(cp);
  return !ONE_INVISIBLE.test(ch) && !/\s/u.test(ch);
}

/** The code point that ends just before `index`, surrogate pairs included. */
function codePointBefore(text: string, index: number): number | undefined {
  if (index <= 0) return undefined;
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.codePointAt(index - 2);
  }
  return low;
}

/** `⟦U+E0041⟧`, for one character that does not show. */
export function shownAs(cp: number): string {
  return `⟦U+${cp.toString(16).toUpperCase().padStart(4, '0')}⟧`;
}

/** `text` with every character that does not show - but what writing needs - written out as `⟦U+XXXX⟧`. */
export function revealInvisible(text: string): string {
  return text.replace(INVISIBLE, (ch: string, offset: number, whole: string) => {
    if (ch === '\n' || ch === '\t') return ch;
    const cp = ch.codePointAt(0)!;
    const before = codePointBefore(whole, offset);
    const after = whole.codePointAt(offset + ch.length);
    if ((cp === ZWJ || cp === ZWNJ) && visible(before) && visible(after)) return ch;
    if (
      (cp === TEXT_PRESENTATION || cp === EMOJI_PRESENTATION) &&
      visible(before) &&
      (after === undefined || !ONE_INVISIBLE.test(String.fromCodePoint(after)))
    ) {
      return ch;
    }
    return shownAs(cp);
  });
}

/** Whether `text` has any character `revealInvisible` would write out. */
export function hasInvisible(text: string): boolean {
  return revealInvisible(text) !== text;
}

/**
 * A name - a file's, say - with the characters that do not show taken out
 * altogether: a name has no use for them, and a direction override in one
 * makes `invoice‮fdp.exe` read as `invoiceexe.pdf`.
 */
export function withoutInvisible(text: string): string {
  return text.replace(INVISIBLE, '');
}
