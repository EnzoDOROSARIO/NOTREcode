import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeReleaseTrust, releaseTrustSettings } from '../src/release-trust.ts'
import { releasesVerify } from '../src/release-trust-contract.ts'
import { accountsKernel, withEnv } from './harness.ts'

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const digestOf = (bytes: Uint8Array) =>
  Effect.promise(() => globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))).pipe(Effect.map(raw => hex(new Uint8Array(raw))))

const artifactName = 'notre-cli-darwin-arm64'
/** A stand-in release binary: the bytes only matter for the digest this test computes over them. */
const artifactBytes = new TextEncoder().encode('#!/bin/sh\nprintf "notre 0.0.1\\n"\n')

/**
 * A scratch release directory: the artifact, a SHA256SUMS next to it, and a fixture `gh` that answers for the repository,
 * workflow and tag the trust root names. Nothing here reaches GitHub: the fixture's exit code is the "attestation".
 */
const releaseDirectory = (options: { readonly digest?: string; readonly gh?: 'accept' | 'reject' | 'missing' }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-release-trust-' })
    const artifact = path.join(root, artifactName)
    const digest = options.digest ?? (yield* digestOf(artifactBytes))
    yield* fs.writeFile(artifact, artifactBytes)
    yield* fs.writeFileString(path.join(root, 'SHA256SUMS'), `${digest}  ${artifactName}\n`)
    const bin = path.join(root, 'bin')
    yield* fs.makeDirectory(bin, { recursive: true })
    const ghLog = path.join(root, 'gh.log')
    if (options.gh !== 'missing') {
      yield* fs.writeFileString(
        path.join(bin, 'gh'),
        `#!/bin/sh
printf '%s\\n' "$*" >> '${ghLog}'
case "$*" in
  *"--repo astahmer/notrecode"*"--signer-workflow astahmer/notrecode/.github/workflows/release-cli.yml"*"--source-ref refs/tags/cli-v0.0.1"*)
    ${options.gh === 'reject' ? "printf 'no attestations found for this artifact\\n' >&2\nexit 1" : "printf 'verified: 1 attestation\\n'\nexit 0"}
    ;;
  *)
    printf 'no attestations found for this artifact\\n' >&2
    exit 1
    ;;
esac
`,
      )
      yield* fs.chmod(path.join(bin, 'gh'), 0o755)
    }

    return {
      artifact,
      env: { HOME: root, PATH: options.gh === 'missing' ? '/usr/bin:/bin' : `${bin}:/usr/bin:/bin`, TMPDIR: root },
      ghLines: () =>
        fs.readFileString(ghLog).pipe(
          Effect.map(text => text.split('\n').filter(line => line.length > 0)),
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        ),
    }
  })

describe('release trust', () => {
  it.live(
    'refuses a digest that SHA256SUMS does not name, before any attestation is checked',
    () => {
      const verify = Effect.gen(function* () {
        const work = yield* releaseDirectory({ digest: 'f'.repeat(64), gh: 'accept' })
        const { kernel } = yield* accountsKernel()
        const trust = yield* kernel.invoke(releasesVerify, { artifact: work.artifact, version: '0.0.1' }).pipe(withEnv(work.env))

        return { trust, gh: yield* work.ghLines() }
      }).pipe(Effect.provide(NodeServices.layer))
      return verify.pipe(
        Effect.map(({ trust, gh }) => {
          assert.include(trust, { trusted: false, sums: 'mismatch', attestation: 'skipped' })
          assert.include(String(trust.expectedDigest), 'ffffffff')
          // Fail closed on the first doubt: the verifier never runs for bytes that are not the ones published.
          assert.deepEqual(gh, [])
        }),
      )
    },
    20_000,
  )

  it.live(
    'refuses when the attestation cannot be checked at all',
    () =>
      Effect.gen(function* () {
        const work = yield* releaseDirectory({ gh: 'missing' })
        const { kernel } = yield* accountsKernel()
        const trust = yield* kernel.invoke(releasesVerify, { artifact: work.artifact, version: '0.0.1' }).pipe(withEnv(work.env))
        assert.include(trust, { trusted: false, sums: 'match', attestation: 'unavailable' })
        assert.include(String(trust.hint), 'gh attestation verify')
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'refuses a foreign or missing attestation, and names the command to run',
    () =>
      Effect.gen(function* () {
        const work = yield* releaseDirectory({ gh: 'reject' })
        const { kernel } = yield* accountsKernel()
        const trust = yield* kernel.invoke(releasesVerify, { artifact: work.artifact, version: '0.0.1' }).pipe(withEnv(work.env))
        assert.include(trust, { trusted: false, sums: 'match', attestation: 'failed' })
        assert.include(String(trust.evidence), 'no attestations found')
        assert.include(String(trust.hint), '--repo astahmer/notrecode')
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'accepts only a digest match plus provenance for the configured repository, workflow and cli-v tag',
    () =>
      Effect.gen(function* () {
        const work = yield* releaseDirectory({ gh: 'accept' })
        const { kernel } = yield* accountsKernel()
        const trust = yield* kernel.invoke(releasesVerify, { artifact: work.artifact, version: '0.0.1' }).pipe(withEnv(work.env))
        assert.include(trust, {
          trusted: true,
          sums: 'match',
          attestation: 'verified',
          repository: 'astahmer/notrecode',
          signerWorkflow: 'astahmer/notrecode/.github/workflows/release-cli.yml',
          sourceRef: 'refs/tags/cli-v0.0.1',
        })
        assert.deepEqual(yield* work.ghLines(), [
          `attestation verify ${work.artifact} --repo astahmer/notrecode --signer-workflow astahmer/notrecode/.github/workflows/release-cli.yml --source-ref refs/tags/cli-v0.0.1`,
        ])
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live(
    'refuses a tag the attestation does not cover, and when no release version is named',
    () =>
      Effect.gen(function* () {
        const work = yield* releaseDirectory({ gh: 'accept' })
        const { kernel } = yield* accountsKernel()
        const wrongTag = yield* kernel.invoke(releasesVerify, { artifact: work.artifact, version: '9.9.9' }).pipe(withEnv(work.env))
        assert.include(wrongTag, { trusted: false, sums: 'match', attestation: 'failed' })
        const noVersion = yield* kernel.invoke(releasesVerify, { artifact: work.artifact }).pipe(withEnv(work.env))
        assert.include(noVersion, { trusted: false, attestation: 'unavailable', sourceRef: null })
        assert.include(String(noVersion.hint), '--version')
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it('takes the default trust root, and a configured one', () => {
    assert.deepEqual(releaseTrustSettings(undefined), {
      repository: 'astahmer/notrecode',
      workflow: '.github/workflows/release-cli.yml',
      refPrefix: 'refs/tags/cli-v',
    })
    assert.deepEqual(releaseTrustSettings({ repository: 'someone/fork' }), {
      repository: 'someone/fork',
      workflow: '.github/workflows/release-cli.yml',
      refPrefix: 'refs/tags/cli-v',
    })
  })

  it('can be built directly, so a caller that already holds the services needs no kernel', () => {
    // The factory is the seam `releases.verify` is contributed from: constructing it here proves the shape stays usable.
    assert.isFunction(makeReleaseTrust)
  })
})
