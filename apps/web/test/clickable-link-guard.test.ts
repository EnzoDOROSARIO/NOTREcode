import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { parseSync, Visitor } from 'oxc-parser'

/**
 * Clickable rows, cards and list items are links: they must be keyboard-reachable and use the shared `Link` helper
 * (`@notrecode/web-plugin/link`), or be a native interactive element. A clickable non-interactive element with neither a
 * role nor a tabindex is invisible to the keyboard; one with `aria-hidden="true"` is a dismiss backdrop and takes no
 * keyboard focus by design.
 */

const nonInteractiveTags = new Set(['div', 'li', 'span', 'section', 'article', 'tr', 'td', 'p', 'ul', 'ol', 'dl'])

const argText = (node: { readonly type?: string; readonly value?: unknown } | undefined): string | undefined =>
  node?.type === 'Literal' && typeof node.value === 'string' ? node.value : undefined

const offendersIn = (file: string, text: string): ReadonlyArray<string> => {
  const found: Array<string> = []
  new Visitor({
    CallExpression: node => {
      const callee = node.callee
      if (
        callee.type !== 'MemberExpression' ||
        callee.computed ||
        callee.property.type !== 'Identifier' ||
        callee.property.name !== 'on' ||
        argText(node.arguments[0]) !== 'click'
      )
        return
      let current: typeof callee.object | undefined = callee.object
      let rootTag: string | undefined
      let hasRole = false
      let hasTabIndex = false
      let hidden = false
      for (;;) {
        if (current === undefined) break
        if (current.type === 'CallExpression' && current.callee.type === 'MemberExpression') {
          const method = current.callee.computed || current.callee.property.type !== 'Identifier' ? undefined : current.callee.property.name
          const first = argText(current.arguments[0])
          if (method === 'attr' && first === 'role') hasRole = true
          if (method === 'attr' && (first === 'tabindex' || first === 'tabIndex')) hasTabIndex = true
          if (method === 'attr' && first === 'aria-hidden' && argText(current.arguments[1]) === 'true') hidden = true
          if (method === 'role') hasRole = true
          current = current.callee.object
          continue
        }
        if (current.type === 'MemberExpression') {
          if (current.object.type === 'Identifier' && current.object.name === 'h' && !current.computed && current.property.type === 'Identifier')
            rootTag = current.property.name
          break
        }
        break
      }
      if (rootTag === undefined || !nonInteractiveTags.has(rootTag) || hasRole || hasTabIndex || hidden) return
      const line = text.slice(0, node.start).split('\n').length
      found.push(`${file}:${line} h.${rootTag}.on('click') without a role, tabindex or Link.on`)
    },
  }).visit(parseSync(file, text).program)
  return found
}

describe('clickable links', () => {
  it('flags a clickable div without keyboard semantics and allows a Link-bound or role/tabindex row', () => {
    assert.deepStrictEqual(offendersIn('bad.ts', `h.div.class('row').on('click', Message.Opened())`), [
      "bad.ts:1 h.div.on('click') without a role, tabindex or Link.on",
    ])
    assert.deepStrictEqual(offendersIn('good.ts', `Link.on(h.div.class('row'), { activate: () => Message.Opened() })`), [])
    assert.deepStrictEqual(offendersIn('good.ts', `h.div.attr('role', 'link').attr('tabindex', '0').on('click', Message.Opened())`), [])
    assert.deepStrictEqual(offendersIn('good.ts', `h.div.attr('aria-hidden', 'true').class('scrim').on('click', Message.Closed())`), [])
  })

  it.effect('every clickable non-link element in the web app and plugin UIs is a link or a dismiss backdrop', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = path.resolve(import.meta.dirname, '../../..')
      const plugins = yield* fs.readDirectory(path.join(repository, 'plugins'))
      const pluginRoots = yield* Effect.filter(
        plugins.map(name => `plugins/${name}/src/ui`),
        root => fs.exists(path.join(repository, root)),
      )
      const offenders: Array<string> = []
      for (const root of ['apps/web/src/web', ...pluginRoots]) {
        const files = yield* fs.readDirectory(path.join(repository, root), { recursive: true })
        for (const relative of files) {
          if (!/(?:\.tsx?|\.js)$/u.test(relative) || relative.endsWith('.gen.ts')) continue
          const file = path.join(root, relative)
          const text = yield* fs.readFileString(path.join(repository, file))
          if (!text.includes(".on('click'")) continue
          offenders.push(...offendersIn(file, text))
        }
      }
      assert.deepStrictEqual(offenders, [], 'Use Link.on from @notrecode/web-plugin/link, or a native button, for clickable rows and cards.')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
