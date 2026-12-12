/**
 * Import-free but for the build stamp (itself import-free), so the entry (`main.ts`) inlines both and answers
 * `notre --version` without loading a chunk: the package version alone, and the commit `apps/cli/build.ts` built the
 * bundle from when it recorded one.
 */
import { notrecodeVersion } from '@notrecode/runtime-contracts/build-stamp'

/** Bumped by a release in `@notrecode/runtime-contracts/build-stamp`, which `installation.version` reads too. */
export const version = notrecodeVersion

/** The build stamp, short enough for one line: `0.0.1 (source 2721c4a4)`, or the bare version from a source run. */
export const versionLabel = globalThis.NOTRE_SOURCE_COMMIT === undefined ? version : `${version} (source ${globalThis.NOTRE_SOURCE_COMMIT.slice(0, 12)})`
