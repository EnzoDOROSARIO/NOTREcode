import { contribute, definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import {
  maxSkillFileBytes,
  maxSkillFiles,
  operations,
  SkillConflict,
  type SkillDetail,
  type SkillFiles,
  SkillNotFound,
  type SkillOrigin,
  skillsAdd,
  type SkillSummary,
  skillsGet,
  skillsList,
  skillsRemove,
  SkillsStorageFailure,
} from './contracts.ts'
import { Frontmatter } from './frontmatter.ts'

export interface SkillsOptions {
  /** Installed skills: `<home>/skills`. */
  readonly installed: string
  /** Project skill roots, searched in order; a name found earlier wins. Default: none. */
  readonly project?: ReadonlyArray<string>
  /** Mark the operations as agent and MCP tools (needs the mcp plugin in the generation). Default true. */
  readonly expose?: boolean
}

/** Written next to an installed skill's files: which pack added it. */
const markerFile = '.maocode-skill.json'
const Marker = Schema.fromJsonString(Schema.Struct({ pack: Schema.NullOr(Schema.String) }))

const failed = (message: string) => (error: { readonly message: string }) =>
  new SkillsStorageFailure({ message: `${message}: ${error.message}`, hint: 'Check the skill folder and the permissions of its directory, then retry.' })

/** The reads and writes behind `skills.*`, on the platform `FileSystem`. */
export const makeSkills = (options: SkillsOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const roots: ReadonlyArray<{ readonly root: string; readonly origin: SkillOrigin }> = [
      { root: options.installed, origin: 'installed' },
      ...(options.project ?? []).map(root => ({ root, origin: 'project' as const })),
    ]

    const filesOf = (folder: string) =>
      Effect.gen(function* () {
        const entries = (yield* fs.readDirectory(folder, { recursive: true }))
          .map(each => each.split(path.sep).join('/'))
          .filter(entry => entry !== markerFile && !entry.split('/').some(segment => segment === 'node_modules' || segment === '.git'))
          .sort()
        const kinds = yield* Effect.forEach(entries, entry => Effect.map(fs.stat(path.join(folder, entry)), info => ({ entry, file: info.type === 'File' })), {
          concurrency: 8,
        })
        const files = kinds.filter(each => each.file).map(each => each.entry)
        return ['SKILL.md', ...files.filter(file => file !== 'SKILL.md')].slice(0, maxSkillFiles)
      })

    const read = (root: string, origin: SkillOrigin, name: string) =>
      Effect.gen(function* () {
        const folder = path.join(root, name)
        const skillFile = path.join(folder, 'SKILL.md')
        if (!(yield* fs.exists(skillFile))) return Option.none()
        const parsed = Frontmatter.parse(yield* fs.readFileString(skillFile))
        const marker =
          origin === 'installed'
            ? yield* Effect.option(Effect.flatMap(fs.readFileString(path.join(folder, markerFile)), Schema.decodeUnknownEffect(Marker)))
            : Option.none()
        const summary: SkillSummary = {
          name,
          description: Frontmatter.text(parsed.fields, 'description') ?? firstLine(parsed.body),
          origin,
          path: folder,
          files: yield* filesOf(folder),
          pack: Option.match(marker, { onNone: () => null, onSome: value => value.pack }),
        }
        return Option.some({ summary, instructions: parsed.body.trim() })
      })

    const all = Effect.gen(function* () {
      const perRoot = yield* Effect.forEach(roots, each =>
        Effect.gen(function* () {
          if (!(yield* fs.exists(each.root))) return []
          const names = (yield* fs.readDirectory(each.root)).filter(name => !name.startsWith('.')).sort()
          const skills = yield* Effect.forEach(names, name => read(each.root, each.origin, name), { concurrency: 8 })
          return skills.flatMap(skill => (Option.isSome(skill) ? [skill.value] : []))
        }),
      )
      // An earlier root wins a name: installed skills, then the project roots in their configured order.
      const seen = new Set<string>()
      return perRoot.flat().filter(skill => {
        if (seen.has(skill.summary.name)) return false
        seen.add(skill.summary.name)
        return true
      })
    }).pipe(Effect.mapError(failed('the skill folders could not be read')))

    const notFound = (name: string) =>
      new SkillNotFound({
        name,
        message: `no skill named ${name}`,
        hint: 'skills.list (mao skills list) shows the skills; install one with a pack (mao packs install <directory>).',
      })

    const list = (input: { readonly query?: string | undefined }) =>
      Effect.map(all, skills => {
        const query = input.query?.trim().toLowerCase() ?? ''
        return skills.map(each => each.summary).filter(skill => query === '' || `${skill.name} ${skill.description}`.toLowerCase().includes(query))
      })

    const contentsOf = (summary: SkillSummary) =>
      Effect.forEach(summary.files, file => Effect.map(fs.readFileString(path.join(summary.path, file)), text => [file, text] as const), {
        concurrency: 8,
      }).pipe(
        Effect.map(entries => Object.fromEntries(entries.filter(([, text]) => text.length <= maxSkillFileBytes))),
        Effect.mapError(failed(`the files of ${summary.name} could not be read`)),
      )

    const get = (input: { readonly name: string; readonly files?: boolean | undefined }) =>
      Effect.gen(function* () {
        const skill = (yield* all).find(each => each.summary.name === input.name)
        if (skill === undefined) return yield* notFound(input.name)
        const detail: SkillDetail = {
          ...skill.summary,
          instructions: skill.instructions,
          contents: input.files === true ? yield* contentsOf(skill.summary) : null,
        }
        return detail
      })

    const add = (input: { readonly name: string; readonly files: SkillFiles; readonly pack?: string | undefined; readonly replace?: boolean | undefined }) =>
      Effect.gen(function* () {
        const folder = path.join(options.installed, input.name)
        if (input.replace !== true && (yield* fs.exists(folder)))
          return yield* new SkillConflict({
            name: input.name,
            message: `an installed skill named ${input.name} exists`,
            hint: 'Pass replace: true to overwrite it, or remove it first with skills.remove.',
          })
        // Written beside the target and renamed in, so a reader never sees half a skill.
        const staging = `${folder}.partial`
        yield* fs.remove(staging, { recursive: true, force: true })
        for (const [file, text] of Object.entries(input.files)) {
          const target = path.join(staging, file)
          yield* fs.makeDirectory(path.dirname(target), { recursive: true })
          yield* fs.writeFileString(target, text)
        }
        yield* fs.writeFileString(path.join(staging, markerFile), `${JSON.stringify({ pack: input.pack ?? null })}\n`)
        yield* fs.remove(folder, { recursive: true, force: true })
        yield* fs.rename(staging, folder)
        const skill = yield* read(options.installed, 'installed', input.name)
        if (Option.isNone(skill))
          return yield* new SkillsStorageFailure({ message: `${input.name} was written but cannot be read back`, hint: `Check ${folder}.` })
        return skill.value.summary
      }).pipe(
        Effect.catchTag('PlatformError', failed(`the skill ${input.name} could not be written`)),
        Effect.withSpan('skill add', { attributes: { files: Object.keys(input.files).length } }),
      )

    const remove = (input: { readonly name: string }) =>
      Effect.gen(function* () {
        const folder = path.join(options.installed, input.name)
        if (!(yield* fs.exists(path.join(folder, 'SKILL.md')))) return yield* notFound(input.name)
        yield* fs.remove(folder, { recursive: true })
        return { name: input.name, removed: true }
      }).pipe(Effect.catchTag('PlatformError', failed(`the skill ${input.name} could not be removed`)))

    return { list, get, add, remove }
  })

const firstLine = (body: string) =>
  body
    .split('\n')
    .map(line => line.replace(/^#+\s*/, '').trim())
    .find(line => line !== '') ?? ''

const exposures = exposeTools({
  name: 'skills',
  entries: [
    { _tag: 'Tool', operation: skillsList.id },
    { _tag: 'Tool', operation: skillsGet.id },
    { _tag: 'Tool', operation: skillsAdd.id },
    { _tag: 'Tool', operation: skillsRemove.id, destructive: true },
  ],
})

/** `skills.list`, `skills.get`, `skills.add` and `skills.remove` over the skill folders; nothing is read until a call. */
export const skillsPlugin = (options: SkillsOptions) =>
  definePlugin({
    id: 'skills',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const skills = yield* makeSkills(options)
      const contributions = [
        contribute(skillsList).impl({ name: 'folders', run: skills.list }),
        contribute(skillsGet).impl({ name: 'folders', run: skills.get }),
        contribute(skillsAdd).impl({ name: 'folders', run: skills.add }),
        contribute(skillsRemove).impl({ name: 'folders', run: skills.remove }),
      ]
      return options.expose === false ? contributions : [...contributions, exposures]
    }),
  })
