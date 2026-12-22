import { assert, describe, it } from '@effect/vitest'
import { islandParams, sharedReaders } from '../rules/island-params.ts'
import { WebScan } from '../rules/web.ts'

const command = (name: string, reads: string) =>
  `export class ${name} extends Command.Service<${name}>()('x/${name}', { args: {}, success: M }) {
  static readonly layer = this.toLayer(Effect.gen(function* () { ${reads}; return () => Effect.void }))
}\n`

const titleCallsIn = (text: string) => WebScan.titleCalls({ path: 'fixture.ts', text })

describe('panel params are read per instance', () => {
  it('flags a shared provide of a params reader, in the module or through a relative import, and nothing else', () => {
    const reader = command('ReadOpening', `const thread = (yield* IslandParams).thread`)
    const plain = command('LoadBoard', `const client = yield* KernelClient`)
    const files = new Map([
      ['p/ui/shared.ts', `${reader}${plain}export const A = X.pipe(Component.provide([ReadOpening.layer, LoadBoard.layer]))`],
      ['p/ui/local.ts', `${reader}export const A = X.pipe(Component.provide([ReadOpening.layer], { local: true }))`],
      ['p/ui/plain.ts', `${plain}export const A = X.pipe(Component.provide([LoadBoard.layer]))`],
      ['p/ui/helper.ts', `${command('ReadTwo', `const p = yield* islandParams(ThreadParams)`)}`],
      ['p/ui/imported.ts', `import { ReadTwo } from './helper.ts'\nexport const A = X.pipe(Component.provide(ReadTwo.layer))`],
      ['p/ui/spread.ts', `${reader}const layers = [ReadOpening.layer]\nexport const A = X.pipe(Component.provide([...layers]))`],
      ['p/ui/host.ts', `export const A = X.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of(params))]))`],
      ['p/ui/props.ts', `${reader}export const A = X.pipe(Component.provide(() => ReadOpening.layer))`],
      ['p/ui/direct.ts', `${reader}export const A = Component.provide(X, ReadOpening.layer)`],
      [
        'p/ui/api.js',
        `const load = Layer.effect(Load, Effect.map(IslandParams, params => params))\nexport default api => ({ component: X.pipe(api.ui.Component.provide([load])) })`,
      ],
    ])
    const facts = new Map(
      [...files].flatMap(([path, text]) => {
        const fact = islandParams.scan({ path, text })
        return fact === undefined ? [] : [[path, fact] as const]
      }),
    )
    assert.deepStrictEqual(sharedReaders(facts), ['p/ui/shared.ts:7', 'p/ui/imported.ts:2', 'p/ui/spread.ts:5', 'p/ui/direct.ts:4', 'p/ui/api.js:2'])
  })
})

describe('tooltips on the page', () => {
  it('reads a title set through attr and attrs, and nothing else', () => {
    assert.strictEqual(titleCallsIn(`h.button.attr('title', 'Copy').attr('data-tip', 'Copy')`).length, 1)
    assert.strictEqual(titleCallsIn(`h.dd.attrs({ id: 'x', title: name })`).length, 1)
    assert.strictEqual(titleCallsIn(`button.setAttribute('title', words)`).length, 1)
    assert.strictEqual(titleCallsIn(`h.button.attr(compact ? 'data-tip' : 'title', words)`).length, 1)
    assert.strictEqual(titleCallsIn(`h.dd.attrs({ id: 'x' }).attr('aria-label', 'title')`).length, 0)
  })
})

describe('YumCSS style bindings', () => {
  it('catches aliases, exported declarations and later exports, not private constants', () => {
    const source = `import { style as row } from './styles.ts'
export const seat = {}
const local = {}, other = {}
css(row); css.class(local, seat); css.class(other); css.class({})
export { other }`
    assert.deepStrictEqual(WebScan.missedBindings({ path: 'view.ts', text: source }), ['view.ts:4 row', 'view.ts:4 seat', 'view.ts:4 other'])
  })
})
