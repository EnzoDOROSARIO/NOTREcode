/**
 * Import-free, so the entry (`main.ts`) inlines it and answers `mao --version` without loading a chunk: the package
 * version alone, and the commit `apps/cli/build.ts` built the bundle from when it recorded one.
 */
declare global {
  /**
   * Injected by `apps/cli/build.ts` through rolldown's `transform.define`, which replaces `globalThis.MAO_SOURCE_COMMIT`
   * with the checkout's `git rev-parse HEAD`: what a bug report needs to name the build. Undeclared when `mao` runs from
   * sources, or when a tarball build had no Git metadata.
   */
  var MAO_SOURCE_COMMIT: string | undefined
}

export const version = '0.0.3'

/** The build stamp, short enough for one line: `0.0.1 (source 2721c4a4)`, or the bare version from a source run. */
export const versionLabel = globalThis.MAO_SOURCE_COMMIT === undefined ? version : `${version} (source ${globalThis.MAO_SOURCE_COMMIT.slice(0, 12)})`
