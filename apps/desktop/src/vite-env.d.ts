// The shared stylesheet is imported for its side effect, and this TypeScript
// checks even those. Declared here rather than through
// `/// <reference types="vite/client" />`, which points at a types-only
// package path the boundaries gate cannot resolve.
declare module '*.css';

// The interactive HTML export's viewer, bundled whole for a page to carry
// inline - packages/ui/viewer-plugin.ts.
declare module 'virtual:mapora-viewer' {
  const script: string;
  export default script;
}
