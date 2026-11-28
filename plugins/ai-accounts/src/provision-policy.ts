import { Schema } from 'effect'
import type { Account } from './contracts.ts'

/**
 * The credential policy for provisioning: which kinds of credential may travel from this installation to another
 * enrolled machine, per provider, and how. It is data with a Schema, and it denies by default: a provider or a kind no
 * row names may not be sent at all, so a new CLI or models provider is refused until someone writes the row and says why.
 *
 * Two transfers exist. `copy` moves the credential itself (a provider API key the person pasted, including a key bound
 * to a subscription such as Vibe's `MISTRAL_API_KEY`). `relay` sends no credential at all: the target runs the
 * provider's own CLI and signs in there with a device code (AGENTS.md golden rule 7 — a subscription is used only
 * through its official CLI, whose terms forbid moving its login).
 */

/** What a machine could hold: a pasted provider key, or a CLI's own OAuth login. */
const credentialKinds = ['api-key', 'cli-oauth-login'] as const
export const CredentialKind = Schema.Literals(credentialKinds)
export type CredentialKind = typeof CredentialKind.Type

/** How a credential may reach another machine. Absent from the policy means neither. */
const credentialTransfers = ['copy', 'relay'] as const
export const CredentialTransfer = Schema.Literals(credentialTransfers)
export type CredentialTransfer = typeof CredentialTransfer.Type

/** `refuse` is the decision for a pair the policy does not name: deny by default, never a fallback to `copy`. */
const CredentialDecision = Schema.Literals([...credentialTransfers, 'refuse'])
type CredentialDecision = typeof CredentialDecision.Type

/** One row of the policy: this provider's credential of this kind may travel this one way, for this reason. */
const ProvisionPolicyRow = Schema.Struct({
  /** A lowercase provider id: a subscription CLI's account kind (`claude`, `codex`, `vibe`, …) or a `models` prefix (`anthropic`, `deepseek`, …). */
  provider: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/)),
  credentialKind: CredentialKind,
  transfer: CredentialTransfer,
  /** Why, in the user's words: the receipt records it and a refusal repeats it. */
  note: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(240)),
})
type ProvisionPolicyRow = typeof ProvisionPolicyRow.Type

export const ProvisionPolicy = Schema.Array(ProvisionPolicyRow)
export type ProvisionPolicy = typeof ProvisionPolicy.Type

/**
 * The policy this build ships. API keys the person owns may be copied; every subscription CLI signs in again on the
 * target instead of having its login moved, because its terms forbid copying the login and maocode never reads it
 * (golden rule 7).
 */
export const provisionPolicy: ProvisionPolicy = Schema.decodeUnknownSync(ProvisionPolicy)([
  {
    provider: 'anthropic',
    credentialKind: 'api-key',
    transfer: 'copy',
    note: 'an Anthropic API key the person pasted is theirs to copy to another machine of theirs',
  },
  {
    provider: 'openai',
    credentialKind: 'api-key',
    transfer: 'copy',
    note: 'an OpenAI API key the person pasted is theirs to copy to another machine of theirs',
  },
  {
    provider: 'deepseek',
    credentialKind: 'api-key',
    transfer: 'copy',
    note: 'a DeepSeek API key the person pasted is theirs to copy to another machine of theirs',
  },
  {
    provider: 'openrouter',
    credentialKind: 'api-key',
    transfer: 'copy',
    note: 'an OpenRouter API key the person pasted is theirs to copy to another machine of theirs',
  },
  {
    provider: 'opencode-go',
    credentialKind: 'api-key',
    transfer: 'copy',
    note: 'an OpenCode Go API key the person pasted is theirs to copy to another machine of theirs',
  },
  {
    provider: 'mistral',
    credentialKind: 'api-key',
    transfer: 'copy',
    note: "a Mistral API key, the one a Vibe subscription uses, may be copied: it is a key bound to the person's plan, not a CLI login",
  },
  {
    provider: 'claude',
    credentialKind: 'cli-oauth-login',
    transfer: 'relay',
    note: "Claude Code's login is used through the official CLI only; the target signs in there instead of having it copied",
  },
  {
    provider: 'codex',
    credentialKind: 'cli-oauth-login',
    transfer: 'relay',
    note: "Codex's login is used through the official CLI only; the target signs in there instead of having it copied",
  },
  {
    provider: 'opencode',
    credentialKind: 'cli-oauth-login',
    transfer: 'relay',
    note: "OpenCode's login is used through the official CLI only; the target signs in there instead of having it copied",
  },
  {
    provider: 'copilot',
    credentialKind: 'cli-oauth-login',
    transfer: 'relay',
    note: "Copilot's login is used through the official CLI only; the target signs in there instead of having it copied",
  },
  {
    provider: 'vibe',
    credentialKind: 'cli-oauth-login',
    transfer: 'relay',
    note: "Mistral Vibe's login is used through the official CLI only; the target signs in there instead of having it copied",
  },
])

/** Which credential an account holds, and the provider a policy row names it by. */
export const credentialOf = (account: Account): { readonly provider: string; readonly credentialKind: CredentialKind } =>
  account.kind === 'api' ? { provider: account.provider ?? 'api', credentialKind: 'api-key' } : { provider: account.kind, credentialKind: 'cli-oauth-login' }

/** The policy's decision for one pair: what may happen to that credential, and why in the user's words. */
export interface ProvisionRule {
  readonly decision: CredentialDecision
  readonly note: string
}

/** The policy's decision for one pair: the row that allows it, or `refuse` because nothing does. */
export const provisionRule = (policy: ProvisionPolicy, provider: string, credentialKind: CredentialKind): ProvisionRule => {
  const row = policy.find(each => each.provider === provider && each.credentialKind === credentialKind)
  if (row !== undefined) return { decision: row.transfer, note: row.note }
  return {
    decision: 'refuse',
    note: `the credential policy names no ${credentialKind} for ${provider}, so it may not be sent to another machine`,
  }
}
