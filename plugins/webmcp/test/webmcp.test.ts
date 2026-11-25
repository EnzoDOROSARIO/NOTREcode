import { assert, describe, it } from '@effect/vitest'
import { layoutActions } from '@maocode/docklayout/actions'
import { uiContributions } from '@maocode/docklayout/contracts'
import { Host } from '@maocode/host'
import { contribute, definePlugin, makeKernel as makeBareKernel } from '@maocode/kernel'
import type { ToolDescriptor } from '@maocode/mcp/contracts'
import { toolsExposed } from '@maocode/mcp/contracts'
import { ToolSurfaces } from '@maocode/mcp'
import { configResolve } from '@maocode/runtime-contracts/config-resolve'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { WebMcpBridge } from '../src/bridge.ts'
import { defaultOrigins, pageAction, pageCallOp, pageToolsOp, webmcpPage, WebMcpOptions } from '../src/contracts.ts'
import { originAllowed } from '../src/origins.ts'
import { makeWebMcpPlugin, settingsSection } from '../src/plugin.ts'
import { Devtools } from '../src/devtools.ts'
import { servedOriginPatterns } from '../src/served.ts'

const { describeFailure, operationTool, pageTool } = WebMcpBridge

/** The plugin serves its `ui/` folder: its setup takes the platform's Path and FileSystem. */
const makeKernel = (plugins: Parameters<typeof makeBareKernel>[0]) =>
  makeBareKernel(plugins).pipe(Effect.provide(Layer.mergeAll(Path.layer, FileSystem.layerNoop({}))))

const loopback = ['http://localhost:*', 'http://127.0.0.1:*', 'http://[::1]:*']

describe('origins', () => {
  it('matches exact origins and any port of a `:*` pattern, nothing else', () => {
    assert.isTrue(originAllowed({ origin: 'http://127.0.0.1:5173', patterns: loopback }))
    assert.isTrue(originAllowed({ origin: 'http://[::1]:8080', patterns: loopback }))
    assert.isTrue(originAllowed({ origin: 'http://localhost', patterns: loopback }), 'the default port is a port')
    assert.isFalse(originAllowed({ origin: 'https://127.0.0.1:5173', patterns: loopback }), 'another scheme')
    assert.isFalse(originAllowed({ origin: 'http://127.0.0.1.evil.test:5173', patterns: loopback }), 'a longer host')
    assert.isFalse(originAllowed({ origin: 'http://192.168.1.44:3080', patterns: loopback }), 'a LAN origin needs an opt-in unless this installation serves it')
    assert.isTrue(originAllowed({ origin: 'http://192.168.1.44:3080', patterns: [...loopback, 'http://192.168.1.44:3080'] }))
    assert.isFalse(originAllowed({ origin: 'null', patterns: loopback }), 'an opaque origin')
  })
})

describe('served origins', () => {
  const lan = { address: '192.168.1.44', family: 'IPv4', internal: false } as const
  const tailscale = { address: '100.101.102.103', family: 'IPv4', internal: false } as const
  const loop = { address: '127.0.0.1', family: 'IPv4', internal: true } as const

  it('names the transport’s own address, whatever a `mao serve` page is served from', () => {
    assert.deepStrictEqual(servedOriginPatterns({ host: '192.168.1.44', port: 7340, publicUrl: undefined, addresses: [lan] }), ['http://192.168.1.44:7340'])
    assert.deepStrictEqual(servedOriginPatterns({ host: '127.0.0.1', port: 7340, publicUrl: undefined, addresses: [] }), ['http://127.0.0.1:7340'])
    assert.deepStrictEqual(servedOriginPatterns({ host: '::1', port: 7340, publicUrl: undefined, addresses: [] }), ['http://[::1]:7340'])
  })

  it('names every LAN address a wildcard bind is reachable at, and skips internal interfaces', () => {
    const patterns = servedOriginPatterns({ host: '0.0.0.0', port: 7340, publicUrl: undefined, addresses: [lan, loop, tailscale] })
    assert.deepStrictEqual(patterns, ['http://192.168.1.44:7340', 'http://100.101.102.103:7340'])
    assert.deepStrictEqual(servedOriginPatterns({ host: '::', port: 7340, publicUrl: undefined, addresses: [lan] }), ['http://192.168.1.44:7340'])
  })

  it('adds the federation public URL, and nothing when the port is picked at runtime', () => {
    assert.deepStrictEqual(servedOriginPatterns({ host: '0.0.0.0', port: 7340, publicUrl: 'https://mao.example.com', addresses: [lan] }), [
      'http://192.168.1.44:7340',
      'https://mao.example.com',
    ])
    assert.deepStrictEqual(
      servedOriginPatterns({ host: '127.0.0.1', port: 0, publicUrl: undefined, addresses: [lan] }),
      [],
      'server.port 0 means the bound port is not knowable here: no origin rather than a wrong one',
    )
    assert.deepStrictEqual(
      servedOriginPatterns({ host: '127.0.0.1', port: 7340, publicUrl: 'relays://abc', addresses: [] }),
      ['http://127.0.0.1:7340'],
      'a relay URL is no page origin',
    )
    assert.deepStrictEqual(servedOriginPatterns({ host: 'http://bad:1', port: 7340, publicUrl: undefined, addresses: [] }), [])
  })
})

/** A stand-in for the config plugin's `config.resolve`: the real contract, values from a map, so no storage boots. */
const configFixture = (values: Readonly<Record<string, Schema.Json>>) =>
  definePlugin({
    id: 'config-fixture',
    version: '0.0.0',
    operations: [configResolve],
    setup: Effect.succeed([
      contribute(configResolve).impl({
        name: 'fixture',
        run: input =>
          Effect.succeed({
            key: input.key,
            value: values[input.key] ?? null,
            source: values[input.key] === undefined ? ('default' as const) : ('installation' as const),
            apply: 'reconnect' as const,
            threadScoped: false,
          }),
      }),
    ]),
  })

/** The `tools.exposed` operation the plugin's exposure finalizes: an empty seam here, its entries alone matter. */
const exposedFixture = definePlugin({
  id: 'tools-exposed',
  version: '0.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'fixture', run: () => Effect.succeed([]) })]),
})

describe('webmcp.page', () => {
  it.effect('allows loopback by default and names the setting that opts another origin in', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeWebMcpPlugin()])
      const local = yield* kernel.invoke(webmcpPage, { origin: 'http://127.0.0.1:5173' })
      assert.deepStrictEqual(local, { allowed: true, reason: '', operations: true, pageActions: true, surface: {}, origins: defaultOrigins })
      const lan = yield* kernel.invoke(webmcpPage, { origin: 'http://192.168.1.44:3080' })
      assert.isFalse(lan.allowed)
      assert.include(lan.reason, 'webmcp.origins')
      assert.deepStrictEqual(lan.origins, defaultOrigins)
    }).pipe(Effect.scoped),
  )

  it.effect('follows its configuration', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeWebMcpPlugin({ origins: ['https://mao.example.com'], operations: false, surface: { mode: 'progressive' } })])
      assert.isFalse((yield* kernel.invoke(webmcpPage, { origin: 'http://127.0.0.1:5173' })).allowed, 'the list replaces the loopback default')
      const hosted = yield* kernel.invoke(webmcpPage, { origin: 'https://mao.example.com' })
      assert.deepStrictEqual(hosted, {
        allowed: true,
        reason: '',
        operations: false,
        pageActions: true,
        surface: { mode: 'progressive' },
        origins: ['https://mao.example.com'],
      })
    }).pipe(Effect.scoped),
  )

  it.effect('allows an origin this installation serves, without webmcp.origins', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeWebMcpPlugin(), configFixture({ 'server.host': '192.168.1.44', 'server.port': 7340 })])
      const own = yield* kernel.invoke(webmcpPage, { origin: 'http://192.168.1.44:7340' })
      assert.isTrue(own.allowed, 'the installation serves this address, so its pages are ours')
      assert.isTrue(own.origins.includes('http://192.168.1.44:7340'), `served origins: ${own.origins.join(', ')}`)
      assert.isFalse((yield* kernel.invoke(webmcpPage, { origin: 'http://192.168.1.99:7340' })).allowed, 'another machine’s LAN address is foreign')
      assert.isFalse((yield* kernel.invoke(webmcpPage, { origin: 'http://192.168.1.44:9999' })).allowed, 'another port is not served here')
    }).pipe(Effect.scoped),
  )

  it.effect('allows every LAN address of a wildcard bind, from the interfaces the host reports', () =>
    Effect.gen(function* () {
      const base = yield* Host
      const addresses = [
        { address: '127.0.0.1', family: 'IPv4' as const, internal: true },
        { address: '192.168.1.44', family: 'IPv4' as const, internal: false },
        { address: '10.8.0.2', family: 'IPv4' as const, internal: false },
      ]
      const kernel = yield* makeKernel([makeWebMcpPlugin(), configFixture({ 'server.host': '0.0.0.0', 'server.port': 3080 })]).pipe(
        Effect.provideService(Host, { ...base, networkAddresses: Effect.succeed(addresses) }),
      )
      for (const origin of ['http://192.168.1.44:3080', 'http://10.8.0.2:3080']) assert.isTrue((yield* kernel.invoke(webmcpPage, { origin })).allowed, origin)
      assert.isFalse((yield* kernel.invoke(webmcpPage, { origin: 'http://192.168.1.99:3080' })).allowed, 'a LAN address this machine does not hold')
    }).pipe(Effect.scoped),
  )

  it.effect('lets webmcp.origins replace the served list too', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        makeWebMcpPlugin({ origins: ['https://mao.example.com'] }),
        configFixture({ 'server.host': '192.168.1.44', 'server.port': 7340 }),
      ])
      assert.isFalse((yield* kernel.invoke(webmcpPage, { origin: 'http://192.168.1.44:7340' })).allowed, 'an explicit list is the whole list')
    }).pipe(Effect.scoped),
  )

  it('refuses an origin pattern that is not one, where the built-in decodes its config', () => {
    assert.isFalse(Schema.is(WebMcpOptions)({ origins: ['javascript:alert(1)'] }), 'a malformed pattern fails the config instead of matching nothing')
    assert.isFalse(Schema.is(WebMcpOptions)({ origins: ['http://a.test/path'] }), 'a path is not an origin')
    assert.isTrue(Schema.is(WebMcpOptions)({ origins: ['http://[::1]:*', 'https://mao.example.com'] }))
    assert.isTrue(Schema.is(WebMcpOptions)({ devtools: 'http://127.0.0.1:9222' }))
    assert.isFalse(Schema.is(WebMcpOptions)({ devtools: 'file:///tmp/x' }), 'only an http(s) or ws(s) DevTools endpoint')
  })
})

const descriptor = (overrides: Partial<ToolDescriptor>): ToolDescriptor => ({
  operation: 'threads.archive',
  kind: 'mutation',
  description: 'Archive a thread. Runs only when the user asked.',
  readOnly: false,
  destructive: false,
  inputSchema: { type: 'object', properties: { threadId: { type: 'string' } } },
  outputSchema: {},
  ...overrides,
})

const noKernel = { invoke: () => Effect.die('not called') }

describe('exposure', () => {
  it.effect('declares the page channel exactly once, for every channel: agents, MCP, the generated CLI and the palette', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeWebMcpPlugin(), exposedFixture])
      const exposed = yield* kernel.invoke(toolsExposed, {})
      const byOperation = new Map(exposed.flatMap(entry => (entry._tag === 'Tool' ? [[entry.operation, entry] as const] : [])))
      assert.deepInclude(byOperation.get('page.tools'), { operation: 'page.tools', cli: { capabilities: [] } })
      assert.deepInclude(byOperation.get('page.call'), { operation: 'page.call', cli: { positional: ['tool'], capabilities: [] } })
      assert.deepInclude(byOperation.get('webmcp.page'), { operation: 'webmcp.page' })
      assert.isTrue(Schema.is(toolsExposed.output)(exposed))
    }).pipe(Effect.scoped),
  )

  it('the two page operations take one channel and one tool, with a recovery hint on failure', () => {
    assert.strictEqual(pageToolsOp.kind, 'query')
    assert.strictEqual(pageCallOp.kind, 'mutation')
    assert.include(pageCallOp.description, 'Runs only when the user asked')
    assert.include(pageToolsOp.description, 'DevTools')
    const input = Schema.toJsonSchemaDocument(pageCallOp.input).schema
    assert.deepInclude(input, { type: 'object' })
    assert.include(JSON.stringify(input), 'tool')
    assert.include(JSON.stringify(input), 'devtools')
  })
})

describe('operation tools', () => {
  it('keep the operation id, its schema, and say what a destructive call needs', () => {
    const read = operationTool({ tool: descriptor({ operation: 'threads.list', kind: 'query', readOnly: true }), kernel: noKernel })
    assert.strictEqual(read.name, 'threads.list')
    assert.deepStrictEqual(read.annotations, { readOnlyHint: true, untrustedContentHint: true, consequentialHint: false })
    const destructive = operationTool({ tool: descriptor({ operation: 'plugins.remove', destructive: true }), kernel: noKernel })
    assert.include(destructive.description, 'confirmation field')
    assert.isTrue(destructive.annotations?.consequentialHint)
  })

  it('call the kernel with a webmcp correlation id and answer with the output or the failure', () =>
    Effect.gen(function* () {
      const seen: Array<string> = []
      const kernel = {
        invoke: (call: { readonly operation: string; readonly correlationId: string }) => {
          seen.push(call.correlationId)
          return call.operation === 'threads.archive'
            ? Effect.succeed({ archived: true })
            : Effect.fail({ _tag: 'ThreadNotFound', message: 'no thread t9', hint: 'list threads first' })
        },
      }
      const ok = yield* Effect.promise(() => operationTool({ tool: descriptor({}), kernel }).execute({ threadId: 't1' }))
      assert.deepStrictEqual(ok, { content: [{ type: 'text', text: '{\n  "archived": true\n}' }], structuredContent: { archived: true } })
      const failed = yield* Effect.promise(() => operationTool({ tool: descriptor({ operation: 'threads.unarchive' }), kernel }).execute({ threadId: 't9' }))
      assert.deepStrictEqual(failed, { content: [{ type: 'text', text: 'ThreadNotFound: no thread t9: list threads first' }], isError: true })
      assert.match(seen[0] ?? '', /^webmcp:threads\.archive:\d+$/u)
    }).pipe(Effect.runPromise))

  it('tools.call sends the named operation itself, so the server checks its exposure and guards as for a registered tool', () =>
    Effect.gen(function* () {
      const seen: Array<{ readonly operation: string; readonly input: unknown; readonly correlationId: string }> = []
      const kernel = {
        invoke: (call: { readonly operation: string; readonly input: unknown; readonly correlationId: string }) =>
          Effect.sync(() => (seen.push(call), { ran: call.operation })),
      }
      const call = operationTool({ tool: descriptor({ operation: 'tools.call' }), kernel })
      const ran = yield* Effect.promise(() => call.execute({ operation: 'backlog.list', input: { status: 'todo' } }))
      assert.deepStrictEqual(ran.structuredContent, { ran: 'backlog.list' })
      assert.strictEqual(seen[0]?.operation, 'backlog.list')
      assert.deepStrictEqual(seen[0]?.input, { status: 'todo' })
      assert.match(seen[0]?.correlationId ?? '', /^webmcp:backlog\.list:\d+$/u)
      const itself = yield* Effect.promise(() => call.execute({ operation: 'tools.call', input: {} }))
      assert.isTrue(itself.isError)
      const malformed = yield* Effect.promise(() => call.execute({ tool: 'backlog.list' }))
      assert.isTrue(malformed.isError)
      assert.strictEqual(seen.length, 1)
    }).pipe(Effect.runPromise))

  it('the registered set follows the surface: opening another view registers its tools and aborts the signals of the old ones', () =>
    Effect.gen(function* () {
      const registered = new Map<string, AbortSignal>()
      const modelContext = {
        registerTool: (tool: { readonly name: string }, options?: { readonly signal?: AbortSignal }) => {
          const signal = options?.signal ?? new AbortController().signal
          registered.set(tool.name, signal)
          signal.addEventListener('abort', () => registered.delete(tool.name))
          return Promise.resolve()
        },
      }
      const catalog = [
        'tools.search',
        'tools.describe',
        'tools.call',
        'threads.list',
        ...['backlog', 'reviews', 'usage', 'goals'].flatMap(area => ['list', 'get', 'create', 'update', 'search', 'report'].map(verb => `${area}.${verb}`)),
        ...Array.from({ length: 30 }, (_, index) => `extra${index}.run`),
      ].map(operation => descriptor({ operation, description: `${operation}: a capability described at the length real ones are.`.repeat(8) }))
      const registry = WebMcpBridge.makeRegistry(modelContext)
      const toolsFor = (view: ReadonlyArray<string>) =>
        ToolSurfaces.select({ channel: 'webmcp', tools: catalog, view }).tools.map(tool => operationTool({ tool, kernel: noKernel }))
      yield* registry.sync(toolsFor(['backlog']))
      assert.includeMembers([...registered.keys()], ['tools.search', 'tools.call', 'threads.list', 'backlog.update'])
      assert.notInclude([...registered.keys()], 'reviews.list')
      const backlog = registered.get('backlog.list')
      yield* registry.sync(toolsFor(['reviews']))
      assert.isTrue(backlog?.aborted, 'the tool of the closed view was unregistered through its AbortSignal')
      assert.include([...registered.keys()], 'reviews.list')
      assert.notInclude([...registered.keys()], 'backlog.list')
      assert.isBelow(registered.size, catalog.length / 3)
    }).pipe(Effect.runPromise))
})

const byName = <A extends { readonly name: string }>(actions: ReadonlyArray<A>) => new Map(actions.map(action => [action.name, action]))

describe('page actions', () => {
  const open = pageAction({
    name: 'thread.open',
    title: 'Open a thread',
    description: 'Shows a thread.',
    input: Schema.Struct({ threadId: Schema.String }),
    messages: input => [`open ${input.threadId}`],
  })

  it('decode the input before building Messages, and refuse what does not decode', () => {
    assert.deepStrictEqual(open.messages({ threadId: 't1' }), ['open t1'])
    assert.isString(open.messages({ thread: 't1' }))
  })

  it('dispatch through the page and answer with its state; a refused input dispatches nothing', () =>
    Effect.gen(function* () {
      const dispatched: Array<string> = []
      const page = {
        dispatch: (messages: ReadonlyArray<string>) => Effect.sync(() => void dispatched.push(...messages)),
        state: () => ({ open: dispatched.length }),
      }
      const tool = pageTool({ action: open, page })
      assert.strictEqual(tool.name, 'page.thread.open')
      assert.deepStrictEqual(tool.inputSchema, {
        type: 'object',
        properties: { threadId: { type: 'string' } },
        required: ['threadId'],
        additionalProperties: true,
      })
      assert.deepStrictEqual((yield* Effect.promise(() => tool.execute({ threadId: 't1' }))).valueOf(), {
        content: [{ type: 'text', text: '{\n  "open": 1\n}' }],
        structuredContent: { open: 1 },
      })
      const refused = yield* Effect.promise(() => tool.execute({}))
      assert.deepInclude(refused, { isError: true })
      assert.deepStrictEqual(dispatched, ['open t1'])
    }).pipe(Effect.runPromise))

  it('a refused input answers one line naming the tool, not a multi-line schema error', () =>
    Effect.gen(function* () {
      const reset = byName(layoutActions).get('layout.reset')
      assert.isDefined(reset)
      const tool = pageTool({ action: reset!, page: { dispatch: () => Effect.void, state: () => ({ layout: 'unchanged' }) } })
      const answer = yield* Effect.promise(() => tool.execute({}))
      const text = answer.content[0]?.text ?? ''
      assert.isTrue(answer.isError)
      assert.notInclude(text, '\n')
      assert.include(text, 'page.layout.reset:')
      assert.include(text, 'confirm')
    }).pipe(Effect.runPromise))

  it('the layout declares its actions as data, keyboard commands included', () => {
    const byName = new Map(layoutActions.map(action => [action.name, action]))
    assert.deepStrictEqual(byName.get('layout.command')?.messages({ command: 'splitRight' }), [{ _tag: 'Pressed', command: 'splitRight' }])
    assert.include(byName.get('layout.command')?.description ?? '', 'splitRight', 'the description lists the key bindings')
    assert.isString(byName.get('layout.command')?.messages({ command: 'explode' }), 'an unknown command is refused')
    assert.isString(byName.get('layout.reset')?.messages({}), 'reset needs confirm: true')
    assert.deepStrictEqual(byName.get('layout.reset')?.messages({ confirm: true }), [{ _tag: 'ResetLayout' }])
    assert.isTrue(byName.get('layout.reset')?.destructive)
  })
})

describe('devtools', () => {
  type Listed = Parameters<typeof Devtools.chooseTarget>[0][number]
  const page = (overrides: Partial<Listed>): Listed => ({
    id: '1',
    title: 'Maocode',
    url: 'http://127.0.0.1:5173/',
    type: 'page',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1',
    ...overrides,
  })

  it('reads a bare port, a scheme-less host and a full endpoint the same way', () => {
    assert.strictEqual(Devtools.base('9222'), 'http://127.0.0.1:9222')
    assert.strictEqual(Devtools.base('127.0.0.1:9222'), 'http://127.0.0.1:9222')
    assert.strictEqual(Devtools.base('http://127.0.0.1:9222/'), 'http://127.0.0.1:9222')
    assert.strictEqual(Devtools.base('ws://127.0.0.1:9222/devtools/page/1'), 'ws://127.0.0.1:9222/devtools/page/1')
  })

  it('picks the open app page, by match when given, and never a worker or a devtools target', () => {
    const targets = [
      page({ id: 'inspector', title: 'devtools://…', url: 'devtools://devtools/bundled/inspector.html', type: 'other' }),
      page({ id: 'blank', title: 'New tab', url: 'about:blank' }),
      page({ id: 'app', url: 'http://127.0.0.1:5173/' }),
      page({ id: 'docs', title: 'Catalog', url: 'http://127.0.0.1:5174/catalog/webmcp/' }),
      { id: 'waiting', title: '', url: 'http://127.0.0.1:5175/', type: 'page' } as Listed,
    ]
    assert.strictEqual(Devtools.chooseTarget(targets, undefined)?.id, 'app', 'the first page with an http URL')
    assert.strictEqual(
      Devtools.chooseTarget(
        targets.filter(target => target.id !== 'app'),
        undefined,
      )?.id,
      'docs',
      'about:blank is no app page',
    )
    assert.strictEqual(
      Devtools.chooseTarget(
        targets.filter(target => target.id !== 'app' && target.id !== 'docs'),
        undefined,
      )?.id,
      'blank',
      'the first page target is the fallback',
    )
    assert.strictEqual(Devtools.chooseTarget(targets, 'catalog')?.id, 'docs', 'a URL substring')
    assert.strictEqual(Devtools.chooseTarget(targets, 'MAOCODE')?.id, 'app', 'a title substring, case-insensitive')
    assert.isUndefined(Devtools.chooseTarget(targets, 'nowhere'), 'no match is no page, not a wrong one')
  })
})

describe('failures', () => {
  it('read as the tag, message and hint the server sent', () => {
    assert.strictEqual(describeFailure({ _tag: 'Unauthorized', message: 'not exposed' }), 'Unauthorized: not exposed')
    assert.strictEqual(describeFailure('boom'), 'boom')
  })
})

/** The layout's `ui.contributions` seam, empty: only what plugins finalize into it matters here. */
const contributionsFixture = definePlugin({
  id: 'ui-contributions',
  version: '0.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'fixture', run: () => Effect.succeed([]) })]),
})

describe('Settings › WebMCP', () => {
  it.effect('the plugin contributes its polyfill switch as a page module in settings.sections, and nothing once it is gone', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeWebMcpPlugin(), contributionsFixture])
      const sections = yield* kernel.invoke(uiContributions, { slot: 'settings.sections' })
      assert.deepStrictEqual(sections, [settingsSection])
      assert.deepStrictEqual(settingsSection.source, { _tag: 'Module', path: 'ui/settings.js' }, 'a Frame has no page localStorage')
      const without = yield* makeKernel([contributionsFixture])
      assert.deepStrictEqual(yield* without.invoke(uiContributions, { slot: 'settings.sections' }), [])
    }).pipe(Effect.scoped),
  )
})
