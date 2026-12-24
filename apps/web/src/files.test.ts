/**
 * Telling a cancelled picker from a refused one. Both arrive as AbortError;
 * only the time it took tells them apart.
 */
import { describe, expect, it } from 'vitest';
import { PickerRefused, unlessCancelled } from './files.ts';

/** A clock that moves only when the fake picker says it took time. */
function picker(ms: number, outcome: 'abort' | 'fail' | 'pick') {
  let time = 1000;
  const now = (): number => time;
  const pick = async (): Promise<string> => {
    time += ms;
    if (outcome === 'abort')
      throw new DOMException('The user aborted a request.', 'AbortError');
    if (outcome === 'fail') throw new DOMException('Not allowed.', 'NotAllowedError');
    return 'map.mmap';
  };
  return { pick, now };
}

describe('the file picker', () => {
  it('is a cancel - nothing to do - when a person closed it', async () => {
    const { pick, now } = picker(2400, 'abort');
    expect(await unlessCancelled(pick, now)).toBeNull();
  });

  it('is refused, and says so, when it "closed" faster than anyone could', async () => {
    // What the Claude app's built-in browser does: 43 ms, no dialog.
    const { pick, now } = picker(43, 'abort');
    await expect(unlessCancelled(pick, now)).rejects.toBeInstanceOf(PickerRefused);
  });

  it('passes a pick through, and any other failure', async () => {
    const ok = picker(900, 'pick');
    expect(await unlessCancelled(ok.pick, ok.now)).toBe('map.mmap');
    const bad = picker(10, 'fail');
    await expect(unlessCancelled(bad.pick, bad.now)).rejects.toThrow('Not allowed.');
  });
});
