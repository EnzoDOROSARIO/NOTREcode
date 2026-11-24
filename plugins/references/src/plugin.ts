import { instructionsResolve } from '@maocode/instructions/contracts'
import { contribute, CurrentInvocation, definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Config, Duration, Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import {
  NoThread,
  operations,
  referencesAttach,
  referencesDetach,
  referencesList,
  referencesRemove,
  ReferencesOptions,
  referencesSave,
  UnknownReference,
} from './contracts.ts'
import { prepare, promptText } from './library.ts'
import { makeReferenceStore, migrations } from './store.ts'

const describeLine = '{name}\t{kind}\t{path}[[\t({source}[[ @ {ref}]])]]'

const exposures = exposeTools({
  name: 'references',
  entries: [
    {
      _tag: 'Tool',
      operation: referencesList.id,
      cli: { flags: { threadId: 'thread' } },
      render: {
        _tag: 'Text',
        lines: [
          { each: 'references', lines: [describeLine], empty: 'no saved references; add one with `mao references save <name> <directory-or-git-url>`.' },
          { status: '[[attached: {attached|join}]]' },
        ],
      },
    },
    { _tag: 'Tool', operation: referencesSave.id, cli: { positional: ['name', 'source'] }, render: { _tag: 'Text', lines: [`saved ${describeLine}`] } },
    {
      _tag: 'Tool',
      operation: referencesRemove.id,
      destructive: true,
      cli: { positional: ['name'] },
      render: { _tag: 'Text', lines: ['{removed|map:true=removed,false=no reference had that name}'] },
      complete: { name: { list: referencesList.id, rows: 'references' } },
    },
    {
      _tag: 'Tool',
      operation: referencesAttach.id,
      cli: { positional: ['name'], flags: { threadId: 'thread' } },
      render: { _tag: 'Text', lines: ['attached to {threadId}: {attached|join}'] },
      complete: { name: { list: referencesList.id, rows: 'references' } },
    },
    {
      _tag: 'Tool',
      operation: referencesDetach.id,
      cli: { positional: ['name'], flags: { threadId: 'thread' } },
      render: { _tag: 'Text', lines: ['attached to {threadId}: {attached|join|default:nothing}'] },
      complete: { name: { list: referencesList.id, rows: 'references' } },
    },
  ],
})

/** A content hash for change detection, not a security digest (FNV-1a, 32 bits). */
const hashOf = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Saved references and their attachments over SQLite; attached ones join the thread's instructions as one
 * read-only document. Setup needs the entry point's `SqlClient`; saving needs `FileSystem`, `Path` and a
 * `ChildProcessSpawner` (all in `NodeServices.layer`).
 */
export const referencesPlugin = (options: ReferencesOptions = {}) =>
  definePlugin({
    id: 'references',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(ReferencesOptions)(options)
      const sql = yield* SqlClient.SqlClient
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner>()
      yield* migrate({ plugin: 'references', migrations })
      const store = makeReferenceStore(sql)
      const home = settings.home ?? Option.getOrElse(yield* Config.option(Config.String('HOME')), () => '/')
      const prepareOptions = {
        clonesDirectory: settings.clonesDirectory ?? path.join(home, '.maocode', 'references'),
        home,
        git: settings.git ?? 'git',
        cloneTimeout: Duration.millis(settings.cloneTimeoutMs ?? 300_000),
      }

      const threadOf = (input: { readonly threadId?: string }) =>
        Effect.gen(function* () {
          if (input.threadId !== undefined) return input.threadId
          const thread = (yield* CurrentInvocation).scope.thread
          if (thread !== undefined) return thread
          return yield* new NoThread({
            message: 'no thread to change',
            hint: 'Pass --thread <id> (threadId); only a call made inside a thread defaults to it.',
          })
        })
      const attachedOf = (threadId: string) => Effect.map(store.attachedNames(threadId), attached => ({ threadId, attached }))

      const instructions = contribute(instructionsResolve).finalize({
        name: 'attached-references',
        map: output =>
          Effect.gen(function* () {
            const thread = (yield* CurrentInvocation).scope.thread
            if (thread === undefined) return output
            const text = promptText(yield* Effect.orElseSucceed(store.attached(thread), () => []))
            if (text === '') return output
            return {
              ...output,
              documents: [
                ...output.documents,
                {
                  path: `maocode:references/${thread}`,
                  scope: 'project' as const,
                  content: text,
                  reason: { _tag: 'GlobalRoot' as const, root: 'references' },
                  hash: hashOf(text),
                },
              ],
            }
          }),
      })

      return [
        contribute(referencesList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const thread = input.threadId ?? (yield* CurrentInvocation).scope.thread
              return { references: yield* store.all, attached: thread === undefined ? [] : yield* store.attachedNames(thread) }
            }),
        }),
        contribute(referencesSave).impl({
          name: 'sqlite',
          strength: 'default',
          // The clone runs before the write: a slow clone never holds a transaction.
          run: input =>
            Effect.flatMap(prepare(prepareOptions, input).pipe(Effect.provideContext(services)), reference => Effect.as(store.put(reference), reference)),
        }),
        contribute(referencesRemove).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const existing = yield* store.get(input.name)
              if (existing === undefined) return { removed: false }
              const removed = yield* store.remove(input.name)
              // Only a clone this plugin made is deleted; a directory reference is never touched.
              if (existing.kind === 'git' && existing.path.startsWith(`${prepareOptions.clonesDirectory}/`))
                yield* Effect.ignore(fs.remove(existing.path, { recursive: true, force: true }))
              return { removed }
            }),
        }),
        contribute(referencesAttach).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const threadId = yield* threadOf(input)
              if ((yield* store.get(input.name)) === undefined)
                return yield* new UnknownReference({
                  message: `no reference is named ${input.name}`,
                  hint: 'Save it first with `mao references save <name> <directory-or-git-url>`, or list the saved ones.',
                })
              yield* store.attach(threadId, input.name)
              return yield* attachedOf(threadId)
            }),
        }),
        contribute(referencesDetach).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const threadId = yield* threadOf(input)
              yield* store.detach(threadId, input.name)
              return yield* attachedOf(threadId)
            }),
        }),
        ...(settings.instructions === false ? [] : [whenLoaded(instructions)]),
        whenLoaded(exposures),
      ]
    }),
  })
