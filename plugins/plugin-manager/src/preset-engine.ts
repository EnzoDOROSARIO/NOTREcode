import { Effect } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { AnyPack, ConfigScope, LockEntry, PackApplyResult, PackPlan, PackPlugin, PlanItem, PresetChoice, PresetInstall, PresetPlan } from './contracts.ts'
import { Presets, type Preset } from './preset-document.ts'
import { Store } from './store.ts'

const failed = Store.failed

/** What the preset engine needs from the pack engine: the same pack, applied, undone, previewed and listed. */
export interface PresetDeps<E, R> {
  readonly preview: (input: { readonly name: string; readonly scope?: ConfigScope | undefined }) => Effect.Effect<PackPlan, E, R>
  /** The pack a preset's document is: `packs.preview` resolves a preset by its name without one. */
  readonly previewDocument: (input: { readonly pack: AnyPack; readonly scope?: ConfigScope | undefined }) => Effect.Effect<PackPlan, E, R>
  readonly install: (input: { readonly pack: AnyPack; readonly scope?: ConfigScope | undefined }) => Effect.Effect<PackApplyResult, E, R>
  readonly remove: (input: {
    readonly name: string
    readonly restore: 'patched' | 'restored'
    readonly choices?: ReadonlyArray<PresetChoice> | undefined
  }) => Effect.Effect<unknown, E, R>
  /** The plugins this installation has, with the lock entry a restart reinstalls (a built-in has none). */
  readonly installed: () => Effect.Effect<ReadonlyArray<{ readonly id: string; readonly lock: LockEntry | undefined }>, E, R>
  /** `applied`: the pack engine's own answer for this pack name (a record, or every plugin enabled with its config). */
  readonly applied: (name: string) => Effect.Effect<boolean, E, R>
}

/** The preset, or the failure naming what the caller can do: a preset is one of the named recipes, never an arbitrary pack. */
const presetOrFail = (name: string) =>
  Effect.gen(function* () {
    const found = Presets.byName(name)
    if (found !== undefined) return found
    const known = Presets.all.map(preset => preset.name)
    return yield* failed(
      `no preset named ${name}: the presets are ${known.join(', ')}`,
      'For any other pack use `mao packs preview <name>` then `mao packs install <name>`, a built-in pack such as coding-default included.',
    )
  })

/**
 * A preset plan lists every plugin the preset names, `unchanged` ones included: the answer to "what does this preset
 * do" is the exact set, and an `unchanged` switch is one it would leave as it is. A preset carries no removal, so a
 * plan that named a `remove` item would be a different behaviour and a test pins that it never does.
 */
const withUnchanged = (preset: Preset, plan: PackPlan): PresetPlan => {
  const named = new Set(plan.items.filter(item => item.kind === 'plugin').map(item => item.id))
  const kept: ReadonlyArray<PlanItem> = preset.pack.plugins
    .filter(plugin => !named.has(plugin.id))
    .map(plugin => ({ kind: 'plugin', id: plugin.id, action: 'unchanged', detail: `plugin ${plugin.id}, as it is now`, operation: null, reason: null }))
  return {
    preset: preset.name,
    version: preset.version,
    description: preset.description,
    scope: plan.scope ?? 'installation',
    items: [...plan.items, ...kept],
    installed: plan.installed,
    warnings: plan.warnings,
  }
}

/**
 * The token binds an apply to the preset, its version and the scope its preview used: applying refuses when what it
 * saw is not what it would write. It is derived from those three, so an apply without a preview is still possible
 * (`token` is optional) but never silently applied to another scope.
 */
const tokenOf = (preset: Preset, scope: ConfigScope) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest
    const hash = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(`${preset.name}@${preset.version}/${scope}`))
    return `preset-${hash.slice(0, 32)}`
  }).pipe(Effect.provide(Digest.layerWebCrypto))

/** The plugins a preset installation records: one with a lock entry this installation has, so a restart reinstalls it. */
const lockable = (preset: Preset, installed: ReadonlyArray<{ readonly id: string; readonly lock: LockEntry | undefined }>): ReadonlyArray<PackPlugin> => {
  const byId = new Map(installed.map(each => [each.id, each.lock]))
  return preset.pack.plugins.flatMap(plugin => {
    const lock = byId.get(plugin.id)
    return lock === undefined ? [] : [{ ...plugin, lock }]
  })
}

export const makePresets = <E, R>(deps: PresetDeps<E, R>) => {
  /**
   * Presets are not packs, so the pack engine resolves the document explicitly: a name lookup would find only the
   * built-in packs. The document is the preset's, which is why its plan and its installation are the same thing.
   */
  const planOf = (preset: Preset, scope: ConfigScope | undefined) =>
    Effect.map(deps.previewDocument({ pack: preset.pack, scope }), plan => withUnchanged(preset, plan))

  const list = Effect.gen(function* () {
    return yield* Effect.forEach(Presets.all, preset =>
      Effect.map(deps.applied(preset.name), applied => ({
        name: preset.name,
        version: preset.version,
        description: preset.description,
        plugins: preset.pack.plugins.map(plugin => plugin.id),
        applied,
      })),
    )
  })

  const preview = (input: { readonly name: string; readonly scope?: ConfigScope | undefined }) =>
    Effect.flatMap(presetOrFail(input.name), preset => planOf(preset, input.scope))

  const apply = (input: { readonly name: string; readonly scope?: ConfigScope | undefined; readonly choices?: ReadonlyArray<PresetChoice> | undefined }) =>
    Effect.flatMap(presetOrFail(input.name), preset =>
      // A preset's undo is `packs.remove <preset>` with the patched strategy: it puts back the switch the preset
      // changed and removes only what the preset added. The earlier installation goes first (when there is one), so a
      // switch the user made since is applied again instead of a stale value being reported as the current one.
      Effect.flatMap(Effect.option(deps.remove({ name: preset.name, restore: 'patched', choices: input.choices })), () =>
        deps.install({ pack: preset.pack, scope: input.scope }),
      ),
    )

  const installPreview = (input: { readonly name: string; readonly scope?: ConfigScope | undefined; readonly apply?: boolean | undefined }) =>
    Effect.flatMap(presetOrFail(input.name), preset =>
      Effect.gen(function* () {
        const plan = yield* planOf(preset, input.scope)
        const scope = input.scope ?? plan.scope
        const record: PresetInstall = {
          name: preset.name,
          version: preset.version,
          description: preset.description,
          plugins: preset.pack.plugins.map(plugin => plugin.id),
          token: yield* tokenOf(preset, scope),
        }
        const items = plan.items.filter(item => item.action === 'add' || item.action === 'change')
        return {
          preset: record,
          items,
          skipped: plan.items.filter(item => item.action !== 'add' && item.action !== 'change'),
          warnings: plan.warnings,
        }
      }),
    )

  /**
   * Installs the preset as a pack named after it: the plugins it switches, each with the lock entry this installation
   * already has (a preset names no source: it switches what the runtime ships), so a later restart or `plugins.sync`
   * reinstalls exactly that content. Applying it is `packs.install` of that document, which records every item — and
   * that record is what `pack restore: restored` puts back.
   */
  const install = (input: { readonly name: string; readonly scope?: ConfigScope | undefined }) =>
    Effect.flatMap(presetOrFail(input.name), preset =>
      Effect.gen(function* () {
        const plugins = lockable(preset, yield* deps.installed())
        if (plugins.length === 0)
          return yield* failed(
            `preset ${preset.name} names no plugin this installation has a lock entry for`,
            'A preset install carries the locked content of the plugins it switches: install them first (mao plugins install), then retry; mao presets catalog prints the plugins each preset names.',
          )
        const document = { ...preset.pack, plugins }
        return yield* deps.install({ pack: document, scope: input.scope })
      }),
    )

  return { list, preview, apply, installPreview, install }
}
