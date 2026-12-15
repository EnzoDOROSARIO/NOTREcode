import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, JsonSchema, Schema, SchemaRepresentation } from 'effect'
import { noteOperations, notesCreate, textSlugify } from '../src/contracts.ts'
import { contractManifest } from '../src/manifest.ts'
import { manifestPath, renderManifest } from '../src/write-manifest.ts'
import { platform, pythonSpawnTimeout, runPython } from './python.ts'

const cases = [
  {
    operation: notesCreate,
    values: [
      { title: 'ok', body: '' },
      { title: 'ok', body: 'b', tags: ['x'] },
      { title: '', body: 'b' },
      { title: 'ok' },
      { title: 'ok', body: 'b', tags: [1] },
      'not an object',
    ],
  },
  { operation: textSlugify, values: [{ text: 'a' }, { text: '' }, {}, { text: 3 }] },
]

const slugOutputs = [{ slug: 'hello-world' }, { slug: 'Not A Slug' }, { slug: '-x' }]

/** One Python process validates every job of the file: Python start-up dominates, not validation. */
const validateAllInPython = (jobs: ReadonlyArray<{ readonly schema: unknown; readonly values: ReadonlyArray<unknown> }>) =>
  Effect.map(
    runPython({
      args: [
        '-c',
        'import json,sys; from notrecode_client import validate; jobs=json.load(sys.stdin); print(json.dumps([[not validate(j["schema"], v) for v in j["values"]] for j in jobs]))',
      ],
      stdin: JSON.stringify(jobs),
    }),
    stdout => Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Array(Schema.Boolean))))(stdout),
  )

const pythonVerdicts = Effect.runSync(
  Effect.cached(
    Effect.gen(function* () {
      const manifest = yield* contractManifest(noteOperations)
      const contractOf = (id: string) => manifest.operations.find(entry => entry.id === id)
      const verdicts = yield* validateAllInPython([
        ...cases.map(({ operation, values }) => ({ schema: contractOf(operation.id)?.input, values })),
        { schema: contractOf(textSlugify.id)?.output, values: slugOutputs },
      ])

      return { inputs: verdicts.slice(0, cases.length), slugOutput: verdicts[cases.length] }
    }).pipe(Effect.provide(platform)),
  ),
)

describe.concurrent('language-neutral contract manifest', () => {
  it.effect('the checked-in manifest is regenerated from the Effect Schemas (run `node poc/interop/src/write-manifest.ts`)', () =>
    Effect.gen(function* () {
      const checkedIn = yield* FileSystem.FileSystem.use(fs => Effect.flatMap(manifestPath, fs.readFileString))
      // Compared parsed, since oxfmt owns the checked-in file's layout.
      assert.deepStrictEqual(JSON.parse(checkedIn), JSON.parse(yield* renderManifest))
    }).pipe(Effect.provide(platform)),
  )

  it.effect('every operation exports kind, fingerprint and JSON Schemas; the fingerprint follows the wire contract', () =>
    Effect.gen(function* () {
      const manifest = yield* contractManifest(noteOperations)
      assert.deepStrictEqual(
        manifest.operations.map(operation => [operation.id, operation.kind]),
        [
          ['notes.create', 'mutation'],
          ['notes.list', 'query'],
          ['notes.watch', 'subscription'],
          ['text.slugify', 'query'],
        ],
      )
      const create = manifest.operations.find(operation => operation.id === 'notes.create')
      assert.strictEqual(create?.error?.$ref, '#/$defs/NoteRejectedEncoded')
      const widened = yield* contractManifest([{ ...notesCreate, input: Schema.Struct({ title: Schema.String, body: Schema.String }) }])
      assert.notStrictEqual(widened.operations[0]?.fingerprint, create?.fingerprint)
      assert.strictEqual((yield* contractManifest(noteOperations)).operations[0]?.fingerprint, create?.fingerprint)
    }).pipe(Effect.provide(platform)),
  )

  it.live(
    'three validators agree on every sample: Effect decoder, Python JSON Schema validator, Effect Schema rebuilt from the JSON Schema',
    () =>
      Effect.gen(function* () {
        const manifest = yield* contractManifest(noteOperations)
        const python = yield* pythonVerdicts
        for (const [index, { operation, values }] of cases.entries()) {
          const contract = manifest.operations.find(entry => entry.id === operation.id)
          assert.isDefined(contract)
          if (!contract) return
          const effect = values.map(value => Schema.decodeUnknownResult(Schema.toCodecJson(operation.input))(value)._tag === 'Success')
          const rebuilt = SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(contract.input))
          // The rebuilt schema has no transformations, so its type side is the wire shape and `is` is a full check.
          const fromManifest = values.map(value => Schema.is(rebuilt)(value))
          assert.deepStrictEqual(python.inputs[index], effect, `python vs effect on ${operation.id}`)
          assert.deepStrictEqual(fromManifest, effect, `rebuilt vs effect on ${operation.id}`)
        }
      }).pipe(Effect.provide(platform)),
    pythonSpawnTimeout,
  )

  it.live(
    'output schemas with $defs and patterns: Python rejects a slug the Effect Schema rejects',
    () =>
      Effect.gen(function* () {
        const effect = slugOutputs.map(value => Schema.decodeUnknownResult(Schema.toCodecJson(textSlugify.output))(value)._tag === 'Success')
        assert.deepStrictEqual(effect, [true, false, false])
        assert.deepStrictEqual((yield* pythonVerdicts).slugOutput, effect)
      }).pipe(Effect.provide(platform)),
    pythonSpawnTimeout,
  )
})
