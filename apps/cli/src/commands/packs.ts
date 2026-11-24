import {
  AnyPack,
  type PackApplyResult,
  type PackPlan,
  packsExport,
  packsInstall,
  packsList,
  packsPreview,
  packsRemove,
  packsUpdate,
  type PlanItem,
  type Unmapped,
} from '@maocode/plugin-manager/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { readInput } from '../stdin.ts'

const profile = { pluginLoad: 'once' as const }

const decodePack = Schema.decodeUnknownEffect(Schema.fromJsonString(AnyPack))

const pastTense = { add: 'added', change: 'changed', remove: 'removed', skip: 'skipped' } as const

const marks: Readonly<Record<PlanItem['action'], string>> = { add: '+', change: '~', unchanged: '=', remove: '-', skip: '!' }

const list = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const packs = yield* kernel.invoke(packsList, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          packs,
          Effect.gen(function* () {
            for (const pack of packs) {
              const installed = pack.installed === null ? '' : `  installed ${new Date(pack.installed.at).toISOString().slice(0, 10)}`
              yield* out.line(
                `${pack.applied ? '●' : '○'} ${pack.name}${pack.version === null ? '' : `@${pack.version}`}  (${pack.origin})${installed}  ${pack.description}`,
              )
              const parts = (
                [
                  ['plugins', pack.contents.plugins],
                  ['agents', pack.contents.agents],
                  ['skills', pack.contents.skills],
                  ['triggers', pack.contents.triggers],
                  ['mcp', pack.contents.mcpServers],
                  ['prompts', pack.contents.prompts],
                ] as const
              ).filter(([, names]) => names.length > 0)
              for (const [label, names] of parts) yield* out.line(`    ${label}: ${names.join(', ')}`)
            }
          }),
        )
      }),
    profile,
  )

/**
 * What a pack argument names: `-` or a `.json` file is a document (a `marketplace.json` is a source), an existing
 * directory or a git/npm URL is a source, anything else a pack name.
 */
const selectorOf = (options: { readonly pack: string; readonly plugin?: string | undefined; readonly path?: string | undefined }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const extra = { ...(options.plugin === undefined ? {} : { plugin: options.plugin }), ...(options.path === undefined ? {} : { path: options.path }) }
    const isDocument = options.pack === '-' || (options.pack.endsWith('.json') && path.basename(options.pack) !== 'marketplace.json')
    if (isDocument) {
      const pack = yield* decodePack(options.pack === '-' ? yield* readInput('-') : yield* fs.readFileString(options.pack)).pipe(
        Effect.mapError(error =>
          cliErrors.failure(`${options.pack} is not a pack: ${error.message}`, 'Export one with `mao packs export <name>` to see the format.', 'invalid_value'),
        ),
      )
      return { pack }
    }
    const isSource = (yield* fs.exists(options.pack)) || /^(?:github:|git\+|git@|https?:\/\/|npm:|file:\/\/)/.test(options.pack)
    return isSource ? { source: options.pack, ...extra } : { name: options.pack }
  })

const planLines = (plan: { readonly items: ReadonlyArray<PlanItem>; readonly unmapped: ReadonlyArray<Unmapped> }) =>
  Effect.gen(function* () {
    const out = yield* Output
    for (const item of plan.items)
      yield* out.line(
        `  ${marks[item.action]} ${item.kind.padEnd(7)} ${item.detail}${item.operation === null || item.action === 'unchanged' ? '' : `  [${item.operation}]`}${item.reason === null ? '' : `\n      ${item.reason}`}`,
      )
    if (plan.unmapped.length > 0) {
      yield* out.line(`  not mapped (${plan.unmapped.length}):`)
      for (const each of plan.unmapped) yield* out.line(`  ? ${each.part}: ${each.reason}\n      ${each.hint}`)
    }
  })

const planHeader = (plan: PackPlan) =>
  `${plan.installed ? 'update' : 'install'} ${plan.origin === 'claude-code' ? 'Claude Code plugin' : 'pack'} ${plan.pack}${plan.version === null ? '' : `@${plan.version}`}${plan.source === null ? '' : ` from ${plan.source}`}`

const showPlan = (plan: PackPlan) =>
  Effect.gen(function* () {
    const out = yield* Output
    yield* out.line(planHeader(plan))
    yield* planLines(plan)
    for (const warning of plan.warnings) yield* out.line(`  warning: ${warning}`)
  })

const preview = (options: { readonly pack: string; readonly plugin?: string | undefined; readonly path?: string | undefined; readonly project: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const selector = yield* selectorOf(options)
        const plan = yield* kernel
          .invoke(packsPreview, { ...selector, ...(options.project ? { scope: 'project' as const } : {}) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(plan, showPlan(plan))
      }),
    profile,
  )

const showResult = (result: PackApplyResult, verb: string) =>
  Effect.gen(function* () {
    const out = yield* Output
    const counts = (['add', 'change', 'remove', 'skip'] as const)
      .map(action => [action, result.items.filter(item => item.action === action).length] as const)
      .filter(([, count]) => count > 0)
      .map(([action, count]) => `${count} ${pastTense[action]}`)
    yield* out.line(`${verb} pack ${result.pack}: ${counts.join(', ') || 'nothing to change'}`)
    if (result.installed.length > 0) yield* out.line(`  installed ${result.installed.join(', ')}`)
    if (result.enabled.length > 0) yield* out.line(`  enabled ${result.enabled.join(', ')}`)
    if (result.configured.length > 0) yield* out.line(`  configured ${result.configured.join(', ')}`)
    for (const file of result.files) yield* out.line(`  ${file.file}: ${file.change}`)
    const generation = result.generation
    if (generation !== null)
      yield* out.line(
        `  generation ${generation.generation}: ${[...generation.added.map(id => `+${id}`), ...generation.removed.map(id => `-${id}`), ...generation.changed.map(id => `~${id}`)].join(' ') || 'no plugin changed'}`,
      )
    if (result.unmapped.length > 0) yield* out.line(`  ${result.unmapped.length} part(s) not mapped; mao packs preview lists them`)
    yield* out.line(`  undo: mao packs remove ${result.pack}`)
  })

const install = (options: {
  readonly pack: string
  readonly plugin?: string | undefined
  readonly path?: string | undefined
  readonly yes: boolean
  readonly project: boolean
  readonly grant: ReadonlyArray<string>
}) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const selector = yield* selectorOf(options)
        const scope = options.project ? { scope: 'project' as const } : {}
        const plan = yield* kernel.invoke(packsPreview, { ...selector, ...scope }).pipe(Effect.mapError(cliErrors.renderError))
        if (!options.yes) yield* showPlan(plan)
        const accepted = yield* confirm({
          yes: options.yes,
          question: `${planHeader(plan)}? Each item above is applied through its operation; mao packs remove ${plan.pack} undoes it.`,
          unattended: { message: `installing pack ${plan.pack} needs a confirmation`, hint: `Re-run \`mao packs install ${options.pack} --yes\`.` },
        })
        if (!accepted) return yield* cliErrors.failure(`pack ${plan.pack} was not installed`, '`mao packs preview <pack>` shows what it contains.')
        const result = yield* kernel
          .invoke(packsInstall, { ...selector, ...scope, ...(options.grant.length === 0 ? {} : { grant: options.grant }), confirm: true })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(result, showResult(result, plan.installed ? 'updated' : 'installed'))
      }),
    profile,
  )

const remove = (options: { readonly name: string; readonly yes: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const accepted = yield* confirm({
          yes: options.yes,
          question: `Remove pack ${options.name}? What it added is removed and what it changed is restored.`,
          unattended: { message: `removing pack ${options.name} needs a confirmation`, hint: `Re-run \`mao packs remove ${options.name} --yes\`.` },
        })
        if (!accepted) return yield* cliErrors.failure(`pack ${options.name} was not removed`, '`mao packs list` shows installed packs.')
        const result = yield* kernel.invoke(packsRemove, { name: options.name, confirm: true }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            yield* out.line(`removed pack ${result.pack}`)
            for (const item of result.items)
              yield* out.line(`  ${item.outcome.padEnd(8)} ${item.kind} ${item.id}${item.reason === null ? '' : ` (${item.reason})`}`)
            for (const file of result.files) yield* out.line(`  ${file.file}: ${file.change}`)
          }),
        )
      }),
    profile,
  )

const update = (options: {
  readonly name: string
  readonly from?: string | undefined
  readonly plugin?: string | undefined
  readonly yes: boolean
  readonly grant: ReadonlyArray<string>
}) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const selector = options.from === undefined ? { name: options.name } : yield* selectorOf({ pack: options.from, plugin: options.plugin })
        const source = 'name' in selector ? {} : selector
        const plan = yield* kernel.invoke(packsPreview, selector).pipe(Effect.mapError(cliErrors.renderError))
        if (!options.yes) yield* showPlan(plan)
        const accepted = yield* confirm({
          yes: options.yes,
          question: `Update pack ${options.name} as listed above?`,
          unattended: { message: `updating pack ${options.name} needs a confirmation`, hint: `Re-run \`mao packs update ${options.name} --yes\`.` },
        })
        if (!accepted) return yield* cliErrors.failure(`pack ${options.name} was not updated`, '`mao packs preview` shows the diff.')
        const result = yield* kernel
          .invoke(packsUpdate, { name: options.name, ...source, ...(options.grant.length === 0 ? {} : { grant: options.grant }), confirm: true })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(result, showResult(result, 'updated'))
      }),
    profile,
  )

type Part = 'plugins' | 'agents' | 'skills' | 'triggers' | 'mcpServers' | 'prompts'
const parts: ReadonlyArray<Part> = ['plugins', 'agents', 'skills', 'triggers', 'mcpServers', 'prompts']
const isPart = (value: string): value is Part => parts.some(part => part === value)

const exportPack = (options: {
  readonly name: string
  readonly plugins: ReadonlyArray<string>
  readonly include: ReadonlyArray<string>
  readonly version?: string | undefined
  readonly save: boolean
}) =>
  withCliRuntime(
    ({ kernel, runtime }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const unknown = options.include.filter(each => !isPart(each))
        if (unknown.length > 0) return yield* cliErrors.failure(`unknown part ${unknown.join(', ')}`, `Pick from ${parts.join(', ')}.`, 'invalid_value')
        const pack = yield* kernel
          .invoke(packsExport, {
            name: options.name,
            ...(options.plugins.length === 0 ? {} : { plugins: options.plugins }),
            ...(options.include.length === 0 ? {} : { include: options.include.filter(isPart) }),
            ...(options.version === undefined ? {} : { version: options.version }),
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        const text = `${JSON.stringify(pack, null, 2)}\n`
        if (!options.save) return yield* out.write(text)
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = path.join(runtime.config.home, 'packs', `${pack.name}.json`)
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        yield* fs.writeFileString(file, text)
        yield* render(pack, out.line(`saved ${file}; install it elsewhere with \`mao packs install ${pack.name}\` once copied there`))
      }),
    profile,
  )

export const packs = { list, preview, install, remove, update, export: exportPack }
