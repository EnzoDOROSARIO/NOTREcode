import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'

/**
 * What a release artifact passed before anything may run it. `sums` says whether the file is the one SHA256SUMS names, and
 * `attestation` whether GitHub's build provenance covers it. `trusted` needs both: a digest from the same origin as the
 * bytes proves the download is not corrupt, never that the release was built by this repository's workflow.
 */
const SumsVerdict = Schema.Literals(['match', 'mismatch', 'missing-entry', 'unreadable'])
const AttestationVerdict = Schema.Literals(['verified', 'failed', 'unavailable', 'skipped'])

export const ReleaseTrust = Schema.Struct({
  /** The file the verdict is about, as given. */
  artifact: Schema.String,
  /** The release version the tag was derived from, when the caller named one. */
  version: Schema.NullOr(Schema.String),
  /** SHA-256 of the bytes on disk, lowercase hex: computed here, never taken from the artifact. */
  digest: Schema.String,
  /** The digest SHA256SUMS names for this file, when it lists the artifact's basename. */
  expectedDigest: Schema.NullOr(Schema.String),
  sums: SumsVerdict,
  attestation: AttestationVerdict,
  /** Only true when the digest matched AND a provenance attestation verified for the configured repository and tag. */
  trusted: Schema.Boolean,
  /** The repository the attestation had to name (`releases.trust.repository`). */
  repository: Schema.String,
  /** The workflow the attestation had to come from, `<repository>/<workflow>`. */
  signerWorkflow: Schema.String,
  /** The source ref the attestation had to be built from (`refs/tags/cli-v<version>`). */
  sourceRef: Schema.NullOr(Schema.String),
  /** What the verifier answered, bounded and redacted: the sentence a person reads, not a log. */
  evidence: Schema.String,
  /** One actionable sentence: the exact command to run, or which setting names the trust root. */
  hint: Schema.String,
})
export type ReleaseTrust = typeof ReleaseTrust.Type

/** The release verifier could not read what it was pointed at; nothing was executed and nothing is trusted. */
export class ReleaseTrustUnavailable extends Schema.TaggedError<ReleaseTrustUnavailable>()('ReleaseTrustUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const releasesVerify = defineOperation({
  id: 'releases.verify',
  kind: 'query',
  exposure: ['admin'],
  description:
    'Verify a downloaded notrecode release binary before anything runs it: its SHA-256 must match SHA256SUMS, AND a Sigstore build-provenance attestation must verify for the configured release repository, workflow and `cli-v*` tag (through `gh attestation verify`). Runs nothing from the artifact; anything missing fails closed with the command to run instead.',
  input: Schema.Struct({
    artifact: Schema.String.annotate({ description: 'Path to the downloaded release binary.' }),
    sums: Schema.optionalKey(Schema.String).annotate({ description: 'Path to SHA256SUMS. Default: `SHA256SUMS` next to the artifact.' }),
    version: Schema.optionalKey(Schema.String).annotate({
      description: 'The release version the artifact claims (`0.0.1`), which names the tag `cli-v0.0.1`. Default: read from the `cli-v*` ref when given.',
    }),
    ref: Schema.optionalKey(Schema.String).annotate({ description: 'The exact source ref to verify, when it is not `refs/tags/cli-v<version>`.' }),
    repository: Schema.optionalKey(Schema.String).annotate({ description: 'Override `releases.trust.repository` for this check (`owner/name`).' }),
    workflow: Schema.optionalKey(Schema.String).annotate({ description: 'Override `releases.trust.workflow` for this check.' }),
  }),
  output: ReleaseTrust,
  error: ReleaseTrustUnavailable,
})
