import { Schema } from 'effect'
import type { PolicyRule } from './contracts.ts'

/**
 * Ported from `@dshfiles/policies` 0.1.0 `src/policies.ts` (MIT): the tool glob, the argument pattern, fail-closed
 * compilation and the refusal text. Delta: a rule names a notrecode operation id or the agent tool name derived from it
 * (`shell.run` or `shell_run`), and the refusal points at notrecode's commands instead of DSH Settings.
 */

// oxlint-disable-next-line notrecode/no-module-state -- compiled patterns by source; a fresh copy compiles again
const patterns = new Map<string, RegExp>()
// oxlint-disable-next-line notrecode/no-module-state -- compiled matchers by glob; a fresh copy compiles again
const toolMatchers = new Map<string, RegExp>()

const compiled = (source: string): RegExp => {
  const known = patterns.get(source)
  if (known !== undefined) return known
  const pattern = new RegExp(source, 'u')
  patterns.set(source, pattern)
  return pattern
}

const toolPattern = (glob: string): string =>
  `^${glob
    .split('*')
    .map(part => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&'))
    .join('.*')}$`

const toolMatcher = (glob: string): RegExp => {
  const known = toolMatchers.get(glob)
  if (known !== undefined) return known
  const matcher = compiled(toolPattern(glob))
  toolMatchers.set(glob, matcher)
  return matcher
}

/** The agent tool name of an operation, as `@notrecode/agent-loop`'s `toolNameOf` derives it (`fs.applyPatch` → `fs_applyPatch`). */
const toolNameOf = (operationId: string) => operationId.replaceAll(/[^A-Za-z0-9_-]/gu, '_').slice(0, 64)

/** A rule's tool glob in tool-name spelling: every character a tool name cannot hold becomes `_`, `*` stays a wildcard. */
const toolGlobOf = (glob: string) => glob.replaceAll(/[^A-Za-z0-9_*-]/gu, '_')

/** Whether a pattern compiles; a saved rule must, a configured one that does not denies every call of its tool. */
const patternProblem = (source: string): string | undefined => {
  try {
    compiled(source)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

const serialize = (input: Schema.Json): string => {
  try {
    return JSON.stringify(input ?? null) ?? 'null'
  } catch {
    return String(input)
  }
}

/** The first enabled rule that denies this call. A rule whose pattern does not compile denies every call of its tool: a policy fails closed. */
const denying = <Rule extends PolicyRule>(rules: ReadonlyArray<Rule>, call: { readonly tool: string; readonly input: Schema.Json }): Rule | undefined => {
  const toolName = toolNameOf(call.tool)
  let serialized: string | undefined
  return rules.find(rule => {
    if (!rule.enabled) return false
    // `demo.*` also covers the tool `demo_run`: the glob is compared in operation-id and in tool-name spelling.
    if (!toolMatcher(rule.tool).test(call.tool) && !toolMatcher(toolGlobOf(rule.tool)).test(toolName)) return false
    if (rule.match === '') return true
    serialized ??= serialize(call.input)
    try {
      return compiled(rule.match).test(serialized)
    } catch {
      return true
    }
  })
}

const refusal = (rule: PolicyRule): string =>
  `Denied by policy “${rule.name}”${rule.reason === '' ? '' : `: ${rule.reason}`}. Policies are fixed by the user (\`notre policies list\`); no approval or retry can allow this call, so choose another approach or ask the user to change the policy.`

/** Deny rules matched against one call. */
export class PolicyMatch {
  static readonly patternProblem = patternProblem
  static readonly denying = denying
  static readonly refusal = refusal
}
