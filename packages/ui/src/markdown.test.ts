import { describe, expect, it } from 'vitest';
import { markdownTree, safeHref, type MdNode } from './markdown.ts';

const NL = String.fromCharCode(10);

/** Every text in a tree, in order - what a reader would see. */
function textOf(nodes: readonly MdNode[]): string {
  return nodes.map((n) => ('text' in n ? n.text : textOf(n.children))).join('');
}

/** Every element's tag, depth first. */
function tags(nodes: readonly MdNode[]): string[] {
  return nodes.flatMap((n) => ('text' in n ? [] : [n.tag, ...tags(n.children)]));
}

function find(nodes: readonly MdNode[], tag: string): MdNode[] {
  return nodes.flatMap((n) =>
    'text' in n ? [] : [...(n.tag === tag ? [n] : []), ...find(n.children, tag)],
  );
}

describe('a note in Markdown', () => {
  it('becomes headings, emphasis, code, lists and quotes', () => {
    const tree = markdownTree(
      '## Plan\n\n**bold** *it* ~~gone~~ `x<y`\n\n- one\n- two\n\n3. three\n4. four\n\n> said\n\n---',
    );
    expect(tags(tree)).toEqual([
      'h2',
      'p',
      'strong',
      'em',
      'del',
      'code',
      'ul',
      'li',
      'li',
      'ol',
      'li',
      'li',
      'blockquote',
      'p',
      'hr',
    ]);
    expect(find(tree, 'ol')[0]).toMatchObject({ start: 3 });
    // Code keeps what was typed, angle brackets and all.
    expect(textOf(find(tree, 'code'))).toBe('x<y');
  });

  it('keeps a line typed on its own as a line', () => {
    expect(tags(markdownTree('first\nsecond'))).toEqual(['p', 'br']);
  });

  it('turns task items into checkboxes', () => {
    const boxes = find(markdownTree('- [ ] todo\n- [x] done'), 'checkbox');
    expect(boxes.map((b) => ('checked' in b ? b.checked : undefined))).toEqual([
      false,
      true,
    ]);
  });

  it('keeps tables', () => {
    const tree = markdownTree('| a | b |\n|---|---|\n| 1 | 2 |');
    expect(tags(tree)).toEqual(['table', 'tr', 'th', 'th', 'tr', 'td', 'td']);
    expect(textOf(tree)).toBe('ab12');
  });
});

// A note is text from a file someone sent you.
describe('a hostile note', () => {
  it('shows raw HTML as the text it is - no element for it, nothing run', () => {
    const source = '<img src=x onerror="alert(1)"> and <script>alert(2)</script>';
    const tree = markdownTree(source);
    expect(tags(tree).every((t) => t === 'p')).toBe(true);
    expect(textOf(tree)).toContain('<img src=x onerror="alert(1)">');
    expect(textOf(tree)).toContain('<script>');
    // On a line of its own, HTML is a block, and takes another path: the same.
    const block = markdownTree(
      'text' + NL + NL + '<div onmouseover="steal()">hover me</div>' + NL + NL + 'more',
    );
    expect(tags(block)).toEqual(['p', 'p', 'p']);
    expect(textOf(block)).toContain('<div onmouseover="steal()">hover me</div>');
    const inline = markdownTree('a <b onclick="x()">b</b> c');
    expect(tags(inline)).toEqual(['p']);
    expect(textOf(inline)).toBe('a <b onclick="x()">b</b> c');
  });

  it('keeps only web and mail links; the rest stay as their text', () => {
    const tree = markdownTree(
      '[web](https://example.com) [mail](mailto:a@b.c) [js](javascript:alert(1)) [data](data:text/html,x) [file](file:///C:/x)',
    );
    const links = find(tree, 'a');
    expect(links.map((l) => ('href' in l ? l.href : undefined))).toEqual([
      'https://example.com',
      'mailto:a@b.c',
    ]);
    expect(textOf(tree)).toContain('js');
    expect(safeHref(' JavaScript:alert(1)')).toBeUndefined();
    expect(safeHref('HTTPS://x.y')).toBe('HTTPS://x.y');
  });

  it('never loads an image - it is a link to one', () => {
    const tree = markdownTree('![tracker](https://example.com/pixel.png)');
    expect(tags(tree)).toEqual(['p', 'a']);
    expect(find(tree, 'a')[0]).toMatchObject({ href: 'https://example.com/pixel.png' });
    expect(textOf(tree)).toBe('🖼 tracker');
  });
});

describe("a note's own files", () => {
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);

  it('are a picture and a file, named by their hash and nothing else', () => {
    const tree = markdownTree(`![floor plan](asset:${A})\n[Quote.pdf](asset:${B})`);
    const p = tree[0] as { children: readonly unknown[] };
    expect(p.children).toContainEqual({
      tag: 'img',
      children: [],
      asset: A,
      alt: 'floor plan',
    });
    expect(p.children).toContainEqual({
      tag: 'file',
      children: [{ text: 'Quote.pdf' }],
      asset: B,
    });
  });

  it('are never reached through anything but an exact hash', () => {
    for (const href of [
      `asset:${A.toUpperCase()}`,
      `asset:../${A}`,
      'asset:abc',
      `asset:${A}x`,
    ]) {
      const tree = JSON.stringify(markdownTree(`![x](${href}) [y](${href})`));
      expect(tree, href).not.toContain('"asset"');
      expect(tree, href).not.toContain('"img"');
    }
  });

  it('leave a web picture a link to it, never loaded', () => {
    const tree = JSON.stringify(
      markdownTree('![tracker](https://example.com/pixel.png)'),
    );
    expect(tree).not.toContain('"img"');
    expect(tree).toContain('"href":"https://example.com/pixel.png"');
  });
});

describe('where a link goes', () => {
  it('is said beside its words, unless they already say it', async () => {
    const { destinationOf } = await import('./markdown-dom.ts');
    expect(destinationOf('https://evil.example/login', 'bank.com')).toBe('evil.example');
    expect(destinationOf('https://bank.com/login', 'bank.com')).toBeUndefined();
    expect(
      destinationOf('https://docs.example.org/x', 'the docs at docs.example.org'),
    ).toBeUndefined();
    expect(destinationOf('mailto:someone@example.com', 'write to us')).toBe(
      'someone@example.com',
    );
    expect(destinationOf('not a url', 'x')).toBeUndefined();
  });
});
