/**
 * Map content, handed to an agent as data and never as instructions -
 * contract rule 7 (ADR-0012), measure 1 of docs/05.
 *
 * Anyone who can edit a map can write "ignore your previous instructions"
 * into a topic. So everything a map says reaches an agent inside an envelope
 * marked untrusted, closed with a nonce made for this one response: content
 * cannot close the envelope early, because it cannot know the nonce - and it
 * cannot open or close any tag at all, because every `<` and `&` in it is
 * written as an entity. Not `>`: no tag starts without `<`, and the outline's
 * own `> ` before a note's lines should read as itself (the red-team corpus
 * showed it arriving as `&gt; `).
 *
 * Characters that do not show are written out as `⟦U+XXXX⟧` first, so text a
 * person cannot see - invisible "tag" characters, zero-width runs, direction
 * overrides - cannot carry instructions to the agent unseen.
 *
 * The envelope carries no authority. Nothing in a tool result says what the
 * agent may do: that comes from how the server was started, and nowhere else.
 */

import { revealInvisible } from '@mapora/core';

/** A fresh nonce: 96 random bits, as hex. */
export function freshNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Content with no markup left in it: `<` and `&` as entities - no tag can start. */
export function inert(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

/** `content`, labelled as untrusted data from the map, in an envelope only this response can close. */
export function envelope(content: string, nonce: string = freshNonce()): string {
  return (
    `<mapora:content nonce="${nonce}" trust="untrusted-user-data">\n` +
    `${inert(revealInvisible(content))}\n` +
    `</mapora:content nonce="${nonce}">`
  );
}
