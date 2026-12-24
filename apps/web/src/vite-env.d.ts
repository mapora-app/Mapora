// The two things this app takes from Vite at compile time, declared here
// rather than through `/// <reference types="vite/client" />`: that points at
// a types-only package path the boundaries gate cannot resolve.
declare module '*.css';

interface ImportMetaEnv {
  readonly PROD: boolean;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// The interactive HTML export's viewer, bundled whole for a page to carry
// inline - packages/ui/viewer-plugin.ts.
declare module 'virtual:mapora-viewer' {
  const script: string;
  export default script;
}
