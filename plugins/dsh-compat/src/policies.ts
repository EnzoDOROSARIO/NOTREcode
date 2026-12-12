import { Option, Schema } from 'effect'
import type { ConvertedPolicy, UnconvertedPolicy } from './contracts.ts'

/**
 * `@dshfiles/policies` rules (settings namespace `dshfiles-policies`, a profile row's `config.rules`) as native
 * `policies` rules. DSH names tools by their agent tool name (`bash`, `apply_patch`, `mcp__server__tool`); the native
 * plugin matches operation ids, so the known tools are renamed and the pattern is kept verbatim (it runs over the call's
 * input as JSON, whose fields may differ: `notre policies check` confirms each one).
 */

const DshRule = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  tool: Schema.optionalKey(Schema.String),
  match: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
})

const DshPoliciesConfig = Schema.Struct({ rules: Schema.optionalKey(Schema.Array(DshRule)) })

/** DSH agent tool → the NOTREcode operation id that does the same; an unknown tool has no entry. */
interface ToolOperations {
  readonly [tool: string]: string
}

const toolNames: ToolOperations = {
  bash: 'shell.run',
  shell: 'shell.run',
  apply_patch: 'fs.applyPatch',
  read: 'fs.read',
  read_file: 'fs.read',
  write: 'fs.write',
  write_file: 'fs.write',
  edit: 'fs.edit',
  glob: 'fs.glob',
  grep: 'fs.grep',
  web_fetch: 'web.fetch',
  web_search: 'web.search',
}

const mapTool = (tool: string): { readonly tool: string; readonly note: string | null } | null => {
  const known = toolNames[tool]
  if (known !== undefined) return { tool: known, note: `DSH tool ${tool} is ${known} here` }
  if (tool === '*') return { tool, note: null }
  // `mcp__*` / `mcp__server__tool`: MCP tools are `mcp.<server>.<tool>` operations.
  if (tool.startsWith('mcp__'))
    return { tool: `mcp.${tool.slice('mcp__'.length).replaceAll('__', '.')}`, note: 'MCP tools are mcp.<server>.<tool> operations here' }
  // A name that already looks like an operation id or a glob over one is kept.
  if (/^[a-z][A-Za-z0-9-]*(\.[A-Za-z0-9*-]+)+$/.test(tool) || tool.includes('*')) return { tool, note: 'kept as written' }
  return null
}

/** The rules a DSH profile row configures that notrecode can carry, and the ones it cannot, with the reason. */
interface ConvertedPolicies {
  readonly rules: ReadonlyArray<ConvertedPolicy>
  readonly unconverted: ReadonlyArray<UnconvertedPolicy>
}

/** Converts the rules a DSH profile row configures; rules without a notrecode equivalent are listed with the reason. */
const convert = (config: Schema.Json): ConvertedPolicies => {
  const decoded = Option.getOrElse(Schema.decodeUnknownOption(DshPoliciesConfig)(config), (): typeof DshPoliciesConfig.Type => ({}))
  const rules: Array<ConvertedPolicy> = []
  const unconverted: Array<UnconvertedPolicy> = []
  for (const [index, rule] of (decoded.rules ?? []).entries()) {
    const from = rule.tool ?? '*'
    const name = rule.name === undefined || rule.name === '' ? `dsh rule ${index + 1}` : rule.name
    const mapped = mapTool(from)
    if (mapped === null) {
      unconverted.push({
        name,
        tool: from,
        reason: `no notrecode operation is known for the DSH tool ${from}; save it by hand with the operation id (notre policies save)`,
      })
      continue
    }
    if (rule.match !== undefined && rule.match !== '') {
      const compiles = Option.isSome(Option.liftThrowable(() => new RegExp(rule.match ?? ''))())
      if (!compiles) {
        unconverted.push({ name, tool: from, reason: 'its pattern is not a valid regular expression (DSH denies every call of the tool for it)' })
        continue
      }
    }
    rules.push({
      name,
      from,
      tool: mapped.tool,
      match: rule.match ?? '',
      reason: rule.reason ?? '',
      enabled: rule.enabled ?? true,
      note: mapped.note,
    })
  }
  return { rules, unconverted }
}

/** DSH packages a native notrecode plugin replaces: importing them still works, the native plugin is the long-term home. */
interface NativePorts {
  readonly [packageName: string]: string
}

const nativePorts: NativePorts = {
  '@dshfiles/policies': 'policies',
  '@dshfiles/references': 'references',
  '@dshfiles/agent-plan': 'agent-plan',
}

export const DshPolicies = { convert, nativePorts }
