// oxlint-disable-next-line antislop/no-unsafe-dictionary-type -- a module imported by path has no static export types; `distribution-entries.ts` narrows each export before use
export type EntryModule = Readonly<Record<string, unknown>>

/** One plugin package a release build ships with a built-in entry: its name and the chunk that holds its `./builtin` module. */
export interface BundledEntryModule {
  readonly package: string
  readonly load: () => Promise<EntryModule>
}

/**
 * The distribution's plugin index as a release build embeds it: `apps/cli/build.ts` replaces this module with the
 * default profile's packages, each with the `import()` of its entry chunk (a bundler cannot follow `import(path)`). A
 * source run reads `null` and indexes the checkout's plugin packages instead (`distribution-entries.ts`).
 */
export const bundledDistribution: ReadonlyArray<BundledEntryModule> | null = null
