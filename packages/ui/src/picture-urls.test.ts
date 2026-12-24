import { describe, expect, it } from 'vitest';
import { PictureUrls } from './picture-urls.ts';

/** A cache over a folder the test changes, counting reads and keeping what was let go. */
function over(folder: Map<string, string>) {
  const reads: string[] = [];
  const revoked: string[] = [];
  const pictures = new PictureUrls(
    (sha256) => {
      reads.push(sha256);
      return Promise.resolve(folder.get(sha256));
    },
    (url) => revoked.push(url),
  );
  return { pictures, reads, revoked };
}

describe('PictureUrls', () => {
  it('reads a picture once while the same map stays open', async () => {
    const { pictures, reads } = over(new Map([['aa', 'blob:aa']]));
    pictures.showing(0);
    expect(await pictures.url('aa')).toBe('blob:aa');
    pictures.showing(0);
    expect(await pictures.url('aa')).toBe('blob:aa');
    expect(reads).toEqual(['aa']);
  });

  it("does not carry a map's pictures, or its gaps, into the next map opened", async () => {
    const folder = new Map([['aa', 'blob:aa']]);
    const { pictures, revoked } = over(folder);
    pictures.showing(0);
    expect(await pictures.url('aa')).toBe('blob:aa');
    expect(await pictures.url('bb')).toBeUndefined();

    // Another map, which has bb and not aa - with the same document id, as
    // every map made with New once had.
    folder.clear();
    folder.set('bb', 'blob:bb');
    pictures.showing(1);
    expect(await pictures.url('aa')).toBeUndefined();
    expect(await pictures.url('bb')).toBe('blob:bb');
    expect(revoked).toEqual(['blob:aa']);
  });

  it('reads again when the same map is opened again', async () => {
    const folder = new Map<string, string>();
    const { pictures, reads } = over(folder);
    pictures.showing(0);
    expect(await pictures.url('aa')).toBeUndefined();
    folder.set('aa', 'blob:aa'); // put in the folder from outside meanwhile
    pictures.showing(1);
    expect(await pictures.url('aa')).toBe('blob:aa');
    expect(reads).toEqual(['aa', 'aa']);
  });
});
