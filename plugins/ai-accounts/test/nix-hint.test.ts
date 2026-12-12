import { assert, describe, it } from '@effect/vitest'
import { installStepOf } from '../src/harness.ts'
import type { VersionRow } from '../src/version-contract.ts'

/**
 * A Nix store copy that no profile owns belongs to a configuration (`/run/current-system`, home-manager, nix-darwin):
 * notrecode does not rebuild it, so the hint names what a person runs instead. Those are the three public commands; the
 * owner's own activation alias is not one of them and means nothing on another machine.
 */
const storeCopy: VersionRow = {
  provider: 'claude',
  executable: 'claude',
  resolvedPath: '/run/current-system/sw/bin/claude',
  realPath: `/nix/store/${'0'.repeat(32)}-claude-code-2.0.1/bin/claude`,
  shadowedPaths: [],
  installedState: 'installed',
  version: '2.0.1',
  rawVersion: '2.0.1 (Claude Code)',
  versionKind: 'semver',
  installOwner: 'nix',
  ownerEvidence: '`/run/current-system` owns the copy: its store path is not in a profile',
  latestState: 'fresh',
  latest: '2.0.2',
  latestSource: 'registry',
  observedAt: 0,
  hint: '',
}

describe('nix-system harness hint', () => {
  it('names the configuration rebuilds a person runs, and no private activation alias', () => {
    const step = installStepOf(storeCopy)
    assert.isDefined(step)
    assert.strictEqual(step?.kind, 'nix-system')
    assert.include(step?.hint ?? '', 'nixos-rebuild switch')
    assert.include(step?.hint ?? '', 'home-manager switch')
    assert.include(step?.hint ?? '', 'darwin-rebuild switch')
    assert.notInclude(step?.hint ?? '', 'nixapply')
  })
})
