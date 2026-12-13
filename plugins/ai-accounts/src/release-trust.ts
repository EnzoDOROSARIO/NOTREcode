import { Effect, FileSystem, Option, Path, PlatformError } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type ReleaseTrust, ReleaseTrustUnavailable } from './release-trust-contract.ts'
import { boundedText } from './version-registry.ts'
import { findOnPath } from '@notrecode/runtime-contracts/which'

/**
 * What a machine accepts before it runs a downloaded notrecode binary, in the order that fails closed: the file's SHA-256
 * must be the one SHA256SUMS names, and GitHub's build-provenance attestation for the release repository, workflow and
 * `cli-v*` tag must verify. A same-origin checksum is corruption detection, not authenticity: the attestation is the
 * trust root, and without `gh` on PATH nothing is trusted — a hint names the command that would decide it.
 */
export interface ReleaseTrustSettings {
  /** `owner/name` the attestation must name: `releases.trust.repository`, default `astahmer/notrecode`. */
  readonly repository: string
  /** The workflow the release binary was built by, inside `repository`. */
  readonly workflow: string
  /** The tag prefix a release version completes: `refs/tags/cli-v` + `0.0.1`. */
  readonly refPrefix: string
}

const defaultReleaseTrust: ReleaseTrustSettings = {
  repository: 'astahmer/notrecode',
  workflow: '.github/workflows/release-cli.yml',
  refPrefix: 'refs/tags/cli-v',
}

/**
 * The artifact's SHA-256 as lowercase hex, through the `Digest` service. The layer is built here for now: the plugin's
 * setup builds its crypto once for provisioning and this path has no handle on it yet, and Q1 moves `Digest` into the
 * runtime so one build serves every plugin.
 */
const sha256 = (bytes: Uint8Array) =>
  Effect.flatMap(Digest.Digest, digest => digest.digestHex(Digest.sha256, Uint8Array.from(bytes))).pipe(Effect.provide(Digest.layerWebCrypto))

/** Installer output a person reads: bounded, and never a credential a tool may have printed. */
const redact = (text: string) => text.replace(/(?:token|password|secret)\s*[=:]\s*\S+/giu, '$1 [redacted]').slice(0, 300)

/** `<hex>  <name>` lines, the form `sha256sum` and `shasum -a 256` write; a `*` marks a binary-mode entry. */
const sumsEntry = (text: string, artifact: string) => {
  const name = artifact.split(/[\\/]/u).at(-1) ?? artifact
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/u.exec(line.trim())
    if (match === null) continue
    const listed = (match[2] ?? '').replace(/^\.\//u, '')
    if (listed === name || (listed.split(/[\\/]/u).at(-1) ?? listed) === name) return (match[1] ?? '').toLowerCase()
  }
}

export const makeReleaseTrust = (deps: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly settings: ReleaseTrustSettings
  readonly timeoutMs: number
}) => {
  const ghVerify = Effect.fn('release trust attestation')(function* (input: {
    readonly gh: string
    readonly artifact: string
    readonly repository: string
    readonly signerWorkflow: string
    readonly sourceRef: string
  }): Effect.fn.Return<{ readonly state: 'verified' | 'failed'; readonly evidence: string }> {
    const capture = Effect.gen(function* () {
      const child = yield* deps.spawner.spawn(
        ChildProcess.make(
          input.gh,
          ['attestation', 'verify', input.artifact, '--repo', input.repository, '--signer-workflow', input.signerWorkflow, '--source-ref', input.sourceRef],
          { extendEnv: true, stdin: 'ignore', forceKillAfter: '2 seconds' },
        ),
      )
      const captured = yield* Effect.all(
        { exitCode: child.exitCode, stdout: boundedText(child.stdout, 4_096), stderr: boundedText(child.stderr, 4_096) },
        { concurrency: 'unbounded' },
      )

      return { kind: 'exit', ...captured } as const
    }).pipe(Effect.scoped)
    const answer = yield* Effect.timeoutOrElse(capture, { duration: deps.timeoutMs, orElse: () => Effect.succeed({ kind: 'timeout' } as const) }).pipe(
      Effect.catchIf(
        error => error === 'output-limit',
        () => Effect.succeed({ kind: 'failed', message: 'the verifier printed more than 4 KB, so it was stopped' } as const),
      ),
      Effect.catchIf(PlatformError.isPlatformError, () => Effect.succeed({ kind: 'failed', message: 'the verifier could not be started' } as const)),
    )

    if (answer.kind === 'timeout') return { state: 'failed', evidence: `gh did not answer within ${Math.round(deps.timeoutMs / 1000)} s` } as const
    if (answer.kind === 'failed') return { state: 'failed', evidence: answer.message } as const
    const said = redact(answer.stderr.trim().length > 0 ? answer.stderr.trim() : answer.stdout.trim())
    if (answer.exitCode === 0) return { state: 'verified', evidence: `gh attestation verify accepted the ${input.sourceRef} provenance` } as const
    return { state: 'failed', evidence: said.length === 0 ? `gh attestation verify exited ${answer.exitCode}` : said } as const
  })

  const verify = Effect.fn('release verify')(function* (input: {
    readonly artifact: string
    readonly sums?: string | undefined
    readonly version?: string | undefined
    readonly ref?: string | undefined
    readonly repository?: string | undefined
    readonly workflow?: string | undefined
  }): Effect.fn.Return<ReleaseTrust, ReleaseTrustUnavailable> {
    const repository = input.repository ?? deps.settings.repository
    const workflow = input.workflow ?? deps.settings.workflow
    const signerWorkflow = `${repository}/${workflow.replace(/^\.\//u, '')}`
    const sourceRef = input.ref ?? (input.version === undefined ? null : `${deps.settings.refPrefix}${input.version}`)
    const answer = (fields: Pick<ReleaseTrust, 'digest' | 'expectedDigest' | 'sums' | 'attestation' | 'trusted' | 'evidence' | 'hint'>): ReleaseTrust => ({
      artifact: input.artifact,
      version: input.version ?? null,
      repository,
      signerWorkflow,
      sourceRef,
      ...fields,
    })
    const bytes = yield* deps.fs.readFile(input.artifact).pipe(
      Effect.mapError(
        () =>
          new ReleaseTrustUnavailable({
            message: `${input.artifact} could not be read, so nothing was verified.`,
            hint: 'Download the release artifact first, then verify the file it wrote: `notre releases verify <file> --version <release>`.',
          }),
      ),
    )
    const digest = yield* sha256(bytes)
    const sumsPath = input.sums ?? deps.path.join(deps.path.dirname(deps.path.resolve(input.artifact)), 'SHA256SUMS')
    const sumsText = yield* deps.fs.readFileString(sumsPath).pipe(Effect.option)
    const expectedDigest = Option.isSome(sumsText) ? sumsEntry(sumsText.value, input.artifact) : undefined
    const untrustedSums = (sums: ReleaseTrust['sums'], evidence: string, hint: string): ReleaseTrust =>
      answer({ digest, expectedDigest: expectedDigest ?? null, sums, attestation: 'skipped', trusted: false, evidence, hint })
    if (Option.isNone(sumsText))
      return untrustedSums(
        'unreadable',
        `no SHA256SUMS was readable at ${sumsPath}`,
        'Pass `--sums <file>` (the SHA256SUMS published with the release), or download it next to the artifact: an artifact alone is never trusted.',
      )
    if (expectedDigest === undefined)
      return untrustedSums(
        'missing-entry',
        `${sumsPath} lists no digest for ${deps.path.basename(input.artifact)}`,
        'Check the file name against the release: SHA256SUMS must name this exact artifact, or nothing proves which bytes it is.',
      )
    if (expectedDigest !== digest)
      return untrustedSums(
        'mismatch',
        `SHA-256 ${digest} does not match the ${expectedDigest} SHA256SUMS lists`,
        'Download the artifact again from the release page, then re-verify: a digest that does not match is never run.',
      )
    if (sourceRef === null)
      return answer({
        digest,
        expectedDigest,
        sums: 'match',
        attestation: 'unavailable',
        trusted: false,
        evidence: 'the digest matches, but no release tag was named so no attestation could be checked',
        hint: 'Pass `--version <release>` (the `cli-v` tag) or `--ref refs/tags/cli-v<release>`: provenance is verified against that tag.',
      })
    const gh = yield* findOnPath(deps)('gh')
    if (Option.isNone(gh))
      return answer({
        digest,
        expectedDigest,
        sums: 'match',
        attestation: 'unavailable',
        trusted: false,
        evidence: 'the digest matches, but `gh` is not installed so no attestation could be checked',
        hint: `Install the GitHub CLI, then run \`gh attestation verify ${input.artifact} --repo ${repository} --signer-workflow ${signerWorkflow} --source-ref ${sourceRef}\`: a release binary is not run without its provenance.`,
      })
    const attestation = yield* ghVerify({ gh: gh.value, artifact: input.artifact, repository, signerWorkflow, sourceRef })

    if (attestation.state === 'verified')
      return answer({
        digest,
        expectedDigest,
        sums: 'match',
        attestation: 'verified',
        trusted: true,
        evidence: attestation.evidence,
        hint: 'Trusted: the digest matches SHA256SUMS and the release provenance verifies, so this binary may run.',
      })
    return answer({
      digest,
      expectedDigest,
      sums: 'match',
      attestation: 'failed',
      trusted: false,
      evidence: attestation.evidence,
      hint: `Run \`gh attestation verify ${input.artifact} --repo ${repository} --signer-workflow ${signerWorkflow} --source-ref ${sourceRef}\` yourself to see why: an artifact without valid ${repository} provenance is never trusted.`,
    })
  })

  return { verify }
}

/** The trust settings a plugin option configures, defaults included: one place that names the release trust root. */
export const releaseTrustSettings = (
  configured: { readonly repository?: string | undefined; readonly workflow?: string | undefined; readonly refPrefix?: string | undefined } | undefined,
): ReleaseTrustSettings => ({
  repository: configured?.repository ?? defaultReleaseTrust.repository,
  workflow: configured?.workflow ?? defaultReleaseTrust.workflow,
  refPrefix: configured?.refPrefix ?? defaultReleaseTrust.refPrefix,
})
