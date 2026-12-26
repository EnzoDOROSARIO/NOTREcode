/**
 * The Vite environment this page reads; the repository has no `vite/client` types (`tsconfig` `types: ["node"]`). A module
 * that reads `import.meta.env.DEV` imports this file for its types alone (`import type {}`): a declaration it merely hopes
 * another module loaded is missing as soon as a typecheck reaches one without the other.
 */
declare global {
  interface ImportMetaEnv {
    /** `true` while a dev server transforms the module, a literal `false` in a build. */
    readonly DEV: boolean
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv
  }
}

export {}
