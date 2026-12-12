import { Schema } from 'effect'

/**
 * VISION 9.13: "Copilot and Vibe promise one account each until a second real login is proven", and plans/17 A5 asks the
 * same of Copilot on one machine. The Copilot CLI has no non-interactive status command and keeps its token in the OS
 * keychain, which notrecode refuses to read (`plugins/ai-accounts/README.md` decision 4), so no command can answer "are
 * these two profiles the same GitHub account". Only the owner can: they sign two scratch config homes in with two
 * subscriptions and say whether what the CLI showed differed.
 *
 * This module is the receipt of that run, and the only proof the claim accepts. It records what survives a sanitized
 * record — the CLI version, one label per scratch home, the plugin's own auth states, and three booleans plus one
 * attestation — and never a path, an e-mail, a login or a token. The owner writes the JSON by hand from
 * `verification/copilot-two-accounts.md`; this checker decides whether it proves anything, and every refusal names the
 * step to redo. A successful exit code is not identity evidence: a program exiting 0 says a login happened, not that a
 * second account did.
 */

/** The three answers `accounts.status` gives (`AuthState` in `plugins/ai-accounts/src/contracts.ts`). */
const AuthState = Schema.Literals(['authenticated', 'unauthenticated', 'unknown'])

/**
 * What two signed-in scratch profiles, a third signed-out one, and the owner's eyes can say. Exact: a receipt carrying
 * an authenticated identifier or a profile path fails to decode, because the one thing that must never be recorded is
 * the identity nobody needs.
 */
export const CopilotAccountReceipt = Schema.Struct({
  /** `copilot --version`, trimmed: both profiles ran the same binary. Never the build hash or an account. */
  cliVersion: Schema.String.check(Schema.isMaxLength(80)),
  /** Every inherited `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` and `GITHUB_TOKEN` was unset for both logins and both turns. */
  inheritedTokensUnset: Schema.Boolean,
  /** An implicit `gh auth token` fallback was ruled out as the one credential behind both profiles. */
  ghFallbackRuledOut: Schema.Boolean,
  /** What `accounts.status` answered for the first scratch profile after its own `accounts.login`. */
  profileA: AuthState,
  /** What `accounts.status` answered for the second scratch profile after its own `accounts.login`. */
  profileB: AuthState,
  /**
   * The owner's own, consent-only attestation: did the two signed-in profiles visibly show *different* authenticated
   * identities? `unknown` means they could not tell, which proves nothing either way.
   */
  identitiesDiffer: Schema.Literals(['yes', 'no', 'unknown']),
  /** After a turn as B: a turn as A again, and what `accounts.status` answered then. */
  returnToA: AuthState,
  /** A third scratch profile that never logged in. Any answer but `unauthenticated` is not a negative control. */
  signedOutProfile: AuthState,
})
export type CopilotAccountReceipt = typeof CopilotAccountReceipt.Type

/** What the checker decided, and every step still missing when it refuses. */
export interface ReceiptVerdict {
  readonly accepted: boolean
  /** One line per gap, each naming what to redo. Empty exactly when `accepted` is true. */
  readonly problems: ReadonlyArray<string>
}

/**
 * Decode with `onExcessProperty: 'error'`: a receipt recording an identifier, a path or a token would otherwise decode
 * silently, which is how a secret ends up in a verification artifact.
 */
const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(CopilotAccountReceipt), { onExcessProperty: 'error' })

/** The steps the guide (`verification/copilot-two-accounts.md`) puts next to each refusal. */
const loginAgain = (label: string, id: string) =>
  `sign that scratch profile in again (\`notre accounts login --account ${id} --mode interactive\`, profile ${label}) and record what \`notre accounts status --account ${id}\` answers.`

export class CopilotAccountProof {
  static readonly receipt = decodeReceipt

  /**
   * Decide one receipt. `text` is the JSON the owner wrote; a receipt the Schema cannot decode is refused before any
   * claim is read from it, so a hand-edited file cannot pass by being close enough.
   */
  static check(text: string): ReceiptVerdict {
    const decoded = decodeReceipt(text)
    if (decoded._tag === 'None')
      return {
        accepted: false,
        problems: [
          'the receipt is not the documented shape: copy the template from verification/copilot-two-accounts.md and fill in every field. It records a version, three labels, three auth states, two booleans and one attestation, and nothing else (no path, e-mail, login or token).',
        ],
      }
    const receipt = decoded.value
    const problems: Array<string> = []
    if (receipt.cliVersion.trim() === '')
      problems.push(
        'the receipt names no CLI version: both profiles have to have run the same `copilot` build, so record what `copilot --version` printed for each.',
      )
    if (!receipt.inheritedTokensUnset)
      problems.push(
        'an inherited COPILOT_GITHUB_TOKEN, GH_TOKEN or GITHUB_TOKEN may have signed both profiles in: unset all three (`unset COPILOT_GITHUB_TOKEN GH_TOKEN GITHUB_TOKEN`), then sign both profiles in again and record the answers.',
      )
    if (!receipt.ghFallbackRuledOut)
      problems.push(
        'the implicit `gh auth` login is not ruled out as the one credential behind both profiles: run `gh auth status` with the same environment (it must report signed out, or keep GH_TOKEN and GITHUB_TOKEN unset for it too), then sign both profiles in again.',
      )
    if (receipt.profileA !== 'authenticated') problems.push(`profile A is ${receipt.profileA}, not signed in: ${loginAgain('A', 'copilot-a')}`)
    if (receipt.profileB !== 'authenticated') problems.push(`profile B is ${receipt.profileB}, not signed in: ${loginAgain('B', 'copilot-b')}`)
    if (receipt.identitiesDiffer === 'no')
      problems.push(
        'both profiles are signed in as the same authenticated identity, so the keychain is shared and one Copilot account per machine stays the promise: sign profile B in with a second subscription of its own (`notre accounts add --kind copilot --id copilot-b`, then its login).',
      )
    if (receipt.identitiesDiffer === 'unknown')
      problems.push(
        'the owner could not see the two authenticated identities differ, and an unseen difference is no proof: take one turn as each profile and compare what the CLI shows for the account (never paste it here — only whether it differed).',
      )
    if (receipt.returnToA !== 'authenticated')
      problems.push(
        `after B, profile A answered ${receipt.returnToA} instead of still being signed in: the two profiles share state, so return it to signed in (\`notre accounts status --account copilot-a\`) or stop claiming isolation until it does.`,
      )
    if (receipt.signedOutProfile !== 'unauthenticated')
      problems.push(
        'the third profile answered something other than signed out, so it is not a negative control: create a fresh scratch profile (`notre accounts add --kind copilot --id copilot-signed-out`), never log it in, and record `notre accounts status --account copilot-signed-out`.',
      )
    return { accepted: problems.length === 0, problems }
  }
}
