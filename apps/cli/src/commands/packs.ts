import { Pack, packsExport, packsInstall, packsList } from '@maocode/plugin-manager/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { readInput } from '../stdin.ts'

const profile = { pluginLoad: 'once' as const }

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
              yield* out.line(`${pack.applied ? '●' : '○'} ${pack.name}  (${pack.origin})  ${pack.description}`)
              yield* out.line(`    ${pack.plugins.map(plugin => plugin.id).join(', ')}`)
            }
          }),
        )
      }),
    profile,
  )

const decodePack = Schema.decodeUnknownEffect(Schema.fromJsonString(Pack))

/** `<name>` names a known pack; a path to a `.json` file (or `-`) is a pack document. */
const install = (options: { readonly pack: string; readonly yes: boolean; readonly project: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const fs = yield* FileSystem.FileSystem
        const isDocument = options.pack === '-' || options.pack.endsWith('.json')
        const document = isDocument
          ? yield* decodePack(options.pack === '-' ? yield* readInput('-') : yield* fs.readFileString(options.pack)).pipe(
              Effect.mapError(error =>
                cliErrors.failure(
                  `${options.pack} is not a pack: ${error.message}`,
                  'Export one with `mao packs export <name>` to see the format.',
                  'invalid_value',
                ),
              ),
            )
          : undefined
        const name = document?.name ?? options.pack
        const accepted = yield* confirm({
          yes: options.yes,
          question: `Install pack ${name}? It enables its plugins and replaces their config with the pack's presets.`,
          unattended: { message: `installing pack ${name} needs a confirmation`, hint: `Re-run \`mao packs install ${options.pack} --yes\`.` },
        })
        if (!accepted) return yield* cliErrors.failure(`pack ${name} was not installed`, '`mao packs list` shows what each pack contains.')
        const result = yield* kernel
          .invoke(packsInstall, {
            ...(document === undefined ? { name } : { pack: document }),
            ...(options.project ? { scope: 'project' as const } : {}),
            confirm: true,
          })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            yield* out.line(`installed pack ${result.pack}`)
            if (result.installed.length > 0) yield* out.line(`  installed ${result.installed.join(', ')}`)
            yield* out.line(`  enabled ${result.enabled.join(', ')}`)
            if (result.configured.length > 0) yield* out.line(`  configured ${result.configured.join(', ')}`)
            for (const file of result.files) yield* out.line(`  ${file.file}: ${file.change}`)
            yield* out.line(
              `  generation ${result.generation.generation}: ${[...result.generation.added.map(id => `+${id}`), ...result.generation.removed.map(id => `-${id}`), ...result.generation.changed.map(id => `~${id}`)].join(' ') || 'no plugin changed'}`,
            )
          }),
        )
      }),
    profile,
  )

const exportPack = (options: { readonly name: string; readonly plugins: ReadonlyArray<string>; readonly save: boolean }) =>
  withCliRuntime(
    ({ kernel, runtime }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const pack = yield* kernel
          .invoke(packsExport, { name: options.name, ...(options.plugins.length === 0 ? {} : { plugins: options.plugins }) })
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

export const packs = { list, install, export: exportPack }
