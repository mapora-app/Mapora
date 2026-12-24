import { describe, expect, it } from 'vitest';
import { VERSION, programLine } from './program.ts';

describe('the line that runs this program again', () => {
  it('names the script when run from the source', () => {
    expect(VERSION).toBeUndefined();
    expect(programLine('C:\\My code\\main.ts')).toBe('node "C:\\My code\\main.ts"');
  });

  it('is the installed command, or npx where npx started it', () => {
    const at = (script: string) => programLine(script, true);
    expect(at('/usr/local/lib/node_modules/mapora/mapora.js')).toBe('mapora');
    expect(at('/home/me/.npm/_npx/1a2b/node_modules/mapora/mapora.js')).toBe(
      'npx mapora',
    );
    expect(at('C:\\npm-cache\\_npx\\1a2b\\node_modules\\mapora\\mapora.js')).toBe(
      'npx mapora',
    );
  });
});
