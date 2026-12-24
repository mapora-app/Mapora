/**
 * The pictures notes show, each read once and kept as an object URL - for
 * the map that is open.
 *
 * Kept by content hash, but whether a picture is there at all is up to the
 * map's folder, so opening a map - another one, or the same one again -
 * forgets them all. It was keyed by document id once, and every map made
 * with New shared one: moving between two of them kept the first one's
 * pictures, and its gaps.
 */
export class PictureUrls {
  readonly #read: (sha256: string) => Promise<string | undefined>;
  readonly #revoke: (url: string) => void;
  readonly #urls = new Map<string, Promise<string | undefined>>();
  #opening: number | undefined = undefined;

  /** `read` makes a picture's URL, or says the map has no such picture; `revoke` lets a URL go. */
  constructor(
    read: (sha256: string) => Promise<string | undefined>,
    revoke: (url: string) => void = (url) => URL.revokeObjectURL(url),
  ) {
    this.#read = read;
    this.#revoke = revoke;
  }

  /** Which opening of a map is showing - `MapView.openCount`. A different one forgets every picture. */
  showing(opening: number): void {
    if (opening === this.#opening) return;
    for (const url of this.#urls.values()) {
      void url.then((u) => {
        if (u !== undefined) this.#revoke(u);
      });
    }
    this.#urls.clear();
    this.#opening = opening;
  }

  /** The picture's URL, read the first time it is asked for - `undefined` when the map lacks it. */
  url(sha256: string): Promise<string | undefined> {
    let url = this.#urls.get(sha256);
    if (url === undefined) {
      url = this.#read(sha256);
      this.#urls.set(sha256, url);
    }
    return url;
  }
}
