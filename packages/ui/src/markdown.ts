/**
 * A note's Markdown, as a tree of SAFE elements for the panel to build with
 * DOM calls.
 *
 * `marked` is used for its tokenizer only. Its HTML output never reaches the
 * page: a note is text from a file someone sent you, and Markdown allows raw
 * HTML - a `<img onerror>` in a note would run with this app's access to your
 * folders. So the tree has a fixed set of tags, raw HTML comes out as the text
 * it is, links keep only `http`, `https` and `mailto`, and images are never
 * loaded - a remote image would tell its server you opened the note - but
 * shown as a link to them.
 *
 * The one exception is the map's own files (ADR-0022): `![…](asset:…)` is a
 * picture kept in the map's folder, shown, and `[…](asset:…)` a file kept
 * there, offered to save. Both name a file by its hash and nothing else, so
 * neither can reach the network or another file on the disk.
 *
 * Pure: no DOM, so it is tested in Node.
 */
import { Lexer, type Token, type Tokens } from 'marked';
import { assetOf } from '@mapora/core';

export type MdTag =
  | 'p'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'ul'
  | 'ol'
  | 'li'
  | 'blockquote'
  | 'pre'
  | 'code'
  | 'strong'
  | 'em'
  | 'del'
  | 'a'
  | 'br'
  | 'hr'
  | 'table'
  | 'tr'
  | 'th'
  | 'td'
  | 'checkbox'
  /** A picture from the map's own files - `asset` names it. */
  | 'img'
  /** A file from the map's own files - `asset` names it; the children are its label. */
  | 'file';

export type MdNode =
  | { readonly text: string }
  | {
      readonly tag: MdTag;
      readonly children: readonly MdNode[];
      /** Only on `a`, and only a link that is safe to follow. */
      readonly href?: string;
      /** Only on `checkbox`. */
      readonly checked?: boolean;
      /** Only on `ol` that does not start at 1. */
      readonly start?: number;
      /** Only on `img` and `file`: the SHA-256 of a file in the map's folder. */
      readonly asset?: string;
      /** Only on `img`: what the picture shows, in words. */
      readonly alt?: string;
    };

const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

/** The link, if following it cannot run anything: web and mail only. */
export function safeHref(href: string): string | undefined {
  const trimmed = href.trim();
  return SAFE_LINK.test(trimmed) ? trimmed : undefined;
}

/**
 * `breaks`: a single newline is a line break, as people type notes - line by
 * line - not as Markdown's paragraphs-of-reflowed-lines assume.
 */
export function markdownTree(source: string): MdNode[] {
  return blocks(new Lexer({ gfm: true, breaks: true }).lex(source));
}

const element = (
  tag: MdTag,
  children: readonly MdNode[],
  extra: {
    href?: string;
    checked?: boolean;
    start?: number;
    asset?: string;
    alt?: string;
  } = {},
): MdNode => ({ tag, children, ...extra });

function blocks(tokens: readonly Token[]): MdNode[] {
  const out: MdNode[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
      case 'def':
        break;
      case 'paragraph':
        out.push(element('p', inline((token as Tokens.Paragraph).tokens)));
        break;
      case 'heading': {
        const heading = token as Tokens.Heading;
        const depth = Math.min(6, Math.max(1, heading.depth));
        out.push(element(`h${depth}` as MdTag, inline(heading.tokens)));
        break;
      }
      case 'code':
        out.push(
          element('pre', [element('code', [{ text: (token as Tokens.Code).text }])]),
        );
        break;
      case 'blockquote':
        out.push(element('blockquote', blocks((token as Tokens.Blockquote).tokens)));
        break;
      case 'list': {
        const list = token as Tokens.List;
        const start =
          typeof list.start === 'number' && list.start !== 1 ? list.start : undefined;
        out.push(
          element(
            list.ordered ? 'ol' : 'ul',
            list.items.map((item) => element('li', blocks(item.tokens))),
            start === undefined ? {} : { start },
          ),
        );
        break;
      }
      case 'checkbox':
        out.push(
          element('checkbox', [], { checked: (token as Tokens.Checkbox).checked }),
        );
        break;
      case 'text': {
        // A tight list item's text: inline content, no paragraph around it.
        const text = token as Tokens.Text;
        out.push(
          ...(text.tokens !== undefined ? inline(text.tokens) : [{ text: text.text }]),
        );
        break;
      }
      case 'hr':
        out.push(element('hr', []));
        break;
      case 'table': {
        const table = token as Tokens.Table;
        const row = (cells: readonly Tokens.TableCell[], tag: 'th' | 'td') =>
          element(
            'tr',
            cells.map((cell) => element(tag, inline(cell.tokens))),
          );
        out.push(
          element('table', [
            row(table.header, 'th'),
            ...table.rows.map((r) => row(r, 'td')),
          ]),
        );
        break;
      }
      default:
        // Raw HTML among the rest: shown as the text it is, never run.
        out.push(element('p', [{ text: token.raw }]));
    }
  }
  return out;
}

function inline(tokens: readonly Token[] | undefined): MdNode[] {
  const out: MdNode[] = [];
  for (const token of tokens ?? []) {
    switch (token.type) {
      case 'text': {
        const text = token as Tokens.Text;
        out.push(
          ...(text.tokens !== undefined ? inline(text.tokens) : [{ text: text.text }]),
        );
        break;
      }
      case 'escape':
        out.push({ text: (token as Tokens.Escape).text });
        break;
      case 'strong':
        out.push(element('strong', inline((token as Tokens.Strong).tokens)));
        break;
      case 'em':
        out.push(element('em', inline((token as Tokens.Em).tokens)));
        break;
      case 'del':
        out.push(element('del', inline((token as Tokens.Del).tokens)));
        break;
      case 'codespan':
        out.push(element('code', [{ text: (token as Tokens.Codespan).text }]));
        break;
      case 'br':
        out.push(element('br', []));
        break;
      case 'link': {
        const link = token as Tokens.Link;
        const asset = assetOf(link.href);
        if (asset !== undefined) {
          out.push(element('file', inline(link.tokens), { asset }));
          break;
        }
        const href = safeHref(link.href);
        const children = inline(link.tokens);
        out.push(...(href === undefined ? children : [element('a', children, { href })]));
        break;
      }
      case 'image': {
        // A link to the image, never the image: loading it would tell its
        // server that the note was opened, and by whom.
        const image = token as Tokens.Image;
        const asset = assetOf(image.href);
        if (asset !== undefined) {
          out.push(element('img', [], { asset, alt: image.text }));
          break;
        }
        const href = safeHref(image.href);
        const label = { text: `🖼 ${image.text || image.href}` };
        out.push(href === undefined ? label : element('a', [label], { href }));
        break;
      }
      case 'checkbox':
        out.push(
          element('checkbox', [], { checked: (token as Tokens.Checkbox).checked }),
        );
        break;
      default:
        // Inline HTML, and anything newer than this list: as its text.
        out.push({ text: token.raw });
    }
  }
  return out;
}
