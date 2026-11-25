import { assert, describe, it } from '@effect/vitest'
import type { Schema } from 'effect'
import type { Registry } from '../src/collect.ts'
import { ReferencePages } from '../src/reference.ts'
import { Site } from '../src/site.ts'
import { type PathKind, type SitePage, Starlight } from '../src/starlight.ts'

const input = (properties: { readonly [key: string]: Schema.Json }, required: ReadonlyArray<string>): Schema.Json => ({ type: 'object', properties, required })

const registry: Registry = {
  operations: [
    { id: 'notes.remove', kind: 'mutation', description: 'Removes a note. Runs only when the user asked.' },
    { id: 'notes.list', kind: 'query', description: 'Lists notes | with a pipe.' },
    { id: 'notes.watch', kind: 'subscription', description: 'Follows notes.' },
    { id: 'notes.compact', kind: 'mutation', description: 'Compacts. Runs only when the user asked.' },
  ],
  exposures: [
    { _tag: 'Tool', operation: 'notes.list' },
    { _tag: 'Internal', operation: 'notes.compact', reason: 'a boot step' },
    { _tag: 'Resource', read: 'notes.list', watch: 'notes.watch' },
  ],
  all: {
    tools: [
      {
        operation: 'notes.list',
        kind: 'query',
        description: 'Lists notes | with a pipe.',
        readOnly: true,
        destructive: false,
        inputSchema: input({ limit: { type: 'integer', description: 'At most this many.' } }, []),
        outputSchema: { type: 'array' },
        render: { _tag: 'Table', columns: [{ label: 'id', value: '{id}' }] },
      },
      {
        operation: 'notes.remove',
        kind: 'mutation',
        description: 'Removes a note. Runs only when the user asked.',
        readOnly: false,
        destructive: true,
        inputSchema: input({ id: { type: 'string' }, confirm: { type: 'boolean', enum: [true] } }, ['id', 'confirm']),
        outputSchema: { type: 'object' },
      },
      {
        operation: 'notes.compact',
        kind: 'mutation',
        description: 'Compacts. Runs only when the user asked.',
        readOnly: false,
        destructive: false,
        inputSchema: input({}, []),
        outputSchema: { type: 'null' },
      },
    ],
    resources: [],
  },
  exposed: { tools: [], resources: [] },
  commands: [
    { path: 'notes list', summary: 'Lists notes.', target: { kind: 'operations', operations: ['notes.list'] }, json: 'Note[]', generated: true },
    { path: 'notes rm', summary: 'Removes a note.', target: { kind: 'operations', operations: ['notes.remove'] }, json: 'the output' },
    { path: 'guide', summary: 'Read the guide.', target: { kind: 'local', action: 'print a chapter' }, json: '{chapter, text}' },
  ],
  config: {
    plugins: [
      {
        id: 'notes',
        description: 'Notes.',
        settings: [
          {
            key: 'notes.max',
            path: ['plugins', 'builtin', 'notes', 'config', 'max'],
            description: 'Keep at most this many.',
            scopes: ['installation', 'project'],
            apply: 'live',
            secret: false,
            hasDefault: true,
            default: 100,
            env: null,
            jsonSchema: { type: 'integer' },
          },
          {
            key: 'notes.mode',
            path: ['plugins', 'builtin', 'notes', 'config', 'mode'],
            description: 'How.',
            scopes: ['installation'],
            apply: 'restart',
            secret: false,
            hasDefault: false,
            env: 'NOTES_MODE',
            jsonSchema: { type: 'string', enum: ['a', 'b'] },
          },
        ],
      },
    ],
  },
}

const withExposed: Registry = { ...registry, exposed: { tools: registry.all.tools.filter(tool => tool.operation !== 'notes.compact'), resources: [] } }

describe('reference pages', () => {
  it('operations: classification, destructive flag, CLI path, render kind, input flags and schema links come from the registry', () => {
    const page = ReferencePages.operations(withExposed)
    assert.include(page, '4 operations; 2 exposed on every channel')
    assert.include(page, 'mutation · exposed · **destructive** · `mao notes rm`')
    assert.include(page, 'query · exposed · `mao notes list` · render: Table')
    assert.include(page, 'mutation · internal: a boot step')
    assert.include(page, 'subscription · resource')
    assert.include(page, '| `confirm` | `--yes` | boolean | yes | Set by --yes. |')
    assert.include(page, '| `limit` | `--limit` | integer |  | At most this many. |')
    assert.include(page, 'Lists notes \\| with a pipe.')
    assert.include(page, '[input](schemas/notes.remove.input.json)')
    assert.notInclude(page.split('### `notes.watch`')[1] ?? '', 'Schemas:', 'a stream has no tool schema')
  })

  it('commands: generated commands are marked and what each one calls is listed', () => {
    const page = ReferencePages.commands(registry)
    assert.include(page, '3 commands, 1 generated from exposed operations')
    assert.include(page, '| `mao notes list` (generated) | Lists notes. | `notes.list` | Note[] |')
    assert.include(page, '| `mao guide` | Read the guide. | print a chapter |')
  })

  it('config: type, default, scopes, apply mode and environment variable per setting', () => {
    const page = ReferencePages.config(registry)
    assert.include(page, '| `notes.max` | integer | `100` | installation, project | live |  | Keep at most this many. |')
    assert.include(page, '| `notes.mode` | "a" \\| "b" |  | installation | restart | `NOTES_MODE` | How. |')
  })

  it('is byte-stable: input order does not change the output', () => {
    const shuffled: Registry = { ...withExposed, operations: [...withExposed.operations].reverse(), commands: [...withExposed.commands].reverse() }
    assert.deepStrictEqual(ReferencePages.all(shuffled), ReferencePages.all(withExposed))
    assert.deepStrictEqual(
      ReferencePages.schemaFiles(registry).map(([file]) => file),
      [
        'notes.list.input.json',
        'notes.list.output.json',
        'notes.remove.input.json',
        'notes.remove.output.json',
        'notes.compact.input.json',
        'notes.compact.output.json',
      ],
    )
  })
})

describe('site', () => {
  const pages: ReadonlyArray<SitePage> = [
    {
      route: 'packages/kernel',
      title: 'kernel',
      source: 'packages/kernel/README.md',
      markdown:
        '# Kernel\n\n## Phases and bands\n\nSee [mcp](../../plugins/mcp/README.md#use-it), [code](src/kernel.ts), [rules](../../PRINCIPLES.md), [tests](test/) and ![shot](artifacts/a.png).\n\n```md\n[not a link](src/x.ts)\n```\n\n`[nor this](src/y.ts)` and <img src="artifacts/a.png">\n\n[ref]: ../../plugins/mcp/README.md',
    },
    { route: 'plugins/mcp', title: 'mcp', source: 'plugins/mcp/README.md', markdown: '# MCP\n\n## Use it', badge: { text: 'off', variant: 'caution' } },
    {
      route: 'reference/operations',
      title: 'Operations',
      source: 'docs/reference/operations.md',
      markdown: '[input](schemas/a.input.json) [gone](missing.md)',
    },
  ]
  const kinds = new Map<string, PathKind>([
    ['packages/kernel/src/kernel.ts', 'file'],
    ['PRINCIPLES.md', 'file'],
    ['packages/kernel/test', 'directory'],
    ['packages/kernel/artifacts/a.png', 'file'],
  ])
  const generated = Starlight.generate({
    pages,
    served: new Map([['docs/reference/schemas/a.input.json', '/reference/schemas/a.input.json']]),
    kind: path => kinds.get(path),
  })
  const page = (file: string) => generated.pages.find(([name]) => name === file)?.[1] ?? ''

  it('rewrites links: rendered READMEs to their route with the anchor, served files, copied images, the rest to the forge', () => {
    const kernel = page('packages/kernel.md')
    assert.include(kernel, '[mcp](/plugins/mcp/#use-it)')
    assert.include(kernel, '[code](https://github.com/astahmer/maocode/blob/main/packages/kernel/src/kernel.ts)')
    assert.include(kernel, '[rules](https://github.com/astahmer/maocode/blob/main/PRINCIPLES.md)')
    assert.include(kernel, '[tests](https://github.com/astahmer/maocode/tree/main/packages/kernel/test)')
    assert.include(kernel, '![shot](/media/packages-kernel-artifacts-a.png)')
    assert.include(kernel, '<img src="/media/packages-kernel-artifacts-a.png">')
    assert.include(kernel, '[ref]: /plugins/mcp/')
    assert.include(kernel, '[not a link](src/x.ts)', 'fenced code is left alone')
    assert.include(kernel, '`[nor this](src/y.ts)`', 'code spans are left alone')
    assert.deepStrictEqual(generated.media, [['packages/kernel/artifacts/a.png', 'packages-kernel-artifacts-a.png']])
    assert.include(page('reference/operations.md'), '[input](/reference/schemas/a.input.json)')
    assert.deepStrictEqual(generated.missing, [{ page: 'reference/operations', target: 'docs/reference/missing.md' }])
  })

  it('writes Starlight front matter and drops the page H1', () => {
    const mcp = page('plugins/mcp.md')
    assert.match(
      mcp,
      /^---\ntitle: "mcp"\nsidebar: \{"badge":\{"text":"off","variant":"caution"\}\}\neditUrl: "https:\/\/github\.com\/astahmer\/maocode\/edit\/main\/plugins\/mcp\/README\.md"\n---\n/u,
    )
    assert.notInclude(mcp, '# MCP')
    assert.include(mcp, '## Use it')
  })

  it('is byte-stable: page order does not change the output', () => {
    const again = Starlight.generate({
      pages: [...pages].reverse(),
      served: new Map([['docs/reference/schemas/a.input.json', '/reference/schemas/a.input.json']]),
      kind: path => kinds.get(path),
    })
    assert.deepStrictEqual(again.pages, generated.pages)
    assert.deepStrictEqual(again.media, generated.media)
  })

  it('expands includes into fenced code and refuses a missing file', () => {
    const files = new Map([['hello/src/plugin.ts', 'export default 1\n']])
    assert.strictEqual(
      Site.expandIncludes('A\n<!-- include: hello/src/plugin.ts -->\nB', file => files.get(file)),
      'A\n[`hello/src/plugin.ts`](hello/src/plugin.ts)\n\n```ts\nexport default 1\n```\nB',
    )
    assert.throws(() => Site.expandIncludes('<!-- include: gone.ts -->', () => undefined), /gone\.ts/u)
  })

  it('takes the golden rules section of AGENTS.md and nothing after it', () => {
    const page = Site.goldenRules('# maocode\n\n## Golden rules (user `MUST`s)\n\n1. **Everything is a plugin**\n\n## Writing plugins\n\nlater')
    assert.include(page, '1. **Everything is a plugin**')
    assert.notInclude(page, 'Writing plugins')
  })
})
