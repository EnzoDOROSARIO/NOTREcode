import { expect } from '@effect/vitest'
import { Config, Effect, FileSystem, Layer } from 'effect'
import { freshDatabase } from '../../packages/storage/src/fresh-database.ts'

const pluginsDirectory = new URL('../../plugins', import.meta.url).pathname
/** Tests about migrations, backups, setup and the first start: each of their homes migrates itself, as an installation does. */
const migratesItself = /\/(?:plugins\/backup|packages\/storage)\/|[/-](?:migrations?|backup|restore|onboarding|setup|upgrade|first-(?:run|start|boot))[-.]/u
/**
 * `NOTRECODE_TEST_DATABASE_COPY=0`: every home of the run migrates itself. main-check's run sets it (`shard-unit.ts --record`),
 * so a fault a copy would hide shows on main the same day.
 */
const copies = Effect.runSync(Config.String('NOTRECODE_TEST_DATABASE_COPY').pipe(Config.withDefault('1'))) !== '0'
let shipped: Promise<ReadonlySet<string>> | undefined

/**
 * Every runtime a test boots on a new home used to apply every plugin's migrations, most of the boot. This run's homes
 * start from a migrated copy instead (`packages/storage/src/database-template.ts`), loaded by the first test that boots.
 *
 * A test file `migratesItself` matches never gets a copy, nor does a database opened outside a test.
 *
 * Files share a copy when every plugin in the set is one of the repository's (`plugins/<id>`). A set with a plugin the
 * test wrote shares it inside its own file only: two files may each call theirs `probe`, with different tables.
 */
freshDatabase.open = request =>
  Layer.unwrap(
    Effect.gen(function* () {
      const file = expect.getState().testPath
      if (file === undefined || migratesItself.test(file)) return request.open(request.filename)
      const [{ openFromTemplate }, NodeServices] = yield* Effect.promise(() =>
        Promise.all([import('../../packages/storage/src/database-template.ts'), import('@effect/platform-node/NodeServices')]),
      )
      // After the import: main-check's record names this module for every file that boots, so a change to it runs them.
      if (!copies) return request.open(request.filename)
      shipped ??= Effect.runPromise(
        Effect.flatMap(FileSystem.FileSystem, fs => fs.readDirectory(pluginsDirectory)).pipe(
          Effect.map(names => new Set(names)),
          Effect.provide(NodeServices.layer),
        ),
      )
      const known = yield* Effect.promise(() => shipped ?? Promise.resolve(new Set<string>()))
      const scope = request.plugins.every(id => known.has(id)) ? '' : file

      return openFromTemplate(request, scope).pipe(Layer.provide(NodeServices.layer))
    }),
  )
