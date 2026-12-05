/**
 * What this build of maocode is: its version, and the commit and commit time `apps/cli/build.ts` stamps into a bundle.
 * Import-free, so the CLI's entry inlines it and `mao --version` loads no chunk; `system.version` reads the same values.
 */
declare global {
  /**
   * Injected by `apps/cli/build.ts` through rolldown's `transform.define`, which replaces `globalThis.MAO_SOURCE_COMMIT`
   * with the checkout's `git rev-parse HEAD`: what a bug report needs to name the build. Undeclared when `mao` runs from
   * sources, or when a tarball build had no Git metadata.
   */
  var MAO_SOURCE_COMMIT: string | undefined
  /** The same build's commit time (`git log -1 --format=%cI`), when `MAO_SOURCE_COMMIT` is stamped. */
  var MAO_SOURCE_TIME: string | undefined
}

/** The release version: a release bumps it here (`chore(release): version x.y.z`). */
export const maocodeVersion = '0.0.3'

/** The repository releases are published from: a commit's page is `<sourceRepository>/commit/<sha>`. */
export const sourceRepository = 'https://github.com/astahmer/maocode'
