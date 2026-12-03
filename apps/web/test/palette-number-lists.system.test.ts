import { assert, describe, it } from '@effect/vitest'
import { expect, type Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, openSession, platform, seeAttached, text, type Viewport } from './dev-session.ts'

/**
 * The generated form of a repeated numeric field, refused before dispatch: `fieldsOf` spells an array of integers or
 * numbers as one textarea, and every token of it is a value of its own. A bad token names the field and its 1-based
 * item beside the form, and the operation is never called — the scratch query records the input of each call that did
 * reach the server, so a second real query answers what the form dispatched instead of the UI being trusted on its own.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/**
 * The scratch plugin, written where a plugin author's own lives: it imports by the file URLs this package resolves,
 * declares a query whose input has an integer list and a number list, and exposes it with the read of its call log.
 */
const scratchPlugin = `import { Effect, Ref, Schema } from '${import.meta.resolve('effect')}'
import { contribute, defineOperation, definePlugin } from '${import.meta.resolve('@maocode/kernel')}'
import { exposeTools } from '${import.meta.resolve('@maocode/mcp/contracts')}'

const calls = Ref.makeUnsafe([])
const measure = defineOperation({
  id: 'lab.measure',
  kind: 'query',
  description: 'Echoes the lists a palette form sent. Read-only.',
  input: Schema.Struct({
    retries: Schema.optionalKey(Schema.Array(Schema.Int)),
    ratios: Schema.optionalKey(Schema.Array(Schema.Finite)),
  }),
  output: Schema.Struct({ retries: Schema.Array(Schema.Int), ratios: Schema.Array(Schema.Finite) }),
})
const counted = defineOperation({
  id: 'lab.calls',
  kind: 'query',
  description: 'What each lab.measure call sent, in order. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({ calls: Schema.Array(Schema.String) }),
})
export default definePlugin({
  id: 'lab-number-lists',
  version: '1.0.0',
  operations: [measure, counted],
  setup: Effect.succeed([
    contribute(measure).impl({
      name: 'echo',
      run: input =>
        Ref.updateAndGet(calls, seen => [...seen, JSON.stringify(input)]).pipe(
          Effect.map(() => ({ retries: input.retries ?? [], ratios: input.ratios ?? [] })),
        ),
    }),
    contribute(counted).impl({ name: 'read', run: () => Effect.map(Ref.get(calls), calls => ({ calls })) }),
    exposeTools({
      name: 'lab-number-lists',
      entries: [
        { _tag: 'Tool', operation: 'lab.measure' },
        { _tag: 'Tool', operation: 'lab.calls' },
      ],
    }),
  ]),
})
`

const writeScratch = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(directory, 'lab-number-lists.ts')
    yield* fs.writeFileString(file, scratchPlugin)
    return file
  })

/** A palette row opened from the list: the palette is open once the list is, so this fills the query and clicks. */
const runTool = (page: Page, operation: string) =>
  Effect.gen(function* () {
    yield* fill(page, '#palette-input', operation)
    const row = `#palette-list [data-value="tool:${operation}"]`
    yield* seeAttached(page, row)
    yield* Effect.promise(() => page.locator(row).click())
    yield* seeAttached(page, `#tool-form[data-operation="${operation}"]`)
  })

const submit = (page: Page) => Effect.promise(() => page.locator('#tool-run').click())

/** The refusal beside the form: a form that dispatched instead would never print this line. */
const refusedWith = (page: Page, message: string) =>
  Effect.promise(() => expect(page.locator('#tool-form [role="alert"]')).toHaveText(message, { timeout: 10_000 }))

/** The JSON a run printed, once the result is drawn. */
const resultOf = (page: Page) =>
  Effect.gen(function* () {
    yield* seeAttached(page, '#tool-result pre')
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(yield* text(page, '#tool-result pre'))
  })

const back = (page: Page) => Effect.promise(() => page.locator('#tool-back').click())

/** What the server has been called with so far: the calls every form refusal must leave untouched. */
const CallLog = Schema.Struct({ calls: Schema.Array(Schema.String) })
const callsSoFar = (page: Page) =>
  Effect.gen(function* () {
    yield* runTool(page, 'lab.calls')
    yield* submit(page)
    return Schema.decodeUnknownSync(CallLog)(yield* resultOf(page)).calls
  })

describe('web: a generated form refuses bad numbers in a repeated field before dispatch', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'names the field and its 1-based item for an integer and a number list, keeps commas, newlines and zero, and calls nothing until the lists parse',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const sources = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-web-lab-' })
          const plugin = yield* writeScratch(sources)
          const { paths, open, pageErrors } = yield* openSession('[]', { env: { MAOCODE_WEB_PLUGINS: plugin } })
          if (globalThis.process.env['MAOCODE_SCREENSHOTS'] === '1') yield* fs.makeDirectory(path.join(paths.artifacts, 'g2-number-lists'), { recursive: true })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `g2-number-lists/${viewport.name}-${name}.png`)
            yield* Effect.promise(() =>
              page
                .locator('#message-draft')
                .first()
                .press(globalThis.process.platform === 'darwin' ? 'Meta+k' : 'Control+k'),
            )
            yield* seeAttached(page, '#palette-input')
            // A second viewport shares the server: the calls this one must not add are the ones already there.
            const dispatched = (yield* callsSoFar(page)).length
            yield* back(page)

            // An integer list: the fraction is not one of its items, and the refusal names the second one.
            yield* runTool(page, 'lab.measure')
            yield* fill(page, '#tool-field-retries', '1,2.5')
            yield* submit(page)
            yield* refusedWith(page, 'retries item 2 needs an integer')
            yield* shoot('01-integer-refused')

            // A number list: the same shape in its own words. The integer list parses now, so only the ratios refuse.
            yield* fill(page, '#tool-field-retries', '1')
            yield* fill(page, '#tool-field-ratios', '1,not-a-number')
            yield* submit(page)
            yield* refusedWith(page, 'ratios item 2 needs a number')
            yield* shoot('02-number-refused')

            // Two refusals, no call: the server's own log is as long as it was before the form was filled in.
            yield* back(page)
            assert.strictEqual((yield* callsSoFar(page)).length, dispatched, 'a refused form dispatches nothing')
            yield* back(page)

            // Commas, a newline and a zero: every item parses, zero is a value, and the one call carries all of them.
            yield* runTool(page, 'lab.measure')
            yield* fill(page, '#tool-field-retries', '0, 2\n3')
            yield* fill(page, '#tool-field-ratios', '0.5,2')
            yield* submit(page)
            assert.deepStrictEqual(yield* resultOf(page), { retries: [0, 2, 3], ratios: [0.5, 2] })

            yield* back(page)
            const calls = yield* callsSoFar(page)
            assert.strictEqual(calls.length, dispatched + 1, 'the parsed form dispatches exactly once')
            assert.deepStrictEqual(JSON.parse(calls[dispatched] ?? 'null'), { retries: [0, 2, 3], ratios: [0.5, 2] })
            yield* shoot('03-parsed-result')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev process (runtime + SQLite + Vite), one Chromium and two viewports of a few palette runs; every wait is a
      // DOM signal, so this deadline only bounds a hung run.
      90_000,
    )
  })
})
