import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'

/**
 * VISION 9.13: "Copilot and Vibe promise one account each until a second real login is proven." A second Vibe
 * subscription sign-in cannot happen here — it needs the owner's browser and the owner's second account — so this module
 * holds the part that can be proved without them: what a receipt of the procedure has to contain before it counts.
 *
 * The procedure ([vibe-two-accounts.md](vibe-two-accounts.md)) puts two browser sign-ins into two disposable `VIBE_HOME`
 * directories with `VIBE_CLI_OIDC_ENABLED=1` and no `MISTRAL_API_KEY`, reads each home's own identity display (`/whoami`
 * in the CLI: "Display the Mistral signed-in user, workspace, and plan"), re-opens the first home after signing the
 * second in, and opens a third, empty home that must stay signed out.
 *
 * Two rules make the receipt portable and safe to keep in a report:
 *
 * 1. It records versions, booleans and results, never an account: no user, workspace, plan, organization, e-mail or
 *    token. A receipt that carries anything identity-shaped is refused outright rather than redacted, because a redactor
 *    that misses one shape would leak it into a report that people copy around.
 * 2. Missing evidence is `inconclusive`, never `passed`: a receipt that never showed an identity, never forced the OIDC
 *    witness, or never re-opened the first home leaves the promise as-one. Only a contradiction (the same identity in
 *    both homes, one home used twice, a signed-in control, an API key) is `failed`.
 */

/** The identity displays a receipt may not carry: a boolean stands where each of these would have been copied. */
const identityShaped: ReadonlyArray<RegExp> = [
  // An e-mail: `/whoami` names a user, and a user is not a boolean.
  /[\w.+-]+@[\w-]+\.[\w.]+/u,
  // A bearer header or an ID token: the CLI's own OIDC session, which this proof never records.
  /\bBearer\s/iu,
  /\beyJ[\w-]{8,}/u,
  // A provider key, the one thing an unattended run would have used instead of a browser sign-in.
  /\b(?:sk|vibe)[-_][A-Za-z0-9]{8,}/u,
]

/**
 * One `VIBE_HOME` the owner signed in to. `identityShown` and `distinctIdentity` are the two booleans that replace the
 * identity itself: the first says the CLI's own display printed a signed-in user in this home, the second says the two
 * displays were compared and differ.
 */
const VibeHomeEvidence = Schema.Struct({
  /** `a` and `b` name the two steps of the procedure, so the receipt can talk about them without naming a person. */
  alias: Schema.Literals(['a', 'b']),
  /** The disposable directory (`VIBE_HOME`) this sign-in went into. Two homes, or the test proves nothing. */
  home: Schema.String,
  /** `/whoami` printed a signed-in user, workspace and plan here. */
  identityShown: Schema.Boolean,
  /** The owner compared this display with the other home's and saw a different account. */
  distinctIdentity: Schema.Boolean,
})

/** Everything the procedure records, in the order [vibe-two-accounts.md](vibe-two-accounts.md) produces it. */
export const VibeReceipt = Schema.Struct({
  /** `vibe --version`, so the proof names the build it holds for. */
  version: Schema.NonEmptyString,
  /** `VIBE_CLI_OIDC_ENABLED=1` was forced for every step, so the browser sign-in is the witness and not a fallback. */
  oidcForced: Schema.Boolean,
  /** `MISTRAL_API_KEY` was unset for every step: the environment cannot answer from API credit. */
  mistralApiKeyPresent: Schema.Boolean,
  /** What answered the identity display in every home: the browser sign-in (`oidc`), an API key, or nothing. */
  auth: Schema.Literals(['oidc', 'api-key', 'unknown']),
  /** The two signed-in homes. Exactly two, both aliases, distinct directories. */
  homes: Schema.Array(VibeHomeEvidence),
  /** The first home was re-opened after the second sign-in and still showed its own identity. */
  reopenedFirstAfterSecond: Schema.Boolean,
  /** A third, empty home: it must stay signed out, or a stored sign-in cannot be told from the user's own home. */
  control: Schema.Struct({ home: Schema.String, signedOut: Schema.Boolean }),
  /**
   * A live turn is optional and needs its own spend consent; when it ran it was text-only and paid by both accounts.
   * `ran: false` is the ordinary receipt: the identity displays alone affirm the accounts.
   */
  turn: Schema.Union([
    Schema.Struct({ ran: Schema.Literal(false) }),
    Schema.Struct({
      ran: Schema.Literal(true),
      ownerConsent: Schema.Boolean,
      textOnly: Schema.Boolean,
      accounts: Schema.Array(Schema.Literals(['a', 'b'])),
    }),
  ]),
})

export type VibeReceipt = typeof VibeReceipt.Type

/** One line of the proof: what it proved (two independent sign-ins, nothing yet, or a contradiction), the reason, and —
 * whenever it did not pass — what the owner does next. */
export interface VibeProofVerdict {
  readonly status: 'passed' | 'inconclusive' | 'failed'
  readonly detail: string
  readonly hint?: string
}

const passed = (detail: string): VibeProofVerdict => ({ status: 'passed', detail })

const inconclusive = (detail: string, hint: string): VibeProofVerdict => ({ status: 'inconclusive', detail, hint })

const failed = (detail: string, hint: string): VibeProofVerdict => ({ status: 'failed', detail, hint })

/** One directory inside another (or equal to it): two `VIBE_HOME`s must be disjoint, or the second test is the first. */
const within = (outer: string, inner: string): boolean => inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`)

const sameHome = (first: string, second: string): boolean => within(first, second) || within(second, first)

/** The verdicts, kept pure so a fixture can prove each one without a browser, a CLI or an account. */
export class VibeTwoAccounts {
  /** What the owner copies into a file before the procedure, so a half-filled receipt still decodes. */
  static readonly receiptTemplate: string = JSON.stringify(
    {
      version: '3.1.5',
      oidcForced: false,
      mistralApiKeyPresent: false,
      auth: 'unknown',
      homes: [
        { alias: 'a', home: '/tmp/vibe-two/a', identityShown: false, distinctIdentity: false },
        { alias: 'b', home: '/tmp/vibe-two/b', identityShown: false, distinctIdentity: false },
      ],
      reopenedFirstAfterSecond: false,
      control: { home: '/tmp/vibe-two/c', signedOut: false },
      turn: { ran: false },
    },
    null,
    2,
  )

  /** The parse every caller uses: one JSON document, decoded once, so a stray log line is never a receipt. */
  static readonly receipt = Schema.decodeUnknownOption(Schema.fromJsonString(VibeReceipt))

  /**
   * The text of a receipt, as the file holds it: the identity scan runs on the raw text, because a field the schema
   * ignores is exactly where a copied identity would sit.
   */
  static proof(text: string): VibeProofVerdict {
    if (identityShaped.some(pattern => pattern.test(text)))
      return failed(
        'the receipt carries something identity-shaped (a user, an e-mail or a token), not a boolean',
        'delete the value and record the boolean it proved instead (identityShown, distinctIdentity); the receipt names versions, booleans and results only.',
      )
    const decoded = VibeTwoAccounts.receipt(text)
    if (decoded._tag === 'None')
      return inconclusive(
        'the text is not a two-home Vibe receipt',
        'start from the template (`node verification/src/vibe-account-proof.ts`) and fill each field from what the CLI printed.',
      )
    return VibeTwoAccounts.verdict(decoded.value)
  }

  /** A decoded receipt, judged: the contradictions first, then the evidence still missing, then the pass. */
  static verdict(receipt: VibeReceipt): VibeProofVerdict {
    const [first, second] = receipt.homes
    if (receipt.mistralApiKeyPresent)
      return failed(
        'MISTRAL_API_KEY was set for at least one step, so an API key could answer instead of the browser sign-in',
        'unset MISTRAL_API_KEY for every step (`env -u MISTRAL_API_KEY …`) and record mistralApiKeyPresent: false; an API key is not a subscription.',
      )
    if (receipt.auth === 'api-key')
      return failed(
        'an API key answered the identity display, not the CLI browser sign-in',
        'sign in through the CLI (vibe --setup, "Sign in to Mistral AI Studio") with VIBE_CLI_OIDC_ENABLED=1, then record auth: "oidc".',
      )
    if (receipt.auth === 'unknown')
      return inconclusive(
        'no home recorded which sign-in answered the identity display',
        'record auth: "oidc" once the browser sign-in answered /whoami in both homes.',
      )
    if (first === undefined || second === undefined || receipt.homes.length !== 2)
      return inconclusive(
        `the receipt has ${receipt.homes.length} signed-in home(s); the promise only becomes a proof with two`,
        'sign a second account in to its own VIBE_HOME, then add both homes (aliases a and b) to the receipt.',
      )
    if (first.alias === second.alias)
      return inconclusive(
        `both homes are recorded as step ${first.alias}, so one of the two steps was never recorded`,
        'record the second sign-in under its own alias: home a is the first account, home b the second.',
      )
    if (sameHome(first.home, second.home))
      return failed(
        `both sign-ins used the same home (${first.home}): a same-home test shows one stored sign-in twice`,
        'give each account its own VIBE_HOME (two directories, neither inside the other) and sign in again.',
      )
    if (sameHome(receipt.control.home, first.home) || sameHome(receipt.control.home, second.home))
      return failed(
        'the negative control is one of the signed-in homes, so it cannot show what an unauthenticated home prints',
        'use a third, empty directory for the control and open it once before anything is signed in.',
      )
    if (!receipt.control.signedOut)
      return failed(
        'the control home was signed in, so a stored sign-in cannot be told apart from an ambient one',
        'create a third empty VIBE_HOME, open the CLI in it with VIBE_CLI_OIDC_ENABLED=1 and no MISTRAL_API_KEY, and record signedOut: true once it asks you to sign in.',
      )
    if (!receipt.oidcForced)
      return inconclusive(
        'VIBE_CLI_OIDC_ENABLED=1 was not forced for every step, so the browser sign-in is not witnessed',
        'run every step with VIBE_CLI_OIDC_ENABLED=1 forced and record oidcForced: true.',
      )
    const missingDisplay = receipt.homes.find(home => !home.identityShown)
    if (missingDisplay !== undefined)
      return inconclusive(
        `home ${missingDisplay.alias} recorded no identity display, so nothing says which account is signed in there`,
        `open the CLI in that home and run /whoami (Vibe 3.1.5: "Display the Mistral signed-in user, workspace, and plan"), then record identityShown: true.`,
      )
    if (!first.distinctIdentity || !second.distinctIdentity)
      return failed(
        'the two homes showed the same identity: one subscription signed in twice, not two subscriptions',
        'the promise stays as-one until a second account is signed in: use a different Mistral account in the second home and compare the two displays again.',
      )
    if (!receipt.reopenedFirstAfterSecond)
      return inconclusive(
        'the first home was never re-opened after the second sign-in, so the isolation between them is untested',
        'Re-open the CLI in home a once home b is signed in, run /whoami there, and record reopenedFirstAfterSecond: true once it still shows the first account.',
      )
    const turn = receipt.turn
    if (turn.ran && !turn.ownerConsent)
      return failed(
        'a live turn ran without the owner giving separate spend consent',
        'either drop the turn (ran: false — the identity displays are enough) or run it only after the owner consents, and record ownerConsent: true.',
      )
    if (turn.ran && !turn.textOnly)
      return failed(
        'the live turn was not text-only, so it proves more than the account it names',
        'rerun a single text-only prompt per account, or record ran: false.',
      )
    if (turn.ran && (turn.accounts.length !== 2 || !turn.accounts.includes('a') || !turn.accounts.includes('b')))
      return failed(
        `the live turn ran for ${turn.accounts.length === 0 ? 'no account' : `only ${turn.accounts.join(', ')}`}, so the second account spent nothing`,
        'run the text-only prompt in both homes and record accounts: ["a", "b"], or record ran: false.',
      )
    return passed(
      `two independent Vibe ${receipt.version} subscription sign-ins in separate homes, OIDC only, with a signed-out control${turn.ran ? ' and a consented text-only turn per account' : ''}`,
    )
  }
}

/**
 * `node verification/src/vibe-account-proof.ts` prints the template; `… <receipt.json>` prints the verdict and exits 1
 * unless the receipt passed, so a report can quote one line.
 */
if (import.meta.main) {
  const program = Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const [file] = yield* stdio.args
    if (file === undefined) {
      yield* Console.log(VibeTwoAccounts.receiptTemplate)
      return
    }
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(path.resolve(file))
    const verdict = VibeTwoAccounts.proof(text)
    yield* Console.log(`${verdict.status}: ${verdict.detail}`)
    if (verdict.hint !== undefined) yield* Console.log(`→ ${verdict.hint}`)
    if (verdict.status !== 'passed') process.exitCode = 1
  }).pipe(
    Effect.catch(error => {
      process.exitCode = 2
      return Console.error(
        `vibe-account-proof: could not read the receipt (${error instanceof Error ? error.message : String(error)}). Pass the path of the JSON receipt, or no argument to print the template.`,
      )
    }),
  )
  NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
}
