import type { ArrangementSpec, ContributionRef, Rearrangement } from '@notrecode/kernel/arrangement'
import { Hash, Option, Record, Schema } from 'effect'
import type { ConfigureChange } from './contracts.ts'
import { type BlockUse, type CompositionDocument, type ContributionRule, ruleKey, ScopeRefSchema } from './format.ts'

/** Where one layer of the active composition comes from, and whether it loaded. */
export interface CompositionSource {
  /** `store v3`, or the file path. */
  readonly label: string
  readonly kind: 'store' | 'file'
  readonly scope: 'installation' | 'project'
  readonly loaded: boolean
  /** Why a source did not load (invalid file, untrusted project). */
  readonly why?: string
}

/** One layer: its source and the document it holds. */
export interface CompositionLayer {
  readonly source: CompositionSource
  readonly document: CompositionDocument
}

type RuleField = Exclude<keyof ContributionRule, 'contribution' | 'operation'>

const ruleFields: ReadonlyArray<RuleField> = ['enabled', 'reason', 'band', 'before', 'after', 'strength', 'overrides', 'scope']

/** A value and the layer that set it: provenance for every resolved field. */
interface Provenanced {
  readonly value: Schema.Json
  readonly source: string
}

interface ResolvedRule {
  readonly contribution: string
  readonly operation: string | undefined
  readonly fields: Partial<Record.ReadonlyRecord<RuleField, Provenanced>>
}

export interface ResolvedComposition {
  readonly sources: ReadonlyArray<CompositionSource>
  readonly rules: ReadonlyArray<ResolvedRule>
  /** Operation id → option key → value with provenance. */
  readonly options: Record.ReadonlyRecord<string, Record.ReadonlyRecord<string, Provenanced>>
  readonly uses: ReadonlyArray<{ readonly use: BlockUse; readonly source: string }>
  readonly warnings: ReadonlyArray<string>
  /** Content address of what changes plans (rules and blocks), part of the kernel's pin identity. Empty: nothing to arrange. */
  readonly identity: string
}

/** Rule values are JSON already (they decode from a document); this checks it once instead of asserting. */
const toJson = Schema.decodeUnknownSync(Schema.Json)

const asJson = (value: unknown): Schema.Json => (value === undefined ? null : toJson(value))

/**
 * Merges the layers in order (the store, then installation files, then project files): a later layer overrides a field an
 * earlier one set, and every resolved value remembers its layer. A project layer may not `force` an implementation (an
 * installation/org policy, plan 01 §Scopes); its rule is kept without that field and the warning says so.
 */
const resolveComposition = (layers: ReadonlyArray<CompositionLayer>, unloaded: ReadonlyArray<CompositionSource> = []): ResolvedComposition => {
  const rules = new Map<string, { contribution: string; operation: string | undefined; fields: { [Field in RuleField]?: Provenanced } }>()
  const options: { [operation: string]: { [name: string]: Provenanced } } = {}
  const uses = new Map<string, { readonly use: BlockUse; readonly source: string }>()
  const warnings: Array<string> = []
  for (const layer of layers) {
    const label = layer.source.label
    for (const rule of layer.document.contributions ?? []) {
      const key = ruleKey(rule)
      const entry = rules.get(key) ?? { contribution: rule.contribution, operation: rule.operation, fields: {} }
      for (const field of ruleFields) {
        const value = rule[field]
        if (value === undefined) continue
        if (field === 'strength' && value === 'force' && layer.source.scope === 'project') {
          warnings.push(`${label}: ${rule.contribution} asks for strength force, which only an installation composition may set; ignored`)
          continue
        }
        entry.fields[field] = { value: asJson(value), source: label }
      }
      rules.set(key, entry)
    }
    for (const [operation, settings] of Object.entries(layer.document.operations ?? {})) {
      const target = (options[operation] ??= {})
      for (const [name, value] of Object.entries(settings.options ?? {})) target[name] = { value, source: label }
    }
    for (const use of layer.document.use ?? []) uses.set(use.name, { use, source: label })
  }
  const resolvedRules = [...rules.values()].sort((left, right) => ruleKey(left).localeCompare(ruleKey(right)))
  const resolvedUses = [...uses.values()].sort((left, right) => left.use.name.localeCompare(right.use.name))
  const material = JSON.stringify({
    rules: resolvedRules.map(rule => [rule.contribution, rule.operation ?? null, ruleFields.map(field => rule.fields[field]?.value ?? null)]),
    uses: resolvedUses.map(entry => entry.use),
  })
  const empty = resolvedRules.length === 0 && resolvedUses.length === 0
  return {
    sources: [...layers.map(layer => layer.source), ...unloaded],
    rules: resolvedRules,
    options,
    uses: resolvedUses,
    warnings,
    identity: empty ? '' : `${(Hash.string(material) >>> 0).toString(16)}${(Hash.string(`notrecode:${material}`) >>> 0).toString(16)}`,
  }
}

const stringsOf = (value: Provenanced | undefined): ReadonlyArray<string> | undefined =>
  value !== undefined && Array.isArray(value.value) ? value.value.flatMap(each => (typeof each === 'string' ? [each] : [])) : undefined

const decodeScope = Schema.decodeUnknownOption(ScopeRefSchema)

const scopeOf = (value: Provenanced | undefined): Rearrangement['scope'] => {
  if (value === undefined) return undefined
  if (value.value === null) return null
  return Option.getOrUndefined(decodeScope(value.value))
}

const isBand = (value: unknown): value is NonNullable<Rearrangement['band']> =>
  typeof value === 'string' && ['outermost', 'policy', 'caching', 'resilience', 'default', 'transport', 'innermost'].includes(value)

const isStrength = (value: unknown): value is NonNullable<Rearrangement['strength']> => value === 'default' || value === 'normal' || value === 'force'

const isProject = (resolved: ResolvedComposition, label: string) => resolved.sources.some(source => source.label === label && source.scope === 'project')

/** The fields that apply to `ref`: the rule for its operation over the operation-wide rule. */
const fieldsFor = (resolved: ResolvedComposition, ref: ContributionRef) => {
  const general = resolved.rules.find(rule => rule.contribution === ref.id && rule.operation === undefined)
  const specific = resolved.rules.find(rule => rule.contribution === ref.id && rule.operation === ref.operationId)
  if (general === undefined && specific === undefined) return undefined
  return { ...general?.fields, ...specific?.fields }
}

/**
 * The kernel-facing form. Guards accumulate across scopes (plan 01 §Scopes): a project layer cannot disable an `admit`
 * contribution; only an installation layer can.
 */
const arrangementOf = (resolved: ResolvedComposition): ArrangementSpec => ({
  identity: resolved.identity,
  rearrange: ref => {
    const fields = fieldsFor(resolved, ref)
    if (fields === undefined) return undefined
    const sources = [...new Set(Object.values(fields).map(field => field.source))]
    const by = `composition ${sources.join(', ')}`
    const enabled = fields.enabled
    if (enabled?.value === false && !(ref.phase === 'admit' && isProject(resolved, enabled.source))) {
      const reason = fields.reason?.value
      return { by, disabled: typeof reason === 'string' && reason.length > 0 ? reason : 'disabled' }
    }
    const band = fields.band?.value
    const strength = fields.strength?.value
    const before = stringsOf(fields.before)
    const after = stringsOf(fields.after)
    const overrides = stringsOf(fields.overrides)
    const scope = scopeOf(fields.scope)
    return {
      by,
      ...(isBand(band) ? { band } : {}),
      ...(isStrength(strength) ? { strength } : {}),
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
      ...(overrides === undefined ? {} : { overrides }),
      ...(scope === undefined ? {} : { scope }),
    }
  },
})

/** Applies `changes` to a document: each change upserts its rule (fields merged), `reset` removes it; options merge per key. */
const applyChanges = (document: CompositionDocument, changes: ReadonlyArray<ConfigureChange>): CompositionDocument => {
  const rules = new Map((document.contributions ?? []).map(rule => [ruleKey(rule), rule]))
  const operations = Record.map(
    document.operations ?? {},
    (settings): { options?: Record.ReadonlyRecord<string, Schema.Json> } => (settings.options === undefined ? {} : { options: { ...settings.options } }),
  )
  for (const change of changes) {
    if (change.contribution !== undefined) {
      const key = ruleKey({ contribution: change.contribution, operation: change.operation })
      if (change.reset === true) {
        rules.delete(key)
      } else {
        const previous = rules.get(key)
        const next: ContributionRule = {
          ...previous,
          contribution: change.contribution,
          ...(change.operation === undefined ? {} : { operation: change.operation }),
          ...Object.fromEntries(ruleFields.flatMap(field => (change[field] === undefined ? [] : [[field, change[field]]]))),
        }
        rules.set(key, next)
      }
    }
    if (change.operation !== undefined && change.contribution === undefined) {
      if (change.reset === true) delete operations[change.operation]
      if (change.options !== undefined) {
        const target = (operations[change.operation] ??= {})
        target.options = { ...target.options, ...change.options }
      }
    }
  }
  const contributions = [...rules.values()]
  const nonEmpty = Object.entries(operations).filter(([, settings]) => settings.options !== undefined && Object.keys(settings.options).length > 0)
  return {
    format: document.format,
    version: document.version,
    ...(document.description === undefined ? {} : { description: document.description }),
    ...(contributions.length === 0 ? {} : { contributions }),
    ...(nonEmpty.length === 0 ? {} : { operations: Object.fromEntries(nonEmpty) }),
    ...(document.use === undefined ? {} : { use: document.use }),
  }
}

/** Field-level differences between two documents, for `compositions.diff` and proposal previews. */
const diffDocuments = (before: CompositionDocument, after: CompositionDocument) => {
  const changes: Array<{ readonly path: string; readonly before: Schema.Json; readonly after: Schema.Json }> = []
  const index = (document: CompositionDocument) => new Map((document.contributions ?? []).map(rule => [ruleKey(rule), rule]))
  const left = index(before)
  const right = index(after)
  for (const key of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    for (const field of ruleFields) {
      const was = asJson(left.get(key)?.[field])
      const now = asJson(right.get(key)?.[field])
      if (JSON.stringify(was) !== JSON.stringify(now)) changes.push({ path: `contributions.${key}.${field}`, before: was, after: now })
    }
  }
  const optionKeys = (document: CompositionDocument) =>
    Object.entries(document.operations ?? {}).flatMap(([operation, settings]) =>
      Object.entries(settings.options ?? {}).map(([name, value]) => [`operations.${operation}.options.${name}`, value] as const),
    )
  const leftOptions = new Map(optionKeys(before))
  const rightOptions = new Map(optionKeys(after))
  for (const path of [...new Set([...leftOptions.keys(), ...rightOptions.keys()])].sort()) {
    const was = leftOptions.get(path) ?? null
    const now = rightOptions.get(path) ?? null
    if (JSON.stringify(was) !== JSON.stringify(now)) changes.push({ path, before: was, after: now })
  }
  const useMap = (document: CompositionDocument) => new Map((document.use ?? []).map(use => [use.name, use]))
  const leftUses = useMap(before)
  const rightUses = useMap(after)
  for (const name of [...new Set([...leftUses.keys(), ...rightUses.keys()])].sort()) {
    const was = leftUses.get(name)
    const now = rightUses.get(name)
    if (JSON.stringify(was) !== JSON.stringify(now)) changes.push({ path: `use.${name}`, before: asJson(was), after: asJson(now) })
  }
  return changes
}

/** Turning composition layers into what the kernel applies, and comparing documents. */
export class CompositionRules {
  static readonly resolve = resolveComposition
  static readonly arrangementOf = arrangementOf
  static readonly applyChanges = applyChanges
  static readonly diff = diffDocuments
}
