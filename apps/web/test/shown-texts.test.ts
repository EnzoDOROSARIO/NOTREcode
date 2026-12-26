import { assert, describe, it } from '@effect/vitest'
import { Disconnected, ProtocolError, Unauthenticated } from '@notrecode/transport'
import { Effect } from 'effect'
import { build } from 'vite'
import { webViteConfig } from '../src/vite-config.ts'
import { buildTimeout, productionBuild } from './production-build.ts'

const root = new URL('..', import.meta.url).pathname

/** One error and one operation a page uses, next to one of each that nothing imports. */
const contract = `
import { Effect, Schema } from 'effect'
import { defineOperation } from '@notrecode/kernel/operation'

export class Shown extends Schema.TaggedError()('Shown', {
  message: Schema.String,
  hint: Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed('hint of the used error'))),
}) {}
export class Unused extends Schema.TaggedError()('Unused', {
  message: Schema.String,
  hint: Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed('hint of the unused error'))),
}) {}

const Name = Schema.Trimmed.check(Schema.isMaxLength(5, { message: 'message of the used limit' }))
const UnusedName = Schema.Trimmed.check(Schema.isMaxLength(5, { message: 'message of the unused limit' }))

export const rename = defineOperation({
  id: 'shown-texts.rename',
  kind: 'mutation',
  description: 'description of the used operation',
  input: Schema.Struct({ name: Name }),
  output: Schema.Void,
  error: Shown,
})
export const unused = defineOperation({
  id: 'shown-texts.unused',
  kind: 'mutation',
  description: 'description of the unused operation',
  input: Schema.Struct({ name: UnusedName }),
  output: Schema.Void,
  error: Unused,
})
`

const page = `
import { Exit, Schema } from 'effect'
import { rename, Shown } from './shown-texts-contract.ts'

export const hint = new Shown({ message: 'no' }).hint
export const description = rename.description
export const refusal = String(Schema.decodeUnknownExit(rename.input)({ name: 'too long' }))
export const accepted = Exit.isSuccess(Schema.decodeUnknownExit(rename.input)({ name: 'short' }))
`

const sources = new Map([
  [`${root}shown-texts-page.js`, page],
  [`${root}shown-texts-contract.ts`, contract],
])

/** The page above, bundled with the plugin the real page's config marks its contracts with. */
const bundled = Effect.promise(async () => {
  const marks = (webViteConfig({ root }).plugins ?? []).filter(
    plugin => plugin !== null && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'notrecode:pure-contract-calls',
  )
  const built = await build({
    root,
    configFile: false,
    logLevel: 'error',
    plugins: [
      ...marks,
      {
        name: 'shown-texts',
        enforce: 'pre',
        resolveId: id => [...sources.keys()].find(path => path.endsWith(id.replace(/^\./u, ''))),
        load: id => sources.get(id),
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: { entry: `${root}shown-texts-page.js`, formats: ['es'] },
    },
  })
  const output = [built].flat()[0]
  return output !== undefined && 'output' in output ? output.output[0].code : ''
})

describe('texts the page shows', () => {
  it.effect(
    'the page keeps the hint and the limit of what it uses, and drops the help text of operations and what nothing imports',
    () =>
      Effect.gen(function* () {
        const code = yield* bundled
        const ran = yield* Effect.promise(() => import(`data:text/javascript,${encodeURIComponent(code)}`))
        assert.strictEqual(ran.hint, 'hint of the used error')
        assert.isUndefined(ran.description, 'the server keeps an operation’s help text')
        assert.include(ran.refusal, 'message of the used limit')
        assert.isTrue(ran.accepted)
        for (const text of [
          'hint of the unused error',
          'message of the unused limit',
          'description of the used operation',
          'description of the unused operation',
        ]) {
          assert.notInclude(code, text, 'a call missing from pure-contract-calls.ts keeps it')
        }
      }),
    buildTimeout,
  )

  it.effect(
    'the built page still carries what it says when the connection drops, is refused or does not match',
    () =>
      Effect.gen(function* () {
        const files = yield* productionBuild
        const code = files.flatMap(file => (file.kind === 'chunk' ? [file.text] : [])).join('\n')
        const shown = [new Disconnected({ message: '' }).hint, new Unauthenticated({ reason: '' }).hint, new ProtocolError({ message: '' }).hint]
        for (const hint of shown) {
          // The minifier picks its own quotes, so the longest stretch without one is looked for.
          const stretch = hint.split(/['"`]/u).toSorted((a, b) => b.length - a.length)[0] ?? hint
          assert.include(code, stretch, 'a text a person reads was dropped from the page')
        }
      }),
    buildTimeout,
  )
})
