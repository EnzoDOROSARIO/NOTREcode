import { contribute, definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate, type Migration } from '@maocode/storage-sqlite'
import { Clock, Context, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { SqlClient } from 'effect/sql'
import {
  uiContributions,
  uiModule,
  UiModuleUnavailable,
  workbenchLayoutGet,
  workbenchLayoutReset,
  workbenchLayoutSet,
  workbenchOperations,
  WorkbenchPresetMissing,
  workbenchPresetsGet,
  workbenchPresetsList,
  workbenchPresetsRemove,
  workbenchPresetsSave,
  WorkbenchStorageFailure,
} from './contracts.ts'
import { WorkbenchDocument } from './layout/document.ts'
import { Documents } from './layout/migrate.ts'
import { whenLoaded } from './when-loaded.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-workbench-layouts',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE workbench_layouts (device TEXT PRIMARY KEY, document TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
          sql`CREATE TABLE workbench_presets (name TEXT PRIMARY KEY, document TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
        ]),
      ),
    ),
  },
]

const Row = Schema.Struct({ document: Schema.String, updated_at: Schema.Number })
const PresetRow = Schema.Struct({ name: Schema.String, document: Schema.String, updated_at: Schema.Number })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const decodePresetRows = Schema.decodeUnknownEffect(Schema.Array(PresetRow))
const encodeDocument = Schema.encodeEffect(Schema.fromJsonString(WorkbenchDocument))
const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const storageFailure = (cause: { readonly message: string }) =>
  new WorkbenchStorageFailure({
    message: `the workbench layouts could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database is writable and not locked by another process, then retry; the stored layouts are unchanged.',
  })

/** Stored text goes back through the versioned decoder, so an old layout is migrated on read. */
const readDocument = (text: string) => parseJson(text).pipe(Effect.flatMap(Documents.decodeDocument))

const countPanels = (document: WorkbenchDocument) => Object.keys(document.layout.panels).length

export const WorkbenchOptions = Schema.Struct({
  /** Plugin id → the plugin's folder; `ui.module` serves files under `<folder>/ui/` only. */
  uiRoots: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})
export type WorkbenchOptions = typeof WorkbenchOptions.Type

const uiPath = /^ui\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(js|mjs|css|html)$/
const contentTypes = { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html' } as const

const unavailable = (plugin: string, path: string, reason: string) =>
  new UiModuleUnavailable({
    message: `the UI file ${path} of plugin ${plugin} cannot be served: ${reason}`,
    hint: "Ship the file under the plugin's ui/ folder (a .js, .mjs, .css or .html path relative to the plugin), and check that the plugin is installed.",
  })

const exposures = exposeTools({
  name: 'workbench',
  entries: [
    { _tag: 'Tool', operation: uiContributions.id, cli: { path: ['ui', 'contributions'], capabilities: [] } },
    { _tag: 'Internal', operation: uiModule.id, reason: 'serves plugin UI files to a page; not a tool an agent or a person calls directly' },
    { _tag: 'Tool', operation: workbenchLayoutGet.id, cli: { path: ['workbench', 'layout', 'get'], capabilities: [] } },
    { _tag: 'Tool', operation: workbenchLayoutSet.id, cli: { path: ['workbench', 'layout', 'set'], capabilities: [] } },
    { _tag: 'Tool', operation: workbenchLayoutReset.id, destructive: true, cli: { path: ['workbench', 'layout', 'reset'], capabilities: [] } },
    {
      _tag: 'Tool',
      operation: workbenchPresetsList.id,
      cli: { path: ['workbench', 'presets', 'list'], capabilities: [] },
      render: { _tag: 'Text', lines: [{ each: 'presets', lines: ['{name}\t{panels} panels\t{updatedAt|time}'] }] },
    },
    { _tag: 'Tool', operation: workbenchPresetsGet.id, cli: { path: ['workbench', 'presets', 'get'], positional: ['name'], capabilities: [] } },
    { _tag: 'Tool', operation: workbenchPresetsSave.id, cli: { path: ['workbench', 'presets', 'save'], positional: ['name'], capabilities: [] } },
    {
      _tag: 'Tool',
      operation: workbenchPresetsRemove.id,
      destructive: true,
      cli: { path: ['workbench', 'presets', 'remove'], positional: ['name'], capabilities: [] },
    },
  ],
})

/**
 * Workbench layouts per device and named presets over SQLite, the base of `ui.contributions` (plugins append with
 * `contributeUi`) and `ui.module`, which serves a plugin's prebuilt UI files from its folder.
 */
export const workbenchPlugin = (options: WorkbenchOptions = {}) =>
  definePlugin({
    id: 'workbench',
    version: '0.1.0',
    operations: workbenchOperations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const digest = Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest)
      yield* migrate({ plugin: 'workbench', migrations })
      const roots = options.uiRoots ?? {}

      const readUi = Effect.fn('ui module read')(function* (input: { readonly plugin: string; readonly path: string }) {
        const root = roots[input.plugin]
        const match = uiPath.exec(input.path)
        if (root === undefined) return yield* unavailable(input.plugin, input.path, 'the plugin ships no UI folder')
        if (match === null || input.path.split('/').some(segment => segment === '..'))
          return yield* unavailable(input.plugin, input.path, 'only files under ui/ ending in .js, .mjs, .css or .html are served')
        const realRoot = yield* fs
          .realPath(path.join(root, 'ui'))
          .pipe(Effect.mapError(() => unavailable(input.plugin, input.path, 'the plugin has no ui/ folder')))
        const file = yield* fs.realPath(path.join(root, input.path)).pipe(Effect.mapError(() => unavailable(input.plugin, input.path, 'no such file')))
        if (!file.startsWith(realRoot + path.sep)) return yield* unavailable(input.plugin, input.path, 'the path leaves the ui/ folder')
        const bytes = yield* fs.readFile(file).pipe(Effect.mapError(error => unavailable(input.plugin, input.path, error.message)))
        const contentType = contentTypes[match[1] === 'mjs' || match[1] === 'css' || match[1] === 'html' ? match[1] : 'js']
        return { source: new TextDecoder().decode(bytes), sha256: yield* digest.digestHex(Digest.sha256, bytes), contentType }
      })

      const presetSummaries = sql`SELECT name, document, updated_at FROM workbench_presets ORDER BY updated_at DESC, name ASC`.pipe(
        Effect.flatMap(decodePresetRows),
        Effect.mapError(storageFailure),
        Effect.flatMap(rows =>
          Effect.forEach(rows, row =>
            readDocument(row.document).pipe(
              Effect.map(document => [{ name: row.name, panels: countPanels(document), updatedAt: row.updated_at }]),
              // A preset an older or newer build cannot read is skipped from the list, not fatal to it.
              Effect.orElseSucceed(() => []),
            ),
          ),
        ),
        Effect.map(rows => ({ presets: rows.flat() })),
      )

      return [
        // Exposure marks apply only when the mcp plugin (tools.exposed) is loaded.
        whenLoaded(exposures),
        contribute(uiContributions).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
        contribute(uiModule).impl({ name: 'plugin-folder', strength: 'default', run: input => readUi(input) }),
        contribute(workbenchLayoutGet).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const rows = yield* sql`SELECT document, updated_at FROM workbench_layouts WHERE device = ${input.device}`.pipe(
                Effect.flatMap(decodeRows),
                Effect.mapError(storageFailure),
              )
              const row = rows[0]
              if (row === undefined) return { document: null, updatedAt: null }
              // A stored layout this build cannot read reads as none: the client shows its default and the next save replaces it.
              const document = yield* readDocument(row.document).pipe(Effect.orElseSucceed(() => null))
              return { document, updatedAt: row.updated_at }
            }),
        }),
        contribute(workbenchLayoutSet).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const text = yield* encodeDocument(input.document).pipe(Effect.mapError(storageFailure))
              const updatedAt = yield* Clock.currentTimeMillis
              yield* sql`INSERT INTO workbench_layouts (device, document, updated_at) VALUES (${input.device}, ${text}, ${updatedAt})
                ON CONFLICT (device) DO UPDATE SET document = excluded.document, updated_at = excluded.updated_at`.pipe(Effect.mapError(storageFailure))
              return { updatedAt }
            }),
        }),
        contribute(workbenchLayoutReset).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            sql`DELETE FROM workbench_layouts WHERE device = ${input.device} RETURNING device`.pipe(
              Effect.map(rows => ({ removed: rows.length > 0 })),
              Effect.mapError(storageFailure),
            ),
        }),
        contribute(workbenchPresetsList).impl({ name: 'sqlite', strength: 'default', run: () => presetSummaries }),
        contribute(workbenchPresetsGet).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const rows = yield* sql`SELECT name, document, updated_at FROM workbench_presets WHERE name = ${input.name}`.pipe(
                Effect.flatMap(decodePresetRows),
                Effect.mapError(storageFailure),
              )
              const row = rows[0]
              if (row === undefined)
                return yield* new WorkbenchPresetMissing({
                  message: `no workbench preset is named ${input.name}`,
                  hint: 'List the saved presets with `mao workbench presets list`, or save the current layout under this name first.',
                })
              const document = yield* readDocument(row.document).pipe(Effect.mapError(storageFailure))
              return { name: row.name, document, updatedAt: row.updated_at }
            }),
        }),
        contribute(workbenchPresetsSave).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const text = yield* encodeDocument(input.document).pipe(Effect.mapError(storageFailure))
              const updatedAt = yield* Clock.currentTimeMillis
              yield* sql`INSERT INTO workbench_presets (name, document, updated_at) VALUES (${input.name}, ${text}, ${updatedAt})
                ON CONFLICT (name) DO UPDATE SET document = excluded.document, updated_at = excluded.updated_at`.pipe(Effect.mapError(storageFailure))
              return { name: input.name, panels: countPanels(input.document), updatedAt }
            }),
        }),
        contribute(workbenchPresetsRemove).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            sql`DELETE FROM workbench_presets WHERE name = ${input.name} RETURNING name`.pipe(
              Effect.map(rows => ({ removed: rows.length > 0 })),
              Effect.mapError(storageFailure),
            ),
        }),
      ]
    }),
  })
